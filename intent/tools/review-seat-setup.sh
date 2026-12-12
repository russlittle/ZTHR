#!/usr/bin/env bash
# The adversarial review seat, set up once, from Cloud Shell, by the project's owner:
#
#   cd ~/ZTHR && git pull && bash intent/tools/review-seat-setup.sh
#
# What it creates in the project (zthr-ai unless ZTHR_PROJECT says otherwise), each only if it is not there already:
#
#   1. APIs enabled: aiplatform, cloudbuild, cloudkms, iam, storage.
#   2. Service account zthr-review-seat@<project>.iam.gserviceaccount.com, which the build runs as. Its roles, and no
#      others: roles/aiplatform.user and roles/logging.logWriter on the project; roles/cloudkms.signer and
#      roles/cloudkms.publicKeyViewer on the one key below; roles/storage.objectCreator (create only: no overwrite, no
#      delete) and roles/storage.objectViewer (to read earlier runs and provenance) on the review bucket.
#   3. Cloud KMS key ring zthr-review (global) and key review-seat: asymmetric signing, EC_SIGN_ED25519, software
#      protection. The private half never leaves KMS; only the service account above may sign with it.
#   4. The review bucket (gs://<project>-reviews unless ZTHR_REVIEW_BUCKET says otherwise), the seat's alone: uniform
#      access, public access prevention and object versioning. The seat can only create objects, never overwrite or
#      delete one, and every role on the bucket held by any member other than the seat's two and the project's owners
#      and viewers is removed, so no other service account can write to it. The project's owners can still delete:
#      nothing here is permanent by default, so a bad record can be cleaned out. A retention policy is added only when
#      ZTHR_REVIEW_RETENTION names a period, and LOCKED only when ZTHR_REVIEW_LOCK=yes as well. A locked policy cannot
#      be removed or shortened, and no object can be deleted until it is that old: choose it only once the records are
#      ones you want kept for that long.
#   5. Cloud Build trigger zthr-review-seat: every pull request into main (an outside contributor's waits for an owner's
#      /gcbrun comment), running as the service account above, its steps inline from
#      intent/tools/review-seat.cloudbuild.yaml as that file stands now, with the build log sent to the GitHub check.
#      If the trigger exists, it is updated to the same settings and the current steps.
#
# Then it calls the pinned model once, as you, to show the project can reach it (one short request, a fraction of a
# cent), and prints the seat's public key. The last steps are yours and are not done here: control/ is changed only
# by a person, so add the printed key to control/people.json as reviewers["review-seat"], and the key that signs
# provenance statements as provenance["agent-ledger"], in a signed commit. Until both are listed at the base, no
# adversarial review counts: the judge reads it as NOT RUN.
#
# Optional: ZTHR_PROJECT, ZTHR_REVIEW_BUCKET, ZTHR_REVIEW_RETENTION, ZTHR_REVIEW_LOCK; ZTHR_REPOSITORY (a 2nd-gen repository resource)
# and ZTHR_REGION if the GitHub connection is 2nd gen rather than the Cloud Build GitHub App. Safe to run again.
set -euo pipefail
cd "$(dirname "$0")/../.."

PROJECT="${ZTHR_PROJECT:-zthr-ai}"
BUCKET="${ZTHR_REVIEW_BUCKET:-gs://$PROJECT-reviews}"
# No retention policy unless one is asked for, and no lock unless that is asked for too: a lock cannot be undone.
RETENTION="${ZTHR_REVIEW_RETENTION:-}"
LOCK="${ZTHR_REVIEW_LOCK:-no}"
if [ "$LOCK" = yes ] && [ -z "$RETENTION" ]; then echo "ZTHR_REVIEW_LOCK=yes needs ZTHR_REVIEW_RETENTION (for example P1Y): there is no policy to lock." >&2; exit 1; fi
SA_NAME=zthr-review-seat
SA="$SA_NAME@$PROJECT.iam.gserviceaccount.com"
KEYRING=zthr-review
KEY=review-seat
KMS_LOC=global
TRIGGER=zthr-review-seat
CONFIG=intent/tools/review-seat.cloudbuild.yaml
# The seat's pinned model, as intent/src/governance/review-seat.ts pins it (a test holds the two equal).
MODEL=deepseek-ai/deepseek-v4.1-flash-maas
# The alternate seat, read only when the primary's family built the change or the primary is not reached.
ALT_MODEL=muse-ember-1.1

say() { printf '\n== %s\n' "$*"; }
# Node 22.18 or later reads the seat's TypeScript as it is.
for f in /usr/local/nvm/nvm.sh "$HOME/.nvm/nvm.sh"; do [ -s "$f" ] && { set +u; source "$f"; nvm install 22 >/dev/null; nvm use 22 >/dev/null; set -u; break; }; done
gcloud config set project "$PROJECT" >/dev/null

say "1. APIs"
gcloud services enable aiplatform.googleapis.com cloudbuild.googleapis.com cloudkms.googleapis.com iam.googleapis.com storage.googleapis.com --project "$PROJECT"

