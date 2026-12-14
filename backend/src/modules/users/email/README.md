# Private profile email verification

Requires migration `100_profile_email_verification.sql` before running the new backend. No backfill: existing users start with `email=null`, `emailVerified=false`, `emailVerifiedAt=null` in their own profile. Login emails are authentication identities, not automatically copied into profile contact email. This flow never creates/replaces login identities, accounts, sessions or login OTPs; it is not account linking.

Both routes require the user's existing Bearer access token:

```http
POST /api/v1/users/me/email/send-otp
Content-Type: application/json

{"email":"person@example.com"}
```

HTTP 200 standard envelope: `data={challengeId,email,expiresAt,resendAfterSeconds:60}`. Email is trimmed/lowercased. Retain challengeId and normalized email for verification. The existing profile email is unchanged. Wait 60 seconds between successful sends; maximum five successful sends per hour across all email addresses for the user. Successful resend supersedes prior pending profile-email codes; failed delivery does not invalidate the previous code.

```http
POST /api/v1/users/me/email/verify-otp
Content-Type: application/json

{"challengeId":"<uuid-from-send>","email":"person@example.com","otp":"123456"}
```

HTTP 200 standard envelope: `data={email,emailVerified:true,emailVerifiedAt}`. Refresh `GET /api/v1/users/me` afterwards; `data.profile` includes these three private email fields. Public profile responses omit them. Generic profile PATCH cannot update email or its verification state.

Codes are provider-verified, challenge/user/email-bound, single-use, valid for at most five minutes, and limited to five attempts. Invalid attempts commit their counters. Per-user profile row locking serializes sends/verifications; email uniqueness is case-insensitive across profile contact emails, including concurrent claims. Verified values change only in the same transaction that consumes the challenge. Other accounts and login/session tables are never modified.

Errors: 400 `COMMON.VALIDATION_FAILED` or `USER.EMAIL_OTP_INVALID`; 401 unauthenticated; 404 unavailable/deleted/inactive profile; 409 `USER.EMAIL_UNAVAILABLE` / `USER.EMAIL_ALREADY_VERIFIED`; 429 `USER.EMAIL_OTP_RATE_LIMITED`; 503 `USER.EMAIL_DELIVERY_UNAVAILABLE`. OTP invalid includes expired, consumed, superseded, wrong-user/email and exhausted challenges without identifying which condition occurred. Preserve the old email on every error. Requesting a code does not reserve ownership of the proposed address.

## Server-only delivery configuration

Configure a dedicated SimpleVerify email service using the existing provider API contract (`POST /verify/send` type=email; `POST /verify/check` verification_id/code):

```dotenv
PROFILE_EMAIL_OTP_PROVIDER=simpleverify
PROFILE_EMAIL_OTP_BASE_URL=https://<approved-provider-host>/<api-version>
PROFILE_EMAIL_OTP_API_KEY=<server-only-secret>
```

No defaults, fake codes or fallback to the login/SMS OTP provider. Missing/invalid configuration fails closed with 503. HTTPS only, redirects disabled, five-second request timeout and 64 KiB maximum response. Provider must return `data.verification_id`, a future ISO `data.expires_at`, and boolean `data.valid` for checks. These credentials must remain isolated from login OTP delivery so resends cannot invalidate login codes. Never put them in a mobile app, Swagger example, logs or VITE variables. Test codes/provider references are not exposed by our API or logged by the adapter.

This implementation and its tests do not configure the provider, send real email, change UAT, or deploy anything. Real email delivery must be configured and verified separately before enabling the feature in an environment.

## Tests

`RUN_PROFILE_EMAIL_DB_TESTS=1` enables the isolated PostgreSQL integration suite; it creates and removes its own `/tmp/artictern-profile-email-*` cluster and never uses the application database. Provider calls are mocked. Tests cover add/change, preservation until verification, expiry, attempt limits, replay, resend and rate limits, concurrency, duplicate ownership, error rollback and unchanged auth tables. Route/provider tests cover authenticated scope, strict validation, private fields and delivery failures without credential exposure.
