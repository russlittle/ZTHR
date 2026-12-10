# ZTHR Files — Nextcloud-Compatible Cloud Files

## The end in mind

Unchanged Nextcloud desktop, mobile, and WebDAV apps connect and sync reliably against a serverless, scale-to-zero Google Cloud Run and Cloud Storage backend, while delivering the everyday speed, enterprise compliance (SOC 2 export, hash-chained audit ledger, toggleable user-agreement gate, shared-drive compartments, No-Access locks), admin user provisioning (`⚙ Admin`), and quality-of-life features Nextcloud users have asked for on the backlog for years — backed by live Glass Box verification evidence and Fair Source (`FSL-1.1-ALv2`) licensing.

## Live surfaces & factory lineage

- **Live application:** `https://files-567326777025.us-central1.run.app`
- **Product, training & Glass Box evidence site:** `https://zthr-files-site-567326777025.us-central1.run.app`
- **Source repository:** `https://github.com/russlittle/zthr-files`
- **Factory intake & spec:** `https://zthr.ai/files/intake` (generated from `intent/factory/walks/files`)

## Who uses it

- **Everyday users** (web browser, phone, desktop) who upload, browse, organize, preview, tag, diff, version, restore, search, and share files, with built-in `/apps/files/help` training and `/apps/files/about` feature search.
- **Team & group collaborators** who share folders with scoped permissions, leave a group share without affecting others, work inside isolated shared-drive compartments, and keep their own favourites.
- **External recipients** who open password-protected, expiring, or view-only (`hideDownload`) public share links, or submit files through anonymous File Drop upload links.
- **Desktop & mobile sync clients** (unchanged Nextcloud Desktop, Android, iOS, and third-party WebDAV apps) plus **browser WebDAV tools** (via configurable origin-scoped CORS).
- **Administrators & delegated group admins** who provision and manage user/admin accounts (`⚙ Admin` at `/apps/files/admin` and `FILES_EXTRA_ADMINS`), manage delegated groups (`/apps/files/groups`), enforce share policies, review the hash-chained audit ledger and SOC 2 compliance exports (`/apps/files/compliance`), and inspect live GCP hosting/cost telemetry.

## Published system capabilities (aligned with `src/features.ts`)

### Core Sync & Storage
- **WebDAV & Chunked Upload v2:** Compatible with unchanged Nextcloud Desktop, Android, iOS, and WebDAV clients; resumable out-of-order chunks with up-front quota checks and `If-Match` / `If-None-Match` / `If` lock-token & etag guards.
- **Safe filenames & Unicode NFC:** Decomposed macOS names and composed Windows/Linux names resolve to one canonical NFC file; `.part`, `.htaccess`, and Windows-reserved names are rejected before storing bytes.
- **Labelled Versions & Trash Retention:** Overwrites keep labelled versions; deletes move to trash with same-ID restore and automatic retention sweeps.
- **Content-Addressed Blob Deduplication:** Deduplicates identical SHA-256 uploads and copy-on-write copies with real-time storage savings metrics (`/ocs/v2.php/apps/files/api/v1/storage`).
- **Crash-Safe WAL & Zero Orphaned Blobs:** Write-ahead log flushed before acknowledgements, strict CSP/CSRF (`__Host-` cookies, 30m idle / 12h max sessions), scrypt password hashing, and deterministic blob cleanup on purge (disk or Cloud Storage).

### Community & Productivity Features
- **Binary Delta-Sync Patching:** Partial byte-range `PATCH` splices changed bytes into existing files while keeping the prior copy as a version.
- **End-to-End File Checksums:** Computes, verifies, and returns `SHA256`, `SHA1`, `MD5`, and `ADLER32` checksums via `OC-Checksum` and `<oc:checksums>`.
- **Consistent `mtime` & Upload Date Sorting:** Records `uploadedAt` separately from `mtime`, exposes `<nc:upload_time>`, and sorts by Name, Size, Modified, or Uploaded.
- **File & Folder Tags:** Tag items in the web UI, WebDAV (`oc:tags` `PROPFIND`/`PROPPATCH`), or OCS API and filter by tag.
- **Folder-as-ZIP Download:** Stream any folder as a ZIP archive with admin toggle (`FILES_DISABLE_ZIP`) and configurable size cap.
- **Safe Image & Text Previews:** Sandboxed SVG text previews and `nosniff` image thumbnails without executing untrusted markup or auto-fetching external link previews.
- **Configurable WebDAV & OCS CORS:** Origin-scoped CORS headers for browser WebDAV tools via `FILES_CORS_ORIGINS`.
- **Incremental Change-Feed Cursor:** Lightweight change polling endpoint returning only nodes touched since a sequence cursor.
- **Instant Unified & Content Search:** Zero-config search across filenames, tags, MIME types, and text/markdown/JSON content (respecting No-Access locks so snippets never leak).
- **Real-Time Activity & Audit Feed:** Persisted timeline of uploads, edits, tags, shares, and drops via OCS Activity API v2 and `/apps/files/activity`.
- **Starred Favorites & Filter:** Per-user favorites across own and shared files via Web UI, WebDAV `oc:favorite`, and `?fav=1`.
- **Multi-Select Bulk ZIP, Tag & Delete:** Select multiple files or folders to download as a single ZIP, batch-tag, or batch-delete.
- **Side-by-Side Version & Conflict Diff:** Inspect line-by-line diffs between current files, saved versions, or conflict copies and restore (`/apps/files/diff`).

