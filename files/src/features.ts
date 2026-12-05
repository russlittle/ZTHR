/**
 * Single source of truth for Files' feature catalog.
 * Rendered in-app at /apps/files/about and verified against repo docs by tools/docs-check.ts and test/docs.test.ts.
 */
export interface Feature {
  readonly id: string;
  readonly category: 'Core Sync & Storage' | 'Sharing & Collaboration' | 'Community Features' | 'Security & Admin';
  readonly title: string;
  readonly summary: string;
  readonly surface: string;
}

export const FEATURES: readonly Feature[] = [
  {
    id: 'webdav-chunked',
    category: 'Core Sync & Storage',
    title: 'WebDAV & Chunked Upload v2',
    summary: 'Compatible with unchanged Nextcloud Desktop, Android, iOS, and WebDAV clients; resumable out-of-order chunks with up-front quota checks.',
    surface: '/remote.php/dav/files/<user>, /remote.php/dav/uploads/<user>',
  },
  {
    id: 'delta-sync',
    category: 'Community Features',
    title: 'Binary Delta-Sync Patching',
    summary: 'Partial byte-range PATCH splices changed bytes into existing files while keeping the prior copy as a version.',
    surface: 'PATCH /remote.php/dav/files/<user>/<path>',
  },
  {
    id: 'checksums',
    category: 'Community Features',
    title: 'End-to-End File Checksums',
    summary: 'Computes, verifies, and returns SHA256, SHA1, MD5, and ADLER32 checksums via OC-Checksum.',
    surface: 'OC-Checksum header & <oc:checksums>',
  },
  {
    id: 'upload-date',
    category: 'Community Features',
    title: 'Upload Date Tracking & Sorting',
    summary: 'Records uploadedAt separately from mtime, exposes nc:upload_time, and sorts by Name, Size, Modified, or Uploaded.',
    surface: '/apps/files?sort=uploaded, <nc:upload_time>',
  },
  {
    id: 'tags',
    category: 'Community Features',
    title: 'File & Folder Tags',
    summary: 'Tag items in the web UI, WebDAV (oc:tags PROPFIND/PROPPATCH), or OCS API and filter by tag.',
    surface: '/apps/files?tag=..., /ocs/v2.php/apps/files/api/v1/tags',
  },
  {
    id: 'folder-zip',
    category: 'Community Features',
    title: 'Folder-as-ZIP Download',
    summary: 'Stream any folder as a ZIP archive with admin toggle (FILES_DISABLE_ZIP) and configurable size cap.',
    surface: '/apps/files/zip?dir=...',
  },
  {
    id: 'previews',
    category: 'Community Features',
    title: 'Safe Image & Text Previews',
    summary: 'Sandboxed SVG text previews and nosniff image thumbnails for common formats.',
    surface: '/apps/files/preview, /index.php/core/preview',
  },
  {
    id: 'cors-webdav',
    category: 'Community Features',
    title: 'Configurable WebDAV & OCS CORS',
    summary: 'Origin-scoped CORS headers for browser WebDAV tools via FILES_CORS_ORIGINS.',
    surface: 'FILES_CORS_ORIGINS',
  },
  {
    id: 'change-feed',
    category: 'Community Features',
    title: 'Incremental Change-Feed Cursor',
    summary: 'Lightweight change polling endpoint returning only nodes touched since a sequence cursor.',
    surface: '/ocs/v2.php/apps/files/api/v1/changes?since=<seq>',
  },
  {
    id: 'versions-trash',
    category: 'Core Sync & Storage',
    title: 'Labelled Versions & Trash Retention',
    summary: 'Overwrites keep labelled versions; deletes move to trash with same-ID restore and automatic retention sweeps.',
    surface: '/remote.php/dav/versions/<user>, /remote.php/dav/trashbin/<user>',
  },
  {
    id: 'sharing-ocs',
    category: 'Sharing & Collaboration',
    title: 'Person, Group & Public Link Shares',
    summary: 'OCS v1/v2 sharing where reshares never exceed giver permissions; edit link passwords and expiry in the web UI.',
    surface: '/ocs/v2.php/apps/files_sharing/api/v1/shares, /apps/files/share/update',
  },
  {
    id: 'scoped-tokens',
    category: 'Security & Admin',
    title: 'Scoped App Passwords & Remote Wipe',
    summary: 'Issue per-device app passwords with optional read-only or folder-prefix scope, and remotely wipe lost devices.',
    surface: '/ocs/v2.php/core/getapppassword, /apps/files/devices',
  },
  {
    id: 'login-rename',
    category: 'Security & Admin',
    title: 'Atomic Login-Name Rename',
    summary: 'Rename a user login without breaking file IDs, shares, versions, or device tokens.',
    surface: 'POST /ocs/v2.php/cloud/users/<id>/rename',
  },
  {
    id: 'group-admins',
    category: 'Security & Admin',
    title: 'Delegated Group-Admin Management',
    summary: 'Delegate group membership management to non-admin group admins.',
    surface: '/apps/files/groups, /ocs/v2.php/cloud/users/<id>/groupadmin',
  },
  {
    id: 'durability',
    category: 'Security & Admin',
    title: 'Crash-Safe WAL & Zero Orphaned Blobs',
    summary: 'Write-ahead log flushed before acknowledgements, scrypt passwords, strict CSP/CSRF, and full blob cleanup on purge.',
    surface: 'disk / Cloud Storage (GCS)',
  },
];
