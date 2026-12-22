# UAT: pending app improvements, migrations107/108 and named push relay

Scope: app support tickets, Local Lingo score sharing, named/action-specific pushes and comment/reply producers, required community image guard, global-search Google city IDs. Dashboard deployment remains paused. No email/Twilio setup, new IAM grants, key rotation, push enablement or unrelated changes.

Run one numbered block at a time, on the named machine. Stop on unexpected output/errors and share only sanitized results. Replace APP_RELEASE_COMMIT with the full merged commit supplied in the release message, not a moving main reference. The commands below are instructions only; none have been executed against UAT by this release task.

## 1. UAT server — read-only preflight

```bash
cd /opt/artictern/backend-testing/travel &&
sudo git log -1 --oneline && sudo git status --short &&
docker inspect artictern-uat-backend --format 'Status={{.State.Status}} Restarting={{.State.Restarting}} Image={{.Image}}' &&
docker exec artictern-uat-postgres psql -P pager=off -U admin -d artictern_uat -c "SELECT
 to_regclass('users.account_moderation_restrictions') AS required_106,
 to_regclass('support.tickets') AS support_107,
 to_regclass('lingua.score_shares') AS score_shares_108;" &&
docker exec artictern-uat-backend node -e '
console.log({genericPushEnabled:process.env.NOTIFICATION_PUSH_ENABLED==="true",chatPushEnabled:process.env.CHAT_PUSH_ENABLED==="true",
 genericRelayConfigured:Boolean(process.env.NOTIFICATION_RELAY_URL),chatRelayOverrideConfigured:Boolean(process.env.CHAT_RELAY_URL),
 emailPending:!["PROFILE_EMAIL_OTP_PROVIDER","PROFILE_EMAIL_OTP_BASE_URL","PROFILE_EMAIL_OTP_API_KEY"].some(k=>process.env[k]?.trim()),
 phonePending:!["PROFILE_PHONE_OTP_PROVIDER","PROFILE_PHONE_TWILIO_ACCOUNT_SID","PROFILE_PHONE_TWILIO_AUTH_TOKEN","PROFILE_PHONE_TWILIO_VERIFY_SERVICE_SID"].some(k=>process.env[k]?.trim())});'
```

Expected previous release ba0dfec, migration106 present,107/108 absent. Preserve the modified docker-compose.uat.yml and existing backups. If tables already exist, do not blindly reapply. Record current push flags; do not change them. If chat uses a separate relay service, identify that service read-only and update that existing relay too before this backend; do not overwrite its configuration with the generic relay's configuration.

## 2. UAT server — validated rollback backup

```bash
cd /opt/artictern/backend-testing/travel &&
APP_107_108_BACKUP_DIR="$(mktemp -d /var/tmp/artictern-app-107-108.XXXXXX)" &&
chmod 700 "$APP_107_108_BACKUP_DIR" &&
docker exec artictern-uat-postgres pg_dump -U admin -d artictern_uat -Fc > "$APP_107_108_BACKUP_DIR/artictern_uat.dump" &&
test -s "$APP_107_108_BACKUP_DIR/artictern_uat.dump" &&
docker exec -i artictern-uat-postgres pg_restore --list < "$APP_107_108_BACKUP_DIR/artictern_uat.dump" > "$APP_107_108_BACKUP_DIR/restore-list.txt" &&
test -s "$APP_107_108_BACKUP_DIR/restore-list.txt" &&
sudo cp -p .env.uat "$APP_107_108_BACKUP_DIR/env.uat.before" &&
sudo cp -p docker-compose.uat.yml "$APP_107_108_BACKUP_DIR/compose.uat.before.yml" &&
sudo git rev-parse HEAD > "$APP_107_108_BACKUP_DIR/commit.before.txt" &&
docker inspect artictern-uat-backend --format '{{.Image}}' > "$APP_107_108_BACKUP_DIR/image.before.txt" &&
sudo chmod 600 "$APP_107_108_BACKUP_DIR/"* &&
printf 'Backup validated: %s\n' "$APP_107_108_BACKUP_DIR"
```

