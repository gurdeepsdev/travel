# UAT relay-only release: Expense Dashboard navigation

Scope: accept canonical Expense Dashboard URLs and UUID settlementId metadata.
Only four relay files change: server.js, expense-navigation.test.js, README.md and
this runbook. No backend/DB changes, migrations, expense writes, device registration,
queue replay, IAM, service account, secret, environment or push-flag changes.
Existing chat/general formats, HMAC, FCM error handling and accounting stay unchanged.

Run one step at a time in the same **gcloud-enabled deployment terminal** (Mac or
Cloud Shell), using a checkout of this repository. This is **not a VPS Docker
deployment**. Do not run the README's first-time provisioning commands, enable APIs,
create service accounts/secrets, change push flags, or restart the VPS backend.
Stop on any failure. If gcloud/access is missing, request the existing authorized
deployment environment; do not grant new roles or weaken policy.

## 1. Read-only account/service preflight

```sh
RELAY_EXPENSE_PROJECT='artictern-7a286' &&
RELAY_EXPENSE_REGION='asia-south1' &&
RELAY_EXPENSE_SERVICE='artictern-notification-relay-uat' &&
gcloud --version &&
gcloud auth list --filter=status:ACTIVE --format='value(account)' &&
gcloud config get-value project &&
gcloud run services describe "$RELAY_EXPENSE_SERVICE" \
  --project="$RELAY_EXPENSE_PROJECT" --region="$RELAY_EXPENSE_REGION" \
  --format='yaml(metadata.name,status.url,status.latestReadyRevisionName,status.traffic,spec.template.spec.serviceAccountName)'
```

Confirm the approved account, project, region, service URL and runtime service
account before continuing. Every mutation below pins project/region explicitly.

## 2. Private service/revision/IAM rollback backups

These files can contain sensitive configuration; do not paste their contents.
No database backup is needed for a relay-only image change.

```sh
umask 077 &&
RELAY_EXPENSE_BACKUP_DIR="$(mktemp -d /tmp/artictern-relay-expense.XXXXXX)" &&
chmod 700 "$RELAY_EXPENSE_BACKUP_DIR" &&
gcloud run services describe "$RELAY_EXPENSE_SERVICE" \
  --project="$RELAY_EXPENSE_PROJECT" --region="$RELAY_EXPENSE_REGION" \
  --format=json > "$RELAY_EXPENSE_BACKUP_DIR/service.before.json" &&
gcloud run services get-iam-policy "$RELAY_EXPENSE_SERVICE" \
  --project="$RELAY_EXPENSE_PROJECT" --region="$RELAY_EXPENSE_REGION" \
  --format=json > "$RELAY_EXPENSE_BACKUP_DIR/iam.before.json" &&
RELAY_EXPENSE_OLD_REVISION="$(node -e '
const fs=require("node:fs"),assert=require("node:assert/strict");
const doc=JSON.parse(fs.readFileSync(process.argv[1],"utf8"));
const serving=doc.status.traffic.filter(t=>t.percent>0);
assert.equal(serving.length,1,"Existing split traffic: stop and review before deployment");
assert.equal(serving[0].percent,100);
assert(serving[0].revisionName);
process.stdout.write(serving[0].revisionName);
' "$RELAY_EXPENSE_BACKUP_DIR/service.before.json")" &&
printf '%s\n' "$RELAY_EXPENSE_OLD_REVISION" \
  > "$RELAY_EXPENSE_BACKUP_DIR/revision.before.txt" &&
gcloud run revisions describe "$RELAY_EXPENSE_OLD_REVISION" \
  --project="$RELAY_EXPENSE_PROJECT" --region="$RELAY_EXPENSE_REGION" \
  --format=json > "$RELAY_EXPENSE_BACKUP_DIR/revision.before.json" &&
printf 'Rollback backup: %s\nPrevious revision: %s\n' \
  "$RELAY_EXPENSE_BACKUP_DIR" "$RELAY_EXPENSE_OLD_REVISION"
```

If traffic is already split, stop rather than replacing an intentional allocation.
Retain this backup directory and old immutable revision until acceptance completes.

## 3. Export only the pinned release source

In the repository checkout, replace the placeholder with the exact merge SHA in
the release message. Do not merge/reset/stash a dirty deployment checkout.

