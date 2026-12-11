#!/usr/bin/env bash
# The intake receiver, from a cold Cloud Shell: a private bucket, a service account that can only add objects to
# it, and a Cloud Run service that scales to zero. Safe to run again: each step skips what already exists.
#   bash intake/deploy/cloudshell.sh            (from a checkout of the cpl-intake branch, or main once merged)
set -euo pipefail
PROJECT="${PROJECT:-zthr-ai}"
REGION=us-central1
BUCKET="${PROJECT}-intake"
SA="zthr-intake@${PROJECT}.iam.gserviceaccount.com"
gcloud config set project "$PROJECT" >/dev/null

gcloud services enable run.googleapis.com artifactregistry.googleapis.com cloudbuild.googleapis.com storage.googleapis.com
gcloud artifacts repositories describe zthr --location="$REGION" >/dev/null 2>&1 \
  || gcloud artifacts repositories create zthr --repository-format=docker --location="$REGION"
gcloud storage buckets describe "gs://${BUCKET}" >/dev/null 2>&1 \
  || gcloud storage buckets create "gs://${BUCKET}" --location="$REGION" --uniform-bucket-level-access --public-access-prevention
gcloud iam service-accounts describe "$SA" >/dev/null 2>&1 \
  || gcloud iam service-accounts create zthr-intake --display-name="ZTHR intake receiver (adds objects only)"
# On this bucket only: add objects, and read back the size of one it added (a reply's files are checked against
# what was received). It cannot delete or overwrite, and it serves nothing it keeps.
gcloud storage buckets add-iam-policy-binding "gs://${BUCKET}" --member="serviceAccount:${SA}" --role=roles/storage.objectCreator >/dev/null
gcloud storage buckets add-iam-policy-binding "gs://${BUCKET}" --member="serviceAccount:${SA}" --role=roles/storage.objectViewer >/dev/null
# The model reader opens only to invited people, so the receiver reads access/{email} in Firestore to check an
# invitation (intake/src/invite.ts), and calls DeepSeek on Vertex for those it lets in.
gcloud services enable firestore.googleapis.com aiplatform.googleapis.com >/dev/null
gcloud projects add-iam-policy-binding "$PROJECT" --member="serviceAccount:${SA}" --role=roles/datastore.viewer --condition=None >/dev/null
gcloud projects add-iam-policy-binding "$PROJECT" --member="serviceAccount:${SA}" --role=roles/aiplatform.user --condition=None >/dev/null

gcloud builds submit --config intake/deploy/build.yaml .
gcloud run deploy intake \
  --image "${REGION}-docker.pkg.dev/${PROJECT}/zthr/intake:latest" \
  --region "$REGION" --service-account "$SA" --allow-unauthenticated \
  --min-instances 0 --max-instances 1 --concurrency 20 --timeout 300 --memory 1Gi --cpu 1 \
  --set-env-vars "INTAKE_STORE=gcs,INTAKE_BUCKET=${BUCKET},INTAKE_ORIGINS=https://zthr.ai,INTAKE_PROXY_HOPS=1,FIREBASE_PROJECT=${PROJECT},VERTEX_PROJECT=${PROJECT}"

URL=$(gcloud run services describe intake --region "$REGION" --format='value(status.url)')
echo "Receiver: $URL"
curl -sf "$URL/health" && echo
# The door holds: a script that writes zthr.ai's Origin but carries no invited sign-in must get 401, not a reading.
CODE=$(curl -s -o /dev/null -w '%{http_code}' -X POST "$URL/v1/read" -H 'origin: https://zthr.ai' -H 'content-type: application/json' -d '{"family":"deepseek","prompt":"hello"}')
[ "$CODE" = "401" ] && echo "Model reader: closed to the uninvited (401)" || { echo "Model reader answered $CODE to an uninvited request; expected 401" >&2; exit 1; }
[ "$URL" = "https://intake-fsy7whk33q-uc.a.run.app" ] || echo "NOTE: the page expects https://intake-fsy7whk33q-uc.a.run.app; set endpoint in intent/factory/walks/cpl/intake/overlay.json and the CSP in firebase.json to $URL"
