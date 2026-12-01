# Message reactors

`GET /api/v1/chat/conversations/{conversationId}/messages/{messageId}/reactions?limit=20`

Requires a bearer token and current conversation access. Removed members and
outsiders cannot fetch identities. Existing direct/group/community access and
blocking rules apply. Direct message requests must be accepted. A community member
may read even when only admins can send.

Standard success envelope contains:

```json
{
  "conversationId": "11111111-1111-4111-8111-111111111111",
  "messageId": "22222222-2222-4222-8222-222222222222",
  "reactions": [{
    "id": "33333333-3333-4333-8333-333333333333",
    "reaction": "👍",
    "createdAt": "2026-12-01T10:00:00.000Z",
    "user": {
      "id": "44444444-4444-4444-8444-444444444444",
      "username": "example",
      "displayName": "Example User",
      "profilePhoto": null
    }
  }],
  "pagination": { "hasMore": false, "nextCursor": null }
}
```

- Render the emoji from `reaction`, the name from `user.displayName` (fall back
  to username), and the photo from `user.profilePhoto.url`.
- Photo shape is `{assetId,url,mimeType}` or null. Resolve relative URLs against
  the configured API origin, use normal authenticated media delivery, and show
  the existing avatar placeholder for missing/failed images.
- `limit` is 1–50, default 20. URL-encode `nextCursor` for subsequent pages.
- Optional `reaction` filter supports 👍, ❤️, 😂, 😮, 😢 and 🙏. URL-encode it.
  Reset pagination when the emoji filter or message changes.
- Order is reaction time descending, then reaction UUID descending. Each user has
  their existing single current reaction; a changed emoji moves to its updated
  reaction time. Pagination is a current-state feed, not a frozen cross-page
  snapshot; refresh from page one after a reaction changes.
- Refresh on the existing `chat.updated` reaction event or when reopening the
  reactors sheet. Do not add listeners repeatedly or change reaction mutation APIs.
- Deleted/hidden messages, removed membership and inaccessible conversations
  return 404. Unaccepted message requests return 403. Invalid parameters/cursor
  return 400; missing authentication returns 401.
- Inactive accounts, deleted profiles and reactors blocked by/involving the viewer
  are omitted. Stored reactions by former participants can remain visible to
  current authorized participants as historical message activity.

This endpoint does not mark messages read, emit events, alter reactions, change
membership or send notifications. Existing PUT/DELETE reaction behavior is unchanged.
No migration or environment changes are required.
