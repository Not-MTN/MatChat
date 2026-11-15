# Scheduled jobs (cleanup, and the queue that sends what is due)

There are two scheduled jobs. They share one gate, one lease table and one
response shape, and differ in what they do and how often they are asked to do
it. `## Cleanup` is the delete job; `## Scheduled delivery` is the one that
writes user-visible messages into chats.

MatChat deletes things on a schedule: expired sign-in sessions, spent reset
tokens, unread-message events older than their replay window, expired invite
links, old login events, unfinished uploads and their objects, expired timed
media, stale rate-limit buckets, expired link previews, reminders that have
already fired and direct-call history past its window.

Nothing in the app deletes those inline. A write path that also cleans up is a
write path whose latency depends on how much garbage has accumulated, and on a
serverless host a request that "also deletes" is a request that runs out of
time. So the work lives in one job with one entry point per trigger.

## The short version

| You are | Do |
| --- | --- |
| Deploying on Vercel (Hobby) | Set `CRON_SECRET`. **Scheduled sends need nothing else**: the realtime stream flushes the queue on its own tick, so a message goes out while anybody is connected. For the *cleanup* sweep, which nobody notices being late, either point an external caller at `/api/cron/cleanup` or accept that it runs when someone next opens the app. `vercel.json` deliberately declares no `crons`, because a sub-daily cron expression is rejected on Hobby *at deploy time* — see “Why Vercel does not schedule these”. |
| Deploying on Vercel (Pro) | Set `CRON_SECRET`, then add the `crons` block back to `vercel.json` (the two expressions below). Pro accepts per-minute schedules, so the app self-schedules and there is nothing else to do. |
| Running a container / VM | Nothing is required: the in-process scheduled-send loop is on by default (every 20s, `MATCHAT_SCHEDULED_TICK_SECONDS`), and `MATCHAT_RUN_JOBS_IN_PROCESS=1` adds the hourly cleanup sweep. Your own scheduler (systemd timer, k8s CronJob, `curl` in crontab) is still welcome — every trigger shares one lease. |
| Developing locally | Scheduled sends deliver on their own (`npm run dev` runs the same loop). `npm run jobs:scheduled` flushes the queue now; `npm run jobs:cleanup` runs a sweep. |

## Why Vercel does not schedule these

`vercel.json` used to carry:

```json
"crons": [
  { "path": "/api/cron/cleanup",   "schedule": "0 * * * *" },
  { "path": "/api/cron/scheduled", "schedule": "* * * * *" }
]
```

It is not there any more, and that is not a simplification — it is the reason the
project deploys again. **Vercel validates cron schedules while it accepts the
deployment, before it builds anything**, and on the Hobby plan any expression that
could fire more than once a day is rejected with
`Hobby accounts are limited to daily Cron Jobs`. A rejected config fails the whole
deployment, so an app that scheduled a cleanup sweep hourly did not deploy *at
all*: GitHub reported `Vercel: failure — "Deployment failed."` four seconds after
the push, and four seconds is not enough time to compile a Next.js app. The check
was not a build error to fix; it was a plan limit, and the only fix on Hobby is to
stop asking Vercel for the schedule.

What that leaves, stated plainly:

* `GET|POST /api/cron/cleanup` — every hour was the intent; nothing runs it now
  unless something outside Vercel does. Untouched, expired timed media and orphaned
  uploads accumulate until the next caller, and every read path still filters them
  correctly, so this one degrades silently rather than visibly.
* `GET|POST /api/cron/scheduled` — every minute was the intent, and a scheduled send
  is the feature that dies noisily: “send at 09:00” means nothing if the queue is
  drained once a day. **This one no longer depends on the answer.** The app drains
  its own queue from two places that are already awake: an in-process timer in any
  long-lived process (`instrumentation.ts`, on by default, never on Vercel where
  functions are frozen between requests), and the realtime stream's database tick
  (`app/api/events`), which is a live function and therefore works on a
  scale-to-zero platform. Between them a message is delivered up to ~20 seconds
  after its time whenever the app is running, and up to one stream tick after
  somebody connects when it is not. The endpoint and the CLI remain for an
  operator who wants a scheduler to be the only thing in charge.

