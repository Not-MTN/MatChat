# Monopoly-Style Game — Architecture Audit & Phase Plan

**Status: audit complete; decisions locked (2026-09-22, see §8).**
**Phase 0 (infra widening) is implemented and green** — seat ranges,
`games.config` + `configSchema`, and the `concede` hook landed 2026-09-22 with
all 2874 engine-harness checks, all 1300 UI checks, `verify:schema`,
`check:migrations`, `audit:routes`, `audit:security` and `verify:limits`
passing, and every pre-existing kind byte-for-byte unaffected (new pins in
verify §64).
**Phase 1 (ruleset & maps foundation) is implemented and green** — the
vocabulary (`lib/games/estates/types.ts`), the mode/config/resolution language
(`lib/games/estates/rules.ts`), the original forty-space founding map
Founder's Row with its two original decks (`lib/games/estates/maps/classic.ts`)
and the boot-validating map registry (`lib/games/estates/maps/index.ts`)
landed 2026-09-23 with all 2921 engine-harness checks and all 1300 UI checks
passing (with the lint suite's thirteen pre-existing BackgammonBoard findings
unchanged and everything else clean). No engine is registered yet — the game
remains invisible to users, as planned (new pins in verify §65).
**Phase 2 (engine core) is implemented and green** — `lib/games/estates/engine.ts`
(turn cycle, movement and salary, doubles and the speed roll, the Lockup,
purchase offers, sequential auctions as a turn-passing subphase, rents for
deeds/groups/rails/utilities, taxes and the Fountain Rest jackpot, bankruptcy
with creditor settlement and every ending, team sides, the log ring, redact,
`concede`, `estatesLegalMoves`) landed 2026-09-23 with all 3325 engine-harness
checks and all 1300 UI checks passing. The one deliberate scope-shift from the
phase table: **auctions moved from Phase 3 into Phase 2** — a classic
(auctions-on) table's declined deed could not honestly return to the bank, and
the no-superficial-modes rule outranks phase labels. Also landed: the
challenge/rematch paths now build the opening state *before* any chat, row or
card exists and answer engine refusals (mode/seat coherence lives in the
engine) as soft `"config"`/`"conflict"` failures — measured to write nothing.
The engine is STILL not registered (the §66 shim exercises the whole session
layer and sweeps after itself); the register-flip is one literal and one
registry line in the board phase. Exit soak: 1000 random legal games replayed
byte-for-byte, worst stored state 19.3 KB vs the 96 KB engine budget. This
document is the
deliverable of the required pre-implementation audit: what MatChat's Games
architecture already is, what it can carry unchanged, where the requested
product collides with it, the design resolutions for those collisions, and the
phase plan that follows from them.

The brief (Richup-inspired premium multiplayer property-trading game) is read
against the *existing* design contract, [`docs/GAMES.md`](GAMES.md), which is
the authority for how games work in MatChat. Where the brief and the contract
disagree, this audit says so explicitly and proposes the cheapest resolution
that does not compromise security, the $0 budget, or the No-Polling Rule.

---

## 1. What exists today

### 1.1 The shape of the system

A game in MatChat is **a conversation with rules**: two tables, five routes,
one registry, one CAS. Everything below already exists and is battle-tested by
nine shipped kinds (tic-tac-toe, Connect 4, 8-ball pool, Hokm ×2, chess,
UNO ×2, backgammon).

| Piece | Where | Notes |
| --- | --- | --- |
| Sessions | `games` (db/schema.ts) | One row per session: `kind`, `status`, `state` jsonb (engine-owned, `{ v, result, … }` envelope), `move_count` (**the CAS token**), `turn_user_id`, `winner_user_id`, `created_by`, `rematch_of`, `ai_mode`, lifecycle stamps. Move history lives **inside** `state` — there is deliberately no `game_moves` table. |
| Seats | `game_players` | `(game_id, user_id)` PK + `seat`. **Membership IS authorization**: a non-member and a nonexistent game answer identically (404). Indexed on `user_id` for all hub/history/stats reads. |
| Engines | `lib/games/*.ts` + registry `lib/games/index.ts` | Pure, total `GameEngine` interface: strict zod `moveSchema`, `initialState(seed?)`, `seatOf`, `applyMove(state, move, seat)`, `maxStateBytes`, plus optional hooks `seats`, `redact(state, viewer)`, `sideOf(state, seat)`. |
| Session layer | `lib/games/queries.ts` | Every read/write a route may do: challenge, respond, **applyGameMove (the CAS)**, resign, rematch, hub lists, stats, sweeps, lazy expiry, bot play. Routes hold *zero* game logic so `scripts/verify.ts` can execute everything against PGlite. |
| Routes | `app/api/games/**` | Five: `POST/GET /api/games`, `GET /api/games/[id]`, `[id]/respond`, `[id]/move`, `[id]/rematch`, `[id]/resign`. Rate-limited (`gameChallenge` 20/h, `gameMove` **60/min**, `gameRespond` 30/10min, `gameRematch` 10/10min). |
| Realtime | `lib/realtime.ts` + SSE `/api/events` | Every transition ends in `notifyChat(db, chatId, "game", { gameId })` — a **pointer frame, no payload**, emitted from the queries layer so no route can forget it. Durable in `chat_events`; reconnect replays; client invalidates `["game", id]` + `["games"]` and refetches. |
| Client | `lib/games/client.ts` (react-query) | One key per session (`gameKeys.game(id)`) feeds both the thread card and the hub sheet. Mutations write the server's returned view into cache (poll-tally pattern); a 409 is healed by the frame. Kind-agnostic: `useGameMove` posts any descriptor. |
| UI | `components/games/` | `GameLibraryHub` (library + your-turn lists + picker + board sheet), `GameBoardSurface` (full-size sheet), `GameBoard.tsx` (**the one dispatcher that names kinds**), `game-ui.ts` (state readers + seat-relative sentences + `useGameActions`), one `*Board.tsx` per kind. No `setInterval`/`refetchInterval` anywhere — the No-Polling Rule is machine-checked. |
| Bot | `lib/games/bot.ts`, `lib/games/ai.ts`, `playBotGame` in queries.ts | The computer is a *real user row* with a fixed id; strategies are pure `(state, seat, tier) → move`; its moves execute **in the same request** that put it on turn, through the same CAS. A kind gains a bot with one registry line — this is already the AI-player abstraction the brief asks to preserve. |
| Tests | `scripts/verify.ts` (§50–§63), `scripts/ui-verify.ts` (§64–§70), `e2e/` (Playwright) | Engine determinism + byte-for-byte replay from recorded `moves` is **pinned in CI** for every kind (e.g. §62 soaks 30 backgammon playouts). UI is verified by rendering real components in jsdom and driving them. CAS races are tested with real concurrent requests. |

