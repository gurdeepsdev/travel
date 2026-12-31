// Recheck mutable authorization at dispatch without changing stored inbox history.
export async function notificationDeliveryAllowed(client,row){
  const id=row.target?.id,user=row.user_id;
  if(row.type==='GROUP_MEMBER_JOINED'){
    return (await client.query(`SELECT 1 FROM groups.groups g JOIN groups.group_members m ON m.group_id=g.id
      WHERE g.id=$1 AND g.status='ACTIVE' AND g.deleted_at IS NULL AND m.user_id=$2 AND m.status='ACTIVE'`,[id,user])).rows.length>0;
  }
  if(['COMMUNITY_MEMBER_JOINED','COMMUNITY_JOIN_REQUEST_RECEIVED'].includes(row.type)){
    const {rows}=await client.query(`SELECT 1 FROM community.communities c JOIN community.community_members m ON m.community_id=c.id
      WHERE c.id=$1 AND c.deleted_at IS NULL AND m.user_id=$2 AND upper(m.status)='ACTIVE'
      AND NOT EXISTS(SELECT 1 FROM community.community_bans b WHERE b.community_id=c.id AND b.banned_user_id=$2)
      AND ($3<>'COMMUNITY_JOIN_REQUEST_RECEIVED' OR (upper(m.role)='ADMIN' AND EXISTS(
        SELECT 1 FROM community.community_member_request r WHERE r.community_id=c.id AND r.id=$4::uuid
          AND r.request_type='JOIN' AND r.status='PENDING' AND r.request_by=$5)))`,
    [id,user,row.type,/^community-join-request:([0-9a-f-]{36}):received$/i.exec(row.event_key??'')?.[1]??null,row.actor_id]);
    return rows.length>0;
  }
  if(['PLACE_PHOTO_VERIFIED','PLACE_PHOTO_REJECTED'].includes(row.type)&&row.event_key?.startsWith('visit-review:')){
    const match=/^visit-review:([0-9a-f-]{36}):([0-9a-f-]{36})$/i.exec(row.event_key);
    if(!match){return false;}
    const {rows}=await client.query(`SELECT 1 FROM users.visited_places v JOIN users.visit_verification_reviews r
      ON r.submission_id=v.id AND r.user_id=v.user_id AND r.evidence_asset_id=v.verification_asset_id
      WHERE v.id=$1 AND r.id=$2 AND v.user_id=$3 AND v.place_id=$4
        AND r.target_type='PLACE' AND v.verification_status=r.decision`,[match[1],match[2],user,id]);
    return rows.length>0;
  }
  if(row.category==='CHAT'&&row.event_key?.startsWith('chat-message:')){
    const messageId=/^chat-message:([0-9a-f-]{36})$/i.exec(row.event_key)?.[1];
    if(!messageId){return false;}
    const {rows}=await client.query(`SELECT 1 FROM chat.chat_messages m WHERE m.id=$1 AND m.conversation_id=$2
      AND m.deleted_at IS NULL AND m.message_type<>'SYSTEM'
      AND EXISTS(SELECT 1 FROM chat.accessible_conversations($3) c WHERE c.id=$2 AND c.request_status='ACCEPTED')
      AND NOT EXISTS(SELECT 1 FROM chat.hidden_messages h WHERE h.message_id=m.id AND h.user_id=$3)
      AND NOT EXISTS(SELECT 1 FROM chat.message_receipts r WHERE r.message_id=m.id AND r.user_id=$3 AND r.read_at IS NOT NULL)
      AND NOT EXISTS(SELECT 1 FROM chat.conversation_settings s WHERE s.conversation_id=$2 AND s.user_id=$3
        AND (s.is_muted OR s.is_archived OR (s.last_read_at,s.last_read_id)>=(m.created_at,m.id)))
      AND NOT EXISTS(SELECT 1 FROM chat.notification_presence p JOIN auth.sessions s ON s.id=p.session_id AND s.user_id=p.user_id
        WHERE p.user_id=$3 AND p.conversation_id=$2 AND p.expires_at>clock_timestamp()
          AND s.expires_at>CURRENT_TIMESTAMP AT TIME ZONE 'UTC')`,[messageId,id,user]);
    return rows.length>0;
  }
  return true;
}
