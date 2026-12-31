import { buildAssetUrl } from '../users/utils/asset-url.util.js';
import { notificationNavigation } from './notification-navigation.js';
import {socialNotificationCopy,chatPushCopy} from './notification-copy.js';

// Batch hydration keeps notification pagination constant-query rather than querying per actor.
export async function hydrateNotifications(client, rows) {
  if (!rows.length) return rows;
  const ids = [...new Set(rows.flatMap(row => [row.actor_id, row.target.type === 'USER' ? row.target.id : null]).filter(Boolean))];
  const profiles = ids.length ? (await client.query(`SELECT p.user_id,p.username,p.display_name,
      a.id AS photo_id,a.storage_provider,a.storage_key,a.is_public,a.mime_type
    FROM users.profiles p JOIN auth.users u ON u.id=p.user_id AND u.status='ACTIVE'
    LEFT JOIN media.assets a ON a.id=p.profile_photo_asset_id AND a.deleted_at IS NULL
      AND a.is_public IS TRUE AND a.mime_type LIKE 'image/%'
    WHERE p.user_id=ANY($1::uuid[]) AND p.deleted_at IS NULL
      AND NOT EXISTS(SELECT 1 FROM users.blocked_users b WHERE
        (b.user_id=$2 AND b.blocked_user_id=p.user_id) OR (b.user_id=p.user_id AND b.blocked_user_id=$2))`, [ids, rows[0].user_id])).rows : [];
  const users = new Map(profiles.map(p => {
    const url = p.photo_id ? buildAssetUrl({assetId:p.photo_id,storageProvider:p.storage_provider,storageKey:p.storage_key,isPublic:p.is_public}) : null;
    return [p.user_id, {userId:p.user_id,username:p.username,displayName:p.display_name,
      profilePhoto:url ? {assetId:p.photo_id,url,mimeType:p.mime_type} : null}];
  }));
  const conversationIds=rows.filter(row=>row.target.type==='CONVERSATION').map(row=>row.target.id);
  const conversations=conversationIds.length ? (await client.query('SELECT id,group_id,community_id FROM chat.conversations WHERE id=ANY($1::uuid[])',[conversationIds])).rows : [];
  const byConversation=new Map(conversations.map(c=>[c.id,c]));
  const commentIds=rows.filter(row=>row.target.type==='COMMENT').map(row=>row.target.id);
  const comments=commentIds.length?(await client.query(`SELECT c.id,c.post_id,c.parent_comment_id FROM explore.comments c
    JOIN explore.posts p ON p.id=c.post_id AND p.deleted_at IS NULL WHERE c.id=ANY($1::uuid[])`,[commentIds])).rows:[];
  const byComment=new Map(comments.map(c=>[c.id,c]));
  return rows.map(row=>{
    const actor=users.get(row.actor_id)??null;
    const navigation=notificationNavigation(row,users.get(row.target.id),byConversation.get(row.target.id),byComment.get(row.target.id));
    const copy=['DIRECT_MESSAGE_RECEIVED','GROUP_MESSAGE_RECEIVED'].includes(row.type)
      ?chatPushCopy({...row,actor,navigation}):socialNotificationCopy({...row,actor});
    return {...row,actor,...copy,navigation};
  });
}
