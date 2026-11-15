# Voice and video calls

**Status: implemented** for direct chats and group voice lounges using WebRTC.
Signalling is stored in Postgres and wakes clients through `/api/events`; media
travels peer-to-peer when possible. Secret chats and blocked direct peers cannot
use these calls. Group rooms use a mesh with a maximum of eight participants.

## Direct calls and ringing

An authenticated, unlocked, open MatChat tab discovers incoming calls through a
small authenticated inbox, refreshed on chat events, reconnect/wake, and every
five seconds as a repair path. The inbox only returns recent rings in direct
chats the recipient belongs to, from an unblocked caller who is still in the
room. Caller identity comes from the account, not the ring payload. Accepting in
another tab or the caller leaving removes the call from the inbox. Rings expire
after 40 seconds; the caller can cancel and the recipient can decline. The
outgoing screen says “Calling”, not “connected”, while waiting.

A browser may block sound until the user has interacted with the page; it can
also suspend background tabs. Ringing is best effort, not a native phone call:
closed-app call alerts use best-effort Web Push when VAPID is configured and the
recipient has enabled and subscribed to notifications. The normal notification,
chat mute, block, DND and quiet-hours settings apply. Push may be delayed or
dropped; a notification can remain visible after a caller cancels, and opening
it checks the current call inbox rather than automatically answering. On iOS,
Web Push requires a supported installed Home Screen web app and permission; it
is not a native CallKit incoming-call screen. Test on the actual browsers and
phones you intend to support. Accepting needs microphone
permission; video also needs camera permission and may fall back to audio.

## Call history and its retention

`direct_call_history` records one row per ring (caller, recipient, the signal it
came from, and when it was answered, declined or ended). It is written only when
the same authenticated inbox would have delivered the ring, so a blocked caller
or a ring outside its 40-second life cannot appear in someone's history. A row is
marked answered when the recipient joins the room — that is evidence of a join,
not of audible media, and the UI should not claim more.

Rows are pruned 90 days after `started_at` by the cleanup job's
`sweepOldCallHistory` (`CALL_HISTORY_RETENTION_MS`). Measuring from the start and
not from the end is deliberate: a caller that crashed before closing the record
leaves an un-ended row, and those are exactly the rows that would otherwise never
expire.

## TURN configuration

Without a relay, restrictive networks may prevent media from connecting even
when signalling works. Supply a coturn-compatible server and set both values on
the server, then redeploy:

```
TURN_URLS=turns:turn.example.com:443?transport=tcp,turn:turn.example.com:3478
TURN_SHARED_SECRET=<coturn static-auth-secret>
```

The server mints one-hour TURN REST credentials using HMAC-SHA1 and returns
those to authenticated room members. The shared secret never goes to the client.
TURN is optional and must be operated separately; setting environment variables
does not prove that the relay, firewall, TLS or quotas are working. Restrict and
monitor the relay. A live cross-network test is necessary.

## Deployment verification

Use two accounts on separate browsers/devices, ideally separate networks and
server instances. Verify audio and video, decline, cancellation, no answer,
permission denial, tab sleep/reconnect, an SSE interruption, and a restrictive
network with and without TURN. Confirm call indicators and controls with a
keyboard, screen reader and reduced motion. Avoid claiming these cases passed
based on local unit tests alone.


---

## Earlier architecture notes (historical)

These notes predate the current implementation described above; configuration and status claims here may be out of date.

# Voice and video calls — P2P WebRTC architecture & TURN notes

**Status: implemented (P2P WebRTC Voice & Video for Direct & Group Chats).**
Direct 1:1 chats (`chats.type = "direct"`) and group lounges (`chats.type = "group"`)
use persisted Postgres signaling (`voice_room_participants` + `voice_room_signals`)
woken via `notifyChat` SSE ticks, paired with isolated browser-to-browser
`RTCPeerConnection` media in `lib/voice-room-rtc.ts` (audio, camera video, and
`getDisplayMedia` screen sharing). Secret chats (`chats.type = "secret"`) and
blocked peers are strictly excluded.

> **Network / NAT note (`TURN_SHARED_SECRET`):** Out of the box, MatChat uses
> zero-cost public STUN servers (`buildVoiceIceServers`). When both peers sit
> behind strict symmetric NAT/firewalls without a TURN relay, the UI surfaces an
> explicit `nat_blocked` diagnostic banner rather than hanging silently. Operators
> who want 100% enterprise/symmetric-NAT relay coverage can add `TURN_URLS` and
> `TURN_SHARED_SECRET` as described in §2 below.