If you still want an external caller for the cleanup sweep, choose one:

1. **Upgrade the Vercel plan to Pro** and restore the block above. Simplest, and
   the only option where the schedule ships with the deployment and rolls back with
   it. `verify.ts` §40 will let it pass: the gate forbids *Hobby-illegal*
   expressions, not crons.
2. **Keep Hobby and call the endpoints from somewhere else.** A daily `crons` entry
   (`0 0 * * *`) is still allowed for the cleanup sweep, and a per-minute caller can
   come from anything that can make an HTTP request:
   - a **Cloudflare Worker cron trigger** (free tier, minute-precision) whose
     `scheduled` handler fetches `/api/cron/scheduled` with the bearer secret;
   - a **`curl` in a crontab** on any box, including the one hosting Postgres;
   - a **GitHub Actions `schedule:` workflow** — noting two real caveats: scheduled
     workflows run only from the default branch, they are best-effort with delays of
     minutes under load, and on GitHub Free they **do not run at all on private
     repositories**. It is the wrong tool for a 09:00 promise precisely because of
     that third caveat; it is fine for the cleanup sweep on a public repo.
3. **Do not schedule at all.** Scheduled sends still work — see above. What you
   give up is the cleanup sweep's cadence, which nobody experiences as a feature.
   Telling "nothing is calling this" apart from "the
   caller is pointed at the wrong URL" is one query, not a guess — `job_runs` keeps
   `last_started_at` / `last_finished_at` / `last_error` / `consecutive_failures`
   per job, and a row that never moves means nobody is calling:

   ```sql
   select name, last_finished_at, consecutive_failures
   from job_runs order by name;
   ```

   `/api/health` will not answer this: its gated `diagnostics.cron.configured` only
   says `CRON_SECRET` exists, which is true whether or not anything ever arrives.

Whichever you pick, the endpoints stay authenticated with `Authorization: Bearer
<CRON_SECRET>`, and both are idempotent and lease-guarded, so a caller that fires
twice, or twice in a row, is harmless by construction rather than by luck.

`CRON_SECRET` is a random string, not a password a user owns:

```bash
openssl rand -hex 32
```

Generate a **different** value per environment. Vercel: Project → Settings →
Environment Variables, for Production *and* Preview (a preview deployment with
no secret returns 503, which is correct but noisy).

## Endpoints and CLI

### `GET|POST /api/cron/cleanup`

Authenticated with `Authorization: Bearer <CRON_SECRET>`. Both verbs exist
because Vercel's scheduler issues `GET` while everything else (uptime monitors,
`curl`, a k8s `CronJob`) is more natural as `POST`; both run the same code, so
they cannot drift.

A `?key=<secret>` query parameter is accepted for schedulers that cannot set
headers. Prefer the header: URLs end up in access logs, proxy logs and browser
history, and a secret there is a secret in those places. The query form is never
logged by the app.

Responses:

| Status | Meaning |
| --- | --- |
| `200` | Ran. Body is `{ job, outcome: "ran", stats, durationMs }`. |
| `409` | Another run holds the lease (`outcome: "skipped-locked"`). This is normal when two triggers overlap. |
| `401` | Missing or wrong secret. |
| `503` | `CRON_SECRET` is not configured at all — the deployment is refusing to run an unauthenticated delete job rather than leaving the endpoint open. |
| `500` | A sweep threw. The body says only `maintenance sweep failed`. |

`stats` is a set of counters (`{"timed-media.expired": 3, "objects.removed": 1, …}`).
It never contains object keys, chat ids, user ids, e-mail addresses or error
text: this endpoint is reachable from the internet and is not where the contents
of your database get printed. Failure causes go to the log and into
`job_runs.last_error`.

### `GET|POST /api/cron/scheduled`

The second job, and the second entry in `vercel.json`. Same `Authorization:
Bearer <CRON_SECRET>` gate, and it is the same code path in
`lib/cron-auth.ts` rather than a copied check — two cron endpoints with two
hand-written auth checks is how one of them quietly loses a condition.

Responses and status codes are identical to cleanup's (`200` ran, `409` another
run holds the lease, `401`/`503` secret problems, `500` the sweep threw), and the
stats are counts only:

