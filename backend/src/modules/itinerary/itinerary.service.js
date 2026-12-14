import ItineraryRepository
  from "./itinerary.repository.js";
import {resolveItineraryCityImages} from './itinerary-city-images.js';
import AppError
  from "../../core/errors/app-error.js";
import ErrorCodes
  from "../../shared/constants/error-codes.js";
import HttpStatus
  from "../../shared/constants/http-status.js";
import {
  decodeCursor,
  encodeCursor,
} from "../../shared/utils/cursor.js";
import {
  randomBytes,
} from "node:crypto";
import {
  buildItineraryShareUrl,
} from "./itinerary-share-url.util.js";

const VAULT_DOCUMENT_TYPES = [
  "PASSPORT",
  "VISA",
  "INSURANCE",
  "FLIGHT_TICKET",
  "TRAIN_TICKET",
  "BUS_TICKET",
  "HOTEL_BOOKING",
  "DRIVING_LICENSE",
  "ID_CARD",
  "OTHER",
];

const OWNER_FIELDS = [
  "user id",
  "user_id",
  "userId",
];

function buildTitle(
  cityId,
  cityName = null,
) {
  if (
    typeof cityName === "string" &&
    cityName.trim()
  ) {
    return cityName.trim().slice(0, 255);
  }

  const derivedCityName = cityId
    .replace(/[_-]+/g, " ")
    .trim()
    .replace(
      /\b\w/g,
      (character) =>
        character.toUpperCase(),
    );

  return `${derivedCityName} itinerary`
    .slice(0, 255);
}

function removeClientOwnerFields(
  payload,
) {
  const itineraryJson = {
    ...payload,
  };

  for (const field of OWNER_FIELDS) {
    delete itineraryJson[field];
  }

  return itineraryJson;
}

function mapItinerary(
  itinerary,
) {
  return {
    id:
      itinerary.id,
    ownerId:
      itinerary.created_by,
    createdBy:
      itinerary.created_by,
    title:
      itinerary.title,
    durationDays:
      itinerary.duration_days,
    visibility:
      itinerary.visibility,
    tripStatus:
      itinerary.trip_status,
    aiGenerated:
      itinerary.ai_generated,
    itineraryJson:
      itinerary.itinerary_json,
    createdAt:
      itinerary.created_at,
    updatedAt:
      itinerary.updated_at,
  };
}

class ItineraryService {
  async createShareLink({
    itineraryId,
    userId,
  }) {
    const share =
      await ItineraryRepository
        .getOrCreateOwnedPublicShare({
          itineraryId,
          userId,
          shareToken:
            randomBytes(32)
              .toString("base64url"),
        });

    if (!share) {
      throw this.createNotFoundError();
    }

    return {
      itineraryId:
        share.itinerary_id,
      share: {
        id: share.id,
        url:
          buildItineraryShareUrl(
            share.share_token,
          ),
        accessType:
          share.access_type,
        expiresAt:
          share.expires_at,
        createdAt:
          share.created_at,
      },
    };
  }

  async updateItineraryName({
    itineraryId,
    userId,
    name,
  }) {
    const itinerary =
      await ItineraryRepository
        .updateOwnedName({
          itineraryId,
          userId,
          name,
        });

    if (!itinerary) {
      throw this.createNotFoundError();
    }

    return {
      itinerary: {
        id: itinerary.id,
        name: itinerary.title,
        updatedAt:
          itinerary.updated_at,
      },
    };
  }

  async deleteItinerary({
    itineraryId,
    userId,
  }) {
    const itinerary =
      await ItineraryRepository
        .softDeleteOwned({
          itineraryId,
          userId,
        });

    if (!itinerary) {
      throw this.createNotFoundError();
    }

    return {
      deleted: true,
      itinerary: {
        id: itinerary.id,
        deletedAt:
          itinerary.deleted_at,
      },
    };
  }

  async updateItinerary({
    itineraryId,
    userId,
    payload,
  }) {
    const itineraryJson =
      removeClientOwnerFields(
        payload,
      );

    const itinerary =
      await ItineraryRepository
        .replaceOwnedJson({
          itineraryId,
          userId,
          title:
            buildTitle(
              itineraryJson.city_id,
              itineraryJson.city_name,
            ),
          durationDays:
            itineraryJson.summary
              .num_days,
          itineraryJson,
        });

    if (!itinerary) {
      throw this.createNotFoundError();
    }

    return {
      itinerary:
        mapItinerary(
          itinerary,
        ),
    };
  }

  async updateItineraryStatus({
    itineraryId,
    userId,
    status,
  }) {
    const result =
      await ItineraryRepository
        .updateOwnedLifecycleStatus({
          itineraryId,
          userId,
          status,
        });

    if (!result) {
      throw this.createNotFoundError();
    }

    if (
      result.invalid_transition
    ) {
      throw new AppError({
        code:
          ErrorCodes.ITINERARY
            .INVALID_STATUS_TRANSITION,
        message:
          `Itinerary status cannot transition from ${result.current_status} to ${status}.`,
        statusCode:
          HttpStatus.CONFLICT,
        details: {
          currentStatus:
            result.current_status,
          requestedStatus:
            status,
        },
      });
    }

    return {
      itineraryId:
        result.id,
      tripId:
        result.trip_id,
      previousStatus:
        result.previous_status,
      status:
        result.current_status,
      updated:
        result.updated,
      startedAt:
        result.started_at,
      completedAt:
        result.completed_at,
      updatedAt:
        result.updated_at,
    };
  }

