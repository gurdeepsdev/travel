# UAT expired-session FCM registration cleanup

Run each block on the UAT VPS and inspect its result before continuing. No migration,
environment change, relay update or dashboard deployment. Access-token/refresh code
and active registrations are unchanged. Keep the modified local compose file and
MinIO orphan container.

On startup, this release deletes at most 200 expired-session registrations, then
repeats every minute. Existing foreign keys also delete those registrations' push
outbox rows (including completed history). It never deletes sessions, chat messages
or notification inbox records. Review candidate counts and save the DB backup first.

## 1. Read-only preflight

```bash
cd /opt/artictern/backend-testing/travel &&
sudo git log -1 --oneline && sudo git status --short &&
docker inspect artictern-uat-backend --format 'Status={{.State.Status}} Restarting={{.State.Restarting}} Image={{.Image}}' &&
docker exec artictern-uat-postgres psql -X -v ON_ERROR_STOP=1 -P pager=off -U admin -d artictern_uat -c "
SELECT count(*) FILTER (WHERE s.expires_at <= (clock_timestamp() AT TIME ZONE 'UTC')) AS expired_registrations,
       count(*) FILTER (WHERE s.expires_at > (clock_timestamp() AT TIME ZONE 'UTC')) AS active_session_registrations
FROM chat.push_devices d JOIN auth.sessions s ON s.id=d.session_id;"
```

Expected previous release 14af0df. Stop on an unexpected revision or backend state.

## 2. Back up database and rollback image/configuration

```bash
umask 077 &&
FCM_CLEANUP_BACKUP_DIR="$(mktemp -d /var/tmp/artictern-fcm-cleanup.XXXXXX)" &&
chmod 700 "$FCM_CLEANUP_BACKUP_DIR" &&
docker exec artictern-uat-postgres pg_dump -U admin -d artictern_uat -Fc > "$FCM_CLEANUP_BACKUP_DIR/artictern_uat.dump" &&
test -s "$FCM_CLEANUP_BACKUP_DIR/artictern_uat.dump" &&
docker exec -i artictern-uat-postgres pg_restore --list < "$FCM_CLEANUP_BACKUP_DIR/artictern_uat.dump" > "$FCM_CLEANUP_BACKUP_DIR/restore-list.txt" &&
test -s "$FCM_CLEANUP_BACKUP_DIR/restore-list.txt" &&
sudo cp -p .env.uat "$FCM_CLEANUP_BACKUP_DIR/env.uat.before" &&
sudo cp -p docker-compose.uat.yml "$FCM_CLEANUP_BACKUP_DIR/compose.uat.before.yml" &&
sudo git rev-parse HEAD > "$FCM_CLEANUP_BACKUP_DIR/commit.before.txt" &&
docker inspect artictern-uat-backend --format '{{.Image}}' > "$FCM_CLEANUP_BACKUP_DIR/image.before.txt" &&
FCM_CLEANUP_ROLLBACK_TAG="travel-backend:before-fcm-cleanup-$(date -u +%Y%m%dT%H%M%SZ)" &&
sudo docker image tag "$(cat "$FCM_CLEANUP_BACKUP_DIR/image.before.txt")" "$FCM_CLEANUP_ROLLBACK_TAG" &&
printf '%s\n' "$FCM_CLEANUP_ROLLBACK_TAG" > "$FCM_CLEANUP_BACKUP_DIR/image-tag.before.txt" &&
sudo chmod 600 "$FCM_CLEANUP_BACKUP_DIR/"* &&
printf 'Backup saved: %s\n' "$FCM_CLEANUP_BACKUP_DIR"
```

The dump contains credentials and private application data: keep it private. Listing
the archive validates its table of contents, not a full restore rehearsal.

## 3. Pull only the pinned approved release

```bash
sudo git fetch origin main &&
sudo git merge --ff-only '<FULL_MERGED_COMMIT_FROM_RELEASE_MESSAGE>' &&
sudo git log -1 --oneline && sudo git status --short
```

Do not reset/stash/overwrite local changes. Stop on conflicts.

## 4. Build backend only

```bash
sudo docker compose -f docker-compose.uat.yml build backend
```

## 5. Recreate backend only

```bash
sudo docker compose -f docker-compose.uat.yml up -d --no-deps --force-recreate backend &&
curl -fsS --retry 8 --retry-connrefused --retry-delay 2 --max-time 20 \
  'https://apitest.artictern.com/api/v1/health' | python3 -m json.tool
```

Do not use --remove-orphans or restart Postgres/Redis. No Google/email/Twilio config changes.

## 6. Read-only verification

```bash
docker inspect artictern-uat-backend --format 'Status={{.State.Status}} Restarting={{.State.Restarting}} Image={{.Image}}' &&
docker exec artictern-uat-postgres psql -X -v ON_ERROR_STOP=1 -P pager=off -U admin -d artictern_uat -c "
SELECT count(*) FILTER (WHERE s.expires_at <= (clock_timestamp() AT TIME ZONE 'UTC')) AS remaining_expired_registrations,
       count(*) FILTER (WHERE s.expires_at > (clock_timestamp() AT TIME ZONE 'UTC')) AS active_session_registrations
FROM chat.push_devices d JOIN auth.sessions s ON s.id=d.session_id;" &&
docker logs --since 5m artictern-uat-backend 2>&1 | rg 'Expired-session push registrations removed|PUSH_DEVICE_CLEANUP_FAILED' || true
```

If rg is unavailable on the server use grep -E with the same expression. A zero-candidate
pass is silent. More than 200 candidates drain over later minute cycles; lock contention
also defers rows. Counts can change due to legitimate logins, device registration, refresh
or expiry, so count differences alone are not evidence of unintended active-device deletion.
Do not force-expire live sessions or manufacture notifications to verify cleanup.

## Rollback only if needed

Verify the backend compose image name first using
`sudo docker compose -f docker-compose.uat.yml config --images`. For travel-backend:

```bash
sudo docker image tag "$(cat "$FCM_CLEANUP_BACKUP_DIR/image-tag.before.txt")" travel-backend:latest &&
sudo docker compose -f docker-compose.uat.yml up -d --no-deps --no-build --force-recreate backend &&
curl -fsS --retry 8 --retry-connrefused --retry-delay 2 --max-time 20 \
  'https://apitest.artictern.com/api/v1/health'
```

Image rollback stops future cleanup but does not recreate deleted registrations/outboxes.
Do not restore the full live DB automatically. Valid logged-in clients can register their
FCM token through the existing push-device API; targeted data recovery requires separately
reviewed restoration from the private backup. Preserve old images and backups.
