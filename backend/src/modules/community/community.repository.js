import Database from '../../database/database-manager.js';
import AppError from '../../core/errors/app-error.js';
import { decodeCursor, encodeCursor } from '../../shared/utils/cursor.js';
import { buildCommunityShareUrl } from './community-share-url.util.js';
import { publishCommunityNotice } from './community-chat-notices.service.js';
import Notifications from '../notifications/notification.repository.js';
import {notifyAction} from '../notifications/action-notifications.js';
import { buildAssetUrl } from '../users/utils/asset-url.util.js';

const fail = (code, message, statusCode = 404) => { throw new AppError({ code: `COMMUNITY.${code}`, message, statusCode }); };
const one = async (client, sql, params = []) => (await client.query(sql, params)).rows[0];
const map = row => ({ id: row.id, ownerId: row.owner_id, name: row.name, description: row.description,
  joinType: row.join_type, memberCount: Number(row.member_count), viewerRole: row.viewer_role ?? null,
  conversationId: row.conversation_id ?? null,
  shareUrl: buildCommunityShareUrl(row.id),
  image: row.icon_asset_id ? { id: row.icon_asset_id, url: `/api/v1/media/assets/${row.icon_asset_id}/content`, mimeType: row.icon_mime_type ?? null } : null,
  createdAt: row.created_at, updatedAt: row.updated_at });
const pageResult = (rows, limit, mapper = value => value) => {
  const page = rows.slice(0, limit), last = page.at(-1);
  return { items: page.map(mapper), pagination: { hasMore: rows.length > limit,
    nextCursor: rows.length > limit ? encodeCursor({ createdAt: last.cursor_time, id: last.id }) : null } };
};
async function access(client, id, userId, admin = false, requireMember = false) {
  const community = await one(client, `SELECT c.*,m.role AS viewer_role FROM community.communities c
    LEFT JOIN community.community_members m ON m.community_id=c.id AND m.user_id=$2 AND upper(m.status)='ACTIVE'
    WHERE c.id=$1 AND c.deleted_at IS NULL AND NOT EXISTS(SELECT 1 FROM community.community_bans b WHERE b.community_id=c.id AND b.banned_user_id=$2)
    FOR UPDATE OF c`, [id, userId]);
  if (!community || ((admin || requireMember) && !community.viewer_role) || (admin && community.viewer_role.toUpperCase() !== 'ADMIN'))
    fail('NOT_FOUND', 'Community is unavailable.');
  return community;
}
async function icon(client, assetId, userId) {
  if (!await one(client, `SELECT id FROM media.assets WHERE id=$1 AND uploaded_by=$2 AND is_public IS TRUE
    AND deleted_at IS NULL AND processing_status='READY' AND mime_type IN ('image/jpeg','image/png','image/webp','image/heic','image/heif') FOR SHARE`, [assetId, userId]))
    fail('IMAGE_NOT_ALLOWED', 'Select an available image uploaded by this user.', 422);
}
async function recount(client, id) {
  await client.query(`UPDATE community.communities SET member_count=(SELECT COUNT(*) FROM community.community_members
    WHERE community_id=$1 AND upper(status)='ACTIVE'),updated_at=CURRENT_TIMESTAMP WHERE id=$1`, [id]);
}
async function event(client, id) {
  await client.query(`INSERT INTO chat.event_outbox(conversation_id,event_type)
    SELECT id,'conversation.updated' FROM chat.conversations WHERE community_id=$1 AND deleted_at IS NULL`, [id]);
}
async function activate(client, id, userId, actorId = userId) {
  if (!await one(client, "SELECT id FROM auth.users WHERE id=$1 AND status='ACTIVE'", [userId])) fail('MEMBER_NOT_FOUND', 'Active user is unavailable.');
  const alreadyActive = await one(client, "SELECT id FROM community.community_members WHERE community_id=$1 AND user_id=$2 AND upper(status)='ACTIVE'", [id,userId]);
  await client.query(`INSERT INTO community.community_members(community_id,user_id,role,status) VALUES($1,$2,'MEMBER','ACTIVE')
    ON CONFLICT(community_id,user_id) DO UPDATE SET status='ACTIVE',role=CASE WHEN upper(community.community_members.status)='ACTIVE'
    THEN community.community_members.role ELSE 'MEMBER' END,updated_at=CURRENT_TIMESTAMP`, [id, userId]);
  await recount(client, id);
  if (!alreadyActive) await publishCommunityNotice(client, { communityId: id, actorId, memberId: userId, type: 'MEMBER_JOINED' });
  await client.query("UPDATE community.community_member_request SET status='CANCELLED',updated_at=CURRENT_TIMESTAMP WHERE community_id=$1 AND target_user_id=$2 AND request_type='INVITE' AND status='PENDING'", [id,userId]);
  return !alreadyActive;
}
async function blocked(client, first, second) {
  return !!await one(client, `SELECT 1 FROM users.blocked_users
    WHERE (user_id=$1 AND blocked_user_id=$2) OR (user_id=$2 AND blocked_user_id=$1)`, [first, second]);
}
const mapInvitation = row => ({ id: row.id, communityId: row.community_id,
  invitedBy: row.request_by, userId: row.target_user_id, status: row.status,
  createdAt: row.created_at, updatedAt: row.updated_at });
