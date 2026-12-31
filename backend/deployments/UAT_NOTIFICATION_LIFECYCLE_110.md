# UAT: notification lifecycle fixes — migration 110

Scope: comment cooldown, group/community joined alerts and navigation, private-community join-request alerts, chat inbox events, active-conversation suppression, manual PLACE verification alerts and notification preference enforcement. No OTP, Google, relay, Compose, role, access, badge or unrelated behavior changes. Frontend must implement the presence heartbeat and revised navigation contract; see [integration details](../src/modules/notifications/NOTIFICATION_LIFECYCLE.md).

Run on the UAT VPS, in the same shell, one step at a time. Stop on any error. Do not use git reset/clean, Compose down or --remove-orphans. Preserve the existing local Compose modification and unrelated dump files.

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
    'explore.posts','explore.comments',
    'notification.notifications','notification.preferences',
    'notification.event_outbox','notification.push_outbox',
    'chat.conversations','chat.chat_messages','chat.conversation_settings',
    'chat.message_receipts','chat.hidden_messages','chat.push_devices',
    'chat.push_outbox','chat.event_outbox','chat.user_events','chat.event_cursors',
    'groups.groups','groups.group_members','groups.group_invitations',
    'community.communities','community.community_members','community.community_member_request',
    'users.visited_places','users.visit_verification_reviews','users.visit_verification_event_outbox'
  ]) AS required(name)
  WHERE to_regclass(name) IS NULL;
  IF missing IS NOT NULL THEN RAISE EXCEPTION 'Missing tables: %', missing; END IF;
  RAISE NOTICE 'Required tables verified.';
END $$;
SELECT to_regclass('notification.comment_alert_windows') AS comment_windows_110,
       to_regclass('chat.notification_presence') AS presence_110;
COMMIT;
SQL
```

## 2. Database/configuration/image rollback backup

```sh
umask 077 &&
NOTIFY_110_BACKUP_DIR="$(mktemp -d /var/tmp/artictern-notifications-110.XXXXXX)" &&
chmod 700 "$NOTIFY_110_BACKUP_DIR" &&
docker exec artictern-uat-postgres pg_dump -U admin -d artictern_uat -Fc \
  > "$NOTIFY_110_BACKUP_DIR/artictern_uat.dump" &&
test -s "$NOTIFY_110_BACKUP_DIR/artictern_uat.dump" &&
docker exec -i artictern-uat-postgres pg_restore --list \
  < "$NOTIFY_110_BACKUP_DIR/artictern_uat.dump" \
  > "$NOTIFY_110_BACKUP_DIR/restore-list.txt" &&
test -s "$NOTIFY_110_BACKUP_DIR/restore-list.txt" &&
sudo cp -p .env.uat "$NOTIFY_110_BACKUP_DIR/env.uat.before" &&
sudo cp -p docker-compose.uat.yml "$NOTIFY_110_BACKUP_DIR/compose.uat.before.yml" &&
sudo git rev-parse HEAD > "$NOTIFY_110_BACKUP_DIR/commit.before.txt" &&
docker inspect artictern-uat-backend --format '{{.Image}}' \
  > "$NOTIFY_110_BACKUP_DIR/image.before.txt" &&
docker inspect artictern-uat-backend --format '{{.Config.Image}}' \
  > "$NOTIFY_110_BACKUP_DIR/image-ref.before.txt" &&
NOTIFY_110_ROLLBACK_TAG="travel-backend:before-notifications-110-$(date -u +%Y%m%dT%H%M%SZ)" &&
sudo docker image tag "$(cat "$NOTIFY_110_BACKUP_DIR/image.before.txt")" "$NOTIFY_110_ROLLBACK_TAG" &&
printf '%s\n' "$NOTIFY_110_ROLLBACK_TAG" > "$NOTIFY_110_BACKUP_DIR/image-tag.before.txt" &&
sudo chmod 600 "$NOTIFY_110_BACKUP_DIR/"* &&
printf 'Backup saved: %s\n' "$NOTIFY_110_BACKUP_DIR"
```

This confirms a nonempty readable dump archive/index, not a full restore drill. Keep the printed directory for rollback. Do not paste .env contents, tokens or relay secrets.

## 3. Fetch the pinned approved release and inspect scope

Set the exact merge SHA supplied with the release; do not use a future unreviewed main tip.

```sh
NOTIFY_110_RELEASE_COMMIT='<approved merge SHA>' &&
sudo git fetch origin main &&
sudo git merge-base --is-ancestor "$NOTIFY_110_RELEASE_COMMIT" origin/main &&
sudo git diff --stat HEAD "$NOTIFY_110_RELEASE_COMMIT"
```

After scope review:

```sh
sudo git merge --ff-only "$NOTIFY_110_RELEASE_COMMIT" &&
sudo git log -1 --oneline &&
sudo git status --short &&
sudo docker compose -f docker-compose.uat.yml build backend
```

## 4. Migration 110 before restart

```sh
(
  set -o pipefail
  sudo cat backend/src/database/migrations/110_notification_lifecycle.sql |
  docker exec -i \
    -e PGOPTIONS='-c lock_timeout=10s -c statement_timeout=120s' \
    artictern-uat-postgres \
    psql -X -v ON_ERROR_STOP=1 -U admin -d artictern_uat
)
```

Expected BEGIN, two CREATE TABLE, CREATE INDEX, COMMIT. Repeatable additive migration; no user/message/history/badge data rewrite. If it fails, do not restart the new image. The old running backend is compatible with these additive tables.

## 5. Recreate only backend

```sh
sudo docker compose -f docker-compose.uat.yml \
  up -d --no-deps --no-build --force-recreate backend &&
