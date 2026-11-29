"""The owner's one-time governance adoption, over the GitHub API alone (no clone).

Run by the owner, in Cloud Shell, after `gh auth login`:
  gh api 'repos/russlittle/ZTHR/contents/tools/adopt-governance.py?ref=intent-surface' -H 'Accept: application/vnd.github.raw' > ~/adopt.py && python3 ~/adopt.py

Applies the live rules, makes the owner's signing key if it does not exist, adopts the rules and lists the key in one
commit signed with that key, and sets the trust root the person-signed check reads. Safe to rerun.
"""
import json
import os
import subprocess
import sys
import tempfile
import time

REPO = 'russlittle/ZTHR'
BRANCH = 'intent-surface'
NAME = 'Russ Little'
EMAIL = 'russlittle@users.noreply.github.com'
KEY = os.path.expanduser('~/.ssh/zthr_signing')
RULESETS = ['ruleset-main', 'ruleset-intent-surface', 'ruleset-anchors', 'ruleset-anchor-creation']


def gh(*args, body=None, ok_missing=False):
    cmd = ['gh', 'api', *args] + (['--input', '-'] if body is not None else [])
    r = subprocess.run(cmd, input=json.dumps(body) if body is not None else None, capture_output=True, text=True, timeout=60)
    if r.returncode:
        if ok_missing and 'Not Found' in (r.stdout + r.stderr):
            return None
        sys.exit(f'FAILED: gh api {" ".join(args)}\n{r.stdout.strip()}\n{r.stderr.strip()}')
    return r.stdout


def js(*args, body=None):
    return json.loads(gh(*args, body=body))


def raw(path, ref, ok_missing=False):
    return gh(f'repos/{REPO}/contents/{path}?ref={ref}', '-H', 'Accept: application/vnd.github.raw', ok_missing=ok_missing)


def main():
    if not os.path.exists(KEY):
        os.makedirs(os.path.dirname(KEY), mode=0o700, exist_ok=True)
        subprocess.run(['ssh-keygen', '-q', '-t', 'ed25519', '-N', '', '-C', 'russ zthr signing', '-f', KEY], check=True)
    pub = open(KEY + '.pub').read().strip()
    print('signing key:', subprocess.run(['ssh-keygen', '-lf', KEY + '.pub'], capture_output=True, text=True).stdout.strip())

    head = js(f'repos/{REPO}/git/ref/heads/{BRANCH}')['object']['sha']

    have = {r['name'] for r in js(f'repos/{REPO}/rulesets')}
    for f in RULESETS:
        rs = json.loads(raw(f'control/proposals/live-rules/{f}.json', head))
        if rs['name'] in have:
            print('rule set already applied:', rs['name'])
        else:
            print('rule set applied:', js(f'repos/{REPO}/rulesets', '-X', 'POST', body=rs)['name'])

    if raw('control/live-rules.json', head, ok_missing=True) is not None and raw('control/people.json', head, ok_missing=True) is not None:
        print('rules and key already adopted')
    else:
        people = json.loads(raw('control/proposals/people-keys/people.json', head))
        people['keys']['russ'] = [pub]
        expected = raw('control/proposals/live-rules/expected.json', head)
        base = js(f'repos/{REPO}/git/commits/{head}')['tree']['sha']
        tree = js(f'repos/{REPO}/git/trees', '-X', 'POST', body={'base_tree': base, 'tree': [
            {'path': 'control/people.json', 'mode': '100644', 'type': 'blob', 'content': json.dumps(people, indent=2) + '\n'},
            {'path': 'control/live-rules.json', 'mode': '100644', 'type': 'blob', 'content': expected},
            {'path': 'control/proposals/live-rules/expected.json', 'mode': '100644', 'type': 'blob', 'sha': None},
        ]})['sha']

        t = int(time.time())
        who = f'{NAME} <{EMAIL}> {t} +0000'
        msg = 'Adopt the live rules and my signing key\n'
        payload = f'tree {tree}\nparent {head}\nauthor {who}\ncommitter {who}\n\n{msg}'
        with tempfile.TemporaryDirectory() as d:
            p = os.path.join(d, 'commit')
            with open(p, 'w') as fh:
                fh.write(payload)
            subprocess.run(['ssh-keygen', '-q', '-Y', 'sign', '-n', 'git', '-f', KEY, p], check=True)
            sig = open(p + '.sig').read().rstrip('\n')
        when = time.strftime('%Y-%m-%dT%H:%M:%SZ', time.gmtime(t))
        person = {'name': NAME, 'email': EMAIL, 'date': when}
        new = js(f'repos/{REPO}/git/commits', '-X', 'POST', body={'message': msg, 'tree': tree, 'parents': [head], 'author': person, 'committer': person, 'signature': sig})['sha']
        js(f'repos/{REPO}/git/refs/heads/{BRANCH}', '-X', 'PATCH', body={'sha': new, 'force': False})
        print('signed commit pushed:', new[:12])

    r = subprocess.run(['gh', 'variable', 'set', 'ZTHR_PERSON_KEYS', '--repo', REPO, '--body', pub], capture_output=True, text=True, timeout=60)
    if r.returncode:
        sys.exit(f'FAILED: gh variable set\n{r.stderr.strip()}')
    print('DONE')


if __name__ == '__main__':
    main()
