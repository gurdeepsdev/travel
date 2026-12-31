# Notification lifecycle corrections

Local implementation only. Apply `110_notification_lifecycle.sql` after existing notification migrations 093/094 and visit migrations 095/099/109 before starting this backend. No environment, OTP, Google, relay, membership permissions or badge configuration changes.

## Behavior matrix

| Report | Behavior |
|---|---|
| Comment/delete/re-comment spam | One alert per recipient, actor, post and thread in a five-minute window. Deletion does not reset it; concurrent inserts serialize through a unique key. Comments after expiry can alert again. Other actors/posts/reply threads are independent. CRUD/counts are unchanged. |
| Group invitation accepted | One `GROUP_MEMBER_JOINED` to inviter, GROUPS category, group target, "Joined successfully" copy. Acceptance retry is silent. |
| Community invitation tap | `COMMUNITY_INVITATIONS`, communityId/invitationId; link `/community/{communityId}/invitations/{invitationId}`. Refetch state before accept/reject. |
| Community invitation accepted | One `COMMUNITY_MEMBER_JOINED` to inviter, community target and joined-successfully copy; not actor profile. |
| Private community join request | One `COMMUNITY_JOIN_REQUEST_RECEIVED` per request and active admin recipient. `COMMUNITY_JOIN_REQUESTS` includes communityId/requestId. Existing admin-only review permission is unchanged. Pending retries are silent. |
| Direct/group/community human message | Durable inbox entry + `notification.created`, alongside existing `chat.updated`/replay and chat push transport. Sender excluded; retries reuse message identity. Community/group retain `GROUP_MESSAGE_RECEIVED`, direct uses `DIRECT_MESSAGE_RECEIVED`. |
| SYSTEM join notice | Retained as a chat timeline event and `chat.updated`, not human-message push/inbox. Dedicated membership notification supplies joined copy. Other SYSTEM notices also remain timeline-only, not false new-message alerts. |
| Message tap | `CHAT` and `/chat/{conversationId}` for all conversation types. Group/community IDs are extra context, not substitutes for conversationId. |
| Visible conversation | Session-scoped foreground presence suppresses new inbox alerts and queued chat pushes across that user's devices. Chat delivery/replay/read updates continue. Read cursors/receipts, mute/archive, hidden messages, blocks and current access are checked. |
| Manual PLACE review | `PLACE_PHOTO_VERIFIED`/`PLACE_PHOTO_REJECTED`, inbox + generic push, same review transaction and stable review key. Null actor avoids disclosing admin identity. `visit.verification.updated` remains independent of preferences. CITY/automatic-camera behavior unchanged. |
| Settings off | Category preferences apply to both transports. CHAT push is checked at enqueue and dispatch; generic push rechecks its category. Queued realtime alerts recheck inApp preference. Stored history/read state is retained, not erased or backfilled. |

Comment windows are shared by top-level comments on a post; each reply parent defines its own thread. Suppressed comments still save. Window and notification journal roll back together on failure. Old notifications are not deleted.

Membership/verification producers commit with business changes. Chat inbox production commits in the existing durable chat outbox transaction. Generic push excludes CHAT to avoid duplicate transport sends. Dispatch rechecks membership/admin status for new community/group alerts and current evidence/decision for verification. Resolved requests and superseded reviews can retain inbox history without a delayed popup/push.

## Frontend contract

Use `navigation.screen`/`navigation.params` for inbox/socket events; use `navigationScreen` plus string IDs for push data. Never open actorId/actorUsername unless destination is explicitly USER_PROFILE. Actor data is display metadata.

```json
{"screen":"CHAT","params":{"conversationId":"<uuid>","communityId":"<uuid>"}}
{"screen":"COMMUNITY_INVITATIONS","params":{"communityId":"<uuid>","invitationId":"<uuid>"}}
{"screen":"COMMUNITY_JOIN_REQUESTS","params":{"communityId":"<uuid>","requestId":"<uuid>"}}
{"screen":"VISIT_VERIFICATION","params":{"verificationId":"<submission uuid>","placeId":"<poi uuid>"}}
```

Verification opens the existing owned `GET /users/me/visited-place-verifications/{verificationId}`. No evidence URLs/rejection reason in notification payload. Joined alerts open GROUP/COMMUNITY, not joining-user profile. Refetch invitation/request state and use existing authorized actions. Resolved/inaccessible targets show an unavailable state, not bypass permissions.

### Visible-conversation heartbeat

```http
PUT /api/v1/chat/conversations/{conversationId}/presence
Authorization: Bearer <existing app access token>
Content-Type: application/json

{"active":true}
```

```json
{"success":true,"message":"Conversation presence updated.","data":{"active":true,"expiresInSeconds":45}}
```

Send immediately on entering/resuming/reconnecting **while this conversation is visible and app foregrounded**, then every 15 seconds. On screen leave/background/account switch, stop heartbeat and send active=false (expiresInSeconds 0). A lost/terminated app expires after 45 seconds. Do not heartbeat merely because a socket is connected. Any valid active session suppresses conversation alerts for that user across devices.

Continue existing read updates when messages are rendered. Presence is not a read receipt and never marks unseen messages read. User/session IDs come only from authenticated context. Existing accepted-conversation access is rechecked. On 401 use the existing token refresh flow; on 404 stop heartbeat and handle unavailable access. Heartbeat failure must not stop chat.

Frontend should also suppress local banners for the currently viewed conversation and obey settings. Backend cannot retract a push already accepted by FCM. Navigation and heartbeat require frontend integration; backend changes alone cannot replace those handlers. Keep listening for `chat.updated` and replay even when notification alerts are disabled. Do not show a second local banner from chat.updated when notification.created/push already handles it.

### Settings

Continue `PATCH /notifications/preferences`: inApp and push are independent. A single "all notifications off" toggle must submit both false for **every category returned by GET /notifications/preferences**, including CHAT/GROUPS/VERIFICATION. OS permission is not a backend preference write. Existing inbox history remains readable. Message transport, replay, read state and verification state refresh stay active. Queued but not yet dispatched alerts honor changed settings; in-flight network deliveries cannot be recalled.

## Migration, rollback and tests

Migration 110 is additive/repeatable: `notification.comment_alert_windows` and `chat.notification_presence`. Bounded background cleanup removes expired presence older than one day and windows older than seven days, not message/review/notification history. Pending unread chat events at rollout can create inbox entries; there is no historical completed-event/review backfill. Rollback to the previous image and leave additive tables intact; do not restore the full database over newer writes.

```sh
cd backend
RUN_NOTIFICATION_DB_TESTS=1 RUN_COMMUNITY_DB_TESTS=1 RUN_VISIT_REVIEW_DB_TESTS=1 \
  npm test -- --runInBand \
  tests/integration/notifications/notification-foundation.test.js \
  tests/integration/community/community-management.test.js \
  tests/integration/users/visit-review.test.js \
  tests/unit/notifications tests/unit/chat/chat-outbox.test.js \
  tests/unit/chat/chat-push-relay.test.js --coverage=false --reporters=default
```

Integration tests create disposable local PostgreSQL clusters; no real accounts, UAT writes or external FCM calls. Live acceptance requires frontend integration and valid device registrations. Implementation, push/merge and deployment remain separate authorization gates.