### 1.2 Hard constraints the architecture encodes

These are not conventions; they are load-bearing decisions that the verify
harness enforces, and the Monopoly design must live inside them:

1. **The Neon HTTP driver has no transactions.** Every state transition is ONE
   conditional UPDATE — compare-and-swap on `id + move_count + status +
   turn_user_id`. Zero rows returned *is* the conflict answer (→ 409). There is
   no read-modify-write anywhere, and there cannot be one for Monopoly either.
2. **The No-Polling Rule.** No timers, ticks, game-specific streams, or
   `refetchInterval`. A game changes exactly when a person changes it.
   `types.ts` states it flatly: *"There are no turn clocks in MatChat games, by
   design."*
3. **No scheduler finer than daily** (Vercel Hobby cron). Timeouts (invite
   TTL, stale-game abandonment) are **lazy**: flipped on read, with the daily
   sweep as backstop.
4. **$0 budget.** Vercel Hobby + Neon free tier (100 CU-hours/month,
   scale-to-zero). One move ≈ five single-row statements + one frame; that is
   the number the whole design is budgeted around.
5. **Engines are pure.** No `Date.now`, no `Math.random`. Randomness is a
   stored seed: backgammon derives every roll via `mixSeed(seed, rolls)` with
   mulberry32; `redact` sends the seed as `null`. `initialState(seed)` folded
   over `moves` replays any game byte-for-byte.
6. **One actor at a time.** `POST [id]/move` refuses anything from a seat that
   is not `turn_user_id`, before the engine ever runs. This is the single most
   important fact for Monopoly design — see §4.G3.
7. **Adding a game touches exactly four things**: one `GameKind` literal, one
   engine module, one registry line, one board + one dispatcher branch. The
   verify harness *reads the tree* to prove infrastructure never names a kind
   (§56/§59/§61/§62).

### 1.3 Reusable infrastructure — mapped to the brief

| Brief requirement | Existing answer | Verdict |
| --- | --- | --- |
| Server-authoritative dice | Backgammon: seed in state, `rollDice(seed, rolls)`, seed redacted | **Reuse as-is** (doublet rolls, speed die = same machinery) |
| Deterministic engine, replayable | State envelope + `moves` array + verify soak harness | **Reuse** |
| Hidden information (GOOJF cards, unrevealed state) | `redact` hook (Hokm hands, UNO hands/piles) | **Reuse** |
| N players / party tables | `seats` hook (Hokm/UNO = 4), `opponentIds[]` challenge, group-chat provisioning (`createGroupChat`, cap 50) | **Reuse, needs widening 4→8** (§4.G1) |
| Teams (2v2) | `sideOf` hook (Hokm partnerships; resign-by-side already correct) | **Reuse** |
| Replaceable maps | Engine reads a *map definition module* — same pattern as UNO's deck or pool's table constants, but data-driven | **New content files, no infrastructure** (§5) |
| Trading / auctions | Must fit the one-actor-at-a-time CAS | **Engine-side design** (§4.G3) — zero route changes |
| Rematch preserving players/map/rules | Rematch rotates seats, new row, fresh `initialState`; inherits `ai_mode` today → inherit `config` for Monopoly | **Small kind-agnostic extension** (§4.G2) |
| Challenge/consent flow, blocking matrix, idempotent clientKey | Existing challenge machinery | **Reuse as-is** |
| Lobby listing *your* tables (host/players/map/mode/status) | Hub lists + `GameSummary`; map/mode need a config channel | **Small extension** (§4.G2) |
| Public rooms with strangers ("Featured games, Join") | **Deliberately excluded** by docs/GAMES.md (no matchmaking) | **Not in v1** (§4.G6) |
| Turn/auction timers | Contradicts the No-Polling Rule + engine purity | **Deferred; design noted** (§4.G4) |
| Spectators | Membership-gated reads; GAMES.md lists spectators as excluded | **Deferred** (§4.G7) |
| Game log / history | Bounded event ring *inside state* (UNO's `UnoEvent` / backgammon's `lastEvent` precedent) | **Reuse pattern** |
| Results screen w/ rankings, stats, rematch | Result envelope carries kind-owned payload (`points[]` precedent in UNO); W/L/D stats; rematch flow | **Reuse** |
| AI players later | `BotStrategy` registry + in-request bot play | **Architecture already correct** (§7 risk: bot quality) |
| Dice/token animation quality | Framer-motion is in the bundle; `docs/MOTION.md` token layer; reduced-motion conventions (pool/backgammon precedent) | **Reuse; board-only work** |

### 1.4 What must NOT be duplicated or touched

- **No new API routes** for v1. The five existing routes + the engine move
  vocabulary cover challenge, lobby, play, trades, auctions, resign, rematch.
  Every action the brief lists is a *move descriptor* validated by the engine's
  strict `moveSchema` — `{action:"roll"}`, `{action:"buy"}`, `{action:"bid",
  amount}` — which is exactly how backgammon's `{action:"play"|"pass"}` and
  UNO's richer descriptors already work.
- **No new tables.** `games.state` carries everything per the two-table model;
  the schema comment blocks say why (no transactions ⇒ one CAS is the only
  atomic unit; move history in-state keeps writes at one statement).
- **No new realtime machinery.** `notifyChat(…, "game", { gameId })` covers
  every event the brief lists; frames are pointers by design.
- **No polling, no `setInterval` game clocks, no WebSocket/SSE additions.**
  `ui-verify.ts` machine-checks the absence of polling in Games surfaces.
- **Do not touch the eight existing engines' states or the CAS** beyond the
  kind-agnostic extensions in §4 (which must be made so existing kinds are
  byte-for-byte unaffected, with harness sections proving it).

---

## 2. Verified infrastructure facts (from the audit)

Statements the phase plan relies on, each checked against the code:

- `Seat` is `0|1|2|3` (`types.ts`); `GAME_MAX_PLAYERS = 4`; challenge schema
  caps `opponentIds` at 3. Engines that seat two only ever see 0/1.
- Party games today start when the **first** invited opponent accepts (UNO doc:
  "the game opens when the FIRST of them answers"). Non-answerers keep seats.
- `loadGameContext` has a two-player fast path and a party hydration path keyed
  off `engine.seats` — it generalizes to 8 without a shape change.
- Rematch rotates seats by `players.length` and creates a fresh session in the
  same chat — already correct for N players.
- Group chats cap at 50 members and support invite links (`/invite/[code]`) —
  headroom for 8-seat tables and an eventual "open table" flow.
- One move costs ~5 single-row statements (context join, CAS, event row, prune
  check, view hydrate) + 1 frame; `gameMove` is 60/min/user.
