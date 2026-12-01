import AppError from "../../core/errors/app-error.js";
import HttpStatus from "../../shared/constants/http-status.js";
import ErrorCodes from "../../shared/constants/error-codes.js";
import { buildAssetUrl } from "../users/utils/asset-url.util.js";
import StorageManager from "../../providers/storage/storage-manager.js";
import { inspectProfilePhotoFile } from "../users/utils/profile-photo-file.util.js";
import Repository from "./groups.repository.js";
import { decodeCursor, encodeCursor } from "../../shared/utils/cursor.js";

const invitationCoverImage = row => row.cover_asset_id ? {
  assetId: row.cover_asset_id,
  url: `/api/v1/media/assets/${encodeURIComponent(row.cover_asset_id)}/content`,
  mimeType: row.cover_asset_mime_type,
} : null;

class GroupsService {
  async listInviteCandidates({ groupId, userId, limit = 20, cursor }) {
    const result = await Repository.listInviteCandidates({ groupId, userId, limit, cursor: decodeCursor(cursor) });
    if (!result) throw new AppError({ code: ErrorCodes.GROUP.NOT_FOUND,
      message: 'Admin-managed active group not found.', statusCode: HttpStatus.NOT_FOUND });
    const items = result.rows.slice(0, limit);
    const hasMore = result.rows.length > limit;
    const last = items.at(-1);
    return { groupId, candidates: items.map(row => ({
      userId: row.user_id, username: row.username, displayName: row.display_name,
      isVerified: row.is_verified,
      profilePhoto: row.photo_id ? { assetId: row.photo_id, mimeType: row.photo_mime_type,
        url: buildAssetUrl({ assetId: row.photo_id, storageKey: row.photo_storage_key,
          storageProvider: row.photo_storage_provider, isPublic: row.photo_is_public }) } : null,
      inviteStatus: row.is_member ? 'ALREADY_MEMBER' : row.invitation_id ? 'INVITATION_SENT' : 'INVITE',
      canInvite: !row.is_member && !row.invitation_id,
      invitation: !row.is_member && row.invitation_id ? { id: row.invitation_id, status: 'PENDING',
        invitedBy: row.invited_by, expiresAt: row.expires_at } : null,
    })), pagination: { hasMore, nextCursor: hasMore
      ? encodeCursor({ createdAt: last.cursor_connected_at, id: last.connection_id }) : null } };
  }
  async updateGroup({ groupId, userId, input, groupImageFile }) {
    if (!groupImageFile && !Object.keys(input).length) throw new AppError({
      code: 'COMMON.VALIDATION_FAILED', message: 'Provide a name, description, or group image.', statusCode: 400 });
    let storedImage = null, committed = false;
    try {
      if (groupImageFile) {
        const inspected = await inspectProfilePhotoFile(groupImageFile);
        storedImage = { ...inspected, ...await StorageManager.store({ temporaryPath: inspected.temporaryPath,
          category: 'group-images', userId, extension: inspected.extension }) };
      }
      const result = await Repository.updateGroup({ groupId, userId, input, storedImage });
      if (!result) throw new AppError({ code: ErrorCodes.GROUP.NOT_FOUND,
        message: 'Active group admin access is required.', statusCode: 404 });
      committed = true;
      for (const object of result.cleanupObjects) {
        try { await StorageManager.remove(object); } catch { /* best-effort post-commit cleanup */ }
      }
      return { group: this.mapGroup(result.group) };
    } catch (error) {
      if (storedImage && !committed) { try { await StorageManager.remove(storedImage); } catch { /* preserve original error */ } }
      throw error;
    }
  }
  async updateMemberRole(args) {
    const result = await Repository.updateMemberRole(args);
    if (!result) throw new AppError({ code: ErrorCodes.GROUP.NOT_FOUND,
      message: 'Active group admin access is required.', statusCode: HttpStatus.NOT_FOUND });
    if (result.error === 'MEMBER_NOT_FOUND') throw new AppError({ code: ErrorCodes.GROUP.MEMBER_NOT_FOUND,
      message: 'Active group member not found.', statusCode: HttpStatus.NOT_FOUND });
    if (result.error) throw new AppError({ code: 'GROUP.LAST_ADMIN_REQUIRED',
      message: 'Promote another member before demoting the last admin.', statusCode: HttpStatus.CONFLICT });
    return result;
  }
  async getGroup({ groupId, itineraryId, userId }) {
    const group = await Repository.findAccessibleGroup({ groupId, itineraryId, userId });
    if (!group) {
      throw new AppError({ code: ErrorCodes.GROUP.NOT_FOUND,
        message: "Group not found.", statusCode: HttpStatus.NOT_FOUND });
    }
    const members = await Repository.listActiveMembers({ groupId: group.id });
    return { group: { ...this.mapGroup(group), itineraryOwnerId: group.itinerary_owner_id ?? null }, viewerRole: group.viewer_role,
      members: this.mapMembers(members), totalCount: members.length };
  }

