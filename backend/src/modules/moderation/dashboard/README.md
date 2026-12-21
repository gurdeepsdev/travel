# Explicit dashboard moderation

Public dashboard: `POST /api/app-moderation/{targetType}/{targetId}/actions`.
Internal: `POST /api/v1/integrations/dashboard/app-moderation/{targetType}/{targetId}/actions`.

Body: `{action, reason, idempotencyKey, expiresAt?}`. All unknown query/body fields are rejected. UUID target/key; trimmed reason1–500 chars. USER accepts SUSPEND/FREEZE; POST/COMMENT/MESSAGE accept REMOVE only. FREEZE requires an offset ISO expiry in the future within30 days. Other actions forbid expiry. Same key/actor and identical input safely replay committed result even after a freeze expires; changed input returns409. A new key is required for a new decision.

Dedicated `users.dashboard_moderation_reviewers` mapping grants exactly `moderation:posts:remove`, `moderation:comments:remove`, `moderation:messages:remove`, `moderation:users:suspend`, `moderation:users:freeze`. Empty permissions by default; no implicit reports/app-user grants. Staff must remain mapped, active, unrestricted and freshly authorized as admin by the dashboard. Self moderation and restriction of active moderation staff accounts are forbidden. System chat notices cannot be removed.

Travel configuration: `MODERATION_DASHBOARD_ISSUER`, `MODERATION_DASHBOARD_PUBLIC_KEY`. Dashboard: `MODERATION_BACKEND_ORIGIN`, `DASHBOARD_MODERATION_ISSUER`, server-only `DASHBOARD_MODERATION_PRIVATE_KEY`. Dedicated RSA keys (minimum2048 bits), request-bound60s tokens, audience artictern-moderation, scope moderation:execute. Existing app/report credentials cannot call this API.

## Effects

- POST: existing soft deletion, repost removal/share counters, shared asset visibility rules; storage sync persisted in a retry outbox. Previously issued URLs/CDN cache are not instantly purged.
- COMMENT: existing physical deletion/cascades remove replies/likes; existing trigger updates comment counters. No new soft-delete filtering is introduced.
- MESSAGE: soft deletion retains evidence; existing message.deleted event drives clients; existing mapper/attachment authorization hide removed content. No sender ownership/48-hour admin limit, but system notices remain immutable.
- USER SUSPEND: indefinite app-access restriction, no account/identity deletion. USER FREEZE: automatic expiry via database clock, maximum30 days; no scheduler needed. Both revoke target app sessions, block new issuance/refresh/authenticated HTTP/socket access and enqueue disconnect. Socket effect retries durably; a two-second per-instance sweep catches existing restricted sockets, including sockets missing the user room. In-flight requests/public profile visibility are not retroactively revoked. Old sessions are not restored; re-login after freeze expiry. Existing auth.users.status/profile/content stay unchanged. Active freeze can escalate to suspension; other active restrictions conflict. No restore/unsuspend API included.

Response data: actionId, target `{type,id}`, action, changed, expiresAt, revokedSessions, replayed. No content/contacts/session tokens/storage keys. New-key removal of already soft-deleted post/message is changed=false. Missing comments are404; same-key retry still works after deletion.

All target mutations, session revocation, reason-bearing action history, access audit and durable effect rows commit together. Denials/not-found/conflicts/retries are also audited without reason/content. Audit/outbox failures roll back. Invalid input/token fails before data access. Reasons live only in protected action history. Idempotency lock and source locks serialize retries; account locks serialize session issuance with restrictions. Outbox effects are at-least-once and idempotent.

Report review/history routes are unchanged: moderation never resolves reports and report review never invokes moderation. No group/community action, account deletion, grant seeding or unrelated change.

## Migration and local tests

Apply `106_dashboard_moderation.sql` before starting updated authentication code. It creates reviewer mappings (no grants), account restrictions, action/access audit and effect outbox tables. Prepared only; not applied live. Report-history migration105 is separate.

```sh
RUN_DASHBOARD_MODERATION_DB_TESTS=1 NODE_ENV=test OTP_PROVIDER=fake NODE_OPTIONS=--experimental-vm-modules npx jest --config jest.config.cjs tests/integration/reports/dashboard-moderation.test.js --runInBand --coverage=false --reporters=default --watchman=false
```

Tests use isolated temporary PostgreSQL, local RSA keys and local HTTP only. No live account moderation or deployment.
