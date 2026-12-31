import Database from "../../database/database-manager.js";
import MediaRepository from "../media/media.repository.js";
import { publishGroupNotice } from "./group-chat-notices.service.js";
import Notifications from "../notifications/notification.repository.js";
import {notifyAction} from '../notifications/action-notifications.js';

class GroupsRepository {
  async invitationCoverImage({ client, groupId }) {
    const { rows: [image] } = await client.query(`
      SELECT a.id AS cover_asset_id,a.mime_type AS cover_asset_mime_type
      FROM groups.groups g LEFT JOIN media.assets a ON a.id=g.cover_asset_id
        AND a.deleted_at IS NULL AND a.is_public IS TRUE AND a.mime_type LIKE 'image/%'
      WHERE g.id=$1::uuid`, [groupId]);
    return image ?? { cover_asset_id: null, cover_asset_mime_type: null };
  }
  async listInviteCandidates({ groupId, userId, limit, cursor }) {
    // Authorization and candidate visibility use the same database snapshot.
    const { rows } = await Database.query(`
      SELECT g.id AS authorized_group_id, candidate.*
      FROM groups.groups g
      JOIN groups.group_members admin ON admin.group_id=g.id AND admin.user_id=$2::uuid
        AND admin.status='ACTIVE' AND admin.role='ADMIN'
      LEFT JOIN LATERAL (
        SELECT c.id AS connection_id, c.connected_at::text AS cursor_connected_at,
          u.id AS user_id, p.username, p.display_name, p.is_verified,
          a.id AS photo_id, a.storage_key AS photo_storage_key,
          a.storage_provider AS photo_storage_provider, a.is_public AS photo_is_public,
          a.mime_type AS photo_mime_type,
          EXISTS (SELECT 1 FROM groups.group_members m
            WHERE m.group_id=g.id AND m.user_id=u.id AND m.status='ACTIVE') AS is_member,
          pending.id AS invitation_id, pending.invited_by, pending.expires_at
        FROM users.connections c
        JOIN auth.users u ON u.id=CASE WHEN c.user_low_id=$2::uuid THEN c.user_high_id ELSE c.user_low_id END
          AND u.status='ACTIVE'
        JOIN users.profiles p ON p.user_id=u.id AND p.deleted_at IS NULL
        LEFT JOIN media.assets a ON a.id=p.profile_photo_asset_id AND a.deleted_at IS NULL
        LEFT JOIN LATERAL (
          SELECT i.id,i.invited_by,i.expires_at FROM groups.group_invitations i
          WHERE i.group_id=g.id AND i.invited_user_id=u.id AND i.status='PENDING'
            AND i.expires_at>CURRENT_TIMESTAMP
          ORDER BY i.created_at DESC,i.id DESC LIMIT 1
        ) pending ON TRUE
        WHERE (c.user_low_id=$2::uuid OR c.user_high_id=$2::uuid) AND u.id<>$2::uuid
          AND NOT EXISTS (SELECT 1 FROM users.blocked_users b
            WHERE (b.user_id=$2::uuid AND b.blocked_user_id=u.id)
               OR (b.user_id=u.id AND b.blocked_user_id=$2::uuid))
          AND ($3::timestamp IS NULL OR (c.connected_at,c.id)<($3::timestamp,$4::uuid))
        ORDER BY c.connected_at DESC,c.id DESC LIMIT $5
      ) candidate ON TRUE
      WHERE g.id=$1::uuid AND g.status='ACTIVE' AND g.deleted_at IS NULL
        AND (g.itinerary_id IS NULL OR EXISTS (
          SELECT 1 FROM itinerary.itineraries i WHERE i.id=g.itinerary_id AND i.deleted_at IS NULL))
      ORDER BY candidate.cursor_connected_at::timestamp DESC,candidate.connection_id DESC
    `, [groupId, userId, cursor?.createdAt ?? null, cursor?.id ?? null, limit + 1]);
    return rows.length ? { rows: rows.filter(row => row.connection_id) } : null;
  }
  async updateGroup({ groupId, userId, input, storedImage }) {
    return Database.transaction(async client => {
      const group = await this.lockGroup({ client, groupId });
      if (!group || !(await this.isAdmin({ client, groupId, userId }))) return null;
      let imageId = group.cover_asset_id, cleanupObjects = [];
      if (storedImage) {
        const resolved = await MediaRepository.resolveUploadedAssets({ client, userId, isPublic: true,
          uploads: [{ ...storedImage, fileIndex: 0 }] });
        imageId = resolved.assets[0].id;
        cleanupObjects = [...resolved.unusedStoredObjects, ...resolved.supersededStoredObjects];
      }
      await client.query(`UPDATE groups.groups SET name=$2,description=$3,cover_asset_id=$4,updated_at=CURRENT_TIMESTAMP WHERE id=$1`,
        [groupId, input.name ?? group.name, Object.hasOwn(input,'description') ? input.description : group.description, imageId]);
      const { rows: [updated] } = await client.query(`SELECT g.*,a.mime_type AS cover_asset_mime_type FROM groups.groups g
        LEFT JOIN media.assets a ON a.id=g.cover_asset_id AND a.deleted_at IS NULL WHERE g.id=$1`, [groupId]);
      await client.query(`INSERT INTO chat.event_outbox(conversation_id,event_type)
        SELECT id,'conversation.updated' FROM chat.conversations WHERE group_id=$1 AND deleted_at IS NULL`, [groupId]);
      if (updated.name !== group.name) await publishGroupNotice(client, { groupId, actorId: userId,
        type: 'GROUP_NAME_CHANGED', groupName: updated.name, previousName: group.name });
      if (imageId !== group.cover_asset_id) await publishGroupNotice(client, { groupId, actorId: userId,
        type: 'GROUP_IMAGE_CHANGED', imageAssetId: imageId });
      return { group: updated, cleanupObjects };
    });
  }
  async isAdmin({ client, groupId, userId, activeOnly = true }) {
    const { rows } = await client.query(`
      SELECT id FROM groups.group_members
      WHERE group_id=$1::uuid AND user_id=$2::uuid AND role='ADMIN'
        AND ($3::boolean IS FALSE OR status='ACTIVE')
    `, [groupId, userId, activeOnly]);
    return rows.length > 0;
  }

