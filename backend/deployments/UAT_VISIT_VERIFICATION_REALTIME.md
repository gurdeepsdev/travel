# UAT: place verification realtime (migration 109)

Scope: manual PLACE approve/reject `visit.verification.updated`, dedicated durable outbox, tests and docs. Existing review authorization, badges, CITY reviews, OTP, Google sign-in, push and relay configuration remain unchanged. Backend-only release; no relay/dashboard deployment. Frontend listener and reconnect reconciliation are required; see [contract](../src/modules/users/visit-review/REALTIME.md).

Run on the **UAT VPS** in the same shell, one step at a time. Stop on any failure. Preserve the modified Compose file and unrelated backups. Do not use `git reset`, `git clean`, Compose `down`, or `--remove-orphans`.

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
  FROM unnest(ARRAY['auth.users','users.collection','users.visited_places',
    'users.visit_verification_reviews']) AS required(name)
  WHERE to_regclass(name) IS NULL;
  IF missing IS NOT NULL THEN RAISE EXCEPTION 'Missing tables: %', missing; END IF;
  RAISE NOTICE 'Required tables verified.';
END $$;
SELECT to_regclass('users.visit_verification_event_outbox') AS migration_109;
COMMIT;
SQL
```

## 2. Database, configuration and image rollback backup

```sh
umask 077 &&
VISIT_SOCKET_BACKUP_DIR="$(mktemp -d /var/tmp/artictern-visit-socket.XXXXXX)" &&
chmod 700 "$VISIT_SOCKET_BACKUP_DIR" &&
docker exec artictern-uat-postgres pg_dump -U admin -d artictern_uat -Fc \
  > "$VISIT_SOCKET_BACKUP_DIR/artictern_uat.dump" &&
test -s "$VISIT_SOCKET_BACKUP_DIR/artictern_uat.dump" &&
docker exec -i artictern-uat-postgres pg_restore --list \
  < "$VISIT_SOCKET_BACKUP_DIR/artictern_uat.dump" \
  > "$VISIT_SOCKET_BACKUP_DIR/restore-list.txt" &&
test -s "$VISIT_SOCKET_BACKUP_DIR/restore-list.txt" &&
sudo cp -p .env.uat "$VISIT_SOCKET_BACKUP_DIR/env.uat.before" &&
sudo cp -p docker-compose.uat.yml "$VISIT_SOCKET_BACKUP_DIR/compose.uat.before.yml" &&
sudo git rev-parse HEAD > "$VISIT_SOCKET_BACKUP_DIR/commit.before.txt" &&
docker inspect artictern-uat-backend --format '{{.Image}}' \
  > "$VISIT_SOCKET_BACKUP_DIR/image.before.txt" &&
docker inspect artictern-uat-backend --format '{{.Config.Image}}' \
  > "$VISIT_SOCKET_BACKUP_DIR/image-ref.before.txt" &&
VISIT_SOCKET_ROLLBACK_TAG="travel-backend:before-visit-socket-$(date -u +%Y%m%dT%H%M%SZ)" &&
sudo docker image tag "$(cat "$VISIT_SOCKET_BACKUP_DIR/image.before.txt")" "$VISIT_SOCKET_ROLLBACK_TAG" &&
printf '%s\n' "$VISIT_SOCKET_ROLLBACK_TAG" > "$VISIT_SOCKET_BACKUP_DIR/image-tag.before.txt" &&
sudo chmod 600 "$VISIT_SOCKET_BACKUP_DIR/"* &&
printf 'Backup saved: %s\n' "$VISIT_SOCKET_BACKUP_DIR"
```

## 3. Fetch the approved release and build

Use the exact merge SHA supplied with this release, not an unreviewed future main tip. Confirm the diff contains only this release's ten paths before merge. A local Compose modification is expected and must remain untouched.

```sh
VISIT_SOCKET_RELEASE_COMMIT='<approved merge SHA>' &&
sudo git fetch origin main &&
sudo git merge-base --is-ancestor "$VISIT_SOCKET_RELEASE_COMMIT" origin/main &&
sudo git diff --stat HEAD "$VISIT_SOCKET_RELEASE_COMMIT"
```

After checking the diff:

```sh
sudo git merge --ff-only "$VISIT_SOCKET_RELEASE_COMMIT" &&
sudo git log -1 --oneline &&
sudo git status --short &&
sudo docker compose -f docker-compose.uat.yml build backend
```

## 4. Apply migration 109 before restarting

```sh
docker exec -i \
  -e PGOPTIONS='-c lock_timeout=10s -c statement_timeout=120s' \
  artictern-uat-postgres \
  psql -X -v ON_ERROR_STOP=1 -U admin -d artictern_uat \
  < backend/src/database/migrations/109_visit_verification_realtime.sql
