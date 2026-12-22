import { Router } from "express";
import supportRoutes from '../modules/support/support.routes.js';
import linguaScoreShareRoutes from '../modules/lingua/sharing/score-share.routes.js';
import dashboardReportsRoutes from '../modules/reports/dashboard/routes.js';
import dashboardModerationRoutes from '../modules/moderation/dashboard/routes.js';
import entityReportRoutes from '../modules/reports/dashboard/submission.js';
import dashboardAppUsersRoutes from '../modules/users/dashboard-app-users/routes.js';
import chatRoutes from "../modules/chat/chat.routes.js";
import communityRoutes from "../modules/community/community.routes.js";
import notificationRoutes from "../modules/notifications/notification.routes.js";

import healthRoutes from "./health.routes.js";
import docsRoutes from "./docs.routes.js";
import searchRoutes from '../modules/search/search.routes.js';
import dashboardVisitReviewRoutes from '../modules/users/visit-review/dashboard.routes.js';
import testRoutes from "./test.routes.js";
import authRoutes from "../modules/auth/auth.routes.js";
import usersRoutes from "../modules/users/users.routes.js";
import userSettingsRoutes from "../modules/users/settings/user-settings.routes.js";
import visitReviewRoutes from "../modules/users/visit-review/visit-review.routes.js";
import visitedCityRoutes from "../modules/itinerary/visited-city/visited-city.routes.js";
import postsRoutes from "../modules/posts/posts.routes.js";
import commentsRoutes from "../modules/posts/comments.routes.js";
import mediaRoutes from "../modules/media/media.routes.js";
import exploreRoutes
  from "../modules/explore/explore.routes.js";
import itineraryRoutes
  from "../modules/itinerary/itinerary.routes.js";
import groupsRoutes
  from "../modules/groups/groups.routes.js";
import linguaRoutes
  from "../modules/lingua/lingua.routes.js";

import {appRouter as accountDeletionApp,createAdminRouter as accountDeletionAdmin} from '../modules/users/account-deletion/account-deletion.routes.js';
import {authenticateAccountDeletionDashboard} from '../modules/users/account-deletion/dashboard-auth.js';
const router = Router();
router.use('/support/tickets',supportRoutes);
router.use('/lingua',linguaScoreShareRoutes);
router.use('/integrations/dashboard/app-moderation',dashboardModerationRoutes);
router.use('/integrations/dashboard/app-reports',dashboardReportsRoutes);
router.use('/',entityReportRoutes);
router.use('/integrations/dashboard/app-users',dashboardAppUsersRoutes);
router.use('/users/me/account-deletion-requests',accountDeletionApp);
router.use('/admin/account-deletion-requests',accountDeletionAdmin());
router.use('/integrations/dashboard/account-deletion-requests',accountDeletionAdmin(authenticateAccountDeletionDashboard));
router.use('/',searchRoutes);
router.use('/integrations/dashboard/visit-verifications',dashboardVisitReviewRoutes);
router.use("/admin/visit-verifications", visitReviewRoutes);
router.use("/notifications", notificationRoutes);
router.use("/chat", chatRoutes);
router.use("/", communityRoutes);

router.use("/health", healthRoutes);
router.use("/docs", docsRoutes);

router.use("/test", testRoutes);
router.use("/auth", authRoutes);
router.use("/users", userSettingsRoutes);
router.use("/users", visitedCityRoutes);
router.use("/users", usersRoutes);
router.use("/posts", postsRoutes);
router.use("/comments", commentsRoutes);
router.use(
  "/media",
  mediaRoutes,
);
router.use(
  "/explore",
  exploreRoutes,
);
router.use(
  "/itineraries",
  itineraryRoutes,
);
router.use(
  "/lingua",
  linguaRoutes,
);
router.use("/", groupsRoutes);


export default router;
