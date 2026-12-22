# Feed and chat search

Both endpoints require an access token and return the existing success/error
envelopes. They are new read-only routes; normal feed, inbox, history, membership,
admin/send permissions, unread/read receipts and clear-chat behavior are unchanged.
Responses set `Cache-Control: private, no-store`. No shared result cache or saved
search-history table is added.

## Feed

`GET /api/v1/explore/search?q=agra&type=posts&limit=20`

`type` is `posts` (default), `users`, `cities` or `places`. One tab per request;
there is no `all` aggregate or independent sublist pagination.

- Posts/reels match captions (including hashtag text), author username/display
  name and linked place/city names. Existing post-card hydration is reused, not a
  second card format. Deleted posts, inactive/deleted authors and either-direction
  blocks are excluded. Own posts and PUBLIC posts are visible; PRIVATE posts
  require an established connection, matching existing feed visibility semantics.
  A profile's private flag does not override an explicitly PUBLIC post here,
  just as in the existing feed; no privacy setting or stored post visibility changes.
  An unknown visibility value never grants another user access.
- Users match username/display name; return `userId`, `username`, `displayName`,
  `isVerified` and nullable `profilePhoto: {id,url,mimeType}`. Private accounts may
  appear as identity-only results; no private posts/bio/contact details are returned.
  Inactive/deleted users and either-direction blocks are excluded.
- Cities match name, official name and country name. Return `id`, `name`,
  `officialName`, nullable `googleCityPlaceId`, nullable coordinates, `country: {id,name,code}` and nullable
  `image: {id,url,mimeType}`. Only active cities/countries are eligible.
- Places match name or city name. Return `id`, `name`, nullable coordinates,
  `city: {id,name,googleCityPlaceId}`, `country: {id,name,code}` and nullable image. Closed places and
  inactive cities/countries are excluded. Images use existing public local asset
  links; no image-catalog crawling or image-backed-only filter is introduced.

Example data:
```json
{
  "q": "agra", "type": "cities",
  "results": [{"id":"<cityId>","name":"Agra","officialName":null,
    "latitude":27.17,"longitude":78.0,"googleCityPlaceId":"<Google city Place ID>",
    "country":{"id":"<countryId>","name":"India","code":"IN"},"image":null}],
  "pagination": {"hasMore":false,"nextCursor":null}
}
```

### Itinerary city identifier

For `type=cities`, use `results[i].googleCityPlaceId` to supply the city Google Place ID to the existing itinerary flow. For `type=places`, use `results[i].city.googleCityPlaceId` from that place's actual parent city; the attraction's `id` and nested `city.id` remain internal UUIDs. This field name matches the existing explore city API's `googleCityPlaceId`.

Only `poi.cities.provider='GOOGLE_PLACES'` qualifies; the value comes from its trimmed provider_id. Missing/blank/non-Google identifiers are explicitly null. No UUID substitution, matching by city name, external Google lookup, data backfill or itinerary payload/validation change occurs. If null, the app must not pass the internal UUID as a Google Place ID. This additive projection does not change images, coordinates, search predicates/ranking, cursor binding, result order, pagination or privacy rules. No migration or deployment required by the code change.

Place result example:

```json
{"id":"<internal place UUID>","name":"Red Fort","city":{"id":"<internal city UUID>","name":"Delhi","googleCityPlaceId":"<Google city Place ID>"}}
```

## Chat

`GET /api/v1/chat/search?q=guri&scope=conversations&limit=20`

`scope=conversations` is default. Match direct peer username/display name, group
name or community name. Return inbox-style cards with conversation identity,
name/image, nullable `otherUser`, `requestStatus`, `canSend`, `muted`, `archived`,
`unreadCount`, `lastMessage`, `eventSequence`, creation/update timestamps and
group/community IDs. Search only existing accessible conversations, not all app
users. Pending-request cards retain existing inbox access; no new chat is created.

`GET /api/v1/chat/search?q=meeting&scope=messages&limit=20`

