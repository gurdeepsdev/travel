import { randomUUID } from "node:crypto";
import Notifications from "../notifications/notification.repository.js";

export async function expenseAudience(client, expenseId) {
  const {
    rows: [expense],
  } = await client.query(
    `SELECT e.trip_id,e.paid_by,
    ARRAY(SELECT s.user_id FROM trip.trip_expense_splits s WHERE s.expense_id=e.id) AS split_users
    FROM trip.trip_expenses e WHERE e.id=$1`,
    [expenseId],
  );
  return expense
    ? {
        tripId: expense.trip_id,
        userIds: [expense.paid_by, ...expense.split_users],
      }
    : null;
}
export const financialSnapshot = (value) =>
  JSON.stringify(value, (key, item) =>
    ["updated_at", "deleted_at"].includes(key) ? undefined : item,
  );

export async function notifyExpenseEvent(
  client,
  { tripId, actorId, userIds, type, identity = randomUUID() },
) {
  if (!actorId) {
    return;
  }
  const {
    rows: [trip],
  } = await client.query(
    `SELECT t.itinerary_id FROM trip.trips t
    JOIN itinerary.itineraries i ON i.id=t.itinerary_id AND i.deleted_at IS NULL WHERE t.id=$1`,
    [tripId],
  );
  if (!trip) {
    return;
  }
  const labels = {
    SHARED_EXPENSE_ADDED: [
      "New shared expense",
      "Someone added a shared expense.",
    ],
    EXPENSE_SHARE_EDITED: [
      "Shared expense updated",
      "Someone updated a shared expense.",
    ],
    SHARED_EXPENSE_DELETED: [
      "Shared expense removed",
      "Someone removed a shared expense.",
    ],
    EXPENSE_SETTLEMENT_CREATED: [
      "Settlement request",
      "Someone recorded a settlement for your review.",
    ],
    EXPENSE_SETTLEMENT_CONFIRMED: [
      "Settlement confirmed",
      "Someone confirmed your settlement.",
    ],
    EXPENSE_SETTLEMENT_REJECTED: [
      "Settlement rejected",
      "Someone rejected your settlement.",
    ],
    EXPENSE_SETTLEMENT_CANCELLED: [
      "Settlement cancelled",
      "Someone cancelled a settlement.",
    ],
    MANUAL_SETTLE_UP_REMINDER: [
      "Payment reminder",
      "Someone sent you a payment reminder.",
    ],
  };
  const [title, body] = labels[type];
  for (const userId of [...new Set(userIds)]
    .filter((id) => id !== actorId)
    .sort()) {
    const { rows } = await client.query(
      `SELECT p.user_id FROM trip.trip_participants p
      JOIN users.profiles profile ON profile.user_id=p.user_id AND profile.deleted_at IS NULL
      WHERE p.trip_id=$1 AND p.user_id=$2 AND p.status='ACTIVE'
      AND NOT EXISTS(SELECT 1 FROM users.blocked_users b WHERE
        (b.user_id=$2 AND b.blocked_user_id=$3) OR (b.user_id=$3 AND b.blocked_user_id=$2))`,
      [tripId, userId, actorId],
    );
    if (rows.length) {
      await Notifications.createInTransaction(client, {
        userId,
        actorId,
        eventKey: `expense:${type}:${identity}`,
        type,
        title,
        body,
        target: { type: "ITINERARY", id: trip.itinerary_id },
      });
    }
  }
}