  async resolveManagedGroup({ client, groupId, itineraryId }) {
    if (groupId) return this.lockGroup({ client, groupId });
    await this.lockItinerary({ client, itineraryId });
    const linked = await this.findByItineraryId({ client, itineraryId });
    return linked ? this.lockGroup({ client, groupId: linked.id }) : null;
  }

  async ensureActiveAdmin({ client, groupId }) {
    const { rows } = await client.query(`
      SELECT id FROM groups.group_members
      WHERE group_id=$1::uuid AND status='ACTIVE' AND role='ADMIN'
    `, [groupId]);
    if (rows.length) return;
    const { rows: [promoted] } = await client.query(`
      UPDATE groups.group_members SET role='ADMIN',updated_at=CURRENT_TIMESTAMP
      WHERE id=(SELECT id FROM groups.group_members
        WHERE group_id=$1::uuid AND status='ACTIVE'
        ORDER BY joined_at ASC,id ASC LIMIT 1) RETURNING user_id
    `, [groupId]);
    if (promoted) await publishGroupNotice(client, { groupId, actorId: promoted.user_id,
      memberId: promoted.user_id, type: 'ADMIN_PROMOTED', automatic: true });
  }

  async updateMemberRole({ groupId, itineraryId, userId, targetUserId, role }) {
    return Database.transaction(async (client) => {
      const group = await this.resolveManagedGroup({ client, groupId, itineraryId });
      if (!group || !(await this.isAdmin({ client, groupId: group.id, userId }))) return null;
      const { rows: [member] } = await client.query(`
        SELECT id,role FROM groups.group_members
        WHERE group_id=$1::uuid AND user_id=$2::uuid AND status='ACTIVE' FOR UPDATE
      `, [group.id, targetUserId]);
      if (!member) return { error: 'MEMBER_NOT_FOUND' };
      if (member.role === 'ADMIN' && role === 'MEMBER') {
        const { rows: admins } = await client.query(`
          SELECT id FROM groups.group_members
          WHERE group_id=$1::uuid AND status='ACTIVE' AND role='ADMIN' AND id<>$2::uuid
        `, [group.id, member.id]);
        if (!admins.length) return { error: 'LAST_ADMIN_REQUIRED' };
      }
      if (member.role !== role) await client.query(`
        UPDATE groups.group_members SET role=$2,updated_at=CURRENT_TIMESTAMP WHERE id=$1::uuid
      `, [member.id, role]);
      if (member.role !== role) await publishGroupNotice(client, { groupId: group.id, actorId: userId,
        memberId: targetUserId, type: role === 'ADMIN' ? 'ADMIN_PROMOTED' : 'ADMIN_DEMOTED' });
      return { updated: member.role !== role, groupId: group.id, userId: targetUserId, role };
    });
  }
  async lockGroup({ client, groupId }) {
    // Linking may happen between the initial read and row lock. Retry without
    // retaining the row lock so the itinerary-before-group lock order is preserved.
    for (;;) {
      await client.query('SAVEPOINT group_link_snapshot');
      const { rows: [snapshot] } = await client.query(
        'SELECT itinerary_id FROM groups.groups WHERE id=$1::uuid', [groupId]);
      if (snapshot?.itinerary_id) {
        await this.lockItinerary({ client, itineraryId: snapshot.itinerary_id });
      }
      const { rows: [group] } = await client.query(`
        SELECT g.* FROM groups.groups g WHERE g.id=$1::uuid
          AND g.status='ACTIVE' AND g.deleted_at IS NULL
          AND (g.itinerary_id IS NULL OR EXISTS (
            SELECT 1 FROM itinerary.itineraries i WHERE i.id=g.itinerary_id AND i.deleted_at IS NULL
          )) FOR UPDATE OF g
      `, [groupId]);
      if (!group || group.itinerary_id === snapshot?.itinerary_id) {
        await client.query('RELEASE SAVEPOINT group_link_snapshot');
        return group ?? null;
      }
      await client.query('ROLLBACK TO SAVEPOINT group_link_snapshot');
      await client.query('RELEASE SAVEPOINT group_link_snapshot');
    }
  }

  async findAccessibleGroup({ groupId, itineraryId, userId }) {
    const { rows } = await Database.query(`
      SELECT g.*, cover_asset.mime_type AS cover_asset_mime_type,
        (SELECT i.created_by FROM itinerary.itineraries i
          WHERE i.id=g.itinerary_id AND i.deleted_at IS NULL) AS itinerary_owner_id,
        m.role AS viewer_role
      FROM groups.groups g
      LEFT JOIN media.assets cover_asset ON cover_asset.id=g.cover_asset_id
        AND cover_asset.deleted_at IS NULL
      LEFT JOIN groups.group_members m ON m.group_id=g.id
        AND m.user_id=$2::uuid AND m.status='ACTIVE'
      WHERE (g.id=$1::uuid OR ($1::uuid IS NULL AND g.itinerary_id=$3::uuid))
        AND g.status='ACTIVE' AND g.deleted_at IS NULL
        AND m.id IS NOT NULL
        AND (g.itinerary_id IS NULL OR EXISTS (
          SELECT 1 FROM itinerary.itineraries i WHERE i.id=g.itinerary_id AND i.deleted_at IS NULL
        ))
    `, [groupId ?? null, userId, itineraryId ?? null]);
    return rows[0] ?? null;
  }

