# Notifications — step 1

Current chat, membership, comment cooldown, verification and preference changes: [notification lifecycle](NOTIFICATION_LIFECYCLE.md). Migration 110 and the frontend presence/navigation integration are required for that version.

Migrations: `093_notification_foundation.sql` (foundation), then `094_notification_push_delivery.sql` (generic FCM dispatch), before starting the updated backend. Generic push is disabled by default.

All public endpoints require the existing Bearer access token:

| Method | Path under `/api/v1` | Result inside standard `data` envelope |
| --- | --- | --- |
| GET | `/notifications?limit=20&cursor=...&unreadOnly=true` | `notifications`, `pagination` |
| GET | `/notifications/unread-count` | `unreadCount` |
| PUT | `/notifications/{notificationId}/read` | `notification`, `updated` |
| PUT | `/notifications/read-all` | `updatedCount` |
| GET | `/notifications/preferences` | `preferences` |
| PATCH | `/notifications/preferences` | full effective `preferences` |
| PUT | `/notifications/push-devices` | `deviceId`, `registered` |
| DELETE | `/notifications/push-devices/{deviceId}` | `deviceId`, `registered` |

Preference body: `{ "preferences": [{ "category": "EXPLORE", "push": false }] }`. Categories are CONNECTIONS, CHAT, GROUPS, TRIPS, TRAVEL, EXPLORE, VERIFICATION, EXPENSES, MODERATION and DOCUMENTS. Omitted flags remain unchanged. Defaults are true, constrained by the event's allowed delivery channels. Existing history is retained when opting out. These new preferences do not change chat mute settings in step 1.

Notification shape: `{ id, type, category, priority, actorId, title, body, target: { type, id }, readAt, createdAt }`. Timestamps are UTC date-times. Pagination is descending by `(created_at,id)` and preserves microseconds in the cursor. Hidden delivery flags, event deduplication keys and recipient IDs are not exposed. No public notification creation endpoint exists.

## Navigation and actor details

Create/list/read responses and realtime `notification.created` add `actor`, `deepLink` and `navigation` without changing existing fields, pagination, unread counts or delivery preferences. Profiles are batch-loaded at read/dispatch time, so username changes produce current profile links without a backfill or schema migration.

```json
{
  "actorId": "<inviting-user-uuid>",
  "actor": {"userId":"<inviting-user-uuid>","username":"sparsh","displayName":"Sparsh","profilePhoto":null},
  "deepLink": "https://artictern.com/group/<group-uuid>",
  "navigation": {
    "deepLink":"https://artictern.com/group/<group-uuid>",
    "screen":"GROUP_INVITATIONS",
    "params":{"groupId":"<group-uuid>","invitationId":"<invitation-uuid>"}
  }
}
```

`actor` is null for system/missing/deleted/inactive/blocked actors; `actorId` stays unchanged. Only user ID, username, display name and eligible public image metadata are exposed. `profilePhoto` is null when unavailable/private/deleted/non-image; otherwise `{assetId,url,mimeType}`. Resolve relative photo URLs against the API origin, not the website. No phone, email, session, token or storage credentials are exposed.

| Target | HTTPS route | Screen and IDs |
| --- | --- | --- |
| USER | `https://artictern.com/u/<current-username>` | USER_PROFILE: userId, username |
| POST | `https://artictern.com/post/<postId>` | POST: postId |
| ITINERARY | `https://artictern.com/itinerary/<itineraryId>` | ITINERARY: itineraryId |
| COMMUNITY | `https://artictern.com/community/<communityId>` | COMMUNITY: communityId |
| Community invitation | `https://artictern.com/community/<communityId>` | COMMUNITY_INVITATIONS: communityId, invitationId |
| GROUP | `https://artictern.com/group/<groupId>` | GROUP: groupId |
| Group invitation | `https://artictern.com/group/<groupId>` | GROUP_INVITATIONS: groupId, invitationId |
| Direct conversation | `https://artictern.com/chat/<conversationId>` | CHAT: conversationId |
| Group/community conversation | Actual `/group/<groupId>` or `/community/<communityId>` | GROUP/COMMUNITY: conversationId plus groupId/communityId |

