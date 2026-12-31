import { pushEnabled } from './notification-fcm.service.js';
import { hydrateNotifications } from './notification-presentation.js';
import {notificationDeliveryAllowed} from './notification-delivery-access.js';

export async function enqueueNotificationPush(client,notification) {
  // Chat has its own established FCM path; do not send duplicate chat pushes.
  if(!pushEnabled()||!notification.push||notification.category==='CHAT')return;
  await client.query(`INSERT INTO notification.push_outbox(notification_id,device_id,session_id)
    SELECT $1,d.id,d.session_id FROM chat.push_devices d
    JOIN auth.sessions s ON s.id=d.session_id AND s.user_id=d.user_id AND s.expires_at>CURRENT_TIMESTAMP AT TIME ZONE 'UTC'
    WHERE d.user_id=$2 AND d.enabled ON CONFLICT(notification_id,device_id) DO NOTHING`,[notification.id,notification.user_id]);
}

export async function claimNotificationPush(client) {
  const {rows}=await client.query(`UPDATE notification.push_outbox p SET lease_token=gen_random_uuid(),
    lease_until=clock_timestamp()+INTERVAL '120 seconds',attempts=p.attempts+1
    FROM (SELECT id FROM notification.push_outbox WHERE completed_at IS NULL
      AND next_attempt_at<=clock_timestamp() AND (lease_until IS NULL OR lease_until<clock_timestamp())
      ORDER BY id LIMIT 5 FOR UPDATE SKIP LOCKED) due WHERE p.id=due.id RETURNING p.*`);
  return rows;
}

export async function eligibleNotificationPush(client,row) {
  const {rows}=await client.query(`SELECT n.id AS notification_id,n.user_id,n.actor_id,n.event_key,n.type,n.target,d.token,d.token_hash,d.id AS device_id
    FROM notification.push_outbox q JOIN notification.notifications n ON n.id=q.notification_id
    JOIN auth.users u ON u.id=n.user_id AND u.status='ACTIVE'
    JOIN chat.push_devices d ON d.id=q.device_id AND d.user_id=n.user_id AND d.enabled
    JOIN auth.sessions s ON s.id=q.session_id AND s.id=d.session_id AND s.user_id=n.user_id
      AND s.expires_at>CURRENT_TIMESTAMP AT TIME ZONE 'UTC'
    LEFT JOIN notification.preferences pref ON pref.user_id=n.user_id AND pref.category=n.category
    WHERE q.id=$1 AND q.lease_token=$2 AND q.completed_at IS NULL AND q.lease_until>clock_timestamp()
    AND q.expires_at>clock_timestamp() AND n.push AND n.category<>'CHAT' AND n.read_at IS NULL
    AND COALESCE(pref.push,true)
    AND (n.category<>'EXPENSES' OR n.target->>'type'<>'ITINERARY' OR EXISTS(
      SELECT 1 FROM trip.trips t JOIN itinerary.itineraries i ON i.id=t.itinerary_id AND i.deleted_at IS NULL
      JOIN trip.trip_participants p ON p.trip_id=t.id AND p.user_id=n.user_id AND p.status='ACTIVE'
      WHERE t.itinerary_id=(n.target->>'id')::uuid))
    AND (n.type NOT IN ('POST_COMMENT_RECEIVED','COMMENT_REPLY_RECEIVED','COMMENT_LIKE_RECEIVED') OR n.target->>'type'<>'COMMENT'
      OR EXISTS(SELECT 1 FROM explore.comments c JOIN explore.posts p ON p.id=c.post_id AND p.deleted_at IS NULL
        WHERE c.id=(n.target->>'id')::uuid))
    AND (n.type NOT IN ('POST_REACTION_RECEIVED','POST_BEEN_THERE_RECEIVED','POST_REPOST_RECEIVED','POST_TAG_RECEIVED')
      OR EXISTS(SELECT 1 FROM explore.posts p WHERE p.id=(n.target->>'id')::uuid AND p.deleted_at IS NULL))
    AND (n.type<>'POST_REACTION_RECEIVED' OR EXISTS(SELECT 1 FROM explore.post_likes l
      WHERE l.post_id=(n.target->>'id')::uuid AND l.user_id=n.actor_id))
    AND (n.type<>'POST_BEEN_THERE_RECEIVED' OR EXISTS(SELECT 1 FROM explore.post_been_there b
      WHERE b.post_id=(n.target->>'id')::uuid AND b.user_id=n.actor_id))
    AND (n.type<>'POST_REPOST_RECEIVED' OR EXISTS(SELECT 1 FROM explore.post_reshare r JOIN explore.posts p ON p.id=r.post_id AND p.deleted_at IS NULL
      WHERE r.shared_post_id=(n.target->>'id')::uuid AND r.user_id=n.actor_id))
    AND (n.type<>'COMMENT_LIKE_RECEIVED' OR EXISTS(SELECT 1 FROM explore.comment_likes l
      WHERE l.comment_id=(n.target->>'id')::uuid AND l.user_id=n.actor_id))
    AND (n.type<>'POST_TAG_RECEIVED' OR EXISTS(SELECT 1 FROM explore.post_tagged_users t JOIN explore.posts p ON p.id=t.post_id
      WHERE t.post_id=(n.target->>'id')::uuid AND t.tagged_user_id=n.user_id
      AND (UPPER(p.visibility)='PUBLIC' OR p.user_id=n.user_id OR EXISTS(SELECT 1 FROM users.connections c
        WHERE c.user_low_id=LEAST(p.user_id,n.user_id) AND c.user_high_id=GREATEST(p.user_id,n.user_id)))))
    AND NOT EXISTS(SELECT 1 FROM users.blocked_users b WHERE
      (b.user_id=n.user_id AND b.blocked_user_id=n.actor_id) OR (b.user_id=n.actor_id AND b.blocked_user_id=n.user_id))`,[row.id,row.lease_token]);
  if(rows[0]&&!await notificationDeliveryAllowed(client,rows[0]))return undefined;
  return (await hydrateNotifications(client,rows))[0];
}
