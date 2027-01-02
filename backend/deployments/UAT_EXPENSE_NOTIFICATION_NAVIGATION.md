# UAT: Expense Dashboard notification navigation

Scope: expense notification navigation only, across inbox, realtime and generic
push. Settlement events include a validated optional settlementId. Existing
targets, recipients, preferences, settlement permissions, accounting and ordinary
itinerary navigation stay unchanged. No migration, environment, Compose, provider,
relay or frontend changes. See [frontend contract](../src/modules/notifications/EXPENSE_NAVIGATION.md).

Run on the UAT VPS, in one shell, one step at a time. Stop on failure. Preserve
local Compose changes and unrelated backups. Do not use reset/clean, Compose down
or --remove-orphans. Deployment briefly recreates only the backend.

## 1. Read-only preflight

```sh
cd /opt/artictern/backend-testing/travel &&
sudo git log -1 --oneline &&
sudo git status --short &&
docker inspect artictern-uat-backend \
  --format 'Status={{.State.Status}} Restarting={{.State.Restarting}} Image={{.Image}}' &&
docker exec -i artictern-uat-postgres \
  psql -X -v ON_ERROR_STOP=1 -P pager=off -U admin -d artictern_uat <<'SQL'
BEGIN READ ONLY;
DO $$
DECLARE missing text;
BEGIN
  SELECT string_agg(name, ', ') INTO missing
  FROM unnest(ARRAY[
    'auth.users','auth.sessions','users.profiles','users.blocked_users',
    'notification.notifications','notification.preferences',
    'notification.event_outbox','notification.push_outbox',
    'chat.push_devices','itinerary.itineraries','trip.trips',
    'trip.trip_participants','trip.trip_expenses','trip.trip_expense_splits',
    'trip.trip_expense_settlements'
  ]) AS required(name)
  WHERE to_regclass(name) IS NULL;
  IF missing IS NOT NULL THEN RAISE EXCEPTION 'Missing tables: %', missing; END IF;
  RAISE NOTICE 'Required tables verified; no migration needed.';
END $$;
COMMIT;
SQL
```

## 2. Database/configuration/image rollback backups

```sh
umask 077 &&
EXPENSE_NAV_BACKUP_DIR="$(mktemp -d /var/tmp/artictern-expense-navigation.XXXXXX)" &&
chmod 700 "$EXPENSE_NAV_BACKUP_DIR" &&
docker exec artictern-uat-postgres pg_dump -U admin -d artictern_uat -Fc \
  > "$EXPENSE_NAV_BACKUP_DIR/artictern_uat.dump" &&
test -s "$EXPENSE_NAV_BACKUP_DIR/artictern_uat.dump" &&
docker exec -i artictern-uat-postgres pg_restore --list \
  < "$EXPENSE_NAV_BACKUP_DIR/artictern_uat.dump" \
  > "$EXPENSE_NAV_BACKUP_DIR/restore-list.txt" &&
test -s "$EXPENSE_NAV_BACKUP_DIR/restore-list.txt" &&
sudo cp -p .env.uat "$EXPENSE_NAV_BACKUP_DIR/env.uat.before" &&
sudo cp -p docker-compose.uat.yml "$EXPENSE_NAV_BACKUP_DIR/compose.uat.before.yml" &&
sudo git rev-parse HEAD > "$EXPENSE_NAV_BACKUP_DIR/commit.before.txt" &&
docker inspect artictern-uat-backend --format '{{.Image}}' \
  > "$EXPENSE_NAV_BACKUP_DIR/image.before.txt" &&
docker inspect artictern-uat-backend --format '{{.Config.Image}}' \
  > "$EXPENSE_NAV_BACKUP_DIR/image-ref.before.txt" &&
EXPENSE_NAV_ROLLBACK_TAG="travel-backend:before-expense-navigation-$(date -u +%Y%m%dT%H%M%SZ)" &&
sudo docker image tag "$(cat "$EXPENSE_NAV_BACKUP_DIR/image.before.txt")" "$EXPENSE_NAV_ROLLBACK_TAG" &&
printf '%s\n' "$EXPENSE_NAV_ROLLBACK_TAG" > "$EXPENSE_NAV_BACKUP_DIR/image-tag.before.txt" &&
sudo chmod 600 "$EXPENSE_NAV_BACKUP_DIR/"* &&
printf 'Backup saved: %s\n' "$EXPENSE_NAV_BACKUP_DIR"
```

Archive listing checks readability, not a complete restore drill. Keep the backup
directory. Do not paste .env, credentials or device tokens.

## 3. Fetch pinned release and inspect scope

Replace the placeholder with the exact approved merge SHA supplied in the release
message, not a future main tip.

