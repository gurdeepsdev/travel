import Response from "../../core/response/index.js";
import Service from "./groups.service.js";

class GroupsController {
  async listInviteCandidates(req, res, next) {
    try {
      const result = await Service.listInviteCandidates({ groupId: req.validated.params.groupId,
        userId: req.user.id, ...req.validated.query });
      return Response.success(res, result, 'Group invite candidates fetched successfully.');
    } catch (error) { return next(error); }
  }
  async updateGroup(req, res, next) {
    try {
      const result = await Service.updateGroup({ groupId: req.validated.params.groupId,
        userId: req.user.id, input: req.validated.body, groupImageFile: req.file });
      return Response.success(res, result, 'Group updated successfully.');
    } catch (error) { return next(error); }
  }
  async updateMemberRole(req, res, next) {
    try {
      const result = await Service.updateMemberRole({ groupId: req.validated.params.groupId,
        itineraryId: req.validated.params.itineraryId, userId: req.user.id,
        targetUserId: req.validated.params.userId, role: req.validated.body.role });
      return Response.success(res, result, 'Group member role updated successfully.');
    } catch (error) { return next(error); }
  }

  async getItineraryGroup(req, res, next) {
    try {
      const result = await Service.getGroup({ userId: req.user.id,
        itineraryId: req.validated.params.itineraryId });
      return Response.success(res, result, "Itinerary group fetched successfully.");
    } catch (error) { return next(error); }
  }

  async getGroup(req, res, next) {
    try {
      const result = await Service.getGroup({ userId: req.user.id, groupId: req.validated.params.groupId });
      return Response.success(res, result, "Group fetched successfully.");
    } catch (error) { return next(error); }
  }

  async deleteGroup(req, res, next) {
    try {
      const result = await Service.deleteGroup({
        userId: req.user.id,
        groupId: req.validated.params.groupId,
      });
      return Response.success(res, result, "Group deleted successfully.");
    } catch (error) { return next(error); }
  }

  async listMyGroups(req, res, next) {
    try {
      const result = await Service.listMyGroups({ userId: req.user.id, ...req.validated.query });
      return Response.success(res, result, "Groups fetched successfully.");
    } catch (error) { return next(error); }
  }

  async createStandaloneGroup(req, res, next) {
    try {
      const result = await Service.createStandaloneGroup({
        userId: req.user.id,
        input: req.validated.body,
        groupImageFile: req.file,
      });
      return Response.success(res, result, "Group created successfully.");
    } catch (error) { return next(error); }
  }

  async linkItinerary(req, res, next) {
    try {
      const result = await Service.linkItinerary({ userId: req.user.id,
        groupId: req.validated.params.groupId, itineraryId: req.validated.body.itineraryId });
      return Response.success(res, result, "Group itinerary linked successfully.");
    } catch (error) { return next(error); }
  }

  async removeMember(req, res, next) {
    try {
      const result = await Service.removeMember({ itineraryId: req.validated.params.itineraryId,
        groupId: req.validated.params.groupId,
        userId: req.user.id, targetUserId: req.validated.params.userId });
      return Response.success(res, result, "Group member removed successfully.");
    } catch (error) { return next(error); }
  }

  async leaveGroup(req, res, next) {
    try {
      const result = await Service.removeMember({ itineraryId: req.validated.params.itineraryId,
        groupId: req.validated.params.groupId,
        userId: req.user.id, leave: true });
      return Response.success(res, result, "Group left successfully.");
    } catch (error) { return next(error); }
  }

  async unlinkItinerary(req, res, next) {
    try {
      const result = await Service.unlinkItinerary({ groupId: req.validated.params.groupId, userId: req.user.id });
      return Response.success(res, result, 'Group itinerary unlinked successfully.');
    } catch (error) { return next(error); }
  }

  async listInvitations(req, res, next) {
    try {
      const result = await Service.listInvitations({ userId: req.user.id, ...req.validated.query });
      return Response.success(res, result, "Group invitations fetched successfully.");
    } catch (error) { return next(error); }
  }

  async respondToInvitation(req, res, next) {
    try {
      const result = await Service.respondToInvitation({ userId: req.user.id,
        invitationId: req.validated.params.invitationId, status: req.validated.body.status });
      return Response.success(res, result, "Group invitation response saved successfully.");
    } catch (error) { return next(error); }
  }

  async createInvitation(req, res, next) {
    try {
      const result = await Service.createInvitation({
        groupId: req.validated.params.groupId,
        itineraryId: req.validated.params.itineraryId,
        userId: req.user.id,
        input: req.validated.body,
      });
      return Response.success(res, result, result.created
        ? "Group invitation created successfully."
        : "Pending group invitation fetched successfully.");
    } catch (error) {
      return next(error);
    }
  }

  async listLinkedGroupMembers(req, res, next) {
    try {
      const result = await Service.listLinkedGroupMembers({
        itineraryId: req.validated.params.itineraryId,
        userId: req.user.id,
      });

      return Response.success(
        res,
        result,
        "Itinerary group members fetched successfully.",
      );
    } catch (error) {
      return next(error);
    }
  }

  async createLinkedGroup(req, res, next) {
    try {
      const result = await Service.createLinkedGroup({
        itineraryId: req.validated.params.itineraryId,
        userId: req.user.id,
        input: req.validated.body,
        groupImageFile: req.file,
      });

      return Response.success(
        res,
        result,
        result.created
          ? "Itinerary group created successfully."
          : "Itinerary group fetched successfully.",
      );
    } catch (error) {
      return next(error);
    }
  }
}

export default new GroupsController();
