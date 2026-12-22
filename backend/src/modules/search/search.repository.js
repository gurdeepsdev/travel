import Database from '../../database/database-manager.js';
import AppError from '../../core/errors/app-error.js';

const block = id => `NOT EXISTS (SELECT 1 FROM users.blocked_users b
  WHERE (b.user_id=$1::uuid AND b.blocked_user_id=${id}) OR (b.blocked_user_id=$1::uuid AND b.user_id=${id}))`;
const connected = id => `EXISTS (SELECT 1 FROM users.connections connection
  WHERE connection.user_low_id=LEAST($1::uuid,${id}) AND connection.user_high_id=GREATEST($1::uuid,${id}))`;
const vector = column => `to_tsvector('simple',COALESCE(${column},''))`;
const words = column => `${vector(column)} @@ plainto_tsquery('simple',$2)`;
const names = columns => columns.map(c => `(lower(${c})=$2 OR lower(${c}) LIKE $3 ESCAPE '\\'
  OR (length($2)>=3 AND lower(${c}) % $2))`).join(' OR ');
const score = columns => `CASE WHEN ${columns.map(c=>`lower(${c})=$2`).join(' OR ')} THEN 3000000
  WHEN ${columns.map(c=>`lower(${c}) LIKE $4 ESCAPE '\\'`).join(' OR ')} THEN 2000000 ELSE 1000000 END`;
const photo = alias => `CASE WHEN ${alias}.id IS NULL THEN NULL ELSE jsonb_build_object('id',${alias}.id,
  'url','/api/v1/media/assets/'||${alias}.id||'/content','mimeType',${alias}.mime_type) END`;
const profilePhotoJoin = `LEFT JOIN media.assets photo ON photo.id=p.profile_photo_asset_id AND photo.deleted_at IS NULL`;
const googleCityPlaceId = `CASE WHEN city.provider='GOOGLE_PLACES' THEN NULLIF(btrim(city.provider_id),'') ELSE NULL END`;
const candidates = {
  posts: `SELECT post.id,post.created_at,${score(['post.caption','p.username','p.display_name','place.name','city.name'])}
      + LEAST(999999,(ts_rank_cd(${vector('post.caption')},plainto_tsquery('simple',$2))*100000)::int) AS score
    FROM explore.posts post JOIN auth.users u ON u.id=post.user_id AND u.status='ACTIVE'
    JOIN users.profiles p ON p.user_id=u.id AND p.deleted_at IS NULL
    LEFT JOIN poi.places place ON place.id=post.place_id
    LEFT JOIN poi.cities city ON city.id=COALESCE(place.city_id,post.city_id)
    WHERE post.deleted_at IS NULL AND ${block('u.id')}
      AND (post.user_id=$1::uuid OR upper(post.visibility)='PUBLIC' OR (upper(post.visibility)='PRIVATE' AND ${connected('u.id')}))
      AND (${words('post.caption')} OR ${names(['post.caption','p.username','p.display_name','place.name','city.name'])})`,
  users: `SELECT u.id,p.created_at,${score(['p.username','p.display_name'])} AS score,
      jsonb_build_object('userId',u.id,'username',p.username,'displayName',p.display_name,
        'isVerified',p.is_verified,'profilePhoto',${photo('photo')}) AS result
    FROM auth.users u JOIN users.profiles p ON p.user_id=u.id AND p.deleted_at IS NULL ${profilePhotoJoin}
    WHERE u.status='ACTIVE' AND ${block('u.id')} AND (${names(['p.username','p.display_name'])})`,
  cities: `SELECT city.id,city.created_at,${score(['city.name','city.official_name','country.name'])} AS score,
      jsonb_build_object('id',city.id,'name',city.name,'officialName',city.official_name,
        'googleCityPlaceId',${googleCityPlaceId},
        'latitude',city.latitude,'longitude',city.longitude,
        'country',jsonb_build_object('id',country.id,'name',country.name,'code',country.code),'image',${photo('image')}) AS result
    FROM poi.cities city JOIN poi.countries country ON country.id=city.country_id AND country.is_active IS TRUE
    LEFT JOIN media.assets image ON image.id=city.icon_asset_id AND image.deleted_at IS NULL AND image.is_public IS TRUE AND image.mime_type LIKE 'image/%'
    WHERE city.is_active IS TRUE AND (${names(['city.name','city.official_name','country.name'])})`,
  places: `SELECT place.id,place.created_at,${score(['place.name','city.name'])} AS score,
      jsonb_build_object('id',place.id,'name',place.name,'latitude',place.latitude,'longitude',place.longitude,
        'city',jsonb_build_object('id',city.id,'name',city.name,'googleCityPlaceId',${googleCityPlaceId}),
        'country',jsonb_build_object('id',country.id,'name',country.name,'code',country.code),'image',${photo('image')}) AS result
    FROM poi.places place JOIN poi.cities city ON city.id=place.city_id AND city.is_active IS TRUE
    JOIN poi.countries country ON country.id=place.country_id AND country.is_active IS TRUE
    LEFT JOIN media.assets image ON image.id=place.media_id AND image.deleted_at IS NULL AND image.is_public IS TRUE AND image.mime_type LIKE 'image/%'
    WHERE COALESCE(place.is_closed,false) IS FALSE AND (${names(['place.name','city.name'])})`,
};
function parameters(userId, q, cursor, limit) {
  const normalized=q.toLowerCase(), literal=normalized.replace(/[\\%_]/g,'\\$&');
  return [userId,normalized,`%${literal}%`,`${literal}%`,cursor?.score??null,cursor?.time??null,cursor?.id??null,limit+1];
}
const page = `SELECT *,created_at::text AS cursor_time FROM matched
  WHERE ($5::int IS NULL OR (score,created_at,id)<($5::int,$6::timestamp,$7::uuid))
  ORDER BY score DESC,created_at DESC,id DESC LIMIT $8`;
