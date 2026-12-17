# Phase 1 dashboard app users — read-only bridge

Business-data reads live here; dashboard frontend calls the dashboard backend only:

| Dashboard path (base `/api`) | Internal travel path (base `/api/v1/integrations/dashboard`) | Permission |
| --- | --- | --- |
| GET `/app-users` | GET `/app-users` | `users:read` |
| GET `/app-users/{userId}` | GET `/app-users/{userId}` | `users:read` |
| GET `/app-users/{userId}/posts` | GET `/app-users/{userId}/posts` | `users:posts:read` |
| GET `/app-users/{userId}/itineraries` | GET `/app-users/{userId}/itineraries` | `users:itineraries:read` |

Dedicated internal service identity: RSA256, audience `artictern-app-users`, type `app-users-service`, scope `app-users:read`, subject dashboard staff ID. Each token binds HTTP method, path and sorted query to a SHA-256 digest. Dashboard signs 60-second tokens; travel rejects wrong-purpose, expired, oversized, malformed and unbound tokens. Mobile access tokens and other review-purpose service tokens do not work here. Existing authentication/authorization flows are not changed.

## Prerequisites (not applied/configured by this change)

- Existing profile email/phone and visited-city draft migrations (100, 102, 096).
- New migration `103_dashboard_app_users.sql`: separate identity/permission mapping, audit tables and pagination indexes. No rows or permissions are seeded; no existing account is authorized automatically.
- Travel server: `APP_USERS_DASHBOARD_ISSUER`, `APP_USERS_DASHBOARD_PUBLIC_KEY` (PEM or escaped-newline RSA public key).
- Dashboard server: `APP_USERS_BACKEND_ORIGIN=https://apitest.artictern.com`, `DASHBOARD_APP_USERS_ISSUER` (matching issuer), `DASHBOARD_APP_USERS_PRIVATE_KEY` in server-only secret storage.
- Explicitly map selected dashboard administrator to an ACTIVE backend account in `users.dashboard_app_user_reviewers`. Set only approved entries of `permissions`: `users:read`, `users:contacts:read`, `users:posts:read`, `users:itineraries:read`. Contacts permission alone does not grant overview access. Existing review mappings are not reused implicitly.

The dashboard bridge rechecks current dashboard admin role for every request. Travel then independently checks the active mapping, active backend account and route-specific permission, with a transaction lock preventing mid-read revocation races. Missing config returns 503, invalid internal tokens 401, denied permission/mapping 403, missing app user 404. Dashboard maps internal service-token 401 to 502 without logging out staff.

## Data contract

- Lists: default `limit=20`, maximum 50, opaque `cursor`. Newest creation time then ID; itinerary union adds kind tie-breaker. Cursors bind reviewer, target, action and normalized filters; reset on any filter/page-size change. Stable microsecond SQL timestamps retained in cursors.
- User list: `search` (1–100 chars, literal case-insensitive username/display-name substring or exact user UUID); optional exact uppercase `status`, `isVerified=true|false`, ISO `createdFrom`/`createdTo` with offset. No phone/email/login-identity search. Includes accounts without profiles and soft-deleted profiles with `profileDeletedAt` indicated.
- Overview: base profile, country/city IDs, active authored posts count, active created itineraries count and unfinished visited-city drafts count. Profile `email`, `phone`, their verification timestamps appear only with `users:contacts:read`; otherwise entirely omitted. Login-identity addresses are never loaded. `permissions` describes accessible contacts/posts/itinerary tabs.
- Posts: authored records only, including private posts under explicit platform read permission (not impersonation or an app privacy bypass). `includeDeleted=false` by default. Caption/type/visibility/timestamps/location IDs, reaction count and ordered media metadata. No storage keys or private media URLs are returned; this phase does not implement private media streaming or moderation actions.
- Itineraries: owned/created itinerary summaries plus unfinished visited-city drafts, with `kind=ITINERARY|VISITED_CITY_DRAFT`. Completed drafts are represented once by their generated itinerary. Does not include itineraries merely shared via group membership. `includeDeleted=false` default applies to itinerary rows; unfinished draft table has no delete flag. Base stored trip status is returned. No raw itinerary JSON/internal metadata, vault documents, financial data or chat messages. Full itinerary-content inspection is outside this four-endpoint phase.
- Response: standard success envelope containing `data.users`, `data.user` + `data.permissions`, `data.posts`, or `data.itineraries`. List responses include `data.pagination={hasMore,nextCursor}`. Invalid/unknown query/body fields are rejected.

## Audit and privacy

Only business-data reads occur; the sole runtime write is an INSERT into `users.dashboard_app_user_access_audit`. Successful reads and permission-denied/not-found outcomes record dashboard identity, mapped backend reviewer, target user (where applicable), action, outcome, result count and whether contacts were included. No search text, contact values, captions, tokens or signing secrets enter the audit. Invalid tokens/validation errors fail before data access. Data is returned only after audit commit; failed audit/database reads return an error, not partial records. No audit read/edit/delete API is exposed.

No user/post/itinerary/session/identity mutations, suspend/delete/logout actions, login/signup changes, app Swagger additions or deployment. All four endpoints use `Cache-Control: private, no-store` after authentication.

## Local tests

```sh
RUN_DASHBOARD_USERS_DB_TESTS=1 NODE_ENV=test OTP_PROVIDER=fake NODE_OPTIONS=--experimental-vm-modules npx jest --config jest.config.cjs tests/integration/users/dashboard-app-users.test.js --runInBand --coverage=false --reporters=default --watchman=false
```

Uses a temporary Unix-socket PostgreSQL instance and signed local test requests; never UAT or real app data.
