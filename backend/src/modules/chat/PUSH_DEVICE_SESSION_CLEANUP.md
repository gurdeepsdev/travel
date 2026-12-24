# Expired-session FCM registration cleanup

After infrastructure connects, the backend runs a cleanup pass immediately and
every 60 seconds. Each pass removes at most 200 `chat.push_devices` rows whose
associated `auth.sessions.expires_at` is at or before the current UTC time.
Both enabled and disabled expired registrations are removed. A backlog drains
over subsequent passes. No API, configuration flag or migration is added.
Cleanup runs even when chat/general push sending is disabled.

Only the backend registration is deleted. This does not invalidate a Firebase-issued
FCM token at Google, clear a phone's notification tray, or recall already accepted
FCM deliveries. Existing send-time session eligibility checks remain unchanged.
An in-flight external delivery may finish after expiry; this worker is not a
remote-message recall mechanism.

Session rows, access/refresh tokens, session expiry/refresh behavior, active-device
registrations, other sessions/devices of the same user, accounts and notification
source records are not modified. Access-token expiry alone is not a cleanup
condition. Existing logout/revoke session deletion continues to remove registrations
via the existing session foreign-key cascade.

Cleanup locks both session and registration rows using `FOR UPDATE ... SKIP LOCKED`,
then rechecks session expiry and the registration's session binding before deletion.
Locked rows are retried on a later pass. A session refreshed before cleanup obtains
its lock is preserved; a registration rebound to a live session before cleanup is
preserved. If cleanup wins before a later refresh, the deleted registration is not
restored automatically: the app must register its current FCM token again through
the existing push-device API after obtaining a valid session. Refresh logic itself
is deliberately unchanged.

Deleting a registration also removes only its dependent chat/general push-outbox
rows through existing foreign-key cascades, including obsolete delivery history.
It does not delete messages, conversations or notification inbox rows.
Each cleanup transaction has local 1-second lock and 5-second statement timeouts;
failure rolls back that batch and retries next cycle. Overlapping passes in one
process are suppressed; database row locks support multiple app instances.
Timers are unreferenced and stopped on the existing SIGTERM/SIGINT shutdown path.
Logs contain only a removed count or a fixed failure code, never tokens/user IDs.

Tests: `tests/unit/chat/push-device-cleanup.test.js` and
`tests/integration/chat/push-device-cleanup.test.js`. Set
`RUN_PUSH_DEVICE_CLEANUP_DB_TESTS=1` to run integration checks against a newly
created temporary local PostgreSQL cluster, never UAT. Includes expiry, active
siblings, refresh/rebind races, bounded batches, cascade scope and worker retries.

Implementation only: no live cleanup, push, merge or deployment performed.