Listing the dump validates its table of contents, not a full restore rehearsal. Retain the old Docker image; do not prune images, remove volumes or remove the MinIO orphan.

## 3. Mac terminal — export the pinned relay source only

```bash
cd /Users/gurdeep/Documents/travel-platform &&
APP_RELEASE_COMMIT='<FULL_MERGED_COMMIT_FROM_RELEASE_MESSAGE>' &&
git fetch origin main &&
git cat-file -e "$APP_RELEASE_COMMIT^{commit}" &&
git archive --format=tar --output=/Users/gurdeep/Desktop/artictern-relay-app-improvements.tar \
 "$APP_RELEASE_COMMIT:infrastructure/notification-relay" &&
tar -tf /Users/gurdeep/Desktop/artictern-relay-app-improvements.tar
```

This includes no uncommitted files. Upload this tar using **Google Cloud Shell** Upload file, not AWS CloudShell. Existing relay code supports generic and CHAT payloads. Update relay first: older relays ignore named copy and may reject parentCommentId, causing terminal payload failures. The updated relay remains compatible with the old backend.

## 4. Google Cloud Shell — inspect existing service and preserve configuration

```bash
RELAY_PROJECT=artictern-7a286
RELAY_REGION=asia-south1
RELAY_SERVICE=artictern-notification-relay-uat
APP_RELEASE_COMMIT='<FULL_MERGED_COMMIT_FROM_RELEASE_MESSAGE>'
RELAY_SOURCE_ARCHIVE="$(realpath ./artictern-relay-app-improvements.tar)" &&
test -s "$RELAY_SOURCE_ARCHIVE" &&
RELAY_RELEASE_DIR="$(mktemp -d /tmp/relay-app-release.XXXXXX)" &&
chmod 700 "$RELAY_RELEASE_DIR" &&
gcloud auth list --filter=status:ACTIVE --format='value(account)' &&
gcloud run services describe "$RELAY_SERVICE" --project="$RELAY_PROJECT" --region="$RELAY_REGION" --format=json > "$RELAY_RELEASE_DIR/service.before.json" &&
chmod 600 "$RELAY_RELEASE_DIR/service.before.json" &&
jq -e '[.status.traffic[] | select((.percent // 0)>0)] | length==1 and .[0].percent==100' "$RELAY_RELEASE_DIR/service.before.json" &&
RELAY_OLD_REVISION="$(jq -r '.status.traffic[] | select((.percent // 0)==100) | .revisionName' "$RELAY_RELEASE_DIR/service.before.json")" &&
RELAY_OLD_IMAGE="$(jq -r '.spec.template.spec.containers[0].image' "$RELAY_RELEASE_DIR/service.before.json")" &&
printf 'Existing relay: %s\nRollback revision: %s\n' "$RELAY_SERVICE" "$RELAY_OLD_REVISION"
```

Defaults identify the previously used UAT service; confirm the existing service is the one configured by the backend. Stop if absent, unauthorized or using split traffic. Do not create a replacement service or modify IAM. Snapshot may contain sensitive runtime configuration: keep private; do not paste its contents. Preserve its secret bindings, attached service account, ingress/auth settings, scaling and resources.

## 5. Google Cloud Shell — build only that uploaded relay and create a no-traffic revision

```bash
mkdir "$RELAY_RELEASE_DIR/source" &&
tar -xf "$RELAY_SOURCE_ARCHIVE" -C "$RELAY_RELEASE_DIR/source" &&
test -s "$RELAY_RELEASE_DIR/source/server.js" &&
RELAY_IMAGE_BASE="${RELAY_OLD_IMAGE%@*}" &&
RELAY_IMAGE_BASE="${RELAY_IMAGE_BASE%:*}" &&
RELAY_NEW_IMAGE="${RELAY_IMAGE_BASE}:app-${APP_RELEASE_COMMIT:0:12}-$(date -u +%Y%m%dT%H%M%SZ)" &&
gcloud builds submit "$RELAY_RELEASE_DIR/source" --project="$RELAY_PROJECT" --tag="$RELAY_NEW_IMAGE" &&
RELAY_NEW_REVISION="$(gcloud run deploy "$RELAY_SERVICE" --project="$RELAY_PROJECT" --region="$RELAY_REGION" \
 --image="$RELAY_NEW_IMAGE" --no-traffic --quiet --format='value(status.latestCreatedRevisionName)')" &&
printf 'New no-traffic revision: %s\n' "$RELAY_NEW_REVISION"
```