Optional `conversationId=<uuid>` restricts message search and returns 404 if that
conversation is inaccessible. It is invalid with conversation-name search.
`archived=false` is default for both scopes; use `archived=true` for archived chats.

Message results contain `id`, `messageId`, `conversationId`, `senderId`, `type`,
full `text`, match-focused `snippet`, `createdAt`, `sender: {id,username,displayName,
profilePhoto}` and `conversation: {id,type,name,groupId,communityId}`.
Text and snippets are plain text: never render as trusted HTML. Nullable/deleted
sender identity fields remain null. Only ACCEPTED conversations are searched for
messages; attachment captions can match, but files/audio/video are not inspected.
SYSTEM, deleted, hidden/cleared and blocked-sender messages are excluded. The
existing `chat.accessible_conversations` function enforces direct blocking,
active group/community membership, bans and deletions; no owner/admin bypass is
introduced. Community members can read/search but only existing admins can send.

Example data:
```json
{"q":"meeting","scope":"messages","results":[{
  "id":"<messageId>","messageId":"<messageId>","conversationId":"<conversationId>",
  "senderId":"<userId>","type":"TEXT","text":"Meeting tomorrow",
  "snippet":"Meeting tomorrow","createdAt":"2026-12-08T10:00:00Z",
  "sender":{"id":"<userId>","username":"guri","displayName":"Guri","profilePhoto":null},
  "conversation":{"id":"<conversationId>","type":"group","name":"Trip","groupId":"<groupId>","communityId":null}
}],"pagination":{"hasMore":false,"nextCursor":null}}
```

Search does not mark results read or restore cleared messages. New messages after
a clear remain eligible. Access/visibility is rechecked on each page. Opening an
older match requires frontend history pagination: the existing history endpoint
is newest-first and has no message-centered/around-message fetch. This change
does not add that separate API or promise a one-call jump to old history.

## Matching, validation and pagination

`q` is trimmed, 2–100 characters; control characters and unknown query fields
are rejected. Matching is case-insensitive. Names/captions support exact, prefix,
literal partial and trigram fuzzy matches (fuzzy requires at least 3 characters).
Message search uses PostgreSQL `simple` full-text terms, not arbitrary substrings,
semantic AI search, language translation, transliteration or file-content search.
Multiple full-text terms are ANDed; English stemming is not enabled.
Feed name matches across fields are ORed. `%`, `_` and backslashes are literal in
partial matching, not caller-supplied SQL patterns. All values are parameterized.

Order is exact > prefix > remaining matches, then full-text relevance for post
captions/message bodies where applicable, newest timestamp and UUID descending.
For name tabs, timestamp means profile/city/place creation; conversation results
use latest visible message time with conversation creation fallback.

`limit`: default 20, 1–50. Continue with URL-encoded `cursor=nextCursor` only while
`hasMore` is true. Cursor is versioned, validated and bound to viewer, normalized
query, tab/scope, conversation and archived filter. Changing those filters requires
starting over. Cursor is an opaque page position, not an access credential or a
snapshot of mutable results; later edits can change ranking. Empty results return
200 with `results: []`. Invalid query/cursor: 400; invalid/missing auth: 401;
inaccessible explicit conversation: 404. No total-count query is added.

Frontend: debounce 300 ms, cancel/ignore stale requests, keep backend ordering,
deduplicate IDs on append, use placeholders for null images and skip map actions
for null coordinates. Relative images use the API origin.

## Migration and verification

Migration `098_feed_chat_search_indexes.sql` enables `pg_trgm` and creates
idempotent GIN full-text/trigram indexes. It requires extension/index privileges.
It changes no access functions or application data. Standard index creation can
block writes; apply with a maintenance window and bounded lock/statement timeouts.
No migration, deployment, index creation or feature activation was run on UAT.

Tests cover authenticated routes, strict input/cursors, real PostgreSQL ranking,
privacy/blocks, deleted/inactive records, closed locations, accepted/pending chat
access, community member/admin send flags, hidden/cleared messages, membership
revocation, query-bound pagination, snippets and read-only behavior. The isolated
DB suite uses the actual existing conversation-access SQL function.
