# Google sign-in (configuration pending)

`POST /api/v1/auth/google` accepts `{ "idToken": "<Google ID token>" }`.
Optional `x-device-name` (1–50 characters) and `x-device-type` (1–100) set session labels.
Response: standard success envelope with `data.user`, `data.session`, `data.accessToken`,
`data.refreshToken`. Refresh-token hashes are excluded. Tokens must not be logged.

The app's Continue with Google button obtains an ID token using the official Google SDK
and submits it over HTTPS. No additional OTP is required. Google tokens are not app
access tokens: use the returned app access token for authenticated APIs. Existing refresh,
logout, session/device registration and onboarding flows continue unchanged.

New identities use provider `google` and Google's immutable `sub`, never email as the
identity key. A new ACTIVE user and blank onboarding profile are created atomically with
the session and login audit. No Google avatar URLs are fetched and no client-supplied
email/name/subject is trusted. Concurrent sign-ins with the same subject share one account.
Inactive or moderation-restricted users cannot obtain a session. Matching email identities
or profile emails return 409; no existing account is silently linked or modified. Users
with an existing phone-only account should retain OTP login until a separately authenticated
Google-linking flow is implemented; this API cannot infer phone ownership from Google.
Google email is not copied into the profile or registered as an email OTP login identity.

Configuration remains unset. Before activation, provision OAuth Android clients for the app
package and actual debug/release/Play signing SHA-1 certificates; use a Web OAuth client ID
as the app's server client ID. Configure only the approved token audiences in
`GOOGLE_SIGN_IN_CLIENT_IDS` (comma-separated OAuth client IDs, no wildcard). Add iOS clients
when iOS is supported. No OAuth client secret, service-account key or Places API key is used
for ID-token verification. Missing configuration fails closed with 503 before network/DB work.
No migration is needed: existing auth.identities supports the `google` provider.

Errors: 400 invalid input; 401 invalid/expired/unverified Google token; 403 restricted
account; 409 explicit linking required; 429 IP rate limit (10/minute per process);
503 unconfigured/provider unavailable. The Google library verifies signature, expiry,
issuer and audience; verified email and immutable subject are required. Keep device clocks
accurate. The endpoint does not consume OTPs, alter OTP login/signup, enable Google in
Firebase, change current sessions or configure/deploy anything.

Validate a real Google-issued ID token and session lifecycle on UAT after configuration;
automated tests mock Google verification and use isolated PostgreSQL, not live accounts.