No --set-env-vars, --set-secrets, service-account, unauthenticated/IAM or scaling flags are used. Stop on build/deploy permission failure; do not grant unrelated permissions.

## 6. Google Cloud Shell — verify configuration, then switch UAT relay traffic

```bash
gcloud run revisions describe "$RELAY_NEW_REVISION" --project="$RELAY_PROJECT" --region="$RELAY_REGION" --format=json \
 | jq -e 'any(.status.conditions[]; .type=="Ready" and .status=="True")' &&
gcloud run services describe "$RELAY_SERVICE" --project="$RELAY_PROJECT" --region="$RELAY_REGION" --format=json > "$RELAY_RELEASE_DIR/service.after.json" &&
chmod 600 "$RELAY_RELEASE_DIR/service.after.json" &&
jq -e -n --slurpfile a "$RELAY_RELEASE_DIR/service.before.json" --slurpfile b "$RELAY_RELEASE_DIR/service.after.json" \
 '($a[0].spec.template.spec.serviceAccountName==$b[0].spec.template.spec.serviceAccountName) and
  ($a[0].spec.template.spec.containers[0].env==$b[0].spec.template.spec.containers[0].env) and
  ($a[0].spec.template.spec.containers[0].resources==$b[0].spec.template.spec.containers[0].resources)' &&
gcloud run services update-traffic "$RELAY_SERVICE" --project="$RELAY_PROJECT" --region="$RELAY_REGION" --to-revisions="$RELAY_NEW_REVISION=100" &&
RELAY_SERVICE_URL="$(gcloud run services describe "$RELAY_SERVICE" --project="$RELAY_PROJECT" --region="$RELAY_REGION" --format='value(status.url)')" &&
curl -sS --max-time 20 -o /dev/null -w 'Unsigned relay HTTP status: %{http_code}\n' \
 -H 'Content-Type: application/json' --data '{}' "$RELAY_SERVICE_URL/send"
```

Require all comparison/readiness checks true. The unsigned probe should return401 from the relay and sends no notification.403 may indicate unchanged Cloud Run invocation policy; investigate without changing IAM. Neither result proves real FCM/device delivery. Preserve the previous revision for rollback.

## 7. UAT server — fetch exact backend release and build, without restart

```bash
cd /opt/artictern/backend-testing/travel &&
APP_RELEASE_COMMIT='<FULL_MERGED_COMMIT_FROM_RELEASE_MESSAGE>' &&
sudo git fetch origin main &&
sudo git merge --ff-only "$APP_RELEASE_COMMIT" &&
sudo git log -1 --oneline && sudo git status --short &&
ls -l backend/src/database/migrations/107_app_support_tickets.sql backend/src/database/migrations/108_lingua_score_shares.sql &&
sudo docker compose -f docker-compose.uat.yml build backend
```

Do not stash/reset/overwrite local Compose edits. Build installs font-dejavu alongside existing ffmpeg for score PNG text. Existing signing keys, push flags, email/Twilio placeholders and CORS remain untouched. Local Lingo public origin defaults to https://apitest.artictern.com; no UAT env edit is needed unless an existing LINGUA_SCORE_SHARE_ORIGIN value conflicts. Do not copy production origins or new credentials.

## 8. UAT server — migrations107 then108

```bash
cd /opt/artictern/backend-testing/travel &&
docker exec -i -e PGOPTIONS='-c lock_timeout=10s -c statement_timeout=120s' artictern-uat-postgres \
 psql -v ON_ERROR_STOP=1 -U admin -d artictern_uat < backend/src/database/migrations/107_app_support_tickets.sql &&
docker exec -i -e PGOPTIONS='-c lock_timeout=10s -c statement_timeout=120s' artictern-uat-postgres \
 psql -v ON_ERROR_STOP=1 -U admin -d artictern_uat < backend/src/database/migrations/108_lingua_score_shares.sql
```

