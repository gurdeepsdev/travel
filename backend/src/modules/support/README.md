# App support tickets

App-only, existing app Bearer authentication; no dashboard routes or permissions. Migration `107_app_support_tickets.sql` creates only support tickets, messages and access audit tables/indexes. Requires existing auth.users and migration106 account restriction infrastructure used by app authentication. No provider credentials, grants or seeded tickets. Migration prepared, not applied live.

| Method | Path relative to /api/v1 | Purpose |
|---|---|---|
| POST | /support/tickets | Create own ticket and initial message |
| GET | /support/tickets | List own tickets |
| GET | /support/tickets/{ticketId} | Read own ticket/public conversation |
| POST | /support/tickets/{ticketId}/replies | Append own public reply |

## App integration

```http
POST /api/v1/support/tickets
Authorization: Bearer <app-access-token>
Content-Type: application/json

{
  "subject": "Unable to open itinerary",
  "category": "TECHNICAL",
  "message": "The itinerary screen closes when opened.",
  "clientRequestId": "267f2851-23be-4e1e-b56e-c0fd390b18d6"
}
```

Subject1–150 chars, message1–4000 chars, trimmed. NUL is rejected. Category optional/default GENERAL; allowed GENERAL, ACCOUNT, TECHNICAL, FEEDBACK, OTHER. Plain text only: clients render as escaped text, not HTML. UUID clientRequestId is required. Generate it once per new create/reply and retain identical normalized input and key for network retries. No userId, email, phone, status, sender, internal-note fields or attachment references are accepted.

New create/reply returns201; identical retry returns200 and `data.created=false` without inserting another message or consuming quota. Changed input with a reused key returns409 SUPPORT.IDEMPOTENCY_CONFLICT. Create keys are scoped to authenticated owner; reply keys to owner+ticket. An initial-message key cannot be reused as a reply on that ticket. Authorization/account checks apply to retries too. Replay returns original message and current ticket metadata, without resetting its status or updatedAt.

Creation/reply response `data`:

```json
{
  "ticket": {
    "id": "<ticket UUID>",
    "subject": "Unable to open itinerary",
    "category": "TECHNICAL",
    "status": "OPEN",
    "messageCount": 1,
    "lastMessageAt": "<ISO timestamp>",
    "createdAt": "<ISO timestamp>",
    "updatedAt": "<ISO timestamp>"
  },
  "message": {
    "id": "<message UUID>",
    "ticketId": "<ticket UUID>",
    "senderType": "USER",
    "message": "The itinerary screen closes when opened.",
    "createdAt": "<ISO timestamp>"
  },
  "created": true
}
```

The normal success/message/requestId/timestamp envelope is preserved.

```http
GET /api/v1/support/tickets?status=ALL&limit=20
GET /api/v1/support/tickets/<ticketId>?limit=20

POST /api/v1/support/tickets/<ticketId>/replies
Content-Type: application/json

{"message":"Additional details about the issue.","clientRequestId":"ed16d258-8b42-439b-bace-99cb7494b91e"}
```

List `data` contains `tickets` and `pagination:{hasMore,nextCursor}`. Status filter defaults ALL; allowed OPEN, IN_PROGRESS, WAITING_FOR_USER, RESOLVED, CLOSED, ALL. Detail `data` contains `ticket`, `messages`, `pagination`. Messages include the initial message and public user/staff replies, oldest first. List is ticket-createdAt/id descending; replies do not reorder tickets. Both support limit1–50/default20 and opaque cursor. URL-encode nextCursor, retain user/filter/limit and ticket when paginating. Reset cursor on changes. Cursors preserve PostgreSQL microseconds and cannot cross users, operations or tickets. Empty collections return200 and an empty array; final cursor is null.

Only authenticated owner IDs are used. Missing and other-user ticket IDs both return404 SUPPORT.NOT_FOUND; no target-owner lookup/contact data is exposed. Internal staff messages are excluded from thread, messageCount and lastMessageAt. Only senderType USER/STAFF is returned, not staff identity or internal/idempotency/audit metadata. Staff reply/status tooling is not implemented in this app-only phase; these records are reserved for future authorized dashboard implementation.

## Status, limits and atomicity

New tickets are OPEN. New replies are accepted on OPEN/IN_PROGRESS/WAITING_FOR_USER. WAITING_FOR_USER becomes OPEN; IN_PROGRESS/OPEN are preserved. RESOLVED/CLOSED reject new replies with409 SUPPORT.TICKET_CLOSED; no implicit reopen/status-edit/close/delete API. Identical earlier replies can still be retried after closure without reopening.

Per user rolling-hour limits:5 new tickets;30 new replies across all tickets. Initial messages and identical retries do not count as replies.429 SUPPORT.RATE_LIMITED; start a new action only after quota becomes available. Actor row locks serialize concurrent quota checks and moderation restriction changes. Inactive/restricted actors are denied inside the transaction as well as by existing middleware.

CREATE/LIST/DETAIL/REPLY success, retries and valid business not-found/conflict/rate/permission denials have mandatory metadata-only audit (actor UUID, optional ticket UUID, action/outcome/result count/time). No subject, message body, contact data, tokens, search, IP or device metadata is copied to audit. Invalid input/cursors and unauthenticated requests fail before business access. Audit failure returns500 and rolls back ticket/message/status changes; read audit failure returns no data. Detail holds the owned ticket while reading its thread/metadata consistently. Reads never change status/read flags. All responses use Cache-Control private, no-store.

No email/SMS/push, attachments, background jobs, account/session/profile/report mutations, dashboard integration or deployment. Existing notification SUPPORT placeholder remains unchanged.

## Swagger and tests

`support.openapi.yaml` is the independently valid support contract. Its paths/schemas are embedded identically in `today-apis.yaml` and served `today-apis.bundle.yaml`, tag **Support Tickets**. Other app API contracts are preserved; no dashboard Swagger changes.

```bash
RUN_SUPPORT_DB_TESTS=1 NODE_ENV=test OTP_PROVIDER=fake NODE_OPTIONS=--experimental-vm-modules \
  npx jest --config jest.config.cjs \
  tests/integration/support/support-tickets.test.js tests/unit/support/support-contract.test.js \
  --runInBand --coverage=false --reporters=default --watchman=false
```

Opt-in integration tests create/stop an isolated temporary PostgreSQL instance with local HTTP only; no live data/accounts/tickets are used. Contract tests validate standalone OpenAPI and compare embedded paths/schemas. Ownership, internal-note privacy, idempotency, pagination/cursor binding, rate races, status rules, audit rollback and unrelated-data preservation are covered.
