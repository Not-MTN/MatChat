# Neon, Vercel Blob and realtime deployment

This repository contains integrations, not accounts or live connections. A project
operator must connect and configure the services in each Vercel environment and
redeploy. Do not commit credentials or paste them into issue reports.

## Database

Connect a Neon database and set `DATABASE_URL` to its connection URL in Vercel.
Set `BETTER_AUTH_SECRET` to a securely generated secret and `BETTER_AUTH_URL` to
the deployed HTTPS origin. Configure transactional email separately if sign-up
and recovery email are required. Production is not the seeded demo: do not set
`MATCHAT_DEMO` or `NEXT_PUBLIC_MATCHAT_DEMO` there. The production build's
migration script applies the committed migrations when a database is configured;
check the deployment logs and migration state before serving users. Database
access, migrations, data durability and quotas must be verified on the actual
Neon project. See `.env.example` and `docs/FILE_STORAGE_SETUP.md`.

### Rolling out migrations 0052–0055

These four migrations add `direct_call_history`, `message_reminders`, the poll
`anonymous`/`closes_at` columns and an index on `voice_room_signals`. Nothing in
the app reads them until the code is deployed, and the code does not create them,
so apply them **before** the first request of the new build and expect this:

* 0052 creates `voice_room_signals_incoming_idx` on an existing table that takes a
  write per heartbeat during a call. `CREATE INDEX` (not `CONCURRENTLY`, which
  cannot run inside the migrator's transaction) holds a write lock on that table
  for the duration — milliseconds on a small instance, seconds on a large one.
  Apply it in a quiet window rather than mid-call, and check
  `pg_stat_activity` for a blocked `INSERT` afterwards rather than assuming.
* 0054 backfills `polls.anonymous = true` for every poll that already exists. That
  is deliberate: ballots cast before this build were cast under a poll that showed
  nobody's name, and a `false` default would publish those names the moment the
  tally started listing voters. Only polls created after the migration can choose
  to show them. The statement carries a fixed `created_at` cutoff because the
  Vercel build runner replays **every** `.sql` file on **every** deploy (there is no
  journal — see `[migrate] … using file-based push` in the build log), so any data
  statement in this directory must be idempotent by construction, not by hope.
* 0052–0055 are additive, so a rollback of the *code* is safe without reversing
  them; the reverse is not true, so do not run the new build against a database
  that has not been migrated.

Verify `select * from drizzle.__drizzle_migrations order by id desc limit 4;`
afterwards, and confirm the cleanup job has run once (`job_runs`) so the new
retention sweeps are live.

## Blob

Create and connect a Vercel Blob store to the same Vercel project and environment.
Provide `BLOB_READ_WRITE_TOKEN`, or the supported `BLOB_STORE_ID` plus Vercel
OIDC configuration, and set `BLOB_ACCESS` to match the store's actual mode.
Set `STORAGE_BACKEND=blob` if all new uploads must go to Blob: without it the
normal backend chain can fall back to Postgres, S3 or local storage. Forcing a
backend also restricts reads to that backend: migrate or preserve access to old
objects before changing it on an existing installation. Blob pools and existing
objects have their own routing rules, documented in `docs/FILE_STORAGE_SETUP.md`.
`NEXT_PUBLIC_VERCEL_BLOB_API_URL` must be unset for the build: Next inlines it
into the client bundle, which decides where browsers POST upload credentials, and
no server-side check can undo that afterwards — `npm run check:build` refuses to
ship a build where it is set. The server-side twin (`VERCEL_BLOB_API_URL`) is
dropped by a production process at startup (`lib/blob-sdk-host.ts`).
Prefer private storage for chat attachments;
public Blob URLs can be read by anyone holding the URL. Verify upload and
participant-authorized download after deployment. An environment variable or a
health diagnostic showing a store is configured does not prove it is reachable.

## Realtime

The browser connects to the same-origin `/api/events` SSE endpoint. The local
server bus sends an immediate hint; the Neon-backed event table is polled every
1.5 seconds for cross-instance delivery and reconnect replay. Clients re-read
through authenticated endpoints, and fallback polling and activity checks help
recover changes. Local hints no longer advance the durable cursor, avoiding one
way an event from another instance could be skipped. Notifications can repeat.

This is best-effort near realtime, not a guarantee that every screen or event is
instant or exactly once: sequence allocation can precede commit, event writes
are separate from mutations, retention is finite, functions and connections
expire, and database, network, browser and autoplay constraints add delay. A
larger deployment incurs a database poll per active stream, so measure Neon and
Vercel quotas and cost under expected load. Guaranteed low latency or ordered,
exactly-once events would require a different delivery design and infrastructure.

## Operator checks

After deploying, check authenticated health diagnostics with `HEALTH_REPORT_TOKEN`,
verify migrations and the actual Blob backend, then exercise uploads, private
reads, two browser sessions on separate instances, reconnect/replay, listening
together, and suspension. Health configuration hints are not connection proofs.
Do not rely on the local demo or an in-process bus as evidence of a live Neon or
Blob connection.

### Resumable Blob transfers: deployment requirements and limitations

For files at least 10 MiB, MatChat can resume an interrupted direct multipart
upload on the same browser after reselecting the same file, while its upload
intent remains valid (one hour). This currently applies **only** to Blob stores
with a read-write token and an explicit matching `<pool>_BLOB_ACCESS` (or
`BLOB_ACCESS` for the primary store). An experimental OIDC-only path can be
opted into with `BLOB_OIDC_RESUMABLE=1` and a matching explicit access mode;
it uses a short-lived presigned multipart URL and has only been protocol-stub
verified, not tested against a real Blob store or browser CORS. The browser keeps the upload ID, part
ETags and hashes locally, not credentials or file bytes; each reused part is
hashed again. Credentials are key-scoped and refreshed as needed. Browsers with
Web Locks prevent simultaneous attempts for the same file across tabs; on older
browsers without Web Locks, avoid uploading the same file in multiple tabs. Other storage
configurations, including S3, OIDC-only Blob when the experiment is disabled,
local/database proxy and secret
attachments, still restart instead. Secret uploads are freshly encrypted each
attempt; caching plaintext or encryption material to simulate resume is unsafe.

Cancellation removes local resume metadata, but the Blob client API used here
has no multipart-abort operation. The application cannot currently guarantee
prompt deletion of incomplete provider sessions. Confirm the provider's current
lifecycle and billing behavior before enabling this for production. Expired
intent/object cleanup is separate from incomplete multipart-session cleanup.

Before relying on this flow, use a **disposable non-production store** to test
both access modes actually used by your deployment and the store's browser CORS
policy. Interrupt after at least one part, reselect the same file, and verify the
finished bytes; repeat with changed middle bytes, expired credentials, an expired
intent, cancellation, a denied membership, and a lost completion response. Check
provider-side incomplete-session cleanup and billing independently. The repo's
protocol test uses the real Blob SDK with a local mock, not the live service.