  async listMyGroups({ userId, limit, cursor }) {
    const { rows } = await Database.query(`
      SELECT g.*, cover_asset.mime_type AS cover_asset_mime_type,
        g.created_at::text AS cursor_created_at,
        m.role AS viewer_role,
        c.id AS conversation_id,
        (SELECT COUNT(*)::int FROM chat.chat_messages message
          WHERE message.conversation_id=c.id AND message.sent_by<>$1::uuid
            AND message.deleted_at IS NULL
            AND (settings.last_read_at IS NULL OR
              (message.created_at,message.id)>(settings.last_read_at,settings.last_read_id))
            AND NOT EXISTS (SELECT 1 FROM chat.hidden_messages hidden
              WHERE hidden.message_id=message.id AND hidden.user_id=$1::uuid)
            AND NOT EXISTS (SELECT 1 FROM chat.message_receipts receipt
              WHERE receipt.message_id=message.id AND receipt.user_id=$1::uuid
                AND receipt.read_at IS NOT NULL)) AS unread_count
      FROM groups.groups g
      LEFT JOIN media.assets cover_asset ON cover_asset.id=g.cover_asset_id
        AND cover_asset.deleted_at IS NULL
      LEFT JOIN groups.group_members m ON m.group_id=g.id
        AND m.user_id=$1::uuid AND m.status='ACTIVE'
      LEFT JOIN chat.conversations c ON c.group_id=g.id
        AND c.conversation_type='group' AND c.deleted_at IS NULL
      LEFT JOIN chat.conversation_settings settings ON settings.conversation_id=c.id
        AND settings.user_id=$1::uuid
      WHERE g.status='ACTIVE' AND g.deleted_at IS NULL
        AND m.id IS NOT NULL
        AND (g.itinerary_id IS NULL OR EXISTS (
          SELECT 1 FROM itinerary.itineraries i
          WHERE i.id=g.itinerary_id AND i.deleted_at IS NULL
        ))
        AND ($2::timestamp IS NULL OR (g.created_at,g.id)<($2::timestamp,$3::uuid))
      ORDER BY g.created_at DESC,g.id DESC LIMIT $4
    `, [userId, cursor?.createdAt ?? null, cursor?.id ?? null, limit + 1]);
    return rows;
  }

  async createStandaloneGroup({ userId, input, storedImage }) {
    return Database.transaction(async (client) => {
      let coverAssetId = null;
      let cleanupObjects = [];
      if (storedImage) {
        const resolved = await MediaRepository.resolveUploadedAssets({
          client,
          userId,
          isPublic: true,
          uploads: [{ ...storedImage, fileIndex: 0 }],
        });
        coverAssetId = resolved.assets[0]?.id ?? null;
        cleanupObjects = [
          ...resolved.unusedStoredObjects,
          ...resolved.supersededStoredObjects,
        ];
      }
      const group = await this.createLinked({ client, itineraryId: null, ownerId: userId,
        name: input.name, description: input.description ?? null, coverAssetId });
      await this.ensureOwnerMember({ client, groupId: group.id, ownerId: userId });
      return {
        group: {
          ...group,
          cover_asset_mime_type: storedImage?.mimeType ?? null,
        },
        cleanupObjects,
      };
    });
  }

  async deleteGroup({ groupId, userId }) {
    return Database.transaction(async (client) => {
      const { rows: [snapshot] } = await client.query(`
        SELECT itinerary_id
        FROM groups.groups
        WHERE id = $1::uuid
      `, [groupId]);

      if (!snapshot) { return null; }
      if (snapshot.itinerary_id) {
        await this.lockItinerary({ client, itineraryId: snapshot.itinerary_id });
      }

      const { rows: [group] } = await client.query(`
        SELECT *
        FROM groups.groups
        WHERE id = $1::uuid
        FOR UPDATE
      `, [groupId]);

      if (!group) { return null; }
      if (!(await this.isAdmin({ client, groupId: group.id, userId,
        activeOnly: !group.deleted_at && group.status !== 'ARCHIVED' }))) return null;
      if (group.deleted_at || group.status === 'ARCHIVED') {
        return {
          updated: false,
          groupId: group.id,
          itineraryId: group.itinerary_id,
          status: 'ARCHIVED',
          deletedAt: group.deleted_at,
        };
      }

      const itineraryId = group.itinerary_id;

      await client.query(`
        UPDATE groups.group_invitations
        SET status = 'CANCELLED',
            responded_at = CURRENT_TIMESTAMP,
            updated_at = CURRENT_TIMESTAMP
        WHERE group_id = $1::uuid
          AND status = 'PENDING'
      `, [group.id]);

      await client.query(`
        UPDATE groups.group_members
        SET status = 'REMOVED',
            removed_at = COALESCE(removed_at, CURRENT_TIMESTAMP),
            removed_by = COALESCE(removed_by, $2::uuid),
            updated_at = CURRENT_TIMESTAMP
        WHERE group_id = $1::uuid
          AND status = 'ACTIVE'
      `, [group.id, userId]);

      if (itineraryId) {
        await client.query(`
          UPDATE trip.trip_participants participant
          SET status = 'REMOVED',
              removed_at = CURRENT_TIMESTAMP,
              updated_at = CURRENT_TIMESTAMP
          FROM trip.trips trip_record
          WHERE participant.trip_id = trip_record.id
            AND trip_record.itinerary_id = $1::uuid
            AND participant.user_id <> trip_record.user_id
            AND participant.status = 'ACTIVE'
        `, [itineraryId]);
      }

      const { rows: [deleted] } = await client.query(`
        UPDATE groups.groups
        SET itinerary_id = NULL,
            status = 'ARCHIVED',
            deleted_at = CURRENT_TIMESTAMP,
            updated_at = CURRENT_TIMESTAMP
        WHERE id = $1::uuid
        RETURNING id, status, deleted_at
      `, [group.id]);

      return {
        updated: true,
        groupId: deleted.id,
        itineraryId,
        status: deleted.status,
        deletedAt: deleted.deleted_at,
      };
    });
  }