```

The additive migration does not alter existing review/badge data or backfill old events. If migration fails, do not restart into the new image. The previous running backend remains compatible with the new table.

## 5. Recreate only backend and verify health

```sh
sudo docker compose -f docker-compose.uat.yml \
  up -d --no-deps --no-build --force-recreate backend &&
curl -fsS --retry 8 --retry-connrefused --retry-delay 2 --max-time 20 \
  'https://apitest.artictern.com/api/v1/health' | python3 -m json.tool
```

## 6. Verify deployed worker and queue

```sh
docker inspect artictern-uat-backend \
  --format 'Status={{.State.Status}} Restarting={{.State.Restarting}} Image={{.Image}}' &&
docker exec artictern-uat-backend node --input-type=module -e '
import fs from "node:fs";
const checks={
  workerPresent:fs.existsSync("src/realtime/visit-verification-outbox.worker.js"),
  workerStarted:fs.readFileSync("src/server.js","utf8").includes("startVisitVerificationOutboxWorker();"),
  producerPresent:fs.readFileSync("src/modules/users/visit-review/visit-review.repository.js","utf8")
    .includes("INSERT INTO users.visit_verification_event_outbox")
};
console.log(checks);
if(!Object.values(checks).every(Boolean))process.exitCode=1;
' &&
docker exec -i artictern-uat-postgres \
  psql -X -v ON_ERROR_STOP=1 -P pager=off -U admin -d artictern_uat <<'SQL'
BEGIN READ ONLY;
SELECT to_regclass('users.visit_verification_event_outbox') AS migration_109;
SELECT completed_at IS NULL AS pending, outcome, count(*), max(attempts)
FROM users.visit_verification_event_outbox
GROUP BY completed_at IS NULL, outcome;
COMMIT;
SQL
```

Review backend logs locally for `Visit verification outbox processing failed` or `Visit verification realtime dispatch deferred`; do not paste credentials/tokens. An empty queue before a new review is expected. Health and worker-file checks alone do not establish device delivery.

## 7. Device acceptance

Use disposable UAT submissions, not existing users' real evidence. The owner must have the frontend event listener implemented. Approve one pending PLACE and reject another using the existing authorized dashboard flow. Confirm the owner UI refreshes without pull-to-refresh, another logged-in user sees nothing, review reason is fetched through the owned HTTP detail API, and badges are not auto-selected. Repeat the same review: no second outbox event. With the owner offline, review then reconnect: HTTP reconciliation updates the screen. No push notification is expected from this release.

## Application rollback

Use the saved backup directory if the shell was disconnected. Do not restore the database merely to roll back this additive release; doing so would overwrite newer user writes. Keep migration 109 and pending rows for a future redeploy.

```sh
sudo docker image tag \
  "$(cat "$VISIT_SOCKET_BACKUP_DIR/image.before.txt")" \
  "$(cat "$VISIT_SOCKET_BACKUP_DIR/image-ref.before.txt")" &&
sudo docker compose -f docker-compose.uat.yml \
  up -d --no-deps --no-build --force-recreate backend &&
curl -fsS --retry 8 --retry-connrefused --retry-delay 2 --max-time 20 \
  'https://apitest.artictern.com/api/v1/health' | python3 -m json.tool
```

This restores the old application image, not the checkout. Avoid rebuilding that checkout during rollback. No environment/Compose edits are part of this release.