say "2. Service account $SA"
gcloud iam service-accounts describe "$SA" --project "$PROJECT" >/dev/null 2>&1 \
  || gcloud iam service-accounts create "$SA_NAME" --project "$PROJECT" --display-name "ZTHR adversarial review seat" --description "Calls the pinned review model on Vertex and signs review records with one KMS key. Nothing else."
for role in roles/aiplatform.user roles/logging.logWriter; do
  gcloud projects add-iam-policy-binding "$PROJECT" --member "serviceAccount:$SA" --role "$role" --condition=None --quiet >/dev/null
  echo "  $role on the project"
done

say "3. Signing key $KEYRING/$KEY ($KMS_LOC)"
gcloud kms keyrings describe "$KEYRING" --location "$KMS_LOC" --project "$PROJECT" >/dev/null 2>&1 \
  || gcloud kms keyrings create "$KEYRING" --location "$KMS_LOC" --project "$PROJECT"
gcloud kms keys describe "$KEY" --keyring "$KEYRING" --location "$KMS_LOC" --project "$PROJECT" >/dev/null 2>&1 \
  || gcloud kms keys create "$KEY" --keyring "$KEYRING" --location "$KMS_LOC" --project "$PROJECT" --purpose asymmetric-signing --default-algorithm ec-sign-ed25519 --protection-level software
for role in roles/cloudkms.signer roles/cloudkms.publicKeyViewer; do
  gcloud kms keys add-iam-policy-binding "$KEY" --keyring "$KEYRING" --location "$KMS_LOC" --project "$PROJECT" --member "serviceAccount:$SA" --role "$role" >/dev/null
  echo "  $role on $KEY only"
done
VERSION="projects/$PROJECT/locations/$KMS_LOC/keyRings/$KEYRING/cryptoKeys/$KEY/cryptoKeyVersions/1"

say "4. Review bucket $BUCKET (the seat's alone; versioned; retention ${RETENTION:-none}; locked: $LOCK)"
gcloud storage buckets describe "$BUCKET" --project "$PROJECT" >/dev/null 2>&1 \
  || gcloud storage buckets create "$BUCKET" --project "$PROJECT" --location us-central1 --uniform-bucket-level-access --public-access-prevention
gcloud storage buckets update "$BUCKET" --versioning >/dev/null
# A retention period only when one is named; an unlocked one can still be shortened or removed.
[ -n "$RETENTION" ] && gcloud storage buckets update "$BUCKET" --retention-period "$RETENTION" >/dev/null 2>&1 || true
for role in roles/storage.objectCreator roles/storage.objectViewer; do
  gcloud storage buckets add-iam-policy-binding "$BUCKET" --member "serviceAccount:$SA" --role "$role" >/dev/null
  echo "  $role on $BUCKET only"
done
# Every other member's role on the bucket goes: only the seat writes here. The project's owners and viewers keep the
# bindings Cloud Storage gives them, so a person who owns the project can still clean the bucket out.
gcloud storage buckets get-iam-policy "$BUCKET" --format=json > /tmp/zthr-review-bucket-policy.json
node -e '
  const [file, sa] = process.argv.slice(1);
  const keep = (m, r) => m === "serviceAccount:" + sa ? r.endsWith("storage.objectCreator") || r.endsWith("storage.objectViewer") : /^project(Owner|Viewer):/.test(m);
  for (const b of JSON.parse(require("fs").readFileSync(file, "utf8")).bindings ?? [])
    for (const m of b.members ?? []) if (!keep(m, b.role)) console.log(m + " " + b.role);
' /tmp/zthr-review-bucket-policy.json "$SA" | while read -r member role; do
  gcloud storage buckets remove-iam-policy-binding "$BUCKET" --member "$member" --role "$role" >/dev/null
  echo "  removed $role from $member on $BUCKET"
done
# Locking is irreversible, so it happens only when asked for by name.
[ "$LOCK" = yes ] && gcloud storage buckets update "$BUCKET" --lock-retention-period --quiet >/dev/null
gcloud storage buckets describe "$BUCKET" --format=json > /tmp/zthr-review-bucket.json
node -e '
  const [file, wantLock] = process.argv.slice(1);
  const b = JSON.parse(require("fs").readFileSync(file, "utf8"));
  const find = (o, re) => o && typeof o === "object" ? Object.entries(o).flatMap(([k, v]) => (re.test(k) ? [v] : []).concat(find(v, re))) : [];
  const locked = find(b, /^(is_?locked)$/i).includes(true);
  const versioned = find(b, /^versioning(_enabled)?$/i).some((v) => v === true || (v && v.enabled === true));
  if (!versioned || (wantLock === "yes" && !locked)) { console.error("  The bucket is not ready: versioning " + versioned + (wantLock === "yes" ? ", retention locked " + locked : "") + ": see " + file); process.exit(1); }
  console.log("  versioning on; retention " + (locked ? "locked" : "not locked: the project owners can still delete records"));
' /tmp/zthr-review-bucket.json "$LOCK"

