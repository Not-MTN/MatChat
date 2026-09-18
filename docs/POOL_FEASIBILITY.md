# Phase 6 — 8-Ball Pool Architecture & Physics Feasibility Report

## Verdict

**Feasible with existing architecture.**

A server-authoritative 1v1 8-ball pool game fits the current MatChat Games design without requiring new tables, new realtime streams, polling, or any architectural change beyond what adding any new game kind already requires. The No-Polling Rule (docs/GAMES.md) is preserved: the game produces **one mutation per shot**, not per physics frame. The server runs a deterministic rigid-body simulation inside `applyMove` and stores only the resulting static position; the client animates the shot locally for feel and snaps to the authoritative final state when the SSE frame arrives.

A custom deterministic physics engine is achievable in ~500–800 lines of TypeScript with no third-party dependency. Physics work per shot is bounded (~20–40 ms on a cold Vercel Node runtime in my scratch benchmark, well under the 60 s function ceiling and well inside the existing request budget). A worst-case 8-ball state is approximately 5 KB of JSON, comfortably inside a jsonb column and well within a 16 KB per-engine ceiling.

The existing docs/GAMES.md line *"Physics or per-second games (Pool): the No-Polling Rule rules them out"* was written under an implicit assumption that physics games require per-frame server traffic. With a one-mutation-per-shot design they do not.

---

## Baseline verification

All gates passed on this checkout (branch `arena/01a0b403-matchat`, HEAD `562fbaf`):

| Command | Result |
|---|---|
| `npm run verify` | ✅ 2391 checks passed (including all games contract pins §50–§57, determinism §54, infrastructure-kind-agnostic §56) |
| `npm run verify:ui` | ✅ 1031 UI checks passed (§60–§63) |
| `npm run typecheck` | ✅ clean |
| `npm run lint` | ✅ clean |
| `npm run build` | ✅ built 117 routes (107 API), BUILD_ID UilyhVaTF8ohy9N8EgGxc |

No production files were modified during this phase. No dependencies were installed, no migrations written, no routes added. A one-off scratch physics benchmark was written to `/tmp/physics-test.mjs`, executed, and removed — it produced the numbers cited below and is not committed.

---

## Proposed 8-ball rules (MVP)

The MVP ruleset follows standard American-style 8-ball with deliberate simplifications. Every simplification is called out.

### Setup
- **Table:** 6 pockets (4 corners, 2 sides). Standard dimensions are abstract coordinates (see Physics design).
- **Balls:** Cue ball (0) + 1–7 solids, 8 (black), 9–15 stripes. Cue ball starts on the head spot; object balls are racked in a triangle with the apex on the foot spot and the 8-ball in the center of the third row. Solids/stripes are mixed per the standard rack (no pattern memory required beyond what the engine tracks).
- **Break:** Seat 0 (challenger, as in every other MatChat game) breaks. A break must be a legal hit (cue ball must strike a rack ball first); the result is resolved by physics.

