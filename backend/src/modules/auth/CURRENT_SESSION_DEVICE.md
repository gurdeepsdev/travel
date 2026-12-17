# Update current session device details

```http
PATCH /api/v1/auth/sessions/current/device
Authorization: Bearer <current access token>
Content-Type: application/json

{"deviceName":"Samsung Galaxy S24","deviceType":"android"}
```

At least one field is required. Omitted fields stay unchanged. Values are trimmed, nonempty strings; `deviceName` maximum 50 characters, `deviceType` maximum 100. Control characters, nulls, unknown fields and query parameters are rejected. Device type is a client-provided label (recommended `android`, `ios`, `web`); it is not used for authorization. No hardware identifier required.

HTTP 200: `data.session` uses the same session object as GET `/api/v1/auth/sessions`, with `current: true`, deviceName, deviceType, id, ipAddress, userAgent, createdAt and expiresAt. Refresh-token hashes are never returned.

The authenticated token/session determines the only updatable row. No session/user ID is accepted from the client. A missing, expired, removed or mismatched session returns 401; invalid input returns 400. Existing authentication validates the token and active user before the update; the SQL also checks session ownership and expiry. No upsert or new session is created.

This updates only `device_name`/`device_type`; access/refresh tokens, refresh hash, expiry, IP, user agent, creation time, push registrations and other sessions remain unchanged. No logout. Login/signup, OTP and refresh behavior are unchanged. Existing login callers can continue sending `x-device-name` and `x-device-type` during OTP verification.

Frontend can call once after session restoration when device labels are missing/outdated, then refresh the sessions list or replace the matching row from `data.session`. Render labels as plain text. Do not force logout/re-login to populate metadata.

No migration, environment configuration or deployment included.