  async linkItinerary({ groupId, itineraryId, userId }) {
    return Database.transaction(async (client) => {
      // Same lock order as invitation, trip creation and itinerary-first group creation.
      await this.lockItinerary({ client, itineraryId });
      const { rows: [itinerary] } = await client.query(`
        SELECT id FROM itinerary.itineraries
        WHERE id=$1::uuid AND created_by=$2::uuid AND deleted_at IS NULL FOR UPDATE
      `, [itineraryId, userId]);
      if (!itinerary) { return null; }
      const { rows: [group] } = await client.query(`
        SELECT * FROM groups.groups WHERE id=$1::uuid
          AND status='ACTIVE' AND deleted_at IS NULL FOR UPDATE
      `, [groupId]);
      if (!group) { return null; }
      if (!(await this.isAdmin({ client, groupId, userId }))) return null;
      if (group.itinerary_id === itineraryId.toLowerCase()) { return { updated: false, group }; }
      if (group.itinerary_id) { return { conflict: true }; }
      // Include deleted groups: the database unique constraint also retains their links.
      const { rows: linked } = await client.query(
        'SELECT id FROM groups.groups WHERE itinerary_id=$1::uuid', [itineraryId]);
      if (linked.length) { return { conflict: true }; }
      const { rows: [updated] } = await client.query(`
        UPDATE groups.groups SET itinerary_id=$2::uuid,updated_at=CURRENT_TIMESTAMP
        WHERE id=$1::uuid RETURNING *
      `, [groupId, itineraryId]);
      await client.query(`
        INSERT INTO trip.trip_participants(trip_id,user_id,added_by)
        SELECT t.id,m.user_id,m.added_by FROM trip.trips t
        JOIN groups.group_members m ON m.group_id=$2::uuid AND m.status='ACTIVE'
        WHERE t.itinerary_id=$1::uuid
        ON CONFLICT (trip_id,user_id) DO UPDATE SET status='ACTIVE',removed_at=NULL,
          updated_at=CURRENT_TIMESTAMP
      `, [itineraryId, groupId]);
      await publishGroupNotice(client, { groupId, actorId: userId, type: 'ITINERARY_LINKED', itineraryId });
      return { updated: true, group: updated };
    });
  }

  async unlinkItinerary({ groupId, userId }) {
    return Database.transaction(async client => {
      const group = await this.lockGroup({ client, groupId });
      if (!group || !(await this.isAdmin({ client, groupId, userId }))) { return null; }
      const itineraryId = group.itinerary_id;
      if (!itineraryId) { return { updated: false, itineraryId: null, group }; }
      const { rows: [ledger] } = await client.query(`
        WITH active_expenses AS (
          SELECT expense.*
          FROM trip.trip_expenses expense
          INNER JOIN trip.trips trip_record ON trip_record.id = expense.trip_id
          WHERE trip_record.itinerary_id = $1::uuid
            AND expense.deleted_at IS NULL
        ),
        paid AS (
          SELECT paid_by AS user_id, TRIM(currency_code) AS currency_code,
            SUM(amount) AS amount
          FROM active_expenses
          GROUP BY paid_by, TRIM(currency_code)
        ),
        shares AS (
          SELECT split.user_id, TRIM(expense.currency_code) AS currency_code,
            SUM(split.amount) AS amount
          FROM trip.trip_expense_splits split
          INNER JOIN active_expenses expense ON expense.id = split.expense_id
          GROUP BY split.user_id, TRIM(expense.currency_code)
        ),
        confirmed_settlements AS (
          SELECT settlement.from_user_id AS user_id,
            TRIM(settlement.currency_code) AS currency_code,
            SUM(settlement.amount) AS amount
          FROM trip.trip_expense_settlements settlement
          INNER JOIN trip.trips trip_record ON trip_record.id = settlement.trip_id
          WHERE trip_record.itinerary_id = $1::uuid
            AND settlement.status = 'CONFIRMED'
          GROUP BY settlement.from_user_id, TRIM(settlement.currency_code)
          UNION ALL
          SELECT settlement.to_user_id, TRIM(settlement.currency_code),
            -SUM(settlement.amount)
          FROM trip.trip_expense_settlements settlement
          INNER JOIN trip.trips trip_record ON trip_record.id = settlement.trip_id
          WHERE trip_record.itinerary_id = $1::uuid
            AND settlement.status = 'CONFIRMED'
          GROUP BY settlement.to_user_id, TRIM(settlement.currency_code)
        ),
        entries AS (
          SELECT user_id, currency_code, amount FROM paid
          UNION ALL
          SELECT user_id, currency_code, -amount FROM shares
          UNION ALL
          SELECT user_id, currency_code, amount FROM confirmed_settlements
        ),
        balances AS (
          SELECT user_id, currency_code, SUM(amount) AS net_amount
          FROM entries
          GROUP BY user_id, currency_code
        )
        SELECT
          EXISTS (SELECT 1 FROM active_expenses) AS has_active_expenses,
          EXISTS (SELECT 1 FROM balances WHERE net_amount <> 0) AS has_open_balance,
          EXISTS (
            SELECT 1
            FROM trip.trip_expense_settlements settlement
            INNER JOIN trip.trips trip_record ON trip_record.id = settlement.trip_id
            WHERE trip_record.itinerary_id = $1::uuid
              AND settlement.status = 'PENDING'
          ) AS has_pending_settlement
      `, [itineraryId]);
      if (ledger.has_active_expenses
        && (ledger.has_open_balance || ledger.has_pending_settlement)) {
        return { financialHistory: true };
      }
      await client.query(`
        UPDATE trip.trip_participants p SET status='REMOVED',removed_at=CURRENT_TIMESTAMP,
          updated_at=CURRENT_TIMESTAMP FROM trip.trips t
        WHERE p.trip_id=t.id AND t.itinerary_id=$1::uuid
          AND p.user_id<>t.user_id AND p.status='ACTIVE'
      `, [itineraryId]);
      const { rows: [updated] } = await client.query(`
        UPDATE groups.groups SET itinerary_id=NULL,updated_at=CURRENT_TIMESTAMP
        WHERE id=$1::uuid RETURNING *
      `, [groupId]);
      await publishGroupNotice(client, { groupId, actorId: userId, type: 'ITINERARY_UNLINKED', itineraryId });
      return { updated: true, itineraryId, group: updated };
    });
  }

