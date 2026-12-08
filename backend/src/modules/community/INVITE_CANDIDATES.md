# Community invite candidates

`GET /api/v1/communities/{communityId}/invite-candidates?limit=20`

Requires Bearer authentication and active community ADMIN membership. The owner
must also be an active ADMIN; ownership alone does not bypass access checks.
Deleted communities, banned admins, non-admins and outsiders return the same
404 `COMMUNITY.NOT_FOUND`. No community or connection details are exposed.

The standard success envelope contains:
```json
{
  "communityId": "<community-uuid>",
  "candidates": [{
    "userId": "<user-uuid>",
    "username": "example",
    "displayName": "Example User",
    "isVerified": false,
    "profilePhoto": null,
    "inviteStatus": "INVITE",
    "canInvite": true,
    "invitation": null
  }],
  "pagination": {"hasMore": false, "nextCursor": null}
}
```

Candidates are the current admin's established connections, excluding self,
blocked users in either direction, inactive/deleted users and community-banned
users. Active members have `ALREADY_MEMBER`/`canInvite:false`; a pending INVITE
from any admin has `INVITATION_SENT`/`canInvite:false`; otherwise `INVITE`/true.
Active membership takes precedence over stale pending invitations. JOIN requests
are not invitations. Declined/cancelled invitations do not disable a new invite.

Pending `invitation` contains `{id,status:"PENDING",invitedBy,expiresAt:null}`.
Unlike group invitations, community invitations currently do not expire. No
expiry or invitation behavior is changed by this read-only endpoint.

`profilePhoto` is nullable or `{assetId,url,mimeType}`. Prefix relative image URLs
with the API origin; use a placeholder when absent. Results use connection time
descending and connection ID descending, with microsecond-precise cursor values.
`limit`: 1–50, default 20. URL-encode `nextCursor` as `cursor` on the next request.
Search and unknown query parameters are rejected. Invalid query/cursor: 400;
missing/invalid authentication: 401. An authorized empty list returns 200.

To invite, use the existing `POST /api/v1/communities/{communityId}/invitations`
with `{"userId":"<candidate-userId>"}`. No `message` field is supported by that
community endpoint. Refresh candidates after sending or returning to the screen;
do not rely on locally cached statuses. Invitations still require acceptance.
No new migration, notification behavior or deployment is included.
