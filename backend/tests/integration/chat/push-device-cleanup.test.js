import pg from "pg";
import { execFileSync } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import { userInfo } from "node:os";
import { randomUUID } from "node:crypto";
import { createPushDeviceCleanup } from "../../../src/modules/chat/push-device-cleanup.service.js";
import Sessions from "../../../src/modules/auth/repositories/sessions.repository.js";

let directory, pool, cleanup;
const database = {
  transaction: async (callback) => {
    const client = await pool.connect();
    try {
      await client.query("BEGIN");
      const result = await callback(client);
      await client.query("COMMIT");
      return result;
    } catch (error) {
      await client.query("ROLLBACK");
      throw error;
    } finally {
      client.release();
    }
  },
};
const snapshot = async (table) =>
  (await pool.query(`SELECT * FROM ${table} ORDER BY id`)).rows;
async function fixture() {
  const user = randomUUID(),
    other = randomUUID(),
    expired = randomUUID(),
    active = randomUUID(),
    foreign = randomUUID();
  for (const [id, owner, isActive] of [
    [expired, user, false],
    [active, user, true],
    [foreign, other, true],
  ]) {
    await pool.query(
      `INSERT INTO auth.sessions(id,user_id,refresh_token_hash,expires_at)
      VALUES($1,$2,$3,(clock_timestamp() AT TIME ZONE 'UTC')+CASE WHEN $4 THEN interval '1 day' ELSE interval '-1 day' END)`,
      [id, owner, `hash-${id}`, isActive],
    );
  }
  const dead = randomUUID(),
    disabled = randomUUID(),
    live = randomUUID(),
    otherDevice = randomUUID();
  for (const [id, owner, session, enabled] of [
    [dead, user, expired, true],
    [disabled, user, expired, false],
    [live, user, active, true],
    [otherDevice, other, foreign, true],
  ]) {
    await pool.query(
      `INSERT INTO chat.push_devices(id,user_id,session_id,platform,token,token_hash,enabled)
      VALUES($1,$2,$3,'android',$4,$5,$6)`,
      [id, owner, session, `private-${id}`, `hash-${id}`, enabled],
    );
    await pool.query("INSERT INTO chat.push_outbox(device_id) VALUES($1)", [
      id,
    ]);
    await pool.query(
      "INSERT INTO notification.push_outbox(device_id,session_id) VALUES($1,$2)",
      [id, session],
    );
  }
  return {
    user,
    other,
    expired,
    active,
    foreign,
    dead,
    disabled,
    live,
    otherDevice,
  };
}

