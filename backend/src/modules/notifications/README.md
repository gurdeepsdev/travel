# Notifications — step 1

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

USER targets with no available username and COMMENT/EXPENSE/PLACE/DOCUMENT/SUPPORT targets without an agreed route use `deepLink:null`, `screen:NOTIFICATIONS` and retain their typed resource ID in params. No nonexistent URL is invented; frontend should open its notification list fallback. This does not enable their pending business producers. The requested `GET /api/v1/posts/{postId}` single-post route is not currently registered in the posts router; post-detail retrieval needs separate implementation before a cold-start shared post can reliably load by ID. This change does not add that endpoint.

Generic and chat FCM payloads preserve existing IDs and add string-only `deepLink` (when available), `navigationScreen`, typed params, `actorId`, `actorUsername` and `actorDisplayName` (when available). Actor photos stay in API/realtime payloads to keep pushes small; fetch fresh authorized data on tap. Push text remains privacy-safe and unchanged. Frontend must wait for login/navigation readiness on cold start, deduplicate notification/message/event IDs, recheck access, handle deleted/private targets, mark the correct notification read and refresh unread totals.

Cloud Run relay changes are backward-compatible with older payloads: optional metadata is bounded and allowlisted, with only approved HTTPS website paths accepted. When releasing later, update the relay **before** the backend so the deployed relay forwards navigation data. No deployment or push-flag change is part of this implementation. Website share URL generation, `.well-known` files, store fallbacks and mobile OS link verification are outside this backend change; actual signing fingerprints, Apple Team ID and website hosting work are still required.

Server producers must call `NotificationRepository.createInTransaction(client, input)` inside the business transaction. `input` contains `userId`, optional `actorId`, stable `eventKey`, registered `type`, `title`, `body`, and a structured `target`. Generate the key from the persisted business event, not a new random value on each retry. One event per recipient is enforced by the database; self-actions and inactive recipients are suppressed. Never put credentials or private content in notification text. Domain producers must authorize recipients and targets before creating an event; clients must recheck target access through the destination API when navigating.

Connection requests now produce `CONNECTION_REQUEST_RECEIVED` for the receiver on creation and `CONNECTION_REQUEST_ACCEPTED` for the original sender on first acceptance. Both use category `CONNECTIONS`, target `{type:"USER",id:actorId}`, and stable request-ID event keys. Notification records and outbox jobs commit atomically with the connection action. Retries, rejection and cancellation do not generate extra notifications. Existing connection responses are unchanged. Delivery respects CONNECTIONS preferences and the existing generic push flag; no historical requests are backfilled. No new migration is required beyond 093/094.

New group invitations produce `GROUP_INVITATION_RECEIVED` for the invitee, with the inviting admin as `actorId`, category `GROUPS`, and target `{type:"GROUP",id:groupId}`. Both standalone-group and itinerary-linked invitation APIs use this hook. The invitation ID supplies the stable event key. Pending invitation retries, acceptance and decline do not create another notification; a new invitation after expiration has its own identity. Notification creation is atomic with invitation creation, respects GROUPS preferences and the existing generic push flag, and does not backfill historical invitations. No new migration or API response changes are required. On tap, open the group invitations list and refresh current invitation state before offering actions: the invitee may not yet have access to group details, or the invitation may have expired or been resolved.

New post reactions produce `POST_REACTION_RECEIVED` for the post owner, with the reacting user as `actorId`, category `EXPLORE`, and target `{type:"POST",id:postId}`. The existing reaction mutation and summary response are unchanged. Notification creation shares the reaction transaction and uses a stable reaction-row ID key. Repeated PUTs and changing reaction type do not send additional notifications; removal does not notify. Removing and adding a reaction creates a new reaction identity and may notify again. Existing reactions are not backfilled on update. Self-reactions, blocked relationships, deleted owner profiles and inactive recipients do not notify. EXPLORE preferences and the existing generic push flag apply. On tap, fetch the post through the authorized post API and handle unavailable/deleted/private posts gracefully. No new migration is required.

Post-reaction notification response bodies use `<displayName> reacted to your post.`, falling back to username, then `Someone` when the actor is unavailable. Names are resolved through the existing active-profile and blocked-user filters; other notification types are unchanged. This applies to existing inbox entries and realtime notification presentation without rewriting stored rows or changing pagination/unread counts. Generic lock-screen push text remains unchanged.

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

FCM uses generic lock-screen text (`Artictern` / `Open Artictern to view your update.`) and string data `{ notificationId, type, targetType, targetId }`. Android tag and APNs collapse ID are the notification UUID to reduce retry duplicates. Tap handling must navigate using these structured IDs and call the destination's authorized API; no private notification text is embedded. In-app notifications should be marked read through the existing read endpoints. FCM acceptance is not proof that an OS displayed a notification; verify foreground/background/terminated behavior on real Android/iOS devices separately.

Tests: `RUN_NOTIFICATION_DB_TESTS=1 npm test -- --runInBand --watchman=false --coverage=false --reporters=default --testPathPatterns=notification-foundation.test.js`. Uses a temporary isolated PostgreSQL cluster, never the UAT database.
