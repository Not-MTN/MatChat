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

## Blob

Create and connect a Vercel Blob store to the same Vercel project and environment.
Provide `BLOB_READ_WRITE_TOKEN`, or the supported `BLOB_STORE_ID` plus Vercel
OIDC configuration, and set `BLOB_ACCESS` to match the store's actual mode.
Set `STORAGE_BACKEND=blob` if all new uploads must go to Blob: without it the
normal backend chain can fall back to Postgres, S3 or local storage. Forcing a
backend also restricts reads to that backend: migrate or preserve access to old
objects before changing it on an existing installation. Blob pools and existing
objects have their own routing rules, documented in `docs/FILE_STORAGE_SETUP.md`.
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
