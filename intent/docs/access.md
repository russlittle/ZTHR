# Who can use the tools on zthr.ai

Every area's tool on zthr.ai (the intent studio, product engineering, the factory floor, mission control and the rest)
sits behind Google sign-in, by invitation. The code is source available under the Functional Source License, and anyone
can run their own copy; the hosted copy is for invited people while it is being proved.

Admins manage people on the **People** page, `/admin`, reached from the bar on every page. It is the factory's standard
admin surface: every product the factory makes carries the same page, built from the same blocks, for its own people.

## Signing in

```mermaid
sequenceDiagram
  participant P as Person
  participant S as zthr.ai page
  participant G as Google sign-in
  participant F as Firestore (rules)
  P->>S: opens /intent
  S-->>P: only the bar and "Sign in with Google"
  P->>G: signs in (redirect, zthr.ai as the auth domain)
  G-->>S: a verified Google account
  S->>F: read access/{their email}
  alt invited, active, and the invitation opens this area
    F-->>S: the invitation
    S->>F: signins/{email} = the server's time
    S-->>P: the tools open; work saves to workspaces/{uid}
  else not invited, paused, closed or unverified
    F-->>S: denied, missing or closed
    S-->>P: "Not invited yet", and a way to switch account
  else invited, but not to this area
    S-->>P: "Not part of your invitation"
  end
```

## The People page

An admin can:

- **Invite** someone by the Google address they sign in with, with a name, a role (member, or admin) and, if they
  like, only some areas or products (for example the CPL tool). Without a list, a member opens every area but People.
- **Pause** a person (the door closes, nothing is lost) and **resume** them.
- **Make admin**: let someone else use this page and triage reports.
- **Close** a person for good: the record is kept and the door stays shut.
- **See everyone**: state, role, what they may open, who invited them and when, the last change and who made it, and
  when they last signed in.
- **Switch Report a problem** on or off for everyone, at once.
- **Read the record of changes**: every change, chained by hash, checked each time the page opens.

A slot on the page is kept for intake submissions waiting on a person.

```mermaid
stateDiagram-v2
  [*] --> invited: an admin invites
  invited --> active: first verified sign-in
  invited --> paused: pause
  active --> paused: pause
  paused --> active: resume
  invited --> closed: close
  active --> closed: close
  paused --> closed: close
  closed --> [*]: record kept, door shut for good
```

### How a change is decided, written and enforced

The page decides nothing on its own. The **people** block (`intent/blocks/people`) decides each change on the
**accounts** block (only an active admin, never about themselves, a closed record stays closed), decides which areas a
person opens on the **access-policy** block, and chains every change on the **audit** block. The page then writes the
change through the store the sign-in gate opens, and Firestore's rules enforce the same decisions where no page can
reach.

```mermaid
flowchart LR
  A[Admin on /admin] --> P[people block]
  P --> AC[accounts: who may do what to whom]
  P --> AP[access-policy: which areas]
  P -->|the write| G[gate's store]
  G --> R{firestore.rules}
  R -->|allowed| D[(access/email)]
  R -->|refused| X[nothing written]
  G --> AU[audit block] --> L[(audit/n, chained)]
  T[(CASES table)] -.tried against.-> P
  T -.tried against.-> R
```

One table of cases (`CASES` in the people block) is answered by both: the block's tests and the rule tests in
`intent/rules-test` each try every case, so the block and the rules cannot drift apart. The table is pinned by hash.

## What holds the line

Firestore's rules (`firestore.rules`, at the root of the repository), not the page.

| Who | access/{email} | config/feedback | signins/{email} | audit/{n} | workspaces/{uid} |
| --- | --- | --- | --- | --- | --- |
| Not invited, paused, closed or unverified | nothing | nothing | nothing | nothing | nothing |
| An invited member | reads their own | reads | writes their own sign-in | nothing | their own only |
| An active admin | reads and lists all; creates; updates others | reads; switches | reads all | reads; appends | their own only |
| Anyone, ever | deletes nothing; writes nothing of their own | deletes nothing | deletes nothing | changes nothing | another's: nothing |

- Every invitation and every change carries `invitedBy` / `changedBy` as the admin's own verified address, and `at` /
  `changedAt` as the server's time. The rules refuse any other name or time.
- Nobody writes their own record, so nobody grants themselves admin or reopens their own door.
- States move only along the diagram above; `active` is true exactly while the door is open; a closed record is never
  written again. Nothing is deleted: pausing or closing keeps the record.
- An audit entry is taken once (a second writer of entry *n* is refused) and must follow the entry before it.

```mermaid
erDiagram
  ACCESS {
    string email PK "the document id, lower case"
    bool active "true while invited or active"
    string state "invited, active, deactivated, offboarded"
    string name
    string role "member or admin"
    list areas "optional: the areas they may open"
    string invitedBy "the admin's verified address"
    timestamp at "server time of the invitation"
    string changedBy "the admin's verified address"
    timestamp changedAt "server time of the last change"
  }
  SIGNINS {
    string email PK
    timestamp at "server time"
    string uid
  }
  AUDIT {
    int n PK "1, 2, 3 and on"
    string at
    string actor "the admin's verified address"
    string action
    string target
    map detail
    string prev "the hash of entry n-1"
    string hash "sha-256 of this entry"
  }
  FEEDBACK {
    bool enabled
    string changedBy
    timestamp changedAt
  }
  ACCESS ||--o| SIGNINS : "signs in"
  ACCESS ||--o{ AUDIT : "changes recorded as actor"
  ACCESS ||--o{ FEEDBACK : "switched by an admin"
```

**What the gate does not do.** It does not hide the page's files: the JavaScript is served to anyone, as it is on
GitHub. Which areas a person opens is decided on the page from their own record; anything that must stay private (saved
work today; a model reading service or factory runs later) is reached only through Firestore or a service that checks
the person's Google token and their invitation the same way.

## Setting it up, once

The repository holds no project settings: the page reads Firebase's own web configuration from
`/__/firebase/init.json`, which Firebase Hosting serves for the project. These steps are a person's, in the consoles
and Cloud Shell.

1. **Turn on Google sign-in.** Firebase console, Authentication, Sign-in method: enable Google.
2. **Allow the domain.** Authentication, Settings, Authorized domains: make sure `zthr.ai` is listed.
3. **Allow the redirect.** Google Cloud console, APIs and services, Credentials: on the OAuth web client Firebase made,
   add `https://zthr.ai/__/auth/handler` as an authorized redirect URI.
4. **A second lock, if you want one.** On the OAuth consent screen, keep the app in Testing and list the people as
   test users. Google then refuses anyone else before they ever reach the invitation check.
5. **Create the database, if there is none.** In Cloud Shell:
   `gcloud firestore databases create --location=nam5 --project=zthr-ai`
6. **Check the rules, then deploy them.** In Cloud Shell, with Node 22.18 or later, from the repository:
   `cd intent/rules-test && npm install && npm test`, then from the root:
   `npx firebase-tools deploy --only firestore:rules --project zthr-ai`.
   The site's own deploy publishes hosting only; rules change only when a person deploys them.
7. **Make the first admin.** `bash intent/tools/invite.sh add you@example.com "Your name"`, then
   `bash intent/tools/invite.sh admin you@example.com`. From then on, people are managed on `/admin`.

`intent/tools/invite.sh` stays as the way in when no admin can sign in: `add`, `pause`, `admin`, `list` and
`feedback on|off`, written with your own Cloud Shell sign-in.

## Running your own copy

`npm run build -- --open` builds the tools with no door, for local checks or a private deployment of your own.
