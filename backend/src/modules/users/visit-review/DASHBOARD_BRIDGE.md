# Dashboard server-to-server review adapter

Existing `/api/v1/admin/visit-verifications` stays unchanged: backend access token
and VISIT_REVIEW_ADMIN_USER_IDS allowlist are still required. No anonymous routes
or CORS-based authorization are introduced. Dashboard browser tokens are not
accepted as UAT tokens.

New server-only base: `/api/v1/integrations/dashboard/visit-verifications`.
List, detail, evidence and POST review suffixes/bodies match the original review
API. Every route needs a short-lived signed dashboard service token; only the
dashboard backend creates them after checking its authenticated user's current
database role is admin. Browser uses the dashboard backend's `/api/visit-verifications`
proxy with its existing dashboard access token. No UAT token is issued to browsers.

## Configuration / mapping (requires separate deployment authorization)

1. Apply migration `099_dashboard_visit_review_identity.sql`. It creates an empty
   identity mapping table and adds nullable external reviewer columns to existing
   audit rows. It creates no users, mappings, permissions or decisions. Existing
   mobile/backend reviews continue working and have null dashboard audit columns.
2. UAT server environment:
   - `VISIT_REVIEW_DASHBOARD_ISSUER`: unique dashboard service issuer.
   - `VISIT_REVIEW_DASHBOARD_PUBLIC_KEY`: RSA public PEM, minimum 2048 bits.
   - Keep `VISIT_REVIEW_ADMIN_USER_IDS` with the existing real backend reviewers.
3. Dashboard server stores the matching RSA private key and issuer plus fixed
   `VISIT_REVIEW_BACKEND_ORIGIN=https://apitest.artictern.com`. Private key is server
   only, never VITE/client config. No mobile JWT secret or integration image key
   is shared/reused. Missing/invalid signing config returns 503.
4. Explicitly map each dashboard admin's integer user ID (stored as text) to their corresponding real active
   backend reviewer UUID, for example via parameterized administration SQL:
   `INSERT INTO users.visit_review_dashboard_reviewers(issuer,dashboard_user_id,backend_user_id) VALUES($1,$2,$3);`
   This is not a public role-management endpoint. One backend reviewer per issuer
   cannot represent multiple dashboard identities. Never use a shared service
   reviewer to bypass identity/self-review restrictions. Disable with `is_active=false`.

Tokens: RS256 only, configured issuer, audience `artictern-visit-review`, type
`visit-review-service`, role `admin`, subject = dashboard integer ID as a string, scope exactly
`visit-review:read visit-review:write`, iat/exp, unique jti and `requestHash`.
Dashboard issues 60-second tokens; UAT rejects lifetimes over 90 seconds, future
issued tokens and signatures/issuer/audience/type/role/scope mismatches. Five
seconds of clock tolerance is allowed. Synchronize server clocks.

`requestHash` = SHA256(JSON.stringify([uppercase method, URL pathname, sorted
URLSearchParams string, canonicalBodyString])). Canonical body recursively sorts
object keys; GET/no-body uses the string `null`. It binds the exact target, query
and decision/evidence JSON. Auth assertions are not general-purpose backend
sessions. Same-request replay within the short window retains the existing
idempotent review semantics; tokens cannot authorize another route/body. No new
Redis replay state or unrelated authentication changes are introduced.

UAT resolves the subject through the active mapping and active backend account,
then applies the original reviewer allowlist, self-review, evidence freshness,
public-icon ownership and decision-conflict checks. Successful decisions store
the backend `reviewer_id` plus `dashboard_issuer` and `dashboard_user_id` in the
same transaction. Failure to persist external identity rolls back the decision.
Retries preserve the original immutable audit; they do not reattribute a decision.

Integration evidence URLs point to the integration route, not the original admin
route. Dashboard proxy rewrites them to its authenticated private preview route.
Old mobile/admin evidence URLs and access checks remain unchanged. No storage
keys, public evidence links or signing tokens are returned. Missing/invalid token:
401; disabled/unmapped/nonallowlisted reviewer: 403; invalid setup: 503.

Tests cover signed list/detail/evidence/review, mapping disablement, inactive
account, self-review, tampered requests and transactional identity audit, plus the
original visit-review regressions. Dashboard proxy tests additionally cover fresh
DB admin roles, response limits, HTTPS/no redirects and browser-token isolation.
No deployment, key generation for real environments or mapping writes were performed.
