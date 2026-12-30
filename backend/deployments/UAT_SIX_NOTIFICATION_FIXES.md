# UAT: six social/expense notification fixes

Scope: reactions on reposts, Been There, comment likes, repeat-like deduplication,
expense/settlement/reminder events and post tags. Includes repost-created alerts.
See ../src/modules/notifications/SOCIAL_EXPENSE_NOTIFICATION_POLICY.md for recipients,
actor copy, deep links and deliberate history/deduplication semantics.

No migration, dependency, environment, OTP/auth, Google sign-in, FCM registration,
relay/cloud, dashboard, scoring or financial-calculation changes. Existing API
request/response shapes, permissions, preferences and financial rules remain.
Notification writes now share their underlying mutation transaction; notification
persistence failure rolls back that action instead of silently losing its alert.

Run one block at a time on the UAT VPS. Preserve local compose edits, MinIO and
old backups. Use the exact merge commit from the release message, never moving main.

## 1. Read-only preflight

```bash
cd /opt/artictern/backend-testing/travel &&
sudo git log -1 --oneline && sudo git status --short &&
docker inspect artictern-uat-backend --format 'Status={{.State.Status}} Restarting={{.State.Restarting}} Image={{.Image}}' &&
docker exec artictern-uat-backend node -e '
console.log({genericPushEnabled:process.env.NOTIFICATION_PUSH_ENABLED==="true",
chatPushEnabled:process.env.CHAT_PUSH_ENABLED==="true",
relayConfigured:Boolean(process.env.NOTIFICATION_RELAY_URL?.trim()),
googleConfigured:Boolean(process.env.GOOGLE_SIGN_IN_CLIENT_IDS?.trim())});' &&
docker exec artictern-uat-postgres psql -X -v ON_ERROR_STOP=1 -P pager=off -U admin -d artictern_uat -c "SELECT
to_regclass('notification.notifications') AS notifications,
to_regclass('notification.push_outbox') AS push_outbox,
to_regclass('explore.post_been_there') AS been_there,
to_regclass('explore.comment_likes') AS comment_likes,
to_regclass('explore.post_reshare') AS reposts,
to_regclass('explore.post_tagged_users') AS post_tags,
to_regclass('trip.trip_expenses') AS expenses,
to_regclass('trip.trip_expense_settlements') AS settlements;"
```

Expected previous release c2520c1, backend running, all named relations present.
Record runtime booleans; do not change flags/provider settings. Stop if the base
revision or schema differs unexpectedly. This step exposes no tokens or contacts.

## 2. Save database, configuration and image rollback backup

```bash
umask 077 &&
NOTIFY_SIX_BACKUP_DIR="$(mktemp -d /var/tmp/artictern-notifications-six.XXXXXX)" &&
chmod 700 "$NOTIFY_SIX_BACKUP_DIR" &&
docker exec artictern-uat-postgres pg_dump -U admin -d artictern_uat -Fc > "$NOTIFY_SIX_BACKUP_DIR/artictern_uat.dump" &&
test -s "$NOTIFY_SIX_BACKUP_DIR/artictern_uat.dump" &&
docker exec -i artictern-uat-postgres pg_restore --list < "$NOTIFY_SIX_BACKUP_DIR/artictern_uat.dump" > "$NOTIFY_SIX_BACKUP_DIR/restore-list.txt" &&
test -s "$NOTIFY_SIX_BACKUP_DIR/restore-list.txt" &&
sudo cp -p .env.uat "$NOTIFY_SIX_BACKUP_DIR/env.uat.before" &&
sudo cp -p docker-compose.uat.yml "$NOTIFY_SIX_BACKUP_DIR/compose.uat.before.yml" &&
sudo git rev-parse HEAD > "$NOTIFY_SIX_BACKUP_DIR/commit.before.txt" &&
docker inspect artictern-uat-backend --format '{{.Image}}' > "$NOTIFY_SIX_BACKUP_DIR/image.before.txt" &&
NOTIFY_SIX_ROLLBACK_TAG="travel-backend:before-notifications-six-$(date -u +%Y%m%dT%H%M%SZ)" &&
sudo docker image tag "$(cat "$NOTIFY_SIX_BACKUP_DIR/image.before.txt")" "$NOTIFY_SIX_ROLLBACK_TAG" &&
printf '%s\n' "$NOTIFY_SIX_ROLLBACK_TAG" > "$NOTIFY_SIX_BACKUP_DIR/image-tag.before.txt" &&
sudo chmod 600 "$NOTIFY_SIX_BACKUP_DIR/"* &&
printf 'Backup saved: %s\n' "$NOTIFY_SIX_BACKUP_DIR"
```

