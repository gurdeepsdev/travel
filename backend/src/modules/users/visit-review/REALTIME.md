# Place verification realtime contract

Event: `visit.verification.updated`, on the existing authenticated Socket.IO default namespace (`/socket.io`). No new subscribe action or client-selected user room. Supply the existing app access token as `auth.token`. Events go only to the submission owner's `user:<userId>` room, including their connected sessions.

Manual PLACE approve/reject decisions through either existing admin route or dashboard bridge enqueue one event in the same transaction as the review audit and state changes. Existing authorization, self-review prohibition, evidence concurrency checks, review response and badge rules remain unchanged. The notification lifecycle update additionally creates a preference-aware inbox/push verification notification in that transaction; see [notification lifecycle](../../notifications/NOTIFICATION_LIFECYCLE.md). No CITY or automatic-camera behavior is changed. This socket refresh remains independent of notification preferences.

```json
{
  "eventId": "42",
  "reviewId": "9db2dfcb-7701-497a-924f-aa52bd5c0350",
  "targetType": "PLACE",
  "verificationId": "2384f3fe-dc42-4384-ad61-25df1fd2130b",
  "status": "VERIFIED",
  "reviewedAt": "2026-12-30T09:00:00.000Z",
  "collectionId": "ca59b366-cd21-4cb4-b3c6-a25ed4d68eb6",
  "cityId": "994ea28a-6ad8-4542-9740-c7d8d48696aa",
  "placeId": "699b644a-e935-4836-83fb-931088e764cf"
}
```

`status` is `VERIFIED` (approved) or `REJECTED`. `eventId` is an opaque decimal string, not a JavaScript number. The payload excludes private evidence, storage URLs, review reason and reviewer identity.

## Frontend

1. Register the listener once on the existing authenticated socket. Do not create a socket per screen or send a user ID to subscribe.
2. Deduplicate by `eventId`. On the event, invalidate/refetch the existing owned verification detail `GET /api/v1/users/me/visited-place-verifications/{verificationId}`, verification list, visited places and relevant profile/collections caches. Use the detail endpoint for the rejection reason. Coalesce concurrent refetches.
3. Treat the event as a refresh signal, not authoritative replacement state: evidence may have been resubmitted after dispatch. Ignore stale async HTTP responses when a newer refetch has started.
4. Refetch on socket connect/reconnect and app resume, including after re-authentication. Remove the listener on teardown and clear user-specific state/dedup cache on account switch/logout.
5. Existing badge preference selection stays manual; do not auto-select an approved city.

## Durability and operations

Apply `109_visit_verification_realtime.sql` before starting the new backend. No environment variable, provider, relay or client secret is required. No backfill of old reviews. Migration is repeatable.

`users.visit_verification_event_outbox` stores one row per review. Failed enqueue rolls back the review. The worker polls every second, at most 50 rows per transaction, with `FOR UPDATE SKIP LOCKED` for multiple backend instances. Failed transport dispatch retries indefinitely with exponential delays capped at 300 seconds; queued rows survive process restarts. Failures are logged without raw transport errors or private evidence. Notification preferences and push settings do not gate these state updates.

Before dispatch, the worker checks active account, ownership, current evidence and decision. Deleted/replaced submissions become `SUPERSEDED`; inactive users become `INACTIVE`. Completed rows expire after seven days in bounded batches; review audit history remains intact.

Delivery is at-least-once dispatch, not guaranteed device receipt. A crash after emit but before database commit can repeat the same event ID. `DISPATCHED` means Socket.IO accepted the emit, not that a device acknowledged it. Offline users must refetch; there is no new replay/ack endpoint or promise of offline delivery. Existing Socket.IO recovery is only best effort. A resubmission concurrent with dispatch can still race, which is why clients must fetch canonical state.

Read-only queue check:

```sql
SELECT completed_at IS NULL AS pending, outcome, count(*), max(attempts)
FROM users.visit_verification_event_outbox
GROUP BY completed_at IS NULL, outcome;
```

Rollback: restore the previous backend image; leave the additive table in place. Do not delete the table or audit rows during rollback. Redeploying this version resumes pending rows, with stale decisions suppressed.

## Tests

```sh
cd backend
RUN_VISIT_REVIEW_DB_TESTS=1 npm test -- --runInBand \
  tests/integration/users/visit-review.test.js \
  tests/integration/users/visit-verification-socket.test.js \
  tests/unit/users/visit-verification-outbox.test.js \
  --coverage=false --reporters=default
```

The review suite creates a disposable local PostgreSQL cluster. Socket tests use a local HTTP server and in-memory adapter, with mocked authentication; they do not contact UAT, Redis or phones. Device acceptance: keep the owner connected on a pending PLACE screen, approve/reject from the existing dashboard, confirm refresh without pull-to-refresh, verify another account receives nothing, then repeat with the owner offline and reconnect to confirm HTTP reconciliation.
