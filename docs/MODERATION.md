# Reporting and moderation

Who can be told about a message, what an operator can then do, and — the part that
matters most for trust — what neither of them can see.

> **Status: designed, and only half-built.** The rest of this document describes the
> feature in the present tense, as a specification; this table is what actually
> exists in the tree today, so a reader is not left to find out from a 404.
>
> | Piece | State |
> | --- | --- |
> | `reports` table, `platform_role`, the open-report dedupe index | **exists** (`db/schema.ts`) |
> | `createReportSchema`, `resolveReportSchema` | **exists** (`lib/validation.ts`) |
> | client hooks (`useFileReport`, `useAdminReports`, `useAdminReportDetail`, `useResolveReport`) | **exist, unused** — no component calls them yet |
> | query layer (`lib/reports.ts`: `fileReport`, `resolveReport`, `requireAdmin`) | **missing** — `scripts/audit-routes.ts` still names it as where `requireAdmin` lives |
> | routes (`POST /api/reports`, `GET|POST /api/admin/reports`, `GET|POST /api/admin/reports/[id]`) | **missing** — recorded in `audit:routes`, which fails if a client call loses its route *or* its recorded gap |
> | report sheet, Moderation panel | **missing** |
> | `verify.ts` §37, `verify:ui` §32 | **do not exist** — the section numbers in this tree end at 46 (verify) and 56 (ui); polls, which are finished, are §45 and ui §55 |
>
> Nothing below is wrong as a design; it is simply not yet a description of this
> repository. Finishing it means writing the missing three rows in that order.

## For a user: reporting

Every report is filed from the thing it is about: a message's ⋯ menu ("Report
message") or a person's profile sheet ("Report person"). There is no report form to
wander to, because a report is a statement about a specific row; making people
describe it without the row produces complaints an operator cannot verify.

You pick one of six fixed reasons (`spam`, `harassment`, `hate`, `violence`,
`sexual_content`, `other`) and may add up to 500 characters of detail. Nothing is
pre-selected: a queue full of "spam" that only ever meant "the user tapped send" is
a queue an operator stops trusting.

What you are not told, in either direction:

- whether anyone else reported the same thing, or how many reports are open
- what the outcome was
- what the operator saw when they read it

Each of those is a fact about somebody else's account. A moderation pipeline that
leaks them becomes a way to map who is under investigation, and a reporter who can
see the queue depth can shop for the report that "worked".

The one acknowledgement is that the report was received. Re-sending the same reason
for the same target while your report is still open refreshes your note instead of
creating a second ticket, so hammering the button does not inflate your complaint —
the partial unique index on `(target_type, target_id, reporter_id) WHERE status =
'open'` is what makes that a database fact rather than a courtesy.

## For an operator: the queue

`Settings → Privacy & security → Moderation`. It is a panel inside the security
screen rather than a route, because that is where an account has just proved who it
is; there is no `/admin` URL to bookmark.

The list shows the reason, the target type, when it was filed and who filed it. The
reported text is not in the list — a queue of 500-character prose blocks is not
scannable. Opening a row fetches the snapshot and expands it:

| Reported | What an operator is given |
| --- | --- |
| a message | that one message's content, or `"(deleted by its author)"` / `"(no text — media or sticker)"` |
| a person | that person's public profile fields: username, bio, account status |
| a chat | the chat's name and type |

Bounded on purpose. Never the messages around a reported message: "read the last 50
rows of this private thread to judge one message" is how moderation tools become
surveillance tools, and the extra rows would be an unbounded read of other people's
conversations that no report authorises. If a thread genuinely needs reviewing, that
is a warrant-shaped request to the deployment owner, not a side effect of clicking a
row.

Every open is logged (`report_target_viewed`, with the operator's id and the report
id) because reading somebody's message is the part of this feature that needs an
audit trail, not the part that needs a click counter.

Two dispositions exist: `dismissed` and `actioned`. They are labels on a queue, and
both are single-flip: an operator that resolves a report somebody else already
resolved changes nothing and is told so ("Another operator got there first").
Re-reporting becomes possible again the moment a report is closed.

## Becoming an admin

There is a ladder now — `owner` > `admin` > `curator` > `member`, in
[`ADMIN_ROLES.md`](ADMIN_ROLES.md) — and the reports queue is *not* one of its
capabilities yet, because this tree has no queue route to attach it to. What that
doc changes for the argument made here is narrow but real: promotion used to be
"nothing in the app can write this column, ever", and it is now "exactly one guarded
function can write it, and only an owner can pull that lever".