```json
{ "job": "scheduled", "outcome": "ran",
  "stats": { "scheduled.delivered": 2, "scheduled.failed": 0, "scheduled.reclaimed": 0 },
  "durationMs": 41 }
```

No message text, no chat ids, no failure cause — this is a public URL, and the
cause of a Postgres failure is a string that quotes the query it failed on, which
here contains somebody's message. The cause goes to the log with a correlation id
and into `job_runs.last_error`.

**Every minute is a real requirement, not a preference.** `messages_scheduled`
rows are claimed with `WHERE scheduled_at <= now()`, so a job that runs hourly
delivers a "send at 09:00" message at some point before 10:00 and reports no
error while doing it. The lead time the composer accepts is bounded by the same
assumption (`SCHEDULED_MIN_LEAD_MS` is 30 seconds).

It has its own lease name (`scheduled`) precisely because it writes user-visible
content: a slow delivery batch must not block maintenance, and maintenance must
not delay a send by holding the lock.

### `npm run jobs:cleanup`

`npm run jobs:scheduled` is the same script with `--scheduled`: the delivery sweep
instead of the cleanup sweeps, with the same `--force` / `--dry-run` flags. Useful
when a host has no per-minute timer and you would rather the queue drained now.

The cleanup sweeps, in-process. `--force` claims regardless of a held lease and
`--dry-run` reports candidates without deleting; `--force` is deliberately not
reachable over HTTP, because skipping the lock is how a retry storm becomes a
stampede. Useful for a first run after a long
outage, or to verify a migration of the storage backend actually removed objects.

## In-process loop

```bash
MATCHAT_RUN_JOBS_IN_PROCESS=1
MATCHAT_JOB_INTERVAL_MINUTES=60   # minimum 5, default 60
```

`instrumentation.ts` starts a timer on boot. It is off unless you set the flag,
and it is **never** started when `VERCEL` is set — platform functions are frozen
between requests, so a timer there fires late or not at all, and a job that
starts inside a request's time budget gets killed halfway through. On Vercel the
cron is the only correct answer, and the app says so in the log if you set both.

The loop claims the same database lease as the HTTP endpoint, so running it next
to a real scheduler is harmless: one of them does the work, the other gets
`skipped-locked`.

It runs **cleanup only**, and it is opt-in: its floor is 5 minutes, which is fine
for garbage and is exactly the kind of latency that makes a feature called "send
at 9:00" a bug report.

Scheduled delivery has its own loop beside it (`startScheduledLoop` in
`instrumentation.ts`) for precisely that reason. It is on by default wherever a
process stays alive, ticks every 20 seconds (`MATCHAT_SCHEDULED_TICK_SECONDS`,
floored at 5), never starts on Vercel — where functions are frozen between
requests, so a timer fires late or never — and is switched off with
`MATCHAT_SCHEDULED_LOOP=0`. It calls the same `flushDueScheduled` the realtime
stream calls, so both are throttled per process and both take the same lease.

The cleanup loop stays opt-in because it is the one with a real cost when it
double-runs beside a platform cron; the send loop does not have that problem, and
"messages you asked to be sent are never sent" is a worse default than "a sweep
might run twice".

## How overlapping runs are prevented

One row in `job_runs` per job name, claimed by a **single conditional upsert**:

```sql
INSERT INTO job_runs (name, locked_until, locked_by, last_started_at, total_runs)
VALUES ($1, now() + interval '9 minutes', $2, now(), 1)
ON CONFLICT (name) DO UPDATE SET …
WHERE job_runs.locked_until IS NULL OR job_runs.locked_until < now()
```

Zero rows updated means someone else holds it. This is not a Redis lock or an
in-process mutex, because the platform that hosts MatChat has neither: serverless
instances do not share memory, and they do not survive long enough to be trusted
with one. The lease is 9 minutes against an hourly schedule, so a crashed
instance blocks at most one run and then recovers by itself; `lockedBy` is the region or hostname
plus a per-process random id — not a pid, because every container has the same
pid — so a job that never releases can be attributed to an instance rather than
guessed at.

