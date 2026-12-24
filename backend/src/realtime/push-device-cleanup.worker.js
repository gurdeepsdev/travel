import cleanupExpiredPushDevices from "../modules/chat/push-device-cleanup.service.js";
import logger from "../core/logger/logger.js";

export const PUSH_DEVICE_CLEANUP_INTERVAL_MS = 60_000;

export function createPushDeviceCleanupWorker({
  cleanup = cleanupExpiredPushDevices,
  log = logger,
} = {}) {
  let timer,
    processing = false;

  async function process() {
    if (processing) {
      return;
    }
    processing = true;
    try {
      const { removed } = await cleanup();
      if (removed) {
        log.info({ removed }, "Expired-session push registrations removed.");
      }
    } catch {
      // Do not log database errors that could contain registration credentials.
      log.error(
        { code: "PUSH_DEVICE_CLEANUP_FAILED" },
        "Push registration cleanup failed; next cycle will retry.",
      );
    } finally {
      processing = false;
    }
  }

  function start() {
    if (timer) {
      return;
    }
    timer = setInterval(() => void process(), PUSH_DEVICE_CLEANUP_INTERVAL_MS);
    timer.unref();
    void process();
  }

  function stop() {
    clearInterval(timer);
    timer = undefined;
  }

  return { start, stop, process };
}

const worker = createPushDeviceCleanupWorker();
export const startPushDeviceCleanupWorker = worker.start;
export const stopPushDeviceCleanupWorker = worker.stop;
