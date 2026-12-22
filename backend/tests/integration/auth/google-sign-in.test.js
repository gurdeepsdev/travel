import pg from "pg";
import { execFileSync } from "node:child_process";
import { mkdtempSync, rmSync, readFileSync } from "node:fs";
import { userInfo } from "node:os";
import { createRequire } from "node:module";
import { createGoogleSignIn } from "../../../src/modules/auth/google/google.service.js";

const yaml = createRequire(import.meta.url)("js-yaml");
test.each([
  "today-apis.yaml",
  "today-apis.bundle.yaml",
  "platform-core.openapi.yaml",
])(
  "Google Swagger contract is separate and configuration-pending: %s",
  (file) => {
    const doc = yaml.load(
      readFileSync(new URL(`../../../${file}`, import.meta.url), "utf8"),
    );
    const endpoint = doc.paths["/auth/google"].post;
    expect(endpoint.security).toEqual([]);
    expect(
      endpoint.requestBody.content["application/json"].schema.required,
    ).toEqual(["idToken"]);
    for (const status of ["200", "400", "401", "403", "409", "429", "503"])
      expect(endpoint.responses[status]).toBeDefined();
    expect(doc.paths["/auth/verify-otp"]).toBeDefined();
  },
);

let pool, directory;
const database = {
  transaction: async (fn) => {
    const client = await pool.connect();
    try {
      await client.query("BEGIN");
      const result = await fn(client);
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
const jwt = {
  generateAccessToken: () => "app-access",
  generateRefreshToken: () => "app-refresh",
};
const loginFor = (subject) =>
  createGoogleSignIn({
    database,
    jwt,
    hash: () => "hash",
    verify: async () => ({ subject, email: `${subject}@gmail.com` }),
  });
(process.env.RUN_GOOGLE_SIGN_IN_DB_TESTS === "1" ? describe : describe.skip)(
  "Google sign-in on isolated PostgreSQL",
  () => {
    beforeAll(async () => {
      directory = mkdtempSync("/tmp/artictern-google-sign-in-");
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
      });
      await pool.query(`CREATE SCHEMA auth;CREATE SCHEMA users;
      CREATE TABLE auth.users(id uuid PRIMARY KEY DEFAULT gen_random_uuid(),status text NOT NULL);
      CREATE TABLE auth.identities(id uuid PRIMARY KEY DEFAULT gen_random_uuid(),user_id uuid REFERENCES auth.users,
        provider varchar(50),provider_identifier varchar(255),is_verified boolean,is_primary boolean,UNIQUE(provider,provider_identifier));
      CREATE TABLE users.profiles(user_id uuid PRIMARY KEY REFERENCES auth.users,username varchar(50) UNIQUE,email text);
      CREATE TABLE auth.sessions(id uuid PRIMARY KEY,user_id uuid REFERENCES auth.users,refresh_token_hash text,
        device_name varchar(50),device_type varchar(100),ip_address text,user_agent text,expires_at timestamp);
      CREATE TABLE auth.login_history(user_id uuid REFERENCES auth.users,identifier text,provider text,ip_address text,user_agent text,status text);
      CREATE TABLE auth.security_events(user_id uuid REFERENCES auth.users,event_type text,ip_address text,user_agent text,metadata jsonb);
      CREATE TABLE users.account_moderation_restrictions(user_id uuid REFERENCES auth.users,kind text,expires_at timestamptz);`);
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
      await pool.query("TRUNCATE auth.users CASCADE");
    });
    const count = async (table) =>
      Number((await pool.query(`SELECT count(*) FROM ${table}`)).rows[0].count);
    test("concurrent first login creates one identity/profile but separate sessions", async () => {
      const login = loginFor("same"),
        results = await Promise.all(
          Array.from({ length: 5 }, () =>
            login({
              idToken: "google-token",
              deviceName: "Pixel",
              deviceType: "android",
            }),
          ),
        );
      expect(new Set(results.map((r) => r.user.id)).size).toBe(1);
      for (const table of ["auth.users", "auth.identities", "users.profiles"])
        expect(await count(table)).toBe(1);
      for (const table of [
        "auth.sessions",
        "auth.login_history",
        "auth.security_events",
      ])
        expect(await count(table)).toBe(5);
      expect(JSON.stringify(results)).not.toMatch(
        /google-token|refresh_token_hash/,
      );
      expect(
        (
          await pool.query(
            "SELECT provider,provider_identifier,is_primary FROM auth.identities",
          )
        ).rows[0],
      ).toEqual({
        provider: "google",
        provider_identifier: "same",
        is_primary: true,
      });
    });
    test.each(["identity", "profile"])(
      "existing %s email does not link or create an account",
      async (type) => {
        const {
          rows: [user],
        } = await pool.query(
          "INSERT INTO auth.users(status) VALUES('ACTIVE') RETURNING *",
        );
        await pool.query(
          "INSERT INTO users.profiles(user_id,username,email) VALUES($1,$2,$3)",
          [
            user.id,
            "existing",
            type === "profile" ? "collision@gmail.com" : null,
          ],
        );
        if (type === "identity")
          await pool.query(
            "INSERT INTO auth.identities(user_id,provider,provider_identifier,is_primary) VALUES($1,'email','collision@gmail.com',true)",
            [user.id],
          );
        await expect(
          loginFor("collision")({ idToken: "token" }),
        ).rejects.toMatchObject({ statusCode: 409 });
        expect(await count("auth.users")).toBe(1);
        expect(await count("auth.sessions")).toBe(0);
      },
    );
    test("suspended and frozen users cannot create additional sessions", async () => {
      const login = loginFor("restricted"),
        first = await login({ idToken: "token" });
      await pool.query("UPDATE auth.users SET status='SUSPENDED'");
      await expect(login({ idToken: "token" })).rejects.toMatchObject({
        statusCode: 403,
      });
      await pool.query("UPDATE auth.users SET status='ACTIVE'");
      await pool.query(
        "INSERT INTO users.account_moderation_restrictions(user_id,kind,expires_at) VALUES($1,'FREEZE',now()+interval '1 day')",
        [first.user.id],
      );
      await expect(login({ idToken: "token" })).rejects.toMatchObject({
        statusCode: 403,
      });
      expect(await count("auth.sessions")).toBe(1);
    });
    test("audit failure rolls back new user identity profile and session", async () => {
      await pool.query(
        "ALTER TABLE auth.security_events ADD CONSTRAINT deny_test CHECK(event_type <> 'LOGIN_SUCCESS')",
      );
      try {
        await expect(
          loginFor("rollback")({ idToken: "token" }),
        ).rejects.toThrow();
        for (const table of [
          "auth.users",
          "auth.identities",
          "users.profiles",
          "auth.sessions",
          "auth.login_history",
        ])
          expect(await count(table)).toBe(0);
      } finally {
        await pool.query(
          "ALTER TABLE auth.security_events DROP CONSTRAINT deny_test",
        );
      }
    });
  },
);