The group invitation URL is the agreed temporary link, not an invented permanent pending-page path. Frontend must prioritize `navigation.screen=GROUP_INVITATIONS` and fetch `/users/me/group-invitations` to find the invitation before showing actions. Do not open member-only group detail for a pending invitee. Refresh state on tap because membership/invitation status can change. A final dedicated invitation URL can replace this contract later.

COMMENT targets resolve the existing non-deleted parent post and use `/post/<postId>` with postId/commentId and optional parentCommentId. Missing/deleted comment context falls back to NOTIFICATIONS. USER targets without a username and EXPENSE/PLACE/DOCUMENT/SUPPORT targets without an agreed route retain IDs with deepLink:null. No comment URL is invented; use the existing authorized destination APIs and handle inaccessible targets.

Generic and chat FCM payloads preserve existing IDs and add string-only `deepLink` (when available), `navigationScreen`, typed params, `actorId`, `actorUsername` and `actorDisplayName` (when available). Actor photos stay in API/realtime payloads to keep pushes small; fetch fresh authorized data on tap. Push text remains privacy-safe and unchanged. Frontend must wait for login/navigation readiness on cold start, deduplicate notification/message/event IDs, recheck access, handle deleted/private targets, mark the correct notification read and refresh unread totals.

Cloud Run relay changes are backward-compatible with older payloads: optional metadata is bounded and allowlisted, with only approved HTTPS website paths accepted. When releasing later, update the relay **before** the backend so the deployed relay forwards navigation data. No deployment or push-flag change is part of this implementation. Website share URL generation, `.well-known` files, store fallbacks and mobile OS link verification are outside this backend change; actual signing fingerprints, Apple Team ID and website hosting work are still required.

Server producers must call `NotificationRepository.createInTransaction(client, input)` inside the business transaction. `input` contains `userId`, optional `actorId`, stable `eventKey`, registered `type`, `title`, `body`, and a structured `target`. Generate the key from the persisted business event, not a new random value on each retry. One event per recipient is enforced by the database; self-actions and inactive recipients are suppressed. Never put credentials or private content in notification text. Domain producers must authorize recipients and targets before creating an event; clients must recheck target access through the destination API when navigating.

Connection requests now produce `CONNECTION_REQUEST_RECEIVED` for the receiver on creation and `CONNECTION_REQUEST_ACCEPTED` for the original sender on first acceptance. Both use category `CONNECTIONS`, target `{type:"USER",id:actorId}`, and stable request-ID event keys. Notification records and outbox jobs commit atomically with the connection action. Retries, rejection and cancellation do not generate extra notifications. Existing connection responses are unchanged. Delivery respects CONNECTIONS preferences and the existing generic push flag; no historical requests are backfilled. No new migration is required beyond 093/094.

New group invitations produce `GROUP_INVITATION_RECEIVED` for the invitee, with the inviting admin as `actorId`, category `GROUPS`, and target `{type:"GROUP",id:groupId}`. Both standalone-group and itinerary-linked invitation APIs use this hook. The invitation ID supplies the stable event key. Pending invitation retries, acceptance and decline do not create another notification; a new invitation after expiration has its own identity. Notification creation is atomic with invitation creation, respects GROUPS preferences and the existing generic push flag, and does not backfill historical invitations. No new migration or API response changes are required. On tap, open the group invitations list and refresh current invitation state before offering actions: the invitee may not yet have access to group details, or the invitation may have expired or been resolved.

New post reactions produce `POST_REACTION_RECEIVED` for the actual liked post owner, with the reacting user as `actorId`, category `EXPLORE`, and target `{type:"POST",id:postId}`. Reaction mutation and summary responses are unchanged. Notification creation shares the mutation transaction and deduplicates by actor/target/action, including legacy row-ID events. Repeated PUTs, emoji changes and unlike/re-like do not send another alert; removal does not notify or erase history. Existing reactions are not backfilled on update. Self, blocked, deleted-profile and inactive recipients are suppressed. EXPLORE preferences and the generic push flag still apply. Reposts, Been There, comment likes, tags and expenses are documented in [SOCIAL_EXPENSE_NOTIFICATION_POLICY.md](SOCIAL_EXPENSE_NOTIFICATION_POLICY.md). No new migration is required.

