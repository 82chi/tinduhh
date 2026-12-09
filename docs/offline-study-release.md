# Phase 8 offline study

## Storage and authentication

The worker stores the pre-rendered public shell and versioned Nuxt JavaScript and CSS. Study endpoints, credentials, password reset pages, and invitation pages go to the network directly. Each authenticated account gets its own IndexedDB database for checkpoints and vocabulary. The existing account-scoped Web Storage outbox stays compatible with prior releases.

An authenticated server response sets a browser binding that cannot authorize API requests. Offline startup requires that binding, the same account epoch, and a lease verified within the past 24 hours. The server still checks the real HttpOnly session and its RLS identity for each API request. A device sign-out closes local access immediately; if it is offline, the server session cannot be physically revoked until the device connects or the session expires. The browser sign-out marker prevents this browser from using its old session. Reauthentication with the same account preserves its pending work. Clearing site data or OS eviction can remove work that has not reached the server.

## Study and vocabulary synchronization

A command is written to the existing outbox before local apply. Once a valid receipt arrives, an acknowledged copy is kept until IndexedDB has a server checkpoint that subsumes it. Startup merges pending and acknowledged operations in revision order and deduplicates IDs. Conflicting commands are retained in the existing held outbox and never rewritten against a different card. Starting a new Prestige offline uses only a complete catalog tied to the checkpoint generation. The server rejects that command if the catalog changed before it was applied.

A revision probe precedes upload when restoring from a device checkpoint. Without a revision change, the app needs no full study response. With a change, the existing versioned and chunked snapshot flow runs. The catalog endpoint pages word IDs and row versions, then sends bodies only for missing or changed versions. Partial catalog downloads remain usable by ID, but a new catalog is marked complete only after its manifest is processed. These reads use the existing catalog lock and RLS-capable account transaction. Each response has a 512 KiB budget. No SQL migrations or additional service plans are needed.

## Local diagnostics

The origin has a bounded ring of up to 64 diagnostic events in `tinduh.offline.metrics.v1`. It stays on the device. Events record readiness source and duration, outbox synchronization, downloads, pending counts, retries, recovery, and local vote time. Build metadata is included where available. Home Screen mode and a verified Nectellar referrer have explicit labels; all other indistinguishable routes are recorded as unknown. Bootstrap failures retain a Phase 7 Sync ID and the current stage. No email, credentials, invitation URL, or raw referrer is stored in diagnostic events. The ring supports recent device-session diagnostics; there is no fleet-wide collection or long-term retention.

## Release and recovery

1. Verify the release SHA against the protected Preview. On an actual iPhone, train once online and allow the catalog download to finish. Reopen from the Home Screen in airplane mode and submit a test decision in Preview. Restore connectivity and verify that it sends once. Repeat for Safari and the LINE or Nectellar path as separate browser contexts where applicable.
2. At release time, take a fresh encrypted backup and verify a restore on a separate PostgreSQL instance. Record the current production alias, deployment ID, and flags. Reconcile the Owner checkpoint, request receipts, catalog, outstanding user operations and account counts using read-only checks before and after promotion.
3. After explicit production approval, build the tested source as a staged production deployment. Verify the exact commit, origin and flags before assigning the production alias. Confirm online startup, authenticated and guest access, catalog responses, and the existing account and invitation paths. Verify repeat startup with an existing Owner session.
4. For a regression, redeploy this compatible revision with `TINDUH_OFFLINE_FIRST=false`. It stops granting offline leases and stops catalog downloads, while retaining the same command and receipt formats. Cached clients stop being granted offline access after revalidation; a disconnected client can retain its existing lease for up to 24 hours. Keep IndexedDB and the outbox during recovery.
5. Roll back to a pre-Phase 8 artifact only after guarded Prestige commands are reconciled. Old servers do not account for the optional catalog generation field in request fingerprints. A worker that sees the earlier version online drops only its public shell cache and unregisters. Do not advise users to clear site data while operations are pending.
