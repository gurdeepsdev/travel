import Database from '../../database/database-manager.js';
import Repository from './chat.repository.js';
import AppError from '../../core/errors/app-error.js';
import {decodeCursor,encodeCursor} from '../../shared/utils/cursor.js';
import {buildAssetUrl} from '../users/utils/asset-url.util.js';

const fail=(code,message,statusCode)=>{throw new AppError({code:`CHAT.${code}`,message,statusCode});};

export async function listMessageReactions(userId,conversationId,messageId,{limit=20,cursor,reaction}={}) {
  const position=decodeCursor(cursor);
  return Database.transaction(async client=>{
    await client.query('SET TRANSACTION ISOLATION LEVEL REPEATABLE READ READ ONLY');
    const conversation=await Repository.access(client,conversationId,userId);
    if(!conversation)fail('CONVERSATION_NOT_FOUND','Conversation is unavailable.',404);
    if(conversation.request_status!=='ACCEPTED')fail('REACTION_NOT_ALLOWED','Accept the message request first.',403);
    const {rows:messages}=await client.query(`SELECT id FROM chat.chat_messages m
      WHERE m.id=$1::uuid AND m.conversation_id=$2::uuid AND m.deleted_at IS NULL
        AND NOT EXISTS (SELECT 1 FROM chat.hidden_messages h WHERE h.message_id=m.id AND h.user_id=$3::uuid)`,
      [messageId,conversationId,userId]);
    if(!messages.length)fail('MESSAGE_NOT_FOUND','Message is unavailable.',404);
    const {rows}=await client.query(`
      SELECT r.id,r.reaction,r.created_at,r.created_at::text AS cursor_time,
        u.id AS user_id,p.username,p.display_name,
        a.id AS photo_id,a.storage_key AS photo_storage_key,a.storage_provider AS photo_storage_provider,
        a.is_public AS photo_is_public,a.mime_type AS photo_mime_type
      FROM chat.message_reactions r
      JOIN auth.users u ON u.id=r.user_id AND u.status='ACTIVE'
      JOIN users.profiles p ON p.user_id=u.id AND p.deleted_at IS NULL
      LEFT JOIN media.assets a ON a.id=p.profile_photo_asset_id AND a.deleted_at IS NULL AND a.mime_type LIKE 'image/%'
      WHERE r.message_id=$1::uuid AND ($2::text IS NULL OR r.reaction=$2)
        AND NOT EXISTS (SELECT 1 FROM users.blocked_users b
          WHERE (b.user_id=$3::uuid AND b.blocked_user_id=u.id)
             OR (b.user_id=u.id AND b.blocked_user_id=$3::uuid))
        AND ($4::timestamp IS NULL OR (r.created_at,r.id)<($4::timestamp,$5::uuid))
      ORDER BY r.created_at DESC,r.id DESC LIMIT $6`,
      [messageId,reaction??null,userId,position?.createdAt??null,position?.id??null,limit+1]);
    const page=rows.slice(0,limit),hasMore=rows.length>limit,last=page.at(-1);
    return {conversationId,messageId,reactions:page.map(row=>({
      id:row.id,reaction:row.reaction,createdAt:row.created_at,
      user:{id:row.user_id,username:row.username,displayName:row.display_name,
        profilePhoto:row.photo_id?{assetId:row.photo_id,mimeType:row.photo_mime_type,
          url:buildAssetUrl({assetId:row.photo_id,storageKey:row.photo_storage_key,
            storageProvider:row.photo_storage_provider,isPublic:row.photo_is_public})}:null},
    })),pagination:{hasMore,nextCursor:hasMore?encodeCursor({createdAt:last.cursor_time,id:last.id}):null}};
  });
}