  async deleteGroup({ groupId, userId }) {
    const result = await Repository.deleteGroup({ groupId, userId });
    if (!result) {
      throw new AppError({
        code: ErrorCodes.GROUP.NOT_FOUND,
        message: "Admin-managed group not found.",
        statusCode: HttpStatus.NOT_FOUND,
      });
    }
    return result;
  }

  async listMyGroups({ userId, limit = 20, cursor }) {
    const rows = await Repository.listMyGroups({ userId, limit, cursor: decodeCursor(cursor) });
    const items = rows.slice(0, limit);
    const hasMore = rows.length > limit;
    const last = items.at(-1);
    return {
      groups: items.map(row => ({ ...this.mapGroup(row), viewerRole: row.viewer_role,
        conversationId: row.conversation_id ?? null, unreadCount: row.unread_count ?? 0 })),
      pagination: { hasMore, nextCursor: hasMore
        ? encodeCursor({ createdAt: last.cursor_created_at, id: last.id }) : null },
    };
  }

  mapGroup(group) {
    return { id: group.id, itineraryId: group.itinerary_id, ownerId: group.owner_id,
      name: group.name, description: group.description, status: group.status,
      coverImage: group.cover_asset_id ? {
        assetId: group.cover_asset_id,
        url: `/api/v1/media/assets/${encodeURIComponent(group.cover_asset_id)}/content`,
        mimeType: group.cover_asset_mime_type ?? null,
      } : null,
      createdAt: group.created_at, updatedAt: group.updated_at };
  }

  async createStandaloneGroup({ userId, input, groupImageFile }) {
    let storedImage = null;
    let committed = false;
    try {
      if (groupImageFile) {
        const inspected = await inspectProfilePhotoFile(groupImageFile);
        const stored = await StorageManager.store({
          temporaryPath: inspected.temporaryPath,
          category: "group-images",
          userId,
          extension: inspected.extension,
        });
        storedImage = { ...inspected, ...stored };
      }
      const result = await Repository.createStandaloneGroup({ userId, input, storedImage });
      committed = true;
      for (const object of result.cleanupObjects) {
        try { await StorageManager.remove(object); } catch { /* best-effort post-commit cleanup */ }
      }
      return { created: true, group: this.mapGroup(result.group) };
    } catch (error) {
      if (!committed && storedImage?.storageKey) {
        try { await StorageManager.remove(storedImage); } catch { /* preserve original error */ }
      }
      throw error;
    }
  }

  async linkItinerary(args) {
    const result = await Repository.linkItinerary(args);
    if (!result) {
      throw new AppError({ code: ErrorCodes.GROUP.NOT_FOUND,
        message: "Admin-managed active group or owned itinerary not found.", statusCode: HttpStatus.NOT_FOUND });
    }
    if (result.conflict) {
      throw new AppError({ code: ErrorCodes.GROUP.ITINERARY_ALREADY_LINKED,
        message: "The group or itinerary already has a different link.", statusCode: HttpStatus.CONFLICT });
    }
    return { updated: result.updated, group: this.mapGroup(result.group) };
  }

  async removeMember(args) {
    const result = await Repository.removeMember(args);
    if (!result) {
      throw new AppError({ code: ErrorCodes.GROUP.MEMBER_NOT_FOUND,
        message: "Accessible group member not found.", statusCode: HttpStatus.NOT_FOUND });
    }
    return result;
  }

  async unlinkItinerary(args) {
    const result = await Repository.unlinkItinerary(args);
    if (!result) {
      throw new AppError({ code: ErrorCodes.GROUP.NOT_FOUND,
        message: 'Admin-managed active group not found.', statusCode: 404 });
    }
    if (result.financialHistory) {
      throw new AppError({ code: 'GROUP.UNLINK_FINANCIAL_HISTORY',
        message: 'Cannot unlink an itinerary with unsettled active expenses.', statusCode: 409 });
    }
    return { updated: result.updated, itineraryId: result.itineraryId, group: this.mapGroup(result.group) };
  }

  mapInvitation(row) {
    return {
      id: row.id, groupId: row.group_id, itineraryId: row.itinerary_id,
      groupName: row.group_name, invitedUserId: row.invited_user_id,
      coverImage: invitationCoverImage(row),
      invitedBy: row.invited_by, status: row.effective_status ?? row.status,
      message: row.message, expiresAt: row.expires_at, respondedAt: row.responded_at,
      createdAt: row.created_at, updatedAt: row.updated_at,
    };
  }

  async listInvitations({ userId, limit = 20, cursor, status }) {
    const rows = await Repository.listInvitations({ userId, limit, cursor: decodeCursor(cursor), status });
    const hasMore = rows.length > limit;
    const items = rows.slice(0, limit);
    const last = items.at(-1);
    return { invitations: items.map((row) => this.mapInvitation(row)), pagination: {
      hasMore, nextCursor: hasMore ? encodeCursor({ createdAt: last.created_at, id: last.id }) : null,
    } };
  }

