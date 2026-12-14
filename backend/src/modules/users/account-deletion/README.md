# Account deletion review requests

This is a **request/review workflow only**, not an account deletion API. Submitting, approving and rejecting never disable/delete/anonymize users, remove content, revoke sessions, change identities, clear tokens or enqueue deletion jobs. `accountDeleted:false` is returned explicitly. No push/email or dashboard UI is added. Dashboard receives requests by fetching its private list endpoint.

## App APIs

Existing app Bearer token required:

```http
POST /api/v1/users/me/account-deletion-requests
Content-Type: application/json

{"reasonCode":"PRIVACY_CONCERNS","message":"Please review my account deletion request."}
```

Reason codes: `PRIVACY_CONCERNS`, `NOT_USING_APP`, `TOO_MANY_NOTIFICATIONS`, `TECHNICAL_ISSUES`, `OTHER`. Message is required, trimmed, 1–2000 characters. Frontend can display localized labels for these codes. Do not send userId, status or reviewer fields. HTTP 201: `data.request` contains id, userId, reasonCode, message, `status:PENDING`, `accountDeleted:false`, null review and timestamps. One pending request per user; concurrent/duplicate submissions return 409 `ACCOUNT_DELETION.PENDING_EXISTS`, with the existing own request ID in details. At most three submissions per user per rolling 24 hours; excess returns 429.

```http
GET /api/v1/users/me/account-deletion-requests?limit=20
```

Own history only. Optional status `PENDING|APPROVED|REJECTED`; omitted status returns all own requests. Response `data={requests:[],pagination:{hasMore,nextCursor}}`. Limit 1–50 (default 20); URL-encode nextCursor and stop when hasMore is false. Other users' requests and private reviewer identities are not exposed. After review the user can submit a new request, subject to the same limits. APPROVED means approved for **manual follow-up**, not that the account was deleted.

## Dashboard APIs

Browser uses its existing dashboard login/token, not a mobile token:

```http
GET /api/account-deletion-requests?status=PENDING&limit=20
GET /api/account-deletion-requests?status=APPROVED&limit=20
GET /api/account-deletion-requests?status=REJECTED&limit=20
POST /api/account-deletion-requests/{requestId}/approve
POST /api/account-deletion-requests/{requestId}/reject
Content-Type: application/json

{"message":"Reviewed; approved for manual follow-up."}
```

List defaults to PENDING. Review message required for either decision, trimmed, 1–1000 characters. Response `data={request,updated}`; request includes reviewer audit for admins and accountDeleted=false. Repeating an identical decision/message is idempotent (`updated:false`); changed decisions/messages return 409 `ACCOUNT_DELETION.ALREADY_REVIEWED`. Self-review is 403. Concurrent opposing reviews produce exactly one decision. Refresh the pending list after review. Render request/review messages as escaped plain text.

Dashboard server rechecks its database user's admin role on every request. It signs a fresh request-bound RS256 token (60 seconds) and forwards only fixed list/approve/reject routes to the app backend. Upstream JSON is capped at 1 MiB, redirects disabled, timeout 15 seconds. Service 401 becomes browser-facing 502 so a bridge configuration problem does not log out dashboard users. No browser token, cookies or signing key is forwarded to the frontend/upstream as user credentials.

Backend equivalents:

- `/api/v1/admin/account-deletion-requests` and `/{requestId}/approve|reject`: app auth plus a separate reviewer allowlist.
- `/api/v1/integrations/dashboard/account-deletion-requests` and `/{requestId}/approve|reject`: server service auth, an active mapping, active mapped backend user and the same separate allowlist.

All responses are private/no-store. Errors: 400 invalid body/cursor; 401 authentication; 403 permissions/self-review; 404 unavailable user/request; 409 duplicate pending or resolved conflict; 429 submission cap; 503 missing dashboard signing configuration. Review decision and both backend/dashboard reviewer identities commit atomically. No other account data is written.

## Prerequisites — not deployed or enabled by this change

Apply app migration `101_account_deletion_requests.sql`. It creates only request storage and a separate `users.account_deletion_dashboard_reviewers` mapping table. It is repeatable, contains no user backfill and grants no access by default. No dashboard DB migration is needed. Profile email migration 100 is unrelated to this workflow.

App backend server-only configuration:

```dotenv
ACCOUNT_DELETION_ADMIN_USER_IDS=<explicitly-authorized-backend-user-UUIDs>
ACCOUNT_DELETION_DASHBOARD_ISSUER=<agreed-dashboard-issuer>
ACCOUNT_DELETION_DASHBOARD_PUBLIC_KEY=<RSA-public-PEM-with-literal-escaped-newlines>
```

Dashboard server-only configuration:

```dotenv
ACCOUNT_DELETION_BACKEND_ORIGIN=https://apitest.artictern.com
DASHBOARD_ACCOUNT_DELETION_ISSUER=<same-agreed-issuer>
DASHBOARD_ACCOUNT_DELETION_PRIVATE_KEY=<server-only-RSA-private-key>
```

Store the private key with the existing server secret-management mechanism, never VITE/mobile configuration or source control. Map explicitly approved dashboard integer IDs to backend UUIDs in `users.account_deletion_dashboard_reviewers` with matching issuer and is_active=true, and explicitly allowlist that backend UUID. Existing visit-review mappings, allowlists, keys and tokens do **not** automatically authorize this feature. No mappings or live configuration have been changed.

Tokens pin RS256 with RSA >=2048 bits, issuer, audience `artictern-account-deletion`, type `account-deletion-service`, role admin, scope `account-deletion:read account-deletion:review`, numeric dashboard subject, jti, iat and exp <=90 seconds. SHA256 requestHash binds method, full pathname, sorted query and canonical JSON body. GET hashes null body. Old visit-review tokens cannot be reused here.

Tests: `RUN_ACCOUNT_DELETION_DB_TESTS=1` enables the isolated `/tmp/artictern-account-deletion-*` PostgreSQL suite. Tests assert users/profiles/identities/sessions/content are unchanged across create and both review decisions, plus duplicate prevention, authorization, filters, pagination, audit, rate limits, concurrency and rollback. Provider/dashboard calls use local mocks, never UAT.
