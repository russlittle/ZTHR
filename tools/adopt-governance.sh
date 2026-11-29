#!/usr/bin/env bash
# Run once, by the owner, in Cloud Shell:  bash ~/zthr-sign/tools/adopt-governance.sh
# Applies the live rules, lists the owner's signing key, adopts both in one commit signed with that key,
# and sets the trust root the person-signed check reads. Stops at the first error.
set -euo pipefail
REPO=russlittle/ZTHR
cd "$(dirname "$0")/.."

gh auth status >/dev/null
gh auth setup-git
git config user.name "Russ Little"
git config user.email "russlittle@users.noreply.github.com"
git checkout -q intent-surface
git pull -q --ff-only origin intent-surface

KEY="$HOME/.ssh/zthr_signing"
if [ ! -f "$KEY" ]; then
  mkdir -p "$HOME/.ssh" && chmod 700 "$HOME/.ssh"
  ssh-keygen -q -t ed25519 -N '' -C "russ zthr signing" -f "$KEY"
fi
echo "signing key: $(ssh-keygen -lf "$KEY.pub")"

have=$(gh api "repos/$REPO/rulesets" --jq '.[].name')
for f in ruleset-main ruleset-intent-surface ruleset-anchors ruleset-anchor-creation; do
  name=$(python3 -c "import json,sys; print(json.load(open(sys.argv[1]))['name'])" "control/proposals/live-rules/$f.json")
  if grep -qxF "$name" <<<"$have"; then echo "rule set already applied: $name"; continue; fi
  gh api -X POST "repos/$REPO/rulesets" --input "control/proposals/live-rules/$f.json" --jq '"rule set applied: " + .name'
done

if [ ! -f control/live-rules.json ] || [ ! -f control/people.json ]; then
  python3 - "$KEY.pub" <<'EOF'
import json, sys
d = json.load(open('control/proposals/people-keys/people.json'))
d['keys']['russ'] = [open(sys.argv[1]).read().strip()]
open('control/people.json', 'w').write(json.dumps(d, indent=2) + '\n')
EOF
  [ -f control/live-rules.json ] || git mv control/proposals/live-rules/expected.json control/live-rules.json
  git add control/people.json control/live-rules.json
  git -c gpg.format=ssh -c user.signingkey="$KEY.pub" commit -S -q -m "Adopt the live rules and my signing key"
  git push -q origin intent-surface
  echo "signed commit pushed: $(git log -1 --format=%h)"
fi

gh variable set ZTHR_PERSON_KEYS --repo "$REPO" < "$KEY.pub"
echo "DONE"
