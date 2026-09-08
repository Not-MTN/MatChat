# MatChat production-hardening plan

Working checklist for the hardening pass on branch `arena/01a07d03-matchat`.
Each row is: problem → files → solution → dependencies → risk → verification.

| # | Problem | Files | Solution | Deps | Risk | Verification |
|---|---|---|---|---|---|---|
| 1 | Committed fallback auth secret; production only warns instead of failing closed | `lib/auth.ts`, `lib/two-step.ts`, `package.json` | New `lib/secrets.ts`: resolve `BETTER_AUTH_SECRET`/`AUTH_SECRET`, ≥32 chars, **throw at server start in production**; dev/test get a per-process random secret (never committed, never reused) | none | Dev restarts invalidate sessions (intended) | `verify.ts` §21 (source scan + fail-closed unit tests); `npm run build` without a secret succeeds (build ≠ serve) and `next start` refuses |
| 2 | Two-step unlock cookie: predictable fallback HMAC key, no `Secure` flag | `lib/two-step.ts`, `app/api/security/two-step/verify/route.ts` | Share the resolved secret; set `secure` in production; constant-time compare | none | Locked sessions if secret rotates mid-session | `verify.ts` §21 |
| 3 | `/api/health` leaks deployment config to anonymous callers | `app/api/health/route.ts` | Public answer = liveness only; config detail requires non-production or `HEALTH_REPORT_TOKEN` | none | Demo detection in login page | `e2e-smoke.sh`, new assertion |
| 4 | No password reset or email verification (proxy routes point at pages that do not exist) | `lib/email*.ts`, `lib/auth.ts`, `app/(auth)/*`, `app/api/auth/*` | Better Auth `emailVerification` + `forgotPassword/resetPassword` wired to a provider-agnostic email service; forgot/reset pages; resend + verify UI; rate limits; enumeration-safe | none | New tables none (uses `verifications`) | `verify:auth` (32 checks against the real Better Auth handlers + outbox: issue, expiry, single-use, session revocation, enumeration), `scripts/e2e-recovery.sh` (44 checks over HTTP) |
| 5 | No CI despite 900 local assertions | `.github/workflows/ci.yml`, `package.json` | Install → typecheck → lint → `verify` → `verify:ui` → route/secret audit → build → e2e smoke on demo server | none | CI-only failures | The workflow itself |
| 6 | 200 MB uploads cannot survive a serverless request body | `app/api/uploads/*`, `lib/storage.ts`, `components/chat/uploads.ts`, `db/schema.ts` | Authenticated upload **init → direct PUT to object storage → complete/verify** for S3 + Vercel Blob; existing proxy path kept for local/db; `upload_intents` row per upload so orphans are collectable | `@aws-sdk/s3-request-presigner` (S3 family already present) | Fallback path must stay byte-identical | `verify.ts` §24 (init/complete/validation), `e2e-uploads.sh` |
| 7 | Realtime is process-local; a reconnecting client silently loses events | `lib/realtime.ts`, `app/api/events/route.ts`, `lib/realtime-client.ts`, `db/schema.ts` | Durable `chat_events` log with a Postgres sequence cursor; `notifyChat` writes then publishes; SSE sends `id:` + replays from `Last-Event-ID`/`?after=`; typed events scoped by membership in SQL | none | Write per publish on the send path (one INSERT) | `verify.ts` §5g2 (ordering, dedupe, replay, scoping, multi-instance simulation), `scripts/e2e-recovery.sh` |
| 8 | No scheduled cleanup; expiring media only expires when someone reads the chat | `lib/jobs.ts`, `app/api/cron/cleanup/route.ts`, `vercel.json` | One idempotent sweep job (timed media, sessions, verifications, rate buckets, orphaned uploads, stale events) + Vercel cron + `CRON_SECRET`; local runner for non-Vercel hosts | none | Cron locked out if `CRON_SECRET` unset in prod (fails closed) | `verify.ts` §23 (runs twice = same result, lease, failure streaks), `e2e-smoke.sh` cron section, `docs/JOB_SCHEDULING.md` |
| 9 | Long threads render every loaded row | `components/chat/MessageList.tsx`, `app/globals.css` | Measured-height windowing for the thread with jump/select escape hatch; `content-visibility` for off-screen media | none | Chat scroll is fragile — escape hatch keeps jump-to-message exact | `verify:ui` assertions for windowing + jump + pagination |
| 10 | URLs in messages are inert text | `lib/link-safety.ts`, `MessageList.tsx` | Shared tokenizer for URL detection; render anchors with `rel=noopener noreferrer`, scheme allowlist (no `javascript:`/`data:`), no server-side fetch | none | Regex/React-node mismatch with mentions/hashtags | `verify.ts` §25 + `verify:ui` §25 |
| 11 | Rate limits missing for reset/verify/invites/create/push/search | `lib/rate-limit.ts`, route handlers | Per-operation buckets in the existing shared table, keyed by account where identity is known, IP otherwise | none | Over-blocking shared-IP demo users (account-keyed where possible) | `verify.ts` §8 (auth buckets) + `npm run verify:limits` (every mutating route is limited or exempt with a reason) |
| 12 | No structured logs / correlation; secrets could land in logs | `lib/log.ts`, `lib/api.ts` (+4 session-less routes), all 49 server log sites | JSON lines with a stable `code`, `requestId` bound where every request already funnels (`resolveSession`), redaction by key name *and* value shape, cause-chain flattening, in-process counters on the paths a log search cannot answer | none | `enterWith` inherited across warm invocations would misattribute one user's lines to another; a cyclic field would overflow the stack inside an error handler | `verify.ts` §29 (52 checks: redaction incl. nesting/caps/JWT/URL/canary-body/Error-message readability, inbound-id shape, ALS interleaving, per-request memo, metric cap, and a source scan proving **no `console.*` anywhere in `lib/**`, `app/api/**`, `instrumentation.ts`**), plus live checks against `next start`: adopted `x-request-id` on a real line, 40-char id replaced, `/api/health` metrics only with the token, canary password + SSRF target absent from the stream. [`OBSERVABILITY.md`](OBSERVABILITY.md) |
| 13 | Deployment config does not match reality (`vercel.json` bare, `.env.example` incomplete) | `vercel.json`, `.env.example`, `README.md`, `docs/*` | Cron + function sizes documented, env list complete, limits table | none | Doc drift | `verify.ts` §26: every `process.env.X` read by shipped code is in `.env.example`, every documented key is still read by something, and every `docs/*.md` reference resolves |
| 14 | Second security pass (XSS/SSRF/IDOR/open redirect/injection) | `lib/push.ts`, `app/api/push/subscribe/route.ts`, `lib/api.ts`, `scripts/security-scan.ts` | **Ran, and it found three things.** (1) a push subscription is a browser-chosen URL the server POSTs to, previously validated only as "is it https" → now https + port 443 + no credentials + not a literal private/link-local/metadata address + must resolve public before storing, re-checked synchronously on every send (legacy rows skipped, never silently pruned), with an explicit `PUSH_ALLOWED_ENDPOINT_HOSTS` allowlist for relays. (2) `readBody` called `req.json()` with no size cap on ~40 mutating routes — zod bounded the *shape* after every byte was already parsed → capped at 1 MB (≈6× the largest legitimate body, the 500-contact import) with 413, `Content-Length` checked first, the stream counted and cancelled past the limit. (3) the `math-random-id` scanner rule had been **unable to fire since it was written** (its regex contained `\\.`, which needs a literal backslash), so "no findings" had meant "no eyes" → every rule now carries a `probe` line it must match and a `clean` line it must not, self-tested before the scan, which immediately caught four more probes of mine; that rule also now reads both directions (`const inviteCode = Math.random()` as well as the reverse) | none | an over-tight endpoint rule could break a self-hosted relay (hence the allowlist) | `verify.ts` §30 (64 checks: 17 refused endpoint shapes, 7 accepted real-service shapes, DNS-at-store-time, both enforcement points, the refusal never echoing its reason; 413 paths incl. a lying `Content-Length`, chunked, malformed, empty, plus "no route parses JSON by hand"; scanner-integrity assertions; 12 open-redirect shapes through the real `safeRedirectTarget`). Reviewed and deliberately unchanged: attachment serving (participant-scoped, SVG downgraded, `nosniff` + sandbox CSP), SSE replay scoping by `userId` in SQL, cookie flags (`useSecureCookies` explicit), the GIF proxy (fixed authority, user text only in the query), `Cache-Control` on JSON (route responses carry no validator or freshness signal, so heuristic caching does not apply, and the proxy is documented as possibly CDN-side — the wrong place for a header that must land) |
| 15 | A retry after a lost response sends the message twice, and the failed bubble lingered next to the delivered row | `db/schema.ts`, `lib/queries.ts`, `lib/chat-queries.ts`, `lib/chat-format.ts`, `components/chat/ChatWindow.tsx`, `app/api/messages/route.ts` | `messages.client_key`: the composer mints one uuid per attempt, the row is unique per (chat, sender, key), a repeat returns the message that exists (200 + `x-matchat-replay`), and `mergeMessages` evicts an optimistic row when the server delivers the same (sender, key). The key is read back only by its owner. Retry also refuses to fire while `navigator.onLine` is false | none (one column, one index) | A replay must be matched by sender as well as key, or a poll could evict the wrong row | `verify.ts` §27 (26 checks), `verify:ui` §29 (10), `e2e-smoke.sh` (9 new) |

