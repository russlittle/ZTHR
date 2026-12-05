# Files — Nextcloud-Compatible Cloud Files

## The end in mind

Unchanged Nextcloud desktop, mobile, and WebDAV apps connect and sync reliably against a serverless, scale-to-zero Cloud Run and Cloud Storage backend, while delivering the everyday speed, safety, and quality-of-life features Nextcloud users have asked for on the backlog for years.

## Who uses it

- **Everyday users** (web browser, phone, desktop) who upload, browse, organize, preview, tag, version, restore, and share files.
- **Team & group collaborators** who share folders with scoped permissions, leave a group share without affecting others, and keep their own favourites.
- **External recipients** who open password-protected, expiring public share links.
- **Desktop & mobile sync clients** (unchanged Nextcloud Desktop, Android, iOS, and third-party WebDAV apps) plus **browser WebDAV tools** (via configurable CORS).
- **Administrators & group admins** who manage users, quotas, delegated groups, storage cleanup, and security policies.

## What is already built (existing Files foundation)

- **Unchanged client compatibility:** Login Flow v2 (naming the requesting app), per-device app passwords, remote wipe (user self-service or admin via OCS provisioning), and HTTP Basic auth.
- **WebDAV & Chunked Upload v2:** List, read, byte-range reads, write, folders, move, copy, delete, resumable out-of-order chunked uploads with up-front quota checks, and `If-Match` / `If-None-Match` / `If` lock-token & etag guards (never silently overwrite).
- **Safe filenames & Unicode NFC:** Decomposed macOS names and composed Windows/Linux names resolve to one canonical NFC file; `.part`, `.htaccess`, and Windows-reserved names are rejected before storing bytes.
- **Stable IDs, Versions & Trash:** File IDs and version histories survive moves across shared folders; overwrites keep labelled versions; deletes go to trash with restore-to-same-ID and nightly retention sweeps.
- **Sharing & OCS v1/v2:** Person, group, and public-link shares where a reshare never exceeds what the giver still holds, stopping a shared folder's public link immediately when the share is revoked or left; per-person favourites; link passwords hashed and rate-limited.
- **Security & durability:** scrypt password hashing (upgraded on sign-in), 30m idle / 12h max web sessions, strict CSP/security headers and `__Host-` cookies, origin/token CSRF checks, per-IP/per-login rate limiting, and a crash-safe write-ahead log + Cloud Storage object store.

## Community-requested features to win hearts & minds (from Nextcloud backlog)

- **Delta-sync / byte-range differential sync (`nextcloud/server#417`):** Sync only changed byte ranges on large files instead of re-uploading whole files.
- **End-to-end file checksums (`nextcloud/server#11138`):** Compute and return `SHA-256` / `MD5` checksums on every upload, compose, and download so clients can verify integrity.
- **Consistent `mtime` preservation (`nextcloud/server#15192`):** Preserve original last-modified timestamps accurately across copies, moves, and restores.
- **Display & sort by Upload Date (`nextcloud/server#22278`):** Track both `uploadedAt` and `mtime`, display upload date in the web UI, and allow sorting by either.
- **Configurable Cross-Origin WebDAV / CORS (`nextcloud/server#3131`):** Allow admins to enable safe, origin-scoped CORS headers for browser-based WebDAV clients (Obsidian, Zotero, web editors).
- **Tags, tag search, tag-based shares & tag sync (`nextcloud/server#1291`, `nextcloud/desktop#206`, `nextcloud/android#548`):** Tag files, filter/search by tag, share by tag, and expose tags over WebDAV so desktop and mobile clients sync them.
- **Safe thumbnails/previews + link-preview toggle (`nextcloud/server#13552`, `nextcloud/server#35840`):** Generate sandboxed previews/thumbnails for common documents, images, and media, with a user/admin setting to disable external OpenGraph link previews.
- **Folder-as-ZIP streaming download + admin toggle (`nextcloud/server#33730`):** Stream folders as ZIP archives without buffering whole trees in memory, with an admin toggle and max-size cap.
- **Scoped app tokens & app-data cleanup (`nextcloud/server#26233`, `nextcloud/server#5539`):** Issue folder-scoped or read-only app passwords/OAuth tokens and let users/admins inspect and purge orphaned app data.
- **Clean login-name rename (`nextcloud/server#5488`):** Rename a user's login name cleanly without breaking file IDs, shares, or sync clients.
- **Zero orphaned blobs or cache bloat (`nextcloud/server#20333`, `nextcloud/server#7312`):** Reclaim object-storage blobs and state entries deterministically when files, versions, or users are deleted — zero orphan drift.
- **Web UI share & sync polish (`nextcloud/server#61274`, `nextcloud/server#5704`, `nextcloud/server#11334`):** Edit share passwords and expiry directly in the web UI, uncluttered direct navigation (no forced Waffle menu), and delegated group-admin management.
- **Sync client quality-of-life & push (`nextcloud/desktop#1090`, `nextcloud/desktop#1023`, `nextcloud/android#8684`):** Expose server capabilities and change-feed/push endpoints so clients can support one-way backup, ignore-without-delete, and instant change notifications instead of blind polling.
- **Zero silent encryption lockouts (`nextcloud/server#8546`):** Never allow silent private-key mismatches; provide clear recovery-key verification before enabling client/server encryption.

## The information

- A **Person** has an immutable internal ID, a mutable `loginName`, display name, scrypt password hash, quota (counting active files, versions, and trash), admin/group-admin roles, disabled flag, and per-person favourites.
- A **Node** (file or folder) has a stable numeric ID, parent, NFC-normalized name, `kind`, `size`, `etag` (propagating to ancestors), `uploadedAt`, `mtime`, object blob key, checksums (`SHA-256`, `MD5`), and `tags`.
- A **Grant** (person, group, tag, or public link) records permissions (`read`, `update`, `create`, `delete`, `share`), expiry, optional hashed link password, and members who left.
- A **Device** records app name, scoped permissions, hashed app password, last-used timestamp, and remote-wipe state.
- A **Version** and **Trashed** entry track blob keys, sizes, labels, and retention deadlines so deletions always reclaim storage.

## Constraints & non-goals

- **Never** lose acknowledged writes on crash, **never** leave orphaned storage blobs after retention purge, and **never** allow a reshare to exceed the giver's remaining permissions.
- **Never** auto-enable unrequested external network calls (like OpenGraph link previews) without explicit consent.
- **Non-goals for this release:** PHP plugin compatibility, federated multi-server shares, and CalDAV/CardDAV (kept separate from Files).

## Measures

- **Snappy:** Checking that nothing changed returns in under 5 ms via root `etag`; listing 100 folders completes in under 500 ms.
- **Reliable:** 100% of acknowledged writes survive simulated crash recovery; 0 orphaned blobs remain after user/version purge.
- **Compatible:** Every WebDAV/OCS request matches the Nextcloud 32 oracle contract without breaking existing desktop/mobile sync clients.
