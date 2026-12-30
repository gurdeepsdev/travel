import app from "./app.js";
import {startVisitVerificationOutboxWorker,stopVisitVerificationOutboxWorker} from './realtime/visit-verification-outbox.worker.js';
import {startPushDeviceCleanupWorker,stopPushDeviceCleanupWorker} from './realtime/push-device-cleanup.worker.js';
import {startModerationWorker,stopModerationWorker} from './realtime/moderation.worker.js';
import { startNotificationOutboxWorker, stopNotificationOutboxWorker } from './realtime/notification-outbox.worker.js';
import { startNotificationPushWorker, stopNotificationPushWorker } from './realtime/notification-push.worker.js';
import {startChatPushWorker,stopChatPushWorker} from './realtime/chat-push.worker.js';
import {
  startChatOutboxWorker,
  stopChatOutboxWorker,
} from "./realtime/chat-outbox.worker.js";
import { createServer } from "node:http";

import env from "./config/env.js";

import logger from "./core/logger/logger.js";

import { connectInfrastructure } from "./config/database.js";
import {
  initializeRealtimeServer,
} from "./realtime/realtime-server.js";
import {
  startEngagementOutboxWorker,
  stopEngagementOutboxWorker,
} from "./realtime/engagement-outbox.worker.js";
const PORT = env.APP_PORT;

async function bootstrap() {
  await connectInfrastructure();
  startPushDeviceCleanupWorker();

  const httpServer = createServer(app);
  initializeRealtimeServer(httpServer);
  startVisitVerificationOutboxWorker();
  startEngagementOutboxWorker();
  startChatOutboxWorker();
  startModerationWorker();
  startChatPushWorker();
  startNotificationOutboxWorker();
  startNotificationPushWorker();

  httpServer.listen(PORT, () => {
    logger.info(
      `🚀 Artictern API running on port ${PORT}`
    );
  });

  const shutdown = () => {
    stopVisitVerificationOutboxWorker();
    stopPushDeviceCleanupWorker();
    stopEngagementOutboxWorker();
    stopChatOutboxWorker();
    stopModerationWorker();
    stopChatPushWorker();
    stopNotificationOutboxWorker();
    stopNotificationPushWorker();
    httpServer.close();
  };

  process.once("SIGTERM", shutdown);
  process.once("SIGINT", shutdown);
}

bootstrap();