The cost is still paid on purpose. An "admin" role that any account can acquire — or
that a validation oversight quietly makes self-serviceable through the profile PATCH
— is a role that reads other people's reported messages within minutes of shipping.
So the guards are in `setPlatformRole` rather than in a route, and `verify.ts` §43
scans the server tree for any other writer of `users.platform_role` and fails the
build when one appears. The three doors are: the owner-only grant route, the
operator bootstrap (`MATCHAT_OWNER_USERNAMES`), and `scripts/admin.ts`. The demo
seed is a fourth, and it is in-memory only.

The role is still never *displayed* to other users: `getSelfProfile` returns it so
the security panel knows whether to render the queue, and the profile read that
strangers use deliberately does not select it. Otherwise the operator list becomes
public data and the first thing a harasser does is report the people who can see
them. The one exception is deliberate and total: the **owner** wears a public tick,
because that badge is a claim the deployment makes about itself, and it stops at
exactly one rung — see "The official tick" in [`ADMIN_ROLES.md`](ADMIN_ROLES.md).

## What MatChat cannot do here, and why there is no button for it

The panel cannot suspend, mute, delete or ban an account. It records a decision about
a report; nothing more.

`users.account_status` exists, and it is worth knowing what that means before
trusting it: it is consulted in exactly one place (the user-search listing, where a
suspended account is filtered out) and nowhere on the request path.
`resolveSession` does not look at it. A suspended account keeps its sessions, keeps
reading, keeps sending, keeps appearing in existing chats. The generic
"cut this account off" helper is also a trap: `revokeOtherSessions(db, userId, null)`
returns 0 and deletes nothing by design, because it cannot identify a current
session to spare.

So a "Suspend" button in this UI would set a column that changes nothing and show a
confirmation saying it worked. That is worse than no control: the operator believes
somebody was stopped, the abusive account is unmoved, and the report gets dismissed
as handled. The decision row is the honest version of what moderation can do
unaudited-by-design in a self-hosted app.

### Making enforcement real

If you want suspensions to bite, three things are needed and none of them belong in
a reporting feature as a side effect:

1. `resolveSession` (or `getCurrentUser`) checks `account_status` and treats
   anything but `active` as no session — including the cookie-based fallback read, or
   the hole is bypassable by whoever the cookie was issued to.
2. A real "revoke everything for this user" helper: delete all of the user's
   sessions (not `revokeOtherSessions` with a null current session), plus
   `failedAttempts`-adjacent state that would otherwise let a locked account keep
   trying.
3. A write path for it that is not the profile PATCH — the admin route, with the
   target id derived from the report row, its own rate bucket, and a log line naming
   the operator — and then the search-listing filter becomes one enforcement point
   among several rather than the only one.

Until that exists, the queue's answer to "what do I do with this person" is: dismiss
or action the report, and act on the account out-of-band (delete it through the
normal account-deletion path, which does work and does cascade).

## Where this is verified

Not yet, because it is not yet written. The sections referenced by earlier drafts of
this document (`verify.ts` §37, `verify:ui` §32) do not exist in this tree; the two
suites end at §46 and §56. The one piece of it that is enforced today is structural:
`audit:routes` counts `requireAdmin` as a session gate, so an admin route that
forgets it fails the build the day it is added — and, until then, it fails the build
if the client hooks calling those routes lose their recorded gaps, which is the check
that would have caught this feature sitting two-thirds built.

When the routes land, the checks each row of the status table needs are:

- `lib/reports.ts` — against real Postgres: dedupe refreshes the open row instead of
  stacking tickets; queue `openCount` and reporter label; snapshot bounds, including a
  scan that the keys it returns contain no storage key, no signed URL and no file path;
  a missing target degrades to `{ exists: false }`; single-flight disposition;
  re-report after close; the profile schema dropping role keys.
- the report sheet and the Moderation panel — in a DOM: the fixed reason list, nothing
  pre-selected and Send inert until something is; the note trimmed and the exact target
  id filed; the sheet closing on success and showing no outcome; for a member the
  moderation panel renders *nothing* and does not even issue the request; for an admin
  the row expands into the snapshot; the only two disposition buttons exist and no
  button matching /suspend|delete|mute|block/ does.