| 16 | The feature round's data layer: polls, reports, scheduled sends and recovery codes had no place to live, and an operator role had no column | `db/schema.ts`, `db/migrations/0022_*`, `0023_*`, `0024_*` | Five additive tables (`polls`, `poll_votes`, `reports`, `scheduled_messages`, `two_step_recovery_codes`) with the unique keys that make their invariants true — one ballot per option per person, one poll per message, one **open** report per (reporter, target) via a partial unique index, one spendable code hash — plus `users.platform_role` | none | One migration carrying five features means a rollback drops all five; every table is additive, so no existing row is rewritten and no existing index is dropped | `check:migrations` (25 entries ↔ 25 files ↔ snapshots), `verify:schema` (28 tables, 184 WHERE clauses indexed), `verify.ts` §35–§37 |
| 17 | No way to take a conversation out of the app — a user leaving a group loses the thread entirely | `lib/export.ts`, `app/api/export/*`, `components/chat/ChatList.tsx` | Per-chat export as JSON or plain text, generated page by page through **the same keyset reader and hydrator the thread uses**, then streamed with a filename built from the chat title; attachment rows carry type/filename/size and **no storage key, no signed URL** | none | A long chat is a long response; it is a read-only, participant-checked job behind its own rate bucket, so a slow export costs the exporter patience and nobody else availability | `verify.ts` §35 (an export can never contain a row the thread reader could not read; filename header-injection guard) |
| 18 | "Send this at 09:00" was not a thing, and a future-dated row in `messages` would have needed a WHERE clause in every read path | `lib/scheduled.ts`, `lib/jobs.ts`, `app/api/cron/scheduled/route.ts`, `components/chat/ScheduleStrip.tsx`, `vercel.json` | A queue table (`scheduled_messages`) and a per-minute sweep that delivers through `deliverMessage` — the live send path, not a copy — with a lease, an attempt counter, idempotency by queue-row id so a re-run cannot double-send, and a composer strip that lists and cancels what is waiting | none | A host that does not schedule the per-minute job silently never sends; the docs say so, and the 30-second minimum lead time is enforced at submit and in the schema | `verify.ts` §36 against real Postgres: owner-scoped listing, idempotent cancel, only-due delivery, `sentAt`/`sentMessageId` recorded, second sweep delivers nothing, a re-queued row absorbed by `clientKey`, exhausted attempts → `failed` with a one-line error containing no SQL text; `requireCronSecret` unit checks |
| 19 | No way to report abuse and no operator surface, so a harasser had nothing to escalate into | `lib/reports.ts`, `app/api/reports/*`, `app/api/admin/reports/*`, `components/chat/ReportModal.tsx`, `components/settings/ModerationSection.tsx`, `docs/MODERATION.md` | Reports with six fixed reasons and an optional 500-char note, filed from the thing they are about; dedupe that refreshes rather than stacks; an admin queue that reads **one** message (never its neighbours), logs every open against the operator's id, and offers exactly two dispositions. `requireAdmin` re-reads the role per request; the role is on the self-profile only | none | An admin queue that could suspend accounts whose suspension nothing enforces would be worse than none — so there is no suspend button, and `docs/MODERATION.md` says what enforcement would require | `verify.ts` §37 (visibility checks, snapshot bounds + a scan that no storage key/URL/path is returned, single-flip disposition, `platform_role` writer scan over every server file, profile schema role-stripping), `verify:ui` §32 (nothing pre-selected and Send inert until a reason is chosen; a member's moderation panel renders nothing and issues no request; no button matching /suspend\|delete\|mute\|block/), `audit:routes` counts `requireAdmin` as a session gate |

