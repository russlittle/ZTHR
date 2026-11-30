#!/usr/bin/env bash
# Everything Cloud Shell runs once for zthr.ai's admin page and the intake receiver, in one short command:
#   cd ~/ZTHR && git pull && bash intake/deploy/all.sh
# Checks the Firestore rules, deploys them, makes the person running it the first admin, then deploys the receiver.
set -euo pipefail
cd "$(dirname "$0")/../.."
for f in /usr/local/nvm/nvm.sh "$HOME/.nvm/nvm.sh"; do [ -s "$f" ] && { set +u; source "$f"; nvm install 22 >/dev/null; nvm use 22 >/dev/null; set -u; break; }; done
echo "Node $(node -v)"
(cd intent/rules-test && npm install --silent && npm test)
npx --yes firebase-tools deploy --only firestore:rules --project zthr-ai
ME=$(gcloud config get-value account)
bash intent/tools/invite.sh add "$ME" "Russ Little"
bash intent/tools/invite.sh admin "$ME"
bash intake/deploy/cloudshell.sh
