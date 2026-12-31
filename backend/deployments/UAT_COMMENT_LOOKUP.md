# UAT: comment-author liked list and targeted comment lookup

Scope: allow comment authors and post owners to list comment likers, and add authenticated `GET /comments/{commentId}` for pagination-independent comment/reply lookup. Existing post visibility, accepted connections, bidirectional blocks, liker filtering, counts and response fields stay unchanged except the new lookup's `canViewLikes`. No migration, environment/Compose/provider/relay update or frontend code is included. See [frontend contract](../src/modules/posts/COMMENT_LOOKUP.md).

Run on the UAT VPS, in one shell, one step at a time. Stop on failure. Preserve local Compose modifications and unrelated backups. Do not use git reset/clean, Compose down, or --remove-orphans.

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
    'auth.users','users.profiles','users.connections','users.connection_requests',
    'users.blocked_users','media.assets','explore.posts','explore.comments','explore.comment_likes'
  ]) AS required(name)
  WHERE to_regclass(name) IS NULL;
  IF missing IS NOT NULL THEN RAISE EXCEPTION 'Missing tables: %', missing; END IF;
  RAISE NOTICE 'Required tables verified; no migration needed.';
END $$;
COMMIT;
SQL
```

## 2. Database/configuration/image rollback backup

```sh
umask 077 &&
COMMENT_READ_BACKUP_DIR="$(mktemp -d /var/tmp/artictern-comment-read.XXXXXX)" &&
chmod 700 "$COMMENT_READ_BACKUP_DIR" &&
docker exec artictern-uat-postgres pg_dump -U admin -d artictern_uat -Fc \
  > "$COMMENT_READ_BACKUP_DIR/artictern_uat.dump" &&
test -s "$COMMENT_READ_BACKUP_DIR/artictern_uat.dump" &&
docker exec -i artictern-uat-postgres pg_restore --list \
  < "$COMMENT_READ_BACKUP_DIR/artictern_uat.dump" \
  > "$COMMENT_READ_BACKUP_DIR/restore-list.txt" &&
test -s "$COMMENT_READ_BACKUP_DIR/restore-list.txt" &&
sudo cp -p .env.uat "$COMMENT_READ_BACKUP_DIR/env.uat.before" &&
sudo cp -p docker-compose.uat.yml "$COMMENT_READ_BACKUP_DIR/compose.uat.before.yml" &&
sudo git rev-parse HEAD > "$COMMENT_READ_BACKUP_DIR/commit.before.txt" &&
docker inspect artictern-uat-backend --format '{{.Image}}' \
  > "$COMMENT_READ_BACKUP_DIR/image.before.txt" &&
docker inspect artictern-uat-backend --format '{{.Config.Image}}' \
  > "$COMMENT_READ_BACKUP_DIR/image-ref.before.txt" &&
COMMENT_READ_ROLLBACK_TAG="travel-backend:before-comment-read-$(date -u +%Y%m%dT%H%M%SZ)" &&
sudo docker image tag "$(cat "$COMMENT_READ_BACKUP_DIR/image.before.txt")" "$COMMENT_READ_ROLLBACK_TAG" &&
printf '%s\n' "$COMMENT_READ_ROLLBACK_TAG" > "$COMMENT_READ_BACKUP_DIR/image-tag.before.txt" &&
sudo chmod 600 "$COMMENT_READ_BACKUP_DIR/"* &&
printf 'Backup saved: %s\n' "$COMMENT_READ_BACKUP_DIR"
```

This checks a nonempty readable archive/index, not a full restore drill. Keep the printed directory. Do not paste .env, tokens or private comment text.

## 3. Fetch the pinned release and inspect scope

Use the exact approved merge SHA supplied with the release, not a future main tip.

```sh
COMMENT_READ_RELEASE_COMMIT='<approved merge SHA>' &&
sudo git fetch origin main &&
sudo git merge-base --is-ancestor "$COMMENT_READ_RELEASE_COMMIT" origin/main &&
sudo git diff --stat HEAD "$COMMENT_READ_RELEASE_COMMIT"
```

After scope review:

```sh
sudo git merge --ff-only "$COMMENT_READ_RELEASE_COMMIT" &&
sudo git log -1 --oneline &&
sudo git status --short &&
sudo docker compose -f docker-compose.uat.yml build backend
```

## 4. No migration; recreate only backend

```sh
sudo docker compose -f docker-compose.uat.yml \
  up -d --no-deps --no-build --force-recreate backend &&
curl -fsS --retry 8 --retry-connrefused --retry-delay 2 --max-time 20 \
  'https://apitest.artictern.com/api/v1/health' | python3 -m json.tool
```

## 5. Deployed checks

```sh
docker inspect artictern-uat-backend \
  --format 'Status={{.State.Status}} Restarting={{.State.Restarting}} Image={{.Image}}' &&
docker exec artictern-uat-backend node --input-type=module -e '
import fs from "node:fs";
const checks={
  lookupRepository:fs.existsSync("src/modules/posts/repositories/comment-read.repository.js"),
  lookupController:fs.readFileSync("src/modules/posts/controllers/post-comments.controller.js","utf8").includes("async getComment("),
  authorAccess:fs.readFileSync("src/modules/posts/repositories/comment-likes.repository.js","utf8").includes("OR comment.user_id = $2::uuid"),
  swagger:fs.readFileSync("today-apis.bundle.yaml","utf8").includes("operationId: getCommentById")
};
console.log(checks);
if(!Object.values(checks).every(Boolean))process.exitCode=1;
'
```

Unauthenticated probe (expect HTTP 401, not comment data):

```sh
curl -sS --max-time 20 -o /dev/null -w 'Targeted lookup unsigned HTTP status: %{http_code}\n' \
  'https://apitest.artictern.com/api/v1/comments/11111111-1111-4111-8111-111111111111'
```

## 6. Authorized acceptance

Use existing test accounts and a known disposable comment; do not print access tokens. Confirm comment author and post owner can list likers; unrelated viewer gets 404 even on a public post. Public viewers can fetch a visible target but get canViewLikes=false. On private posts, a comment author without an accepted connection gets 404. Check blocks in both directions, removed/deleted post/comment, reply lookup and a comment beyond the first comments page. Confirm liker filtering and pagination/count shape are unchanged. Requests must not change notification read state or counts.

Frontend must fetch the target comment ID from navigation metadata, open its returned postId, expand parentCommentId when permitted, and highlight the target. It must not endlessly paginate to locate it or route to the actor profile. Only show the liked-list action when canViewLikes=true; server still revalidates on each list request. Read notifications separately through the existing API. Health/route checks do not establish phone UI acceptance.

The new Swagger operation/schema is validated independently in all three specs and the posts spec bundles. Consolidated full-spec bundling has a pre-existing unrelated unresolved ValidationFailed response reference; it is intentionally not changed in this release.

## Application rollback

No schema change was made. Restore the saved image only; do not restore the full database over newer user writes.

```sh
sudo docker image tag \
  "$(cat "$COMMENT_READ_BACKUP_DIR/image.before.txt")" \
  "$(cat "$COMMENT_READ_BACKUP_DIR/image-ref.before.txt")" &&
sudo docker compose -f docker-compose.uat.yml \
  up -d --no-deps --no-build --force-recreate backend &&
curl -fsS --retry 8 --retry-connrefused --retry-delay 2 --max-time 20 \
  'https://apitest.artictern.com/api/v1/health' | python3 -m json.tool
```

This restores the old image, not the checkout; do not rebuild the new checkout during rollback. The frontend should safely handle an unavailable lookup route if the backend is rolled back.