Dump/config contain private data and credentials: do not paste/upload their contents.
Archive listing checks its table of contents, not a complete restore rehearsal.

## 3. Pull the approved exact release

```bash
sudo git fetch origin main &&
sudo git merge --ff-only '<FULL_MERGED_COMMIT_FROM_RELEASE_MESSAGE>' &&
sudo git log -1 --oneline && sudo git status --short
```

Stop on conflicts. Do not stash/reset/overwrite unrelated local changes.

## 4. Build backend only

```bash
sudo docker compose -f docker-compose.uat.yml build backend
```

## 5. Restart only the backend and check health

```bash
sudo docker compose -f docker-compose.uat.yml up -d --no-deps --no-build --force-recreate backend &&
curl -fsS --retry 8 --retry-connrefused --retry-delay 2 --max-time 20 \
  'https://apitest.artictern.com/api/v1/health' | python3 -m json.tool
```

Do not remove orphans, restart Postgres/Redis/relay or modify environment variables.
Existing expiry cleanup still runs normally; no historical alert backfill is added.

## 6. Read-only release/configuration verification

```bash
docker inspect artictern-uat-backend --format 'Status={{.State.Status}} Restarting={{.State.Restarting}} Image={{.Image}}' &&
docker exec artictern-uat-backend node -e '
const fs=require("node:fs");
const types=fs.readFileSync("src/modules/notifications/notification.types.js","utf8");
const checks={
  socialTypesPresent:["POST_REPOST_RECEIVED","POST_BEEN_THERE_RECEIVED","COMMENT_LIKE_RECEIVED","POST_TAG_RECEIVED"].every(t=>types.includes(t)),
  settlementTypesPresent:["EXPENSE_SETTLEMENT_CREATED","EXPENSE_SETTLEMENT_CONFIRMED","EXPENSE_SETTLEMENT_REJECTED","EXPENSE_SETTLEMENT_CANCELLED"].every(t=>types.includes(t)),
  swaggerUpdated:fs.readFileSync("today-apis.bundle.yaml","utf8").includes("COMMENT_LIKE_RECEIVED")
};console.log(checks);
if(!Object.values(checks).every(Boolean))process.exitCode=1;
console.log({genericPushEnabled:process.env.NOTIFICATION_PUSH_ENABLED==="true",
chatPushEnabled:process.env.CHAT_PUSH_ENABLED==="true",
relayConfigured:Boolean(process.env.NOTIFICATION_RELAY_URL?.trim()),
googleConfigured:Boolean(process.env.GOOGLE_SIGN_IN_CLIENT_IDS?.trim())});'
```

Compare booleans with preflight. Health/configuration checks do not prove real-device
delivery. Separately coordinate an approved UAT fixture test for each action, with
recipient backgrounded and registered. Do not create/delete live expenses, tag users
or send messages as an automated deployment smoke test. Test repost likes using the
repost's own post.id; using its original post ID deliberately targets a different owner.
Frontend must accept the new type strings and upsert alerts by notification ID.

## Rollback only if needed

Confirm compose backend image name first with
`sudo docker compose -f docker-compose.uat.yml config --images`. For travel-backend:

```bash
sudo docker image tag "$(cat "$NOTIFY_SIX_BACKUP_DIR/image-tag.before.txt")" travel-backend:latest &&
sudo docker compose -f docker-compose.uat.yml up -d --no-deps --no-build --force-recreate backend &&
curl -fsS --retry 8 --retry-connrefused --retry-delay 2 --max-time 20 \
  'https://apitest.artictern.com/api/v1/health'
```

Image rollback does not undo legitimate financial actions, remove delivered pushes,
purge newly created alerts or reset the dirty checkout. Do not restore the full live
database automatically. Preserve backups; review any targeted data recovery separately.