// Keep parameter types explicit for tabs that do not use viewer or name patterns.
const input = `input(viewer,query,contains,prefix,score,time,id,lim) AS
  (SELECT $1::uuid,$2::text,$3::text,$4::text,$5::int,$6::timestamp,$7::uuid,$8::int)`;

export async function feedRows(userId, options, cursor) {
  return (await Database.query(`WITH ${input}, matched AS (${candidates[options.type]}) ${page}`,
    parameters(userId,options.q,cursor,options.limit))).rows;
}

const chatBase = `FROM chat.accessible_conversations($1::uuid) c
  LEFT JOIN chat.conversation_settings settings ON settings.conversation_id=c.id AND settings.user_id=$1::uuid
  LEFT JOIN LATERAL (SELECT cp.user_id FROM chat.conversation_participants cp WHERE cp.conversation_id=c.id
    AND cp.user_id<>$1::uuid AND cp.left_at IS NULL ORDER BY cp.user_id LIMIT 1) peer ON c.conversation_type='direct'
  LEFT JOIN users.profiles p ON p.user_id=peer.user_id AND p.deleted_at IS NULL
  LEFT JOIN groups.groups g ON g.id=c.group_id
  LEFT JOIN community.communities community ON community.id=c.community_id`;
const chatName = `CASE c.conversation_type WHEN 'direct' THEN COALESCE(NULLIF(p.display_name,''),p.username)
  WHEN 'group' THEN g.name ELSE community.name END`;
const unread = `(SELECT COUNT(*)::int FROM chat.chat_messages unread WHERE unread.conversation_id=c.id
  AND unread.sent_by<>$1::uuid AND unread.deleted_at IS NULL
  AND (settings.last_read_at IS NULL OR (unread.created_at,unread.id)>(settings.last_read_at,settings.last_read_id))
  AND NOT EXISTS(SELECT 1 FROM chat.hidden_messages h WHERE h.message_id=unread.id AND h.user_id=$1::uuid)
  AND NOT EXISTS(SELECT 1 FROM chat.message_receipts r WHERE r.message_id=unread.id AND r.user_id=$1::uuid AND r.read_at IS NOT NULL))`;