## Status of this plan

Rows 1–15 are implemented and verified. Rows 16–19 are the feature round the user asked for afterwards (export, scheduled sends, reports and moderation, and the tables underneath them) and are verified the same way as the hardening rows: an assertion that would fail if the behaviour regressed, run in `npm run check`. Two items from that round are not implemented — threaded replies and undo-send — and are listed as such rather than counted. Row 12 (observability) landed with its
assertions: `verify.ts` §29 is 52 checks, and the no-`console` source scan is the part
that keeps them true. Row 14 ran as an attacker-minded pass and found three things — a
push-endpoint SSRF, an uncapped JSON body on every mutating route, and a scanner rule
that had been unable to fire since it was written — all three fixed in the product and
covered by §30 (64 checks).

Three things grew beyond the plan because the work exposed what the plan had not:

* **Row 13** also means the docs are testable. Two `.env.example` comments pointed at
  `docs/*.md` files that had never been written and shipped that way, so `verify.ts` §26
  now resolves every documentation reference in the repository, checks the environment
  contract in both directions, and refuses a dependency that nothing imports or that no
  line in `DEPENDENCIES.md` justifies.
* **`FILE_STORAGE_SETUP.md`** gained the bucket CORS rule. A presigned `PUT` is issued by
  the *browser*, so without that rule "direct upload" silently degrades to the proxied
  path — the upload still works, just not for a 200 MB file, which is the worst kind of
  failure to discover in production.

