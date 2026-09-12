# Platform roles: who runs the app, and what a tick means

Four questions this file answers, in the order people actually ask them:

1. *"How do I make somebody a music admin?"* → [Granting a role](#granting-a-role)
2. *"How do I make myself the owner of the whole app?"* → [The first owner](#the-first-owner)
3. *"What is the tick next to your name?"* → [The official tick](#the-official-tick)
4. *"I signed in, and I still have no tick and no Manage button."* →
   [Still a member](#still-a-member-three-checks)

## The ladder

Declared once, in `lib/platform-roles.ts`, as roles and the capabilities each one
unlocks. Nothing else in the app is allowed to hardcode `role === "admin"`: routes
ask "may this account write the music catalog?", and the answer comes from this
table. That is the whole reason a music curator can exist without also acquiring a
moderation queue.

| Role | Label | Unlocks |
| --- | --- | --- |
| `owner` | Owner | Everything below, **plus** granting and revoking roles. Carries the public tick. |
| `admin` | Admin | The music library, and reading the staff roster and its log. |
| `curator` | Music curator | The music library: songs, playlists, AI mixes. Nothing else. |
| `member` | Member | No platform powers. This is what revoking a role produces. |

Two rules are load-bearing, not cosmetic:

* **Only an owner may change roles.** An admin who can appoint admins can
  re-appoint themselves after being demoted, so the ladder would have no
  bottom. The refusal is told to the caller, in words, rather than returned as a
  bare 403.
* **Nobody edits their own role, and the last owner cannot be changed at all.**
  One rule closes two holes: an owner cannot lock themselves out (or be locked out
  by a compromised co-owner), and cannot step down to `member` as a shortcut around
  the guards while keeping a private path back in. `docs/MODERATION.md` and this
  file both exist because that reasoning needs to be written down somewhere an
  operator will read it.

`chat_participants.role` — the owner/admin/member *of one group* — is a different
axis, lives in `lib/queries.ts`, and grants nothing platform-wide. Being able to
mute people in your book club is not being able to read the app's reports.

## The first owner

Nothing in the app can create an owner, because an owner is what the app's admin
routes trust. That is a boot-time problem, and it has a boot-time answer:

```bash
MATCHAT_OWNER_USERNAMES=Matin
```

`instrumentation.ts` applies it after the database is settled and before the first
request is served. Handles may be comma- or space-separated, an `@` prefix is
tolerated, and the lookup is case-insensitive (so `Matin` matches `matin`).

Why an env var rather than a route, a setting, or a signup form:

* it cannot be reached from the network, so no CSRF, no leaked cookie and no
  over-permissive endpoint can mint an owner — only somebody with deploy access;
* it works on Vercel, where there is no shell and no way to run SQL;
* it **promotes only**. It never demotes, and it does not re-promote an owner that
  another owner revoked, because an env var that resurrects power on the next
  redeploy is a revocation that did not happen. The rule is enforced against
  `platform_grants`, not against the current role: `platform_role = 'member'` cannot
  tell a handle the app never promoted from one an owner deliberately removed, and
  only the audit row remembers across a restart. A revoked handle is left alone and
  logged as such, so a boot never quietly undoes an owner's decision. Putting that
  role back is the deliberate act it was the first time — **Staff & permissions**,
  or `npm run admin:staff -- grant @handle owner`.

So: set it once, and from then on the app owns the roster. A mistyped handle is
logged as a warning naming the variable (a silent no-op is how an operator loses an
afternoon), and a failure never breaks the boot.

Self-hosters with shell access have a second door with the same guards:

```bash
npm run admin:staff -- list
npm run admin:staff -- grant @lina curator --note "launch catalog"
npm run admin:staff -- revoke lina
npm run admin:staff -- roles
```

It calls `setPlatformRole`, the same function the HTTP route calls, so it inherits
the audit trail and the last-owner rule instead of becoming an unguarded second
copy of the security model. Pass `--as you@example.com` and the log names a human
rather than "a shell".

## Granting a role

Settings → menu → **Staff & permissions**, or **Team** in the Music header — the two
open the same panel (`components/admin/StaffPanel.tsx`).

Type a handle, pick a role, optionally say why. The server resolves the person from
the `@handle`; ids are never accepted as the target of a promotion, because an
identifier that decides *who gets power* must not come from the party asking for
them. Every row in the panel shows when a role was acquired and who granted it.

A member sees no panel and issues no request for it — a 403 is a correct answer and
a terrible experience, and a hidden panel that still fetches is a probe. An admin
sees the roster read-only, with the reason.

`GET /api/admin/roles` returns the roster and the log; `POST` to the same URL
grants, and revokes with `role: "member"` (one mutation, one endpoint, one audit
path — a separate revoke route would have to re-derive the last-owner guard from
scratch, and would forget it eventually).

## Nicknames: the public credit

Staff rows in the panel carry an optional **nickname** — the name that staff
member is credited under on the shared music catalog ("Added by …" under a song,
"by …" on a playlist). It exists so public attribution never has to publish a
private person's display name.

The rules mirror the role rules, with self-service where a role forbids it:

- **a staff member sets their own** (a curator picks their own DJ name);
- **the owner sets anyone's** — including a former staff member's, which is the
  only way to retire a credit that outlived its role;
- nicknames are unique case-insensitively and ≤ 40 characters; empty clears.

One writer, like the role column: `setStaffNickname` (lib/permissions.ts), behind
`POST /api/admin/nickname`. A former staff member with no nickname is credited
neutrally as "MatChat staff" rather than by their name — a demotion must not
freeze a real name onto every song they ever added. See
[`MUSIC.md`](MUSIC.md#attribution-who-added-what) for the display side.

## Auditing: `platform_grants`

Every grant, revocation and bootstrap appends a row: who did it, to whom, from what
handle, which role, and the note. Rows are never updated or deleted, and the target
is remembered by **username as well as id**, so a deleted account cannot take its
own promotion history with it — otherwise the trail is only evidence about people
who are still around.

This table is the reason an in-app grant is as safe as the env var was, for a
different reason: the env var was unforgeable because nobody could edit it; a grant
is auditable because every one names its author.

## The official tick

**One tick, one meaning: this is the account that owns the deployment.** It renders
on the owner's profile, in the chat list, in the chat header, next to their name on
every message they sent, on forwarded copies of their messages, in search results,
in contact lists, and in group member rows.

It is tied to `owner` alone (`VERIFIED_ROLE`) — not to "anybody with power". A tick
is a claim the deployment makes about itself, and every account wearing one is the
account worth impersonating. Curators and admins therefore have authority and no
public marker; the roster of who has power is behind `staff.read`, exactly as
`docs/MODERATION.md` has always argued it should be. An opt-in toggle would put the
security decision in the hands of the person least equipped to weigh it, and a
badge an account can switch off is a badge that can be switched off during an
incident.

Two things it is **not**:

* **not "verified email"** — that is `users.email_verified`, surfaced as a nudge, and
  it must never share this glyph, or the tick becomes a prize for confirming an
  inbox;
* **not an authorization** — `GET /api/users/verified` answers "should I draw a
  badge", and nothing may be gated on it. Every privileged route re-reads the role
  from the database on every request.

### Why the tick is a cached set, not a column on every row

`GET /api/users/verified` is fetched once per session and read by whatever renders a
name (the whole app shares one React Query cache). Stamping `verified: true` into
every payload that can name a person would be more wire and a slower lie: a badge
written into a message row at send time outlives the revocation, which is the
"cookie that says admin for thirty days after the demotion" bug this repository
already refused, relocated into the chat log. With a live read, a revoked owner
loses the tick everywhere at once — including next to messages they sent years ago.

## Still a member: three checks

The symptom is always the same shape — no tick next to your name, no **Manage** on
the Music surface, no **Team** button, and `{"role":"member","capabilities":[]}`
from `GET /api/music/access`. All three follow from the rung, and every rung is read
live, so a promotion shows up on the next page load without signing out and back in.

Ask the deployment, in this order. Each answer is a JSON body in the tab where you
are already signed in — no console, no SQL:

1. **What am I?** `GET /api/me` → `role`. `member` means no rung was ever granted to
   this account, or the one it had was revoked.
2. **Does anybody hold the tick?** `GET /api/users/verified` → `accounts`. This is
   the same read the badge is drawn from, and it is deliberately readable by any
   signed-in account. An **empty list** means the deployment has no owner at all, so
   nobody can grant anything from inside the app — that is the boot-time case the
   env var above exists for. A handle that is not yours means somebody else owns the
   deployment and only they (or a shell) can promote you.
3. **Is the database real?** `GET /api/health` → `checks.DATABASE_URL`. `ok` is a
   real Postgres, and roles persist. **`demo` is the seeded in-memory database**:
   accounts, and therefore every role, are thrown away on each restart or redeploy,
   so a promotion can never stick no matter how it was granted. Fix `DATABASE_URL`
   first, then grant the role — otherwise the next fixable-looking bug is this one,
   again.

Then get the rung by whichever door you have:

| You have | Do this |
| --- | --- |
| A signed-in owner | Settings → **Staff & permissions** (or **Team** in Music), type the `@handle`, pick Owner |
| Deploy access, no shell (Vercel) | `MATCHAT_OWNER_USERNAMES=<handle>` in the project's env vars, then **redeploy** — env changes apply to new deployments, and the account must already exist |
| A shell with `DATABASE_URL` | `npm run admin:staff -- grant @handle owner --as you@example.com` |

Two things people read as bugs and should not: the tick is **owner-only**, so a
curator or admin who can manage the whole music library still wears none; and the
env var will not restore a handle an owner revoked — that is on purpose, and the
panel or the CLI is the way back (see [The first owner](#the-first-owner)).

## Where this is verified

* `verify.ts` §43 — against real Postgres: the ladder's capability table; a curator
  may write the catalog and may not read the roster; an admin may read it and may
  not grant; no self-edits; the last owner cannot be demoted, by an owner or by the
  CLI's own path; every change writes an audit row and every refusal writes none;
  the boot-time env var promoting an existing account, being a no-op on the second
  boot, and **leaving a handle an owner revoked alone** while still promoting a
  handle nobody has ever revoked in the same boot; unknown handles and no-ops; the
  `platform_role` **writer scan** over the server
  tree (exactly the setters this file names), and the profile schema dropping role
  keys.
* `verify:ui` — in a DOM: a member renders no staff entry and issues no request; an
  admin gets the read-only roster with the reason; an owner gets the form; the tick
  renders for an owner and not for an admin, and it renders by id or by handle.
* `audit:routes` — `/api/admin/roles` and `/api/users/verified` must gate on a
  session like every other route, and are flagged if they ever stop.

## What is deliberately *not* here

* **No self-service.** There is no way to ask for a role, vote on one, or buy one.
  A request path that grants platform power to its caller is not a permissions
  system.
* **No suspension or banning from this panel.** `users.account_status` is still
  consulted in exactly one place and nowhere on the request path — see
  docs/MODERATION.md for what would have to be built before a "cut this account
  off" button would mean anything. Do not read `admin` as that.
* **No inherited chat authority.** A group's owner has no platform role, and having
  a platform role does not make you a member or an admin of anybody's group.