  createNotFoundError() {
    return new AppError({
      code:
        ErrorCodes.ITINERARY.NOT_FOUND,
      message:
        "Itinerary not found.",
      statusCode:
        HttpStatus.NOT_FOUND,
    });
  }

  async getItinerary({
    itineraryId,
    userId,
  }) {
    const itinerary =
      await ItineraryRepository
        .findAccessibleById({
          itineraryId,
          userId,
        });

    if (!itinerary) {
      throw this.createNotFoundError();
    }

    return {
      itinerary:
        mapItinerary(
          itinerary,
        ),
    };
  }

  async getItineraryDashboard({
    itineraryId,
    userId,
  }) {
    const dashboard =
      await ItineraryRepository
        .findAccessibleDashboard({
          itineraryId,
          userId,
        });

    if (!dashboard) {
      throw this.createNotFoundError();
    }

    const essentialCount = Number(
      dashboard.essential_count ?? 0,
    );
    const completedEssentialCount =
      Number(
        dashboard
          .completed_essential_count ?? 0,
      );

    const documentCountsByType =
      Object.fromEntries(
        VAULT_DOCUMENT_TYPES.map(
          (documentType) => [
            documentType,
            Number(
              dashboard
                .document_counts_by_type
                ?.[documentType] ?? 0,
            ),
          ],
        ),
      );

    return {
      itinerary: mapItinerary(dashboard),
      tripId: dashboard.trip_id ?? null,
      documents: {
        totalCount: Number(
          dashboard.document_count ?? 0,
        ),
        countsByType:
          documentCountsByType,
      },
      essentials: {
        totalCount: essentialCount,
        markedCount:
          completedEssentialCount,
        unmarkedCount:
          essentialCount -
          completedEssentialCount,
        completionPercentage:
          essentialCount === 0
            ? 0
            : Number((
                completedEssentialCount /
                essentialCount *
                100
              ).toFixed(2)),
      },
      expenses: {
        expenseCount: Number(
          dashboard.expense_count ?? 0,
        ),
        totalsByCurrency:
          dashboard
            .expense_totals_by_currency ??
          [],
        totalsByCategory:
          dashboard
            .expense_totals_by_category ??
          [],
      },
    };
  }

  async listItineraries({
    userId,
    limit = 20,
    cursor = null,
    tripStatus = null,
  }) {
    const decodedCursor =
      decodeCursor(cursor);

    const result =
      await ItineraryRepository
        .listOwned({
          userId,
          limit,
          cursor:
            decodedCursor,
          tripStatus,
        });

    const nextCursor =
      result.hasMore &&
      result.lastRow
        ? encodeCursor({
            createdAt:
              result.lastRow
                .cursor_created_at ??
              result.lastRow
                .created_at,
            id:
              result.lastRow.id,
          })
        : null;

    const cityImages=await resolveItineraryCityImages(result.rows);
    return {
      itineraries:
        result.rows.map(row=>({...mapItinerary(row),cityImage:cityImages.get(row.id)??null})),
      pagination: {
        hasMore:
          result.hasMore,
        nextCursor,
      },
    };
  }

  async listCompletedItineraries({
    userId,
    limit = 20,
    cursor = null,
  }) {
    return this.listItineraries({
      userId,
      limit,
      cursor,
      tripStatus: "COMPLETED",
    });
  }

  async saveItinerary({
    userId,
    payload,
  }) {
    const { planTogether, ...itineraryPayload } = payload;
    const itineraryJson =
      removeClientOwnerFields(
        itineraryPayload,
      );

    if (planTogether === true) {
      const { itinerary, group } = await ItineraryRepository.createPlanTogether({
        userId, title: buildTitle(itineraryJson.city_id, itineraryJson.city_name),
        durationDays: itineraryJson.summary.num_days, itineraryJson,
      });
      return { itinerary: mapItinerary(itinerary), group: {
        id: group.id, itineraryId: group.itinerary_id, ownerId: group.owner_id,
        name: group.name, description: group.description, status: group.status,
        coverImage: group.cover_asset_id ? {
          assetId: group.cover_asset_id,
          url: `/api/v1/media/assets/${encodeURIComponent(group.cover_asset_id)}/content`,
          mimeType: null,
        } : null,
        createdAt: group.created_at, updatedAt: group.updated_at,
      } };
    }

    const itinerary =
      await ItineraryRepository.create({
        userId,
        title:
          buildTitle(
            itineraryJson.city_id,
            itineraryJson.city_name,
          ),
        durationDays:
          itineraryJson.summary
            .num_days,
        itineraryJson,
      });

    return {
      itinerary:
        mapItinerary(
          itinerary,
        ),
    };
  }
}

export default new ItineraryService();