```sh
EXPENSE_NAV_RELEASE_COMMIT='<approved merge SHA>' &&
sudo git fetch origin main &&
sudo git merge-base --is-ancestor "$EXPENSE_NAV_RELEASE_COMMIT" origin/main &&
sudo git diff --stat HEAD "$EXPENSE_NAV_RELEASE_COMMIT" &&
sudo git diff --exit-code HEAD "$EXPENSE_NAV_RELEASE_COMMIT" -- \
  backend/src/modules/itinerary \
  backend/src/database/migrations \
  docker-compose.uat.yml
```

Expected from the preceding comment-lookup release: only navigation source, two
test files, two Swagger files and three Markdown documents (eight files). If the
diff includes other changes, stop before merging/building.

After scope review:

```sh
sudo git merge --ff-only "$EXPENSE_NAV_RELEASE_COMMIT" &&
sudo git log -1 --oneline &&
sudo git status --short &&
sudo cmp -s .env.uat "$EXPENSE_NAV_BACKUP_DIR/env.uat.before" &&
sudo cmp -s docker-compose.uat.yml "$EXPENSE_NAV_BACKUP_DIR/compose.uat.before.yml" &&
sudo docker compose -f docker-compose.uat.yml build backend
```

## 4. No migration; recreate only backend

```sh
sudo docker compose -f docker-compose.uat.yml \
  up -d --no-deps --no-build --force-recreate backend &&
curl -fsS --retry 8 --retry-connrefused --retry-delay 2 --max-time 20 \
  'https://apitest.artictern.com/api/v1/health' | python3 -m json.tool
```

## 5. Read-only deployed checks

```sh
docker inspect artictern-uat-backend \
  --format 'Status={{.State.Status}} Restarting={{.State.Restarting}} Image={{.Image}}' &&
sudo cmp -s .env.uat "$EXPENSE_NAV_BACKUP_DIR/env.uat.before" &&
sudo cmp -s docker-compose.uat.yml "$EXPENSE_NAV_BACKUP_DIR/compose.uat.before.yml" &&
docker exec artictern-uat-backend node --input-type=module -e '
import fs from "node:fs";
import {notificationNavigation,notificationPushMetadata} from "./src/modules/notifications/notification-navigation.js";
import {notificationTypes} from "./src/modules/notifications/notification.types.js";
const itineraryId="11111111-1111-4111-8111-111111111111";
const settlementId="22222222-2222-4222-8222-222222222222";
const row={type:"EXPENSE_SETTLEMENT_CONFIRMED",target:{type:"ITINERARY",id:itineraryId},event_key:`expense:EXPENSE_SETTLEMENT_CONFIRMED:${settlementId}`};
const navigation=notificationNavigation(row);
const metadata=notificationPushMetadata(row);
const checks={
  allExpenseDestinations:Object.entries(notificationTypes).filter(([,rule])=>rule.category==="EXPENSES").every(([type])=>notificationNavigation({...row,type}).screen==="EXPENSE_DASHBOARD"),
  settlementContext:navigation.params.itineraryId===itineraryId&&navigation.params.settlementId===settlementId,
  dashboardLink:navigation.deepLink===`https://artictern.com/itinerary/${itineraryId}/expenses?settlementId=${settlementId}`,
  pushMetadata:metadata.navigationScreen==="EXPENSE_DASHBOARD"&&metadata.settlementId===settlementId&&Object.values(metadata).every(value=>typeof value==="string"),
  ordinaryItineraryUnchanged:notificationNavigation({...row,type:"TRIP_COMPLETED"}).screen==="ITINERARY",
  swaggerUpdated:fs.readFileSync("today-apis.bundle.yaml","utf8").includes("EXPENSE_DASHBOARD")
};
console.log(checks);
if(!Object.values(checks).every(Boolean))process.exitCode=1;
'
```

These checks use synthetic IDs and pure navigation functions, not settlement APIs.
Health/source checks do not establish phone UI acceptance. Using existing test
notification history, verify inbox and foreground/background/cold-start push taps
open Expense Dashboard, optionally focus the settlement, and refetch authorized
data. No tap should settle/confirm/cancel anything. Test inaccessible/deleted
itinerary handling without changing balances. Frontend must support the new screen;
previously delivered pushes need its legacy expense-type/itineraryId fallback.

## Application rollback

No schema change. Restore the saved application image, not a database snapshot over
new user writes. Do not rebuild the new checkout during rollback.

```sh
sudo docker image tag \
  "$(cat "$EXPENSE_NAV_BACKUP_DIR/image.before.txt")" \
  "$(cat "$EXPENSE_NAV_BACKUP_DIR/image-ref.before.txt")" &&
sudo docker compose -f docker-compose.uat.yml \
  up -d --no-deps --no-build --force-recreate backend &&
curl -fsS --retry 8 --retry-connrefused --retry-delay 2 --max-time 20 \
  'https://apitest.artictern.com/api/v1/health' | python3 -m json.tool
```