- Hub rows deliberately carry **no state** (`GameSummary` is column-only), so a
  map/mode chip on a row requires a *column-sized* fact, not a state read.
- The SSE stream already multiplexes every chat the user is in; a "game" frame
  arrives wherever the user sits. Fan-out audience is resolved from
  chat_participants — an 8-seat group chat game gets correct delivery with zero
  new code.
- Account-deletion semantics: `game_players` cascade, seat pointers SET NULL,
  orphaned actives abandoned by lazy flip/sweep. Monopoly inherits them for
  free.
- The demo-mode seeder plays every demo game through the *real* engines at boot
  (an illegal seed move throws at boot) — adding a demo session later costs one
  seed file, not new code.

---

## 3. The collisions, and their resolutions

This is the core of the audit. Eight places where "Richup-style" and
"MatChat-style" genuinely differ, each with the resolution the phase plan
adopts.

### G1 — Seats: 2–8 players (needed) vs 0–3 (shipped)

`Seat`, `GAME_MAX_PLAYERS`, and the challenge schema's `opponentIds` cap are
the whole of the problem; nothing else in the system counts seats (rotation,
fan-out hydration, hub summaries, resign-by-side are all N-correct already —
Hokm and UNO4 proved it).

**Resolution (kind-agnostic infrastructure change, Phase 0):**

- Widen `Seat` to `0|1|2|3|4|5|6|7` and `GAME_MAX_PLAYERS` to 8.
- Derive the challenge schema's `opponentIds` maximum from the registry's
  largest `seats` (the way the `kind` enum and `aiMode` vocab are derived), so
  the cap drifts with the registry instead of freezing at 3.
- The Monopoly engine declares `seats` — but the contract today is one number.
  Monopoly seats *2–8*, so the hook generalizes to `seats: { min, max }`
  (with `{ min: 2, max: 2 }` semantics preserved for every existing engine via
  the old number form — backward compatible, harness-pinned). Challenge
  opponent count must satisfy `[min-1, max-1]`; the engine stamps the *actual*
  seat count into its initial state from the opponent count.
- A 3+ player Monopoly challenge provisions the group chat exactly like
  UNO4/Hokm do. 1v1 stays in the DM.

### G2 — Per-game configuration (map / mode / house rules) — **no channel exists today**

Today a session's only parameters are `kind` + `ai_mode`. Monopoly needs
host-chosen config at creation: map id, mode, rule flags, starting cash.

**Resolution (kind-agnostic, mirrors the `ai_mode` precedent exactly):**

- One migration: nullable `games.config` jsonb column (opaque to
  infrastructure, like `state` but *client-influenced* — validated, never
  trusted).