### Sharing & Collaboration
- **Person, Group & Public Link Shares:** OCS v1/v2 sharing where reshares never exceed giver permissions; edit link passwords and expiry directly in `/apps/files/shares`.
- **Anonymous File Drop Upload Links:** Share a folder with `publicUpload=true` so external senders can upload without an account.
- **View-Only Share Links (`hideDownload`):** Block raw downloads on public links while rendering sandboxed inline previews.

### Enterprise Security, Compliance & Admin
- **Admin & User Provisioning UI (`⚙ Admin`):** Admin-only `/apps/files/admin` workspace and `FILES_EXTRA_ADMINS` startup provisioning to create users/admins, set quotas, toggle admin roles, and enable/disable accounts (with self-demotion/self-disable guard and audit logging).
- **Delegated Group-Admin Management:** Role-based `Groups` navigation (`/apps/files/groups`) visible only to admins and group admins.
- **Scoped App Passwords & Remote Wipe:** Issue per-device app passwords with optional read-only or folder-prefix scope, and remotely wipe lost devices (`/apps/files/devices`).
- **Atomic Login-Name Rename:** Rename a user login without breaking file IDs, shares, versions, or device tokens.
- **Enforced Share Password & Expiry Policy:** Admin guardrails (`FILES_ENFORCE_LINK_PASSWORD`, `FILES_MAX_LINK_EXPIRY_DAYS`) on external shares.
- **Signed Flow Event Webhooks:** HMAC-SHA256 signed JSON webhooks (`FILES_WEBHOOK_URL`) on file, share, and security events.
- **Hash-Chained Audit Ledger & SOC 2 Export:** Toggleable HMAC-SHA256 hash-chained `audit.jsonl` with tamper detection and CSV/JSON SOC 2 export (neutralizing CSV formula injection).
- **Toggleable User Agreement Gate:** Versioned terms acceptance gate (`FILES_AGREEMENT_REQUIRED`) enforced across both HTML navigation and state-changing `POST` endpoints.
- **Shared-Drive Compartments & No-Access Locks:** Positive access control compartments with No-Access file locks that block downloads, shares, and search snippets, plus transparent GCP hosting/cost telemetry.
- **Built-In Docs, Visual Training & Glass Box Evidence:** Searchable `/apps/files/about`, 5-lesson visual `/apps/files/help`, masked demo credentials on `/login`, public Glass Box `evidence.html` auto-regenerated on hooks, and privacy-respecting visitor analytics (`G-12ENZ47TSG` + `/stats.json`).

## The information

- A **Person** has an immutable internal ID, a mutable `loginName`, display name, scrypt password hash, quota (counting active files, versions, and trash), `admin` / `groupAdmin` roles, `enabled` flag, accepted agreement version, and per-person favourites.
- A **Node** (file or folder) has a stable numeric ID, parent, NFC-normalized name, `kind`, `size`, `etag` (propagating to ancestors), `uploadedAt`, `mtime`, object blob key, checksums (`SHA-256`, `MD5`), `tags`, compartment assignment, and optional `noAccess` lock.
- A **Grant** (person, group, tag, or public link) has permissions (`read`, `update`, `create`, `delete`, `share`), expiry, optional hashed link password, `publicUpload` / `hideDownload` flags, and members who left.
- A **Device** has an app name, scoped permissions, hashed app password, last-used timestamp, and remote-wipe state.
- An **AuditEntry** has a sequence, timestamp, actor, action (`user.provisioned`, `user.role`, `user.status`, `file.*`, `share.*`, `agreement.accepted`, `compartment.*`), target, and HMAC-SHA256 chain hash.
- A **Version** has blob keys, sizes, labels, and retention deadlines so deletions always reclaim storage.
- A **Trashed** entry has blob keys, sizes, labels, and retention deadlines so deletions always reclaim storage.

## Constraints & non-goals

- **Never** lose acknowledged writes on crash, **never** leave orphaned storage blobs after retention purge, and **never** allow a reshare to exceed the giver's remaining permissions.
- **Never** leak No-Access file contents in downloads, shares, or search snippets, and **never** expose plain-text demo passwords or legal "guarantee" claims.
- **Never** auto-enable unrequested external network calls (like OpenGraph link previews) without explicit consent.
- **Never** mutate a locked or approved intent retroactively without explicit human approval (IDE/chat drift produces a proposed update for review).
- **Non-goals for this release:** PHP plugin compatibility, federated multi-server shares, and CalDAV/CardDAV (kept separate from Files).

## Measures

- **Snappy:** Checking that nothing changed returns in under 5 ms via root `etag`; listing 100 folders completes in under 500 ms.
- **Reliable:** 100% of acknowledged writes survive simulated crash recovery; 0 orphaned blobs remain after user/version purge; 111+ automated tests verified in Glass Box `evidence.html`.
- **Compatible:** Every WebDAV/OCS request matches the Nextcloud 32 contract without breaking existing desktop/mobile sync clients.
- **Auditable:** SOC 2 audit export, hash-chain verification, and public Glass Box evidence stay synchronized with the codebase via CI hooks.