  async removeMember({ itineraryId, groupId, userId, targetUserId, leave = false }) {
    return Database.transaction(async (client) => {
      const group = await this.resolveManagedGroup({ client, groupId, itineraryId });
      if (!group) { return null; }
      if (!leave && !(await this.isAdmin({ client, groupId: group.id, userId }))) return null;
      itineraryId = group.itinerary_id;
      const target = leave ? userId : targetUserId;
      const { rows: [member] } = await client.query(`
        SELECT id,status,removed_at FROM groups.group_members
        WHERE group_id=$1::uuid AND user_id=$2::uuid FOR UPDATE
      `, [group.id, target]);
      if (!member) { return null; }
      const updated = member.status === 'ACTIVE';
      const { rows: [removed] } = await client.query(`
        UPDATE groups.group_members SET status='REMOVED',
          removed_at=COALESCE(removed_at,CURRENT_TIMESTAMP),
          removed_by=CASE WHEN status='ACTIVE' THEN $3::uuid ELSE removed_by END,
          updated_at=CASE WHEN status='ACTIVE' THEN CURRENT_TIMESTAMP ELSE updated_at END
        WHERE group_id=$1::uuid AND user_id=$2::uuid RETURNING id,removed_at
      `, [group.id, target, userId]);
      await client.query(`
        UPDATE trip.trip_participants p SET status='REMOVED',removed_at=CURRENT_TIMESTAMP,
          updated_at=CURRENT_TIMESTAMP FROM trip.trips t
        WHERE p.trip_id=t.id AND t.itinerary_id=$1::uuid AND p.user_id=$2::uuid
          AND p.user_id<>t.user_id AND p.status='ACTIVE'
      `, [itineraryId, target]);
      await client.query(`
        UPDATE groups.group_invitations SET status='CANCELLED',
          responded_at=CURRENT_TIMESTAMP,updated_at=CURRENT_TIMESTAMP
        WHERE group_id=$1::uuid AND (invited_user_id=$2::uuid OR invited_by=$2::uuid) AND status='PENDING'
      `, [group.id, target]);
      if (updated) await publishGroupNotice(client, { groupId: group.id, actorId: userId,
        memberId: target, type: leave ? 'MEMBER_LEFT' : 'MEMBER_REMOVED' });
      await this.ensureActiveAdmin({ client, groupId: group.id });
      // Empty groups must not remain active with pending invitations and no admin.
      await client.query(`
        UPDATE groups.group_invitations SET status='CANCELLED',responded_at=CURRENT_TIMESTAMP,
          updated_at=CURRENT_TIMESTAMP WHERE group_id=$1::uuid AND status='PENDING'
          AND NOT EXISTS(SELECT 1 FROM groups.group_members WHERE group_id=$1::uuid AND status='ACTIVE')
      `, [group.id]);
      await client.query(`
        UPDATE groups.groups SET status='ARCHIVED',deleted_at=CURRENT_TIMESTAMP,
          itinerary_id=NULL,updated_at=CURRENT_TIMESTAMP WHERE id=$1::uuid
          AND NOT EXISTS(SELECT 1 FROM groups.group_members WHERE group_id=$1::uuid AND status='ACTIVE')
      `, [group.id]);
      return { updated, groupId: group.id, itineraryId, userId: target,
        memberId: removed.id, status: 'REMOVED', removedAt: removed.removed_at };
    });
  }

