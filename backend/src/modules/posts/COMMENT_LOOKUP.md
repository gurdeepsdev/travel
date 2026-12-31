# Targeted comment lookup and comment-author liked lists

Local implementation; not pushed or deployed. No migration, environment change, login/token change or provider configuration required.

## Targeted lookup

```http
GET /api/v1/comments/{commentId}
Authorization: Bearer <existing app access token>
```

Use the `commentId` from notification navigation/push metadata or a comment item. Works for a top-level comment or reply, regardless of pagination, creation date or feed position. No query parameters or nonempty body are accepted. Successful responses use `Cache-Control: private, no-store`.

Response example (standard requestId/timestamp metadata omitted):

```json
{
  "success": true,
  "message": "Comment fetched successfully.",
  "data": {
    "comment": {
      "id": "0044c566-a39a-40a1-9b90-a7d256ef32f9",
      "postId": "44444444-4444-4444-8444-444444444444",
      "comment": "Great place!",
      "parentCommentId": null,
      "isReply": false,
      "likeCount": 2,
      "replyCount": 1,
      "viewerHasLiked": false,
      "viewerIsAuthor": true,
      "canViewLikes": true,
      "createdAt": "2026-12-31T10:00:00.000Z",
      "updatedAt": "2026-12-31T10:00:00.000Z",
      "author": {
        "id": "a4bfc312-1065-4377-adf7-98792cd212a3",
        "username": "comment_author",
        "displayName": "Comment Author",
        "isVerified": false,
        "profilePhoto": null,
        "relationship": {"status":"SELF","connectionId":null,"requestId":null}
      }
    }
  }
}
```

The returned shape reuses existing comment mapping. `canViewLikes` is added only to this new lookup response; existing list/create/delete/like response fields are unchanged. It is true for the comment author or containing post owner, never an access token. The liked-list endpoint always revalidates access.

For replies, `parentCommentId` is populated. Fetch the parent using the same endpoint if needed; no parent body or private sibling comments are embedded. A parent that has become inaccessible must not be displayed from stale cache. Parent deletion cascades to replies according to existing database behavior.

Errors: 400 for malformed ID/unknown query/body fields; 401 for missing/invalid authentication; 404 `COMMENT.NOT_FOUND` for missing/deleted/blocked/private-inaccessible targets. Do not reveal whether a hidden comment exists. Database/infrastructure errors are not disguised as 404.

## Liked list

```http
GET /api/v1/comments/{commentId}/likes?limit=20
Authorization: Bearer <existing app access token>
```

Existing endpoint now allows **comment author OR post owner**. Other viewers still get 404 even on public posts. Comment authors must still be able to access the post: a private post requires its owner or an accepted connection; blocks in either direction against the post owner or comment author deny access. Ownership is not a bypass around visibility/block checks.

The response remains `data:{commentId,likeCount,users,pagination}`; each users item retains existing id/likedAt/user fields. Use `pagination.nextCursor` unchanged for the next request. Do not use users.length as the canonical like count: blocked likers are omitted while likeCount stays canonical. No new liker identities/profile fields are exposed. The final liker query rechecks role/visibility/blocks as well as the initial authorization context.

## Frontend notification-tap flow

1. For COMMENT targets, take commentId from navigation.params/push data and call targeted lookup with the logged-in app token. Actor ID is not the target.
2. Use returned postId to open the authorized post. Open comments and insert/update the fetched comment by ID in the local list without duplicating it or altering server pagination cursors.
3. If parentCommentId exists, load permitted parent context, expand its thread and highlight the target reply. Otherwise highlight the top-level target. Do not repeatedly paginate merely to find it.
4. When canViewLikes is true, tapping likeCount opens the existing paginated liked list. Other viewers must not see the action. A changed permission on the next request can still return 404; dismiss the unavailable sheet safely.
5. A 404 means unavailable/deleted/hidden, not retry indefinitely or fall back to the actor's profile. A 401 uses existing refresh/login handling. Cancel stale in-flight fetches on account switch or newer navigation.

This endpoint does not itself scroll a phone UI, mark notifications read, reset badges, or mutate comments/likes. Continue the existing notification read API separately on tap. Notification payload and existing reaction/notification deduplication behavior are unchanged.

## Verification

```sh
cd backend
RUN_COMMENT_READ_DB_TESTS=1 npm test -- --runInBand --watchman=false \
  tests/integration/posts/comment-read.test.js \
  tests/unit/posts/comment-likes.service.test.js \
  tests/unit/posts/post-comments.service.test.js \
  tests/unit/posts/comment-read-contract.test.js \
  --coverage=false --reporters=default
```

The integration suite creates/removes its own disposable local PostgreSQL cluster. It tests author/owner/outsider access, private connections, both block directions, hidden liker filtering, microsecond pagination, deleted/missing targets, reply lookup outside loaded pages, auth/input validation and read-only behavior. No UAT requests or live user changes are needed. Swagger is updated in posts.openapi.yaml, today-apis.yaml and today-apis.bundle.yaml.

The targeted operation/schema is validated independently in all three specifications; the standalone posts spec is also bundled. Full consolidated-spec bundling currently encounters a pre-existing unresolved `#/components/responses/ValidationFailed` reference outside this task; it is not changed here.
