import Notifications from '../notifications/notification.repository.js';
import Database from '../../database/database-manager.js';
import Service from './chat.service.js';
import AppError from '../../core/errors/app-error.js';

// Presence is scoped to an authenticated session and expires without a leave event.
export async function setNotificationPresence(userId,sessionId,conversationId,active){
  await Service.get(userId,conversationId);
  if(!active){
    await Database.query('DELETE FROM chat.notification_presence WHERE user_id=$1 AND session_id=$2 AND conversation_id=$3',[userId,sessionId,conversationId]);
    return {active:false,expiresInSeconds:0};
  }
  const {rows}=await Database.query(`INSERT INTO chat.notification_presence(user_id,session_id,conversation_id,expires_at)
    SELECT $1,$2,$3,clock_timestamp()+INTERVAL '45 seconds' FROM auth.sessions s
    WHERE s.id=$2 AND s.user_id=$1 AND s.expires_at>CURRENT_TIMESTAMP AT TIME ZONE 'UTC'
      AND EXISTS(SELECT 1 FROM chat.accessible_conversations($1) c WHERE c.id=$3 AND c.request_status='ACCEPTED')
    ON CONFLICT(session_id,conversation_id) DO UPDATE SET expires_at=EXCLUDED.expires_at
    RETURNING conversation_id`,[userId,sessionId,conversationId]);
  if(!rows.length){throw new AppError({code:'CHAT.CONVERSATION_NOT_FOUND',statusCode:404,message:'Conversation is unavailable.'});}
  return {active:true,expiresInSeconds:45};
}

export async function createChatInboxNotifications(client,event,userIds){
  if(event.event_type!=='message.created'||!event.message_id||!userIds.length){return;}
  const {rows:[message]}=await client.query(`SELECT m.sent_by,c.conversation_type FROM chat.chat_messages m
    JOIN chat.conversations c ON c.id=m.conversation_id AND c.deleted_at IS NULL
    WHERE m.id=$1 AND m.conversation_id=$2 AND m.deleted_at IS NULL AND m.message_type<>'SYSTEM'`,[event.message_id,event.conversation_id]);
  if(!message){return;}
  const {rows}=await client.query(`SELECT u.id FROM auth.users u JOIN users.profiles p ON p.user_id=u.id AND p.deleted_at IS NULL
    WHERE u.id=ANY($1::uuid[]) AND u.id<>$2 AND u.status='ACTIVE'
    AND EXISTS(SELECT 1 FROM chat.accessible_conversations(u.id) c WHERE c.id=$3 AND c.request_status='ACCEPTED')
    AND NOT EXISTS(SELECT 1 FROM users.blocked_users b WHERE
      (b.user_id=u.id AND b.blocked_user_id=$2) OR (b.user_id=$2 AND b.blocked_user_id=u.id))
    AND NOT EXISTS(SELECT 1 FROM chat.conversation_settings s WHERE s.user_id=u.id AND s.conversation_id=$3
      AND (s.is_muted OR s.is_archived OR (s.last_read_at,s.last_read_id)>=(
        SELECT m.created_at,m.id FROM chat.chat_messages m WHERE m.id=$4)))
    AND NOT EXISTS(SELECT 1 FROM chat.message_receipts r WHERE r.message_id=$4 AND r.user_id=u.id AND r.read_at IS NOT NULL)
    AND NOT EXISTS(SELECT 1 FROM chat.hidden_messages h WHERE h.message_id=$4 AND h.user_id=u.id)
    AND NOT EXISTS(SELECT 1 FROM chat.notification_presence p JOIN auth.sessions s ON s.id=p.session_id AND s.user_id=p.user_id
      WHERE p.user_id=u.id AND p.conversation_id=$3 AND p.expires_at>clock_timestamp()
        AND s.expires_at>CURRENT_TIMESTAMP AT TIME ZONE 'UTC') ORDER BY u.id`,
  [userIds,message.sent_by,event.conversation_id,event.message_id]);
  for(const user of rows){
    await Notifications.createInTransaction(client,{
      userId:user.id,actorId:message.sent_by,eventKey:`chat-message:${event.message_id}`,
      type:message.conversation_type==='direct'?'DIRECT_MESSAGE_RECEIVED':'GROUP_MESSAGE_RECEIVED',
      title:'New message',body:'You received a new message.',target:{type:'CONVERSATION',id:event.conversation_id},
    });
  }
}