Actor-driven social notification copy uses current displayName, then username, then Someone, through existing active/deleted-profile and blocked-user filters. Names are flattened, bounded and stripped of control/bidi characters. Reaction/comment/reply events say reacted/commented/replied respectively; mentions, connection actions and invitations also use distinct templates. Inbox/realtime and visible push use the same event-specific action, without rewriting stored rows. Other in-app event copy is unchanged; non-social pushes retain the safe generic fallback.

## Named push actions and comment delivery

Direct FCM and signed-relay payloads now send backend-generated `message.notification:{title,body}`. Examples: `Sparsh reacted to your post.`, `Sparsh commented on your post.`, `Sparsh replied to your comment.` Chat says `Sparsh sent you a message.` or `Sparsh sent a message in your group/community.` Actor names are intentionally visible on the lock screen; raw comment/chat text, contacts and private business content are not included.

New comments atomically enqueue POST_COMMENT_RECEIVED to the post owner. Replies enqueue COMMENT_REPLY_RECEIVED to the parent-comment author and POST_COMMENT_RECEIVED to a distinct post owner. Overlapping roles get only the reply alert. Self actions, either-direction blocks, deleted recipient profiles and inactive recipients do not notify. Comment insertion/count trigger/notification/outbox share one transaction; notification failure rolls back the new comment/count. Stable comment/type event keys deduplicate producer retries; existing HTTP comment-creation idempotency is unchanged. No historical backfill. EXPLORE preferences and NOTIFICATION_PUSH_ENABLED remain authoritative. Delayed pushes for removed comments/posts are suppressed; history/read policy is unchanged.

The relay accepts optional authenticated `notification:{title,body}` (80/240 chars, bounded/validated) and parentCommentId navigation. Older requests without display copy retain fixed text. **Deploy the relay before this backend when authorized**: older relays ignore display copy and reject parentCommentId. Existing authentication, IDs, device/session checks, preferences, retries, feature flags and duplicate-chat exclusion are unchanged. No migration, signing-key change, deployment or flag enablement is part of this fix.

Frontend foreground/local rendering must use RemoteMessage.notification.title/body, not hardcoded reacted text. Taps/background/terminated launch must consume data.deepLink/navigationScreen and typed IDs after auth/navigation readiness. POST+commentId means fetch the authorized post/comments, expand parentCommentId when present, then focus commentId. Group/community pushes retain real group/community IDs plus conversationId/messageId. Handle deleted/private targets gracefully and mark/read notifications using existing APIs. OS app/universal-link association and actual device tap behavior require frontend/hosting integration; local mocked Firebase acceptance is not device delivery verification.

The remaining registered general notification domain triggers remain unconnected. Custom document reminders remain disabled pending requirements. Mandatory app-update UI is not an inbox or push event and is disabled here. Place-photo verification events are push-only and never appear in the in-app inbox.

New community invitations produce `COMMUNITY_INVITATION_RECEIVED`, category `GROUPS`, priority HIGH, for the recipient in the existing invitation transaction. Actor is the inviting admin; target is COMMUNITY. Pending retries and invitation decisions do not duplicate notifications; new invitations after a resolved one have a new stable identity. GROUPS preferences and the generic push flag are unchanged. This adds the 27th registered type without a new preference category or schema migration. Navigation uses `/community/<communityId>` with `COMMUNITY_INVITATIONS`, communityId and invitationId, so a pending invitee is routed to their invitation list rather than member-only chat. Fetch current invitation state before actions; no historical invitations are backfilled.

Realtime uses the existing authenticated Socket.IO user rooms:

- `notification.created`: `{ eventId, notification }`
- `notification.read`: `{ eventId, all: false, notificationId, readAt }` or `{ eventId, all: true, updatedCount }`

