# Logs, correlation and metrics

One module owns all of it: [`lib/log.ts`](../lib/log.ts). Every route, job and
background path writes through `logger`, and `verify.ts` §29 fails the build if a
server module reaches for `console` directly — the rule is enforced in source, not
in a code-review comment.

## The line format

```json
{"ts":"2026-09-08T10:11:14.895Z","level":"info","msg":"job finished","code":"job_ran",
 "job":"cleanup","durationMs":26,"sessions.expired":0,"events.content-pruned":3,
 "requestId":"cron-live-1"}
```

* **one line, one event, valid JSON** — greppable, and parseable by any log UI without
  a grok pattern.
* `code` is the stable vocabulary (`job_ran`, `rate_limit_failing_closed`,
  `mail_send_failed`, `storage_write_fallback`, …). Message text is for a human and
  may be reworded; a `code` is what you alert on and search for.
* `error`/`warn` go to stderr, everything else to stdout, so a platform that
  separates streams still separates severity.

## Levels

`MATCHAT_LOG_LEVEL` is `debug` · `info` · `warn` · `error`. Unset, the default is
`info` in production and `debug` everywhere else — a local failure you cannot see
costs a day, a production stream full of debug chatter costs the signal you needed.

## Correlation

Every line written while handling a request carries `requestId`, so 40 calls deep —
inside a query helper, inside a push fan-out — the line is attributable without any
function in between taking a parameter.

The id is bound by `enterRequestScope(req)`, which `resolveSession` calls as its
first act. Because `requireUser`, `requireSession` and `requireUnlockedUser` all go
through it, ~59 of the 63 API routes are covered without a per-route edit. The four
that answer without a session — `/api/health`, `/api/cron/cleanup`, `/api/migrate`
and the Better Auth catch-all — call it themselves.

Two rules that look small and are not:

* **An inbound `x-request-id` is adopted only if it matches `^[A-Za-z0-9._-]{1,32}$`.**
  Anything else is *replaced*, not sanitised: the id is copied into every line that
  request produces, so a newline in it would let a client forge log lines, and a
  10 KB one would let a client inflate your log bill with a single header.
* **The id is memoised on the request object, not on the async context.** Binding uses
  `AsyncLocalStorage.enterWith`, which attaches to the *current* execution context.
  On a runtime that handles consecutive invocations in one context (a warm serverless
  function; a test harness that awaits handlers in a row) an id inherited from the
  previous request would otherwise be reused — quietly attributing one user's lines
  to another. Keying on `req` makes that impossible, and it is what keeps the id
  stable when one route calls three gated helpers.

The id is deliberately **not** echoed back on responses: adding a header to every
route file for a debugging nicety is the sort of change that rots.

## Redaction

The logger never trusts the caller to pick safe fields. It scrubs on the way out:

* **by key name** — anything matching `secret|token|password|cookie|authorization|
  apikey|accesskey|privatekey|credential|session|signature|vapid|p256dh|authkey|
  resetlink|verification` is replaced with `[redacted]`. An allowlist of *names*
  rather than a denylist of *values*, because a denylist always misses the field
  someone added last week.
* **by value shape** — `Bearer …`, JWTs, URLs with embedded credentials, `sk_live…`,
  `blob_…` are redacted wherever they appear, including inside a free-text `reason`.
* **message content** — `content`, `body`, `text`, `message`, `caption`, `html` become
  `[redacted]`: the app's whole reason to exist is not a diagnostic.
* **numbers are exempt** by key name, so `{ "sessions.expired": 0 }` still prints. A
  count of expired sessions cannot carry a credential, and redacting it had once
  turned the maintenance job's only line into a row of `[redacted]`. Keep counters
  *flat*: an object under a secret-sounding key is redacted wholesale, on purpose.
* **an `Error` value keeps its message** — `{ error: err }` is printed as
  `{ "name": "Error", "message": "ENOSPC: no space left on device" }`. The `message`
  key is otherwise treated as chat content, and applying that to a caught error had
  reduced every storage and database fallback line to `{"name":"Error","message":"[redacted]"}`:
  a line that says something failed and refuses to say why. The *value* rules still
  apply, so an error whose message echoes a DSN is redacted in full.
* **capped at 800 characters**, and recursion stops at depth 6 — a cyclic object (a
  driver error that references its own client) must not be able to overflow the stack
  inside the code that was trying to report a failure.
* the injected `requestId` is written *after* caller fields, so a forwarded payload
  cannot re-attribute a line to another request.

## Metrics

Counters and durations live in the process (`increment`, `observeDuration`, `timed`),
which is all a serverless process can honestly offer: no histograms, and everything
resets on the next deploy. They exist to turn a log search into a rate on the handful
of paths where a log line is the wrong tool:

| metric | what it answers |
| --- | --- |
| `rate_limit.denied:<bucket>` | is someone being refused, and on which operation |
| `rate_limit.unavailable:<bucket>` | how much of the app is rejecting work because the counter table is unreachable |
| `push.sent` · `push.retry` · `push.pruned` | whether delivery is healthy, degrading, or full of dead subscriptions |
| `push.key_unusable` | a VAPID pair is set but broken, so push is off until someone fixes the deployment |
| `storage.write_fallback:<backend>` | whether an object store is failing and the chain is hiding it |
| `messages.replayed` · `messages.replayed_conflict` | how many sends are retries rather than new messages |
| `secret.devices_changed` | how often a secret message was sealed for an out-of-date list of the other person's devices and had to be sealed again (the client does this by itself; a steady stream of these means device lists are going stale faster than they should) |
| `events.replayed` | how much realtime traffic is recovery rather than live delivery |
| `job.ran` · `job.failed` | did the maintenance sweep run at all |

Read them from an authorised `/api/health`:

```sh
curl -s -H "x-health-token: $HEALTH_REPORT_TOKEN" https://app.example.com/api/health | jq .diagnostics.metrics
```

`HEALTH_REPORT_TOKEN` gates the whole diagnostics block (`ok`/`checks` stay public for
uptime monitors); the compare is constant-time. `diagnostics.metrics`,
`diagnostics.logLevel`, `diagnostics.uptimeSeconds` and `diagnostics.requestId` are for
matching a response against the lines that request wrote.

What the gated block still refuses to say, even to an authorised caller: secret
values, connection strings, and whether the *signing key* is configured — "the
signing key is missing" is an announcement that this deployment can be forged, and an
operator learns that from the process refusing to start instead (see
[`HARDENING_PLAN.md`](HARDENING_PLAN.md) row 1).

For anything that must survive a restart, ship it to an external sink; `emit()` in
`lib/log.ts` is the one function that writes, which is the seam.

## Scripts and client code

`scripts/*` keep their own `console` output: they are run by an operator, in the
foreground, with no request scope and no private data in flight. Client components
keep `console` too — `logger` reads server configuration and must not be pulled into a
browser bundle. The gate covers `lib/**`, `app/api/**` and `instrumentation.ts`.
