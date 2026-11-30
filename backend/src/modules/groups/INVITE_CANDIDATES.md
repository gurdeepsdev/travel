# Group invite candidates

`GET /api/v1/groups/{groupId}/invite-candidates?limit=20`

Requires the caller's bearer token and active ADMIN membership. Works for groups
with or without an itinerary. Use the internal group UUID, not the itinerary UUID.

```json
{
  "groupId": "33333333-3333-4333-8333-333333333333",
  "candidates": [{
    "userId": "22222222-2222-4222-8222-222222222222",
    "username": "example",
    "displayName": "Example User",
    "isVerified": false,
    "profilePhoto": null,
    "inviteStatus": "INVITE",
    "canInvite": true,
    "invitation": null
  }],
  "pagination": { "hasMore": false, "nextCursor": null }
}
```

The example is the `data` field of the standard success envelope.

| inviteStatus | Button | canInvite |
| --- | --- | --- |
| INVITE | Invite | true |
| INVITATION_SENT | Invitation sent (disabled) | false |
| ALREADY_MEMBER | Already a member (disabled) | false |

For INVITATION_SENT, `invitation` contains `id`, `status: PENDING`, `invitedBy`,
and `expiresAt`. A valid pending invitation from any group admin counts as sent.
Active membership takes precedence. Expired, declined, cancelled, or accepted
invitations without active membership allow a new invite. Removed members can
be invited again if they remain an eligible connection.

Only the caller's accepted connections with active accounts and undeleted profiles
appear; blocks in either direction exclude the user. This is not user discovery
and does not send a personal connection request.

To invite, call the existing `POST /api/v1/groups/{groupId}/invitations` with
`{"userId":"<candidate-user-id>"}` and optional `message`. After success, refresh
this list or update that row using the returned pending invitation. Refresh the
list when reopening the screen; do not persist status only in frontend memory.
Membership is created only after the invitee accepts.

Use `pagination.nextCursor` for the next request, keeping the same group. `limit`
defaults to 20 and supports 1–50. Ordering is connected time descending, then
connection ID descending. No search query is currently supported.

401 means authentication is required; 400 means invalid parameters/cursor; 404
means the group is missing, inactive, inaccessible, or its linked itinerary was
deleted. An authorized group with no eligible connections returns an empty list.

The endpoint is read-only, has no migration, and leaves existing group, invitation,
connection, chat, and notification behavior unchanged. The POST remains authoritative
if membership, blocking, or invitation status changes after this GET.
