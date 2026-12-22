# Communities

Community creation always requires an image before any community, admin membership or chat is persisted. Multipart must include an actual nonempty `image` file (not a URL/text field), up to10 MiB and validated by signature. JSON must include a valid pre-uploaded `iconAssetId` owned by the creator and public, READY, non-deleted and image-typed. Missing JSON IDs fail existing field validation; missing multipart file returns400 COMMUNITY.IMAGE_REQUIRED. The repository also rejects absent IDs with400 COMMUNITY.IMAGE_REQUIRED, so internal create callers cannot omit the image. Invalid/unavailable assets return422 COMMUNITY.IMAGE_NOT_ALLOWED. Both existing creation flows remain supported; metadata-only community updates still do not require an image. No backfill, migration or existing-community changes.

`POST /communities/{communityId}/join` retains HTTP 200 and its existing data. The success message is `Request sent successfully.` for PENDING (including repeated pending requests), `Community joined successfully.` for a new ACTIVE membership, and `Already a community member.` for an existing ACTIVE membership. Joining, approval, error and duplicate-request behavior are unchanged.

Suggestions (`GET /api/v1/communities`) additionally return `joinRequestStatus: "PENDING"` and `joinRequestId: "<uuid>"` for the authenticated caller's pending JOIN request. Both are `null` otherwise, including rejected/cancelled requests and pending invitations. Render PENDING as **Requested** with Join disabled; refresh suggestions after joining/cancelling. Other users' request IDs are never returned. Accepted active members remain excluded. My communities and detail responses are unchanged; search and cursor pagination are unchanged.

All routes require Bearer authentication. Upload an image with `POST /api/v1/communities/images`, multipart field `image`, maximum 10 MiB, then use `data.asset.id` as `iconAssetId` in `POST /api/v1/communities` with `{name,description?,iconAssetId,joinType:OPEN|APPROVAL}`. Images are public, validated by file signature and must belong to the creating/updating user. Creation returns `data.community` with its `conversationId` and automatically adds the creator as ADMIN.

`GET /communities` discovers communities; `GET /users/me/communities` lists active memberships. Both accept search, limit (1–50) and cursor. Details: `GET /communities/{communityId}`. Any active admin can PATCH details or DELETE the community. `ownerId` tracks the original creator only and confers no additional access. Existing chat endpoints allow only active admins to send; members read/react. Deletion is soft and revokes chat access.

`POST /communities/{communityId}/join` activates OPEN memberships or returns `{status:PENDING,requestId}` for APPROVAL communities. Repeating a pending join returns the same request ID. Admins list requests with `GET /communities/{communityId}/join-requests?status=PENDING` and PATCH `.../{requestId}` with `{status:ACCEPTED|REJECTED}`. Requesters DELETE their own pending request to cancel. Rejected/cancelled users can request again. All admins can review regardless of the original request target.

`GET /communities/{communityId}/members` returns paginated users and profile images to active members. Admins PATCH `.../members/{userId}/role` with `{role:ADMIN|MEMBER}` or DELETE `.../members/{userId}`. Users POST `.../leave`. The last admin cannot demote themselves until another admin exists. If the last admin leaves/is removed, the earliest active member becomes admin; an empty community is archived. Leaving/removal revokes all chat history access.

Admins PUT `.../bans/{userId}` with optional `{reason}` to ban and revoke membership, GET `.../bans` to list, and DELETE `.../bans/{userId}` to unban. Unbanning does not restore membership; normal join rules apply. Admins cannot ban themselves. Banned users cannot discover, join or read the community/chat.

Community updates use the existing `chat.updated` event with type `conversation.updated`; refetch community/members/requests when relevant. Existing access checks suppress notifications after membership is revoked. These are metadata refresh notifications, not chat messages. Migration `086_community_management.sql` backfills missing legacy creator memberships and normalizes roles, retaining already-removed members as removed. Apply before deploying this code. Chat direct/group authorization is preserved.
# Multipart creation

`POST /api/v1/communities` also accepts authenticated `multipart/form-data`: required `name` and `image` (one supported image up to 10 MiB), optional `description` and `joinType` (`OPEN` default or `APPROVAL`). Do not send `iconAssetId` with multipart. Let the HTTP client generate the multipart boundary.

Existing JSON creation with `iconAssetId` and the separate `/communities/images` upload remain supported. Multipart persists the image asset, community, admin membership and conversation in one database transaction; the response envelope is unchanged.

Active admins can also PATCH `/communities/{communityId}` with multipart `name`, `description`, `joinType` and `image` (same 10 MiB image limit). All are optional, but at least one field or image is required. Omit unchanged fields; an omitted image or joinType stays unchanged. Image-only and metadata-only updates are supported. JSON PATCH with `iconAssetId`, including `description: null` to clear the description, remains supported. Multipart must not contain `iconAssetId`. The new asset, metadata changes and refresh event commit atomically; replaced images are not deleted because other records may reference them.

Community creation, member joins/leaves/removals, name/photo changes and admin promotion, demotion, removal or departure create `SYSTEM` chat notices transactionally. Existing history exposes `groupEvent` with `communityId`, `actorId`, `memberId`, `automatic` and type `COMMUNITY_CREATED`, `MEMBER_JOINED`, `MEMBER_LEFT`, `MEMBER_REMOVED`, `COMMUNITY_NAME_CHANGED`, `COMMUNITY_IMAGE_CHANGED`, `ADMIN_PROMOTED`, `ADMIN_DEMOTED`, `ADMIN_REMOVED` or `ADMIN_LEFT`. Automatic succession uses `ADMIN_PROMOTED` with `automatic: true`. Unchanged values produce no notice. Notices use existing `chat.updated` / `message.created` delivery, inbox ordering and unread counts; no new endpoint or socket event is required.

