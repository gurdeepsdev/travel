import { Router } from "express";
import PostDetailsController from './controllers/post-details.controller.js';
import {getPostDetailsSchema} from './validations/post-details.validation.js';

import AuthMiddleware from "../../middleware/auth.middleware.js";
import validate from "../../middleware/validate.middleware.js";

import PostReactionsController from "./controllers/post-reactions.controller.js";
import PostBeenThereController from "./controllers/post-been-there.controller.js";
import PostCommentsController from "./controllers/post-comments.controller.js";
import PostSavesController from "./controllers/post-saves.controller.js";
import PostCreateController from "./controllers/post-create.controller.js";
import PostDeleteController
  from "./controllers/post-delete.controller.js";
import PostVisibilityController
  from "./controllers/post-visibility.controller.js";
import PostRepostsController
  from "./controllers/post-reposts.controller.js";
import PostEngagementController
  from "./controllers/post-engagement.controller.js";
import ReportsController
  from "../reports/controllers/reports.controller.js";

import {
  reportPostSchema,
} from "../reports/validations/reports.validation.js";

import postMediaUploadMiddleware from "./middleware/post-media-upload.middleware.js";
import {
  getPostBeenThereSchema,
  removePostBeenThereSchema,
  setPostBeenThereSchema,
} from "./validations/post-been-there.validation.js";

import {
  getPostReactionsSchema,
  removePostReactionSchema,
  setPostReactionSchema,
} from "./validations/post-reactions.validation.js";

import optionalAuthMiddleware from "../../middleware/optional-auth.middleware.js";

import {
  createPostCommentSchema,
  getPostCommentsSchema,
} from "./validations/post-comments.validation.js";

import {
  removeSavedPostSchema,
  savePostSchema,
} from "./validations/post-saves.validation.js";


import {
  createPostSchema,
} from "./validations/post-create.validation.js";

import {
  deletePostSchema,
} from "./validations/post-delete.validation.js";
import {
  updatePostVisibilitySchema,
} from "./validations/post-visibility.validation.js";

import {
  removePostRepostSchema,
  setPostRepostSchema,
} from "./validations/post-reposts.validation.js";
import {
  getPostEngagementBatchSchema,
} from "./validations/post-engagement.validation.js";

const router = Router();

router.get('/:postId',AuthMiddleware.authenticate,validate(getPostDetailsSchema),PostDetailsController.get);

router.post(
  "/engagement/batch",
  AuthMiddleware.authenticate,
  validate(getPostEngagementBatchSchema),
  PostEngagementController.getBatch,
);

// Create a post with uploaded or existing media.
router.post(
  "/",
  AuthMiddleware.authenticate,
  postMediaUploadMiddleware,
  validate(createPostSchema),
  PostCreateController.createPost,
);

// Soft-delete a post owned by the authenticated user.
router.delete(
  "/:postId",
  AuthMiddleware.authenticate,
  validate(deletePostSchema),
  PostDeleteController.deletePost,
);

router.patch(
  "/:postId/visibility",
  AuthMiddleware.authenticate,
  validate(
    updatePostVisibilitySchema,
  ),
  PostVisibilityController
    .updateVisibility,
);

router.put(
  "/:postId/repost",
  AuthMiddleware.authenticate,
  validate(setPostRepostSchema),
  PostRepostsController.setRepost,
);

router.delete(
  "/:postId/repost",
  AuthMiddleware.authenticate,
  validate(removePostRepostSchema),
  PostRepostsController.removeRepost,
);

//add reaction
router.put(
  "/:postId/reaction",
  AuthMiddleware.authenticate,
  validate(setPostReactionSchema),
  PostReactionsController.setReaction,
);

//remove reaction
router.delete(
  "/:postId/reaction",
  AuthMiddleware.authenticate,
  validate(removePostReactionSchema),
  PostReactionsController.removeReaction,
);

//add been there
router.put(
    "/:postId/been-there",
    AuthMiddleware.authenticate,
    validate(setPostBeenThereSchema),
    PostBeenThereController.setBeenThere,
  );

  //remove been there
  router.delete(
    "/:postId/been-there",
    AuthMiddleware.authenticate,
    validate(removePostBeenThereSchema),
    PostBeenThereController.removeBeenThere,
  );

  //add comments
  router.post(
    "/:postId/comments",
    AuthMiddleware.authenticate,
    validate(createPostCommentSchema),
    PostCommentsController.createComment,
  );

//get reactions 
  router.get(
  "/:postId/reactions",
  optionalAuthMiddleware,
  validate(getPostReactionsSchema),
  PostReactionsController
    .getPostReactions,
);

//get been there
router.get(
  "/:postId/been-there",
  optionalAuthMiddleware,
  validate(getPostBeenThereSchema),
  PostBeenThereController
    .getPostBeenThere,
);


// Get top-level comments for a post.
router.get(
  "/:postId/comments",
  optionalAuthMiddleware,
  validate(getPostCommentsSchema),
  PostCommentsController.getPostComments,
);



// Save or reactivate a post.
router.put(
  "/:postId/saved",
  AuthMiddleware.authenticate,
  validate(savePostSchema),
  PostSavesController.savePost,
);

// Remove a saved post.
router.delete(
  "/:postId/saved",
  AuthMiddleware.authenticate,
  validate(removeSavedPostSchema),
  PostSavesController.removeSavedPost,
);

// Report an accessible post.
router.post(
  "/:postId/reports",
  AuthMiddleware.authenticate,
  validate(
    reportPostSchema,
  ),
  ReportsController.reportPost,
);

export default router;