---

## 1. Why this is not simply "add WebRTC"

The media half of WebRTC is the easy half. `RTCPeerConnection`, `getUserMedia`
and the track plumbing are perhaps 300 lines of client code. Two pieces of
*infrastructure* are what stand in the way, and neither can be written around in
application code.

### 1.1 Signalling: the realtime layer cannot carry it

Before two browsers can exchange audio they must exchange, in a few seconds:

- an SDP **offer** from the caller,
- an SDP **answer** from the callee,
- a burst of **ICE candidates** from both sides (typically 5–20 each),
- and call control: ring, accept, decline, cancel, hang up, busy.

That is bidirectional, low-latency, *payload-carrying* message passing. Here is
what this project actually has, from `lib/realtime.ts` and
`app/api/events/route.ts`:

| Mechanism | Carries payload? | Reaches other instances? | Latency |
|---|---|---|---|
| In-process bus (`subscribe`/`publish`) | Yes | **No** — same server instance only | ~milliseconds |
| DB activity tick (SSE fallback) | **No** — emits a bare `{type:"chat", chatId:null}` ping | Yes | up to `SSE_DB_TICK_MS` (3 s) |

Neither row is sufficient on its own, and their union is not either. On a
single-instance deployment the bus would work; on any multi-instance or
serverless deployment — the shape this app targets — a caller and callee served
by different instances share no memory, and the only cross-instance channel is a
3-second ping with no room for an SDP blob.

Note the contrast with typing indicators, which *are* bus-only. That is
acceptable precisely because a lost typing event is invisible; a lost ICE
candidate is a failed call.

The obvious fix — Postgres `LISTEN`/`NOTIFY` — was investigated and ruled out
earlier in this project, for reasons that still hold:

- `lib/db.ts` uses the Neon **HTTP** driver, which is stateless per query and
  holds no session. `LISTEN` is a session-level feature.
- Neon's pooled endpoint runs PgBouncer in **transaction mode**, which does not
  support session-level features either.
- A Neon branch that scales to zero (~5 min idle) drops every listener it had.

**Therefore signalling must be persisted and polled, not pushed.** That is
section 3.

### 1.2 NAT traversal: there is no TURN server

Even with perfect signalling, a direct peer-to-peer connection is impossible
when both peers sit behind symmetric NAT, CGNAT, or a firewall that blocks UDP.
The fix is a TURN relay, and the project has none — no `TURN_URL` or equivalent
appears anywhere in the codebase or environment.

Published figures for the share of consumer WebRTC connections that require a
TURN relay cluster at **15–30%**, trending upward as carrier-grade NAT spreads:

- ~15–20% for consumer/home-Wi-Fi mixes ([Forasoft](https://www.forasoft.com/learn/video-streaming/articles-streaming/nat-stun-turn-ice-webrtc))
- 15–30% overall, ~25–35% for mobile-heavy usage, 30–50% on enterprise networks;
  Chrome UMA shows ~20–25% of sessions using relay candidates ([dev.to](https://dev.to/alakkadshaw/nat-traversal-how-it-works-4dnc))
- 15–25%, described as stable over many years ([videocalling.app](https://videocalling.app/glossary/turn))
- ~85% inside corporate networks specifically ([celloip](https://celloip.com/blog/webrtc-turn-server-production-guide/))

A STUN-only implementation is therefore not "calls with a few edge cases". It is
a feature that silently fails for roughly one connection in four, on exactly the
networks people use most — mobile data and office Wi-Fi. The user-visible
symptom is the worst kind: permissions granted, camera light on, "Connecting…"
forever. Shipping that would violate the project's standing rule against fake or
misleading functionality.

---

## 2. Infrastructure prerequisites

Calls become buildable once these exist. Neither is a code change.

### 2.1 A TURN server

`coturn` is the standard open-source implementation (BSD licensed).

- **Ports:** UDP 3478 (STUN/TURN), TCP 3478, UDP/TCP 5349 (TLS/DTLS), relay
  range UDP 49152–65535. **TURN over TLS on TCP 443** is the last-resort
  fallback that survives restrictive corporate firewalls and should be enabled.
- **Capacity:** a tuned 4-core / 8 GB / 1 Gbps instance handles roughly
  5,000–10,000 concurrent *audio* sessions.
- **Bandwidth:** a relayed audio call is ~50–80 kbps per direction, and TURN
  carries both directions, so budget ~2× per relayed call. Audio-only keeps this
  cheap; video is 10–20× higher.
- **Credentials must be short-lived.** Never ship static TURN credentials to the
  browser — they are trivially extracted and the relay becomes an open proxy.
  Use RFC 5766 time-limited credentials: `username = <expiry unix ts>:<userid>`,
  `credential = base64(hmac_sha1(shared_secret, username))`, minted server-side
  per call with a short TTL (see §4.1).

A managed service (Twilio, Metered, Xirsys) is simpler below ~1,000 concurrent
users; self-hosting is substantially cheaper above that.

### 2.2 Environment variables

Introduce, and treat as the feature flag — if unset, calling stays off:

```
TURN_URLS=turns:turn.example.com:443?transport=tcp,turn:turn.example.com:3478
TURN_SHARED_SECRET=<coturn static-auth-secret>   # server-only, never sent to the client
STUN_URLS=stun:stun.l.google.com:19302           # optional; STUN alone is not enough
```

`TURN_SHARED_SECRET` must never reach the browser. The client receives only a
minted, expiring username/credential pair from the endpoint in §4.1.

---

## 3. Signalling design (once the above exists)

The constraint from §1.1 forces the shape: **persist signals in Postgres and
poll them quickly while — and only while — a call is negotiating.** This is
unglamorous but correct, survives instance changes mid-call, needs no new
driver, and reuses the authorization already in `lib/queries.ts`.

### 3.1 Schema

Two tables. Migration `0017_calls`, following the existing conventions
(`IF NOT EXISTS`, no `CREATE INDEX CONCURRENTLY`, journal index 17).

```
calls
  id            uuid primary key
  chat_id       uuid not null references chats(id) on delete cascade
  caller_id     uuid not null references users(id) on delete cascade
  callee_id     uuid not null references users(id) on delete cascade
  kind          text not null            -- 'audio' | 'video'
  status        text not null            -- ringing|accepted|declined|missed|ended|failed
  started_at    timestamptz not null default now()
  answered_at   timestamptz
  ended_at      timestamptz
  end_reason    text                     -- hangup|declined|timeout|error|busy
  index (chat_id, started_at desc), index (callee_id, status)

call_signals
  id            bigserial primary key    -- monotonic cursor for polling
  call_id       uuid not null references calls(id) on delete cascade
  sender_id     uuid not null references users(id) on delete cascade
  kind          text not null            -- 'offer' | 'answer' | 'ice'
  payload       jsonb not null           -- SDP or a single ICE candidate
  created_at    timestamptz not null default now()
  index (call_id, id)
```

`call_signals` is transient: delete rows for a call once it ends, and sweep
anything older than an hour. It is a mailbox, not a log. `calls` is the durable
record and is what a future call-history UI would read.

### 3.2 Endpoints

All authenticate, validate route params and body with Zod, gate two-step via
`gateTwoStep`, and verify the caller is a participant of the chat. Critically,
**every one of them must run `canInteractWithUser`** — a blocked user must not be
able to make another user's phone ring. That helper already exists from Phase 0
and is the reason this design does not need new authorization logic.

| Method | Path | Purpose |
|---|---|---|
| `POST` | `/api/calls` | Start a call in a direct chat. Rejects if either party blocks the other, if the callee already has a live call (busy), or if the chat is not `direct`. Returns the call row. |
| `GET` | `/api/calls/incoming` | Any call `ringing` for me. Polled by the app shell. |
| `POST` | `/api/calls/[id]/accept` | Callee only, only while `ringing`. |
| `POST` | `/api/calls/[id]/decline` | Callee only. Sets `declined`. |
| `POST` | `/api/calls/[id]/end` | Either party. Idempotent. |
| `POST` | `/api/calls/[id]/signals` | Append one signal. Sender must be a party to the call. |
| `GET` | `/api/calls/[id]/signals?after=<id>` | Signals after a cursor, excluding my own. |
| `GET` | `/api/calls/ice` | Mint short-lived TURN credentials (§4.1). |

### 3.3 Polling cadence

Polling is confined to the states where it is needed, so idle users cost
nothing:

- **Idle:** no call polling at all. Incoming calls piggyback on the existing SSE
  `chat` event, which already fires on the DB tick; the client then hits
  `/api/calls/incoming` once. Worst-case ring latency is `SSE_DB_TICK_MS` (3 s),
  which is acceptable for a phone starting to ring.
- **Negotiating** (`ringing` → `accepted`, roughly 2–10 s): poll
  `/api/calls/[id]/signals` at **~700 ms**. This is the only fast poll, it is
  short-lived, it is indexed on `(call_id, id)`, and it stops the moment ICE
  reaches `connected`.
- **Connected:** stop polling signals entirely. Media flows peer-to-peer; the
  server is no longer involved. Poll call *status* at ~3 s only to notice a
  remote hangup.

### 3.4 Ringing, timeouts and cleanup

- A `ringing` call older than **45 s** with no answer becomes `missed`. Enforce
  this **server-side** when the row is read — never trust a client to time out
  its own call, or a caller who closes their laptop leaves the callee ringing
  forever.
- On `missed`, `declined` or `ended`, insert a `system` message into the chat so
  the conversation shows "Missed call" / "Call ended · 4:12". This reuses the
  existing system-message rendering (`MessageList.tsx`) and needs no new UI.
- Deleting a user cascades both tables. Verify against the Phase 0 rule that
  account deletion must not destroy the other party's history: the `system`
  messages live in `messages` and survive independently, which is correct.

---

## 4. Client design

### 4.1 ICE configuration

```
GET /api/calls/ice  →  { iceServers: [ { urls: [...], username, credential } ], ttl: 300 }
```

Minted per call, expiring in ~5 minutes, derived from `TURN_SHARED_SECRET` which
never leaves the server. If TURN is not configured the endpoint returns 503 and
the client keeps the buttons disabled — the feature is either reliable or
visibly off, never flaky.

### 4.2 Components

Reuse, do not reinvent:

- `useCall(chatId)` — a hook alongside `use-chat-popovers.ts` /
  `use-message-selection.ts`, owning the `RTCPeerConnection`, local/remote
  streams, and the state machine `idle → ringing → connecting → connected → ended`.
- `CallOverlay` — a portal, like the existing `Popover`, showing avatar, name,
  elapsed timer, mute and hang-up. Must honour dark/day mode, be usable at
  mobile widths, and be dismissible with Escape only when it is safe to do so.
- Incoming calls render in the app shell (`app/(app)/page.tsx`), not in
  `ChatWindow` — a call can arrive while a different chat, or no chat, is open.

### 4.3 Failure states must be explicit

Every one of these needs a real, non-silent UI:

- microphone permission denied,
- callee did not answer (45 s),
- callee declined, or is busy on another call,
- **ICE failed** — "Couldn't connect on this network." This is the TURN case
  from §1.2 and is the single most likely failure. It must never present as an
  indefinite "Connecting…".

### 4.4 Browser and platform notes

- `getUserMedia` requires a **secure context** (HTTPS or localhost).
- iOS Safari will not autoplay remote audio without a user gesture; the accept
  button is that gesture — attach the stream inside its handler.
- Only one `getUserMedia` audio capture at a time; releasing tracks on hangup is
  mandatory or the mic indicator stays lit.
- Background tabs are throttled, which is another reason the fast poll must be
  short-lived.

---

## 5. Testing requirements

To match the standard of the other phases, calls would need:

- **`scripts/verify.ts`** — authorization above all: a non-participant cannot
  post signals to someone else's call; a **blocked** user cannot initiate one;
  the callee alone can accept/decline; `?after=` never returns another user's
  own signals back to them; a stale `ringing` call reads as `missed`; a second
  concurrent call to a busy callee is rejected.
- **`scripts/ui-verify.ts`** — the overlay renders each state, the timer counts,
  hang-up releases tracks, and every failure in §4.3 shows a real message.
- **Manual, two real devices on different networks** — including one on mobile
  data — which is the only way to genuinely exercise TURN. This cannot be
  simulated in the sandbox, and is the honest reason a spec is more useful right
  now than an untestable implementation.

---

## 6. Estimated scope

| Piece | Rough size |
|---|---|
| Migration + query layer | ~250 lines |
| 8 API routes | ~400 lines |
| `useCall` hook + peer connection | ~350 lines |
| `CallOverlay` + incoming UI | ~300 lines |
| Verify + UI-verify coverage | ~400 lines |
| coturn provisioning and TLS | infrastructure, not code |

The code is a few days' work. The prerequisite is a TURN deployment and a way to
test across real networks; without those, none of it can be validated.

---

## 7. Summary

Calls are the one feature in this project's plan that cannot be completed
honestly inside the current stack. Everything else was implemented or, where the
underlying capability did not exist, removed rather than faked — the Calls,
Gifts and Saved-music privacy scopes were deleted in Phase 11 for exactly this
reason.

The two blockers are specific and actionable: **a TURN relay**, and **a
signalling path**, for which §3 gives a design that works within Neon's
constraints. When TURN exists, this document is the implementation plan.
