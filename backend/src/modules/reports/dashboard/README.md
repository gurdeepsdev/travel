# Five-type report submission and dashboard review

## App submission (Bearer app login)

New APIs:

```http
POST /api/v1/groups/{groupId}/reports
POST /api/v1/communities/{communityId}/reports
Content-Type: application/json

{"reasonCode":"SPAM","description":"Optional explanation"}
```

Active membership in a non-deleted target is required; groups must be ACTIVE and banned community members are excluded. Outsiders, former members and unavailable targets get the same 404. The reporter is taken from authentication, never the body. Allowed reasons match existing user/post report reasons: SPAM, HARASSMENT, HATE_SPEECH, NUDITY_OR_SEXUAL_CONTENT, VIOLENCE, MISINFORMATION, IMPERSONATION, INTELLECTUAL_PROPERTY, OTHER. Optional description is trimmed, nonblank, maximum 500 characters. Unknown fields rejected.

New report: HTTP 201 `data={reportId,status:'PENDING',created:true}`. Existing pending/under-review report for the same reporter/type/target: HTTP 200 with original reportId/status and created=false; reason/description are not overwritten. Concurrent retries create one pending row. After resolution/dismissal a genuinely new report may be submitted. Maximum 20 new group/community reports per hour combined per reporter; existing pending retries remain available. Reporting does not leave/delete/ban the target or send notifications.

Existing user/post/message submission endpoints and response formats are unchanged. Message-specific reason codes such as SCAM and SEXUAL_CONTENT remain unchanged and are returned verbatim.

## Dashboard frontend APIs (separate dashboard login)

```http
GET   /api/app-reports?type=MESSAGE&status=PENDING&limit=20
GET   /api/app-reports/{reportType}/{reportId}
PATCH /api/app-reports/{reportType}/{reportId}/review

{"status":"RESOLVED","expectedStatus":"PENDING","message":"Reviewed; no automated moderation action."}
```

Types: USER, POST, MESSAGE, GROUP, COMMUNITY. Always retain both type and report ID; UUIDs can collide across source tables. Travel internal prefix: `/api/v1/integrations/dashboard/app-reports`. These internal routes are not app-token endpoints and are intentionally not added to app Swagger; dashboard Swagger has its own Reports management tag.

Queue default status PENDING; supported PENDING, UNDER_REVIEW, RESOLVED, DISMISSED, ALL. Optional type, reporterId, targetId, createdFrom/createdTo (ISO with offset), search (1–100 chars, literal case-insensitive reason/reporter name or exact report/target UUID). No message-body search. Pagination limit 1–50/default20 and opaque cursor, bound to reviewer and normalized filters/page size. Ordering: creation timestamp, ID, type descending; microseconds preserved. Reset cursor on filter changes.

List `data={reports,pagination:{hasMore,nextCursor}}`. Detail `data={report,target,history}` includes at most 50 latest review events. Target is a minimal USER/POST/GROUP/COMMUNITY summary or null if unavailable. Private reported-post captions are available to explicitly authorized report readers, without storage/media URLs, contacts or session data. For MESSAGE, target is `{id,contentRestricted:true}` without `reports:messages:read`; with that extra grant only the single reported message's text/sender/conversation ID is exposed, never conversation history or private media links. Soft-deleted message text is null regardless of grants.

Review requires trimmed 1–500 character message, expectedStatus=PENDING|UNDER_REVIEW and destination UNDER_REVIEW|RESOLVED|DISMISSED. PENDING may transition to any destination; UNDER_REVIEW may transition only to RESOLVED/DISMISSED. No reopen or note editing of final decisions. Identical destination/message retry by the same dashboard reviewer returns `updated:false`; changed/conflicting/stale decisions return409. Concurrent decisions lock the actual source row. Self-review involving the reporter or reported account/content owner is forbidden. Successful review returns `data={report,updated}`.