export async function chatRows(userId, options, cursor) {
  if (options.conversationId && !(await Database.query('SELECT id FROM chat.accessible_conversations($1::uuid) WHERE id=$2::uuid',
    [userId,options.conversationId])).rows.length) throw new AppError({code:'CHAT.CONVERSATION_NOT_FOUND',message:'Conversation is unavailable.',statusCode:404});
  const params=[...parameters(userId,options.q,cursor,options.limit),options.archived,options.conversationId??null];
  const sql=options.scope==='messages' ? `SELECT m.id,m.created_at,
    (1000000+LEAST(999999,(ts_rank_cd(${vector('m.message_content')},plainto_tsquery('simple',$2))*100000)::int)) AS score,
    jsonb_build_object('id',m.id,'messageId',m.id,'conversationId',c.id,'senderId',m.sent_by,'type',m.message_type,
      'text',m.message_content,'snippet',ts_headline('simple',m.message_content,plainto_tsquery('simple',$2),
        'StartSel=, StopSel=, MaxWords=35, MinWords=10, MaxFragments=1'),
      'createdAt',to_char(m.created_at,'YYYY-MM-DD"T"HH24:MI:SS.US"Z"'),
      'conversation',jsonb_build_object('id',c.id,'type',c.conversation_type,'name',${chatName},'groupId',c.group_id,'communityId',c.community_id),
      'sender',jsonb_build_object('id',m.sent_by,'username',sender.username,'displayName',sender.display_name,
        'profilePhoto',${photo('sender_photo')})) AS result
    ${chatBase} JOIN chat.chat_messages m ON m.conversation_id=c.id
    LEFT JOIN users.profiles sender ON sender.user_id=m.sent_by AND sender.deleted_at IS NULL
    LEFT JOIN media.assets sender_photo ON sender_photo.id=sender.profile_photo_asset_id AND sender_photo.deleted_at IS NULL
    WHERE c.request_status='ACCEPTED' AND m.deleted_at IS NULL AND m.message_type<>'SYSTEM'
      AND NOT EXISTS(SELECT 1 FROM chat.hidden_messages h WHERE h.message_id=m.id AND h.user_id=$1::uuid)
      AND ${block('m.sent_by')} AND ${words('m.message_content')}
      AND COALESCE(settings.is_archived,false)=$9 AND ($10::uuid IS NULL OR c.id=$10::uuid)`
    : `SELECT c.id,COALESCE(latest.created_at,c.created_at) AS created_at,${score([chatName,'p.username'])} AS score,
      jsonb_build_object('id',c.id,'conversationId',c.id,'type',c.conversation_type,'name',${chatName},
        'groupId',c.group_id,'communityId',c.community_id,'requestStatus',c.request_status,'requestedBy',c.requested_by,
        'createdAt',to_char(c.created_at,'YYYY-MM-DD"T"HH24:MI:SS.US"Z"'),
        'updatedAt',to_char(c.updated_at,'YYYY-MM-DD"T"HH24:MI:SS.US"Z"'),'eventSequence',c.event_sequence::text,
        'canSend',c.request_status='ACCEPTED' AND (c.conversation_type<>'community' OR EXISTS(
          SELECT 1 FROM community.community_members cm WHERE cm.community_id=c.community_id AND cm.user_id=$1::uuid AND upper(cm.status)='ACTIVE' AND upper(cm.role)='ADMIN')),
        'image',${photo('image')},'otherUser',CASE WHEN c.conversation_type='direct' THEN jsonb_build_object(
          'id',peer.user_id,'username',p.username,'displayName',p.display_name,'profilePhoto',${photo('image')}) ELSE NULL END,
        'muted',COALESCE(settings.is_muted,false),'archived',COALESCE(settings.is_archived,false),
        'unreadCount',${unread},'lastMessage',latest.message) AS result
      ${chatBase}
      LEFT JOIN media.assets image ON image.id=CASE c.conversation_type WHEN 'direct' THEN p.profile_photo_asset_id
        WHEN 'group' THEN g.cover_asset_id ELSE community.icon_asset_id END AND image.deleted_at IS NULL
      LEFT JOIN LATERAL (SELECT m.created_at,jsonb_build_object('id',m.id,'senderId',m.sent_by,'type',m.message_type,
        'text',CASE WHEN m.deleted_at IS NULL THEN m.message_content ELSE NULL END,'deleted',m.deleted_at IS NOT NULL,
        'createdAt',to_char(m.created_at,'YYYY-MM-DD"T"HH24:MI:SS.US"Z"')) AS message
        FROM chat.chat_messages m WHERE m.conversation_id=c.id AND NOT EXISTS(SELECT 1 FROM chat.hidden_messages h WHERE h.message_id=m.id AND h.user_id=$1::uuid)
        ORDER BY m.created_at DESC,m.id DESC LIMIT 1) latest ON true
      WHERE COALESCE(settings.is_archived,false)=$9 AND ($10::uuid IS NULL OR c.id=$10::uuid)
        AND (${names([chatName,'p.username'])})`;
  return (await Database.query(`WITH ${input}, matched AS (${sql}) ${page}`,params)).rows;
}
