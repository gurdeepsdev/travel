# UAT Google sign-in release — configuration pending

Run on the UAT VPS, one block at a time. No migration, Google configuration,
relay deployment, dashboard deployment or changes to existing OTP configuration.
Use the exact merge commit supplied with the release, not moving origin/main.
Preserve the locally modified compose file, existing backups and MinIO container.

## 1. Read-only preflight

```bash
cd /opt/artictern/backend-testing/travel &&
sudo git log -1 --oneline &&
sudo git status --short &&
docker inspect artictern-uat-backend --format 'Status={{.State.Status}} Restarting={{.State.Restarting}} Image={{.Image}}' &&
docker exec artictern-uat-backend node -e '
const pending=!process.env.GOOGLE_SIGN_IN_CLIENT_IDS?.trim();
console.log({googleConfigurationPending:pending});
if(!pending)process.exitCode=1;'
```

Expected previous release fd9f1f2, running backend, Google configuration pending.
Stop if Google is configured or the server has unreviewed newer commits.

## 2. Preserve rollback details and running image

```bash
GOOGLE_BACKUP_DIR="$(mktemp -d /var/tmp/artictern-google-sign-in.XXXXXX)" &&
chmod 700 "$GOOGLE_BACKUP_DIR" &&
sudo cp -p .env.uat "$GOOGLE_BACKUP_DIR/env.uat.before" &&
sudo cp -p docker-compose.uat.yml "$GOOGLE_BACKUP_DIR/compose.uat.before.yml" &&
sudo git rev-parse HEAD > "$GOOGLE_BACKUP_DIR/commit.before.txt" &&
docker inspect artictern-uat-backend --format '{{.Image}}' > "$GOOGLE_BACKUP_DIR/image.before.txt" &&
GOOGLE_ROLLBACK_TAG="travel-backend:before-google-$(date -u +%Y%m%dT%H%M%SZ)" &&
sudo docker image tag "$(cat "$GOOGLE_BACKUP_DIR/image.before.txt")" "$GOOGLE_ROLLBACK_TAG" &&
printf '%s\n' "$GOOGLE_ROLLBACK_TAG" > "$GOOGLE_BACKUP_DIR/image-tag.before.txt" &&
sudo chmod 600 "$GOOGLE_BACKUP_DIR/"* &&
printf 'Rollback saved: %s\n' "$GOOGLE_BACKUP_DIR"
```

No database migration is included and the disabled endpoint performs no DB writes.

## 3. Fetch and fast-forward only to the approved release

```bash
GOOGLE_RELEASE_COMMIT='<FULL_MERGED_COMMIT_FROM_RELEASE_MESSAGE>' &&
sudo git fetch origin main &&
sudo git merge --ff-only "$GOOGLE_RELEASE_COMMIT" &&
sudo git log -1 --oneline &&
sudo git status --short
```

Do not stash, reset or overwrite the local compose change. Stop on conflicts.

## 4. Build the backend only

```bash
sudo docker compose -f docker-compose.uat.yml build backend
```

## 5. Recreate the backend only and check health

```bash
sudo docker compose -f docker-compose.uat.yml up -d --no-deps --force-recreate backend &&
curl -fsS --retry 8 --retry-connrefused --retry-delay 2 --max-time 20 \
  'https://apitest.artictern.com/api/v1/health' | python3 -m json.tool
```

Do not use --remove-orphans. Do not restart Postgres, Redis or the relay.

## 6. Verify pending configuration and disabled endpoint

```bash
docker inspect artictern-uat-backend --format 'Status={{.State.Status}} Restarting={{.State.Restarting}} Image={{.Image}}' &&
docker exec artictern-uat-backend node -e '
const pending=!process.env.GOOGLE_SIGN_IN_CLIENT_IDS?.trim();
console.log({googleConfigurationPending:pending});
if(!pending)process.exitCode=1;' &&
curl -sS --max-time 20 -w '\nHTTP status: %{http_code}\n' \
  -H 'Content-Type: application/json' \
  --data '{"idToken":"configuration-pending-probe"}' \
  'https://apitest.artictern.com/api/v1/auth/google'
```

Expected HTTP 503 and AUTH.GOOGLE_UNAVAILABLE, never app tokens. This probe does
not call Google or create a user/session. Public Swagger at /api/v1/docs/ must
include POST /auth/google. Existing users should continue normal OTP/session flows;
do not send unsolicited OTPs to live users as a deployment smoke test.

## Rollback only if needed

Re-use the saved backup path from step 2. Restore the previous image tag to the
compose backend image name (currently travel-backend); verify that name first with
`sudo docker compose -f docker-compose.uat.yml config --images`. Then:

```bash
sudo docker image tag "$(cat "$GOOGLE_BACKUP_DIR/image-tag.before.txt")" travel-backend:latest &&
sudo docker compose -f docker-compose.uat.yml up -d --no-deps --no-build --force-recreate backend &&
curl -fsS --retry 8 --retry-connrefused --retry-delay 2 --max-time 20 \
  'https://apitest.artictern.com/api/v1/health'
```

This rolls back the running image without resetting the dirty checkout or changing
configuration/data. Retain backups and old images. Future builds use the checkout's
current revision; do not rebuild a rolled-back service without reviewing that revision.