### Turn flow
1. **Open table** (no solids/stripes assigned yet): player must hit an object ball first; whichever group (solid or stripe) is first legally pocketed assigns groups. The 8-ball does not assign a group. If no ball is legally pocketed (or a foul occurs), the table stays open and turns change.
2. **Assigned table:** player's group must be struck first; pocketing one of *their own* balls legally continues their turn; no ball pocketed or a foul ends it.
3. **After clearing their group** the player shoots at the 8-ball. Pocketing the 8-ball on a legal called shot wins; pocketing it early (before clearing one's group), on an illegal hit, or pocketing the cue ball (scratch) on the same shot as pocketing the 8 loses.

### Simplifications for MVP (documented deviations from full BCA/WPA)
- **No "call shot" / "call pocket" for non-8 shots.** Any legally pocketed ball of the player's group counts. The 8-ball shot requires calling a pocket; MVP presents a pocket chooser when the player is on the 8. *Simplification rationale*: call-shot on every ball is a UX burden on mobile and adds no strategic depth for a casual game.
- **No spin (english/draw/follow).** Fixed friction deceleration only. *Rationale:* spin adds two dimensions to the input (vertical + horizontal offset), significantly complicates the physics (Magnus effect, surface interaction, ball spin state), and is not essential for a fun casual game. It can be added later without a state migration (extra `spinX, spinY` fields on the shot default to 0).
- **No jump shots, no massé.** Cue ball can only leave the table by scratching in a pocket.
- **No three-foul rule.** Consecutive fouls beyond the current shot's penalty are not tracked in MVP (reduces state and removes a subtle rule).
- **No ball-in-hand after break on a scratch except behind the head string?** Simplified: **any foul gives ball-in-hand anywhere on the table**, including after the break. This is the "bar pool" rule and is simpler to explain and to implement (no head-string geometry needed for placement gating).
- **No push-out after break.**
- **No rerack / stalemate detection in MVP.** The physics hard cap (see below) guarantees termination; a state where nothing can be pocketed simply ends when a player fails to pocket and turns change.

### Fouls (all give opponent ball-in-hand anywhere)
- Cue ball scratched (pocketed)
- Cue ball did not contact a legal object ball first (no hit, or wrong group first once groups are assigned; on open table the first hit must be any object ball that is not the 8 unless the player is shooting at the 8)
- No ball hit a cushion AND no ball was pocketed after the first contact (the "no rail" rule)
- Cue ball first hit the 8-ball when player is not on the 8
- Player shot at (pocketed) an opponent's ball first
- 8-ball pocketed before player's own group is cleared (immediate loss)
- 8-ball scratched on the final shot (immediate loss)
- Cue ball didn't move (zero power shot) — rejected at validation before simulation

### Ball-in-hand
When a foul gives ball-in-hand, the opponent places the cue ball anywhere within the table interior (excluding inside the pocket radius) for their next shot. This is represented by the move including `cueBallX, cueBallY` on the very next shot from the fouled player's opponent. The server validates that the position is in-bounds, not inside a pocket, and not overlapping another ball.

### Resign / rematch / lifecycle
- Resign: same as TTT/Connect4 — immediate loss, reason `"resign"`, no engine work.
- Rematch: seats swap, standard flow.
- Abandonment / expiry: reuses the existing 30-day stale window and 7-day invite TTL unchanged.
- Declined / expired / abandoned: identical to existing lifecycle.

### Winning / losing
- Pocketing the 8-ball on a legal shot (after clearing one's group, no scratch) → winner = current player, reason `"eight"`
- Pocketing the 8-ball illegally, scratching on the 8, or pocketing the 8 before clearing one's group → winner = opponent, reason `"eight-foul"`
- Resign → winner = other seat, reason `"resign"`
- No draw condition in pool (a game always ends by one of the above; in principle two players can stall but the 30-day abandonment retires those and there is no draw to declare).

---

## Physics design

### Coordinate system
- All physics uses a fixed abstract table: width `W = 2000`, height `H = 1000` units (chosen to be integer-friendly; represents a real table roughly 2:1). Units translate to display via CSS scaling.
- Ball radius `R = 28` (scaled so a ball diameter ≈ 56/2000 ≈ 2.8% of table width).
- Pocket radius `PR = 52` (slightly larger than a ball, makes pockets catch cleanly and gives a little forgiveness — casual game feel).
- Corner pockets at `(PR, PR)`, `(W-PR, PR)`, `(PR, H-PR)`, `(W-PR, H-PR)`; side pockets at `(W/2, PR)`, `(W/2, H-PR)`.
- Cushions at `x=R`, `x=W-R`, `y=R`, `y=H-R`.

Using integer-friendly units reduces the risk of cross-runtime rounding drift (see Determinism below).

### State representation (physics layer)
```ts
interface PhysicsBall {
  id: 0..15;      // 0=cue, 1..7 solids, 8=eight, 9..15 stripes
  x: number;      // table units
  y: number;
  vx: number;     // table units per second
  vy: number;
  pocketed: boolean;
}
```
During simulation, pocketed balls are removed from collision checks (marked with `pocketed=true` and zeroed velocity). They do not interact with other balls or cushions.

### Shot representation
```ts
interface PoolMove {
  angle: number;       // radians, [-2π, 2π] (normalized by server)
  power: number;       // [0, 1] — fraction of MAX_POWER (MAX_POWER = 1800 units/s ≈ 4m/s-ish in abstract units)
  // ONLY present when state.ballInHand === true and this is the ball-in-hand player:
  cueBallX?: number;   // [R, W-R], in-bounds
  cueBallY?: number;   // [R, H-R], in-bounds
}
```
- `angle` is the cue direction (the direction the cue ball is pushed). Quantized on the server to 1/1000 of a radian (~0.06°) to eliminate last-bit float weirdness from client pointer math.
- `power` is normalized 0..1; `power=0` is rejected as a no-op; `power=1` maps to a fixed maximum velocity chosen so a max-power shot has a travel distance (before coming to rest) shorter than the table diagonal — guarantees no pathological "balls never stop" from overdriving friction.
- `cueBallX, cueBallY` are only allowed when the state indicates the player has ball-in-hand; otherwise they are rejected by the strict zod schema. The server clamps and validates position.
- Spin is **excluded from MVP**; fields are not present. Adding spin later adds two optional numbers defaulting to 0.

The client specifies **only** how they hit the cue ball. It never specifies:
- final ball positions
- which balls are pocketed
- velocity of any ball
- winner or turn
- rule state (solids/stripes assignment, fouls)

All of these are computed from `(state, move)` by the server.

### Forces and friction
- Simple Coulomb-like rolling friction model: velocity decays exponentially via `v *= exp(-MU * dt)` each substep, with `MU = 0.75` chosen so that a max-power shot stops in roughly 3–4 seconds of simulation.
- No separate spin state in MVP; rolling/sliding distinction is ignored.
- When velocity magnitude falls below `REST_VEL = 0.5` (units/s), the ball is clamped to `(0,0)` and stops — prevents numerical jitter at rest.

### Collision model
**Ball-ball (circular elastic collision, equal mass):**
- Detect when distance between centers `< 2R`.
- Resolve positional overlap by pushing the two balls apart symmetrically along the collision normal.
- Apply elastic collision impulse with restitution `e = 0.95`.
  - Relative velocity along normal `vn = (vB - vA) · n`
  - If `vn < 0` (approaching), apply impulse `vn * e` along normal: swap normal components, scale by restitution.

**Ball-cushion:**
- Reflect the velocity component perpendicular to the rail, multiplied by cushion restitution `e_c = 0.8`.
- Resolve overlap by clamping position to `[R, W-R]` x `[R, H-R]`.

**Pocket detection:**
- After each substep, any ball whose center is within `PR = 52` units of a pocket center is marked `pocketed` and velocity zeroed. This is checked once per substep — because the substep is small (dt = 1/240s and max velocity is bounded), a ball cannot teleport through a pocket in one substep (max travel per substep at MAX_POWER is 1800/240 = 7.5 units, well within the pocket radius).
- A ball entering a pocket during a substep is removed before the next substep so it cannot collide with other balls while "in" the pocket.

### Substep loop (fixed timestep)
- Fixed `dt = 1/240` seconds (240 Hz). Small enough that two balls cannot tunnel past each other at max velocity: max travel per step ≈ 7.5 units, ball radius 28, so the center-to-center distance closes by at most 15 units per step; detection threshold 56 = 2R, so no tunneling.
- Steps proceed as:
  1. Integrate positions by `v * dt`.
  2. Apply friction decay; rest check.
  3. Cushion resolution.
  4. Ball-ball resolution (iterate pairs with deterministic ordering: ascending ball id).
  5. Pocket check.
- Single-pass ball-ball resolution is sufficient at 240 Hz. For pathological near-simultaneous clusters (breaks), after 2–3 steps successive overlaps resolve. A hard iteration cap of **3 ball-ball passes per substep** prevents infinite resolution loops from pathological geometry.

### Deterministic ordering
- All ball arrays are iterated in ascending `id` order (fixed at game creation).
- Pair iteration is `for i from 0 to 15: for j from i+1 to 15`, always.
- Pockets are iterated in a fixed array `[TL, TR, ML, MR, BL, BR]` (top-left, top-right, middle-left, middle-right, bottom-left, bottom-right).
- No sorting or set-iteration is used at runtime.

### Stopping condition
- A substep ends when **all non-pocketed balls have velocity (0,0)** (i.e., all are below `REST_VEL` and were clamped).
- **Hard cap: 2880 substeps** (12 seconds of simulated time at 240 Hz). This is the safety bound for pathological inputs. After 2880 steps, any ball with `|v| < 10` units/s is clamped to rest; this guarantees termination even if friction/restitution parameters misbehave under some edge geometry.

### Maximum simulation work
- 2880 substeps × (n(n-1)/2) ball pairs × fixed arithmetic: worst case ≈ 2880 × 120 pairs × ~25 arithmetic ops ≈ 8.6M simple ops.
- Node.js scratch benchmark (naive single-pass implementation, no optimization): **~19 ms per break shot (average), ~32 ms worst case at the cap**, measured on a sandbox CPU.
- Vercel Node.js runtimes on Hobby have a 60-second execution cap and typical cold-start warm CPU; a safety margin of >1000× against the budget exists. A single shot will not approach function timeouts.

### Edge cases handled
- **Touching balls at start:** Positions are placed with ≥ 2R + 0.1 unit separation at rack time; if a state loads with balls that overlap (corruption), overlap resolution pushes them apart on the first step without exploding.
- **Balls resting on a rail:** Position clamping + velocity reflection means they stay inbounds; friction will bring them to rest against the rail naturally.
- **Near-simultaneous collisions:** Fixed dt + single-pass resolution converges within a few substeps; convergence is bounded by the step cap.
- **Cue ball scratch:** Detected by pocket check same as other balls; rules layer converts this to a foul.
- **Multiple balls pocketed in one shot:** All are collected in a set during the simulation; the rules layer evaluates solids/stripes/8/foul from that list in one pass.
- **Break shots:** Handled by the same code path — nothing special.
- **Very small velocities:** Clamped at REST_VEL to prevent drift / jitter.
- **Numerical jitter:** Epsilon of 0.001 used in overlap checks; velocities snap to exact zero below REST_VEL.
- **Pathological repeated collisions:** The 2880-substep hard cap is a deterministic upper bound; the sub-loop collision pass cap (3 iterations per substep) prevents within-step infinite loops.

### Numeric tolerances
- `REST_VEL = 0.5` (units/s)
- `EPSILON = 1e-6` (for comparing positions to avoid `NaN` from zero-distance divisions)
- Pocket detection radius `PR = 52` (roughly 1.86× ball radius; gives a "drop-in" feel)
- All arithmetic uses standard JavaScript `number` (IEEE 754 double-precision).

---

## Determinism

### The problem
"JavaScript numbers are IEEE 754 doubles" does **not** guarantee that V8 (Node/server), SpiderMonkey (Firefox), and JavaScriptCore (Safari) will produce bit-identical results for a long sequence of floating-point operations. ES2015+ specifies `+`, `-`, `*`, `/`, `Math.sqrt`, and `Math.hypot` to use IEEE 754 semantics with a recommended (but not strictly mandated) rounding mode, and trigonometric functions (`Math.sin`, `Math.cos`) have always been implementation-defined in their last-bit precision. Different JITs may also reorder associative floating-point operations (e.g. `a+b+c` may be evaluated `(a+b)+c` or `a+(b+c)`) because floating-point addition is not associative.

Two risks:
1. The client runs the same simulation for optimistic animation and gets a trajectory that diverges from the server by enough that the animation shows ball A going in pocket X while the server says ball A bounced off.
2. The client's "which balls were pocketed" prediction diverges from the server.

### Recommended approach: **server-authoritative outcome + client animation from the shot record**

Do not rely on client/server bit-identical physics. Instead:

1. **The server is the only authority.** When the player hits "Shoot", the client sends the `PoolMove` (angle, power, cueBallX/Y if ball-in-hand). The server runs the simulation, evaluates the rules, and returns the full resulting state (final positions of all balls, list of pocketed balls this shot, foul, next turn, result).

2. **The client does two things for animation, not for authority:**
   - **Pre-shot optimism (aim line):** purely geometric raycast from the cue ball along the aim direction — no ball-ball scattering needed, just a guideline. This is computed from static state and never disagrees with anything because it doesn't predict collisions.
   - **Post-shot animation:** After receiving the server's authoritative response, the client re-runs the same physics **from the same inputs** to produce a trajectory for animation. The client simulation is used *only* for drawing motion over ~3–5 seconds; it does not update game state, does not decide fouls, does not decide turns, and does not decide the winner.
   - **Animation-to-authority snap:** If the client's simulation ends with all balls at rest and matches the server's final positions (within a tolerance ~1 unit), the animation ends naturally. If they diverge (which is rare in practice but we design for), the client snaps to the server's final positions at the end of the animation window (or immediately if the mismatch is large). The user sees the balls come to rest where the server says they are — exactly the same way Connect4's in-flight disc is a guess that resolves to the server's landing row.

3. **Why this is safe:**
   - The game state displayed at rest is **always** the server state, exactly like TTT/Connect4.
   - Animation frames never generate requests, never generate SSE frames, never change state. They are purely decorative motion between two static authoritative snapshots.
   - Divergence during animation is visually acceptable (the user is watching balls roll, not reading a turn indicator) because at the end of the shot the true position snaps in. This is no worse than streaming video with a slightly wrong predicted frame — it converges.
   - The No-Polling Rule is preserved: exactly one request and one SSE invalidation per shot, same as TTT.

4. **Shot replay for the opponent:** When the opponent receives the SSE frame and refetches, the returned view can (optionally) include the shot parameters (`angle`, `power`) of the just-completed shot. The opponent's client can then run the same physics to replay the shot animation, then show the final position. If this replay diverges, same snap-to-final behavior.

5. **Defense-in-depth determinism within the server:** The server's physics is pure and run once per shot, producing a single output. The same inputs always produce the same output on the same Node binary — which is all the server needs. The state stored in `games.state` is the *post-simulation* state, not the inputs; replaying from the stored state resumes from a known position without depending on re-simulating the previous shot.

6. **Input quantization:** `angle` and `power` are quantized (rounded) on the server to fixed precision before simulation, so two float-noise-different copies of "the same" shot produce identical simulation on the server. Recommended quantization:
   - `angle`: rounded to multiples of `1/1024` radian (~0.06°), then wrapped to `[0, 2π)`.
   - `power`: rounded to multiples of `1/256` (8 bits of resolution — plenty for a power slider).
   - `cueBallX, cueBallY`: rounded to integer table units.

7. **Avoiding non-deterministic JS features:** The engine avoids `Math.random()` during simulation, avoids `for...in`/`Object.keys()` iteration on arrays (iteration order is insertion order for arrays but not guaranteed for numeric keys across engines — we use indexed `for` loops), avoids any `sort()` without a comparator, and avoids trig functions except for converting the incoming `angle` to a unit vector (which happens once per shot, before any loop; a 1-ulp error in `Math.cos` at the shot's start is harmless because it is one value used consistently for both integration and for collision geometry within that server run).

This approach is *strictly safer* than trying to guarantee bit-identical determinism across V8/JSC/SpiderMonkey, which would be a research project of its own. The cost is an imperceptible snap-to-final in the rare case of divergence, which is the same design contract that existing TTT/Connect4 optimism already uses.

---

## State representation (game state / JSONB)

```ts
interface EightBallState extends StateEnvelope {
  v: number;
  turn: Seat;
  /** Balls id 0..15 */
  balls: Array<{
    id: number;
    x: number;    // table units, integer-rounded after simulation
    y: number;
    p: 0 | 1;     // pocketed
  }>;
  /** null while table is open; else 0 (solids 1-7) or 1 (stripes 9-15) per seat */
  groups: null | { solids: Seat; stripes: Seat };
  /** Whether the next shot is the break */
  isBreak: boolean;
  /** Ball-in-hand for the current player */
  ballInHand: boolean;
  /** If the last shot was a foul, reason string for display */
  lastFoul: string | null;
  /** Append-only shot log for replay/animation. Bounded per game (max ~40 shots). */
  shots: Array<{
    a: number;   // quantized angle
    pw: number;  // quantized power
    cx?: number; // cue ball placement (if ball-in-hand)
    cy?: number;
    pk: number[]; // ids of pocketed balls (for UI flash on replay)
  }>;
  result: GameResultPayload | null;
}
```

### State size estimate

Using a 2000×1000 unit table with integer-rounded coordinates after simulation:

| Component | Bytes |
|---|---|
| Envelope + turn + flags (`v`, `turn`, `isBreak`, `ballInHand`, `lastFoul`, `groups`) | ~100 |
| 16 balls (each `{id,x,y,p}`) | ~400 |
| Shot record (one entry) | ~50 (angle, power, pocketed list ~10 bytes average) |
| Full game shot history (≤ 40 shots in typical game, ≤ 80 worst case) | ~4000 max |
| Result (when finished) | ~80 |
| **Total mid-game** | **~700 bytes** |
| **Total worst-case (long game, many shots)** | **~5 KB** |

Benchmark from scratch sim (with 60 shot entries and all balls pocketed): **5174 bytes**.

Setting `maxStateBytes = 16384` (16 KB) gives a 3× safety margin over worst case, and is still tiny compared to Neon's jsonb toast threshold and well below Vercel Hobby function response size limits. The existing TTT/Connect4 use 2048 bytes — raising to 16384 for pool is kind-specific (lives in the engine) and does not affect other kinds.

**No `game_moves` table is required.** The shot history lives inside `state.shots`, exactly mirroring TTT's `moves` and C4's `moves` arrays. The schema comment that anticipates "chess will need it there anyway for repetition rules, worst case ~15 KB a game" already budgets for this.

---

## Cost (SQL + CPU per shot)

The hot path for a pool move is **identical to TTT/Connect4** in SQL shape:

1. `loadGameContext` — one joined select (games ⋈ game_players × 2 ⋈ users × 2)
2. `applyLazyExpiry` — 0 or 1 CAS update (same as today; almost never fires in active play)
3. `engine.moveSchema.safeParse` — cheap zod validation (< 1 ms)
4. `engine.applyMove`:
   - Deserialize `state` from wire (already loaded)
   - Validate the move: ball-in-hand placement, angle/power range
   - Place cue ball at `(cueBallX, cueBallY)` if ball-in-hand
   - Apply impulse to cue ball from `(angle, power)`
   - Run fixed-substep physics loop (**~20 ms average, ~35 ms hard cap** per scratch benchmark)
   - Evaluate rules (pocketed list → foul? group assignment? win/loss? turn change? ball-in-hand?)
   - Build next state object
   - `JSON.stringify` and size check (< 1 ms, ~5 KB)
5. CAS UPDATE games SET state, move_count, turn_user_id, winner_user_id, status — one conditional update
6. `hydrateGameView` — one select (re-read the updated row) + optional rematch lookup (only for finished games)
7. `notifyGame` → `recordChatEvent` (one insert into `chat_events`) + in-process publish
8. SSE frame delivered to opponent; opponent refetches GET /api/games/[id] (one read)

**Total SQL statements per shot:** 4–6 (same as TTT/Connect4: context join, [lazy expiry], CAS update, event insert, view hydrate).
**Total CPU per shot:** ~25–45 ms (physics dominates; DB calls are sub-ms with Neon HTTP driver warm).
**Payload size in:** ~80 bytes JSON (`{angle, power}` or `{angle, power, cueBallX, cueBallY}`).
**Payload size out:** ~5 KB JSON (the game view; the board component uses the state inside it).
**Expected shots per game:** 20–60 (typical 8-ball game length).
**Worst-case game length:** bounded by max shot count; a pathological game where players never pocket a ball simply ends when one player wins by 8-ball foul or resignation, same as today.
**Storage growth:** ~5 KB per completed game. 1000 pool games ≈ 5 MB, well within Neon Free's 500 MB storage.
**Realtime traffic:** one SSE frame per shot (carrying only `{type:"game", chatId, gameId}` — ~100 bytes on the wire), plus one GET refetch from the opponent. No frames per physics step.

This fits comfortably within:
- **Vercel Hobby:** 10s function timeout (we use <100ms), 100 GB-hr/month function execution, 6 MB response size limit.
- **Neon Free:** 100 CU-hours/month compute, 500 MB storage, 5 GB/month egress. At ~50 ms CPU per shot, 10,000 pool games of 40 shots each = 20,000 seconds ≈ 5.5 CU-hours. Egress per shot ~5 KB; 400k shots ≈ 2 GB.

---

## Security model (pool-specific attack surface)

Each threat and its mitigation:

| Threat | Mitigation |
|---|---|
| **Forged final ball positions / velocities / winner / pocket list** | The move schema has NO fields for these. The client sends only `{angle, power, cueBallX?, cueBallY?}`; everything else is derived by `applyMove`. Same contract as TTT (a client cannot send `{winner:me}`). |
| **Forged angle (huge, NaN, Infinity, negative, extra keys)** | `moveSchema` is strict (`z.strictObject`) and uses `z.number().finite()` with min/max bounds; `angle` is wrapped to `[0, 2π)` server-side; unknown keys are rejected by zod strict mode. |
| **Power out of range / negative / >1 / NaN** | `z.number().finite().min(0).max(1)`; power=0 is rejected as a no-op (does not advance state, returns `invalid-move`). |
| **Cue ball position outside table, inside a pocket, overlapping another ball, specified when not ball-in-hand** | `cueBallX`/`cueBallY` validated only when `state.ballInHand === true`; server clamps/checks bounds (R ≤ x ≤ W-R; R ≤ y ≤ H-R; distance to each pocket > PR; distance to every other non-pocketed ball ≥ 2R). Otherwise extra fields are rejected by strict schema. |
| **Malformed JSON / oversized body** | Handled by existing `readBody(req, z.unknown())` with Next.js 1 MB body cap. |
| **Replayed shot (same move after CAS has advanced)** | The existing CAS on `move_count` (and on `turn_user_id = caller` and `status='active'`) means a replayed request returns 0 rows from the UPDATE → 409. Same behavior as TTT/Connect4. |
| **Concurrent shots (two requests in flight)** | CAS serializes them — exactly one wins, the other gets 409. |
| **Wrong player / wrong turn** | The route checks `turnUserId === userId` and `mySeat === state.turn`; the engine also checks. Same as today. |
| **Shot on a finished / non-active game** | `status='active'` in CAS WHERE. |
| **CPU exhaustion via pathological physics** | Physics has a **hard 2880 substep cap** (~35 ms worst case in benchmark); after the cap any residual velocity below a threshold is zeroed. Even if an attacker scripted a shot that triggers the cap every time, they pay ~35 ms CPU per request — bounded by the rate limiter. Ball-ball collision resolution has a 3-iteration inner cap so a simultaneous multi-ball cluster cannot spin. No inputs from the client can increase per-step cost (the number of balls is fixed at 16). |
| **Very precise decimals (e.g. angle with 100 digits) to trigger float edge cases** | Server quantizes angle to 1/1024 radian and power to 1/256, so there is a finite input space (2π × 1024 × 256 ≈ 1.6M possible shots per ball-in-hand position, × ~3M positions ≈ large but each bounded to 35 ms). |
| **Ball-in-hand abuse (placing cue ball in a pocket, or clipping through another ball)** | Explicit position validation before simulation. |
| **State-growth attack (sending shots in a way that makes `state.shots` grow without bound)** | Shots only append on LEGAL moves that advance the game. A finished game cannot accept shots. Max shots in a normal game is < 80; the `maxStateBytes` ceiling (16 KB) is a hard refusal beyond that. Because balls get pocketed, each shot monotonically reduces the number of balls on the table; after 15 pocketings the 8-ball remains and the game ends. A pathological game where players scratch repeatedly cannot continue forever because scratches give ball-in-hand but still advance `moveCount`; the 30-day abandonment eventually retires the game. **Additional mitigation (Phase 8):** cap `shots` at 100 entries; if more occur (should never happen in a legal game but a bug could produce it), the server can either truncate old entries or refuse. This is a defense-in-depth check inside the engine's state size guard, not an architectural feature. |
| **Replaying an old shot from a finished game** | CAS on status='active' rejects. |
| **Duplicate send (double-tap)** | Same CAS; second gets 409. |

Rate-limit recommendation: the existing `gameMove` bucket is **60/minute**. For pool a human realistically shoots every 10–30 seconds (2–6 shots/minute), so 60/min is 10× faster than a human — already generous. However, because each pool shot uses ~10× more CPU than a TTT move (~25 ms vs <1 ms), consider a tighter **separate `poolMove` bucket at 30/minute** as defense-in-depth. This is *not* required for feasibility (60/min × 40 ms = 2.4 seconds of CPU per minute per attacker, which is still well within budget) but is recommended. Do not implement it in Phase 7; evaluate after real performance data. For the initial launch, reuse the existing `gameMove` bucket — the hard substep cap is a more important protection.

---

## Client architecture

### Aiming
- Aiming is entirely client-side, operating on the currently known authoritative static state.
- The player drags from the cue ball to set angle and power. A simple guideline ray is drawn from the cue ball in the aim direction, optionally with a first-contact prediction (ray-vs-circle intersection against the first ball hit, ray-vs-cushion for one bounce). This is cheap geometry (no physics simulation needed) and gives a credible aiming aid.
- Power is controlled by drag distance: long drag = more power, with a visible power meter.
- Ball-in-hand placement: when `state.ballInHand && view.yourSeat === view.turnSeat`, the client allows dragging the cue ball to a legal position (client shows valid region; server enforces on the shot). This happens before the aim/power drag.

### Firing
- Tap/shoot commits the shot. Client sends `POST /api/games/[id]/move` with `{angle, power}` (plus `cueBallX, cueBallY` if ball-in-hand).
- Client can optionally start a *local predicted animation* immediately for latency hiding (cue ball begins moving along the aim direction). When the server response arrives, the client switches to the authoritative animation. This is a polish step, not a correctness requirement.

### Receiving result
- Server response (or SSE-triggered refetch) delivers:
  - Final state (ball positions, pocketed flags, new turn, new groups, foul, ballInHand, result).
  - The just-appended entry in `state.shots` (angle, power, pocketed ball ids, cue ball placement).
- The client runs the same deterministic physics module locally against the pre-shot state and the shot parameters to produce a trajectory, and animates balls over ~2–4 seconds (wall-clock time independent of simulation time — can be time-scaled to feel natural).
- When the animation completes, the displayed positions are set to the server's final `(x, y)` for each ball. If the local simulation diverged (typically <1 unit difference), this is a seamless snap; if it diverged more (rare), balls visibly settle to the authoritative position at the end. The turn indicator, foul message, and pocketed balls are rendered from server state from the moment the response arrives — never from the local simulation.

### Interruption recovery
- If the user switches tabs, the browser throttles rAF, or the animation is interrupted (e.g. they tap the board mid-animation), the client jumps directly to the final state. Same pattern as Connect4's "optimism is dropped with the refusal" behavior.
- Refetch on SSE is debounced and always lands on the key `["game", id]`; once the response is cached, the animation can run from that data.
- A 409 (stale shot, someone moved first — cannot actually happen in pool because only one player has the turn at a time, but possible from retries) is handled by the existing pattern: drop optimism, show "refetching", repaint from server.

### Rendering technology
- **Canvas 2D** is the recommended surface for the balls during animation:
  - Per-frame motion of 16 balls is trivial for Canvas 2D (~0.2 ms per frame for 16 filled circles).
  - 60 fps is easy to sustain on low-end mobile.
  - Cues, aim lines, power meters, and pocket highlights are cheap shapes.
  - No GPU-heavy dependency (no Three.js, no Matter.js, no planck.js).
- The static "between shots" view can be SVG for accessibility and crispness (ball positions are numbers, not animated; SVG circles with CSS transitions between shots would work fine). But Canvas for the rolling animation and SVG for the static at-rest board is a small amount of extra code; simpler is to use **Canvas for both** and add ARIA labels for accessibility.
- DOM/CSS are not suitable: 16 absolutely-positioned balls with CSS transforms at 60 fps is achievable but produces jank on mobile when combined with scroll; Canvas gives a single re-renderable surface.
- No game loop runs when it's the opponent's turn and the opponent's shot animation has finished; the board is static until the next SSE frame.

### Mobile controls
- **Aim:** Touch cue ball, drag away from the intended direction (pool-game convention: pulling the stick back aims). Drag distance controls power.
- **Ball-in-hand:** Tap table to place cue ball; drag to fine-tune.
- **Shoot:** Release after drag, or tap a "Shoot" button for accessibility. A large touch target (≥ 44px).
- **Cancel:** Tap outside the drag area or a cancel button.
- **Accidental-touch protection:** Require a minimum drag distance before a shot registers; lock aim once power exceeds a threshold.
- **Landscape vs portrait:** The table is 2:1 aspect ratio; in portrait it uses full width with the shot controls below; in landscape it uses the center area with controls on the side. Same fluid-sizing pattern used by Connect4 (width-driven SVG that scales with the card).
- **Narrow screens:** The card already caps at `min(290px, 78vw)`; pool needs a larger play surface. The hub's full-size board surface (size="full") already gives the board more room; the in-chat card can render a smaller "preview" board with a tap-to-expand affordance to open the full game view (similar to how the sheet surface works).

### Desktop controls
- **Mouse:** Move to aim (hover draws the cue line), click-and-drag back for power, release to shoot (or click on table to place ball-in-hand).
- **Keyboard:** Arrow keys to fine-tune angle (1° per tap, Shift for 5°), Space to shoot, +/- for power. Tab navigates to Shoot/Power/Cancel buttons. Same focus-ring pattern used by TTT/C4 cells.

---

## Existing architecture reuse

The billiards game is a new kind. Every piece of infrastructure below can be reused **unchanged**:

| Component | Reuse? | Notes |
|---|---|---|
| `games` table | ✅ as-is | `state` (jsonb) holds 8-ball state; `moveCount` remains the CAS token; `status`, `turnUserId`, `winnerUserId` lifecycle unchanged. |
| `game_players` table | ✅ as-is | Seats 0/1, membership-is-authorization unchanged. |
| `GameEngine<S, M>` interface | ✅ as-is | `initialState`, `seatOf`, `applyMove`, `moveSchema`, `maxStateBytes`, `kind`/`label`/`icon` all fit. |
| Engine registry `ENGINES` | ✅ extend | Add `eightball` literal + one line. No route changes. |
| Game routes (POST move/respond/resign/rematch + GET) | ✅ as-is | The move route already delegates body parsing to `engine.moveSchema`; pool's schema is stricter and lives in the engine. |
| CAS on `move_count` + `status='active'` + `turn_user_id` | ✅ as-is | Same atomicity guarantee. |
| SSE `notifyChat(db, chatId, "game", { gameId })` | ✅ as-is | Frame carries just `gameId`; client invalidates `["game", id]` and `["games"]`; opponent refetches. No new event types, no per-frame frames. |
| Resign | ✅ as-is | Infrastructure-level; writes `{winner: otherSeat, reason:"resign"}` without engine knowledge. |
| Rematch (seats swap, new game row) | ✅ as-is | New invite, fresh `initialState()`. |
| Lazy expiry + sweep job | ✅ as-is | 7-day invite TTL, 30-day stale abandonment unchanged. |
| Rate limiter framework | ✅ extend, not change | Optionally add a `poolMove` bucket in LIMITS (defense-in-depth), or simply reuse `gameMove`. No new limiter infrastructure needed. |
| `GameCard` in transcript | ✅ mostly as-is | Renders via `GameBoard` dispatcher; 8-ball adds a case. |
| `GameBoard` dispatcher | ✅ extend | Add one `if (view.kind === "eightball")` branch, same as TTT/C4. |
| Games hub (`GamesSurface`, lists) | ✅ as-is | Reads `kindLabel`/`kindIcon` from registry; your-turn-first ordering; history — no changes. |
| `lib/games/client.ts` | ✅ as-is | `useGameMove` is kind-agnostic; cache invalidation unchanged. |
| Blocking / authorization | ✅ as-is | Challenges/rematches gated on `mayPostInChat`; in-flight games survive blocks unchanged. |
| Rematch chain (`rematchOf` / `rematchId`) | ✅ as-is | Same chaining. |
| Demo seeding (optional) | ✅ as-is | Can add a demo 8-ball invite/game same way TTT/C4 do, no infrastructure needed. |
| Verify harness §50–§57, §60–§63 | ✅ extend | New § pins for pool (deterministic simulation, fouls, 8-ball win/loss); existing pins unchanged. |

### Pieces that would need to become slightly more generic
- **`GameKind` type literal** (`lib/games/types.ts`): add `"eightball"`. This is the same addition Connect 4 made.
- **`maxStateBytes` per engine:** pool sets 16384 instead of 2048 — already an engine property, no plumbing change.
- **`GameBoard` dispatcher** (`components/games/GameBoard.tsx`): add a branch for `"eightball"`. Same as C4.
- **`StartGameModal` / picker:** automatically picks up the new kind from the registry (no code change needed if it reads `GAME_KINDS`). If it hardcodes TTT/Connect4, generalize it (tiny change).
- **Shot animation replay:** the game view returned by the API already includes state; to animate the opponent's shot, the client needs the most recent shot's `(angle, power)` in the state. That is already in `state.shots[state.shots.length-1]` so no API change.

**No migration is required.** No new tables, no new columns, no new indexes, no new route files.

---

## Dependency audit

**Recommendation: no third-party physics engine.**

| Option | Pros | Cons |
|---|---|---|
| **Custom deterministic engine (~600 TS lines)** | Zero dependencies; bundle size ≈ 6 KB; server+client share same module; fully auditable; tailored to pool (no generic rigid-body overhead); exact input/output control; no version drift; no license risk; works on Vercel without native binaries. | Engineering work; we have to get friction/collision parameters right ourselves. |
| **Matter.js (2D rigid-body JS)** | Mature; handles collisions, friction, sleeping. | ~60 KB gzipped client bundle; NOT deterministic across runs without careful seeding (it uses iterators and non-fixed iteration order); general-purpose engine (polygons, constraints) is overkill for 16 circles; client/server determinism not a design goal; maintenance/dependency risk. |
| **Planck.js (Box2D port)** | Realistic physics. | ~100 KB gzipped; deterministic in principle but depends on math library use; tuned for action games, not deterministic replay across browsers; adds complexity. |
| **Box2D Wasm** | Fast. | Wasm binary (~200 KB); async instantiate; native-module-like serverless loading concerns; overkill; determinism across browser Wasm engines not guaranteed at last-bit. |

For a 2D circle-only simulation with 16 bodies and no constraints, a custom engine is simpler, smaller, and more auditable than any general-purpose library. The physics is well-understood high-school mechanics (circle-circle reflection, circle-AABB reflection, exponential friction). No third-party dependency is justified.

No dependencies are added. The engine is plain TypeScript with `zod` for the move schema (already used).

---

## Proposed implementation phases

Adjusted from the Phase 7–11 outline to reflect the actual dependencies:

### Phase 7 — Deterministic pool physics core
- **Objective:** Implement `lib/games/pool/physics.ts` — a pure, deterministic, bounded 2D rigid-body simulator for 16 balls on a rectangular table with pockets. No game rules, no React, no database imports.
- **Files likely affected:** `lib/games/pool/physics.ts` (new), plus test scratch (deleted before commit).
- **Architecture impact:** None (new leaf module).
- **Major risks:** Substep stability; pathological collision loops; parameter tuning for "feel".
- **Verification strategy:** Unit tests: same input → same output; hard-cap termination; break shot terminates within step budget; all collision edge cases (ball-rail, ball-ball cluster, balls resting on rail, pocket catch); bench substep count and CPU time.

### Phase 8 — 8-ball rules + authoritative game engine
- **Objective:** Implement `lib/games/eightball.ts` — the `GameEngine<EightBallState, PoolMove>` conforming to the existing interface. `initialState()`, strict `moveSchema`, `applyMove()` (places cue ball if ball-in-hand, invokes physics, evaluates rules for foul/group/win/turn change).
- **Files likely affected:** `lib/games/eightball.ts` (new), `lib/games/index.ts` (one registry line), `lib/games/types.ts` (`GameKind` literal addition).
- **Architecture impact:** Adds `"eightball"` to `GameKind`; sets `maxStateBytes = 16384`. No other changes.
- **Major risks:** Rule implementation mistakes (especially group assignment on open table, 8-ball win/loss conditions, scratch handling); state-growth edge cases.
- **Verification strategy:** Extend `scripts/verify.ts` with 8-ball scenarios: legal shot (own ball pocketed → continue turn), wrong-first-hit → foul, scratch → ball-in-hand, 8-ball early → loss, 8-ball legal → win, ball-in-hand placement validation, CAS race, resign, rematch.

### Phase 9 — Pool table UI + aiming + animation
- **Objective:** Build `components/games/EightBallBoard.tsx` with Canvas-based rendering, drag-to-aim, power meter, ball-in-hand placement, and shot animation from the authoritative shot record. Dispatch in `GameBoard.tsx`.
- **Files likely affected:** `components/games/EightBallBoard.tsx` (new), `components/games/GameBoard.tsx` (one branch), possibly `components/games/GameBoardSurface.tsx` (size handling for larger board), `components/games/game-ui.ts` (state parsing helpers `eightballFromState`, `useEightballActions`).
- **Architecture impact:** New component; no API/infra change.
- **Major risks:** Mobile touch feel; animation convergence snaps; responsive sizing inside the chat card; keyboard accessibility.
- **Verification strategy:** Extend `scripts/ui-verify.ts` §60+ with: all 16 balls rendered, aim line responds to pointer, power meter, ball-in-hand placement, Shoot button 44px target, focus ring, conflict-refetch repaint, fits 320–430px widths, finished card renders result, resign/rematch available.

### Phase 10 — Games integration + polish
- **Objective:** Wire everything end-to-end; add demo seed games; tune physics feel (friction, restitution, pocket size) via playtest; ensure chat card preview is usable; ensure hub sheet works.
- **Files likely affected:** `lib/games/client.ts` only if generic cache keys need tuning (likely not); demo seed in `instrumentation.ts` or demo db scripts; StartGameModal if it hardcodes kinds (it shouldn't).
- **Architecture impact:** None expected.
- **Major risks:** Latency feel on cold starts (physics + function cold start); SSE invalidation latency.
- **Verification strategy:** Full manual two-client playtest; `npm run verify:e2e` with a pool game scenario; confirm one request/one frame per shot in DevTools network tab (no per-frame traffic).

### Phase 11 — Production hardening
- **Objective:** Evaluate real CPU per shot in production (add timing logs); decide whether to add a separate `poolMove` rate-limit bucket; add an explicit `state.shots` length cap; audit for NaN/Infinity injection paths; verify state size ceiling; verify substep cap cannot be bypassed.
- **Files likely affected:** `lib/rate-limit.ts` (optional bucket addition), `lib/games/eightball.ts` (hardening).
- **Architecture impact:** Optional one-line rate-limit addition; no schema change.
- **Major risks:** Unusual edge geometries producing physics glitches (balls jumping through each other, balls sticking).
- **Verification strategy:** Fuzz input space (random angle/power) and assert every shot terminates within the substep cap, produces valid final state, and state stays under 16 KB. Run the security-scan audit.

---

## Risks (honest list)

1. **Physics "feel" tuning.** Getting friction, restitution, and pocket size right to feel "like pool" (not too bouncy, not too dead, pockets neither too forgiving nor too harsh) is a playtest exercise, not a math exercise. Expect 5–10 iterations of constants.
2. **Client/server animation divergence.** In rare cases (especially chaotic multi-ball collisions like the break), the client's rerun simulation may put balls in slightly different places than the server's final state. The snap-to-final design handles this, but visible snaps can feel jarring if they happen frequently. Mitigation: keep the simulation code identical on both sides (share the exact same module) — with fixed iteration order and the recommended epsilon/snap thresholds, divergence should be limited to sub-pixel differences.
3. **Vercel cold-start latency.** On Hobby, a cold function can be 500–1500 ms. The shot response (physics ~25 ms + DB ~10 ms) will ride that cold start. Mitigation: pool shots are infrequent (every 10–30 seconds); pre-shot aim is entirely local so the cold start is invisible until the user presses Shoot, at which point a spinner/pending cue is acceptable. This is identical for TTT moves today.
4. **Mobile performance.** 60 fps Canvas animation of 16 balls on low-end Android is not guaranteed at naïve implementations, but the rendering work is bounded (draw 16 circles + 6 pockets + rails + aim line per frame ≈ 30 canvas operations ≪1 ms). Expect 60 fps.
5. **Break shot physics.** The opening break is the most violent collision in the game — 15 balls clustered, cue ball striking at high speed. The single-pass, 240 Hz substep model handles this because the cluster resolves over many steps, but the first few seconds of the break are the highest-risk for balls passing through each other if the substep is too large. Mitigation: 240 Hz is comfortably above the tunneling threshold (max travel per step is 7.5 units, ball radius 28, so the center-to-center distance closes at most 15 units per step — less than a diameter, so no tunneling). If playtest shows tunneling, raise the substep rate to 360 or 480 Hz (linearly increases CPU cost — still bounded).
6. **State size with very long games.** While typical 8-ball games end in < 40 shots, pathological defensive games (players gently tapping balls without pocketing anything) could run longer. Mitigation: the shot list is append-only but each entry is small (~50 bytes); 100 shots ≈ 6 KB, still under the 16 KB ceiling. If it ever hits the ceiling, the engine refuses the move with a logged error (existing behavior for over-budget states in TTT/C4).
7. **Future feature pressure (spin, jump shots, matchmaking, spectators, leaderboards).** These are all explicitly out of MVP and can be added later; none of them break the architecture. Spin is two optional fields (default 0) on the shot; it does not require a schema migration.
8. **The docs/GAMES.md exclusion line.** The existing doc says physics games are excluded by the No-Polling Rule. This will need to be updated to note that *per-frame* physics is excluded, but a one-mutation-per-shot physics game fits. This is a doc change, not a code change.

---

## Git status

- **Branch:** `arena/01a0b403-matchat`
- **HEAD:** `562fbafb72a1c358baf86936d89a642725bbb9cd`
- **Working tree:** clean (only `docs/POOL_FEASIBILITY.md` added, no production code changed, no dependencies installed)
- **Commits made during Phase 6:** **0**
- **Pushes made during Phase 6:** **0**

---

## Recommendation

Proceed to **Phase 7** (deterministic pool physics core). The design is feasible with the existing architecture, no blocking defects were found in the current codebase (all verifications pass), and the physics/security/state-size budget all fit within Vercel Hobby + Neon Free constraints.