Legacy USER/POST dismissal is stored as REJECTED to preserve their existing constraints/app contract; the dashboard normalizes it to DISMISSED. MESSAGE and new GROUP/COMMUNITY reports store DISMISSED directly. No migration changes existing source statuses or existing duplicate-report indexes.

## Permissions, configuration and migration (not enabled here)

Migration `104_dashboard_reports.sql` creates entity reports, a normalized five-type view, dedicated reviewer mappings, append-only review events/access audit tables and indexes; it adds review metadata columns to existing message reports. No grants, reviewers or service keys are seeded. Requires existing users.users_reports, chat.message_reports, groups/community tables.

Travel: `REPORTS_DASHBOARD_ISSUER`, `REPORTS_DASHBOARD_PUBLIC_KEY` (RSA PEM or escaped-newline PEM).
Dashboard: `REPORTS_BACKEND_ORIGIN=https://apitest.artictern.com`, matching `DASHBOARD_REPORTS_ISSUER`, server-only `DASHBOARD_REPORTS_PRIVATE_KEY` in secret storage.

Explicit mapping in `users.dashboard_report_reviewers` connects dashboard staff ID/issuer to ACTIVE backend user. Grants: `reports:read`, `reports:review`, `reports:messages:read`; last two alone grant no access without reports:read. No reuse of app-user/visit/deletion mappings implicitly. Dashboard rechecks current admin role; travel independently checks mapping and route permissions in the transaction. Tokens are purpose-isolated RSA256, audience artictern-reports, scope reports:manage, lifetime60s, and bind method/path/query/body. No mobile token or signing secret is forwarded to the browser.

Successful reads, permission denials, missing reports, conflicts and reviews are audited with actor/type/key/action/outcome/result count. Access audit excludes descriptions, search text, message content and review-note text; it records whether message text was actually returned. Review notes are intentionally stored in the protected review history. Invalid tokens/invalid input fail before reading data. Any audit/history/source update failure rolls back the transaction; no partial response or review is committed.

Only report records/review history/audit are mutated. No automatic user suspension, account/post/message deletion, group/community membership change, notifications, logout or existing app feature changes. No grant or deployment performed.

## User report history

Dashboard: `GET /api/app-users/{userId}/reports`. Internal: `GET /api/v1/integrations/dashboard/app-reports/users/{userId}/history`.

Uses existing reports signing credentials and `reports:read`; no new grant or message-text permission required. Apply migration `105_user_report_history.sql` before updated backend code; it extends access audit with HISTORY, target user and scope, plus history indexes. It grants no permissions and changes no report/account data.

Scopes: `received` (default) covers reports against the account and its posts/messages; `submitted` covers reports filed by this user across all five types; `owned-entities` covers groups/communities currently owned by this user. Retained soft-deleted targets remain attributable; hard-deleted history cannot be reconstructed. Group/community reports are not implicitly personal received misconduct.

Optional filters: type, status (default ALL), createdFrom/createdTo. Pagination: limit1–50 (default20), cursor bound to reviewer/user/scope/filters/limit. Response data: userId, scope, reports, pagination, summary `{total, byType, byStatus}`. Every type/status bucket is present, including zeros. Counts cover the complete filtered result, ignoring cursor/limit; counts/page use one SQL snapshot. Legacy REJECTED appears as DISMISSED. Existing general queue still defaults to PENDING.

Mandatory HISTORY audit stores target_user_id, history_scope, outcome and page result_count. Audit failures fail closed. Reads never change reports, reviews, users, sessions or content. No target message text, contacts or sessions are included. Separate dashboard Swagger documents the public endpoint; mobile Swagger is unchanged.

## Local tests

```sh
RUN_DASHBOARD_REPORTS_DB_TESTS=1 NODE_ENV=test OTP_PROVIDER=fake NODE_OPTIONS=--experimental-vm-modules npx jest --config jest.config.cjs tests/integration/reports/dashboard-reports.test.js --runInBand --coverage=false --reporters=default --watchman=false
```

Uses isolated temporary PostgreSQL and signed local requests only; no live reviews or app-data changes.
