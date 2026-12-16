# Post details

`GET /api/v1/posts/{postId}` requires the app user's Bearer access token and a UUID post ID. No query parameters or request body.

Success: HTTP 200, `{"success":true,"message":"Post fetched successfully.","data":{"post":{...}}}` plus the standard request metadata.

`data.post` is the existing feed post object from `users/repositories/posts.repository.js#getPostsByIds`, including author, media, caption, location, engagement, viewer flags and repost/original information when available. No separate mapper or alternate privacy rules are introduced. Repost originals remain nullable when inaccessible.

Visibility, accepted connections, bidirectional blocks, deleted posts and owner-profile filtering use the existing feed SQL. Missing, deleted and inaccessible posts all return HTTP 404 `POST.NOT_FOUND`; invalid UUID, extra query/body fields return 400; missing/invalid/expired authentication follows existing 401 behavior. No read receipts, engagement counts or data are changed by fetching details.

```sh
curl -fsS 'https://apitest.artictern.com/api/v1/posts/<post-uuid>' \
  -H "Authorization: Bearer $ACCESS_TOKEN"
```

No migration or deployment configuration required.
