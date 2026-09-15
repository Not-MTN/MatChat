# MatChat Games — turn-based, chat-anchored, server-authoritative

**A game is a conversation with rules.** Games live where the people already
are — inside a direct chat, as a card in the thread — and in the hub pane
beside Music (`MatChat ├── Chats ├── Music └── Games`). No separate site, no
lobby, no matchmaking: you challenge someone you are already talking to, and
the game lives in that conversation until it ends.

The design is built around one hard constraint and one hard rule:

- **The $0 budget.** Free-tier hosting (Vercel Hobby) and a free-tier database
  (Neon, 100 CU-hours/month, scale-to-zero). Nothing in Games may add a paid
  service, a new always-on process, or a per-client polling loop.
- **The No-Polling Rule.** No timers, no ticks, no game-specific streams. A
  game changes exactly when a person changes it, and the ONE realtime path is
  the existing SSE event stream. Everything else is a read that happens when a
  surface opens.

## The two-table model

| Piece | Where | Rule |
| --- | --- | --- |
| Sessions | `games` | One row per game: `kind`, `status`, `state` (jsonb), `move_count` (the CAS token), seat pointers (`turn_user_id`, `winner_user_id`), `created_by` (the accept-authority), lifecycle stamps. **The state contains the move history** — there is no `game_moves` table. |
| Seats | `game_players` | `(game_id, user_id)` primary key + `seat` (0/1). Membership IS authorization: every read joins through this table, and a game you are not in is indistinguishable from a game that does not exist (both answer 404). |

Why no move table: a finished tic-tac-toe state is ~150 bytes. Splitting moves
into rows would multiply every game into N statements to write and N+1 to read,
on a database whose free budget is compute-hours — to gain nothing the MVP
needs. The engine's state carries an append-only `moves` array instead, so
`initialState()` + recorded moves replay to the recorded state byte-for-byte
(the verify harness pins this in §54), and a future move-scrubber has its data
without a migration.

Account deletion is the schema's honesty test: `game_players` rows **cascade**
(the game is no longer theirs to see), `turn_user_id`/`winner_user_id` **set
null** (history may not name a person who asked to be forgotten), and an
active game missing a player is **abandoned** by the next read or sweep.

## One card, one session

A challenge mints a `type: "game"` message — server-built metadata
(`{ game: { id, kind, label, icon } }`, the music-share snapshot tradition),
never client-authored. That SAME card shows the invite, the live status and
the final result, because they are one session at different ages:

- There is **no result message** and no transcript edit when a game changes.
  A game transition changes no message row, so the transcript is never
  refetched for a move — the card repaints from its own query.
- The card's identity (label, icon) comes from the row's snapshot; everything
  that can change comes from `GET /api/games/[id]`, keyed `["game", id]`.
- A **rematch** is a NEW card and a NEW session with the seats swapped, never
  an in-place reset: a finished game is a finished record, and the first-move
  advantage alternates. It requires fresh acceptance — consent is not
  automatic.

## Server-authoritative play

The client may paint one step ahead (the in-flight cell) for instant feel;
nothing else is trusted.

- **Engines own rules.** `lib/games/tictactoe.ts` is a pure module — strict
  zod move schema, `applyMove(state, move, seat)` returning a verdict and a
  successor. The server runs it as the authority; the client runs the same
  module for optimism. One source of rules, two audiences.
- **The session layer owns turns.** Every transition is ONE compare-and-swap
  `UPDATE … WHERE move_count = <read> AND status = <expected> AND
  turn_user_id = <mover>`: a duplicate submission, a double-tap and a genuine
  race all collapse to "zero rows updated" → `409 game-conflict` → the client
  refetches. There is no read-modify-write anywhere (the Neon HTTP driver has
  no transactions; the CAS is the serialization).
- **The server crowns the winner.** `winnerSeat` is computed from the engine's
  result and written in the same CAS. A client cannot modify the winner
  because no request carries one.
- Resignation is infrastructure (`active → finished`, winner = other seat,
  `result.reason = "resign"`) — it needs no engine cooperation, which is the
  point: a game's exit doors cannot depend on its rules module.

## Lifecycle

```
invited ──accept──▶ active ──move/…──▶ finished     (won / draw / resigned)
   │                   │
   ├─decline─▶ declined ├─30d stale or orphaned─▶ abandoned
   └─7d TTL──▶ expired  └─(invite TTL dies at accept)
```

