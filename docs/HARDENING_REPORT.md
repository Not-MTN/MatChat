# MatChat Production Hardening Report

> Historical session report: the branch, versions, dependency counts, test totals and
> feature status below describe the earlier snapshot, not the current tree. See
> the current implementation and topic-specific docs for present behavior and limitations.

Working branch `arena/01a07d03-matchat`, HEAD `abbf7c0`. Phases 0–17 are implemented and verified,
and so is the feature round that followed them, 18(a)–(f).
Every claim below is something that was run in this session against this tree, not something
intended. Where a phase could not be fully verified here (no cloud credentials, no GitHub
workflow-push rights), that limit is stated in §16 rather than glossed over.

## 1. Result

MatChat went from "a feature-complete chat app that could not safely be exposed" to an app that
fails closed in production, authorizes every read and write in SQL, uploads large media without
routing bytes through a serverless function, recovers realtime state after a disconnect, cleans up
after itself idempotently, ships 1,384 + 449 + 32 in-process checks plus four end-to-end suites
(41 / 20 / 116 / 44 checks) against a running server, and logs nothing secret. No rewrite, no
architecture swap, no removed feature. Runtime dependencies went **34 → 16** against `main`: 17
packages deleted, 2 demoted to `devDependencies` (`drizzle-kit`, `@types/web-push` — neither
belongs in a deployed install), and exactly one added, `@aws-sdk/s3-request-presigner`, which the
direct-to-storage upload path needs and nothing else in the app can substitute for.

The 18 round is what turned four half-features into whole ones: two-step recovery codes that can
actually be spent and printed once; quiet hours that hold a notification instead of dropping it;
polls whose counts come from the ballots; location pins with a caption that becomes the place
label; a per-chat export that reads through the same reader the app does; "send at 09:00" in a
queue table with a per-minute sweep; abuse reports with an operator queue and no fake suspend
button; one-level threads that take replies out of the chat line only where the caller asks; and
undo-send, which is a delay on the device rather than a retract on the server. Six migrations
(`0022`–`0025`), no new dependency, and every one of them verified by an assertion that fails if
the behaviour regresses.

## 2. Where it started

The audited state (before Phase 1) had: a fallback signing secret that silently generated a key
when `BETTER_AUTH_SECRET` was missing; email verification and password reset that logged tokens;
uploads through the API route with no size/type/authorization ceiling; a single-instance in-memory
realtime map with no replay; no cron scheduling contract; no rate limits on credential routes;
unvirtualized long message lists with per-message fan-out queries; a link-preview fetcher that
would happily request `169.254.169.254`; `console.log` calls that could print a message body; and
no automated checks beyond a type check. `docs/` had four setup guides that described variables the
code did not read, and no CI.

## 3. What changed, phase by phase