  async listInvitations({ userId, limit, cursor, status }) {
    const { rows } = await Database.query(`
      SELECT invitation.*, g.itinerary_id, g.name AS group_name,
        cover_asset.id AS cover_asset_id,cover_asset.mime_type AS cover_asset_mime_type,
        CASE WHEN invitation.status = 'PENDING' AND invitation.expires_at <= CURRENT_TIMESTAMP
          THEN 'EXPIRED' ELSE invitation.status END AS effective_status
      FROM groups.group_invitations invitation
      JOIN groups.groups g ON g.id = invitation.group_id
        AND g.status = 'ACTIVE' AND g.deleted_at IS NULL
      LEFT JOIN media.assets cover_asset ON cover_asset.id=g.cover_asset_id
        AND cover_asset.deleted_at IS NULL AND cover_asset.is_public IS TRUE
        AND cover_asset.mime_type LIKE 'image/%'
      WHERE invitation.invited_user_id = $1::uuid
        AND (g.itinerary_id IS NULL OR EXISTS (
          SELECT 1 FROM itinerary.itineraries i WHERE i.id=g.itinerary_id AND i.deleted_at IS NULL
        ))
        AND ($2::timestamp IS NULL OR (invitation.created_at, invitation.id) < ($2::timestamp, $3::uuid))
        AND ($4::text IS NULL OR (CASE WHEN invitation.status = 'PENDING'
          AND invitation.expires_at <= CURRENT_TIMESTAMP THEN 'EXPIRED' ELSE invitation.status END) = $4)
      ORDER BY invitation.created_at DESC, invitation.id DESC LIMIT $5
    `, [userId, cursor?.createdAt ?? null, cursor?.id ?? null, status ?? null, limit + 1]);
    return rows;
  }

  async respondToInvitation({ invitationId, userId, status }) {
    return Database.transaction(async (client) => {
      const { rows: [target] } = await client.query(`
        SELECT g.id AS group_id FROM groups.group_invitations invitation
        JOIN groups.groups g ON g.id = invitation.group_id
        WHERE invitation.id = $1::uuid AND invitation.invited_user_id = $2::uuid
      `, [invitationId, userId]);
      if (!target) { return null; }
      const group = await this.lockGroup({ client, groupId: target.group_id });
      if (!group) { return null; }
      const { rows: [invitation] } = await client.query(`
        SELECT invitation.*, g.itinerary_id, g.owner_id,
          cover_asset.id AS cover_asset_id,cover_asset.mime_type AS cover_asset_mime_type,
          (invitation.expires_at <= CURRENT_TIMESTAMP) AS expired
        FROM groups.group_invitations invitation
        JOIN groups.groups g ON g.id = invitation.group_id
          AND g.status = 'ACTIVE' AND g.deleted_at IS NULL
        LEFT JOIN media.assets cover_asset ON cover_asset.id=g.cover_asset_id
          AND cover_asset.deleted_at IS NULL AND cover_asset.is_public IS TRUE
          AND cover_asset.mime_type LIKE 'image/%'
        WHERE invitation.id = $1::uuid AND invitation.invited_user_id = $2::uuid
        FOR UPDATE OF invitation, g
      `, [invitationId, userId]);
      if (!invitation) { return null; }
      if (invitation.status === status) {
        return { updated: false, invitation };
      }
      if (invitation.status !== 'PENDING') { return { error: 'INVITATION_RESOLVED' }; }
      if (invitation.expired) {
        await client.query(`UPDATE groups.group_invitations SET status = 'EXPIRED',
          responded_at = CURRENT_TIMESTAMP, updated_at = CURRENT_TIMESTAMP WHERE id = $1`, [invitationId]);
        return { error: 'INVITATION_EXPIRED' };
      }
      if (status === 'ACCEPTED') {
        const { rows } = await client.query(`
          SELECT c.id FROM users.connections c
          JOIN auth.users owner ON owner.id = $1::uuid AND owner.status = 'ACTIVE'
          JOIN auth.users recipient ON recipient.id = $2::uuid AND recipient.status = 'ACTIVE'
          JOIN users.profiles op ON op.user_id = owner.id AND op.deleted_at IS NULL
          JOIN users.profiles rp ON rp.user_id = recipient.id AND rp.deleted_at IS NULL
          WHERE c.user_low_id = LEAST($1::uuid,$2::uuid)
            AND c.user_high_id = GREATEST($1::uuid,$2::uuid)
            AND NOT EXISTS (SELECT 1 FROM users.blocked_users b
              WHERE (b.user_id=$1::uuid AND b.blocked_user_id=$2::uuid)
                 OR (b.user_id=$2::uuid AND b.blocked_user_id=$1::uuid))
          FOR SHARE OF c
        `, [invitation.invited_by, userId]);
        if (!rows.length) { return { error: 'CONNECTION_REQUIRED' }; }
        const { rows: [existingMember] } = await client.query(`SELECT status FROM groups.group_members
          WHERE group_id=$1 AND user_id=$2`, [invitation.group_id, userId]);
        await client.query(`
          INSERT INTO groups.group_members(group_id,user_id,role,status,added_by)
          VALUES ($1,$2,'MEMBER','ACTIVE',$3)
          ON CONFLICT (group_id,user_id) DO UPDATE SET
            role=CASE WHEN groups.group_members.status='ACTIVE' THEN groups.group_members.role ELSE 'MEMBER' END,
            status='ACTIVE', removed_at=NULL,
            removed_by=NULL, added_by=EXCLUDED.added_by, joined_at=CURRENT_TIMESTAMP,
            updated_at=CURRENT_TIMESTAMP
        `, [invitation.group_id, userId, invitation.invited_by]);
        await client.query(`
          INSERT INTO trip.trip_participants(trip_id,user_id,added_by)
          SELECT id,$2::uuid,$3::uuid FROM trip.trips WHERE itinerary_id=$1::uuid
          ON CONFLICT (trip_id,user_id) DO UPDATE SET status='ACTIVE', removed_at=NULL,
            added_by=EXCLUDED.added_by, joined_at=CURRENT_TIMESTAMP, updated_at=CURRENT_TIMESTAMP
        `, [invitation.itinerary_id, userId, invitation.invited_by]);
        if (existingMember?.status !== 'ACTIVE') await publishGroupNotice(client, {
          groupId: invitation.group_id, actorId: userId, memberId: userId, type: 'MEMBER_JOINED' });
        if(existingMember?.status!=='ACTIVE')await notifyAction(client,{
          userId:invitation.invited_by,actorId:userId,eventKey:`group-invitation:${invitationId}:joined`,
          type:'GROUP_MEMBER_JOINED',title:'Joined successfully',body:'A member joined your group successfully.',
          target:{type:'GROUP',id:invitation.group_id},
        });
      }
      const { rows: [resolved] } = await client.query(`
        UPDATE groups.group_invitations SET status=$2, responded_at=CURRENT_TIMESTAMP,
          updated_at=CURRENT_TIMESTAMP WHERE id=$1 RETURNING *
      `, [invitationId, status]);
      return { updated: true, invitation: { ...invitation, ...resolved } };
    });
  }

