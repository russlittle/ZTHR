#!/usr/bin/env bash
# The bootstrap for zthr.ai's first admin, and a way in when no admin can sign in. Everyday inviting, pausing and
# making admins happens on the People page (/admin). Run in Cloud Shell, as yourself.
#   bash intent/tools/invite.sh add you@example.com "Your name" && bash intent/tools/invite.sh admin you@example.com
#   bash intent/tools/invite.sh add person@example.com "Their name"
#   bash intent/tools/invite.sh pause person@example.com
#   bash intent/tools/invite.sh list
#   bash intent/tools/invite.sh admin person@example.com     an invited person who may use /admin and triage reports
#   bash intent/tools/invite.sh feedback on|off              switch Report a problem on or off, at once
# It writes access/{email} in Firestore with your own Cloud Shell sign-in, in the shape the rules and the People page
# keep: { active, state, name, role, invitedBy, at, changedBy, changedAt }.
set -euo pipefail
PROJECT="${PROJECT:-zthr-ai}"
API="https://firestore.googleapis.com/v1/projects/${PROJECT}/databases/(default)/documents"
TOKEN="$(gcloud auth print-access-token)"
cmd="${1:-}"; email="$(printf '%s' "${2:-}" | tr '[:upper:]' '[:lower:]')"; name="${3:-}"
now="$(date -u +%Y-%m-%dT%H:%M:%SZ)"; by="$(gcloud config get-value account 2>/dev/null)"
case "$cmd" in
  add|pause)
    [[ "$email" == *@*.* ]] || { echo "Give an email address." >&2; exit 2; }
    active=$([ "$cmd" = add ] && echo true || echo false)
    if [ "$cmd" = add ]; then
      body=$(python3 -c 'import json,sys; e,n,b,t=sys.argv[1:]; s=lambda v:{"stringValue":v}; print(json.dumps({"fields":{"active":{"booleanValue":True},"state":s("invited"),"name":s(n or e),"role":s("member"),"invitedBy":s(b),"at":{"timestampValue":t},"changedBy":s(b),"changedAt":{"timestampValue":t}}}))' "$email" "$name" "$by" "$now")
      curl -sSf -X PATCH -H "Authorization: Bearer ${TOKEN}" -H "Content-Type: application/json" "${API}/access/${email}" -d "$body" >/dev/null
    else
      body=$(python3 -c 'import json,sys; b,t=sys.argv[1:]; print(json.dumps({"fields":{"active":{"booleanValue":False},"state":{"stringValue":"deactivated"},"changedBy":{"stringValue":b},"changedAt":{"timestampValue":t}}}))' "$by" "$now")
      curl -sSf -X PATCH -H "Authorization: Bearer ${TOKEN}" -H "Content-Type: application/json" "${API}/access/${email}?updateMask.fieldPaths=active&updateMask.fieldPaths=state&updateMask.fieldPaths=changedBy&updateMask.fieldPaths=changedAt" -d "$body" >/dev/null
    fi
    echo "${email}: $([ "$active" = true ] && echo invited || echo paused)";;
  admin)
    [[ "$email" == *@*.* ]] || { echo "Give an email address." >&2; exit 2; }
    body=$(python3 -c 'import json,sys; b,t=sys.argv[1:]; print(json.dumps({"fields":{"role":{"stringValue":"admin"},"changedBy":{"stringValue":b},"changedAt":{"timestampValue":t}}}))' "$by" "$now")
    curl -sSf -X PATCH -H "Authorization: Bearer ${TOKEN}" -H "Content-Type: application/json" "${API}/access/${email}?updateMask.fieldPaths=role&updateMask.fieldPaths=changedBy&updateMask.fieldPaths=changedAt&currentDocument.exists=true" -d "$body" >/dev/null
    echo "${email}: an admin: may use /admin and triage reports";;
  feedback)
    state="${2:-}"; [[ "$state" == on || "$state" == off ]] || { echo "on or off" >&2; exit 2; }
    curl -sSf -X PATCH -H "Authorization: Bearer ${TOKEN}" -H "Content-Type: application/json" "${API}/config/feedback" -d "{\"fields\":{\"enabled\":{\"booleanValue\":$([ "$state" = on ] && echo true || echo false)}}}" >/dev/null
    echo "Report a problem is ${state}";;
  list)
    curl -sSf -H "Authorization: Bearer ${TOKEN}" "${API}/access?pageSize=300" | python3 -c 'import json,sys; d=json.load(sys.stdin); [print(x["name"].rsplit("/",1)[1], "invited" if x["fields"].get("active",{}).get("booleanValue") else "paused", x["fields"].get("name",{}).get("stringValue","")) for x in d.get("documents",[])]';;
  *) sed -n 2,13p "$0"; exit 2;;
esac