const messagePreviewSQL = `jsonb_build_object('id',msg.id,'senderId',msg.sent_by,'type',msg.message_type,
  'text',CASE WHEN msg.deleted_at IS NULL THEN msg.message_content ELSE NULL END,
  'deleted',msg.deleted_at IS NOT NULL,'createdAt',to_char(msg.created_at,'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"'))`;
async function succession(client, id) {
  if (!await one(client, "SELECT id FROM community.community_members WHERE community_id=$1 AND upper(status)='ACTIVE' AND upper(role)='ADMIN'", [id])) {
    const promoted = await one(client, `UPDATE community.community_members SET role='ADMIN',updated_at=CURRENT_TIMESTAMP WHERE id=(
      SELECT id FROM community.community_members WHERE community_id=$1 AND upper(status)='ACTIVE' ORDER BY created_at,id LIMIT 1) RETURNING user_id`, [id]);
    if (promoted) await publishCommunityNotice(client, { communityId: id, actorId: promoted.user_id,
      memberId: promoted.user_id, type: 'ADMIN_PROMOTED', automatic: true });
  }
  await recount(client, id);
  await client.query(`UPDATE community.communities SET deleted_at=CURRENT_TIMESTAMP WHERE id=$1 AND member_count=0`, [id]);
  await client.query(`UPDATE community.community_member_request SET status='CANCELLED',updated_at=CURRENT_TIMESTAMP
    WHERE community_id=$1 AND status='PENDING' AND EXISTS(SELECT 1 FROM community.communities WHERE id=$1 AND deleted_at IS NOT NULL)`, [id]);
}
class CommunityRepository {
  async listInviteCandidates(userId, communityId, { limit = 20, cursor } = {}) {
    const position = decodeCursor(cursor);
    // Gate access and candidate visibility in one read-only database snapshot.
    const { rows } = await Database.query(`
      SELECT c.id AS authorized_community_id, candidate.*
      FROM community.communities c
      JOIN community.community_members admin ON admin.community_id=c.id AND admin.user_id=$2::uuid
        AND upper(admin.status)='ACTIVE' AND upper(admin.role)='ADMIN'
      LEFT JOIN LATERAL (
        SELECT connection.id AS connection_id, connection.connected_at::text AS cursor_time,
          u.id AS user_id, p.username, p.display_name, p.is_verified,
          a.id AS photo_id, a.storage_key, a.storage_provider, a.is_public, a.mime_type,
          EXISTS (SELECT 1 FROM community.community_members m WHERE m.community_id=c.id
            AND m.user_id=u.id AND upper(m.status)='ACTIVE') AS is_member,
          pending.id AS invitation_id, pending.request_by AS invited_by
        FROM users.connections connection
        JOIN auth.users u ON u.id=CASE WHEN connection.user_low_id=$2::uuid
          THEN connection.user_high_id ELSE connection.user_low_id END AND u.status='ACTIVE'
        JOIN users.profiles p ON p.user_id=u.id AND p.deleted_at IS NULL
        LEFT JOIN media.assets a ON a.id=p.profile_photo_asset_id AND a.deleted_at IS NULL
        LEFT JOIN LATERAL (
          SELECT i.id,i.request_by FROM community.community_member_request i
          WHERE i.community_id=c.id AND i.target_user_id=u.id AND i.request_type='INVITE' AND i.status='PENDING'
          ORDER BY i.created_at DESC,i.id DESC LIMIT 1
        ) pending ON true
        WHERE (connection.user_low_id=$2::uuid OR connection.user_high_id=$2::uuid)
          AND u.id<>$2::uuid
          AND NOT EXISTS (SELECT 1 FROM users.blocked_users b
            WHERE (b.user_id=$2::uuid AND b.blocked_user_id=u.id)
              OR (b.user_id=u.id AND b.blocked_user_id=$2::uuid))
          AND NOT EXISTS (SELECT 1 FROM community.community_bans b
            WHERE b.community_id=c.id AND b.banned_user_id=u.id)
          AND ($3::timestamp IS NULL OR (connection.connected_at,connection.id)<($3::timestamp,$4::uuid))
        ORDER BY connection.connected_at DESC,connection.id DESC LIMIT $5
      ) candidate ON true
      WHERE c.id=$1::uuid AND c.deleted_at IS NULL
        AND NOT EXISTS (SELECT 1 FROM community.community_bans b WHERE b.community_id=c.id AND b.banned_user_id=$2::uuid)
      ORDER BY candidate.cursor_time::timestamp DESC,candidate.connection_id DESC
    `, [communityId, userId, position?.createdAt ?? null, position?.id ?? null, limit + 1]);
    if (!rows.length) fail('NOT_FOUND', 'Community is unavailable.');
    const candidates = rows.filter(row => row.connection_id);
    const items = candidates.slice(0, limit), last = items.at(-1);
    const hasMore = candidates.length > limit;
    return { communityId, candidates: items.map(row => ({
      userId: row.user_id, username: row.username, displayName: row.display_name, isVerified: row.is_verified,
      profilePhoto: row.photo_id ? { assetId: row.photo_id, mimeType: row.mime_type,
        url: buildAssetUrl({ assetId: row.photo_id, storageKey: row.storage_key,
          storageProvider: row.storage_provider, isPublic: row.is_public }) } : null,
      inviteStatus: row.is_member ? 'ALREADY_MEMBER' : row.invitation_id ? 'INVITATION_SENT' : 'INVITE',
      canInvite: !row.is_member && !row.invitation_id,
      invitation: !row.is_member && row.invitation_id ? { id: row.invitation_id,
        status: 'PENDING', invitedBy: row.invited_by, expiresAt: null } : null,
    })), pagination: { hasMore, nextCursor: hasMore
      ? encodeCursor({ createdAt: last.cursor_time, id: last.connection_id }) : null } };
  }
  async invite(userId, id, target) {
    return Database.transaction(async client => {
      await access(client, id, userId, true);
      if (userId === target) fail('SELF_INVITATION', 'You cannot invite yourself.', 422);
      if (!await one(client, "SELECT id FROM auth.users WHERE id=$1 AND status='ACTIVE'", [target]) || await blocked(client,userId,target))
        fail('USER_UNAVAILABLE', 'Selected user is unavailable.', 404);
      if (await one(client, 'SELECT id FROM community.community_bans WHERE community_id=$1 AND banned_user_id=$2', [id,target]))
        fail('MEMBER_BANNED', 'Selected user is banned from this community.', 409);
      if (await one(client, "SELECT id FROM community.community_members WHERE community_id=$1 AND user_id=$2 AND upper(status)='ACTIVE'", [id,target]))
        fail('ALREADY_MEMBER', 'Selected user is already a community member.', 409);
      const existing = await one(client, "SELECT * FROM community.community_member_request WHERE community_id=$1 AND target_user_id=$2 AND request_type='INVITE' AND status='PENDING'", [id,target]);
      const row = existing ?? await one(client, `INSERT INTO community.community_member_request
        (community_id,request_type,request_by,target_user_id,status,reviewed_by)
        VALUES($1,'INVITE',$2,$3,'PENDING',NULL) RETURNING *`, [id,userId,target]);
      if (!existing) await Notifications.createInTransaction(client, {
        userId:row.target_user_id,actorId:row.request_by,
        eventKey:`community-invitation:${row.id}:received`,type:'COMMUNITY_INVITATION_RECEIVED',
        title:'New community invitation',body:'You received a community invitation.',
        target:{type:'COMMUNITY',id},
      });
      return { invitation: mapInvitation(row), updated: !existing };
    });
  }
  async listInvitations(userId, { limit, cursor, status }, communityId = null) {
    return Database.transaction(async client => {
      if (communityId) await access(client, communityId, userId, true);
      const position = decodeCursor(cursor);
      const { rows } = await client.query(`SELECT r.*,r.created_at::text AS cursor_time,to_jsonb(c) AS community,
        a.mime_type AS icon_mime_type,p.username AS inviter_username,p.display_name AS inviter_name
        FROM community.community_member_request r JOIN community.communities c ON c.id=r.community_id AND c.deleted_at IS NULL
        LEFT JOIN media.assets a ON a.id=c.icon_asset_id AND a.deleted_at IS NULL
        LEFT JOIN users.profiles p ON p.user_id=r.request_by AND p.deleted_at IS NULL
        WHERE r.request_type='INVITE' AND r.status=$2
        AND (($3::uuid IS NULL AND r.target_user_id=$1) OR r.community_id=$3::uuid)
        AND NOT EXISTS(SELECT 1 FROM community.community_bans b WHERE b.community_id=c.id AND b.banned_user_id=$1)
        AND NOT EXISTS(SELECT 1 FROM users.blocked_users b WHERE
          (b.user_id=r.request_by AND b.blocked_user_id=r.target_user_id) OR (b.user_id=r.target_user_id AND b.blocked_user_id=r.request_by))
        AND (r.status<>'PENDING' OR EXISTS(SELECT 1 FROM community.community_members m
          WHERE m.community_id=c.id AND m.user_id=r.request_by AND upper(m.status)='ACTIVE' AND upper(m.role)='ADMIN'))
        AND ($4::timestamp IS NULL OR (r.created_at,r.id)<($4::timestamp,$5::uuid))
        ORDER BY r.created_at DESC,r.id DESC LIMIT $6`,
      [userId,status,communityId,position?.createdAt??null,position?.id??null,limit+1]);
      const result = pageResult(rows,limit,row=>({ ...mapInvitation(row),
        inviter: { id:row.request_by,username:row.inviter_username??null,displayName:row.inviter_name??null },
        community: map({ ...row.community,icon_mime_type:row.icon_mime_type }) }));
      return { invitations:result.items,pagination:result.pagination };
    });
  }
  async respondInvitation(userId, id, invitationId, status, cancel = false) {
    return Database.transaction(async client => {
      await access(client,id,userId,cancel);
      const row = await one(client, "SELECT * FROM community.community_member_request WHERE id=$1 AND community_id=$2 AND request_type='INVITE' FOR UPDATE", [invitationId,id]);
      if (!row || (!cancel && row.target_user_id !== userId)) fail('INVITATION_NOT_FOUND','Community invitation is unavailable.');
      if (row.status === status) return { invitation:mapInvitation(row),updated:false };
      if (row.status !== 'PENDING') fail('INVITATION_RESOLVED','Community invitation has already been resolved.',409);
      if (!cancel) {
        if (await blocked(client,row.request_by,row.target_user_id) || !await one(client,
          "SELECT id FROM community.community_members WHERE community_id=$1 AND user_id=$2 AND upper(status)='ACTIVE' AND upper(role)='ADMIN'",[id,row.request_by]))
          fail('INVITATION_UNAVAILABLE','Community invitation is no longer available.',409);
      }
      if (status === 'ACCEPTED') {
        const joined=await activate(client,id,userId);
        if(joined)await notifyAction(client,{userId:row.request_by,actorId:userId,
          eventKey:`community-invitation:${row.id}:joined`,type:'COMMUNITY_MEMBER_JOINED',
          title:'Joined successfully',body:'A member joined your community successfully.',target:{type:'COMMUNITY',id}});
        await client.query("UPDATE community.community_member_request SET status='CANCELLED',updated_at=CURRENT_TIMESTAMP WHERE community_id=$1 AND request_by=$2 AND request_type='JOIN' AND status='PENDING'",[id,userId]);
      }
      const updated = await one(client, `UPDATE community.community_member_request
        SET status=$2,reviewed_by=$3,reviewed_at=CURRENT_TIMESTAMP,updated_at=CURRENT_TIMESTAMP WHERE id=$1 RETURNING *`,[invitationId,status,userId]);
      await event(client,id);
      return { invitation:mapInvitation(updated),updated:true };
    });
  }
  async list(userId, { limit, cursor, search }, mine = false) {
    const position = decodeCursor(cursor);
    const { rows } = await Database.query(`SELECT c.*,COALESCE(latest.created_at,c.created_at)::text AS cursor_time,m.role AS viewer_role,
      a.mime_type AS icon_mime_type,v.id AS conversation_id,
      pending_join.id AS join_request_id,
      COALESCE(unread.unread_count,0)::int AS unread_count,
      latest.message AS last_message,unread.message AS last_unread_message FROM community.communities c
      LEFT JOIN community.community_members m ON m.community_id=c.id AND m.user_id=$1 AND upper(m.status)='ACTIVE'
      LEFT JOIN LATERAL (SELECT r.id FROM community.community_member_request r
        WHERE NOT $2::boolean AND r.community_id=c.id AND r.request_by=$1
          AND r.request_type='JOIN' AND r.status='PENDING'
        ORDER BY r.created_at DESC,r.id DESC LIMIT 1) pending_join ON TRUE
      LEFT JOIN media.assets a ON a.id=c.icon_asset_id AND a.deleted_at IS NULL
      LEFT JOIN chat.conversations v ON v.community_id=c.id AND v.deleted_at IS NULL AND m.id IS NOT NULL
      LEFT JOIN chat.conversation_settings settings ON settings.conversation_id=v.id AND settings.user_id=$1
      LEFT JOIN LATERAL (SELECT msg.created_at,${messagePreviewSQL} AS message FROM chat.chat_messages msg
        WHERE msg.conversation_id=v.id
        AND NOT EXISTS(SELECT 1 FROM chat.hidden_messages h WHERE h.message_id=msg.id AND h.user_id=$1)
        ORDER BY msg.created_at DESC,msg.id DESC LIMIT 1) latest ON TRUE
      LEFT JOIN LATERAL (SELECT COUNT(*) OVER() AS unread_count,${messagePreviewSQL} AS message
        FROM chat.chat_messages msg WHERE msg.conversation_id=v.id AND msg.sent_by<>$1::uuid AND msg.deleted_at IS NULL
        AND (settings.last_read_at IS NULL OR (msg.created_at,msg.id)>(settings.last_read_at,settings.last_read_id))
        AND NOT EXISTS(SELECT 1 FROM chat.hidden_messages h WHERE h.message_id=msg.id AND h.user_id=$1)
        AND NOT EXISTS(SELECT 1 FROM chat.message_receipts r WHERE r.message_id=msg.id AND r.user_id=$1 AND r.read_at IS NOT NULL)
        ORDER BY msg.created_at DESC,msg.id DESC LIMIT 1) unread ON TRUE
      WHERE c.deleted_at IS NULL AND (CASE WHEN $2::boolean THEN m.id IS NOT NULL ELSE m.id IS NULL END)
      AND NOT EXISTS(SELECT 1 FROM community.community_bans b WHERE b.community_id=c.id AND b.banned_user_id=$1)
      AND ($3::text IS NULL OR c.name ILIKE '%'||$3||'%')
      AND ($4::timestamp IS NULL OR (COALESCE(latest.created_at,c.created_at),c.id)<($4::timestamp,$5::uuid))
      ORDER BY COALESCE(latest.created_at,c.created_at) DESC,c.id DESC LIMIT $6`,
    [userId, mine, search ?? null, position?.createdAt ?? null, position?.id ?? null, limit + 1]);
    const result = pageResult(rows, limit, row => ({ ...map(row),
      ...(!mine ? { joinRequestStatus: row.join_request_id ? 'PENDING' : null,
        joinRequestId: row.join_request_id ?? null } : {}),
      unreadCount: Number(row.unread_count ?? 0),
      lastMessage: row.last_message ?? null, lastUnreadMessage: row.last_unread_message ?? null }));
    return { communities: result.items, pagination: result.pagination };
  }
  async get(userId, id) {
    return Database.transaction(async client => {
      await access(client, id, userId);
      const row = await one(client, `SELECT c.*,m.role AS viewer_role,a.mime_type AS icon_mime_type,v.id AS conversation_id
        FROM community.communities c LEFT JOIN community.community_members m ON m.community_id=c.id AND m.user_id=$2 AND upper(m.status)='ACTIVE'
        LEFT JOIN media.assets a ON a.id=c.icon_asset_id AND a.deleted_at IS NULL
        LEFT JOIN chat.conversations v ON v.community_id=c.id AND v.deleted_at IS NULL AND m.id IS NOT NULL WHERE c.id=$1`, [id, userId]);
      return { community: map(row) };
    });
  }
  async create(userId, input) {
    const id = await Database.transaction(client => this.createInTransaction(userId, input, client));
    return this.get(userId, id);
  }
  async createInTransaction(userId, input, client) {
      if (!input.iconAssetId) fail('IMAGE_REQUIRED', 'A community image is required.', 400);
      await icon(client, input.iconAssetId, userId);
      const row = await one(client, `INSERT INTO community.communities(owner_id,name,description,icon_asset_id,join_type,member_count)
        VALUES($1,$2,$3,$4,$5,1) RETURNING id`, [userId, input.name, input.description ?? null, input.iconAssetId, input.joinType]);
      await client.query("INSERT INTO community.community_members(community_id,user_id,role,status) VALUES($1,$2,'ADMIN','ACTIVE')", [row.id, userId]);
      await client.query("INSERT INTO chat.conversations(conversation_type,community_id,request_status) VALUES('community',$1,'ACCEPTED')", [row.id]);
      await publishCommunityNotice(client, { communityId: row.id, actorId: userId, type: 'COMMUNITY_CREATED', communityName: input.name });
      return row.id;
  }
  async update(userId, id, input) {
    await Database.transaction(client => this.updateInTransaction(userId, id, input, client));
    return this.get(userId, id);
  }
  async lockForUpdate(userId, id, client) {
    return access(client, id, userId, true);
  }
  async updateInTransaction(userId, id, input, client) {
      const current = await access(client, id, userId, true);
      if (input.iconAssetId) await icon(client, input.iconAssetId, userId);
      await client.query(`UPDATE community.communities SET name=$2,description=$3,icon_asset_id=$4,join_type=$5,updated_at=CURRENT_TIMESTAMP WHERE id=$1`,
        [id, input.name ?? current.name, Object.hasOwn(input,'description') ? input.description : current.description, input.iconAssetId ?? current.icon_asset_id, input.joinType ?? current.join_type]);
      if (input.name !== undefined && input.name !== current.name)
        await publishCommunityNotice(client, { communityId: id, actorId: userId, type: 'COMMUNITY_NAME_CHANGED', communityName: input.name, previousName: current.name });
      if (input.iconAssetId && input.iconAssetId !== current.icon_asset_id)
        await publishCommunityNotice(client, { communityId: id, actorId: userId, type: 'COMMUNITY_IMAGE_CHANGED', imageAssetId: input.iconAssetId });
      await event(client, id);
  }
  async remove(userId, id) {
    return Database.transaction(async client => {
      await access(client, id, userId, true);
      await client.query('UPDATE community.communities SET deleted_at=CURRENT_TIMESTAMP,updated_at=CURRENT_TIMESTAMP WHERE id=$1', [id]);
      await client.query("UPDATE community.community_member_request SET status='CANCELLED',updated_at=CURRENT_TIMESTAMP WHERE community_id=$1 AND status='PENDING'", [id]);
      return { communityId: id, deleted: true };
    });
  }
  async join(userId, id) {
    return Database.transaction(async client => {
      const current = await access(client, id, userId);
      if (current.viewer_role) return { communityId: id, status: 'ACTIVE', updated: false };
      if (current.join_type === 'OPEN') {
        await activate(client, id, userId);
        await client.query("UPDATE community.community_member_request SET status='CANCELLED',updated_at=CURRENT_TIMESTAMP WHERE community_id=$1 AND request_by=$2 AND request_type='JOIN' AND status='PENDING'", [id,userId]);
        await event(client, id);
        return { communityId: id, status: 'ACTIVE', updated: true };
      }
      if (current.join_type !== 'APPROVAL') fail('JOIN_UNAVAILABLE', 'Community joining is unavailable.', 409);
      const admin = await one(client, "SELECT user_id FROM community.community_members WHERE community_id=$1 AND upper(status)='ACTIVE' AND upper(role)='ADMIN' ORDER BY created_at,id LIMIT 1", [id]);
      if (!admin) fail('JOIN_UNAVAILABLE', 'Community joining is unavailable.', 409);
      const existing = await one(client, "SELECT * FROM community.community_member_request WHERE community_id=$1 AND request_by=$2 AND request_type='JOIN' AND status='PENDING'", [id, userId]);
      const row = existing ?? await one(client, `INSERT INTO community.community_member_request(community_id,request_type,request_by,target_user_id,status,reviewed_by)
        VALUES($1,'JOIN',$2,$3,'PENDING',NULL) RETURNING *`, [id, userId, admin.user_id]);
      if (!existing) {
        await event(client, id);
        const {rows:admins}=await client.query(`SELECT DISTINCT user_id FROM community.community_members
          WHERE community_id=$1 AND upper(status)='ACTIVE' AND upper(role)='ADMIN' ORDER BY user_id`,[id]);
        for(const recipient of admins)await notifyAction(client,{userId:recipient.user_id,actorId:userId,
          eventKey:`community-join-request:${row.id}:received`,type:'COMMUNITY_JOIN_REQUEST_RECEIVED',
          title:'Community join request',body:'A user requested to join your community.',target:{type:'COMMUNITY',id}});
      }
      return { communityId: id, status: 'PENDING', requestId: row.id, updated: !existing };
    });
  }
  async members(userId, id, { limit, cursor }, bans = false) {
    return Database.transaction(async client => {
      await access(client, id, userId, bans, !bans);
      const position = decodeCursor(cursor);
      const { rows } = await client.query(bans ? `SELECT b.id,b.created_at::text AS cursor_time,b.banned_user_id AS user_id,b.reason,p.username,p.display_name
        FROM community.community_bans b LEFT JOIN users.profiles p ON p.user_id=b.banned_user_id AND p.deleted_at IS NULL
        WHERE b.community_id=$1 AND ($2::timestamp IS NULL OR (b.created_at,b.id)<($2::timestamp,$3::uuid)) ORDER BY b.created_at DESC,b.id DESC LIMIT $4`
        : `SELECT m.id,m.created_at::text AS cursor_time,m.user_id,m.role,p.username,p.display_name,a.id AS photo_id,a.mime_type
        FROM community.community_members m LEFT JOIN users.profiles p ON p.user_id=m.user_id AND p.deleted_at IS NULL
        LEFT JOIN media.assets a ON a.id=p.profile_photo_asset_id AND a.deleted_at IS NULL
        WHERE m.community_id=$1 AND upper(m.status)='ACTIVE' AND ($2::timestamp IS NULL OR (m.created_at,m.id)<($2::timestamp,$3::uuid))
        ORDER BY m.created_at DESC,m.id DESC LIMIT $4`, [id, position?.createdAt ?? null, position?.id ?? null, limit + 1]);
      const result = pageResult(rows, limit, row => ({ id: row.id, user: { id: row.user_id, username: row.username ?? null, displayName: row.display_name ?? null,
        profilePhoto: row.photo_id ? { id: row.photo_id, url: `/api/v1/media/assets/${row.photo_id}/content`, mimeType: row.mime_type } : null },
        ...(bans ? { reason: row.reason } : { role: row.role?.toUpperCase(), status: 'ACTIVE' }) }));
      return { [bans ? 'bans' : 'members']: result.items, pagination: result.pagination };
    });
  }
  async memberAction(userId, id, target, action, input = {}) {
    return Database.transaction(async client => {
      await access(client, id, userId, action !== 'leave', action === 'leave');
      if (action === 'unban') {
        const result = await client.query('DELETE FROM community.community_bans WHERE community_id=$1 AND banned_user_id=$2', [id, target]);
        return { communityId: id, userId: target, updated: result.rowCount > 0 };
      }
      if (action === 'ban' && userId === target) fail('SELF_BAN', 'An admin cannot ban themselves.', 409);
      const member = await one(client, "SELECT * FROM community.community_members WHERE community_id=$1 AND user_id=$2 AND upper(status)='ACTIVE'", [id, target]);
      if (!member && action !== 'ban') fail('MEMBER_NOT_FOUND', 'Active community member not found.');
      if (action === 'role') {
        if (member.role.toUpperCase() === 'ADMIN' && input.role === 'MEMBER' && !await one(client, "SELECT id FROM community.community_members WHERE community_id=$1 AND user_id<>$2 AND upper(role)='ADMIN' AND upper(status)='ACTIVE'", [id, target]))
          fail('LAST_ADMIN_REQUIRED', 'Promote another member before demoting the last admin.', 409);
        if (member.role.toUpperCase() !== input.role) {
          await client.query('UPDATE community.community_members SET role=$3,updated_at=CURRENT_TIMESTAMP WHERE community_id=$1 AND user_id=$2', [id, target, input.role]);
          if (input.role === 'MEMBER') await client.query("UPDATE community.community_member_request SET status='CANCELLED',updated_at=CURRENT_TIMESTAMP WHERE community_id=$1 AND request_by=$2 AND request_type='INVITE' AND status='PENDING'",[id,target]);
          await publishCommunityNotice(client, { communityId: id, actorId: userId, memberId: target,
            type: input.role === 'ADMIN' ? 'ADMIN_PROMOTED' : 'ADMIN_DEMOTED' });
          await event(client, id);
        }
        return { communityId: id, userId: target, role: input.role };
      }
      if (action === 'ban') {
        if (!await one(client, "SELECT id FROM auth.users WHERE id=$1 AND status='ACTIVE'", [target])) fail('MEMBER_NOT_FOUND', 'Active user not found.');
        await client.query(`INSERT INTO community.community_bans(community_id,user_id,banned_user_id,reason) VALUES($1,$2,$3,$4)
          ON CONFLICT(community_id,banned_user_id) DO NOTHING`, [id, userId, target, input.reason ?? null]);
      }
      if (member) await client.query("UPDATE community.community_members SET status='REMOVED',updated_at=CURRENT_TIMESTAMP WHERE community_id=$1 AND user_id=$2", [id, target]);
      if (member)
        await publishCommunityNotice(client, { communityId: id, actorId: userId, memberId: target,
          type: member.role.toUpperCase() === 'ADMIN'
            ? (action === 'leave' ? 'ADMIN_LEFT' : 'ADMIN_REMOVED')
            : (action === 'leave' ? 'MEMBER_LEFT' : 'MEMBER_REMOVED') });
      await client.query("UPDATE community.community_member_request SET status='CANCELLED',updated_at=CURRENT_TIMESTAMP WHERE community_id=$1 AND (request_by=$2 OR (request_type='INVITE' AND target_user_id=$2)) AND status='PENDING'", [id, target]);
      await succession(client, id); await event(client, id);
      return { communityId: id, userId: target, status: action === 'ban' ? 'BANNED' : 'REMOVED' };
    });
  }
  async requests(userId, id, { limit, cursor, status }) {
    return Database.transaction(async client => {
      await access(client, id, userId, true);
      const position = decodeCursor(cursor);
      const { rows } = await client.query(`SELECT r.id,r.request_by AS "userId",r.status,r.created_at::text AS cursor_time,p.username,p.display_name AS "displayName"
        FROM community.community_member_request r LEFT JOIN users.profiles p ON p.user_id=r.request_by AND p.deleted_at IS NULL
        WHERE r.community_id=$1 AND r.request_type='JOIN' AND r.status=$2
        AND ($3::timestamp IS NULL OR (r.created_at,r.id)<($3::timestamp,$4::uuid)) ORDER BY r.created_at DESC,r.id DESC LIMIT $5`, [id, status, position?.createdAt ?? null, position?.id ?? null, limit + 1]);
      const result = pageResult(rows, limit, ({ cursor_time, ...row }) => row);
      return { requests: result.items, pagination: result.pagination };
    });
  }
  async review(userId, id, requestId, status, cancel = false) {
    return Database.transaction(async client => {
      await access(client, id, userId, !cancel);
      const row = await one(client, "SELECT * FROM community.community_member_request WHERE id=$1 AND community_id=$2 AND request_type='JOIN' FOR UPDATE", [requestId, id]);
      if (!row || (cancel && row.request_by !== userId)) fail('REQUEST_NOT_FOUND', 'Join request unavailable.');
      if (row.status === status) return { requestId, status, updated: false };
      if (row.status !== 'PENDING') fail('REQUEST_RESOLVED', 'Join request already resolved.', 409);
      if (status === 'ACCEPTED') {
        if (await one(client, 'SELECT id FROM community.community_bans WHERE community_id=$1 AND banned_user_id=$2', [id, row.request_by])) fail('MEMBER_BANNED', 'Requested member is banned.', 409);
        await activate(client, id, row.request_by, userId);
      }
      await client.query(`UPDATE community.community_member_request SET status=$2,reviewed_by=$3,reviewed_at=CURRENT_TIMESTAMP,updated_at=CURRENT_TIMESTAMP WHERE id=$1`, [requestId, status, cancel ? null : userId]);
      await event(client, id);
      return { requestId, status, updated: true };
    });
  }
}
export default new CommunityRepository();
