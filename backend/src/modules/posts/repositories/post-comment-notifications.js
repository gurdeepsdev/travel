import Notifications from '../../notifications/notification.repository.js';

export async function notifyPostComment(client,comment){
  const {rows:[post]}=await client.query(`SELECT p.user_id AS owner_id,parent.user_id AS parent_owner_id
    FROM explore.posts p LEFT JOIN explore.comments parent ON parent.id=$2 AND parent.post_id=p.id
    WHERE p.id=$1 AND p.deleted_at IS NULL`,[comment.post_id,comment.parent_comment_id]);
  if(!post)return;
  const recipients=new Map([[post.owner_id,'POST_COMMENT_RECEIVED']]);
  if(post.parent_owner_id)recipients.set(post.parent_owner_id,'COMMENT_REPLY_RECEIVED');
  for(const [userId,type]of [...recipients].sort(([a],[b])=>a.localeCompare(b))){
    if(userId===comment.user_id)continue;
    const {rows}=await client.query(`SELECT p.user_id FROM users.profiles p WHERE p.user_id=$1 AND p.deleted_at IS NULL
      AND NOT EXISTS(SELECT 1 FROM users.blocked_users b WHERE
        (b.user_id=$1 AND b.blocked_user_id=$2) OR (b.user_id=$2 AND b.blocked_user_id=$1))`,[userId,comment.user_id]);
    if(!rows.length)continue;
    // Lock a durable actor/post window, not the deletable comment row.
    const claimed=await client.query(`INSERT INTO notification.comment_alert_windows(user_id,actor_id,post_id,thread_id,expires_at)
      VALUES($1,$2,$3,$4,clock_timestamp()+INTERVAL '5 minutes')
      ON CONFLICT(user_id,actor_id,post_id,thread_id) DO UPDATE SET expires_at=EXCLUDED.expires_at
      WHERE notification.comment_alert_windows.expires_at<=clock_timestamp() RETURNING user_id`,
    [userId,comment.user_id,comment.post_id,comment.parent_comment_id??comment.post_id]);
    if(!claimed.rows.length)continue;
    await Notifications.createInTransaction(client,{
      userId,actorId:comment.user_id,eventKey:`post-comment:${comment.id}:${type}`,type,
      title:type==='COMMENT_REPLY_RECEIVED'?'New reply':'New comment',
      body:type==='COMMENT_REPLY_RECEIVED'?'Someone replied to your comment.':'Someone commented on your post.',
      target:{type:'COMMENT',id:comment.id},
    });
  }
}
