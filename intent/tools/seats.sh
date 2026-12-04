#!/usr/bin/env bash
# The seats on one product's workspace, from Cloud Shell, as the person running it. Three model families on Vertex read
# the intent (only de-identified passages reach them), the readings are compared and voted on, the steward drafts what
# the sources settle for the person to sign, and the workspace comes back to GitHub on a branch of its own.
#
#   cd ~/ZTHR && git pull && bash intent/tools/seats.sh
#
# Optional: a workspace other than CPL's as the first argument; ZTHR_PROJECT for a project other than zthr-ai.
# Spending stops at the workspace's daily ceiling (agents/acts.jsonl, else one dollar a day). Safe to run again: a
# family that has read is not asked twice, and a run with nothing waiting calls no model.
set -euo pipefail
cd "$(dirname "$0")/../.."
WS="${1:-intent/factory/walks/cpl/ws}"
export GOOGLE_CLOUD_PROJECT="${ZTHR_PROJECT:-zthr-ai}"
for f in /usr/local/nvm/nvm.sh "$HOME/.nvm/nvm.sh"; do [ -s "$f" ] && { set +u; source "$f"; nvm install 22 >/dev/null; nvm use 22 >/dev/null; set -u; break; }; done
echo "Node $(node -v); Vertex project $GOOGLE_CLOUD_PROJECT; workspace $WS"
gcloud services enable aiplatform.googleapis.com --project "$GOOGLE_CLOUD_PROJECT"
npm ci --prefix intent --no-audit --no-fund --silent

node intent/src/cli.ts agents drive --workspace "$WS" --rounds 3 | tee /tmp/zthr-seats.log
node intent/src/cli.ts status --workspace "$WS" || true

# A model this project has not enabled answers 403 or 404, and its seat passes to the next family in the plan.
for seat in deepseek-flash:deepseek-ai/deepseek-v4.1-flash-maas gpt-oss:openai/gpt-oss-120b-maas; do
  key="${seat%%:*}"; m="${seat#*:}"
  if grep -q "on $key: model answered 40[34]" /tmp/zthr-seats.log; then
    echo "Enable ${m#*/} in Model Garden, then run this again: https://console.cloud.google.com/vertex-ai/publishers/${m%%/*}/model-garden/${m#*/}?project=$GOOGLE_CLOUD_PROJECT"
  fi
done
echo "Families that have read: $(cat "$WS"/readings/*.json | sed -n 's/^ *"family": *"\([^"]*\)".*/\1/p' | tr '\n' ' ')"

git add -- "$WS"
if git diff --cached --quiet; then echo "Nothing new in the workspace."; exit 0; fi
branch="plant-$(date -u +%Y%m%d-%H%M%S)"
git checkout -q -b "$branch"
git -c user.name=zthr-plant -c user.email=41898282+github-actions[bot]@users.noreply.github.com commit -q -m "Plant: the seats worked on $WS"
git checkout -q -
if git push -q origin "refs/heads/$branch:refs/heads/$branch"; then
  echo "Pushed $branch: https://github.com/russlittle/ZTHR/compare/main...$branch"
else
  echo "GitHub refused the push. Run 'gh auth login', then: git push origin $branch"
fi
