import { Router } from "express";
import profileEmailRouter from './email/profile-email.routes.js';
import profilePhoneRouter from './phone/profile-phone.routes.js';

import UsersController from "./users.controller.js";
import TaggedPostsController from "./controllers/tagged-posts.controller.js";
import AuthMiddleware from "../../middleware/auth.middleware.js";
import validate from "../../middleware/validate.middleware.js";
import memoryMediaUploadMiddleware
  from "./middleware/memory-media-upload.middleware.js";
import profilePhotoUploadMiddleware
  from "./middleware/profile-photo-upload.middleware.js";
import optionalAuthMiddleware from "../../middleware/optional-auth.middleware.js";
import SavedContentController from "./controllers/saved-content.controller.js";
import MemoriesController from "./controllers/memories.controller.js";
import ConnectionsController
  from "./controllers/connections.controller.js";

  import BlocksController
  from "./controllers/blocks.controller.js";
import VisitedPlacesController
  from "./controllers/visited-places.controller.js";

  import ReportsController
  from "../reports/controllers/reports.controller.js";

import {
  reportUserSchema,
} from "../reports/validations/reports.validation.js";

import visitedPlaceVerificationUploadMiddleware
  from "./middleware/visited-place-verification-upload.middleware.js";

import {
  getUserProfileSchema,
  updateMyProfileSchema,
} from "./validations/profile.validation.js";
import {
    getMyPostsSchema,
    getUserPostsSchema,
  } from "./validations/user-posts.validation.js";
import {
  getMySavedPostGroupsSchema,
  getMySavedPostsSchema,
  getUserSavedPlacesSchema,
} from "./validations/saved-content.validation.js";
import {
  deleteMemorySchema,
  getMyMemoriesSchema,
  saveMemorySchema,
} from "./validations/memories.validation.js";

import {
  cancelConnectionRequestSchema,
  getConnectionSuggestionsSchema,
  getIncomingConnectionRequestsSchema,
  getMyConnectionsSchema,
  getUserConnectionsSchema,
  getOutgoingConnectionRequestsSchema,
  removeConnectionSchema,
  respondToConnectionRequestSchema,
  sendConnectionRequestSchema,
} from "./validations/connections.validation.js";

import {
  blockUserSchema,
  getBlockedUsersSchema,
  unblockUserSchema,
} from "./validations/blocks.validation.js";
import {
  getVisitedPlaceVerificationSchema,
  getMyVisitedPlaceVerificationsSchema,
  getMyVisitedPlacesSchema,
  submitVisitedPlaceVerificationSchema,
  updateVisitedCollectionPreferenceSchema,
} from "./validations/visited-places.validation.js";


const router = Router();
router.use(profileEmailRouter);
router.use(profilePhoneRouter);

router.get(
    "/me",
    AuthMiddleware.authenticate,
    UsersController.me
);

//profile update
router.patch(
  "/me/profile",
  AuthMiddleware.authenticate,
  profilePhotoUploadMiddleware,
  validate(updateMyProfileSchema),
  UsersController.updateMyProfile,
);

// Save an owned image, video, or boomerang.
router.post(
  "/me/memories",
  AuthMiddleware.authenticate,
  memoryMediaUploadMiddleware,
  validate(saveMemorySchema),
  MemoriesController.saveMemory,
);

// Get one owned place or city verification submission.
router.get(
  "/me/visited-place-verifications/:verificationId",
  AuthMiddleware.authenticate,
  validate(
    getVisitedPlaceVerificationSchema,
  ),
  VisitedPlacesController
    .getVerification,
);

// Get the authenticated user's private memories.
router.get(
  "/me/memories",
  AuthMiddleware.authenticate,
  validate(getMyMemoriesSchema),
  MemoriesController.getMyMemories,
);

router.delete(
  "/me/memories/:memoryId",
  AuthMiddleware.authenticate,
  validate(deleteMemorySchema),
  MemoriesController.deleteMemory,
);

router.get('/me/tagged-posts', AuthMiddleware.authenticate,
  validate(getMyPostsSchema), TaggedPostsController.list);
router.get('/:username/tagged-posts', optionalAuthMiddleware,
  validate(getUserPostsSchema), TaggedPostsController.list);

router.get(
    "/me/posts",
    AuthMiddleware.authenticate,
    validate(getMyPostsSchema),
    UsersController.getMyPosts
);
router.get(
  "/me/saved-posts/groups",
  AuthMiddleware.authenticate,
  validate(
    getMySavedPostGroupsSchema,
  ),
  SavedContentController
    .getMySavedPostGroups,
);

router.get(
  "/me/saved-posts",
  AuthMiddleware.authenticate,
  validate(getMySavedPostsSchema),
  SavedContentController
    .getMySavedPosts,
);