```sh
RELAY_EXPENSE_RELEASE_COMMIT='<approved merge SHA>' &&
git fetch origin main &&
git merge-base --is-ancestor "$RELAY_EXPENSE_RELEASE_COMMIT" origin/main &&
git diff --stat f113334c95beafeae5a22a37efdeaf8c48b873e4 \
  "$RELAY_EXPENSE_RELEASE_COMMIT" &&
git diff --exit-code f113334c95beafeae5a22a37efdeaf8c48b873e4 \
  "$RELAY_EXPENSE_RELEASE_COMMIT" -- backend docker-compose.uat.yml &&
mkdir "$RELAY_EXPENSE_BACKUP_DIR/source" &&
(set -o pipefail
 git archive "$RELAY_EXPENSE_RELEASE_COMMIT" infrastructure/notification-relay |
 tar -x -C "$RELAY_EXPENSE_BACKUP_DIR/source") &&
RELAY_EXPENSE_SOURCE="$RELAY_EXPENSE_BACKUP_DIR/source/infrastructure/notification-relay" &&
test -s "$RELAY_EXPENSE_SOURCE/Dockerfile" &&
test -s "$RELAY_EXPENSE_SOURCE/package-lock.json" &&
node --check "$RELAY_EXPENSE_SOURCE/server.js"
```

Expected scope: exactly the four relay files above. The Dockerfile/package locks
are unchanged and build only server.js plus runtime dependencies; repository test
imports are not copied into the running image. Source export excludes local dirty
files, credentials and node_modules. No local backend changes are uploaded.

## 4. Build a tagged candidate with no serving traffic

Existing environment variables, Secret Manager references, runtime service account,
ingress, IAM, CPU/memory, concurrency and scaling must be retained. Deliberately do
not pass any set/clear env, secrets, service-account, invoker-policy or resource flags.
This command builds/deploys a candidate but does not switch normal service traffic.

```sh
RELAY_EXPENSE_TAG="expense-nav-$(printf '%.8s' "$RELAY_EXPENSE_RELEASE_COMMIT")" &&
node -e '
const fs=require("node:fs"),assert=require("node:assert/strict");
const doc=JSON.parse(fs.readFileSync(process.argv[1],"utf8"));
assert(!doc.status.traffic.some(t=>t.tag===process.argv[2]),"Candidate tag already exists: stop and inspect");
' "$RELAY_EXPENSE_BACKUP_DIR/service.before.json" "$RELAY_EXPENSE_TAG" &&
gcloud run deploy "$RELAY_EXPENSE_SERVICE" \
  --project="$RELAY_EXPENSE_PROJECT" --region="$RELAY_EXPENSE_REGION" \
  --source="$RELAY_EXPENSE_SOURCE" \
  --no-traffic --tag="$RELAY_EXPENSE_TAG" &&
gcloud run services describe "$RELAY_EXPENSE_SERVICE" \
  --project="$RELAY_EXPENSE_PROJECT" --region="$RELAY_EXPENSE_REGION" \
  --format=json > "$RELAY_EXPENSE_BACKUP_DIR/service.candidate.json" &&
gcloud run services get-iam-policy "$RELAY_EXPENSE_SERVICE" \
  --project="$RELAY_EXPENSE_PROJECT" --region="$RELAY_EXPENSE_REGION" \
  --format=json > "$RELAY_EXPENSE_BACKUP_DIR/iam.candidate.json"
```

## 5. Verify configuration and candidate authentication boundary

This compares config privately and prints no environment values or credentials.
An unexpected default/config difference stops promotion for review.

```sh
node - "$RELAY_EXPENSE_BACKUP_DIR" "$RELAY_EXPENSE_TAG" <<'JS'
const fs=require('node:fs'),assert=require('node:assert/strict');
const [dir,tag]=process.argv.slice(2);
const read=name=>JSON.parse(fs.readFileSync(`${dir}/${name}.json`,'utf8'));
const before=read('service.before'),after=read('service.candidate');
const runtime=doc=>{
  const spec=structuredClone(doc.spec.template.spec);
  for(const container of spec.containers)delete container.image;
  return spec;
};
assert.deepEqual(runtime(after),runtime(before),'Runtime/service account/env/secrets/resources changed');
for(const key of ['run.googleapis.com/ingress','run.googleapis.com/invoker-iam-disabled','run.googleapis.com/default-url-disabled','run.googleapis.com/minScale','run.googleapis.com/maxScale','run.googleapis.com/scalingMode']){
  assert.equal(after.metadata.annotations?.[key],before.metadata.annotations?.[key],`Service setting changed: ${key}`);
}
for(const key of ['autoscaling.knative.dev/minScale','autoscaling.knative.dev/maxScale','run.googleapis.com/cpu-throttling','run.googleapis.com/startup-cpu-boost','run.googleapis.com/execution-environment','run.googleapis.com/vpc-access-connector','run.googleapis.com/vpc-access-egress','run.googleapis.com/network-interfaces']){
  assert.equal(after.spec.template.metadata.annotations?.[key],before.spec.template.metadata.annotations?.[key],`Revision setting changed: ${key}`);
}
assert.deepEqual(read('iam.candidate'),read('iam.before'),'IAM policy changed');
const serving=after.status.traffic.filter(t=>t.percent>0);
const old=fs.readFileSync(`${dir}/revision.before.txt`,'utf8').trim();
assert.equal(serving.length,1);assert.equal(serving[0].revisionName,old);assert.equal(serving[0].percent,100);
const candidate=after.status.traffic.find(t=>t.tag===tag);
assert(candidate?.revisionName&&candidate.url&&candidate.revisionName!==old);
assert(!candidate.percent);
assert.equal(new URL(candidate.url).protocol,'https:');
fs.writeFileSync(`${dir}/revision.candidate.txt`,candidate.revisionName+'\n',{mode:0o600});
fs.writeFileSync(`${dir}/url.candidate.txt`,candidate.url+'\n',{mode:0o600});
console.log({configurationUnchanged:true,iamUnchanged:true,oldTrafficRetained:true,candidateRevision:candidate.revisionName});
JS
```