Expiry is **lazy first**: every single-game read flips an overdue invite to
`expired` and a stale-or-orphaned active game to `abandoned` (one CAS + one
frame), so a card on screen is always current without a cron. The cleanup job
(`sweepGames` in `lib/jobs.ts`, batched 200-row passes) is only the backstop
for games nobody opens again.

Blocking prevents **new challenges** in both directions (the two verdicts stay
distinguishable, like `POST /api/chats`) and deliberately does nothing to
games already in flight — a block is not a pause button on someone else's
finished record.

## Realtime: pointer frames, no payloads

A transition emits `notifyChat(db, chatId, "game", { gameId })` from the
queries layer (routes do zero realtime work, so no route can forget the
frame). The frame names the game and carries **nothing else** — not the board,
not the mover:

- A replayed or overheard frame can only cost a refetch, never leak a
  position; the refetch's own membership check is the authorization.
- The client invalidates `["game", id]` + the `["games"]` list prefix and
  returns — the transcript is untouched, the chat list is untouched.
- The frame is durable (`chat_events`), so it survives a reconnect through the
  same replay every other event uses. SSE only: no polling endpoint, no game
  tick, nothing new running anywhere.

## API and rate limits

| Route | Purpose | Bucket |
| --- | --- | --- |
| `POST /api/games` | Challenge `{opponentId, kind, clientKey?}` → 201 card + view | `gameChallenge` 20/h |
| `GET /api/games` | Hub: `scope=mine` (your-turn-first) / `scope=history` (keyset) / `stats=1` | — (a mount is not an attack) |
| `GET /api/games/[id]` | The per-viewer view; runs lazy expiry | — |
| `POST /api/games/[id]/respond` | `{action: accept\|decline}` | `gameRespond` 30/10min |
| `POST /api/games/[id]/move` | Body IS the raw move (`{cell:4}`); the engine's schema validates | `gameMove` 60/min |
| `POST /api/games/[id]/rematch` | Finished games only; new invite, seats swapped | `gameRematch` 10/10min |
| `POST /api/games/[id]/resign` | `{}` → finished, other seat wins | shares `gameRespond` |

Error vocabulary: `404` for anything you are not a player of (existence
equality), `409 game-conflict` for every "the game moved on" (the client's job
is a refetch and the frame makes it automatic), `400` for engine-refused moves
(with the engine's own sentence), `403` for the blocking matrix, `429` for the
buckets.

Cost model: one move ≈ five single-row statements (context join, CAS update,
event row, event prune-check, view hydrate) plus one frame — bounded per user
at 60/min, ~4× a human blitz peak. That is the number the whole design is
budgeted around.

## Adding a game

The registry (`lib/games/index.ts`) is the ONLY place a kind is announced to
the server; routes, schema, realtime plumbing and cards never name a kind.
Adding Connect 4 later is exactly four touches:

1. One literal in `GameKind` (`lib/games/types.ts`).
2. One engine module beside `tictactoe.ts` — `initialState`, strict
   `moveSchema`, pure `applyMove`, `maxStateBytes`.
3. One line in `ENGINES`.
4. One board component (and a `view.kind === "connect4"` branch where boards
   are dispatched).

An unregistered kind resolves to `null`, never a throw: a retired game must
not 500 someone's history page — its cards keep rendering from their metadata
snapshot. Contract constants live in `lib/games/types.ts`; the wire enum is
derived from the live registry, so schema and code cannot drift.

## Where games are — and are not

Direct chats only. A game is a session between exactly two people anchored to
their conversation: groups, channels and secret chats get no attach-menu entry
and the server refuses the challenge (a menu item that always fails is worse
than an absent one — the poll rule). Turn-based only: the approved roadmap is
Tic-Tac-Toe → Connect 4 → Chess; nothing with physics or per-second state
(Pool) belongs on this infrastructure.

## Demo and verification

Demo mode seeds one pending invite (Mira → you, Accept/Decline live in her
chat) and one finished game (you beat Kenji on the diagonal, "Play again"
waiting) — both played through the real engine at seed time, so demo states
are byte-identical to live ones.

The harness pins the contract in §50–§55 of `npm run verify`: routes exist and
enforce their buckets (§50), membership-is-authorization and one-shot consent
(§51), engine judgment + CAS serialization under a real race (§52), resign and
seat-swapped rematch (§53), engine determinism and registry behavior (§54),
hub ordering, records, sweep and the realtime pins (§55).
