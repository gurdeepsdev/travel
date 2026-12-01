# Clear my direct or group chat

```http
POST /api/v1/chat/conversations/{conversationId}/clear
Authorization: Bearer <accessToken>
```

No request body. Use the conversation UUID, not a group UUID or another user's ID.
The authenticated user is always the target; callers cannot clear another account.

```json
{
  "success": true,
  "message": "Chat cleared successfully.",
  "data": {"conversationId":"<conversation-uuid>","cleared":true}
}
```

- Works for current participants in direct and group conversations. Group members
  do not need admin privileges to clear their own copy. Community clear is not supported.
- Hides all existing messages only for that user, across their sessions/devices.
  The messages, files, reactions and other participants' history are not deleted.
- Existing hidden-message checks protect old attachments, previews, shared itinerary
  access and the message-reactions GET for that user. Other participants retain access.
- New messages received after the clear remain visible. Message send and clear use
  the same conversation lock, so concurrent sends resolve before or after the clear.
- Existing membership, archive/mute settings and read receipts remain unchanged.
  Hidden messages stop contributing to the caller's inbox preview and unread count.
- Repeated clear without newly visible messages is idempotent and emits no extra event.
- A private `chat.updated` event with `type: conversation.cleared` and `messageId: null`
  is recorded for the clearing user only, including reconnect replay. No push is sent.
- On success or that private event, clear cached messages, reply previews and reactor
  sheets for the conversation; reset cursors and refresh history, inbox and unread count.
  Do not remove the user from the group or clear other users' caches.
- 400: invalid conversation UUID, unexpected body/query. 401: authentication required.
  404: inaccessible/missing/deleted chat or removed/blocked participant.
  403 `CHAT.CLEAR_NOT_ALLOWED`: unsupported conversation type.

Requires `085_chat_private_clear_events.sql` before deploying the clear endpoint and
target-aware outbox worker together. It adds only nullable `target_user_id` to the
chat outbox; existing broadcast events retain their current delivery behavior.

This is personal history clearing, not delete-for-everyone, account deletion, group
deletion or logout. No restore endpoint is included. No live chats should be cleared
as part of deployment verification without explicit authorization for that chat.
