import { jest } from "@jest/globals";
import { createPushDeviceCleanup } from "../../../src/modules/chat/push-device-cleanup.service.js";
import { createPushDeviceCleanupWorker } from "../../../src/realtime/push-device-cleanup.worker.js";

test("cleanup is bounded, transactional and changes only device registrations", async () => {
  const query = jest.fn().mockResolvedValue({ rowCount: 2 });
  const transaction = jest.fn((fn) => fn({ query }));
  expect(
    await createPushDeviceCleanup({ database: { transaction } })(),
  ).toEqual({ removed: 2 });
  expect(transaction).toHaveBeenCalledTimes(1);
  const [sql, params] = query.mock.calls[2];
  expect(params).toEqual([200]);
  expect(sql).toContain("FOR UPDATE OF s, d SKIP LOCKED");
  expect(sql).toContain("d.session_id = e.session_id");
  expect(sql).toContain("DELETE FROM chat.push_devices");
  expect(sql).not.toMatch(/(?:UPDATE|DELETE FROM) auth.sessions/);
});
test("database failure propagates for rollback", async () => {
  const database = {
    transaction: async () => {
      throw Error("db failure");
    },
  };
  await expect(createPushDeviceCleanup({ database })()).rejects.toThrow(
    "db failure",
  );
});

describe("cleanup worker", () => {
  beforeEach(() => jest.useFakeTimers());
  afterEach(() => jest.useRealTimers());
  const log = () => ({ info: jest.fn(), error: jest.fn() });
  test("runs at startup and every minute; start/stop are idempotent", async () => {
    const cleanup = jest.fn().mockResolvedValue({ removed: 0 }),
      worker = createPushDeviceCleanupWorker({ cleanup, log: log() });
    worker.start();
    worker.start();
    await Promise.resolve();
    expect(cleanup).toHaveBeenCalledTimes(1);
    await jest.advanceTimersByTimeAsync(60_000);
    expect(cleanup).toHaveBeenCalledTimes(2);
    worker.stop();
    worker.stop();
    await jest.advanceTimersByTimeAsync(120_000);
    expect(cleanup).toHaveBeenCalledTimes(2);
    expect(jest.getTimerCount()).toBe(0);
  });
  test("overlap skipped while a pass is in flight", async () => {
    let finish;
    const cleanup = jest.fn(
      () =>
        new Promise((resolve) => {
          finish = resolve;
        }),
    );
    const worker = createPushDeviceCleanupWorker({ cleanup, log: log() });
    worker.start();
    await jest.advanceTimersByTimeAsync(120_000);
    expect(cleanup).toHaveBeenCalledTimes(1);
    finish({ removed: 0 });
    await Promise.resolve();
    worker.stop();
  });
  test("failure is sanitized and the next pass retries; log count only on deletion", async () => {
    const logs = log(),
      cleanup = jest
        .fn()
        .mockRejectedValueOnce(Error("private FCM token"))
        .mockResolvedValue({ removed: 3 });
    const worker = createPushDeviceCleanupWorker({ cleanup, log: logs });
    worker.start();
    await Promise.resolve();
    await jest.advanceTimersByTimeAsync(60_000);
    worker.stop();
    expect(cleanup).toHaveBeenCalledTimes(2);
    expect(logs.error).toHaveBeenCalledWith(
      { code: "PUSH_DEVICE_CLEANUP_FAILED" },
      expect.any(String),
    );
    expect(JSON.stringify(logs.error.mock.calls)).not.toContain(
      "private FCM token",
    );
    expect(logs.info).toHaveBeenCalledWith({ removed: 3 }, expect.any(String));
  });
});