say "5. Cloud Build trigger $TRIGGER"
subs="_KMS_KEY=$VERSION,_REVIEW_BUCKET=$BUCKET"
where=(--repo-owner russlittle --repo-name ZTHR)
[ -n "${ZTHR_REPOSITORY:-}" ] && where=(--repository "$ZTHR_REPOSITORY" --region "${ZTHR_REGION:?set ZTHR_REGION for a 2nd-gen repository}")
settings=("${where[@]}" --pull-request-pattern '^main$' --comment-control COMMENTS_ENABLED_FOR_EXTERNAL_CONTRIBUTORS_ONLY
  --inline-config "$CONFIG" --service-account "projects/$PROJECT/serviceAccounts/$SA" --include-logs-with-status
  --description "Adversarial review seat: $MODEL reviews each pull request into main, from the base's code; signed with Cloud KMS")
if gcloud builds triggers describe "$TRIGGER" --project "$PROJECT" ${ZTHR_REGION:+--region "$ZTHR_REGION"} >/dev/null 2>&1; then
  gcloud builds triggers update github "$TRIGGER" --project "$PROJECT" "${settings[@]}" --update-substitutions "$subs"
  echo "  $TRIGGER updated to the steps in $CONFIG as they stand now"
else
  gcloud builds triggers create github --project "$PROJECT" --name "$TRIGGER" "${settings[@]}" --substitutions "$subs" \
    || { echo "The trigger was not created. If Cloud Build is not connected to russlittle/ZTHR, connect it once: https://console.cloud.google.com/cloud-build/triggers/connect?project=$PROJECT then run this again."; exit 1; }
fi

say "The pinned model, $MODEL"
code=$(curl -s -o /tmp/zthr-seat-probe.json -w '%{http_code}' -X POST \
  -H "Authorization: Bearer $(gcloud auth print-access-token)" -H 'Content-Type: application/json' \
  "https://aiplatform.googleapis.com/v1/projects/$PROJECT/locations/global/endpoints/openapi/chat/completions" \
  -d "{\"model\":\"$MODEL\",\"max_tokens\":8,\"messages\":[{\"role\":\"user\",\"content\":\"Reply OK.\"}]}" || echo 000)
if [ "$code" = 200 ]; then
  echo "  Reachable: Vertex answered with model $(sed -n 's/.*"model": *"\([^"]*\)".*/\1/p' /tmp/zthr-seat-probe.json | head -1)."
else
  echo "  Vertex answered $code: $(head -c 300 /tmp/zthr-seat-probe.json)"
  echo "  Enable the model in Model Garden, then run this again: https://console.cloud.google.com/vertex-ai/publishers/deepseek-ai/model-garden/deepseek-v4.1-flash-maas?project=$PROJECT"
fi

say "The alternate seat, $ALT_MODEL (Meta, Responses API)"
code=$(curl -s -o /tmp/zthr-seat-alt-probe.json -w '%{http_code}' -X POST \
  -H "Authorization: Bearer $(gcloud auth print-access-token)" -H 'Content-Type: application/json' \
  "https://aiplatform.googleapis.com/v1/projects/$PROJECT/locations/global/publishers/meta/v1/responses" \
  -d "{\"model\":\"$ALT_MODEL\",\"store\":false,\"input\":\"Reply OK.\",\"max_output_tokens\":256,\"reasoning\":{\"effort\":\"minimal\"}}" || echo 000)
if [ "$code" = 200 ]; then
  echo "  Reachable: Vertex answered with model $(sed -n 's/.*"model": *"\([^"]*\)".*/\1/p' /tmp/zthr-seat-alt-probe.json | head -1)."
else
  echo "  Vertex answered $code: $(head -c 300 /tmp/zthr-seat-alt-probe.json)"
  echo "  Muse models are Preview partner models: enable Muse Ember 1.1 in Model Garden (accept Meta's terms), then run this again: https://console.cloud.google.com/vertex-ai/model-garden?project=$PROJECT"
fi

say "The seat's public key"
gcloud kms keys versions get-public-key 1 --key "$KEY" --keyring "$KEYRING" --location "$KMS_LOC" --project "$PROJECT" --output-file /tmp/zthr-review-seat.pem
line=$(node intent/src/governance/review-seat.ts pubkey --pem /tmp/zthr-review-seat.pem)
cat <<EOF

Done. Two steps remain, and they are yours (control/ is changed only by a person, in a signed commit). Add to
control/people.json, beside "keys":

  "reviewers": { "review-seat": ["$line"] },
  "provenance": { "agent-ledger": ["<the ssh-ed25519 line of the key that signs provenance statements>"] }

The seat's records count only by the "review-seat" key. The seat reviews a change only when a statement signed by a
"provenance" key ("agent-ledger" or "admission", namespace zthr-provenance) and kept in $BUCKET under
provenance/trees/<tree>/ names the families that built and touched it. Until both are listed at the base, and the
statements are written, every adversarial review is NOT RUN. After that, each pull request into main gets a
zthr-review-seat check, and its verdict on a pull request's head reads with:

  node intent/src/governance/review-seat.ts state --tree <checkout of the head> --base <base commit>
EOF