curl -fsS --retry 8 --retry-connrefused --retry-delay 2 --max-time 20 \
  'https://apitest.artictern.com/api/v1/health' | python3 -m json.tool
```

## 6. Read-only deployed checks

```sh
docker inspect artictern-uat-backend \
  --format 'Status={{.State.Status}} Restarting={{.State.Restarting}} Image={{.Image}}' &&
docker exec artictern-uat-backend node --input-type=module -e '
import fs from "node:fs";
const checks={
  producer:fs.existsSync("src/modules/chat/chat-notifications.service.js"),
  presence:fs.readFileSync("src/modules/chat/chat.routes.js","utf8").includes("registerNotificationPresenceRoutes(router)"),
  membershipTypes:fs.readFileSync("src/modules/notifications/notification.types.js","utf8").includes("COMMUNITY_JOIN_REQUEST_RECEIVED"),
  swagger:fs.readFileSync("today-apis.bundle.yaml","utf8").includes("/chat/conversations/{conversationId}/presence")
};
console.log(checks);
if(!Object.values(checks).every(Boolean))process.exitCode=1;
' &&
docker exec -i artictern-uat-postgres \
  psql -X -v ON_ERROR_STOP=1 -P pager=off -U admin -d artictern_uat <<'SQL'
BEGIN READ ONLY;
SELECT to_regclass('notification.comment_alert_windows') AS comment_windows_110,
       to_regclass('chat.notification_presence') AS presence_110;
SELECT count(*) AS pending_realtime FROM notification.event_outbox WHERE completed_at IS NULL;
SELECT failure_code, count(*) AS jobs FROM notification.push_outbox
WHERE created_at>now()-INTERVAL '30 minutes' GROUP BY failure_code;
SELECT failure_code, count(*) AS jobs FROM chat.push_outbox
WHERE created_at>now()-INTERVAL '30 minutes' GROUP BY failure_code;
COMMIT;
SQL
```

Inspect backend logs locally for CHAT_OUTBOX_FAILED, NOTIFICATION_PUSH_FAILED or database errors. Do not share raw credentials/device tokens. Health/file checks are not phone delivery verification.

## 7. Acceptance with updated frontend

Use labelled disposable UAT data and valid device registrations. Test comment/delete/re-comment within five minutes; invitation acceptance and request retry; membership action copy; invitation accept/reject navigation; owner/admin private join-request alert; DM/community inbox and push navigation; visible conversation heartbeat and TTL; manual PLACE approve/reject; settings off separately for CHAT/GROUPS/VERIFICATION/EXPLORE. Check another account cannot set presence or use a notification to bypass access. Test preferences changed after enqueue. Retained history is intentional. Already accepted/in-flight FCM deliveries cannot be recalled.

The frontend must use navigationScreen/navigation.params, not actorId, and send the foreground heartbeat every 15 seconds with leave/background active=false. No frontend implementation is included in this backend release. Device behavior remains unverified until this acceptance pass.

## Application rollback

Use the saved directory if reconnecting the shell. Keep migration 110 and queued data intact; do not restore the whole database over newer user writes.

```sh
sudo docker image tag \
  "$(cat "$NOTIFY_110_BACKUP_DIR/image.before.txt")" \
  "$(cat "$NOTIFY_110_BACKUP_DIR/image-ref.before.txt")" &&
sudo docker compose -f docker-compose.uat.yml \
  up -d --no-deps --no-build --force-recreate backend &&
curl -fsS --retry 8 --retry-connrefused --retry-delay 2 --max-time 20 \
  'https://apitest.artictern.com/api/v1/health' | python3 -m json.tool
```

This restores the old image, not the checkout. Do not rebuild the new checkout during rollback. No Compose/.env edit or relay rollout is part of deployment.