* **Row 17 — the feature pass** (`scripts/e2e-features.sh`). Phases 1–16 were verified by
  four suites, and a coverage sweep over `app/api/**/route.ts` against every assertion in
  `verify.ts`, `ui-verify.ts`, `verify-auth.ts` and the e2e scripts showed the gap they left:
  **26 of 63 routes were never called over HTTP**. Those are ordinary user features — pinning
  a message, reordering pinned chats, reactions, forwarding, timed media, reply context, group
  and channel invites, roles, contact sync, login history, the upload intent handshake — the
  exact class of thing that survives a hardening pass by accident and breaks quietly. The new
  suite drives all of them against a running server (90 checks), and then runs the same routes
  as a **second user who is not in the chat** and as an **anonymous caller**, because a route
  that answers 200 to its owner and 200 to a stranger is a leak with good coverage.
  Where a route returns 200 with an empty body on purpose (`/api/chats/[id]/pinned`,
  `/views` — deliberately not a 403, so the status cannot be used as an existence oracle),
  the assertion is about the body, not the code.
  Its first run was 44 reds and every one of them was the *script* asserting a wrong shape
  (`kind` instead of `type`, `isPinned` instead of `pinned` on the chat PATCH, `DELETE` where
  the reactions route toggles by `POST`, `/api/sessions` where the route is
  `/api/security/sessions`) — its own useful signal: those are exactly the mistakes a new
  client integrator makes, and the API answered every one with a status code rather than a
  crash. It now exits 0 and runs twice back-to-back in the regression gate.

* **Row 17 found one real defect, in the server log rather than in an assertion.** The
  feature pass was run against a live `next start` booted with a truncated
  `VAPID_PUBLIC_KEY`, and that log filled with `unhandledRejection: Vapid public key should be
  65 bytes long when decoded` — once per message send, forever. `pushEnabled()` had answered
  "yes" to a pair that merely *existed*, the browser was handed a public key it could never
  subscribe with, and `web-push` threw while being configured from inside a fire-and-forget
  send where nobody was waiting to catch it. `lib/push.ts` now checks both halves (65-byte
  public, 32-byte private, base64url), treats a malformed pair as "push is off" the same way
  a missing one is — but *logged once* (`vapid_key_unusable`, byte count only, never the key)
  and counted (`push.key_unusable`) — and `configure()` catches web-push's own refusal and
  latches it instead of re-throwing per message. `verify.ts` §31 (23 checks) asserts all of
  it, including the property no earlier test had claimed: a send never surfaces an unhandled
  rejection. Two earlier doc slips went with it: a `pushEnabled()` doc comment stranded on
  the wrong block, and a promise in the sender's docblock ("never throws") that was not true
  on the path into configuration.

* **Row 16 (added while working, not planned)** — Web Push reliability: the payload is
  now fitted to the 4096-byte ciphertext ceiling every push service enforces, failures
  are classified (`prune` / `retry` / `drop`) instead of all being treated as dead
  subscriptions, and `syncPushRegistration()` repairs the case where a browser cleared
  its push data while the toggle still read "on". Verified by `verify.ts` §28 (37
  checks), `verify:ui` §30 (22) and the push section of `e2e-smoke.sh`.

## Deliberately not done
- No Redis/Pusher/Socket.IO dependency: the app runs on Vercel + Neon HTTP, so the shared
  mechanism is Postgres. The `pusher`/`socket.io` packages that a previous design left behind
  are now **gone**, along with 12 other unreferenced packages and 4 Radix primitives the
  hand-rolled `components/ui/*` never imported (17 of 35 `dependencies`, see
  [`DEPENDENCIES.md`](DEPENDENCIES.md)). `@electric-sql/pglite` stays, but only as a
  devDependency: it is the in-memory Postgres the test harness and the demo mode run on, and
  no request-path code imports it.
- Server-side video thumbnails/posters need `ffmpeg`/`sharp`, impossible in a Node serverless
  build; previews stay client-generated (already true for avatars). Documented rather than faked.