  async createInvitation({ itineraryId, groupId, userId, input }) {
    return Database.transaction(async (client) => {
      const group = await this.resolveManagedGroup({ client, groupId, itineraryId });
      if (!group || !(await this.isAdmin({ client, groupId: group.id, userId }))) {
        return null;
      }

      const { rows: connections } = await client.query(`
        SELECT connection.id
        FROM users.connections connection
        JOIN auth.users target ON target.id = $2::uuid
          AND target.status = 'ACTIVE'
        JOIN users.profiles profile ON profile.user_id = target.id
          AND profile.deleted_at IS NULL
        WHERE connection.user_low_id = LEAST($1::uuid, $2::uuid)
          AND connection.user_high_id = GREATEST($1::uuid, $2::uuid)
          AND NOT EXISTS (
            SELECT 1 FROM users.blocked_users blocked
            WHERE (blocked.user_id = $1::uuid AND blocked.blocked_user_id = $2::uuid)
               OR (blocked.user_id = $2::uuid AND blocked.blocked_user_id = $1::uuid)
          )
        FOR SHARE OF connection
      `, [userId, input.userId]);
      if (!connections.length) {
        return { error: 'CONNECTION_REQUIRED' };
      }

      const { rows: members } = await client.query(`
        SELECT id FROM groups.group_members
        WHERE group_id = $1::uuid AND user_id = $2::uuid AND status = 'ACTIVE'
      `, [group.id, input.userId]);
      if (members.length) {
        return { error: 'ALREADY_MEMBER' };
      }

      await client.query(`
        UPDATE groups.group_invitations
        SET status = 'EXPIRED', responded_at = CURRENT_TIMESTAMP,
            updated_at = CURRENT_TIMESTAMP
        WHERE group_id = $1::uuid AND invited_user_id = $2::uuid
          AND status = 'PENDING' AND expires_at <= CURRENT_TIMESTAMP
      `, [group.id, input.userId]);
      const { rows: pending } = await client.query(`
        SELECT * FROM groups.group_invitations
        WHERE group_id = $1::uuid AND invited_user_id = $2::uuid AND status = 'PENDING'
      `, [group.id, input.userId]);
      if (pending.length) {
        return { created: false, invitation: { ...pending[0],
          ...await this.invitationCoverImage({ client, groupId: group.id }) }, itineraryId: group.itinerary_id };
      }

      const { rows } = await client.query(`
        INSERT INTO groups.group_invitations
          (group_id, invited_user_id, invited_by, message, expires_at)
        VALUES ($1::uuid, $2::uuid, $3::uuid, $4, CURRENT_TIMESTAMP + INTERVAL '7 days')
        RETURNING *
      `, [group.id, input.userId, userId, input.message ?? null]);
      await Notifications.createInTransaction(client, {
        userId: rows[0].invited_user_id,
        actorId: rows[0].invited_by,
        eventKey: `group-invitation:${rows[0].id}:received`,
        type: 'GROUP_INVITATION_RECEIVED',
        title: 'New group invitation',
        body: 'You received a group invitation.',
        target: { type: 'GROUP', id: group.id },
      });
      return { created: true, invitation: { ...rows[0],
        ...await this.invitationCoverImage({ client, groupId: group.id }) }, itineraryId: group.itinerary_id };
    });
  }

  async lockItinerary({ client, itineraryId }) {
    await client.query(
      `
        SELECT pg_advisory_xact_lock(
          hashtextextended($1::text, 0)
        )
      `,
      [itineraryId],
    );
  }

  async findOwnedItinerary({ client, itineraryId, userId }) {
    const { rows } = await client.query(
      `
        SELECT id, title
        FROM itinerary.itineraries
        WHERE id = $1::uuid
          AND created_by = $2::uuid
          AND deleted_at IS NULL
        LIMIT 1
      `,
      [itineraryId, userId],
    );
    return rows[0] ?? null;
  }

  async findByItineraryId({ client, itineraryId }) {
    const { rows } = await client.query(
      `
        SELECT
          id,
          owner_id,
          itinerary_id,
          name,
          description,
          cover_asset_id,
          status,
          created_at,
          updated_at
        FROM groups.groups
        WHERE itinerary_id = $1::uuid
          AND deleted_at IS NULL
        LIMIT 1
      `,
      [itineraryId],
    );
    return rows[0] ?? null;
  }