Only after all checks pass:

```sh
RELAY_EXPENSE_CANDIDATE_URL="$(cat "$RELAY_EXPENSE_BACKUP_DIR/url.candidate.txt")" &&
RELAY_EXPENSE_PROBE_STATUS="$(curl -sS --connect-timeout 10 --max-time 20 \
  -o /dev/null -w '%{http_code}' -X POST \
  "$RELAY_EXPENSE_CANDIDATE_URL/send")" &&
printf 'Unsigned candidate POST status: %s\n' "$RELAY_EXPENSE_PROBE_STATUS" &&
test "$RELAY_EXPENSE_PROBE_STATUS" = 401
```

Expected 401 confirms the existing relay HMAC check for this public UAT service;
403 indicates platform access restrictions, not a reason to change IAM/ingress.
Neither this probe nor local tests proves FCM or phone delivery.

## 6. Promote the verified candidate; no backend restart

```sh
RELAY_EXPENSE_NEW_REVISION="$(cat "$RELAY_EXPENSE_BACKUP_DIR/revision.candidate.txt")" &&
gcloud run services update-traffic "$RELAY_EXPENSE_SERVICE" \
  --project="$RELAY_EXPENSE_PROJECT" --region="$RELAY_EXPENSE_REGION" \
  --to-revisions="$RELAY_EXPENSE_NEW_REVISION=100" &&
gcloud run services describe "$RELAY_EXPENSE_SERVICE" \
  --project="$RELAY_EXPENSE_PROJECT" --region="$RELAY_EXPENSE_REGION" \
  --format='yaml(status.url,status.latestReadyRevisionName,status.traffic)'
```

Verify the candidate now serves 100% and the configured relay service URL remains
unchanged. Existing push flags and queues stay as they are. Use normal authorized
fresh test pushes and read-only outbox checks for acceptance, including legacy
chat/general navigation and Expense Dashboard taps. Any additional expense action
or replay of terminal failed jobs requires separate approval: do not reset job
298/299 or create duplicate notification rows as part of deployment. Missing FCM
registration on Gurdeep's phone is a separate app registration issue.

After acceptance, remove only this release's temporary tag:

```sh
gcloud run services update-traffic "$RELAY_EXPENSE_SERVICE" \
  --project="$RELAY_EXPENSE_PROJECT" --region="$RELAY_EXPENSE_REGION" \
  --remove-tags="$RELAY_EXPENSE_TAG"
```

## Rollback: route back to the saved revision

No backend/configuration/DB restoration is required. Keep the candidate revision
for investigation; do not replay jobs or delete records during rollback.

```sh
RELAY_EXPENSE_OLD_REVISION="$(cat "$RELAY_EXPENSE_BACKUP_DIR/revision.before.txt")" &&
gcloud run services update-traffic "$RELAY_EXPENSE_SERVICE" \
  --project="$RELAY_EXPENSE_PROJECT" --region="$RELAY_EXPENSE_REGION" \
  --to-revisions="$RELAY_EXPENSE_OLD_REVISION=100" &&
gcloud run services describe "$RELAY_EXPENSE_SERVICE" \
  --project="$RELAY_EXPENSE_PROJECT" --region="$RELAY_EXPENSE_REGION" \
  --format='yaml(status.url,status.traffic)'
```

Optionally remove only the candidate tag using the preceding remove-tags command.
Do not restore the whole service JSON or IAM snapshot over concurrent changes.

References: [gcloud deploy](https://docs.cloud.google.com/sdk/gcloud/reference/run/deploy),
[traffic/rollback](https://docs.cloud.google.com/sdk/gcloud/reference/run/services/update-traffic),
[tagged candidates](https://docs.cloud.google.com/run/docs/rollouts-rollbacks-traffic-migration).