Both must COMMIT. These create support/share/audit tables and indexes only: no tickets/shares seeded, scores changed, notifications sent or grants added. If either fails, stop before restart; do not drop tables or restore over the live database blindly.

## 9. UAT server — recreate backend only and verify

```bash
cd /opt/artictern/backend-testing/travel &&
sudo docker compose -f docker-compose.uat.yml up -d --no-deps --force-recreate backend &&
curl -fsS --retry 8 --retry-connrefused --retry-delay 2 --max-time 20 \
 'https://apitest.artictern.com/api/v1/health' | python3 -m json.tool &&
docker inspect artictern-uat-backend --format 'Status={{.State.Status}} Restarting={{.State.Restarting}} Image={{.Image}}' &&
docker exec artictern-uat-postgres psql -P pager=off -U admin -d artictern_uat -c "SELECT
 (SELECT count(*) FROM support.tickets) AS support_tickets,
 (SELECT count(*) FROM lingua.score_shares) AS score_shares;" &&
docker logs --since 2m artictern-uat-backend 2>&1 | tail -n 40
```

Repeat step1's configuration booleans; push flags and pending email/phone settings must match the recorded preflight. Leave other containers/MinIO untouched.

## 10. UAT server — read-only Swagger verification

```bash
curl -fsS --max-time 30 'https://apitest.artictern.com/api/v1/docs/openapi.yaml' \
 | docker exec -i artictern-uat-backend node --input-type=module -e '
import yaml from "js-yaml";
let text="";for await(const chunk of process.stdin)text+=chunk;
const doc=yaml.load(text);
const expected={"/support/tickets":["get","post"],"/support/tickets/{ticketId}":["get"],
 "/support/tickets/{ticketId}/replies":["post"],"/lingua/attempts/{attemptId}/share":["post","delete"],
 "/lingua/score-shares/{token}":["get"],"/lingua/score-shares/{token}/card.png":["get"]};
for(const [path,methods]of Object.entries(expected))for(const method of methods){if(!doc.paths[path]?.[method])throw Error("Missing "+method+" "+path);console.log(method.toUpperCase(),path);}
if(!doc.components.schemas.SearchCity.properties.googleCityPlaceId)throw Error("Missing city Google ID");
if(!doc.components.schemas.SearchPlace.properties.city.properties.googleCityPlaceId)throw Error("Missing parent-city Google ID");
console.log("Google city identifier contracts present");'
```

Do not create live tickets, publish public scores, post comments or send device pushes merely to check deployment. First verify authenticated read-only search/support using an authorized app session. New community creation requires image; updates still allow metadata-only changes. Real-device push/tap checks and share publication need controlled user-approved fixtures. Backend provides notification title/body and navigation IDs; frontend must render/route them and handle denied/deleted targets. Native WhatsApp/Instagram posting and OS link association are not validated by health/Swagger/FCM acceptance.

## Rollback only if needed, after verifying exact targets

UAT backend first (same shell/validated backup path; confirm images still exist):

```bash
APP_OLD_IMAGE="$(sudo head -n 1 "$APP_107_108_BACKUP_DIR/image.before.txt")" &&
sudo docker image inspect "$APP_OLD_IMAGE" --format '{{.Id}}' &&
sudo docker image tag "$APP_OLD_IMAGE" travel-backend &&
sudo docker compose -f /opt/artictern/backend-testing/travel/docker-compose.uat.yml \
 up -d --no-deps --no-build --force-recreate backend
```

Keep additive107/108 tables/data/audit intact. This does not restore a database or drop new user data. Existing .env/Compose were not modified by these steps. Verify health. Do not rebuild the new checked-out code during rollback.

Then, if the relay also needs rollback, Google Cloud Shell:

```bash
gcloud run services update-traffic "$RELAY_SERVICE" --project="$RELAY_PROJECT" --region="$RELAY_REGION" --to-revisions="$RELAY_OLD_REVISION=100"
```

Do not put the old relay in front of the new backend first: old metadata validation may reject reply pushes. Retain queues, revisions, backups and original flags; no automatic data deletion or provider/IAM changes.
