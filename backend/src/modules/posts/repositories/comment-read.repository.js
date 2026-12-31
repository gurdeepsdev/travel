import Database from '../../../database/database-manager.js';

// Fixed aliases and parameter $2 are shared by targeted lookup and liker authorization.
export const commentReadAccessSQL=`post.deleted_at IS NULL
  AND (post.user_id=$2::uuid OR (
    (UPPER(BTRIM(post.visibility))='PUBLIC' OR EXISTS(SELECT 1 FROM users.connections connection
      WHERE connection.user_low_id=LEAST($2::uuid,post.user_id)
        AND connection.user_high_id=GREATEST($2::uuid,post.user_id)))
    AND NOT EXISTS(SELECT 1 FROM users.blocked_users blocked WHERE
      (blocked.user_id=$2::uuid AND blocked.blocked_user_id=post.user_id)
      OR (blocked.user_id=post.user_id AND blocked.blocked_user_id=$2::uuid))))
  AND NOT EXISTS(SELECT 1 FROM users.blocked_users blocked WHERE
    (blocked.user_id=$2::uuid AND blocked.blocked_user_id=comment.user_id)
    OR (blocked.user_id=comment.user_id AND blocked.blocked_user_id=$2::uuid))`;

export default {
  async findVisibleById({commentId,viewerUserId}){
    const {rows}=await Database.query(`SELECT comment.id,comment.post_id,comment.user_id,
      comment.comment,comment.parent_comment_id,comment.like_count,comment.created_at,comment.updated_at,
      profile.username,profile.display_name,profile.is_verified,
      photo.id AS profile_photo_id,photo.storage_provider AS profile_photo_storage_provider,
      photo.bucket AS profile_photo_bucket,photo.storage_key AS profile_photo_storage_key,
      photo.mime_type AS profile_photo_mime_type,
      comment.user_id=$2::uuid AS viewer_is_author,
      (comment.user_id=$2::uuid OR post.user_id=$2::uuid) AS can_view_likes,
      EXISTS(SELECT 1 FROM explore.comment_likes l WHERE l.comment_id=comment.id AND l.user_id=$2::uuid) AS viewer_has_liked,
      (SELECT count(*)::bigint FROM explore.comments reply WHERE reply.parent_comment_id=comment.id) AS reply_count,
      CASE WHEN comment.user_id=$2::uuid THEN 'SELF' WHEN connection.id IS NOT NULL THEN 'CONNECTED'
        WHEN request.sender_user_id=$2::uuid THEN 'OUTGOING_PENDING'
        WHEN request.receiver_user_id=$2::uuid THEN 'INCOMING_PENDING' ELSE 'NONE' END AS relationship_status,
      connection.id AS relationship_connection_id,request.id AS relationship_request_id
      FROM explore.comments comment JOIN explore.posts post ON post.id=comment.post_id
      JOIN auth.users comment_user ON comment_user.id=comment.user_id
      LEFT JOIN users.profiles profile ON profile.user_id=comment.user_id AND profile.deleted_at IS NULL
      LEFT JOIN media.assets photo ON photo.id=profile.profile_photo_asset_id AND photo.deleted_at IS NULL
      LEFT JOIN users.connections connection ON connection.user_low_id=LEAST($2::uuid,comment.user_id)
        AND connection.user_high_id=GREATEST($2::uuid,comment.user_id)
      LEFT JOIN LATERAL(SELECT r.id,r.sender_user_id,r.receiver_user_id FROM users.connection_requests r
        WHERE r.status='PENDING' AND LEAST(r.sender_user_id,r.receiver_user_id)=LEAST($2::uuid,comment.user_id)
          AND GREATEST(r.sender_user_id,r.receiver_user_id)=GREATEST($2::uuid,comment.user_id)
        ORDER BY r.created_at DESC,r.id DESC LIMIT 1) request ON TRUE
      WHERE comment.id=$1::uuid AND ${commentReadAccessSQL} LIMIT 1`,[commentId,viewerUserId]);
    return rows[0]??null;
  },
};