`eventId` is a string. Delivery is best-effort to connected devices with at-least-once retry semantics on transport failure: deduplicate by eventId/notification.id, refresh unread totals, and fetch the first page on reconnect. This stage has no event replay endpoint. Marking read is idempotent and synchronized across a user's devices. Read-all covers rows visible to its update statement; subsequent notifications stay unread. The worker skips inactive accounts, retries failures with bounded backoff and removes completed outbox records after seven days; inbox history is not purged.

**Not implemented yet:** business-event hooks, trip/reminder scheduling, device-signal ingestion, required-version policy, or live-device verification. Domain producers and their target-authorization rules must be connected before enabling actual business notifications. Chat eligibility and unread behavior are unchanged; its sender now optionally supports the same keyless relay. CHAT-category pushes are deliberately excluded from the generic worker to prevent duplicates.

## Generic FCM delivery — step 2

Keyless VPS deployment: set `NOTIFICATION_RELAY_URL` to the approved HTTPS `/send`
endpoint and `NOTIFICATION_RELAY_SECRET` to its server-only HMAC secret (at least
64 characters). Chat shares these settings, or overrides them with `CHAT_RELAY_URL`
and `CHAT_RELAY_SECRET`. Deploy the updated relay before enabling chat payloads.
No Firebase credentials load on the VPS in relay mode. See the relay README for
the approval-gated deployment plan. Business triggers are not added here. Keep
both push flags disabled until a separate controlled delivery test is approved.

UAT configuration (example only; never commit real credentials):

```dotenv
NOTIFICATION_PUSH_ENABLED=false
CHAT_PUSH_ENABLED=false
NOTIFICATION_RELAY_URL=https://<actual-cloud-run-host>/send
NOTIFICATION_RELAY_SECRET=<securely-provisioned-HMAC-secret>
```

Cloud Run uses its attached messaging service account and ADC; no service-account
JSON is needed on the VPS. Direct mode is preserved when relay URL is absent,
using the existing project/credential-file settings and a private read-only mount.
An invalid configured relay fails closed without fallback. Credentials, OAuth,
HMAC and FCM tokens must never be logged or returned to Flutter.

The generic registration endpoint aliases the existing authenticated chat device registry, not a second registry. Register `{ "deviceId": "<installation UUID>", "platform": "android", "token": "<FCM registration token>" }`; platform also permits `ios`. Token length 20–4096. Register again on token refresh; delete before logout/account switch. The registry prevents one account claiming another account's device/token. Existing `/chat/push-devices` clients remain supported; do not register twice under different IDs. The current authenticated session is bound server-side, never supplied by the client.

Producers enqueue generic pushes in the same transaction as notification creation only while the push feature is enabled and the recipient has an enabled device with a valid session. No historical backfill occurs when enabling. One job per notification/device; pushes expire after 24 hours. Dispatch rechecks active account, same session, token/device state, preference changes, notification read state and actor blocks. Session replacement cannot deliver old queued work to a new login. Logout/device deletion cascades pending jobs. Push-only notifications remain absent from the inbox.

Workers claim short batches using expiring leases and release DB transactions before OAuth/network calls. Failed sends retry with exponential backoff, jitter, Retry-After and at most five send attempts. Only an explicit FCM UNREGISTERED result disables a token, guarded against concurrent token rotation. Permanent payload errors complete that job without disabling the device. A crash or uncertain HTTP outcome can cause duplicate delivery: frontend must deduplicate by `notificationId`.

FCM uses named typed action text for supported social/chat events and safe generic copy otherwise, plus string data `{notificationId,type,targetType,targetId,...navigation}`. Android tag/APNs collapse ID remain the notification UUID. No raw comment/message excerpt is embedded. Fetch authorized destination data on tap. FCM acceptance is not proof of OS display; verify foreground/background/terminated behavior on real devices separately.

Tests: `RUN_NOTIFICATION_DB_TESTS=1 npm test -- --runInBand --watchman=false --coverage=false --reporters=default --testPathPatterns=notification-foundation.test.js`. Uses a temporary isolated PostgreSQL cluster, never the UAT database.
