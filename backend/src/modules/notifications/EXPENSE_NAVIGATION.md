# Expense notification navigation

All registered EXPENSES notifications targeting an itinerary now open the Expense
Dashboard, not the itinerary overview. Existing target fields remain unchanged.
No migration, new endpoint, permission, recipient, accounting or settlement state
transition changes. This change does not backfill missing notification records.

Inbox list/read responses and `notification.created` carry:

```json
{
  "type": "EXPENSE_SETTLEMENT_CONFIRMED",
  "target": {"type":"ITINERARY","id":"11111111-1111-4111-8111-111111111111"},
  "deepLink": "https://artictern.com/itinerary/11111111-1111-4111-8111-111111111111/expenses?settlementId=22222222-2222-4222-8222-222222222222",
  "navigation": {
    "screen":"EXPENSE_DASHBOARD",
    "deepLink":"https://artictern.com/itinerary/11111111-1111-4111-8111-111111111111/expenses?settlementId=22222222-2222-4222-8222-222222222222",
    "params":{"itineraryId":"11111111-1111-4111-8111-111111111111","settlementId":"22222222-2222-4222-8222-222222222222"}
  }
}
```

FCM data contains string fields `navigationScreen: EXPENSE_DASHBOARD`, `deepLink`,
`itineraryId` and optional `settlementId`, alongside existing notification metadata.
No financial amounts, balances or receipt contents are added.

Frontend tap handling (foreground, background and cold launch):

1. Preserve navigation across login if authentication is required.
2. Map EXPENSE_DASHBOARD to the existing Expense Dashboard using itineraryId.
   Do not route using actorId or fall back to the itinerary overview.
3. Refetch through existing authorized expense/settlement APIs. If settlementId
   exists, focus that settlement after fetching; missing/stale settlement leaves
   the dashboard usable. Notification taps never confirm/cancel/settle anything.
4. Handle access denial/deleted itinerary with the existing unavailable screen;
   notification IDs are not authorization. Mark read via the existing read API.

Added/edited/deleted expense and reminder events omit settlementId. Historical
stored rows are hydrated on read and dispatch, so existing itinerary-targeted
expense history also gets dashboard navigation. Legacy/malformed settlement event
keys omit settlementId safely. Previously delivered pushes remain unchanged;
frontend can map their registered expense type and itineraryId to this dashboard.
Ordinary itinerary notifications retain ITINERARY. An EXPENSE target without
itinerary context retains the safe existing fallback rather than inventing an ID.

Validation (local disposable PostgreSQL; no UAT financial mutations):

```sh
RUN_NOTIFICATION_DB_TESTS=1 npm test -- --runInBand --watchman=false tests/integration/notifications/notification-foundation.test.js tests/unit/notifications tests/unit/itinerary/itinerary-expense-settlements.service.test.js --coverage=false --reporters=default
```

Coverage includes all expense types, four settlement outcomes, inbox/realtime/push
navigation, legacy keys, unchanged non-expense destinations, existing membership,
preferences and settlement accounting checks. Frontend router/device acceptance
is separate from backend contract tests. No deployment performed.