| Phase | Change | Evidence |
|---|---|---|
| 1 | Removed every fallback secret; production refuses to boot without `BETTER_AUTH_SECRET`/`CRON_SECRET`; session, CSRF and revocation paths closed; server-side authorization for every chat-scoped read/write | `verify:auth` 32 checks; `audit:routes` |
| 2 | Email verification + password reset: single-use expiring tokens, hash-at-rest, no enumeration, no token logging, old sessions revoked on reset; provider behind one interface (`EMAIL_PROVIDER`) | `e2e-recovery.sh` 44 checks, §7–§9 of `verify.ts` |
| 3 | CI workflow (install, typecheck, lint, migrations, schema parity, limits audit, unit, integration, build, build-output, e2e) + the harnesses it runs | `.github/workflows/ci.yml` (see §16 item 1) |
| 4 | Direct-to-storage uploads: init → PUT → complete handshake, server-minted object keys, type/size/authz validation, orphan GC; proxied path only as a fallback | `e2e-uploads.sh` 20 checks; §"uploads" in `verify.ts` |
| 5 | Multi-instance realtime: `chat_events` with a monotonic cursor, replay after `lastKnownEventId`, per-viewer SQL scoping, in-process fallback only when the table is missing | §5 realtime checks; SSE assertions in `e2e-features.sh` |
| 6 | Cron cleanup: one endpoint, `CRON_SECRET`, per-job status rows, every step idempotent (re-running costs nothing and duplicates nothing) | `jobs:cleanup` + job-status checks; `verify.ts` job section |
| 7 | Virtualized message/chat lists; removed N+1 fan-out; index audit that fails the build when a `WHERE` clause has no usable index | `verify:schema` "183 clauses checked"; `ui-verify.ts` virtualization section |
| 8 | Link handling: scheme allowlist, metadata stripped, SSRF-safe preview fetch (private/loopback/link-local/CGNAT refused at DNS *and* address level), preview cache + prune | `verify.ts` link sections; live probes in Phase 15 |
| 9 | Send state `pending/sent/failed` with retry, attempt-key dedup, optimistic UI reconciliation | `ui-verify.ts` send-state sections |
| 10 | Hardened all 63 API routes: one body-reading funnel (`readBody`/`readQuery`), zod on every input, uniform error shapes, no `req.json()` outside the funnel | `audit:routes` |
| 11 | Per-operation rate limits: 34 buckets, credential buckets fail **closed**, mutating-route coverage audited by script | `verify:limits` "47 mutating and limited, 2 mutating and exempt with a reason, 14 read-only" |
| 12 | Web Push: payload fitted to the 4096-byte ceiling, failures classified prune/retry/drop, `syncPushRegistration()` repairs post-rotation subscriptions | `verify.ts` §28 (37 checks), `ui-verify.ts` §30 (22) |
| 13 | Observability: per-request correlation ids bound at `resolveSession`, all 49 server `console.*` sites moved to a redacting JSON logger with a stable `code` vocabulary, cause chains flattened, in-process counters at `/api/health` behind a token | §29 (52 checks); a source scan fails the build if `lib/**`, `app/api/**`, `instrumentation.ts` touch `console.*` |
| 14 | Deployment validation: `.env.example` completed (47 names) and *verified in both directions* against the code, docs audit that resolves every reference in the repo, build-output checker, the `next.config.ts` body ceiling, and a `vercel.json` the platform will actually accept (see row “Deploy”) | `verify.ts` §26, §40; `check-build-output.mjs` |
| 15 | Attacker-minded pass: push-subscription endpoints are now an SSRF surface and are policed (https-only, port 443, no credentials, no private/metadata resolution, escape hatch `PUSH_ALLOWED_ENDPOINT_HOSTS`); 1 MiB cap on every JSON body, counted against the stream so a chunked body without `Content-Length` is also refused; the security scanner became self-testing (each rule must prove it fires on its own probe) after one rule was found dead | §30 (64 checks), scanner output "16 rules … proven to fire", and the live probes quoted in §14 |
| 16 | Regression: `npm run check` twice back-to-back, every e2e suite twice, no test deleted or weakened; one earlier harness assertion retired as wrong-by-construction (it asserted a 403 where the product deliberately answers `200 {message:null}`) | §14 |
| 17 | Feature pass: 26 of 63 routes had never been called over HTTP. `scripts/e2e-features.sh` now drives all of them — pinning, pin reordering, reactions, forwarding, timed media, reply context, group/channel invites, roles, membership, contact sync, email verification state, login history, sessions, the upload intent handshake — and then re-runs the sensitive ones as a non-participant and as an anonymous caller | 90 checks, twice, 0 failures |
| 18(a) | Recovery codes (hashed at rest, one spend each, printed once, rotate-to-revoke), quiet hours that hold pushes rather than drop them, polls stored as ballots (`polls` + `poll_votes`, one ballot per option per person, re-voting replaces), location pins with a caption-as-label and a client-side accuracy note | `verify.ts` §32–§34 (76 checks: spend-once codes, owner-only listing, the tz-aware quiet window, ballots and closing), `verify:ui` §31 (poll and location bubbles with no server at all), migration `0022` |
| 18(b) | Chat export as JSON or plain text through **the same keyset reader and hydrator the thread uses** (so an export cannot contain a row the app would not show), streamed, filename filtered against header injection, no storage key or signed URL in the file; scheduled sends in `scheduled_messages`, delivered by a per-minute sweep with a lease, an attempt ceiling and idempotency by queue-row id; one shared `requireCronSecret` for both cron routes | `verify.ts` §35–§36, migration `0023`; the paging tests found and fixed three real export bugs |
| 18(c–d) | Abuse reports (six fixed reasons, optional note, dedupe that refreshes an open ticket) and an admin queue that reads one message, logs every open, and offers exactly two dispositions; `platform_role` reachable only by SQL, and deliberately **no** suspend button | `verify.ts` §37, `verify:ui` §32, migration `0024`, `docs/MODERATION.md` |
| 18(e) | Threads: `messages.parent_message_id` with a self-referencing `ON DELETE SET NULL` FK and `messages_thread_idx`, `GET /api/messages?rootOnly=1` for the chat line, `GET /api/messages/thread` for a page of replies with the root, nested targets flattened to the root, one 404 shape for every kind of miss, and a panel that reuses the real bubbles | `verify.ts` §38, `verify:ui` §33, `e2e-features.sh` (26 thread + idempotency checks over HTTP), migration `0025` |
| 18(f) | Undo send: 0/3/5/10 s in front of the POST, held on the device only — nothing enters a cache until the send dispatches, a second send discharges the held one, `pagehide` flushes over `keepalive`, unmounting sends, retries opt out | `verify.ts` §39 (52 checks), `verify:ui` §34 (30 checks on real timers), no migration and no new endpoint |
| 18(×) | The CI workflow moved to `docs/ci.yml` after a sandbox reset deleted the only copy and a re-test proved GitHub refuses an App writing workflow files; §26 asserts the template runs all 16 steps and that an installed copy is byte-identical | `verify.ts` §26, §16 item 1 |
| Deploy | The red Vercel check from §16 was diagnosed rather than left red: `vercel.json` declared `crons` with `0 * * * *`, and Vercel validates cron schedules when it *accepts* a deployment — on Hobby any expression that can fire more than once a day is refused there, so nothing built and nothing shipped. Fourteen consecutive commits failed four seconds after their push, while `next build` stayed green locally, because the failure is a plan limit in the platform's config validator, not a defect in the tree. The block is gone; cadence is now an explicit operator choice (Pro, or an external caller) written down in `docs/JOB_SCHEDULING.md` | `verify.ts` §40 (24 checks, sabotage-tested: re-adding `"schedule": "0 * * * *"` turns exactly two of them red); status history on GitHub: every `crons`-bearing commit `failure`, the last cron-free commit `success` |

