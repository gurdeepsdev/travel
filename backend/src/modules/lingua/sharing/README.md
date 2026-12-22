# Local Lingo score cards and links (app only)

Explicitly share a completed owned lesson attempt. App authentication is unchanged; no new chat message type, conversation permissions, quiz/scoring behavior, provider credentials or dashboard work. Migration `108_lingua_score_shares.sql` adds a share snapshot per attempt and metadata-only audit. Requires lingua attempts (073) and existing app restriction infrastructure (106). The separate pending support migration107 is not changed by this feature. Nothing applied/deployed.

## API

```http
POST /api/v1/lingua/attempts/{attemptId}/share
Authorization: Bearer <app-access-token>
Content-Type: application/json

{}
```

Call only after the user taps Share and confirms public score publication. No score/user/conversation data is accepted from the app. Reads the server's completed attempt and preserves existing percentage rounding. Incomplete attempts return422; missing/foreign attempts both404. A live link is reused (200/created=false) without extending expiry. Otherwise a new 256-bit random URL token and30-day expiry are created (201/created=true). Token is unrelated to attempt/user IDs. Up to20 new links/hour/user; live reuse is excluded. Concurrent requests reuse a single live row.

Normal success envelope, `data`:

```json
{
  "share": {
    "url": "https://apitest.artictern.com/api/v1/lingua/score-shares/<token>",
    "cardUrl": "https://apitest.artictern.com/api/v1/lingua/score-shares/<token>/card.png",
    "text": "I scored 2/3 (66.67%) in Local Lingo — French: At the café.\nhttps://apitest.artictern.com/api/v1/lingua/score-shares/<token>",
    "languageName": "French",
    "lessonTitle": "At the café",
    "score": {"correctCount": 2, "questionCount": 3, "percentage": 66.67},
    "expiresAt": "<ISO timestamp>",
    "card": {"mimeType": "image/png", "fileName": "artictern-local-lingo-score.png", "width": 1200, "height": 630}
  },
  "created": true
}
```

No user name/username/profile/contact, user/attempt UUID, answers, review payload, itinerary, session/token credentials or progress is returned/published. Snapshot contains language/lesson titles and score only; later lesson/attempt edits do not rewrite an existing live snapshot. ExpiresAt is operational metadata. Public access is intentional for social previews; anyone holding the URL can view/forward the published score. Do not add app access tokens to any share URL or external request.

```http
GET /api/v1/lingua/score-shares/{token}
GET /api/v1/lingua/score-shares/{token}/card.png
```

No login needed. First route serves HTML with escaped Open Graph title/description/image and no scripts; second serves an actual PNG, not SVG. Both validate live token, expiry, completed source attempt and active/unrestricted owner on every origin request. Unknown/expired/revoked/removed-source/restricted-owner links all404. Malformed token/body/query400. No public answer/result/review API is added. Public page/card limit is shared at120 requests/minute/IP per process; trusted-proxy configuration determines whether the app sees individual client IPs. It is not a distributed quota. No public view-audit writes.

Responses use private,no-store and noindex/nofollow/noarchive/no-referrer headers. HTML has restrictive CSP and no remote scripts/assets. Labels are escaped and card labels truncated for display; share.text is plain text. The existing request logger still logs route URLs: share URLs are public-score capabilities, so restrict/redact access logs operationally if needed. The public origin must be reachable by WhatsApp preview crawlers.

## WhatsApp / Instagram frontend integration

1. User taps Share; request/create the score share using existing app Bearer authentication.
2. For WhatsApp link sharing, invoke native sharing with share.text or share.url. WhatsApp decides whether/when to generate its Open Graph preview.
3. For image sharing (including Instagram), download cardUrl to an app-private temporary file using share.card.fileName/mimeType. Invoke the platform's image/file share sheet or the app's existing supported Instagram integration. Delete the temporary file according to the app's normal cache lifecycle.
4. Do not assume Instagram supports link-only posting. These APIs do not post externally, manage Instagram/WhatsApp credentials or confirm delivery. A successful create response means the card/link exists, not that it was sent.

## Existing app chat / group / community sharing

