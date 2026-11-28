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

## Status

**Implemented:** Tic-Tac-Toe (`tictactoe`) and Connect 4 (`connect4`). Both
ride the same two tables, the same five routes, the same CAS, the same
realtime frame and the same card. Connect 4 needed **no migration**.

**Implemented:** 8-Ball Pool (`eightball`). A deterministic physics core, a
rules engine on top of it, a canvas table, and the same two tables / five
routes / one CAS everything else rides. See
[`POOL_FEASIBILITY.md`](POOL_FEASIBILITY.md) for the design and
[8-Ball Pool](#8-ball-pool) below for what the rules layer actually decides.

**Implemented:** Hokm (`hokm`, `hokm2`). Iran's national trick-taking game, in
both its published forms, from one rules module and one board:

- **Four players** (`hokm`) — the Ace flip names the hâkem and their partner,
  and that pair plays as team A for the whole match. The hâkem is dealt five
  cards, names trump from those five only, and leads. The first team to seven
  tricks takes the hand: one point, two for a **kot** (a clean 7–0 sweep by the
  hâkem's side), three for **hâkem koti** (the same sweep against the hâkem).
  First to seven points wins. A four-player match provisions a four-person
  group chat and four seats.
- **Two players** (`hokm2`) — five cards each, the hâkem names trump, both
  discard (three and two), and the two alternate drawing from a 42-card stock:
  look at the top card and keep it, or throw it and take the next one
  compulsorily. Thirteen cards, thirteen tricks, the same kot scoring.

See [Hokm](#hokm) for the rules as implemented, the two deliberate
adaptations, and what a deal has to do with replay.

**Implemented:** Chess (`chess`). The fifth kind and the first whose rules are
a body of law: castling rights, en passant, promotion, check, mate, stalemate
and three draws that are applied automatically because a chat card has nowhere
to put a claim. Seat 0 is White, so the rematch's seat swap is also the colour
swap. See [Chess](#chess) below for what the engine decides and what the board
is allowed to know.

**Implemented:** UNO (`uno`, `uno2`). The seventh kind and the second dealt
game, in the classic four-player form and the two-player duel from one rules
module and one board:

- **The deck** — the published 108 cards, seven each, a starter turned over, and
  the starter's own effect applied by the deal (a Skip takes seat 0's first
  turn, a Draw Two costs them two cards, a Wild leaves the colour for them to
  call, and a Wild Draw Four is never a starter at all).
- **The turn** — match the pile by colour, number or symbol; a Wild fits any
  pile; a player who cannot play draws one and may then keep it (the turn is
  theirs) or pass (the turn moves on). A Wild Draw Four is refused while the
  player still holds the colour in play, judged by the server rather than
  challenged across the table, and there is no stacking.
- **The round** — first hand empty wins and scores what everybody else still
  holds: face value, 20 for the three actions, 50 for either Wild. A rematch is
  a new round with the seats rotated.

See [UNO](#uno) below for the rules as implemented, the four deliberate calls,
and the three secrets one `redact` has to keep.

**Implemented:** Backgammon (`backgammon`). The eighth kind and the first one
that **rolls**: twenty-four points, a bar, fifteen checkers a side, and two dice
every turn. It needed no new infrastructure either — but it is the first kind
whose randomness is neither a deal nor a shuffle of cards, so the seed-and-state
machinery the card games use for their deals is now doing real work on every
turn: the roll is derived from the stored seed, `moves` replays a whole game
byte-for-byte, and `redact` hides the one secret backgammon has, which is the
rest of the dice.

- **The board**: twenty-four points and one signing convention. A point holds a
  positive count when it belongs to seat 0 and a negative one when it belongs to
  seat 1, so "who owns this point" is a sign test and every rule below asks it.
  Seat 0 moves toward lower indexes, seat 1 toward higher ones, and both bear
  off their own way — one array, two directions, no mirrored board to keep in
  step.
- **The roll**: two dice, and a double is played four times. Both are decided by
  the state's own seed the moment a turn begins, so a table nobody can predict is
  still a table that replays exactly. There is no Roll button: a roll can never
  be a mistake, and a tap that cannot be wrong is a tap not worth asking for.
- **A move is one checker**, up to four requests a turn, which is what the
  one-mutation-per-move model expects — the same CAS, the same 409 when two
  views race. The board paints the dice the server would accept for each checker,
  computed by the engine's own `backgammonLegalMoves`, so a target on screen is
  a move the server takes.
- **The rules the engine enforces rather than trusting**: a point with two enemy
  checkers is blocked; a lone one is hit and goes to the bar; a player with a
  checker on the bar enters it before anything else and enters in the
  OPPONENT's home board; nothing bears off until all fifteen are home (and none
  on the bar); a die larger than a home point's distance bears off from the
  highest occupied point only; both dice must be played when both CAN be played;
  and when only one of a pair can be played it must be the higher one. That last
  pair is why legality needs a small search rather than a lookup, and it is the
  same search the board uses to grey a die out.
- **A player who cannot move passes**, as a move: `{action:"pass"}`, legal only
  while nothing else can be played. So the turn always advances by exactly one
  applied move, the board can say *why* it is offering nothing, and whose turn
  it is never has to be inferred from a skipped seat.
- **Four deliberate calls**, each written beside the code that makes it: there is
  **no doubling cube** (a staking negotiation is three more round-trips between
  two people trying to play a game in a chat, and nothing in this app keeps a
  match score anyway — one game per session, and the result still carries the
  margin); **the roll is automatic**; **a move is one checker, not one turn**;
  and **twelve consecutive passes with no checker moved is a draw** — a position
  neither player can ever move from again, declared rather than left as a row
  that can never finish. A checker moving resets the count, so one stranded
  player against a live opponent never triggers it.
- **Gammon and backgammon are scored, not folded into a win.** The loser who has
  borne nothing off loses two points; one who is also still on the bar or in the
  winner's home board loses three. The result envelope carries both scores, so
  the card can say *how* the game was won.
- **One secret, and it is the future.** Both players see the whole board, so
  `redact` does exactly one thing: the seed goes out as `null`. The dice already
  thrown stay public — they were thrown in the open — but the seed recomputes
  every roll still to come.

**Implemented:** Play with the computer. A fixed user row (`matchat-computer`,
a fixed id) plays chess behind the same tables, the same five routes and the
same CAS as any human — with four difficulty tiers (`easy`, `medium`, `hard`,
`impossible`) chosen at challenge time and stored on the game row. The
computer's moves are made by the server, in the same request that put it on
turn, so there is no "thinking" state to poll and no client-side move to
forge. See [Play with the computer](#play-with-the-computer) below.

**In progress:** MatChat Estates — an original property-trading board game
(kingdom of the ninth kind), with the architecture audit and phase plan in
[`MONOPOLY_AUDIT.md`](MONOPOLY_AUDIT.md). Phase 0 landed **without adding a
kind**: three kind-agnostic widenings, each with every shipped game
byte-for-byte unaffected (§64 pins the seams):

- **Seats are a range.** `Seat` widened to 0–7 and an engine's `seats` may now
  be `{ min, max }` — a table the host sizes at challenge time. Every consumer
  (challenge opponent count, party hydration, the hub picker, the chat sheet)
  reads the normalized `seatRangeOf`, so a fixed kind is just a range of one.
- **Host config exists.** A `games.config` jsonb column (the `ai_mode`
  precedent generalized) carries the host's settings — parsed by the engine's
  own strict `configSchema` before the row is written, refused outright for
  kinds that declare none, inherited by rematch from the finished row, exposed
  on `GameView` and `GameSummary` without opening state.
- **Resign can be the engine's.** An optional `concede(state, seat)` hook lets
  a kind eliminate a seat WITHOUT ending the game — the write is then exactly
  a move's (one CAS, bumped `move_count`, turn re-derived through `seatOf`).
  Kinds without the hook keep the 2-side default resign, unchanged.

**Still deferred:** nothing else on the roadmap. The engine contract has now
carried a cell grid, a gravity grid, a physics table, a four-seat card game, a
rules engine, a hidden-information card game and a dice race — the work for
any further kind is a rules module and a board, not infrastructure.

**Still excluded** (deliberately, not merely unbuilt):

- Secret-chat games and channel games — Hokm and four-player UNO are the
  exceptions to the DM model: they create a regular group chat for their match.
- Matchmaking, lobbies, "playing now", finding opponents: you challenge
  someone you are already talking to.
- Ratings, Elo, XP, leaderboards, rankings, achievements. There is no
  scoreboard in this app, and each of these adds a write path plus a ranking
  to keep honest on a free tier.
- Hidden-information games (Battleship): Hokm and UNO are the supported
  exceptions. Their server snapshots keep every card authoritative while the
  ENGINE's own `redact` hook decides what a viewer may see — their own hand, the
  count of everybody else's, the draw pile's thickness rather than its order,
  the seed that would recompute the whole deal, and the single card on offer to
  whoever is drawing. More elaborate hidden-information games are outside this
  MVP.
- Per-second realtime games that require frame-by-frame server updates: the
  No-Polling Rule forbids per-tick requests and per-frame SSE frames. Games
  whose physical simulation can be resolved in ONE server-side shot (like
  8-Ball Pool, one mutation per shot with client-side animation between
  static authoritative snapshots) are in scope — see
  [`POOL_FEASIBILITY.md`](POOL_FEASIBILITY.md).
- Trivia: a question bank is content, not an engine, and belongs to its own
  MVP if it is ever wanted.
- Spectators, move transcripts, replays: a game has two seats and one card,
  and a move changes no message row.

## The two-table model

| Piece | Where | Rule |
| --- | --- | --- |
| Sessions | `games` | One row per game: `kind`, `status`, `state` (jsonb), `move_count` (the CAS token), seat pointers (`turn_user_id`, `winner_user_id`), `created_by` (the accept-authority), `ai_mode` (the computer's difficulty; null for human games), `config` (the host's engine-validated settings; null for kinds without a `configSchema`), lifecycle stamps. **The state contains the move history** — there is no `game_moves` table. |
| Seats | `game_players` | `(game_id, user_id)` primary key + `seat` (0–3). Membership IS authorization: every read joins through this table, and a game you are not in is indistinguishable from a game that does not exist (both answer 404). |

Why no move table: a finished tic-tac-toe state is ~150 bytes, and a *full*
Connect 4 board — 42 drops, the worst case — is 245. Splitting moves into rows
would multiply every game into N statements to write and N+1 to read, on a
database whose free budget is compute-hours — to gain nothing the MVP needs.
The engine's state carries an append-only `moves` array instead, so
`initialState()` + recorded moves replay to the recorded state byte-for-byte
(the verify harness pins this in §54 and §56), and a future move-scrubber has
its data without a migration.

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
  automatic. It is offered one-click on both surfaces where finished games
  live: the chat card's "Play again" and a "Play again" button on each
  finished row of the Games hub's recently-finished list (no board load
  needed). Both go through `useGameRematch` with the same per-game clientKey
  replay guard, so tapping both cannot land two invites.

## Server-authoritative play

The client may paint one step ahead (the in-flight cell) for instant feel;
nothing else is trusted.

- **Engines own rules.** `lib/games/tictactoe.ts` and `lib/games/connect4.ts`
  are pure modules — strict zod move schema, `applyMove(state, move, seat)`
  returning a verdict and a successor. The server runs them as the authority;
  the client runs the same module for optimism. One source of rules, two
  audiences. A move is validated by the engine that has to apply it: no route
  in `app/api/games/**` holds a move schema, and no board re-derives a rule.
- **The session layer owns turns.** Every transition is ONE compare-and-swap
  `UPDATE … WHERE move_count = <read> AND status = <expected> AND
  turn_user_id = <mover>`: a duplicate submission, a double-tap and a genuine
  race all collapse to "zero rows updated" → `409 game-conflict` → the client
  refetches. There is no read-modify-write anywhere (the Neon HTTP driver has
  no transactions; the CAS is the serialization).
- **A state the engine cannot read is refused, not repaired.** `games.state` is
  jsonb, so a row can hold a shape no engine ever wrote. Each `applyMove`
  checks the envelope before it touches the board — the format version, the
  board's shape, the move list — and answers `invalid-move`; it never throws
  (an unreadable state used to reach the route as a 500) and never rewrites the
  row, because editing a board the server did not write would hide whatever put
  it there.
- **The server crowns the winner.** `winnerSeat` is computed from the engine's
  result and written in the same CAS. A client cannot modify the winner
  because no request carries one.
- Resignation is infrastructure (`active → finished`, winner = other seat,
  `result.reason = "resign"`) — it needs no engine cooperation, which is the
  point: a game's exit doors cannot depend on its rules module.

## Connect 4 (Phase 2)

Connect 4 is the second kind, and the evidence that "four touches" was a real
claim and not a hope: no migration, no new route, no new table, no new
realtime event, no new permission logic, and not one `connect4` branch anywhere
under `app/api/games/**` (`npm run verify` reads the tree to keep that true, in
§56).

- **Engine** `lib/games/connect4.ts`: 7 columns × 6 rows, bottom-row-first
  (`board[row * 7 + column]`, row 0 is the floor), a strict `{column: 0..6}`
  move schema, and one exported `landingRow(board, column)` as the single
  gravity answer — exported precisely so the board paints its in-flight disc
  with the engine's answer instead of guessing one. A win is found by walking
  outward from the dropped disc in all four directions, so edge fours,
  interior fours and runs of five are all the same code. A full board with no
  run is a draw (`reason: "full"`, `winner: null`).
- **A client names a column, never a row.** The landing row is the server's
  decision, so a body that supplies one (`{column: 0, row: 5}`) is rejected by
  the strict schema rather than politely ignored.
- **State budget:** 245 bytes at worst against a 2 KB ceiling, same envelope
  (`{v, result, …}`), turn/status/winner still outside the game state.
- **The board adds no flip.** Tic-tac-toe tilts its rows toward the viewer
  (§59); this one cannot — gravity fixes the floor and both players stand on
  it. Cell index, paint order and aria coordinates are therefore one canonical
  grid for both seats. Discs are **shape**-coded (solid for seat 0, ring for
  seat 1), not colour-coded: the board has to stay legible on an incoming
  bubble, on the outgoing teal gradient and in day mode without a palette per
  surface, and accent-coloured pieces measured 1.4:1 against that gradient.

## 8-Ball Pool

The third kind, and the first where the rules layer is more than a cell grid.
It is also the audit of the whole architecture, because it breaks the one
assumption the other two kinds share: **a turn does not always alternate.** A
legal pot keeps the table, and only the engine knows that — which is why
`applyGameMove` derives the next turn from `engine.seatOf(applied.state)` and
never from `otherSeat` (§58 reads the query layer to keep it that way).

Two modules, one boundary:

- **`lib/games/pool/physics.ts` — geometry only.** 16 circles on a rectangle,
  fixed substep, no reference to seats, turns or jsonb. Deterministic: the
  server runs `simulateShot`, the client runs the *same* module through
  `createShotPlayer` to animate, and both land byte-for-byte in the same place
  (§58 streams a shot frame-by-frame and compares it to the one-shot sim).
- **`lib/games/eightball.ts` — rules only.** Reads a `SimResult` and decides
  foul / group / win / turn. Pure, so it runs on both sides of the wire.

English is part of the shot, not part of the stored ball state: the strict move
shape accepts optional `spinX` and `spinY` offsets, quantized to a 1/32 grid and
capped at a physically plausible `0.85`. Follow and draw alter the cue ball's
post-contact path; side english adds a small throw and bends cushion rebounds.
The shot log stores only non-zero `sx`/`sy`, so old states and dead-centre shots
remain compact and replayable. The client exposes that as a two-axis cue-ball
picker, renders rolling seams from `arcLength / BALL_R`, and drives impact
flashes, table sounds and best-effort phone haptics from the physics contact log.

### The friction bug, and why it is written down here

The shipped engine's first version multiplied velocity by `exp(-k·dt)` each
substep. That is the wrong model for a *rolling* ball, and it was wrong in the
worst possible direction: exponential decay bounds **total travel** at `v₀/k`,
so a maximum-power shot rolled 1500 units on a 2000-unit table — it could not
reach the far rail from the head spot. Measured over random play, **84.7% of
turns ended in ball-in-hand for the opponent**, almost all of them
`no-contact` or `no-rail` fouls that were really just shots dying halfway down
the felt. It also cost six seconds of sim time to stop a feather tap.

Constant (Coulomb) deceleration fixed both ends at once — distance becomes
`v²/2a`, so power matters quadratically the way it does on a real table, and
stop time becomes `v/a`, so a soft shot stops in about a second. The same
random-play audit afterwards: `no-contact` 7134 → 2, `no-rail` 1865 → 0,
ball-in-hand 84.7% → ~29%, and games that previously never finished now
finish. **The lesson is the part worth keeping: the rules were not broken, the
table underneath them was, and the symptom looked like a rules bug.** A foul
rate is a metric; nobody was measuring it.

### What the rules layer decides

WPA-style, with the deviations listed in
[`POOL_FEASIBILITY.md`](POOL_FEASIBILITY.md). The two that matter most:

- **Ball-in-hand has two sizes.** A foul during play gives the whole table —
  that is the standard rule, not a giveaway. A foul **on the break** gives only
  the kitchen, behind the head string, and the first ball struck must have been
  outside it. The first cut gave the whole table every time; `state.bih` is the
  field that says which, and it is optional so a game in flight from the old
  engine keeps playing.
- **The break is a real break.** Four balls to a rail or a ball down, counted
  per *distinct* ball (`railHitCount` is a count, not a boolean, for exactly
  this reason). And the 8 potted on the break is spotted, not a loss — the
  break decides nothing.

### The board

A canvas, drawn in table units at `devicePixelRatio` so it is sharp rather
than stretched. Three rules it is built around:

- **Nothing floats on the felt.** The turn banner, the foul notice and the
  result card live in a strip *above* the table. They used to be painted over
  the playing surface — which is where the balls are — so "🚀 Your break" sat
  on top of the rack. §64 asserts the strip precedes the table in the DOM and
  that the table wrapper holds no overlay of its own.
- **The table is as big as the screen.** Theatre mode fills the viewport, and
  on a portrait phone it can turn the table 90° so a 2:1 landscape game gets
  the long axis of the screen. That last part is why a fullscreen button alone
  was not the answer: iOS Safari has no element fullscreen to press.
- **Aiming does not need a precise finger.** A drag anywhere aims the stick and
  sets power from the pull distance. On touch the release only **arms** the
  shot — a separate Shoot button fires it — so a thumb that slips costs
  nothing; on a mouse the release still shoots. Fine-aim nudges and a power
  slider cover the last degree and the last five percent.

Table sounds are synthesised with WebAudio (`pool-sfx.ts`) rather than fetched:
six short envelopes, no asset pipeline, mute switch persisted, and the switch
is read through `useSyncExternalStore` so a stored preference cannot hydrate a
different icon than the one the server painted.

## Hokm

One rules module (`lib/games/hokm.ts`) exporting two engines — `hokm` for the
four-player partnership game and `hokm2` for the duel — because they share the
deck, the trick rules and the kot scoring, and two registries for one game
would be two chances to drift. One board (`components/games/HokmBoard.tsx`)
draws both, seating four or two from what the state says.

### The rules, as implemented

Following the published game (pagat.com/whist/hokm.html, which the other
write-ups restate):

- **Rank** A K Q J 10 9 8 7 6 5 4 3 2 in every suit. Trump is called each hand.
- **Hâkem.** Cards are flipped one at a time around the table until an Ace
  shows; that player commands the opening hand, and the NEXT Ace on a different
  seat names their partner — that pair is one team for the whole match, so a
  hâkem's partner is not always the seat across the table. The hâkem is dealt
  five and looks at them ONLY — the others pick theirs up after the suit is
  named — and calls trump from those five. Everybody is then dealt up to
  thirteen (in packets of four).
- **Play.** The hâkem leads. Follow suit if you can; otherwise anything,
  including a trump. The highest trump takes the trick, or the highest card of
  the suit led if no trump was played — a discard can never win. The winner
  leads next.
- **The hand** goes to the first side to seven tricks: 1 point, **2 for kot**
  (the hâkem's side takes the first seven while the others take none), **3 for
  hâkem koti** (the same sweep against the hâkem). 7–6 is a plain hand: all
  thirteen tricks are simply played.
- **The match** goes to seven points. If the hâkem's side wins the hand, the
  hâkem keeps the rank and the same dealer deals; if it loses, the hâkem deals
  next and the rank passes to the player on the hâkem's RIGHT.
- **The duel** deals five each from a 52-card deck, the deal starting on the
  hâkem — whatever seat the flip landed them on. The hâkem calls trump, then
  discards three; the defender discards two. The hâkem then draws from the
  42-card stock, alternating: look at the top card and keep it (the next one
  goes face down to the pile) or throw it and take the next, which is
  compulsory. 21 draws later both hold thirteen, the hâkem leads, and the same
  scoring applies — with the hâkem keeping the rank only by winning.

### Two deliberate adaptations

1. **The flipped cards go back.** The Ace hunt reads the top of the deck; real
   players gather and reshuffle before dealing, and so does the engine, so every
   hand is dealt from a full fifty-two.
2. **The draw is one decision, not two moves.** The published game makes you
   gamble on the top card before seeing the second one, and that gamble is the
   point of the phase — so the engine shows ONE card, "pass" is irrevocable, and
   what the second card was comes back in `lastReveal` so the board can say what
   you missed without spending a turn on a choice that was never there.

Partnerships, by contrast, are implemented, not adapted: the second Ace names
the partner, `{hâkem, partner}` is stored on the state as `team0`, and every
side-dependent decision — scoring, rotation, resign, the board's "your team" —
reads that stored pair rather than seat parity. Seats stay where they are; the
teams were never fixed by seat.

### Dealing, hiding, and replay

A deal has to come from somewhere. `initialState()` mints a seed and STORES it,
and every later hand derives its seed from that one — so the server's snapshot
plus `moves` replays a match byte for byte (verify §60 soaks 24 matches and
replays each). What this replaced was one fixed shuffle rotated by the hand
number, which dealt the same first hand to every Hokm game ever created.

Dealing is not a security boundary; `redact` is. Hands, the undealt stock, the
card on offer and the discard pile never reach another viewer — only the
public table information does: how many cards each seat holds, how thick the
stock is, how many have gone to the pile. Two things that used to cross that
line no longer do. The **seed** is a key to both hands and the stock's order,
so it is stored for replay but arrives as `null` in every view, in both
variants. And in the duel the **discard pile**: the stored history keeps the
real cards — the replay needs them — but every view masks each discard to its
count, so the pile stays face down for both players.

### What the rules exposed in the infrastructure

Three places assumed a fact Hokm does not share, and a hâkem who is not seat 0
turns each of them into a broken game. All three now ask the engine:

- **Accept** wrote `turn_user_id` for seat 0, while the engine was waiting for
  the hâkem. The result was a row nobody could move: seat 0's moves refused by
  the engine, everybody else's by the CAS. Accept now reads `seatOf` on the
  opening position.
- **Rematch** swapped seats with `seat === 0 ? 1 : 0`, which sends seats 2 and
  3 to seat 0 as well on a four-seat table — three players, one chair. Seats
  now rotate by the number of players.
- **Resign** crowned `ctx.opponent`, and on a four-seat table the "other
  player" can be your own PARTNER. A concession is now awarded by side, through
  the engine's `sideOf`.

## Chess

The fifth kind, and the first whose rules are a body of law rather than a
shape. It arrived in the same four touches as Connect 4 — one literal, one
engine module (`lib/games/chess.ts`), one registry line, one board plus its
dispatcher branch — with no migration, no route, no session-schema change, no
realtime frame, and not one `chess` string under `app/api/games/**` (§59 reads
the tree to keep that true).

- **Seat 0 is White.** The contract's rule ("seat 0 moves first, for every
  kind") *is* the colour assignment, so a rematch — which swaps the seats —
  alternates the first-move advantage the way chess players expect, with no
  colour field anywhere in the schema.
- **The board tips toward its viewer; the names do not.** Seat 1 sees rank 1 at
  the bottom. The flip lives in exactly one function (`paintOf`) and the aria
  labels keep the canonical square name, because "e4" is a fact about the
  position and "top-left" is a fact about a viewer. That is §59's
  three-mappings problem from tic-tac-toe, solved by giving the flip one home
  and pinning both halves (§65).
- **One move is two squares** — `{ from, to, promotion? }`, strict. `promotion`
  is required on a move that promotes and refused on one that does not, so the
  engine never picks a piece for you and a quiet move cannot smuggle one. There
  is no algebraic-notation parser in the codebase and no reason to add one:
  coordinates cannot be ambiguous. SAN is *written* by the engine at play time
  (it is only unambiguous with the board in front of you) and stored beside the
  coordinates purely so the score sheet can be read.
- **The position is the state; the history is its tail.** `board` is the 64
  squares; `moves` (coordinates) and `san` are append-only, so `initialState()`
  plus `moves` replays byte-for-byte. `keys` holds one short hash per position
  since the last pawn move or capture — the only window a repetition can live
  in — which makes threefold detection a filter over at most 100 entries
  instead of a replay of the game on every move.
- **Draws are automatic, because a card has no claim button.** FIDE lets a
  player *claim* a draw at 50 moves and at threefold repetition. MatChat
  applies the 50-move clock, threefold repetition and dead material (K vs K, a
  lone minor, or bishops of one colour) as results with reasons — `fifty`,
  `repetition`, `material` — and the board says which one. The alternative is a
  game that can only end by mate or resignation, which in a turn-based chat is
  a way of never losing a drawn endgame.
- **The en-passant square is published only when the capture is LEGAL** — not
  merely when an enemy pawn stands beside it. FIDE counts a right nobody can
  exercise as no right at all when it decides whether two positions are the
  same, and a pawn pinned along its own rank is the classic case. Getting this
  wrong changes no move list and every repetition count.
- **Cost, measured.** ~0.05 ms of engine work per move, ~20 bytes of state per
  ply: 400 random legal games (144k plies, every one replayed byte-for-byte)
  topped out at 649 plies and 10 KB against the engine's 64 KB ceiling. The
  engine is pure and dependency-free, so the client runs the SAME module to
  light the target dots — one source of rules, two audiences, and no
  possibility of the board offering a move the server would refuse.
- **Correctness was measured, not asserted.** During development the move
  generator was walked node-by-node against `chess.js` over six standard test
  positions to depth three (including Kiwipete) until the two agreed everywhere;
  that comparison is not part of the harness, which instead pins the published
  perft move counts, every rule above, the byte budget and the server doors
  (§59) and the board itself (§65).

## UNO

The seventh kind, and the first whose hidden information is the game rather
than a hand of cards somebody could simply be told about. It arrived in the same
four touches as everything before it — one registry line per variant, one engine
module (`lib/games/uno.ts`), one board (`components/games/UnoBoard.tsx`) and one
dispatcher branch — with no migration, no route, no schema change, and not one
`uno` string under `app/api/games/**` (§61 reads the tree to keep that true).

- **Two kinds from one module.** `uno` is the classic four-seat table and `uno2`
  is the duel. They differ in how many hands the deal fills and in the published
  two-player reading of Reverse (it acts as a Skip, so the player goes again);
  the deck, the matching, the effects, the scoring and the redaction are one
  code path, so the variants cannot drift apart the way two copied engines
  would. The direction of play is state (`dir`), not a board convention: at four
  seats a Reverse really turns the table, and the board draws the arrow rather
  than moving people — a player who teleported across the felt when somebody
  played a card would be a board lying about where their friends are sitting.
- **A round is the match.** The published game is a race to 500 points over
  however many rounds it takes, which in a chat is a game that outlives the
  conversation. MatChat plays one round, and puts the scoring in the result
  envelope: `points` carries what every remaining hand was worth, so a
  four-player table has a full ranking without asking anyone for another twenty
  minutes. "Play again" is a new round with the seats rotated — which is what it
  means at a real card table.
- **Four deliberate rule calls**, each written down beside the code that makes
  it: there is **no stacking** (a house rule, not the published game — a Draw
  Two is drawn by the next player and the turn moves on, always); the **Wild
  Draw Four is judged, not challenged** (the engine refuses it while the player
  still holds a card of the colour in play, because a challenge is a social
  mechanism and a server has a better one); **drawing is not a free action**
  (you may draw only when nothing in hand fits, and the drawn card is then the
  only card you may play — or you pass); and the **UNO call is automatic**
  (everybody can already see a hand's size, and a penalty window would be a
  timer, which this app does not have).
- **A stuck table still ends.** When the draw pile and the discard both run dry
  and nobody can play, the round settles by points — lowest hand wins, an exact
  tie is a draw — instead of stranding a game nobody can finish.
- **Three secrets, one redaction.** The stored state holds the whole table:
  four hands, the draw pile in order, the card just drawn, and the seed. `redact`
  publishes the viewer's own hand, everybody else's as an empty array with
  `handSizes` carrying the public count, the draw pile as `drawCount`, and
  `drawn` only to the seat on turn. The seed travels as `null` — it recomputes
  the deal, so a browser holding it would know every hand before the first move.
  The discard is deliberately public: every card in it was played in the open.
  (§61 checks each of these twice: through the engine, and through a real row
  read back for each of two signed-in players.)
- **`seats` is what keeps the chat sheet honest.** A challenge anchored to a
  direct chat can name exactly one opponent, so the sheet lists only the kinds
  that seat two — `uno2`, never `uno` — and the four-chair table is started from
  the hub, which provisions the group chat it needs. The filter is derived from
  `engineFor(kind).seats`, not from a list of kind names: a new 1v1 kind appears
  there without an edit, and a menu item that would always be refused never
  ships.
- **A four-chair table is described by four chairs.** The felt was never the
  problem — one board draws both tables and §67 walks the ring for each of the
  four seats — but every surface AROUND it was written for a duel, and a party
  table showed it: a hub row said "vs Mira" (one of three opponents, and the
  player on turn was as likely to be somebody else), the status line announced
  "Mira's turn" whenever anybody but the viewer was up, a concession by a third
  player read "You resigned", a party invite you sent claimed to be waiting on
  one person, and the picker asked for its opponents by index
  (`start(selected[seats - 2])` — the last of the list it had just built, passed
  as an argument). The summary now carries `playerCount` and `turnSeat` —
  resolved through the fan-out that already resolves the winner, because the
  representative opponent is not always the seat the state points at — and the
  surfaces name the seat on turn, count the table in the row ("vs Mira +2"), say
  "waiting for someone to accept" on a party invite (the game opens when the
  FIRST of them answers, which is a promise about nobody in particular), and ask
  for exactly `seats - 1` opponents in ONE `opponentIds` request, showing which
  rows are chosen and how many are still missing. §61 pins the summary fields
  against real rows, including a turn pointer moved to seat 2 by hand — the case
  the old single-join mapping reported as seat 1 — and §69 renders the real card,
  the real rows and the real picker at both sizes.
- **The arrow points the way the seats run.** The direction glyph was the same
  clockwise arrow for both directions and contradicted the sentence beside it:
  the ring is drawn viewer-relative (you at the bottom, the next seat in play
  order on your right), so `dir: 1` runs anticlockwise on screen. §69 asserts the
  glyph, the words, and the seat the ring puts next, together.
- **Cost, measured.** A long round of four-player UNO — nearly two hundred
  moves, every one replayed byte-for-byte — measures a few kilobytes of jsonb
  against the engine's 64 KB ceiling (§61 prints the worst of sixty playouts).

## Backgammon

The eighth kind, and the first whose randomness is a ROLL rather than a deal.
It arrived in the same four touches — one registry line, one engine module
(`lib/games/backgammon.ts`), one board (`components/games/BackgammonBoard.tsx`)
and one dispatcher branch — with no migration, no route, no schema change, and
not one `backgammon` string under `app/api/games/**` (§62 reads the tree to keep
that true). What it did need is the one thing no earlier kind did: a die.

- **One array, two directions.** The state is twenty-four signed counts: positive
  is seat 0's checkers, negative is seat 1's, zero is empty. `placeOf()` in the
  board maps a point into the viewer's own view, so both seats see their own home
  board at the bottom-right the way a real board sits in front of them, and the
  bar and both bear-off trays are read straight off the state rather than
  recounted. This is chess's "one flip, one home" rule applied to a board with a
  bar in the middle of it.
- **The seed is doing real work now.** Hokm and UNO kept a seed so their deals
  could be reproduced; Backgammon rolls from one on every turn. `rollDice(seed,
  rolls)` derives the turn's dice from the table's seed and how many rolls it has
  spent, which makes a game nobody can predict exactly as replayable as a game
  nobody can influence: `initialState(seed)` folded over `moves` is byte-for-byte
  the state the row holds (§62 soaks thirty playouts and replays four of them).
- **Two numbered dice, and a double counted four times.** The published rules
  play a double twice over, so `dice` is an ARRAY of moves still to make rather
  than a pair of numbers: four entries after a double, and a die leaves it as it
  is spent.
- **The dice-usage rules are enforced, not trusted.** "Both dice must be played
  if both can be" and "if only one of a pair can be played it must be the higher"
  are the two clauses every casual implementation drops, and they are the reason
  legality needs `maxUsableDice` — a depth-first search over the dice still in
  hand, bounded twice over by a four-deep depth and by stopping the moment a full
  sequence is found. It is the same function the board calls, so the hint a
  player sees and the judgment the server makes cannot disagree. Two refinements
  fell out of testing it: the clause about a single playable die is *not* "never
  play the lower one first" (with a 6 and a 2 and a checker that can take either,
  playing the 2 first and the 6 after is a legal turn), and bearing off the
  FIFTEENTH checker is exempt from both — a move that ends the game can never be
  a squandered die, because there is no turn left to spend it in.
- **Bearing off is three separate rules.** Only with every checker home and the
  bar clear; an exact die bears the checker under it off; a LARGER die bears off
  from the highest occupied point only, and nowhere else. Each is checked
  separately because each is refused separately — the overshoot rule is the one
  players misremember, and it is the reason a bearing-off move can be illegal
  while a movement move from the same point is fine.
- **A pass is a move, and the deadlock guard is reachable.** A player with
  nothing to play passes (`{action:"pass"}`), which is refused while anything CAN
  be played — nobody ducks a bad roll. The pass hands the same turn to the other
  seat with fresh dice, and a checker move resets the run. Twelve passes in a row
  with no checker moved is a position neither player can ever move from again:
  that is a draw, which backgammon does not normally have, declared instead of
  leaving a row that can never finish. (The first draft skipped a stuck player
  inside the engine and could therefore never fire the guard at all — the pass
  made it reachable, and §62 walks the twelve.)
- **The board never computes a destination.** A target sends
  `{action:"play", from, die}` and the engine works out where the checker lands,
  so a client cannot disagree with the rules about geometry. The board's targets
  come from `backgammonLegalMoves` — the engine's own function — which means the
  dice-usage clauses above are visible on screen instead of being enforced
  against the player's expectations.
- **The table is sized by its checkers, and the checkers by the table.** The
  first cut capped the board at 780px and sized its pieces in absolute pixels,
  which is a board for a 1280-wide window and a diagram everywhere else: on a
  laptop the felt stood 214px tall with 23px checkers on it, and a six-checker
  stack hung out of the felt and over the wooden frame. Geometry is now one
  number doing all the work — a point is `aspect-ratio: 1 / 2.15` of its column
  and everything standing on it (the disc, the overlap, the count badge, the
  landing chip) is a PERCENTAGE of that cell — so the table is as large as the
  pane allows, a sixth checker is still held by the felt, and a phone gets the
  same board, smaller, rather than a different one. The full-size shell also
  caps its own width against `100dvh`, because a board you have to scroll to
  see is not a board (§62 reads the stylesheet to keep all three true).
- **One bar, drawn once, down the middle of the field.** The bar used to be a
  short strip inside the band with only the viewer's checkers on it, and the
  opponent's stranded ones were a note in their tray — a fact filed under the
  wrong heading, since a checker on the bar is neither on a point nor off the
  board. It is now a single element spanning the full height of the field
  between the two six-point blocks, with each player's checkers hanging off
  their own end of it: the viewer's a control (pick one up to enter), the
  opponent's a read, and both counts announced together in the bar's own label.
  The halves and the band are laid out on the table's own thirteen tracks, so
  the bar can never drift off the middle and a tray always lines up with the
  points above it.
- **The result carries the margin.** Bearing off the fifteenth checker wins; the
  loser who has borne nothing off loses a gammon (two points) and one who is also
  on the bar or in the winner's home board loses a backgammon (three). The
  envelope carries both scores, so the card says what kind of win it was.
- **Cost, measured.** A long game — upwards of five hundred recorded moves —
  measures about 20 KB of jsonb against the engine's 64 KB ceiling, and §62
  prints the worst of thirty playouts (the loser's fifteen checkers each add a
  `moves` entry, and nothing prunes them: the state is the record).

## Play with the computer

The first opponent that is not a person. It arrived with exactly the same
shape as a new kind would — one strategy module, one registry line — plus the
one thing no human game ever needed: a seat that moves itself.

- **The computer is a real user row, not a pseudo-seat.** It has a FIXED id
  (`BOT_USER_ID` in `lib/games/bot.ts`), a username (`matchat-computer`) and an
  email, and it is provisioned by migration `0041` — a guarded INSERT, because
  a human who registers the name first wins the name, and the on-demand
  `ensureComputerUser` in the queries layer retries with a suffixed name rather
  than failing the deploy. Every existing path — foreign keys, the name-joining
  reads, the hub lists, the DM machinery — works with it as if it were a person,
  and no route, schema or card code learns a special case. It never signs in,
  never holds a session, and can therefore never be a CALLER of a route: it only
  ever appears as the opponent.
- **The four tiers are vocabulary, not logic.** `easy`, `medium`, `hard` and
  `impossible` live in `BOT_MODES` (with a label and a one-line blurb each, which
  is the one place their words exist) and are stored in a new `games.ai_mode`
  text column (migration `0041`) — null for every human game. The challenge
  schema's `aiMode` enum is derived from that array, so adding a tier is a new
  entry here plus a new profile in the engine's bot module; nothing enumerates
  them twice.
- **A kind gains a computer by one registry line.** `lib/games/ai.ts` is the
  games half of the engine registry: `ENGINES` answers "what are the rules of
  kind X", and `BOTS` answers "can a computer play kind X, and how". Today it
  holds exactly one entry — chess → `chessBot`. A kind missing from the map
  simply has no "vs Computer" button: `hasBot(kind)` is the client's only
  question and `botFor(kind)` the server's, and neither touches any other
  surface.
- **The bot's moves are the server's.** `playBotGame` in `lib/games/queries.ts`
  is the ONE place the computer consents and plays. It consents by accepting an
  `invited` bot game with the accept's exact CAS (the bot is always willing —
  its consent is the deployment, not a person), and it plays any turn that lands
  on it with ONE conditional UPDATE per move carrying the move path's exact
  WHERE clause (`id` + `move_count` + `status='active'` + `turn_user_id=bot`).
  Zero rows means the position moved under it — a race, or a human move that
  ended the game mid-flight — and the answer is to stop and let the read path
  report the truth, never to keep writing.
- **The reply arrives in the same response.** A human move that leaves the bot
  to move is answered before the response goes out: `applyGameMove` calls
  `playBotGame` on the row it just wrote, and the returned view is already past
  the bot's reply. A fresh challenge the bot opens is played in the challenge
  request itself. That is what keeps the No-Polling Rule intact — the client
  never paints a "the bot is thinking" state that a second poll would have to
  reconcile, and the bot can never sit on turn while a human waits.
- **The client can forge the difficulty; it cannot forge the game.** `aiMode`
  in a challenge body is honored ONLY when the opponent is the bot — a forged
  tier in a human challenge is dropped to null, and a bot challenge without a
  tier (or on a kind with no registered strategy) is refused with `no-bot` →
  400 before any row is written. A rematch of a bot game inherits `ai_mode`
  from the finished row, never from the request — "Play again" re-plays the
  same difficulty the player chose, with the seats rotated and the opener's
  first move already in the response.
- **The strategy is a pure function, so it is a replay.** `chessBot.chooseMove`
  maps (position, seat, tier) → move with no wall clock and no Math.random: the
  "personality" is a mulberry32 stream seeded from the position's own key
  (board + turn + rights + en-passant) salted by the mode, so the same position
  at the same tier is always the same move, and a game can be re-derived.
  Legality is still the engine's — every move is passed through `applyMove` on
  the server and refused loudly if it ever disagrees — so a search bug degrades
  strength, never correctness. The tiers are budgets: Easy samples legal moves
  from the seeded stream (it blunders, freely and reproducibly); Medium, Hard
  and Impossible are negamax searches of increasing node caps and depth
  (2 500/14 000/40 000 nodes, depth 6/7/8, quiescence from Hard up), which is
  why all three see a mate-in-one and only the top two are worth beating.

On the client the computer wears three faces: the hub's New-game sheet shows a
"Play with the computer" block — the four tiers as a 2×2 grid — for any kind
`hasBot(kind)`; the chat's game sheet, when its peer IS the bot, trades the
invite language for a difficulty choice (the tiers as rows under the kind); and
the board's header carries the chosen tier as a chip beside the versus line for
the life of the game, while a hub row names it after the opponent ("vs Computer
· Hard"). None of the three sends a move: they only ever send the difficulty,
and the server does the rest. §63 in the verify harness pins the fixed row,
the single-response consent-and-reply, every forgery above, and a whole
bot-vs-bot game of legal plies; §70 in the UI harness pins the four rendered
tiers, the tier the tap actually posts, and the chip the board wears.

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

Blocking prevents **new challenges and rematches** in both directions (the two
verdicts stay distinguishable, like `POST /api/chats`) and deliberately does
nothing to games already in flight — a block is not a pause button on someone
else's finished record. A rematch is gated because it is a challenge under
another name: it writes a card into the DM and pushes to the other phone,
which is the ping the block exists to stop, so it goes through the same
`mayPostInChat` gate every other message-creating route uses.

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
| `POST /api/games/[id]/move` | Body IS the raw move (`{cell:4}`, `{column:3}`); the engine's schema validates | `gameMove` 60/min |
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
Connect 4 arrived in exactly four touches, and chess — an engine an order of
magnitude larger than the other four put together — and UNO, with a deck, two
variants and three secrets to keep, arrived in the same four:

1. One literal in `GameKind` (`lib/games/types.ts`).
2. One engine module beside `tictactoe.ts` and `connect4.ts` —
   `initialState`, strict `moveSchema`, pure `applyMove`, `maxStateBytes`, plus
   three OPTIONAL declarations that keep kind knowledge out of the queries
   layer:
   - `seats` — how many chairs the game fills (2 by default; a number for a
     fixed table, `{ min, max }` for a host-sized one). This is what a
     challenge counts opponents against and what a view hydrates players for.
   - `redact(state, viewer)` — shape the stored state for one viewer. Only
     hidden-information kinds have one; the queries layer calls it instead of
     naming a kind to blank a field.
   - `sideOf(state, seat)` — which side a seat plays for, for the games where
     seats share one (Hokm's partnerships). Infrastructure needs it for exactly
     one question: when somebody concedes a team game, who won?
   - `configSchema` — the strict wire schema for the host's settings (map,
     mode, house rules), validated at challenge time beside `moveSchema`'s
     moves; the parsed value lands on the row's `config` column and rematch
     inherits it. An engine without one has no settings, and config sent to it
     is refused.
   - `concede(state, seat)` — concede as the KIND understands it, for games
     where a seat's exit should not end the table. Absent = the 2-side default
     resign.
   `initialState(seed?)` takes an optional seed for the kinds that deal: the
   server passes none, the engine mints one and KEEPS IT IN THE STATE, which is
   what makes `moves` replayable over a deal nobody can re-derive.
3. One line in `ENGINES`.
4. One board component, plus one branch in `components/games/GameBoard.tsx` —
   the single dispatcher, and the only file that names either board. (The card
   in the thread and the sheet in the hub are two windows on one session, so
   they render through it rather than each keeping a branch honest.)

UNO was the same four touches a seventh time — two registry lines (`uno` and
`uno2`), one engine module, one board — and the first kind where the optional
`seats` declaration changed a surface: it is what keeps a four-chair table off
the one-opponent chat sheet.

An unregistered kind resolves to `null`, never a throw: a retired game must
not 500 someone's history page — its cards keep rendering from their metadata
snapshot. Contract constants live in `lib/games/types.ts`; the wire enum is
derived from the live registry, so schema and code cannot drift.

## Where games are — and are not

Direct chats only. A challenge anchors a session to a conversation: groups,
channels and secret chats get no attach-menu entry and the server refuses the
challenge sent at one (a menu item that always fails is worse than an absent
one — the poll rule). The attach sheet further lists only the kinds that seat
two, because a direct chat can name exactly one opponent; a kind that seats four
is started from the hub's New-game sheet, and the challenge provisions the group
chat its table needs. The approved roadmap is Tic-Tac-Toe ✅ → Connect 4 ✅ →
8-Ball Pool ✅ → Hokm ✅ (four-player and two-player) → Chess ✅ → UNO ✅
(four-player and two-player) → Backgammon ✅.
A game qualifies
if it fits the one-mutation-per-move model with no per-frame server traffic;
see [`POOL_FEASIBILITY.md`](POOL_FEASIBILITY.md) for the worked example.

## Demo and verification

Demo mode seeds nine games, covering every card state and every board shape
the UI has to survive: a pending tic-tac-toe invite (Mira → you,
Accept/Decline live in her chat), a live Connect 4 where it is your drop
(Theo, in his chat — the board is playable the moment the demo boots), a live
8-ball game where it is your shot (Lina, in her chat — groups already assigned,
you on stripes, three of them down), a live chess game five plies into the
Italian Game with you to move (Nora, in her chat — you hold seat 1, so that
board ships the FLIPPED orientation too), a finished tic-tac-toe (you beat
Kenji on the diagonal, "Play again" waiting), a hokm duel opening on the draw,
and a four-player UNO table in the group chat a four-chair challenge would have
provisioned — seven moves in, eight cards on the pile, your turn, three
opponents, and every other hand redacted to a count — the same card game as a
DUEL in Mira's chat (five cards played, your move, one opponent and one hand
you cannot see), because UNO ships twice and the demo should show both — and a
backgammon game
twenty-eight moves into a race with you on the BAR and the dice saying 4 and 3,
so the one rule nothing else in the library has (a checker that can only come
back in through the opponent's home board) is on screen the moment the demo
boots. Every move in all nine is played through the real engines at seed time,
so demo states are byte-identical to live ones — and an illegal seed move throws at boot rather than rendering a
table that could never have existed.

The harness pins the contract in §50–§59 of `npm run verify`: routes exist and
enforce their buckets (§50), membership-is-authorization and one-shot consent
(§51), engine judgment + CAS serialization under a real race (§52), resign and
seat-swapped rematch (§53), engine determinism and registry behavior (§54),
hub ordering, records, sweep and the realtime pins (§55). §56 replays the
whole Connect 4 story through those same five query functions — every win
direction, the draw, a full column, a forged landing row, the CAS race, the
rematch seat swap, the hub and the record — and then reads the tree to prove
the infrastructure never learned the kind: no `/api/connect4`, no kind named
under `app/api/games/**`, no `game_moves` table in `information_schema`, no
interval or `refetchInterval` in the Games surfaces. `npm run verify:ui` pins
the board itself in §60: the 42 cells and their aria, the no-flip floor, the
seven column hit targets, which ones refuse to be pressed, and the in-flight
disc painted by the engine's own gravity. §61 renders the real chat card
against a Connect 4 session at every age — invited, live, won, resigned, drawn,
declined, expired, abandoned — because the card is one component over one
session, and what breaks there is never the board. §62 is the two-client story:
a stale move, the conflict the server answers with, and the frame that heals
the losing board without a reload. §63 holds the product surface — the hub's
empty, loading and failed states, a focus ring a keyboard player can see on
either board, and a refused move reported as news rather than as an error.
§58 is the pool contract: the physics is deterministic, its streaming player
lands where the one-shot sim lands, and english replays deterministically;
the wire schema refuses a smuggled winner; the engine owns whose turn it is;
and the two sizes of ball-in-hand,
the four-rail break, the kitchen breach and the spotted 8 are each pinned by a
shot that produces them. §59 is the chess contract: the published move counts,
deterministic replay, mate and all four draws, castling rights and the checks a
king may not cross, en passant and the square that must NOT be published,
promotion's four moves to one square, a strict schema that cannot smuggle a
winner, seven hostile envelopes each refused rather than thrown, and then the
same challenge → accept → move → resign → rematch doors with a real row behind
them. §65 pins the board: 64 squares named by coordinate, the ONE flip (paint
moves, aria does not), the ten pieces that may move, the two squares the engine
lists for a picked-up pawn, a keyboard that can play, the promotion picker, and
a finished board that names its verdict. §61 is the UNO contract: the 108 cards counted card by card, the deal and
every starter effect, colour/number matching, the Wild Draw Four's gate, the
draw-then-play-or-pass cycle, Skip and Reverse in both seat counts, the scoring
a forced draw lands in, the stuck table's exit, sixty deterministic playouts
replayed byte-for-byte, eight hostile envelopes refused rather than thrown, and
then the real path — two players' views of one row, each holding their own cards
and an empty array where the other's were, the four-chair challenge that refuses
a DM, and the group chat it provisions. §67 pins the board: the table turning
with its viewer, card backs and counts for everybody else, the draw pile as a
number, hints produced by the engine's own `unoMayPlay`, the Wild's colour
picker (and the opening Wild's own call), the arrow a Reverse flips, the
verdict, and the request body a move really sends. §62 is the backgammon
contract: the published opening mirrored across one signed array, a seeded roll
(and a double landing in one throw in six), entry from the bar in the
OPPONENT's home board, blocked points and hits, all three bearing-off rules, the
dice-usage clauses — including the position a playout really reached, where
playing the 2 strands the 1 and the server refuses it — the pass and the twelve
that draw a deadlocked table, gammon and backgammon scoring, thirty playouts
replayed byte-for-byte, a strict schema that cannot smuggle a destination,
eight hostile envelopes refused rather than thrown, the seed redacted and
nothing else, and then the real doors: challenge, accept (with the opening dice
already thrown), move, the CAS race, resign, rematch. §68 pins the table: the
board turning with its viewer point by point, the bar and both trays, targets
that are exactly `backgammonLegalMoves`, the higher-die clause drawn rather
than explained, the overshoot drawn only from the highest point, the pass
button, the verdict from both seats, and the request bodies a move and a pass
really send. §64 pins the table: the tray counts its balls, every
phase says which one it is, the status strip precedes the felt in the DOM, the
table wrapper holds no overlay of its own, the win does not dim the winning
position, and the phone controls — fullscreen, sound, a 32px power slider, a
cue-ball english picker, two-player HUD, two 44px aim nudges and a 44px Shoot — are all present.