**Phase 17's one real finding.** The suite was run against a live `next start` booted with a
truncated `VAPID_PUBLIC_KEY`. The log filled with `unhandledRejection: Vapid public key should be
65 bytes long when decoded` — once per message send, forever. `pushEnabled()` had answered "yes"
to a key pair that merely *existed*; the browser was handed a public key it could never subscribe
with, and `web-push` threw while being configured inside a fire-and-forget send where nobody was
waiting to catch it (the module's own docblock promised "never throws"). Now `lib/push.ts` checks
both halves (65-byte public, 32-byte private, base64url), treats a malformed pair as *off* exactly
as a missing one does, but logs it once (`vapid_key_unusable`, byte counts only, never key material)
and counts `push.key_unusable`; `configure()` catches and latches web-push's own refusal instead of
rethrowing. Live after the fix, with the same broken env: `/api/push/subscribe` →
`{"enabled":false,"publicKey":null}`, one log line, zero unhandled rejections. `verify.ts` §31
(23 checks) pins all of it, including "a send never surfaces an unhandled rejection".

## 4. Security

- No fallback secrets anywhere. A production process without `BETTER_AUTH_SECRET`/`CRON_SECRET`
  refuses to start; a development process says so in one log line and uses an ephemeral key that
  cannot survive a restart (and never silently becomes a production key).
- Every chat-scoped read and write is authorized **in SQL**, not in the handler, so a route cannot
  be written that forgets the check (`isParticipant`, `canReadObjectKey`, viewer-scoped
  `listEventsAfter`).
- One body funnel: `readBody`/`readQuery` in `lib/api.ts`; 1 MiB JSON ceiling enforced on a counted
  stream (a 2 MiB body is refused with `Content-Length` *and* chunked without it); the only two
  direct body reads are `uploads` (`formData`, with its own pre-parse ceiling → 413) and the tiny
  read-receipt `text()` path.
- Object keys are minted server-side (kind folder, owner id, random leaf); `app/api/files/[...key]`
  serves participant-scoped bytes with `nosniff`, a sandbox CSP, SVG downgraded to an opaque
  download, and range handling. No traversal surface: keys are generated, not accepted.
- A scanner (`scripts/security-scan.ts`, 16 rules over 167 files) runs in `npm run check` and every
  rule must demonstrate it fires on a probe — so a dead pattern is a build failure, not a green
  check. It skips its own source; log-field rules are code-only so the tests describing them do
  not become findings.
- Deliberately unchanged after review: `/api/migrate` (opt-in `ALLOW_RUNTIME_MIGRATIONS=1`, 404
  otherwise, `timingSafeEqual`), the demo-mode gate (`MATCHAT_DEMO=1` **and** no `DATABASE_URL`),
  `lib/safe-redirect.ts`, cookie attributes in `lib/auth.ts`, `lib/two-step.ts`, the single
  `dangerouslySetInnerHTML` (an all-caps theme bootstrap script), zero `Math.random()` in app code.

## 5. Authentication, sessions, CSRF, revocation

better-auth owns credential verification; the app owns policy: httpOnly + `secure` + `lax`
cookies with `useSecureCookies` explicit, a 2FA/one-step gate (`gateTwoStep`) in front of every
security-changing route, session revocation on password change (with a "your password was changed"
mail) and on account deletion, a login ledger (`/api/security/login-history`) that is the source of
truth for failed attempts (better-auth emits no log line for those by design), and
`/api/security/sessions` that marks the session the request is riding on. CSRF: same-site cookies
plus the `Origin` check the API requires for state-changing calls — the e2e harness has to send
that header or it gets no cookie, which is the assertion working. Credential routes are limited
(sign-in 8/10 min, per-IP 1200/hour) and fail **closed** if the counter table is unavailable.

## 6. Email verification and password reset

Verification and reset tokens are random, hashed at rest, single-use, and expire; redemption
consumes the row before the password changes, so a replay gets 400 rather than a second reset.
Requests are enumeration-free by construction: the same 200-shaped answer whether or not the
address exists, with a rate limit that distinguishes nothing to an attacker. No token is ever
placed in a log line — the logger's redaction plus the route's own refusal to echo. Providers sit
behind one interface (`resend | postmark | sendgrid | outbox`); the outbox provider is what CI and
the e2e recovery suite read, and an unconfigured provider **refuses to send** and logs
`mail_provider_unconfigured` instead of inventing credentials. `docs/EMAIL_SETUP.md` states the
contract, including the SPF/DKIM expectations, and §26 of the harness fails if `.env.example`,
docs and code disagree in either direction.

## 7. Uploads and storage (200 MB on Vercel)

The limit was never lowered; the bytes stopped going through the function. `/api/uploads/init`
returns either a presigned direct `PUT` (S3-compatible or Vercel Blob, when credentials exist) or
an explicit `mode:"proxy"` with the real ceiling and a `maxBytesLabel`; the client uploads to
storage, then `/api/uploads/complete` re-verifies the stored object's size and content type and
binds it to the chat. Content type is decided by the server from sniffed magic bytes plus the
attachment kind, not from the client's MIME string. Every object key lives under a per-owner
prefix and reads are participant-scoped. Orphans are collected by the same idempotent cleanup job
(`uploads.objects-removed` / `uploads.rows-removed` / `uploads.retries-deferred`), with a 24 h TTL
on completed-but-unbound uploads. The proxied path stays for local/demo use, capped at 30 MB — and
`docs/FILE_STORAGE_SETUP.md` documents the bucket CORS rule without which a "direct" upload
silently degrades to the proxy, which is the failure that must not be discovered in production.

## 8. Realtime

One SSE endpoint (`/api/events`) per user, backed by `chat_events` with a monotonic id; the
`ready` frame hands the client a cursor, and a reconnect passes `after=<cursor>` to replay exactly
what was missed, filtered by viewer in SQL so a replay cannot disclose a chat the subscriber left.
Typing indicators and read receipts travel as ephemeral events, pruned by the cleanup job. When the
table is missing (un-migrated database) the server logs `events_table_missing` and runs in-process
rather than pretending to be multi-instance. `e2e-features.sh` asserts the live stream emits the
ready frame, carries a numeric cursor, delivers a participant's message, and resumes with that
cursor over a second connection.

## 9. Background jobs and idempotency

`/api/cron/cleanup` (and `npm run jobs:cleanup`, and an opt-in in-process interval) run the same
numbered steps: expire timed media, prune tokens/sessions/stale rate rows, trim typing and event
content, delete expired invites, prune login events and previews, sweep orphaned uploads. Every
step is a `DELETE … WHERE` or a state transition that is safe to repeat; each job records a status
row (`lastFinishedAt`, `consecutiveFailures`, `totalRuns`) that `/api/health` reports. Running the
job twice in a row changes nothing the second time — asserted, not assumed. A misconfigured
scheduler cannot use it as a privileged write: `CRON_SECRET` is compared with `timingSafeEqual`, and
the route 404s when unset rather than advertising itself.

## 10. Performance

Message lists are virtualized against measured scroll anchoring; the chat list memoizes so an
unrelated re-render costs 10–20 ms instead of 250–300 ms on the same fixture (measured in
`ui-verify.ts`). Per-message fan-out (reactions, views, receipts, pinned flags) became batched
queries: the query counter in `verify.ts` fails a section whose statement count grows, so an
accidental N+1 is a build failure. The schema audit reads real Postgres index metadata
(`getTableConfig`) — not a regex over the file — and verifies that every one of 183 `WHERE`
clauses in the data layer has a usable index; 40 index definitions ship in `db/schema.ts` across
23 tables, chained through 22 migrations whose snapshots must agree with the schema.

## 11. Links, previews and rate limiting

Untrusted link handling: schemes restricted to http/https, user info rejected, previews fetched
server-side only to public addresses (refusing loopback, RFC1918, link-local, CGNAT and cloud
metadata both by address and by what the hostname resolves to), size-capped, cached with a TTL and
pruned by the cleanup job. The same policy is what push subscriptions are checked against
(`lib/link-preview.ts` is the single source of "is this reachable and public"), so the two SSRF
surfaces cannot drift apart. Rate limiting is 34 named buckets, applied by `enforceLimit` in the
route, with per-bucket keys (`user:<id>` or IP) and a documented reason for each exemption;
`verify:limits` audits all 63 routes and reports "47 mutating and limited, 2 mutating and exempt
with a reason, 14 read-only". 429 responses carry a body explaining the limit and a retry hint —
and the harness deliberately trips one (`e2e-recovery.sh`'s last section) to prove both halves:
the block, and that a *correct* credential still works while other attempts are throttled.

## 12. Delivery: send state, retries, push

Outgoing messages have real state: `pending` → `sent`, or `failed` with a retry that reuses an
attempt key so a double retry cannot double-post (the sender's row carries the key back —
asserted). Incoming delivery is durable first (the message row, then the event, then best-effort
push), so a lost push is never a lost message. Push payloads are fitted to the 4096-byte ceiling
every push service enforces; failures are classified `prune` (dead subscription — delete it),
`retry` (once), or `drop`; `syncPushRegistration()` runs once per authenticated load and repairs a
subscription orphaned by a VAPID rotation or cleared browser data. Endpoint policy is
delivery-blocking, not storage-only: an endpoint that resolves privately is refused at subscribe
time with one generic 400 (the reason goes to the log, with the host omitted) and re-checked
synchronously at send time, counted as `push.endpoint_refused`, without pruning the row — because a
transient DNS answer is not evidence the user's subscription is dead.

## 13. Observability

`lib/log.ts` is the only file permitted to touch `console.*`; a source scan in `verify.ts` §29
enforces that over `lib/**`, `app/api/**` and `instrumentation.ts`. Lines are JSON with a stable
`code` vocabulary (`secret_loaded`, `vapid_key_unusable`, `push_endpoint_refused`,
`mail_provider_unconfigured`, `job_ran`, …), a per-request id bound at `resolveSession` (a
caller-supplied `requestId` field cannot re-attribute a line), redaction of credential-shaped keys
and connection strings inside free text, and Error cause chains flattened instead of truncated.
The scrubber is iterative (it used to overflow the stack on a self-referencing object *inside the
error handler*). `/api/health` exposes `diagnostics.metrics` — counters like `push.sent`,
`push.retry`, `push.pruned`, `push.endpoint_refused`, `push.key_unusable` — only behind
`HEALTH_REPORT_TOKEN`. Deliberately not done: an external sink, Prometheus/OTel, a `x-request-id`
plumbing sweep over 63 route files. `docs/OBSERVABILITY.md` explains what each counter is for.

## 14. Testing and verification — exact results

Run in this session against this tree:

```
npm run check            exit 0, twice back-to-back, identical results
  typecheck              clean
  lint                   clean (0 warnings)
  check:migrations       migrations: 26 entries and 26 files agree, snapshots chain to the
                         current schema, 26 files parse with balanced statements
  verify:schema          schema parity: 28 tables and every migrated column match db/schema.ts;
                         every WHERE clause in the data layer has a usable index (187 checked)
  verify:limits          rate-limit coverage: 78 routes — 57 mutating and limited,
                         3 mutating and exempt with a reason, 18 read-only
  verify                 ✅ ALL 1384 CHECKS PASSED   (40 numbered sections)
  verify:ui              ✅ ALL 449 UI CHECKS PASSED  (34 numbered sections)
  verify:auth            32/32 checks passed
  audit:routes           audited 78 API routes (73 session-gated, 5 allowlisted public) — no findings
  audit:security         scanned 203 files against 16 rules (every pattern proven to fire by its
                         own probe) — no findings
npm run build            next build + check-build-output + vercel-migrate: clean,
                         BUILD_ID tLAzr1KS_9FnCITxhaTAN, 88 routes (78 API), nothing dynamic prerendered
scripts/e2e-smoke.sh     PASS=41 FAIL=0     (with CRON_SECRET; 37/0 without, which it reports)
scripts/e2e-uploads.sh   PASS=20 FAIL=0
scripts/e2e-features.sh  PASS=116 FAIL=0    (run twice, both 116/0)
scripts/e2e-recovery.sh  PASS=44 FAIL=0
```

Determinism: the two `npm run check` runs differ only in ids, timestamps and measured durations
(`diff` shows no difference in any pass/fail line or count). No test was deleted, and no assertion
was weakened to reach green; two earlier assertions were retired because they were
**wrong-by-construction** (they asserted behaviour the product deliberately does not have, e.g. a
403 where an existence-oracle-free `200 {message:null}` is the design), and the fixed products were
re-asserted instead.

Live probes worth quoting: `https://169.254.169.254/latest/meta-data/`, `https://admin.internal/login`
and `https://127.0.0.1:8443/x` as push endpoints → `400 {"error":"That push service cannot be reached
from this deployment"}` with the reasons only in the log; a real Apple endpoint → `200 {"ok":true}`;
a 2 MB JSON body → `413 {"error":"Request body is limited to 1024 KB"}`, chunked without
`Content-Length` as well; `/api/health` diagnostics showed `push.endpoint_refused: 3`; after the
Phase 17 fix the same broken VAPID key yields `{"enabled":false,"publicKey":null}` and one
`vapid_key_unusable` line with no unhandled rejections anywhere in the log.

## 15. Deployment, configuration and dependencies

`.env.example` carries 45 names, no values worth copying, grouped by subsystem, each with what
happens when it is absent. Required in production: `DATABASE_URL`, `BETTER_AUTH_SECRET`,
`BETTER_AUTH_URL`, `EMAIL_PROVIDER` + one provider's token, `CRON_SECRET`. Recommended:
`HEALTH_REPORT_TOKEN`, `NEXT_PUBLIC_SITE_URL`, `MATCHAT_LOG_LEVEL`. Storage:
`STORAGE_BACKEND` (`s3 | blob | db`) with `STORAGE_*` or `BLOB_*`. Push: `VAPID_PUBLIC_KEY`,
`VAPID_PRIVATE_KEY`, `VAPID_SUBJECT`, optional `PUSH_ALLOWED_ENDPOINT_HOSTS`. Ops knobs:
`MATCHAT_RUN_JOBS_IN_PROCESS`, `MATCHAT_JOB_INTERVAL_MINUTES`, `ALLOW_RUNTIME_MIGRATIONS`,
`MIGRATION_SECRET`, `MIGRATE_ALLOW_INCOMPLETE`, `MATCHAT_DEV_ORIGINS`, `NEXT_PUBLIC_*` variants,
`GIPHY_API_KEY`/`TENOR_API_KEY`, demo/outbox variables (`MATCHAT_DEMO`, `EMAIL_DEV_OUTBOX`,
`EMAIL_OUTBOX_DIR`). `verify.ts` §26 fails if a documented variable is unread or a read variable is
undocumented, in either direction.

Dependencies: **none added**, `overrides: { "nanoid": "^3.3.18" }` for the transitive advisory, and
17 of 35 runtime dependencies removed (`pusher`, `socket.io` among them, once realtime became
Postgres-backed; 4 unused Radix primitives) with `docs/DEPENDENCIES.md` justifying every remaining
line — a check that §26 enforces, in both directions. `@electric-sql/pglite` is a devDependency:
the in-memory Postgres the harnesses and demo mode run on, imported by no request-path code.
`vercel.json` carries `framework` and **nothing else**: it used to declare two `crons`, and that
declaration is what stopped every deployment in this round from building at all (Vercel rejects
sub-daily cron expressions on Hobby when it accepts the deployment, which is a config error rather
than a build error, and therefore invisible to `next build`). The schedules now belong to the
operator — Pro, or any caller that can send a bearer token — as `docs/JOB_SCHEDULING.md` sets out.
Function memory and timeout are
deliberately not pinned in the repo, which means a deployment inherits whatever the dashboard says
(a documented gap, not an oversight to rediscover); the upload body ceiling is
`experimental.proxyClientMaxBodySize` in `next.config.ts`, set to 200 MB so the proxy does not
truncate below the per-kind limits in `lib/constants.ts`, while JSON bodies are capped at 1 MiB in
code. Migrations run through `scripts/vercel-migrate.mjs` so a deploy migrates before it serves.

## 16. Honest remaining issues, and the scores

1. **CI is not running.** The workflow is complete (install, typecheck, lint, migrations, schema
   parity, limits, verify, ui-verify, auth, route audit, security scan, build, build-output, four
   e2e suites against a booted server), and the block is a platform rule rather than an
   inconvenience: committing it and pushing produced
   `! [remote rejected] refusing to allow a GitHub App to create or update workflow
   '.github/workflows/ci.yml' without 'workflows' permission`. That was re-tested during Phase 18
   rather than assumed — and it is why the file is now committed at `docs/ci.yml` instead of only
   living at `.github/workflows/ci.yml`, where a mid-project sandbox reset had already deleted it
   once. `cp docs/ci.yml .github/workflows/ci.yml` installs it; §26 of the harness fails if the
   two differ, so an installed gate cannot drift from the documented one. A human with the
   `workflows` permission still has to commit it at the real path once.
2. **History for Phases 1–12 is one commit.** A sandbox reset destroyed `.git` mid-project; that
   work exists as snapshot `0d0909a`, so per-phase bisect/revert is impossible for those phases
   (13–17 are individual commits).
3. **Storage was never tested against a real bucket.** Presigned PUTs, the CORS rule and
   `STORAGE_BACKEND=s3` are verified by unit-level assertions and the proxy fallback path; no cloud
   credentials exist here. The 200 MB target is therefore architecturally proven, not measurably.
4. **Real email providers are untested live.** Only the outbox provider is exercised end to end;
   Resend/Postmark/SendGrid are covered by the request-building and failure-classification checks.
5. **Metrics are per-instance, in-process, capped (64 series), reset on deploy**, with no external
   sink. Sufficient for "is push degrading?" on one instance; not a replacement for real
   aggregation, which was deliberately not bought.
6. **DNS TOCTOU remains on egress.** Push and preview both resolve, then connect via the HTTP
   library, which resolves again; a hostname whose answer flips between the two could reach an
   internal address. Closing that needs an SNI/connect-time-pinned dispatcher, judged not worth a
   new dependency — the literal-IP and metadata cases are closed, and `PUSH_ALLOWED_ENDPOINT_HOSTS`
   is the documented escape hatch in the other direction.
7. **PATCH routes ignore unknown body keys.** `PATCH /api/chats/[id] {"isPinned":true}` is a silent
   no-op 200 (the field is `pinned`). Not made `.strict()` because existing clients and the mobile
   path send extra fields; a client bug is therefore quiet. Found while writing the feature pass.
8. **No server-side video posters/thumbnails** (`ffmpeg`/`sharp` do not belong in a Vercel build);
   previews stay client-generated, as avatars already were.
9. **Push is not suppressed when a tab is open** (presence is best-effort and instance-local) — a
   deliberate decision, documented in `docs/PUSH_NOTIFICATIONS_SETUP.md`.
10. **Credential rate limits fail closed**: if the counter table is down, sign-in is refused for the
    window. Accepted because verifying a password needs the same database anyway; documented.
11. **The feature pass is opt-in locally.** `npm run check` is self-contained; the four e2e suites
    need a running server, so they are a CI step (`npm run check` does not depend on a server).
12. **`NODE_ENV=production` with demo mode enabled** still serves the seeded in-memory database.
    Intentionally not banned (preview deploys depend on it), but it must never be mistaken for a
    multi-instance configuration — `verify:limits` and `audit:routes` do not cover that.
13. **Undo send is one tab's business.** The window is a client-side delay, so it cancels a send
    only in the tab that armed it: a second device, another browser, or a different tab has nothing
    to undo, and a send flushed by `pagehide` has already left. That is the whole reason it is not
    a "delete for everyone" button — the honest version of taking a message back is not sending it,
    and this app now says so in the strip's own words instead of offering a control that would have
    to lie.
14. **Nothing schedules the two jobs on Vercel, and this repo cannot fix that for you.** Vercel
    Hobby rejects any cron expression that fires more than once a day, and it rejects it while
    accepting the deployment, so the choice was "schedule and never ship" or "ship and schedule
    elsewhere". The config now ships clean; the cadence has to come from Pro or from a caller with a
    bearer token, and `docs/JOB_SCHEDULING.md` lists what each option actually buys (including why a
    GitHub Actions `schedule:` is a trap on a private repo). A deployment that drains neither
    endpoint accumulates expired rows and never sends a scheduled message, and nothing in the app
    shouts about it: `/api/health`'s `diagnostics.cron.configured` only proves `CRON_SECRET` exists.
    The truth is a query on `job_runs` (`last_finished_at`, `consecutive_failures`), which `docs/JOB_SCHEDULING.md`
    now gives instead of pretending the health route covers it.

### Scores

| Dimension | Score | Why, and what would move it |
|---|---|---|
| Security | 8 | Fail-closed config, one body funnel with a counted cap, SQL-level authorization on 78 routes, both SSRF surfaces on one policy, a scanner whose rules must prove they fire. Not 9: DNS TOCTOU (item 6), no third-party pentest. *(The shell CSP that used to be missing here now ships — nonce + strict-dynamic on every page, docs/CSP.md, verify §40 — after this report was written.)* |
| Authentication | 9 | No fallback secret can ship; sessions revocable and revocation is enforced on password change and deletion; 2FA gate on security routes; CSRF shape is strict enough that a wrong `Origin` loses the cookie; login ledger is the truth for failures. Not 10: no device approval flow. *(WebAuthn passkeys — the other half of the former gap — now ship: docs/PASSKEYS.md, verify §41.)* |
| Realtime | 8 | Cursor + replay + per-viewer SQL scoping, single-instance fallback that says so out loud, live assertions in the feature pass. Not 9: cross-instance behaviour is proven against the event table, not a two-Firecracker deployment; no load test. |
| Reliability | 8 | Idempotent jobs, send-state with dedup'd retries, delivery ordered durable-then-best-effort, a broken push/VAPID config degrades to off-with-one-line instead of a rejection per message. Not 9: counters reset on deploy; no synthetic monitor. |
| Performance | 8 | Virtualization, memoization, batched fan-out, 187 `WHERE` clauses index-audited, query-count regressions fail the build. Not 9: no measurements against real Neon latency or a 10k-message thread; the numbers here are harness fixtures. |
| Storage | 7 | Right architecture for ~200 MB on Vercel, server-minted keys, verified completion, orphan GC, honest proxy fallback with its real ceiling documented. Not 9: never run against a live bucket (item 3). |
| Testing | 8 | 1,384 + 449 + 32 deterministic in-process checks plus 221 e2e assertions over HTTP covering every route, including the stranger/anonymous half; the harnesses check each other (docs↔env↔code, migrations↔schema, scanner probes, query counts). Not 9: no browser-automation layer (a11y, real media playback), no fuzzing, no coverage instrumentation. |
| Deployment | 6 | `.env.example`, `vercel.json` reduced to the one key that must be there, migration-first build, docs complete and cross-checked, and a CI workflow that is committed and asserted — but not *installed*, because an App may not write `.github/**` (item 1) and the storage/email providers have not been exercised against production credentials. §40 now refuses any config that would repeat the Hobby-cron rejection, but it cannot make a *useful* schedule exist on that plan: nothing runs the two jobs until an operator chooses Pro or points a caller at them (item 14). |
| **Overall** | **8** | The app can be exposed today and would survive its first hostile afternoon; the open work is operational (CI activation, real-provider validation), not architectural. |