(process.env.RUN_PUSH_DEVICE_CLEANUP_DB_TESTS === "1"
  ? describe
  : describe.skip)("expired FCM registrations on isolated PostgreSQL", () => {
  beforeAll(async () => {
    directory = mkdtempSync("/tmp/artictern-push-cleanup-");
    execFileSync(
      "initdb",
      [
        "-D",
        `${directory}/data`,
        "--auth=trust",
        "--no-locale",
        "--encoding=UTF8",
      ],
      { stdio: "pipe" },
    );
    execFileSync(
      "pg_ctl",
      [
        "-D",
        `${directory}/data`,
        "-l",
        `${directory}/pg.log`,
        "-o",
        `-k ${directory} -h ''`,
        "-w",
        "start",
      ],
      { stdio: "pipe" },
    );
    pool = new pg.Pool({
      host: directory,
      user: userInfo().username,
      database: "postgres",
      options: "-c timezone=Asia/Kolkata",
    });
    await pool.query(`CREATE SCHEMA auth;CREATE SCHEMA chat;CREATE SCHEMA notification;
      CREATE TABLE auth.sessions(id uuid PRIMARY KEY,user_id uuid NOT NULL,refresh_token_hash text,expires_at timestamp NOT NULL);
      CREATE TABLE chat.push_devices(id uuid PRIMARY KEY,user_id uuid NOT NULL,
        session_id uuid NOT NULL REFERENCES auth.sessions ON DELETE CASCADE,
        platform text,token text,token_hash text UNIQUE,enabled boolean DEFAULT true,updated_at timestamptz DEFAULT now());
      CREATE TABLE chat.push_outbox(id bigserial PRIMARY KEY,device_id uuid REFERENCES chat.push_devices ON DELETE CASCADE);
      CREATE TABLE notification.push_outbox(id bigserial PRIMARY KEY,device_id uuid REFERENCES chat.push_devices ON DELETE CASCADE,
        session_id uuid REFERENCES auth.sessions ON DELETE CASCADE);
      CREATE TABLE chat.chat_messages(id uuid PRIMARY KEY,body text);
      CREATE TABLE notification.notifications(id uuid PRIMARY KEY,body text);
      INSERT INTO chat.chat_messages VALUES(gen_random_uuid(),'unchanged');
      INSERT INTO notification.notifications VALUES(gen_random_uuid(),'unchanged');`);
    cleanup = createPushDeviceCleanup({ database });
  }, 30000);
  afterAll(async () => {
    await pool?.end();
    if (directory) {
      try {
        execFileSync(
          "pg_ctl",
          ["-D", `${directory}/data`, "-m", "fast", "-w", "stop"],
          { stdio: "pipe" },
        );
      } finally {
        rmSync(directory, { recursive: true, force: true });
      }
    }
  });
  beforeEach(async () => {
    await pool.query("TRUNCATE auth.sessions CASCADE");
  });

  test("removes only expired registrations and their outboxes; sessions, active devices and inbox content unchanged", async () => {
    const f = await fixture(),
      sessions = await snapshot("auth.sessions"),
      before = await snapshot("chat.push_devices");
    const messages = await snapshot("chat.chat_messages"),
      notifications = await snapshot("notification.notifications");
    expect(await cleanup()).toEqual({ removed: 2 });
    const after = await snapshot("chat.push_devices");
    expect(after).toEqual(
      before.filter((d) => [f.live, f.otherDevice].includes(d.id)),
    );
    expect(await snapshot("auth.sessions")).toEqual(sessions);
    expect(await snapshot("chat.chat_messages")).toEqual(messages);
    expect(await snapshot("notification.notifications")).toEqual(notifications);
    for (const table of ["chat.push_outbox", "notification.push_outbox"]) {
      expect(
        (await snapshot(table)).map((row) => row.device_id).sort(),
      ).toEqual([f.live, f.otherDevice].sort());
    }
    expect(await cleanup()).toEqual({ removed: 0 });
  });
  test("refreshed session survives with refreshed hash/expiry and its device registration intact", async () => {
    const f = await fixture();
    const client = await pool.connect();
    try {
      await Sessions.updateRefreshToken({
        id: f.expired,
        refreshTokenHash: "refreshed-hash",
        expiresAt: new Date(Date.now() + 86400000),
        client,
      });
    } finally {
      client.release();
    }
    const sessions = await snapshot("auth.sessions"),
      devices = await snapshot("chat.push_devices");
    expect(await cleanup()).toEqual({ removed: 0 });
    expect(await snapshot("auth.sessions")).toEqual(sessions);
    expect(await snapshot("chat.push_devices")).toEqual(devices);
  });
  test("refresh in flight skips locked session then preserves it after commit", async () => {
    const f = await fixture(),
      client = await pool.connect();
    try {
      await client.query("BEGIN");
      await Sessions.updateRefreshToken({
        id: f.expired,
        refreshTokenHash: "rotated",
        expiresAt: new Date(Date.now() + 86400000),
        client,
      });
      expect(await cleanup()).toEqual({ removed: 0 });
      await client.query("COMMIT");
      expect(await cleanup()).toEqual({ removed: 0 });
      expect(await snapshot("chat.push_devices")).toHaveLength(4);
    } finally {
      await client.query("ROLLBACK");
      client.release();
    }
  });
  test("in-flight registration rebind skips locked device and preserves binding to active session", async () => {
    const f = await fixture(),
      client = await pool.connect();
    try {
      await client.query("BEGIN");
      await client.query(
        "UPDATE chat.push_devices SET session_id=$2,token=$3 WHERE id=$1",
        [f.dead, f.active, "rotated-device-token"],
      );
      // The other expired registration may be cleaned, never the locked one.
      expect((await cleanup()).removed).toBeLessThanOrEqual(1);
      await client.query("COMMIT");
      await cleanup();
      expect(
        (
          await pool.query(
            "SELECT session_id,token FROM chat.push_devices WHERE id=$1",
            [f.dead],
          )
        ).rows,
      ).toEqual([{ session_id: f.active, token: "rotated-device-token" }]);
    } finally {
      await client.query("ROLLBACK");
      client.release();
    }
  });
  test("expired session locked by another operation is skipped and retried later", async () => {
    const f = await fixture(),
      client = await pool.connect();
    try {
      await client.query("BEGIN");
      await client.query(
        "SELECT id FROM auth.sessions WHERE id=$1 FOR UPDATE",
        [f.expired],
      );
      expect(await cleanup()).toEqual({ removed: 0 });
      await client.query("COMMIT");
      expect(await cleanup()).toEqual({ removed: 2 });
    } finally {
      await client.query("ROLLBACK");
      client.release();
    }
  });
  test("batch is bounded and concurrent instances eventually drain without removing live siblings", async () => {
    const f = await fixture();
    await pool.query(
      `INSERT INTO chat.push_devices(id,user_id,session_id,platform,token,token_hash)
      SELECT gen_random_uuid(),$1,$2,'android','unused-'||n,'unique-'||n FROM generate_series(1,450)n`,
      [f.user, f.expired],
    );
    expect(await cleanup()).toEqual({ removed: 200 });
    const counts = await Promise.all([cleanup(), cleanup(), cleanup()]);
    expect(counts.every(({ removed }) => removed <= 200)).toBe(true);
    expect(counts.reduce((sum, row) => sum + row.removed, 0)).toBe(252);
    expect(
      (await snapshot("chat.push_devices")).map((row) => row.id).sort(),
    ).toEqual([f.live, f.otherDevice].sort());
    expect(await snapshot("auth.sessions")).toHaveLength(3);
  });
  test("cascade failure rolls back deletions and retry succeeds", async () => {
    await fixture();
    const before = await snapshot("chat.push_devices");
    await pool.query(`CREATE FUNCTION chat.deny_cleanup_test() RETURNS trigger LANGUAGE plpgsql AS $$
      BEGIN RAISE EXCEPTION 'private-token-must-not-be-logged'; END $$;
      CREATE TRIGGER deny_cleanup BEFORE DELETE ON chat.push_outbox FOR EACH ROW EXECUTE FUNCTION chat.deny_cleanup_test();`);
    try {
      await expect(cleanup()).rejects.toThrow();
      expect(await snapshot("chat.push_devices")).toEqual(before);
    } finally {
      await pool.query(
        "DROP TRIGGER deny_cleanup ON chat.push_outbox;DROP FUNCTION chat.deny_cleanup_test()",
      );
    }
    expect(await cleanup()).toEqual({ removed: 2 });
  });
  test("logout cascade behavior remains unchanged without waiting for cleanup", async () => {
    const f = await fixture();
    await pool.query("DELETE FROM auth.sessions WHERE id=$1", [f.active]);
    expect(
      (
        await pool.query("SELECT id FROM chat.push_devices WHERE id=$1", [
          f.live,
        ])
      ).rowCount,
    ).toBe(0);
    expect(
      (
        await pool.query("SELECT id FROM auth.sessions WHERE id=$1", [
          f.foreign,
        ])
      ).rowCount,
    ).toBe(1);
  });
});
