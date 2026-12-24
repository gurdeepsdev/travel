# UAT: Explore places parent Google city ID

Only adds nullable `data.places[i].city.googleCityPlaceId`, sourced from the actual
parent city's stored GOOGLE_PLACES mapping. Existing fields and image/ranking/query
behavior are retained. The shared Explore place mapper/schema also exposes this
additive field to city-place/feed consumers. No migration, data backfill, provider
call, environment, auth, OTP, Google login, FCM or dashboard changes.

Run each block on the UAT VPS and inspect output before proceeding. Use the exact
merged commit from the release message. Preserve local compose edits and backups.

## 1. Read-only preflight

```bash
cd /opt/artictern/backend-testing/travel &&
sudo git log -1 --oneline && sudo git status --short &&
docker inspect artictern-uat-backend --format 'Status={{.State.Status}} Restarting={{.State.Restarting}} Image={{.Image}}'
```

Expected previous release 84f42bf, running backend. Stop on an unexpected revision.

## 2. Save rollback configuration and image

```bash
umask 077 &&
EXPLORE_CITY_BACKUP_DIR="$(mktemp -d /var/tmp/artictern-explore-google-city.XXXXXX)" &&
chmod 700 "$EXPLORE_CITY_BACKUP_DIR" &&
sudo cp -p .env.uat "$EXPLORE_CITY_BACKUP_DIR/env.uat.before" &&
sudo cp -p docker-compose.uat.yml "$EXPLORE_CITY_BACKUP_DIR/compose.uat.before.yml" &&
sudo git rev-parse HEAD > "$EXPLORE_CITY_BACKUP_DIR/commit.before.txt" &&
docker inspect artictern-uat-backend --format '{{.Image}}' > "$EXPLORE_CITY_BACKUP_DIR/image.before.txt" &&
EXPLORE_CITY_ROLLBACK_TAG="travel-backend:before-explore-google-city-$(date -u +%Y%m%dT%H%M%SZ)" &&
sudo docker image tag "$(cat "$EXPLORE_CITY_BACKUP_DIR/image.before.txt")" "$EXPLORE_CITY_ROLLBACK_TAG" &&
printf '%s\n' "$EXPLORE_CITY_ROLLBACK_TAG" > "$EXPLORE_CITY_BACKUP_DIR/image-tag.before.txt" &&
sudo chmod 600 "$EXPLORE_CITY_BACKUP_DIR/"* &&
printf 'Rollback saved: %s\n' "$EXPLORE_CITY_BACKUP_DIR"
```

No DB backup is needed specifically for this read-only projection change; no DB
migration or data edit is part of this deployment. Keep routine backups unchanged.

## 3. Pull only the approved release

```bash
sudo git fetch origin main &&
sudo git merge --ff-only '<FULL_MERGED_COMMIT_FROM_RELEASE_MESSAGE>' &&
sudo git log -1 --oneline && sudo git status --short
```

Stop on conflicts; do not stash, reset or overwrite local changes.

## 4. Build and restart backend only (run separately)

```bash
sudo docker compose -f docker-compose.uat.yml build backend
```

After the build succeeds:

```bash
sudo docker compose -f docker-compose.uat.yml up -d --no-deps --force-recreate backend &&
curl -fsS --retry 8 --retry-connrefused --retry-delay 2 --max-time 20 \
  'https://apitest.artictern.com/api/v1/health' | python3 -m json.tool
```

Do not remove orphans, restart other services or edit any configuration.

## 5. Read-only response verification

```bash
curl -fsS --max-time 60 'https://apitest.artictern.com/api/v1/explore/places?limit=2' | python3 -c '
import json, sys
doc = json.load(sys.stdin)
assert doc.get("success") is True
places = doc["data"]["places"]
for place in places:
    city = place["city"]
    assert "googleCityPlaceId" in city, "Missing parent Google city ID field"
    assert city["googleCityPlaceId"] is None or isinstance(city["googleCityPlaceId"], str)
    print({"placeId": place["id"], "cityId": city["id"], "googleCityPlaceId": city["googleCityPlaceId"]})
print("Rows checked:", len(places))
if not places:
    print("Empty result: field presence still needs verification on a nonempty image-backed response.")
'
```

Null is valid if the parent city has a missing/blank/non-Google mapping. Do not use
the internal city UUID or attraction provider ID as a substitute. An empty result
does not verify the new field; inspect a known image-backed result before signoff.
Public app Swagger at /api/v1/docs/ documents the nullable nested field.

## Rollback only if needed

Confirm the backend compose image name using
`sudo docker compose -f docker-compose.uat.yml config --images`. For travel-backend:

```bash
sudo docker image tag "$(cat "$EXPLORE_CITY_BACKUP_DIR/image-tag.before.txt")" travel-backend:latest &&
sudo docker compose -f docker-compose.uat.yml up -d --no-deps --no-build --force-recreate backend &&
curl -fsS --retry 8 --retry-connrefused --retry-delay 2 --max-time 20 \
  'https://apitest.artictern.com/api/v1/health'
```

Image rollback does not reset the dirty checkout; review its revision before any
future rebuild. No DB restore is required for this projection-only change.