- One optional engine hook: `configSchema?: z.ZodType` — strict, engine-owned,
  the same way `moveSchema` is the only move validator. The challenge flow
  validates `config` against it (refusing config for engines that declare
  none — silent dropping is how hosts end up playing rules they didn't pick),
  passes it to `initialState(seed?, config?)` (second optional parameter;
  every existing engine signature stays valid), stamps the validated value into
  the column, and the engine carries the normative copy inside its state.
- `GameView` and `GameSummary` grow a `config` field so lobby rows can show
  map/mode chips without reading state (hub rows stay state-free).
- **Rematch inherits `config` from the finished row**, never from the request —
  the exact `ai_mode` inheritance rule — and passes it to the fresh
  `initialState`. Players/map/mode/rules preserved; position reset. (Brief
  §29 satisfied.)
- Maps are **code modules**, not rows: `lib/games/estates/maps/classic.ts` etc.,
  addressed by id in config, validated by the same zod schema. Content in the
  bundle is version-correct by deploy, needs no migration, and keeps community
  maps possible later (a `game_maps` table *only when* the editor ships — the
  definition type is already the storage format).

### G3 — Out-of-turn actors: auctions and trade responses (the pivotal one)

`POST [id]/move` requires `turn_user_id == caller`. A Richup-style live auction
— eight people bidding against a countdown — is *simultaneous input*, which the
CAS cannot express and the No-Polling Rule forbids servicing.

**Resolution (zero infrastructure change): the engine keeps exactly one legal
actor at all times, and *points `seatOf` at them*.** The session layer already
re-derives `turn_user_id` from `engine.seatOf(state)` after every move (that's
the pool precedent — the turn is the engine's word, not a seat flip). So:

- **Auctions are sequential bid-or-pass turns.** Landing on an unowned property
  and declining to buy opens `pending: { auction }` and the engine moves
  `seatOf` around the table: each bidder may **raise** or **pass**, in seat
  order; passing removes you; last bidder standing pays and takes the deed; the
  turn returns to the roller. Correct, server-adjudicated, playable in a chat
  — and every bid is one CAS-protected move with one frame, so every client
  sees it land. (This is a real auction format; many digital editions use
  exactly it. A once-around sealed bid is a possible house rule within the same
  mechanism.)
- **Trade responses work identically:** proposing sets `pending: { trade,
  target }`, and `seatOf` returns the *target* — they accept, decline, or
  counter (a counter just re-points `seatOf` at the proposer). Decline returns
  the turn. The recipient's phone gets the "your turn" frame through the
  existing hub badge machinery for free.
- **Atomicity of trades:** the entire trade (cash + deeds + GOOJF cards both
  ways) resolves inside *one* `applyMove` call — one CAS write — so there is no
  two-statement window by construction. Validation (ownership, mortgage
  status, GOOJF availability, cash sufficiency post-trade) happens in-engine
  before the successor is produced. A race between two acceptances is the same
  race the CAS already resolves to exactly one winner.
- The brief's "two players buying the same property simultaneously" test (§34)
  is *already impossible by construction*: only the seat `seatOf` names can
  submit that move; the other 400s/409s. The harness will pin it anyway.

### G4 — Timers (Speed mode, auction countdowns) vs "no turn clocks, by design"

Three independent facts forbid wall-clock adjudication: the No-Polling Rule,
the daily-only cron, and engine purity (no `Date.now` inside `applyMove` — the
replay harness would break).

**Resolution:**

- **v1 ships untimed**, like every existing kind. "Quick/Speed" modes are
  expressed through *rules*, not clocks: higher starting cash per mode preset,
  two dice + speed-die variant, immediate auctions, shortened GOOJF/jail
  rules, deal-of-the-century shortcuts (e.g. three-player-max tables, first
  bankruptcy ends). Each mode genuinely changes the rules — the brief's
  "no superficial mode buttons" — without needing time.
- **An optional later hook is left open in the design, not built:** a lazy
  `onClock(state, now)` engine hook invoked by the *read/move path* (the way
  `applyLazyExpiry` flips invites on read) could claim a turn dead and advance
  the game on the next interaction, with clients rendering a countdown *from a
  stored deadline* while never polling the server. This preserves purity
  (the clock enters as a parameter, replay keeps working) — but it is new
  infrastructure with real subtlety, and it stays out of v1 deliberately.

### G5 — Resign in an N-player free-for-all

Today's resign is 2-player logic: game → finished, other side wins. In a
6-player Monopoly, a rage-quit must **eliminate the player and keep the game
alive** — assets handled per rules (revert to bank / redistributed), their
pending trade offer cancelled, their auction bid seated out.

**Resolution (kind-optional hook):** an engine may declare
`concede(state, seat) → ApplyResult`-shaped behavior. `resignGame` prefers the
hook; the engine either returns a *continuing* state with the seat eliminated
(`turn_user_id` re-derived as usual; the row stays active; the eliminated
player keeps a finished-person view of history) or the classic finishing
verdict. Default (hook absent) is today's exact behavior, so the eight shipped
kinds are byte-for-byte unaffected. Team games keep awarding by `sideOf`.

### G6 — "Featured / Recent games, Join Game" lobby vs no matchmaking

docs/GAMES.md excludes public matchmaking *by design and by security*: games
are anchored to conversations so that membership, blocking, consent, realtime
audience and push all come from the chat machinery. A stranger-joinable room
breaks the consent model (nobody in the room agreed to play with the joiner)
and the blocking matrix.

**Resolution:**

- **The v1 Monopoly lobby is yours, not the internet's:** a themed surface
  (Games → Monopoly) listing *your* Monopoly tables — invited, active, recent
  — with host, seats filled/total, map, mode, status, and a create flow. Every
  card it shows is a session you belong to; "Join" means "open the table you
  were invited to". This is a UI surface over existing lists (kind-filtered),
  not new infrastructure.
- **A consented "open table" is possible later** without matchmaking: create
  the table anchored to a *group chat with an invite link* (groups already
  have them, cap 50). Joining the group is the consent act; **claiming a seat**
  adds a `game_players` row — and *that* is new infrastructure (one new route,
  one new write path, membership expansion) and is therefore a post-v1 phase,
  designed but not built.
- The 4+ "Featured" browsing surfaces in the brief are descoped from v1 with
  the reason recorded here rather than silently dropped.

### G7 — Spectators

Reads require a `game_players` row (membership-is-authorization). A spectator
mode = "chat members without seats may read a fully-redacted view" — a
deliberate authorization *change*, not an oversight. Doable safely later (the
audience join already exists for frames; the view would hydrate with
`redact(state, null)` — the hook's "nobody" viewer already exists for this).
**Deferred; recorded so nobody mistakes it for a bug.**

### G8 — Payload size on the hot path

A Monopoly state is the library's biggest: ~40 space records, up to 8 player
records, two decks, pending block, event ring, **and the full `moves` replay
history** (the state is the record; nothing prunes per the backgammon
precedent). Every "game" frame triggers a refetch per viewer; at 8 players a
fat state fans out eight times per action.

**Resolutions:**

- `redact` **strips `moves`** (server replay fat, wire payload lean — replay is
  a server/test concern; no game client needs the move list to paint) besides
  hiding the seed and others' GOOJF cards. Target wire state ≤ ~12 KB.
- The UI event log is an in-state **ring buffer** (last ~50 public events:
  "Alex bought Old Kent", "You paid $58 rent"), engine-emitted, so the log
  panel costs zero extra queries.
- `maxStateBytes` set at 131 072 with a soak test printing worst-of-N playout
  sizes (the §61/§62 precedent). Compact move encodings (`{a:"roll"}`) keep
  long games inside budget; measurement, not hope — the pool friction lesson.
- Moves/minute: a Monopoly turn is ~3–8 actions; `gameMove` 60/min is ~8× the
  human peak. Statements/action unchanged (~5). SSE: 1 frame/action. All within
  the budgeted envelope.

### G9 — Intellectual property (recorded as a decision point)

- **"Monopoly" is a Hasbro trademark**, as are property names, board artwork,
  card texts, currency design, and token designs. Richup itself is a different
  company's product — the brief's own warning applies double.
- The engine will therefore ship an **original default identity** — locked as
  **"MatChat Estates"** with kind key `estates` (decision §8.1): original board
  names, original card texts, original "chance/community" deck names in the
  Classic map, abstract original currency glyphs, generic tokens.
- The **map system is the licensing seam**: `rules`, nomenclature ("railroad"→
  transit, "GOOJF" concept), and layout live in map definitions and rules
  modules. Should official content ever be licensed, it arrives as a map +
  branding pack without touching the engine.
- Game rules/mechanics themselves are generally not copyrightable (expression
  is); we implement classic property-trading mechanics with original
  expression throughout. Trademark/brand review stays with the project owner.

### G10 — Engine purity vs. rich decision surfaces

UNO/Backgammon established the pattern Monopoly needs most: **one exported
legality function the server, the client hints, and the soak tests all share**
(`unoMayPlay`, `backgammonLegalMoves`). Monopoly will export
`estatesLegalMoves(state, seat)` — the exhaustive list of currently-legal
action descriptors — so the property inspector, the action bar, and every
"is this button enabled" question is answered by the *engine*, not re-derived
by React (the brief's "Only show actions that are currently legal" is
therefore enforced, not approximated).

---

## 4. Proposed architecture (post-Phase-0 shape)

```
lib/games/estates/
├── types.ts        # engine state & move types (pure, isomorphic)
├── rules.ts        # rule preset resolution (mode + house rules → Ruleset)
├── engine.ts       # the GameEngine<EstatesState, EstatesMove> + applyMove
├── legal.ts        # estatesLegalMoves (server judge, client hint, soak driver)
├── economy.ts      # rent/mortgage/build/trade/bankruptcy math (pure)
├── cards.ts        # generic card deck engine (draw/resolve/reshuffle/effects)
└── maps/
    ├── index.ts    # map registry: id → definition (classic first)
    ├── classic.ts  # original 40-space classic-style board + two decks
    └── …           # world / fantasy / future / seasonal — data, not code forks
```

- **State (server-authoritative, redacted per viewer):** envelope + `seed`,
  `ruleset` snapshot, `spaces[]` (owner/houses/mortgage per position index),
  `players[]` (cash, position, jail status, GOOJF holds, eliminated flag,
  token), `decks` (order + discard), `turn` (seat, phase:
  pre-roll/landed/post-roll), doubles counter, `pending`
  (auction | trade | card-choice | bankruptcy-resolution), `log` ring, `moves`.
- **Move vocabulary** (one strict zod discriminated union; examples, not final):
  `roll`, `buy`, `decline-buy` (→ auction), `bid{amount}`, `pass-bid`,
  `end-turn`, `build{space}`, `sell-building{space}`, `mortgage{space}`,
  `unmortgage{space}`, `pay-jail`, `use-card` (GOOJF), `roll-out` (jail),
  `trade-propose{…}`, `trade-accept`, `trade-decline`, `trade-counter{…}`,
  `card-choice{…}` (resolvable card decisions), `declare-bankruptcy`.
- **Maps:** a definition = N-space loop (`spaces: SpaceDef[]` with
  `kind: property|rail|utility|tax|draw|go|jail|free|goto-jail`, group, price,
  rent ladder, house/hotel cost, mortgage, visual tokens), two card decks,
  economy constants (salary, starting cash by mode), and theme tokens. The
  engine never names a map; it reads the definition config points at. Board
  sizes other than 40 work by construction (position math is modulo N).
- **Modes** are rule-preset functions over the same `Ruleset` type —
  `classic | quick | speed | duel | ffa | teams2v2 | custom` — so modes can't
  drift into fake buttons: the configSchema enforces coherence (e.g. Teams
  requires an even seat count ≥ 4 and flips team-scoped economy + `sideOf`).
- **UI (components/games/estates/):** `EstatesBoard.tsx` (11×n CSS-grid loop,
  map-driven spaces), `Dice.tsx` (CSS 3D settle; server values only; honors
  reduced-motion via `docs/MOTION.md` gate), `TokenLayer.tsx` (space-by-space
  framer-motion steps from the state diff), `PlayerStrip`, `PropertySheet`
  (bottom sheet on mobile, side panel on desktop), `TradeSheet`,
  `AuctionPanel`, `CardReveal`, `LogPanel`, `ResultPanel`, `Lobby*` surfaces
  in the hub. One dispatcher branch in `GameBoard.tsx`; one reader in
  `game-ui.ts`. Board stays the visual centerpiece; pv panels only where space
  allows; no polling anywhere.
- **Small infra extensions (Phase 0, kind-agnostic, harness-covered):** Seat
  widening; `seats: number | {min,max}`; `configSchema` + `games.config`
  column + challenge/view/summary plumbing + rematch inheritance; optional
  `concede` hook. Estimated blast radius: `types.ts`, `schemas.ts`,
  `queries.ts` (challenge/rematch/resign), migration `0042`, client types,
  verify additions. Existing kinds: zero behavior change (pinned by re-running
  §50–§63).

---

## 5. Expected database / realtime load

Per one Monopoly action (unchanged mechanics):

| Metric | Value | Basis |
| --- | --- | --- |
| Statements per action | ~5 single-row | same move path |
| CAS write | 1 UPDATE, whole-state | two-table model |
| SSE frames per action | 1 pointer frame | `notifyChat` |
| Refetch fan-out | ≤ players (≤8) × `gameKeys.game` | react-query invalidation, stale-while |
| Wire state per refetch | target ≤ 12 KB (moves-seeded stripped) | redact |
| Stored state worst case | ≤ 128 KB budget, soaked | maxStateBytes |
| Rate limiting | 60 moves/min/user (≈8× peak) | unchanged |
| Concurrent games | bounded by same global envelope | no new infra |

Measured, not asserted: Phase "engine complete" ends with a soak of hundreds of
random legal games across seat counts/modes/maps, replayed byte-for-byte,
printing worst state size and engine ms/action (the chess/backgammon method).

## 6. Risks & mitigations

1. **Engine size** — Monopoly is an order of magnitude past chess; the risk is
   rule drift between the judge and the hints. *Mitigation:* one legality
   function for all three consumers (G10), exhaustive soak + replay pins,
   per-mechanic unit pins in the verify harness.
2. **Long-game state growth** — mitigation in G8 (compact moves, measured cap,
   wire stripping).
3. **Shared-infra edits (Seat/config/concede)** — could regress 8 shipped
   kinds. *Mitigation:* Phase 0 lands alone, defaults preserve old behavior
   byte-for-byte, full §50–§70 harness re-run before any Monopoly code exists.
4. **Sequential auctions feel** — different from countdown auctions users may
   expect. *Mitigation:* crisp UI (current bid, whose move, one-tap
   bid/pass), later optional `onClock` phase for timed variants (G4).
5. **Eight-player party UX on 320px** — the brief's hardest UI constraint.
   *Mitigation:* board-first mobile layout, bottom sheets, player strip
   horizontally scrolling, hub-verified at 320px in ui-verify (pattern from
   §64 phone-control pins).
6. **Bot quality/perf** — an 8-player, long-horizon game makes search costly.
   *Mitigation:* heuristic strategy (no deep search — value tables +
   thresholds), deterministic seeded personality per BotStrategy contract;
   separate later phase.
7. **Trademark** — G9; original default content, review stays with owner.

## 7. Phase plan

Each phase: inspect → propose → implement → test → verify no unrelated
regressions → report. Phases are individually shippable and leave the product
coherent if stopped (numbers in parentheses = the brief's suggested phases it
covers/adjusts).

| # | Phase | Contents | Exit test |
| --- | --- | --- | --- |
| 0 | **Infra widening** (adj. 1) | Seat 0–7, `seats:{min,max}`, configSchema+`games.config` migration 0042, challenge/ rematch/view plumbing, `concede` hook | Full existing harness green (§50–§70 re-run, byte-identical behavior), new pins for the hooks |
| 1 | **Ruleset & maps foundation** (1) | Ruleset type, mode presets, map definition type + **Classic original map** + deck schema, map registry | zod-validated defs; unit pins |
| 2 | **Engine core** (1–3) | state types, initialState(config), movement/GO/doubles, purchase/ownership/rent groups/rails/utils, turn cycle, bankruptcy/winner/log ring, `estatesLegalMoves` | Property-economy soak: 1k random games replay byte-for-byte; state budget printed |
| 3 | **Engine full** (4–6) | buildings/mortgages, jail+GOOJF, taxes/free-parking rules, cards engine, trades (atomic), auctions (sequential), elimination-draws, `concede` | Every mechanic pinned incl. races; hostile envelopes refused |
| 4 | **Board UI** (2, 10, 23–26) | EstatesBoard + tokens + dice + player strip + property sheet, 320px → desktop, light/dark | ui-verify board pins at 320px & desktop |
| 5 | **Interaction UI** (12–18, 27–28) | trade sheet, auction panel, card reveal, log panel, result panel + rematch, settings/rules view | ui-verify interaction pins; motion tokens/respect reduced motion |
| 6 | **"MatChat Estates" lobby in hub** (4–5) | themed your-tables surface (decision §8.2): create flow (players/map/mode/rules), your tables with map/mode chips | create→play E2E via Playwright; hub pins |
| 7 | **Additional maps + modes finish** (9–11) | World/Fantasy or community-picked #2–3 maps, Teams (2v2) economy + `sideOf`, Custom mode UI | cross-map soaks; teams verdicts pinned |
| 8 | **Bot v1** (11, 30) | heuristic `estatesBot` strategy via BotStrategy, 1v1 + party vs computer | bot-vs-bot games legal end-to-end; §63-style pins |
| 9 | **Polish, perf, security sweep** (10, 32, 34–35) | animation tuning, payload audit, rate-limit re-check, audit:security, demo seed, docs/GAMES.md + this doc updated | full `npm run check` + Playwright suite |
| 10+ | **Deferred by design** | Stranger "open tables" (group-link + seat claim route), spectators, lazy-clock timed modes (G4 hook), community map editor, tournaments | — |

## 8. Decisions (locked before Phase 0)

Resolved with the product owner on 2026-09-22:

1. **Name.** In-app display name: **"MatChat Estates"** (original identity per
   G9; engine/registry kind key: `estates`; icon and card wording original).
2. **Lobby scope.** v1 ships the **your-tables lobby** (G6): a themed
   Games → Estates surface listing the viewer's invited/active/recent tables
   plus the rich create flow. Stranger rooms are deferred to the group-link
   seat-claim phase; public matchmaking is out of scope.
3. **Timers.** v1 is **untimed** (G4): Quick/Speed modes are expressed through
   rules presets (starting cash, speed die, short-game conditions), never
   clocks. The lazy `onClock` hook stays a designed-but-unbuilt later phase.
4. **Seat range.** **2–8 players** in v1. Phase 0 widens `Seat` to 0–7 and
   generalizes `seats` to `{ min: 2, max: 8 }` for the Estates engine; board
   QA covers the full range at 320px and desktop.

---

### Phase 3 (engine full — cards, buildings, trades, debt) — status 2026-09-23

**Done and gate-green, unregistered by design** (registration stays Phase 4). The engine now speaks the whole
card language (`applyCardEffects` with queued-continuation), buildings rise one rung at a time under the
founding even-build rule (configurable off), liens and lifts price at face/half/110%, trades are strictly
atomic (both sides prove their terms at the hammer; lumber without a completed street auto-sells at the
border), and an unpayable-but-survivable charge opens the **debt floor** — a subphase where only raises
(sell, lien, trade) speak, settling replays whatever the interrupted card still owed the table. Movement
cards are constitutionally a card's LAST word (validator-enforced). Designs locked mid-phase: the debt
floor exists for the floor-holder only (bystander payouts stay sharp), and trades were added and complete
*here* after all — Phase 2's scope-shift bid returned. §66's boundary pin flipped to the real draw; two
new sections (H½ cards, H¾ ledger) pin 24 scenarios; the in-verify soak drives all verbs (300 games
byte-exact-replayed, worst 21.5 KB). Remaining: Phase 4 registration+routes, Phase 5 UI, polish.

---

### Phase 4 (registration) — status 2026-09-23

**Done and gate-green.** `"estates"` joined `GameKind` and `ENGINES` (tenth kind, appended last — the nine
before it never moved). The one new seam: `GameEngine.uiPlayable` — an engine registered ahead of its board
carries `uiPlayable: false` and every OFFERING surface (the DM picker, the library shelf) honors it, so the
kind is fully playable through the real routes (challenge → accept → moves → resign → rematch, proven in
§66-I against the actual registry) while no menu can strand a tap on a board-less sheet. Phase 5 ships the
Estates board and flips that flag, with the §65-F pin standing guard. The opponentIds wire cap derivatively
widened to 7 (widest table 8 minus the host), pinned by derivation. One flakiness found and de-seeded: the
"identical roll repeated" §66-I probe was luck-dependent — it now asserts the refusal-or-doubles invariant.
verify 3355/3355, ui 1300/1300, typecheck, lint, migrations 43/43, schema parity, routes/security/limits all
green. Remaining: Phase 5 (board UI: board, action bar, trade sheet, log/results), then polish (docs,
GAMES.md, seed-delivery perf pass).

---

### Phase 5 (the board) — status 2026-09-23

**Done and gate-green.** `EstimatesBoard.tsx` renders the whole table from the redacted view: the ring is
laid out arithmetically from the map's loop length (nothing knows "40"), tiles/palette/prices are map data,
tokens seat-colored, the keep carries dice/pot/status/live headlines, the rail tells every purse. Client
legality is the server's own hint function imported from the shared engine (the `unoMayPlay` precedent) —
buttons are exactly the verb list rendered, so a forbidden tap cannot exist. Ship-of-the-day: City hall
(liens/lumber per deed, verbs-disabled by the same list), the debt-floor banner + raise path, the trade
composer (counterpart chips, coin/keys steppers, deed multi-select both directions, live terms sentence,
empty-envelope disabled) with bystander privacy ("not yours to judge"), the travelling log + full log drawer,
tile inspector, and the results podium ranked by worth. The reader resolves `state.map` (an ID string) via the
shared map registry — the state stays ~21 KB while the board stays data-driven. Deferred to polish: the
start-flow config pickers (v1 menus create Classic-by-default tables; custom/modes already playable via the
engine + §66 coverage). uiPlayable flag removed (absent = playable); §65-F flipped. ui-verify §71 (28 checks)
renders the component headlessly across six scene fixtures; the No-Polling seam is machine-checked as
source-clean. All gates: verify 3355/3355, ui 1328/1328, typecheck, eslint, migrations 43/43, schema parity,
routes/security/limits green. Remaining: Phase 11 polish (GAMES.md, README, start-flow pickers, lobby).

**v2 premium pass — status 2026-09-23 (gate-green).** After v1 shipped, the bar was raised to "the best
board we can put in front of a player" and the component was re-skinned end-to-end with zero engine,
wire, or testid changes: seats carry original mascots (🦊🦉🐸🦌🐝🦔🐺🐿 — checked against the excluded
Monopoly-token lineup), deeds wear tiny owner chips, liens dim their tile, street names on the long edges
read down the rail (`writing-mode`, so a narrow column still carries the whole name). The keep gained the
two deck wells with live pile counts and a card reveal strip (the newest card reads aloud, keyed to its
event so it plays on mount alone). Auctions and trades moved into board-centred overlays: the gavel walks
seat paddles around the lot on the block (your paddle lifts, the top bid glints, spectators watch "going
once…"), and an offer opens as a two-column terms sheet with accept/decline for the asked, a waiting line
for the proposer, and the bystanding veil ("not yours to judge") intact. The trade composer is itself a
shelf-launched dialog now, shares the terms sheet, and the inspector is a full street card (rent ladder,
rail note, holder) instead of a caption line. Motion doctrine: mount-only — React keys the token, dice,
reveal, and podium to facts, and CSS animates nothing but arrivals (≤600 ms, never loops, never ping-pongs);
the JS purity pin (no timers/effects/storage) still scans clean, and §71's old "no animations" pin was
re-authored (documented in-place) into three machine checks that encode the new doctrine, because the
global reduced-motion block collapses every arrival to instant — the promise survives the upgrade. Gates
unchanged-green: verify 3355/3355, verify:ui 1330/1330, typecheck, schema parity, migrations 43/43,
routes/security/limits clean, and lint clean on every touched file. *(Pre-existing, unrelated: the full-repo
`npm run lint` is red on main at `85d3132` with 13 react-hooks/refs errors in `BackgammonBoard.tsx` —
untouched here, flagged rather than silently refactored.)*

**v3 living-table pass — status 2026-09-23 (gate-green).** Second elevation, same zero engine/wire change:
the printed board became a *table*. Tokens left the tiles and now stand on a glass runway above the felt,
positioned in ring arithmetic (percent coordinates from tile index, container-query sized) and *gliding*
between SSE frames on GPU transitions alone — corner-faithful for hops, a satisfying flight for card moves —
with the active chair's token raised and haloed. The dice are now honest 3D cubes: six cream faces, pips
painted in CSS, opposites summing to seven, coming to rest at the rolled value after a mount-only tumble
(second die mirrored so they never read as clones). On wide tables the whole felt leans back 23° in CSS
perspective (cards stay flat), the keep floats a breath above the cloth, and the shell got felt grain, a
vignette, and a lamp pool in the center. The table *notices*: the tile the last traveller touched answers
with one golden pulse (derived from the newest `land` event, within a five-event window), the auction gained
a gavel that re-swings on every new top bid with the current cry beside it, the keep wears a letterpressed
M·C ESTATES colophon, and the fall of the city scatters 36 deterministic (seeded LCG, hydration-safe) paper
squares over the verdict — one beat of confetti, never a stream. Doctrine evolution, documented in §71:
mount-only arrivals as before (≤600ms, nothing ping-pongs, no JS timers — purity scan still clean), plus
exactly one whitelisted ambient breath — the lamp-light may drift forever, but never faster than eight
seconds, transform/opacity only, on the decorative veil alone; the global reduced-motion block (machine-
pinned with !important) still folds every beat, breath included, to instant. New §71 semantic pins: runway
percent-coordinates + re-derivation across positions, cube front-face pip counts vs the roll + spoken
aria-label, lamp flare pinned to the last landed tile, confetti count ≥24. Gates: verify 3355/3355,
verify:ui 1336/1336, typecheck, schema parity, migrations 43/43, routes/security/limits clean, touched-file
lint clean (the pre-existing `BackgammonBoard.tsx` react-hooks/refs red on main remains flagged, untouched).

**v4 board-craft round — status 2026-09-23 (gate-green).** Third elevation pass, still zero engine/wire
changes (the reader's player-row cast gained only type surface: `jailAttempts`, and rules surface gained
`jailTurns`, both already public state): lumber now stands on streets as literal little houses (clip-path
silhouettes, the fifth towering as the hotel, popping per build/sell via `house`-keyed remounts); the fallen
keep their tokens on the felt, tipped 68° and greyed at their last tile; the Lockup draws its bars directly
on the jailed token while the chair counts failed keys aloud ("try 1 of 3"); a second lantern glints
green-tinted at the departure exactly when a `salary` event lands (hue-var'd flare keyframes); the street
card now *sells the street it shows* — your own deed offers Raise/Sell/Lien/Lift inline, gated by the same
`estatesLegalMoves` lists as city hall, one tap sending the engine's verb; and the trade envelope grades
itself: `foresightFor` (pure function over the redacted view, group sizes vs pre/post ownership) warns
"⚡ completes the ember set" on both the live composer and the offered terms sheet, with each side's
after-coin purse read aloud before anyone answers. The runway glide became track-faithful: each token rides
two stacked shells (outer glides X, inner glides Y) and the late leg is derived from the destination edge
alone, so tokens corner the felt instead of cutting the keep — no waypoints, no JS timers, no offset-path
browser gamble. Weak phones lose only the blur (aurora softens ≤480px), never the scene. §71 grew nine
pins: salary lantern at space 0, two-house/hotel silhouette counts, ghost token for a fallen seat, bars +
lockup count, in-place inspector build verb + its exact `{action:"build",space}` wire, foresight badge for
the ember completion + purse preview, L-path leg-lateness per destination edge. One transient double✗
appeared once in the full suite and did not reproduce across five subsequent green runs — noted, watching.
Gates: verify 3355/3355, verify:ui 1345/1345, typecheck, schema parity, migrations 43/43,
routes/security/limits clean, touched-file lint clean.

---

**v5 the dice, the clock, and the computer — status 2026-09-24 (gate-green).** Fourth pass, and the first
to touch the engine since Phase 3 — because the complaints that opened it were engine-shaped underneath the
paint. *"The dice are ugly. The rolling is not random. The roll is duplicated for the next person."*

#### §dice — the cast is DERIVED, never re-rolled

The old faces came from a per-roll stream that shared state with the turn machinery, so what a player saw
could lag or echo the state's own roll, and nothing in the code made the two-dice and three-dice (speed-die)
paths provably the same pair. Now the cast is a pure function of the table's one stored seed and the cast's
index: `estatesDieSeed(seed, roll, die) = avalanche32(table ^ cast ^ imul(slot, K))` feeds a mulberry32
stream per die, warmed one draw, face = `1 + floor(u × 6)`. A two-dice table and a three-dice table address
the same streams by die index, so die one and die two are *the same dice* either way. Modulo bias is
~2 × 10⁻¹⁰ — below any game's resolution. The old "duplication" was presentation, not the RNG: the dice
element was keyed to `latestRoll?.n` while the engine nulled `lastRoll` on hand-off, so two equal casts
rendered identically and a stale element could survive a turn. The tray is now keyed to `game.rolls` (the
cast index, which never coincides), each cube gets its own `--cast-slot` delay, and only a genuinely fresh
cast can re-tumble. Presentation itself is three CSS cubes with painted pips (opposites summing to seven),
a sum coin, a roller chip with the cast's arithmetic, a doubles-triplet beat, and a four-cast history rail.
Pinned in §72-A (240,000 faces flat within a sixth of a percent, sevens 6/36, doubles 1/6, pair-echo 1/36,
streams never colliding, casts reproducible) and in §71 for the DOM/CSS.

#### §dice-and-the-bot — the computer is a real seat, and it cannot see the future

`lib/games/estates/bot.ts` joins the registry with one line in `lib/games/ai.ts`, so `botFor("estates")` and
`hasBot("estates")` are true and the hub's "vs Computer" door appears with no route or UI work (§72-D drives
a real challenge → consent → cast → hand-off → the bot's answer inside the human's own request through the
CAS). Determinism comes from a `mood` salt hashed from **public** facts alone — log sequence, turns played,
every purse, the decision's salt — so the bot is behaviourally blind to the seed and the face-down decks:
§72-D flips the seed and reverses every deck under a bot and demands the identical move back, in every tier,
and the soak in §72-B replays every game byte-for-byte across 7 configs × 4 tiers × 5 seeds with zero
refused moves and zero stalled tables.

**The tiers are one curve, and the curve was measured — twice.** The first cut of the ladder was a hand-tuned
table, and it *inverted*: Impossible hoarded a $450 cushion, paid a 1.7× ceiling at auction and lifted every
lien at the first $600, and lost to Medium. It was replaced by a single skill line (novice → master) that the
four tiers sample at four stops, every knob moving the same way, so a higher tier can only be a sharper
version of the tier below (§72-E asserts that monotonicity structurally). Then the ladder was measured on the
board, and that took a second pass worth recording: the first rig drew its seeds from one block and counted
wins by the wrong chair, and it duly "found" that price discipline was worth 19 points, then 8 points the
other way, then nothing. The fix was two habits now pinned in the harness — **paired seeds** (the same seed
played twice with the chairs swapped, so a seed's character and the first-chair advantage cancel exactly; the
first chair wins ~53–63% of duels, which is more than most of the effects being chased) and a **null test**
(two identical masters must split ~50%, or the rig itself is what is being measured). With that rig: price
discipline is the one real axis (paying 0.9× a deed's worth at a 1.0× bid ceiling beats 1.3×/1.4× by ~16
points of win rate, 41.7% vs 58.3% over 266 paired duels), while jitter, the liquidity guard, the building
allowance and the cushion are texture — each inside noise. So Easy is a genuine handicap (~40% of its duels
against the tiers above), Medium/Hard/Impossible are near-peers, and the honest difference at the top is
lapses rather than strength. §72-E carries the numbers, the null and the axis, all on fixed paired seeds.

#### §the-dropped-turn — a table can no longer point at a dead seat

The soak's one real find: a movement card could empty a purse mid-landing, `applyCardEffects` broke out with
the phase it entered on, and the table was left holding a turn for an eliminated seat — an unplayable frozen
table. `resumeIfFallen` now fires from the roll case, **guarded** so it cannot double-fire when the rent or
levy path already resumed: it looks for exactly the dangling shape (the state's actor is an eliminated seat).
§72-B asserts, on every position of every soak game, that no table ever hands itself to an eliminated seat or
to nobody. Relatedly, `roundLimit` (a RULE, never a clock — 0 = marathon; presets Quick 20 / Speed 15 / FFA
30) ends a bounded table at the gavel, ranked by net worth; `turns` counts hand-offs, and every legal-move
return now reports `finished` from the state's own verdict via `settled()`, so a row's status can never lag
its result. The board grew the matching chrome: "MatChat Estates" top bar with round X of Y, seat-rail net
worth (the engine's own `estatesNetWorth`, so the rail and the podium can't disagree), the rules-panel round
row, and a gavel-verdict result line.

#### §the-flat-dice-and-the-slab — the player's verdict, taken literally

The playtest this pass answers: *"the dice are2D and always land on one but the chat says different
numbers; the map is so minimized you don't know where you're going or landing; the pawns are bad."*
Each complaint turned out to be a machine-checkable defect, not a taste question.

- **The dice were literally 2D.** `.est-cube` carried a `drop-shadow` filter — and a filter (like
  overflow or opacity) on an element's own box forces `transform-style: flat`. The six faces collapsed
  into one painted stack, the cube stopped being a cube, and the face the camera saw became paint
  order rather than the cast: a fixed face, every roll, while the chat named the real numbers. The
  twelve-pose geometry check always passed because it tests the *maths*; the browser was simply never
  allowed to render it. The filter moved off the cube (doubles glow included — it now lights the tray's
  rim), `perspective` moved from the cubes' grandparent onto the tray, their direct parent (perspective
  skips a flat link, so it never reached them), faces gained `backface-visibility: hidden` plus
  inset-shadow wall shading (never a filter), rest tilts went to 16–24° — 66–70° for the top/bottom
  faces — so the walls actually show, and the die grew (`clamp(44px, 7.2cqw, 84px)`; card size
  `clamp(20px, 6cqw, 34px)`). §71 now pins the cube's own rule as filter/overflow/opacity-free with
  the perspective on the tray, next to the twelve-pose check that still passes.
- **The tray renders THE LOG.** The engine clears `lastRoll` at every handoff, so the tray could vanish
  while the chronicle kept naming numbers. `shownRoll` prefers the newest roll **event** — the exact
  row the table talk prints — falling back to the engine pointer only for a state with no history.
  Cubes, caption, sum coin and the "Roll Three" label read it; the doubles glow and "roll again" stay
  gated on the live pointer (`castLive`), so a dead cast keeps its faces and loses its claim on the
  turn. Pinned: a handoff state (`lastRoll: null`, log carrying `[4, 4]`) must paint two fours, read
  "last roll 4, 4", and show neither the doubles glow nor "roll again".
- **The board is no longer a slab.** The fullscreen ring's ceiling went 620 → 1120px (the viewport
  axis, not the constant, is what stops it now) and the scroll stage 620 → 980px; tile names, prices,
  corner type, glyphs, owner chips, lumber and the die all scale on cqw with higher caps, so the
  bigger ring buys readable text instead of whitespace. Both floors are pinned at ≥900px — the
  "minimized map" complaint as a machine check.
- **Wayfinding.** The landing flare now leaves a steady gold keepsake ring on the tile after its
  pulse (`estates-tile-recent`); the viewer's own tile wears a seat-coloured edge ring and announces
  "you are here" to assistive tech; your piece wears a YOU flag; and the newest cast draws its walk —
  map-pin dots on every tile between the throw and the landing (`estates-trail-dot`), derived from the
  log's own arithmetic and gated so they go dark the moment a card, a detour or a newer cast would make
  them lie. Trail, rings and flags are static or mount-only: the arrival doctrine survives.
- **Pawns.** The sticker became a piece: a lacquered medallion (gloss, rim, seat colour) seated on a
  machined pedestal, bigger (`clamp(21px, 4.3cqw, 52px)`), with tokens sharing a tile fanning out
  around its centre and shrinking together (`--ox/--oy/--tok-scale`), so eight chairs can crowd one
  corner without eating each other. The cluster derives from positions alone — still no timers, no
  effects, no storage: the SSE frames do the driving.

Gates: verify 3507/3507, verify:ui 1387/1387 (six new pins), typecheck clean, touched-file lint clean.