  async respondToInvitation(args) {
    const result = await Repository.respondToInvitation(args);
    if (!result) {
      throw new AppError({ code: ErrorCodes.GROUP.INVITATION_NOT_FOUND,
        message: "Invitation not found.", statusCode: HttpStatus.NOT_FOUND });
    }
    if (result.error) {
      const messages = {
        INVITATION_RESOLVED: "Invitation has already been resolved.",
        INVITATION_EXPIRED: "Invitation has expired.",
        CONNECTION_REQUIRED: "An active, unblocked connection is required to accept.",
      };
      throw new AppError({ code: ErrorCodes.GROUP[result.error], message: messages[result.error],
        statusCode: result.error === 'CONNECTION_REQUIRED' ? HttpStatus.FORBIDDEN : HttpStatus.CONFLICT });
    }
    return { updated: result.updated, invitation: this.mapInvitation(result.invitation) };
  }

  async createInvitation({ itineraryId, groupId, userId, input }) {
    if (userId.toLowerCase() === input.userId.toLowerCase()) {
      throw new AppError({ code: ErrorCodes.GROUP.SELF_INVITATION,
        message: "You cannot invite yourself.", statusCode: HttpStatus.BAD_REQUEST });
    }
    const result = await Repository.createInvitation({ itineraryId, ...(groupId ? { groupId } : {}), userId, input });
    if (!result) {
      throw new AppError({ code: ErrorCodes.GROUP.NOT_FOUND,
        message: "Admin-managed active group not found.", statusCode: HttpStatus.NOT_FOUND });
    }
    if (result.error) {
      throw new AppError({ code: ErrorCodes.GROUP[result.error],
        message: result.error === 'ALREADY_MEMBER'
          ? "User is already an active group member."
          : "An active, unblocked connection is required.",
        statusCode: result.error === 'ALREADY_MEMBER' ? HttpStatus.CONFLICT : HttpStatus.FORBIDDEN });
    }
    const invitation = result.invitation;
    return {
      created: result.created,
      invitation: {
        id: invitation.id, groupId: invitation.group_id,
        itineraryId: result.itineraryId === undefined ? itineraryId : result.itineraryId,
        invitedUserId: invitation.invited_user_id, invitedBy: invitation.invited_by,
        coverImage: invitationCoverImage(invitation),
        status: invitation.status, message: invitation.message,
        expiresAt: invitation.expires_at, createdAt: invitation.created_at,
        updatedAt: invitation.updated_at,
      },
    };
  }

  async createLinkedGroup({ itineraryId, userId, input, groupImageFile }) {
    let storedImage = null;
    let committed = false;
    try {
      if (groupImageFile) {
        const inspected = await inspectProfilePhotoFile(groupImageFile);
        const stored = await StorageManager.store({
          temporaryPath: inspected.temporaryPath,
          category: "group-images", userId, extension: inspected.extension,
        });
        storedImage = { ...inspected, ...stored };
      }
      const result = await Repository.createLinkedGroup({
        itineraryId,
        userId,
        input,
        ...(storedImage ? { storedImage } : {}),
      });

      if (!result) {
        throw new AppError({
          code: ErrorCodes.ITINERARY.NOT_FOUND,
          message: "Itinerary not found.",
          statusCode: HttpStatus.NOT_FOUND,
        });
      }

      if (result.conflict) {
        throw new AppError({
          code: ErrorCodes.GROUP.ITINERARY_ALREADY_LINKED,
          message: "This itinerary is already linked to another group.",
          statusCode: HttpStatus.CONFLICT,
        });
      }

      const { group } = result;
      committed = result.created === true;
      for (const object of result.cleanupObjects ?? []) {
        try { await StorageManager.remove(object); } catch { /* best-effort post-commit cleanup */ }
      }
      return {
        created: result.created,
        group: this.mapGroup(group),
      };
    } finally {
      // Existing-group retries must not replace the cover or retain unused uploads.
      if (!committed && storedImage?.storageKey) {
        try { await StorageManager.remove(storedImage); } catch { /* preserve original result */ }
      }
    }
  }

  async listLinkedGroupMembers({ itineraryId, userId }) {
    const group = await Repository.findAccessibleLinkedGroup({
      itineraryId,
      userId,
    });

    if (!group) {
      throw new AppError({
        code: ErrorCodes.GROUP.NOT_FOUND,
        message: "Itinerary group not found.",
        statusCode: HttpStatus.NOT_FOUND,
      });
    }

    const members = await Repository.listActiveMembers({
      groupId: group.id,
    });

    return {
      group: this.mapGroup(group),
      members: this.mapMembers(members),
      totalCount: members.length,
    };
  }

  mapMembers(members) {
    return members.map((member) => ({
        id: member.id,
        user: {
          id: member.user_id,
          username: member.username,
          displayName: member.display_name,
          isVerified: member.is_verified === true,
          profilePhoto: member.profile_photo_id
            ? {
                id: member.profile_photo_id,
                url: buildAssetUrl({
                  assetId: member.profile_photo_id,
                  storageProvider: member.profile_photo_storage_provider,
                  storageKey: member.profile_photo_storage_key,
                  isPublic: member.profile_photo_is_public,
                }),
                mimeType: member.profile_photo_mime_type,
              }
            : null,
        },
        role: member.role,
        status: member.status,
        joinedAt: member.joined_at,
        createdAt: member.created_at,
        updatedAt: member.updated_at,
      }));
  }
}

export default new GroupsService();