  async createLinked({ client, itineraryId, ownerId, name, description, coverAssetId = null }) {
    const { rows } = await client.query(
      `
        INSERT INTO groups.groups (
          owner_id,
          itinerary_id,
          name,
          description,
          cover_asset_id
        )
        VALUES ($1::uuid, $2::uuid, $3, $4, $5::uuid)
        RETURNING
          id,
          owner_id,
          itinerary_id,
          name,
          description,
          cover_asset_id,
          status,
          created_at,
          updated_at
      `,
      [ownerId, itineraryId, name, description, coverAssetId],
    );
    await client.query(`
      INSERT INTO chat.conversations(conversation_type,group_id,request_status)
      VALUES('group',$1::uuid,'ACCEPTED')
      ON CONFLICT(group_id) DO NOTHING
    `, [rows[0].id]);
    await publishGroupNotice(client, { groupId: rows[0].id, actorId: ownerId,
      type: 'GROUP_CREATED', groupName: name, ...(itineraryId ? { itineraryId } : {}) });
    return rows[0];
  }

  async findAccessibleLinkedGroup({ itineraryId, userId }) {
    const { rows } = await Database.query(
      `
        SELECT
          user_group.id,
          user_group.owner_id,
          user_group.itinerary_id,
          user_group.name,
          user_group.description,
          user_group.cover_asset_id,
          cover_asset.mime_type AS cover_asset_mime_type,
          user_group.status,
          user_group.created_at,
          user_group.updated_at
        FROM groups.groups user_group
        LEFT JOIN media.assets cover_asset
          ON cover_asset.id = user_group.cover_asset_id
          AND cover_asset.deleted_at IS NULL
        INNER JOIN itinerary.itineraries itinerary
          ON itinerary.id = user_group.itinerary_id
          AND itinerary.deleted_at IS NULL
        WHERE user_group.itinerary_id = $1::uuid
          AND user_group.status = 'ACTIVE'
          AND user_group.deleted_at IS NULL
          AND (
            EXISTS (
              SELECT 1
              FROM groups.group_members member
              WHERE member.group_id = user_group.id
                AND member.user_id = $2::uuid
                AND member.status = 'ACTIVE'
            )
          )
        LIMIT 1
      `,
      [itineraryId, userId],
    );
    return rows[0] ?? null;
  }

  async listActiveMembers({ groupId }) {
    const { rows } = await Database.query(
      `
        SELECT
          member.id,
          member.group_id,
          member.user_id,
          member.role,
          member.status,
          member.joined_at,
          member.created_at,
          member.updated_at,
          profile.username,
          profile.display_name,
          profile.is_verified,
          profile_photo.id AS profile_photo_id,
          profile_photo.storage_provider AS profile_photo_storage_provider,
          profile_photo.storage_key AS profile_photo_storage_key,
          profile_photo.is_public AS profile_photo_is_public,
          profile_photo.mime_type AS profile_photo_mime_type
        FROM groups.group_members member
        INNER JOIN users.profiles profile
          ON profile.user_id = member.user_id
          AND profile.deleted_at IS NULL
        LEFT JOIN media.assets profile_photo
          ON profile_photo.id = profile.profile_photo_asset_id
          AND profile_photo.deleted_at IS NULL
        WHERE member.group_id = $1::uuid
          AND member.status = 'ACTIVE'
        ORDER BY
          CASE member.role
            WHEN 'OWNER' THEN 1
            WHEN 'ADMIN' THEN 2
            ELSE 3
          END,
          member.joined_at ASC,
          member.id ASC
      `,
      [groupId],
    );
    return rows;
  }

  async ensureOwnerMember({ client, groupId, ownerId }) {
    await client.query(
      `
        INSERT INTO groups.group_members (
          group_id,
          user_id,
          role,
          status,
          added_by
        )
        VALUES (
          $1::uuid,
          $2::uuid,
          'ADMIN',
          'ACTIVE',
          $2::uuid
        )
        ON CONFLICT (group_id, user_id)
        DO UPDATE SET
          role = 'ADMIN',
          status = 'ACTIVE',
          removed_at = NULL,
          removed_by = NULL,
          updated_at = CURRENT_TIMESTAMP
      `,
      [groupId, ownerId],
    );
  }

  async createLinkedGroup({ itineraryId, userId, input, storedImage }) {
    return Database.transaction(async (client) => {
      await this.lockItinerary({ client, itineraryId });

      const itinerary = await this.findOwnedItinerary({
        client,
        itineraryId,
        userId,
      });
      if (!itinerary) {
        return null;
      }

      let group = await this.findByItineraryId({
        client,
        itineraryId,
      });

      if (!group) {
        let coverAssetId = null;
        let cleanupObjects = [];
        if (storedImage) {
          const resolved = await MediaRepository.resolveUploadedAssets({
            client, userId, isPublic: true,
            uploads: [{ ...storedImage, fileIndex: 0 }],
          });
          coverAssetId = resolved.assets[0]?.id ?? null;
          cleanupObjects = [...resolved.unusedStoredObjects, ...resolved.supersededStoredObjects];
        }
        group = await this.createLinked({
          client,
          itineraryId,
          ownerId: userId,
          name: input.name ?? itinerary.title ?? "Trip group",
          description: input.description ?? null,
          coverAssetId,
        });
        group = { ...group, cover_asset_mime_type: storedImage?.mimeType ?? null };
        await this.ensureOwnerMember({ client, groupId: group.id, ownerId: userId });
        return { group, created: true, cleanupObjects };
      }

      group = await this.lockGroup({ client, groupId: group.id });
      if (!group || !(await this.isAdmin({ client, groupId: group.id, userId }))) {
        return { conflict: true };
      }

      return { group, created: false };
    });
  }
}

export default new GroupsRepository();
