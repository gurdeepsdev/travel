# Private profile phone verification

Migration: `102_profile_phone_verification.sql`. Apply before starting the updated backend.

Both endpoints require the current app user's Bearer access token:

```http
POST /api/v1/users/me/phone/send-otp
Content-Type: application/json

{"phone":"+919876543210"}
```

Returns `data: {challengeId, phone, expiresAt, resendAfterSeconds: 60}`. Indian 10-digit input is accepted; all stored/returned numbers use E.164. International input requires `+` and country code. No extensions or embedded separators.

```http
POST /api/v1/users/me/phone/verify-otp
Content-Type: application/json

{"challengeId":"<UUID from send>","phone":"+919876543210","otp":"123456"}
```

Returns `data: {phone, phoneVerified: true, phoneVerifiedAt}`. This is a private profile contact number, NOT a login identity. Existing contact number stays unchanged until successful verification. Login/signup, auth identities, login OTPs, sessions, tokens and email verification remain unchanged. No session is created.

Own `GET /api/v1/users/me` returns nullable `phone`, boolean `phoneVerified`, nullable `phoneVerifiedAt`. Public profiles/private previews omit all three. Generic profile PATCH cannot change them.

At most one successful send per 60 seconds and five per hour per user. Challenge expires within five minutes; maximum five invalid checks; successful verification is single-use. Successful resend supersedes earlier challenge IDs. Failed delivery preserves the existing challenge. Phone must be unique among profile contact numbers; login identity numbers are not migrated or checked. Superseded challenge IDs cannot be used even if the SMS provider reuses a code.

Errors: 400 invalid input or `USER.PHONE_OTP_INVALID`; 401 unauthenticated; 404 active profile unavailable; 409 `USER.PHONE_UNAVAILABLE` / `USER.PHONE_ALREADY_VERIFIED`; 429 `USER.PHONE_OTP_RATE_LIMITED`; 503 `USER.PHONE_DELIVERY_UNAVAILABLE` (includes provider outages/rate limits). Never return OTPs, provider references, credentials or raw delivery errors.

## Delivery configuration (not enabled by this change)

Set only when ready for real SMS delivery:

```dotenv
PROFILE_PHONE_OTP_PROVIDER=twilio
PROFILE_PHONE_TWILIO_ACCOUNT_SID=<AC SID>
PROFILE_PHONE_TWILIO_AUTH_TOKEN=<server-only secret>
PROFILE_PHONE_TWILIO_VERIFY_SERVICE_SID=<dedicated VA SID>
```

Configure the dedicated Twilio Verify service to use **six-digit** codes and enable SMS for intended destinations. The service must differ from `TWILIO_VERIFY_SERVICE_SID`; existing login credentials/config are never used as fallback. Configuration absent/invalid fails closed with 503. Provider calls time out after five seconds without automatic retries. Verification checks use the exact verification SID, not just the phone destination. Twilio can expire/delete a verification; those checks are treated as invalid.

Provider reference: https://www.twilio.com/docs/verify/api/verification-check

Local tests use a mocked delivery provider and isolated temporary PostgreSQL; no live SMS or UAT changes:

```sh
RUN_PROFILE_PHONE_DB_TESTS=1 NODE_ENV=test OTP_PROVIDER=fake NODE_OPTIONS=--experimental-vm-modules npx jest --config jest.config.cjs tests/unit/users/profile-phone tests/integration/users/profile-phone.test.js --runInBand --coverage=false --reporters=default --watchman=false
```