Every sweep is idempotent — it deletes rows matching a predicate, so running it
twice finds nothing the second time — which is what makes "at least once"
scheduling safe. Rows are removed in batches (`deleteInBatches`) rather than one
statement, because `DELETE FROM messages WHERE …` over a year of backlog holds
locks long enough to be the reason the next request times out. Postgres has no
`DELETE … LIMIT`, so each batch selects its ids first; the gap between the two
statements is only safe because the predicates select rows that are already
invalid.

## Order of sweeps

User-visible expiry first (timed media, tokens, sessions), then the prunes that
keep request-path queries fast (events, reminders, call history, invites, login
events, rate buckets), then the sweeps that talk to external storage last. Storage is slowest, can fail
independently of the database, and is the part worth retrying on its own — so it
never sits in front of something a user is waiting on.

Two rules apply to anything added to `CLEANUP_SWEEPS`:

* **Object before row.** Deleting the row first can orphan an object forever
  (nothing points at it any more). Deleting the object first leaves a row
  describing bytes that are gone, and the same sweep cleans that up next pass
  (deleting an absent object is a no-op).
* **Defer, don't fail.** A single object that cannot be deleted increments
  `uploads.retries-deferred` and the sweep continues. One 403 from a bucket
  policy must not turn into expired media that never gets cleaned *and* a job
  marked failed.

`scripts/verify.ts` asserts the sweep list contains each of them, so a sweep
cannot silently drop out of the job.

## Reading the state

```sql
select name, last_started_at, last_finished_at, consecutive_failures,
       total_runs, last_error
from job_runs;
```

`consecutive_failures` is the field a monitor should page on: it is cleared by
any successful run, so a transient blip that self-heals never alerts, while a
five-in-a-row streak means the deployment has not done its janitorial work in
five hours. `total_runs` is incremented rather than reset for the same
dashboard-lie reason: a column that is always 1 answers "has this been running"
wrongly.

Two programmatic reads exist, and neither is exposed over HTTP:

* `maintenanceCounts(db)` — how much each sweep *would* remove. This is how you
  tell "the job is fine" from "the job is fine and there are 900 000 rows waiting
  for it". `npm run jobs:cleanup` prints it before and after the run, and
  `npm run jobs:cleanup -- --dry-run` prints it and deletes nothing.
* `jobStatus(db)` — the `job_runs` rows, for a dashboard or a `psql`-free REPL.

No route serves either one. `/api/health` is anonymous, and "how much expired
media is in your database" is not information to hand to a stranger even when the
numbers are counts: they date the deployment and size the data.

## What a fresh deploy looks like

`/api/health` is 200 with `"job": { "cleanup": { "lastOutcome": … } }`-style
counters; if `job_runs` is empty the job has never run, which for the first hour
is expected. To force one:

```bash
curl -fsS -X POST -H "Authorization: Bearer $CRON_SECRET" https://your-app/api/cron/cleanup
```

Expect `200` with counters of 0 on a quiet instance. That response is the proof
the wiring works; the number of rows is not the point.

For the other job, the same request against `/api/cron/scheduled`. `job_runs`
holds one row per job name, so `cleanup` and `scheduled` are two rows with two
`total_runs` counters — checking that maintenance is alive tells you nothing about
whether the send queue is being drained, which is the difference between a job that
is broken and a job nobody ever scheduled.

## Message reminders

The scheduled job also claims due message reminders and attempts Web Push. Run
`/api/cron/scheduled` regularly; opportunistic flushes during app traffic are not
an independent clock. Claim-before-send avoids repeated notifications, but a
worker crash, disabled push, quiet hours, or provider failure can prevent delivery.
The reminder remains in the activity sheet. Secret and timed messages are excluded,
and membership and message visibility are rechecked before an attempt.

Once a reminder has fired, the cleanup job deletes it after 30 days
(`REMINDER_RETENTION_MS` in lib/constants.ts, applied by `sweepNotifiedReminders`).
A *pending* reminder is never swept: `notified_at is null` is both the due-scan and
the retention predicate, so a row cannot be removed before the job that owes the
notification has claimed it. Direct-call history is pruned the same way after 90
days (`sweepOldCallHistory`), measured from `started_at` so a call that was never
closed still expires.