`MEMBER_JOINED` is emitted only when membership becomes active: open joining,
admin approval of a join request, or recipient acceptance of an invitation.
Pending/rejected join requests, pending/declined/cancelled invitations and repeated
successful joins/acceptances do not create join notices. Rejoining after departure
creates a new join notice. Approval uses the reviewing admin as `actorId` and the
joining user as `memberId`; open joining and invitation acceptance use the joining
user for both. Text uses the member's profile name, with username/fallback when
unavailable. `COMMUNITY_CREATED` uses the creator as actor/member.

Active regular-member leave/removal uses `MEMBER_LEFT`/`MEMBER_REMOVED`; banning
an active member counts as removal. Banning a nonmember or repeating a ban creates
no departure notice. Existing `ADMIN_LEFT`/`ADMIN_REMOVED` behavior is retained.
Creation and membership changes roll back if notice/event journaling fails.
Notices update the conversation's last message and follow existing SYSTEM-message
history, unread, immutable-message and access rules. Frontend should render SYSTEM
text as a centered notice, not an ordinary message bubble; no new API call is needed.
Creation now supplies an initial SYSTEM last-message preview; joining/departure
notices can also change ordering and unread counts under existing chat rules.
No historical backfill, migration, new push notification type or deployment is included.

Both community lists include `unreadCount`, `lastMessage` and `lastUnreadMessage`. Previews contain `id`, `senderId`, `type`, `text`, `deleted`, and UTC `createdAt`; they are null when unavailable. Unread counts include attachments and SYSTEM notices but exclude own, deleted, hidden and already-read messages, matching chat inbox rules. Suggestions never expose chat history: count is zero and both previews are null, and discovery remains creation-time ordered. My communities sort by latest visible message time (creation time for empty chats), descending with community ID as tie-breaker; cursors use the same timestamp. On `chat.updated` and reconnect, refresh the first page without an old cursor and preserve API order. Metadata updates without a chat notice do not change ordering.

Community admins can send/edit text up to 4096 characters and send up to 5 attachments per message (mixed images/videos supported). Upload each file through the existing attachment endpoint, then pass all asset IDs in one send-message request; text is optional for attachments. Apply migration `092_community_message_length.sql` before deploying. Direct/group limits remain 512 characters and 10 attachments. Admin notices already identify the promoted/demoted user with `groupEvent.memberId` and the acting admin with `groupEvent.actorId`.

Community creation, details, update, invitation list and community list objects include `shareUrl`, built from the existing `PUBLIC_WEB_URL` (default `https://artictern.com`) as `/community/{communityId}`. This replaces the old `/c/` path for newly generated links. It is not an invitation token: authentication, bans and OPEN/APPROVAL joining remain unchanged. Frontend/web must handle this app-link path; no website route or legacy redirect is deployed by this backend change.

## Invitations

- Active admins POST `/communities/{communityId}/invitations` with `{userId}`. Returns `data.invitation` and `updated`; duplicate pending invites reuse the same ID. Self-invites, inactive/blocked/banned users and existing members are rejected.
- Recipient GET `/users/me/community-invitations`; admins GET `/communities/{communityId}/invitations`. Both accept `limit`, `cursor`, and `status` (`PENDING` default, `ACCEPTED`, `DECLINED`, `CANCELLED`). List items include community details/shareUrl and inviter identity.
- Recipient PATCH `/communities/{communityId}/invitations/{invitationId}` with `{status:ACCEPTED|DECLINED}`. Acceptance joins as MEMBER immediately, including APPROVAL communities. The same decision is idempotent; conflicting decisions return 409. Fetch community details for conversationId after acceptance.
- Any active admin DELETE `/communities/{communityId}/invitations/{invitationId}` to cancel a pending invite. Ban/removal, inviter demotion/departure, community deletion or normal joining invalidate pending invites. An accepted invitation cannot be reused after leaving.

Opening a share link never auto-joins. A newly created invitation now atomically creates one `COMMUNITY_INVITATION_RECEIVED` notification for its recipient, with the inviting admin as actor, target `{type:COMMUNITY,id:communityId}` and a stable `community-invitation:<invitationId>:received` deduplication key. Existing pending invitation retries, accept/decline/cancel decisions and ordinary joins create no extra invitation notification. A new invitation after resolution has its own identity. Historical invitations are not backfilled. GROUPS notification preferences and the existing generic push flag apply; no new category or migration is introduced. Email and pre-membership recipient chat events are still not sent. Accepted membership changes retain the existing transactional `conversation.updated` chat event.

Notification list/read/realtime responses carry the standard actor details and `deepLink:https://artictern.com/community/<communityId>`, plus `navigation:{screen:COMMUNITY_INVITATIONS,deepLink,params:{communityId,invitationId}}`. Push data contains the corresponding flat string fields (`navigationScreen`, `communityId`, `invitationId`, actor identity and `deepLink`). Frontend must open the recipient invitation screen, fetch `GET /users/me/community-invitations`, and recheck current status before showing Accept/Decline; the link does not grant chat access. No notification body contains the private invitation message. Notification failure rolls back invitation creation. Existing migrations 091, 093 and 094 are prerequisites; no new migration or deployment is included.