Reuse existing conversation creation/lookup, then send share.text as an ordinary TEXT message. No new scoreShareId/itineraryId/assetId field or score-specific bypass is added.

```http
POST /api/v1/chat/conversations
Authorization: Bearer <app-access-token>
Content-Type: application/json

{"type":"group","groupId":"<group UUID>"}
```

For direct use `{type:"direct",userId:"<recipient UUID>"}`; community uses `{type:"community",communityId:"<community UUID>"}`. These examples use existing contracts, not new endpoints. Obtain conversationId from the existing response/list as usual.

```http
POST /api/v1/chat/conversations/{conversationId}/messages
Authorization: Bearer <app-access-token>
Content-Type: application/json

{"text":"<share.text exactly as returned>","clientMessageId":"<new UUID>"}
```

Existing membership/block/request-status/send permission, idempotency, limits and event delivery remain authoritative. A generated link does not confer conversation access or permission to send. Restricted/pending/outsider targets must continue to show existing chat errors; never retry through another channel automatically. Sharing creates no messages until the frontend calls the existing send route. No score-specific message rendering/preview is required: the text URL works. To share the PNG inside app chat, the frontend may use the existing authenticated attachment upload/send workflow; never pass the public URL as assetId or silently import remote media.

## Revocation, privacy and audit

```http
DELETE /api/v1/lingua/attempts/{attemptId}/share
Authorization: Bearer <app-access-token>
```

Optional empty body only. Owner-only idempotent200 `{data:{revoked:true|false}}`. Revocation checks ownership even if no share exists. Previously fetched/cached/downloaded cards, third-party social previews and sent chat text cannot be erased; origin page/card requests after revocation return404. A subsequent create uses a different token, never reviving an old URL. Old chat links will become unavailable. Expiry is checked at request time without a scheduler. Source hard-deletion cascades share removal. Suspension hides public scores while active; restoring access may make an otherwise unexpired/unrevoked link viewable again.

CREATE/REUSE/REVOKE success and business denials/incomplete/not-found/rate failures have mandatory metadata audit (actor/attempt IDs, operation/outcome/time). No score text, token or profile fields copied to audit. Audit failure rolls back publication/revocation and returns no share data. Invalid tokens/cursors/input fail before data access. Attempts/answers/progress, profiles, sessions, support and chat records are never changed by share/view/revoke operations.

## Configuration / docs / tests

Optional `LINGUA_SCORE_SHARE_ORIGIN` is an origin only, without path/query/fragment/credentials. Defaults to `https://apitest.artictern.com`; configure the actual production API origin before production rollout. HTTPS required except loopback HTTP in NODE_ENV=test/development. Request Host/X-Forwarded-Host is never used for generated URLs. Invalid config503 before publication. Public HTML/PNG paths live on the API and need no frontend deployment/domain mapping. No signing keys or external provider needed.

Existing sharp dependency renders controlled SVG to PNG. Backend Docker adds only `font-dejavu` alongside existing ffmpeg to ensure card text renders on Alpine. Non-Docker environments need an available sans-serif font (DejaVu Sans recommended). No user image, remote asset fetch or image-generation service is used.

Standalone `lingua-score-sharing.openapi.yaml` validates independently; matching paths/schemas are added to app source/served Swagger under **Local Lingo Score Sharing**. Existing support contract remains unchanged.

```bash
RUN_LINGUA_SHARE_DB_TESTS=1 NODE_ENV=test OTP_PROVIDER=fake NODE_OPTIONS=--experimental-vm-modules \
  npx jest --config jest.config.cjs tests/integration/lingua/score-sharing.test.js tests/unit/lingua/score-sharing.test.js \
  --runInBand --coverage=false --reporters=default --watchman=false
```

Tests use isolated temporary PostgreSQL and local HTTP. Covers completed ownership, score tamper rejection, snapshots, concurrent reuse, audit rollback, expiry/revocation, origin safety, XSS-safe HTML/SVG, actual PNG dimensions, public throttling and compatibility with existing direct/group/community TEXT contracts. Native WhatsApp/Instagram delivery is not device-tested. No push, merge or deployment performed.
