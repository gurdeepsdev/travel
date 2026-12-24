import Database from "../../database/database-manager.js";

export const PUSH_DEVICE_CLEANUP_BATCH_SIZE = 200;

export function createPushDeviceCleanup({ database = Database } = {}) {
  return async function cleanupExpiredPushDevices() {
    return database.transaction(async (client) => {
      await client.query("SET LOCAL lock_timeout = '1s'");
      await client.query("SET LOCAL statement_timeout = '5s'");
      // Lock both rows: refresh/re-registration must not race a stale expiry snapshot.
      const { rowCount } = await client.query(
        `
        WITH expired AS MATERIALIZED (
          SELECT d.id, d.session_id
          FROM chat.push_devices d
          JOIN auth.sessions s ON s.id = d.session_id
          WHERE s.expires_at <= (clock_timestamp() AT TIME ZONE 'UTC')
          ORDER BY s.expires_at, d.id
          LIMIT $1
          FOR UPDATE OF s, d SKIP LOCKED
        )
        DELETE FROM chat.push_devices d
        USING expired e, auth.sessions s
        WHERE d.id = e.id AND d.session_id = e.session_id
          AND s.id = e.session_id
          AND s.expires_at <= (clock_timestamp() AT TIME ZONE 'UTC')
      `,
        [PUSH_DEVICE_CLEANUP_BATCH_SIZE],
      );
      return { removed: rowCount };
    });
  };
}

export default createPushDeviceCleanup();