// List pending requests received by the current user.
router.get(
  "/me/connection-requests/incoming",
  AuthMiddleware.authenticate,
  validate(
    getIncomingConnectionRequestsSchema,
  ),
  ConnectionsController
    .getIncomingConnectionRequests,
);


// List the current user's accepted connections.
router.get(
  "/me/connections",
  AuthMiddleware.authenticate,
  validate(
    getMyConnectionsSchema,
  ),
  ConnectionsController
    .getMyConnections,
);

// List ranked connection suggestions.
router.get(
  "/me/connection-suggestions",
  AuthMiddleware.authenticate,
  validate(
    getConnectionSuggestionsSchema,
  ),
  ConnectionsController
    .getConnectionSuggestions,
);

// List users blocked by the authenticated user.
router.get(
  "/me/blocked-users",
  AuthMiddleware.authenticate,
  validate(
    getBlockedUsersSchema,
  ),
  BlocksController
    .getBlockedUsers,
);


// Verify an attraction and its city using a historical photo.
router.get(
  "/me/visited-place-verifications",
  AuthMiddleware.authenticate,
  validate(
    getMyVisitedPlaceVerificationsSchema,
  ),
  VisitedPlacesController
    .getVerifications,
);

router.post(
  "/me/visited-place-verifications",
  AuthMiddleware.authenticate,
  visitedPlaceVerificationUploadMiddleware,
  validate(
    submitVisitedPlaceVerificationSchema,
  ),
  VisitedPlacesController
    .submitVerification,
);

// Select or deselect a verified city for profile display.
router.patch(
  "/me/visited-collections/:collectionId/preference",
  AuthMiddleware.authenticate,
  validate(
    updateVisitedCollectionPreferenceSchema,
  ),
  VisitedPlacesController
    .updateCollectionPreference,
);


// List verified places visited by the current user.
router.get(
  "/me/visited-places",
  AuthMiddleware.authenticate,
  validate(
    getMyVisitedPlacesSchema,
  ),
  VisitedPlacesController
    .getMyVisitedPlaces,
);

// Remove an accepted connection.
router.delete(
  "/me/connections/:userId",
  AuthMiddleware.authenticate,
  validate(
    removeConnectionSchema,
  ),
  ConnectionsController
    .removeConnection,
);


// List pending requests sent by the current user.
router.get(
  "/me/connection-requests/outgoing",
  AuthMiddleware.authenticate,
  validate(
    getOutgoingConnectionRequestsSchema,
  ),
  ConnectionsController
    .getOutgoingConnectionRequests,
);

// Accept or reject a received connection request.
router.patch(
  "/me/connection-requests/:requestId",
  AuthMiddleware.authenticate,
  validate(
    respondToConnectionRequestSchema,
  ),
  ConnectionsController
    .respondToConnectionRequest,
);

// Cancel a pending request sent by the current user.
router.delete(
  "/me/connection-requests/:requestId",
  AuthMiddleware.authenticate,
  validate(
    cancelConnectionRequestSchema,
  ),
  ConnectionsController
    .cancelConnectionRequest,
);

// Send a connection request to another user.
router.post(
  "/:userId/connection-requests",
  AuthMiddleware.authenticate,
  validate(
    sendConnectionRequestSchema,
  ),
  ConnectionsController
    .sendConnectionRequest,
);


// Report another user's profile.
router.post(
  "/:userId/reports",
  AuthMiddleware.authenticate,
  validate(
    reportUserSchema,
  ),
  ReportsController.reportUser,
);


// Block another user and remove active relationships.
router.post(
  "/:userId/block",
  AuthMiddleware.authenticate,
  validate(
    blockUserSchema,
  ),
  BlocksController.blockUser,
);

// Remove a block created by the authenticated user.
router.delete(
  "/:userId/block",
  AuthMiddleware.authenticate,
  validate(
    unblockUserSchema,
  ),
  BlocksController.unblockUser,
);

// Get another user's profile.
router.get(
  "/:username",
  optionalAuthMiddleware,
  validate(
    getUserProfileSchema,
  ),
  UsersController.getUserProfile,
);

router.get(
  "/:username/connections",
  optionalAuthMiddleware,
  validate(
    getUserConnectionsSchema,
  ),
  ConnectionsController
    .getUserConnections,
);

router.get(
    "/:username/posts",
    optionalAuthMiddleware,
    validate(getUserPostsSchema),
    UsersController.getUserPosts,
  );

router.get(
  "/:username/saved-places",
  optionalAuthMiddleware,
  validate(getUserSavedPlacesSchema),
  SavedContentController
    .getUserSavedPlaces,
);

export default router;
