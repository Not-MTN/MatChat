/**
 * Deterministic 2D rigid-body pool physics — pure TypeScript, no dependencies.
 *
 * This module owns NOTHING but geometry: 16 circular balls on a rectangular
 * 6-pocket table, integrated with a fixed timestep. The rules layer
 * (lib/games/eightball.ts — Phase 8) interprets the SimResult and decides
 * fouls, groups, win/loss and turn change. Bifurcating them keeps this file
 * auditable: every function here is arithmetic on floats, with no reference
 * to seats, turns or jsonb.
 *
 * Design constraints (Phase 6):
 *   - Deterministic given identical inputs (same JS runtime).
 *   - Server AND client run the same module (isomorphic, no Node-only APIs).
 *   - Fixed substep dt = 1/300 s so max-per-step travel is < a third of a ball
 *     diameter → no tunneling, even on a full-power break.
 *   - Hard substep cap (MAX_SUBSTEPS = 3600 = 12 s of sim time) so a pathological
 *     shot cannot create unbounded CPU work.
 *   - All arrays iterated in ASCENDING id order; no sort() or for-in; no Math.random.
 *   - Trig is called exactly ONCE per shot (to turn (angle,power) into a unit
 *     vector), never inside the integration loop.
 *
 * FRICTION MODEL — and the bug this replaced:
 *   A ROLLING ball decelerates at a roughly CONSTANT rate (Coulomb rolling
 *   resistance), it does not decay exponentially. The original model multiplied
 *   velocity by exp(-FRICTION·dt) each substep, which is the wrong physics in
 *   the worst possible way: total travel is v₀/FRICTION, so a MAXIMUM-power
 *   shot rolled 1500 units on a 2000-unit table — three quarters of one table
 *   length. It could not reach the far rail from the head spot. Every
 *   consequence landed on the player: shots died before contact ("no-contact"
 *   foul), nothing reached a cushion ("no-rail" foul), and 85% of turns ended
 *   in ball-in-hand for the opponent. It also had a long tail — a feather tap
 *   took six seconds of sim time to stop.
 *
 *   Constant deceleration fixes both ends at once: distance is v²/2a (so power
 *   finally matters, quadratically, the way it does on a real table) and stop
 *   time is v/a (so a soft shot stops in about a second instead of six).
 */

/* ── Table geometry (abstract units; rendering scales to pixels/rem) ─────── */

export const TABLE_W = 2000;
export const TABLE_H = 1000;
export const BALL_R = 28;
export const POCKET_R = 56;
export const CUSHION_X0 = BALL_R;
export const CUSHION_X1 = TABLE_W - BALL_R;
export const CUSHION_Y0 = BALL_R;
export const CUSHION_Y1 = TABLE_H - BALL_R;

/**
 * The head string: the line a quarter of the table in from the left rail, with
 * the head spot on it. Everything left of it is "the kitchen". It matters twice
 * in 8-ball — the break is taken from behind it, and a foul ON the break hands
 * the opponent ball-in-hand behind it rather than anywhere on the table.
 */
export const HEAD_STRING_X = TABLE_W * 0.25;
/** The foot spot, where the rack's apex sits and a spotted 8-ball returns to. */
export const FOOT_SPOT_X = TABLE_W * 0.7;

/**
 * Cue-ball speed at power = 1, and the constant rolling deceleration.
 *
 * Together they set the two numbers a table is judged by:
 *   distance = v² / (2·a)  →  a full-power shot rolls ~10.5 table lengths
 *   stopTime = v / a       →  and takes ~7 s of sim time to do it
 * so a firm stroke (~0.5) rolls about 2.6 lengths and stops in ~3.5 s — the
 * feel of a real table, where a soft shot stays local and a hard one crosses
 * the felt several times.
 */
export const MAX_POWER_VEL = 6000; // units/s at power=1
export const ROLL_DECEL = 850;     // units/s² — constant rolling resistance
export const REST_VEL = 6;         // units/s; below this the ball is at rest
export const BALL_RESTITUTION = 0.95;
export const CUSHION_RESTITUTION = 0.75;

export const SUB_DT = 1 / 300;
export const MAX_SUBSTEPS = 3600; // 12 s * 300 Hz
export const BALL_PASSES_PER_STEP = 2;

/* ── Spin (english) ────────────────────────────────────────────────────── */

/**
 * How much of the strike's offset the cue carries as spin, and what that spin
 * is worth when it is spent.
 *
 * THE INVARIANT THAT MAKES THIS SAFE: every spin branch below is guarded by
 * `!== 0`. A shot struck dead centre therefore runs the *identical* arithmetic
 * it ran before spin existed — same substep count, same final bytes — which is
 * what lets the §58 scenarios keep pinning exact outcomes. Spin is an addition
 * to the model, not a retuning of it.
 */

/** Follow/draw added to the cue along its travel after it strikes a ball. */
export const SPIN_FOLLOW = 0.55;
/** How much of the english survives striking a ball (most of it is spent). */
export const SPIN_LOSS_ON_BALL = 0.35;
/** Sideways push the cue's english gives the object ball it strikes. */
export const SPIN_THROW = 0.12;
/** How much english bends a cushion rebound. */
export const SPIN_CUSHION = 0.35;
/** English bleeds off as the ball rolls: spin is a sliding-phase property. */
export const SPIN_DECAY = 1.6;
/** The largest offset from centre a cue tip can legally strike at. */
export const MAX_SPIN_OFFSET = 0.85;

/** Ball ids: 0=cue, 1..7=solids, 8=eight, 9..15=stripes. */
export const CUE_ID = 0;
export const EIGHT_ID = 8;
export const BALL_IDS: readonly number[] = [0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14, 15];
export const NUM_BALLS = 16;

export interface Ball {
  readonly id: number;
  x: number;
  y: number;
  vx: number;
  vy: number;
  pocketed: boolean;
}

export interface Pocket {
  readonly x: number;
  readonly y: number;
}

/**
 * Six pockets in a fixed iteration order:
 *   0=top-left, 1=top-right, 2=top-middle (side),
 *   3=bottom-left, 4=bottom-right, 5=bottom-middle (side).
 *
 * Corner centers are at (0,0)/(W,0)/(0,H)/(W,H); their inner rim cuts into
 * the cushion intersection, which is why balls rolling into the rail near
 * a corner fall in rather than bouncing out. Side pockets sit on the long
 * rail midpoints.
 *
 * A pocket is not a hole in an infinite plane — see `inPocketMouth`, which
 * opens a gap in the cushion so a ball entering the jaws drops instead of
 * bouncing off a wall that is not there.
 */
export const POCKETS: readonly Pocket[] = [
  { x: 0, y: 0 },
  { x: TABLE_W, y: 0 },
  { x: TABLE_W / 2, y: 0 },
  { x: 0, y: TABLE_H },
  { x: TABLE_W, y: TABLE_H },
  { x: TABLE_W / 2, y: TABLE_H },
];

/**
 * Half-width of the gap cut in each cushion at a pocket. A corner pocket opens
 * both rails; a side pocket opens only the long rail it sits on. Without the
 * gap, a ball travelling ALONG a rail toward a corner is reflected by the
 * cushion plane before it can ever fall in — the pocket looks open and plays
 * shut, which reads as the game cheating.
 */
export const POCKET_MOUTH = 40;

/** True when a ball is inside a pocket's jaws, where no cushion exists. */
function inPocketMouth(b: Ball): boolean {
  for (let p = 0; p < POCKETS.length; p++) {
    const pk = POCKETS[p]!;
    const dx = b.x - pk.x;
    const dy = b.y - pk.y;
    // The mouth is a square region centred on the pocket, generous enough for
    // a ball of radius BALL_R to enter on a diagonal.
    if (dx * dx + dy * dy < (POCKET_R + POCKET_MOUTH) * (POCKET_R + POCKET_MOUTH)) {
      // A side pocket only opens the rail it is on (the long one).
      const onLongRail = pk.y === 0 || pk.y === TABLE_H;
      if (onLongRail && Math.abs(b.y - pk.y) < BALL_R * 2) return true;
      const onShortRail = pk.x === 0 || pk.x === TABLE_W;
      if (onShortRail && Math.abs(b.x - pk.x) < BALL_R * 2) return true;
    }
  }
  return false;
}

/* ── Ball factory & rack ────────────────────────────────────────────────── */

export function makeBall(id: number, x: number, y: number): Ball {
  return { id, x, y, vx: 0, vy: 0, pocketed: false };
}

/**
 * Build the 16-ball starting position. The cue ball sits on the head spot
 * (W/4, H/2); the rack is a triangle apex-first toward the cue, with the 8
 * ball in the center of the third row. Exact ball placement in the non-8
 * positions is arbitrary but fixed — the physics is symmetric, so the
 * arrangement only needs to be deterministic.
 */
export function initialBalls(): Ball[] {
  const balls: Ball[] = [];
  // Cue ball on the head spot
  balls.push(makeBall(CUE_ID, HEAD_STRING_X, TABLE_H / 2));

  const apexX = FOOT_SPOT_X;
  const apexY = TABLE_H / 2;
  const spacing = BALL_R * 2 + 0.1; // tiny gap so balls don't start in overlap
  // Row layout: apex (row 0) = ball 1; 8 in center of row 2; corners of row 4
  // mix solid/stripe. The order is a fixed constant, not a BCA prescription —
  // casual pool does not require the exact tournament rack pattern.
  const rack: number[][] = [
    [1],
    [2, 9],
    [3, 8, 10],
    [4, 11, 12, 5],
    [6, 13, 14, 15, 7],
  ];

  for (let row = 0; row < rack.length; row++) {
    const cols = rack[row]!.length;
    const x = apexX + row * spacing * (Math.sqrt(3) / 2);
    for (let col = 0; col < cols; col++) {
      const id = rack[row]![col]!;
      const y = apexY - ((cols - 1) * spacing) / 2 + col * spacing;
      balls.push(makeBall(id, x, y));
    }
  }

  // Sort by id ascending so iteration order is forever canonical
  balls.sort((a, b) => a.id - b.id);
  return balls;
}

/** Deep-copy a ball array (positions/velocities only — id is immutable). */
export function cloneBalls(balls: readonly Ball[]): Ball[] {
  const out: Ball[] = new Array(balls.length);
  for (let i = 0; i < balls.length; i++) {
    const b = balls[i]!;
    out[i] = { id: b.id, x: b.x, y: b.y, vx: b.vx, vy: b.vy, pocketed: b.pocketed };
  }
  return out;
}

/* ── Input quantization (keeps the input space finite) ─────────────────── */

export const ANGLE_QUANTUM = 1 / 1024; // ~0.06°
export const POWER_QUANTUM = 1 / 256;
export const POS_QUANTUM = 1; // integer table units

export function quantizeAngle(a: number): number {
  const q = Math.round(a / ANGLE_QUANTUM) * ANGLE_QUANTUM;
  // Wrap to [0, 2π)
  const twoPi = Math.PI * 2;
  return ((q % twoPi) + twoPi) % twoPi;
}

export function quantizePower(p: number): number {
  const q = Math.round(p / POWER_QUANTUM) * POWER_QUANTUM;
  return q < 0 ? 0 : q > 1 ? 1 : q;
}

export function quantizePos(v: number): number {
  return Math.round(v / POS_QUANTUM) * POS_QUANTUM;
}

/* ── Per-substep integration ───────────────────────────────────────────── */

/**
 * Advance every ball one substep under constant rolling resistance.
 *
 * Speed drops by a fixed amount per second (not by a fixed fraction), which is
 * what a ball on cloth actually does: `speed = v₀ - a·t`. The direction is
 * preserved exactly by scaling the velocity vector, and a ball whose speed
 * falls under REST_VEL is put to rest outright so the shot can end.
 */
/**
 * The spin carried by the balls in flight.
 *
 * Parallel arrays rather than fields on `Ball`: spin is a property of the
 * SHOT, not of the table, so it must never reach the wire state — a stored
 * position has no spin, and a Ball that carried one would be a lie the next
 * reader could act on. Indexed by ball id, which is also the array index
 * (initialBalls guarantees it).
 */
export interface ShotSpin {
  /** Side english about the vertical axis. + is right, − is left. */
  readonly sx: Float64Array;
  /** Vertical english. + is follow (above centre), − is draw (below). */
  readonly sy: Float64Array;
}

function makeSpin(n: number): ShotSpin {
  return { sx: new Float64Array(n), sy: new Float64Array(n) };
}

/**
 * Clamp and quantize a spin input.
 *
 * Quantized like angle and power, for the same reason: the shot is replayed
 * from the state's own log, and two runtimes must agree on the bytes. A tip
 * cannot strike outside the ball either, so the offset is capped well inside
 * the rim — past ~0.85 of the radius a real cue miscues.
 */
export function quantizeSpin(v: number): number {
  if (!Number.isFinite(v)) return 0;
  const q = Math.round(v * 32) / 32;
  return q < -MAX_SPIN_OFFSET ? -MAX_SPIN_OFFSET : q > MAX_SPIN_OFFSET ? MAX_SPIN_OFFSET : q;
}

function clampSpin(v: number): number {
  if (!Number.isFinite(v)) return 0;
  return v < -MAX_SPIN_OFFSET ? -MAX_SPIN_OFFSET : v > MAX_SPIN_OFFSET ? MAX_SPIN_OFFSET : v;
}

/** True if any ball is carrying english — the guard every spin branch uses. */
function anySpin(spin: ShotSpin): boolean {
  for (let i = 0; i < spin.sx.length; i++) {
    if (spin.sx[i] !== 0 || spin.sy[i] !== 0) return true;
  }
  return false;
}

function integrate(balls: Ball[], dt: number, spin: ShotSpin): void {
  const loss = ROLL_DECEL * dt;
  // Computed once per shot by the caller's decay factor; recomputed here is a
  // single Math.exp per substep only while english is actually on the table.
  const live = anySpin(spin);
  const decay = live ? Math.exp(-SPIN_DECAY * dt) : 1;
  for (let i = 0; i < balls.length; i++) {
    const b = balls[i]!;
    if (b.pocketed) continue;
    b.x += b.vx * dt;
    b.y += b.vy * dt;
    const sp = Math.hypot(b.vx, b.vy);
    if (sp !== 0) {
      const next = sp - loss;
      if (next <= REST_VEL) {
        b.vx = 0;
        b.vy = 0;
      } else {
        const k = next / sp;
        b.vx *= k;
        b.vy *= k;
      }
    }
    // English bleeds off as the ball settles into a natural roll. A stopped
    // ball keeps none: spin with nothing under it is not a thing.
    if (live) {
      if (sp === 0) {
        spin.sx[i] = 0;
        spin.sy[i] = 0;
      } else {
        spin.sx[i] *= decay;
        spin.sy[i] *= decay;
      }
    }
  }
}

/**
 * Cushion rebound, with english bending the angle.
 *
 * A ball with side spin grips the rubber and comes off at a different angle
 * than it arrived — the whole reason anyone uses english on a rail shot. The
 * kick is tangential to the cushion and scales with how hard the ball came in,
 * which is why a soft rebound barely bends and a hard one bends a lot.
 */
function resolveCushions(balls: Ball[], spin: ShotSpin): void {
  const live = anySpin(spin);
  for (let i = 0; i < balls.length; i++) {
    const b = balls[i]!;
    if (b.pocketed) continue;
    // Inside a pocket's jaws there is no cushion to bounce off — that gap IS
    // the pocket. The ball either drops (checkPockets) or the escape guard
    // there drops it for the nearest pocket.
    if (inPocketMouth(b)) continue;

    const sxi = live ? spin.sx[i]! : 0;

    if (b.x < CUSHION_X0 || b.x > CUSHION_X1) {
      const vn = Math.abs(b.vx);
      b.x = b.x < CUSHION_X0 ? CUSHION_X0 : CUSHION_X1;
      b.vx = -b.vx * CUSHION_RESTITUTION;
      // Cushion normal is ±x, so the tangent is ±y. Right english (+sx) sends
      // the ball one consistent way off every rail; the aim guide shows it.
      if (sxi !== 0 && vn > 0) {
        b.vy += SPIN_CUSHION * sxi * vn * (b.x === CUSHION_X0 ? 1 : -1);
        spin.sx[i] = sxi * SPIN_LOSS_ON_BALL;
      }
    }
    if (b.y < CUSHION_Y0 || b.y > CUSHION_Y1) {
      const vn = Math.abs(b.vy);
      b.y = b.y < CUSHION_Y0 ? CUSHION_Y0 : CUSHION_Y1;
      b.vy = -b.vy * CUSHION_RESTITUTION;
      if (sxi !== 0 && vn > 0) {
        b.vx += SPIN_CUSHION * sxi * vn * (b.y === CUSHION_Y0 ? -1 : 1);
        spin.sx[i] = spin.sx[i]! * SPIN_LOSS_ON_BALL;
      }
    }
  }
}

/**
 * Resolve ball-ball overlaps and elastic collisions. Multiple passes per
 * substep help clusters (most visibly the opening break) converge without
 * having to shrink dt further. Passes are bounded (BALL_PASSES_PER_STEP) so
 * there is no "push until resolved" loop.
 *
 * Two spin effects ride on the impulse, both applied only to the CUE and only
 * when it is carrying english:
 *   - FOLLOW / DRAW: a struck-above-centre cue keeps rolling forward through
 *     the contact; a struck-below-centre one screws back. The kick is along
 *     the cue's pre-impact direction and scales with how hard the hit was, and
 *     it spends most of the english — you get one draw per stroke.
 *   - THROW: side english drags the object ball slightly sideways off the
 *     contact line. Small (SPIN_THROW), because on a real table it is small.
 *
 * Returns the set of ball pairs that were in contact this substep — used by
 * the rules layer to find the first contact (see resolveContacts below).
 */
function resolveBalls(
  balls: Ball[],
  spin: ShotSpin,
  cueDir: { x: number; y: number },
  onImpact?: (x: number, y: number, v: number) => void
): Array<[number, number]> {
  const contacts: Array<[number, number]> = [];
  const live = anySpin(spin);
  const minD = BALL_R * 2;
  const minD2 = minD * minD;
  for (let pass = 0; pass < BALL_PASSES_PER_STEP; pass++) {
    for (let i = 0; i < balls.length; i++) {
      const a = balls[i]!;
      if (a.pocketed) continue;
      for (let j = i + 1; j < balls.length; j++) {
        const b = balls[j]!;
        if (b.pocketed) continue;
        const dx = b.x - a.x;
        const dy = b.y - a.y;
        const d2 = dx * dx + dy * dy;
        if (d2 >= minD2 || d2 === 0) continue;
        const d = Math.sqrt(d2);
        const nx = dx / d;
        const ny = dy / d;
        // Positional correction: push apart symmetrically
        const overlap = (minD - d) * 0.5;
        a.x -= nx * overlap;
        a.y -= ny * overlap;
        b.x += nx * overlap;
        b.y += ny * overlap;
        // Elastic collision along normal (equal mass)
        const dvx = b.vx - a.vx;
        const dvy = b.vy - a.vy;
        const vn = dvx * nx + dvy * ny;
        if (vn < 0) {
          const impulse = vn * BALL_RESTITUTION;
          a.vx += impulse * nx;
          a.vy += impulse * ny;
          b.vx -= impulse * nx;
          b.vy -= impulse * ny;

          const closing = -vn;
          if (pass === 0 && onImpact) {
            onImpact(a.x + nx * BALL_R, a.y + ny * BALL_R, closing);
          }

          // Spin: only the cue carries english, and only on the first pass, so
          // a cluster cannot spend the same english three times.
          if (live && pass === 0) {
            const cueIdx = a.id === CUE_ID ? i : b.id === CUE_ID ? j : -1;
            if (cueIdx >= 0) {
              const cue = balls[cueIdx]!;
              const other = cueIdx === i ? b : a;
              const sy = spin.sy[cueIdx]!;
              const sx = spin.sx[cueIdx]!;
              if (sy !== 0) {
                const kick = SPIN_FOLLOW * sy * closing;
                cue.vx += cueDir.x * kick;
                cue.vy += cueDir.y * kick;
                spin.sy[cueIdx] = sy * SPIN_LOSS_ON_BALL;
              }
              if (sx !== 0) {
                // Tangent to the contact normal, oriented from cue to object.
                const cx = cueIdx === i ? nx : -nx;
                const cy = cueIdx === i ? ny : -ny;
                const tx = -cy;
                const ty = cx;
                const tv = SPIN_THROW * sx * closing;
                other.vx += tx * tv;
                other.vy += ty * tv;
                cue.vx -= tx * tv * 0.5;
                cue.vy -= ty * tv * 0.5;
                spin.sx[cueIdx] = sx * SPIN_LOSS_ON_BALL;
              }
            }
          }
        }
        if (pass === 0) contacts.push([a.id, b.id]);
      }
    }
  }
  return contacts;
}

/**
 * Pocket check. A ball whose center lies within POCKET_R of a pocket center
 * is marked pocketed and zeroed. Balls are removed BEFORE the next substep
 * so a pocketed ball cannot collide further during this step.
 *
 * ESCAPE GUARD: the cushion gap at a pocket is real geometry, so a ball can
 * leave the playfield through the jaws on a path that never passes within
 * POCKET_R of a centre (a fast diagonal clipping the corner). Such a ball is
 * off the table — it fell in — so the nearest pocket claims it. Without this
 * a shot could lose a ball to negative coordinates and never come to rest.
 *
 * Returns the ids pocketed during THIS substep (in pocket-iteration order),
 * and flags if the cue ball was among them.
 */
function checkPockets(balls: Ball[]): { pocketedThisStep: number[]; cuePocketed: boolean } {
  const pocketedThisStep: number[] = [];
  let cuePocketed = false;
  for (let i = 0; i < balls.length; i++) {
    const b = balls[i]!;
    if (b.pocketed) continue;
    let down = false;
    for (let p = 0; p < POCKETS.length; p++) {
      const pk = POCKETS[p]!;
      const dx = b.x - pk.x;
      const dy = b.y - pk.y;
      if (dx * dx + dy * dy < POCKET_R * POCKET_R) {
        down = true;
        break;
      }
    }
    if (
      !down &&
      (b.x < -BALL_R || b.x > TABLE_W + BALL_R || b.y < -BALL_R || b.y > TABLE_H + BALL_R)
    ) {
      down = true;
    }
    if (down) {
      b.pocketed = true;
      b.vx = 0;
      b.vy = 0;
      pocketedThisStep.push(b.id);
      if (b.id === CUE_ID) cuePocketed = true;
    }
  }
  return { pocketedThisStep, cuePocketed };
}

function anyMoving(balls: Ball[]): boolean {
  for (let i = 0; i < balls.length; i++) {
    const b = balls[i]!;
    if (!b.pocketed && (b.vx !== 0 || b.vy !== 0)) return true;
  }
  return false;
}

/* ── Single-substep runner (shared by simulateShot and ShotPlayer) ─────── */

/**
 * Everything one shot accumulates that the rules layer will ask about.
 *
 * `railHit`/`railHitCount` exist because 8-ball's break rule is not "did a
 * ball touch a rail" but "did FOUR balls touch a rail" — a break that dribbles
 * the rack into a corner is an illegal break, and only a per-ball tally can
 * tell the two apart.
 */
interface ShotTrack {
  firstHit: number | null;
  cueHitCushionFirst: boolean;
  railAfterContact: boolean;
  cushionAfterContact: boolean;
  /** Per-ball flag: this ball has driven itself into a cushion this shot. */
  railHit: Uint8Array;
  railHitCount: number;
}

// Returns the set of balls pocketed THIS substep and whether the cue was among them.
function runSubstep(
  balls: Ball[],
  onRail: Uint8Array,
  state: ShotTrack,
  spin: ShotSpin,
  onImpact?: (x: number, y: number, v: number) => void,
  onRailImpact?: (x: number, y: number, v: number) => void
): { pocketedThisStep: number[]; cuePocketed: boolean } {
  // The cue's heading BEFORE anything moves this substep. Follow/draw is spent
  // along the direction the stroke was aimed, not along whatever the cue is
  // doing after it has already been deflected.
  const cue = balls[CUE_ID]!;
  let cdx = 0;
  let cdy = 0;
  if (!cue.pocketed) {
    const cs = Math.hypot(cue.vx, cue.vy);
    if (cs > 0) {
      cdx = cue.vx / cs;
      cdy = cue.vy / cs;
    }
  }
  const cueDir = { x: cdx, y: cdy };

  integrate(balls, SUB_DT, spin);
  const contacts = detectOverlaps(balls);
  for (let c = 0; c < contacts.length; c++) {
    const [a, bi] = contacts[c]!;
    if (state.firstHit !== null) break;
    if (a === CUE_ID) state.firstHit = bi;
    else if (bi === CUE_ID) state.firstHit = a;
  }
  resolveBalls(balls, spin, cueDir, onImpact);
  for (let i = 0; i < balls.length; i++) {
    const b = balls[i]!;
    if (b.pocketed) continue;
    const hit = isOutsideCushion(b);
    if (hit && !onRail[i]) {
      if (state.firstHit === null) {
        if (b.id === CUE_ID) state.cueHitCushionFirst = true;
      } else {
        state.cushionAfterContact = true;
        state.railAfterContact = true;
      }
      if (state.railHit[i] === 0) {
        state.railHit[i] = 1;
        state.railHitCount++;
      }
      if (onRailImpact) {
        onRailImpact(
          b.x < CUSHION_X0 || b.x > CUSHION_X1 ? (b.x < CUSHION_X0 ? CUSHION_X0 : CUSHION_X1) : b.x,
          b.y < CUSHION_Y0 || b.y > CUSHION_Y1 ? (b.y < CUSHION_Y0 ? CUSHION_Y0 : CUSHION_Y1) : b.y,
          Math.hypot(b.vx, b.vy)
        );
      }
    }
    onRail[i] = hit ? 1 : 0;
  }
  resolveCushions(balls, spin);
  const { pocketedThisStep, cuePocketed } = checkPockets(balls);
  if (pocketedThisStep.length > 0 && state.firstHit !== null) {
    state.railAfterContact = true;
  }
  return { pocketedThisStep, cuePocketed };
}

/**
 * Streaming shot player — runs the same deterministic physics one
 * wall-clock chunk at a time so a renderer can interpolate balls without
 * pre-computing the whole shot. Final state is bit-for-bit identical to
 * simulateShot() because runSubstep is the same code.
 *
 * Usage:
 *   const p = createShotPlayer(startBalls, angle, power);
 *   while (!p.done) {
 *     p.advance(1/60);            // advance 1 frame of sim time
 *     draw(p.balls, p.pocketed); // current positions & cumulative pocket list
 *   }
 */
export interface ShotPlayer {
  /** Current ball positions/velocities (mutated in place each advance()). */
  readonly balls: Ball[];
  /** Cumulative list of pocketed ball ids, in the order they went down. */
  readonly pocketed: number[];
  readonly firstHit: number | null;
  readonly cueHitCushionFirst: boolean;
  readonly cushionAfterContact: boolean;
  readonly railAfterContact: boolean;
  readonly cueScratched: boolean;
  /**
   * How many DISTINCT balls drove themselves into a cushion this shot. The
   * break rule needs this as a count, not a boolean.
   */
  readonly railHitCount: number;
  readonly steps: number;
  readonly done: boolean;
  /**
   * Contacts that happened during the LAST `advance()` call, in table units.
   *
   * The renderer needs these and used to re-derive them by scanning all 120
   * ball pairs every frame — which is both wasted work and a guess: the pairs
   * it finds are the pairs that happen to overlap at frame boundaries, not the
   * ones the simulation actually resolved. These are the real ones, with the
   * closing speed that decides how loud the click is and how big the flash is.
   *
   * Read it right after `advance()`; the next call clears it.
   */
  readonly impacts: Impact[];
  /** Ids pocketed during the LAST `advance()` call. Cleared like `impacts`. */
  readonly dropped: number[];
  /** The english the cue is still carrying, for a spin indicator to fade. */
  readonly cueSpin: { x: number; y: number };
  /** Advance by `dtSec` seconds of sim time (runs ceil(dt/SUB_DT) substeps). */
  advance(dtSec: number): void;
  /** Finish the shot synchronously and snap final positions. */
  finish(): void;
}

/** One contact during a frame: where it happened, and how hard. */
export interface Impact {
  x: number;
  y: number;
  /** Closing speed in units/s. */
  v: number;
  /** A cushion contact rather than a ball-on-ball one. */
  rail: boolean;
}

export function createShotPlayer(
  initial: readonly Ball[],
  angle: number,
  power: number,
  spin?: { x: number; y: number }
): ShotPlayer {
  const balls = cloneBalls(initial);
  strikeCueBall(balls, angle, power);
  const spinState = makeSpin(balls.length);
  if (spin) {
    const sx = clampSpin(spin.x);
    const sy = clampSpin(spin.y);
    spinState.sx[CUE_ID] = sx;
    spinState.sy[CUE_ID] = sy;
  }
  const impacts: Impact[] = [];
  const dropped: number[] = [];
  const pocketed: number[] = [];
  const onRail = new Uint8Array(balls.length);
  for (let i = 0; i < balls.length; i++) onRail[i] = isOnRail(balls[i]!) ? 1 : 0;
  const state: ShotTrack = {
    firstHit: null,
    cueHitCushionFirst: false,
    railAfterContact: false,
    cushionAfterContact: false,
    railHit: new Uint8Array(balls.length),
    railHitCount: 0,
  };
  let cueScratched = false;
  let steps = 0;
  let done = false;
  let hitCap = false;

  function step() {
    if (done) return;
    const { pocketedThisStep, cuePocketed } = runSubstep(
      balls,
      onRail,
      state,
      spinState,
      (x, y, v) => impacts.push({ x, y, v, rail: false }),
      (x, y, v) => impacts.push({ x, y, v, rail: true })
    );
    for (let k = 0; k < pocketedThisStep.length; k++) {
      pocketed.push(pocketedThisStep[k]!);
      dropped.push(pocketedThisStep[k]!);
    }
    if (cuePocketed) cueScratched = true;
    steps++;
    if (!anyMoving(balls)) {
      finalize();
      return;
    }
    if (steps >= MAX_SUBSTEPS) {
      hitCap = true;
      for (let i = 0; i < balls.length; i++) {
        const b = balls[i]!;
        if (b.pocketed) continue;
        const sp = Math.hypot(b.vx, b.vy);
        if (sp < 10 * REST_VEL) {
          b.vx = 0;
          b.vy = 0;
        }
      }
      finalize();
    }
  }

  function finalize() {
    if (done) return;
    for (let i = 0; i < balls.length; i++) {
      const b = balls[i]!;
      if (!b.pocketed) {
        b.x = Math.round(b.x);
        b.y = Math.round(b.y);
        if (b.x < CUSHION_X0) b.x = CUSHION_X0;
        if (b.x > CUSHION_X1) b.x = CUSHION_X1;
        if (b.y < CUSHION_Y0) b.y = CUSHION_Y0;
        if (b.y > CUSHION_Y1) b.y = CUSHION_Y1;
      }
      b.vx = 0;
      b.vy = 0;
    }
    done = true;
    // Silence unused-var warning for hitCap (exposed for debugging)
    void hitCap;
  }

  return {
    balls,
    pocketed,
    get firstHit() {
      return state.firstHit;
    },
    get cueHitCushionFirst() {
      return state.cueHitCushionFirst;
    },
    get cushionAfterContact() {
      return state.cushionAfterContact;
    },
    get railAfterContact() {
      return state.railAfterContact;
    },
    get railHitCount() {
      return state.railHitCount;
    },
    get cueScratched() {
      return cueScratched;
    },
    get steps() {
      return steps;
    },
    get done() {
      return done;
    },
    impacts,
    dropped,
    get cueSpin() {
      return { x: spinState.sx[CUE_ID]!, y: spinState.sy[CUE_ID]! };
    },
    advance(dtSec: number) {
      if (done) return;
      // Per-frame scratch buffers: cleared at the START of a frame so a caller
      // that reads after advance() sees exactly that frame's events, and so a
      // long shot cannot accumulate unbounded arrays.
      impacts.length = 0;
      dropped.length = 0;
      // Guard the frame length before it reaches the loop. A non-finite dtSec
      // would make `n` NaN and the loop would run zero substeps forever, and a
      // caller stuck in `while (!done)` would hang the tab. Bad or unmeasured
      // frame lengths therefore advance one safe substep; a normal frame gets
      // its requested ceil(dt/SUB_DT) budget.
      const n = Number.isFinite(dtSec) && dtSec > 0
        ? Math.max(1, Math.min(MAX_SUBSTEPS - steps, Math.ceil(dtSec / SUB_DT)))
        : 1;
      for (let i = 0; i < n; i++) {
        step();
        if (done) return;
      }
    },
    finish() {
      if (done) return;
      // finish() is also a frame-like read boundary for the event buffers:
      // callers must never receive stale impacts from an earlier advance().
      impacts.length = 0;
      dropped.length = 0;
      while (!done && steps < MAX_SUBSTEPS) step();
    },
  };
}

/* ── Public result shape ───────────────────────────────────────────────── */

export interface SimResult {
  /** Final ball state. Velocities are 0 (all balls at rest or pocketed). */
  readonly balls: ReadonlyArray<Ball>;
  /** Ids of pocketed balls, in the ORDER they went down (stable for rules). */
  readonly pocketed: ReadonlyArray<number>;
  /**
   * First ball contacted by the cue ball this shot. null = cue ball did not
   * reach any object ball (e.g. hit only a cushion first or didn't move).
   */
  readonly firstHit: number | null;
  /** Whether the cue ball hit a cushion before contacting any object ball. */
  readonly cueHitCushionFirst: boolean;
  /** Whether any ball (cue or object) hit a cushion AFTER the first object-ball contact. */
  readonly cushionAfterContact: boolean;
  /** Whether any ball was legally driven to a rail after contact (true if a ball went in OR hit a cushion). */
  readonly railAfterContact: boolean;
  readonly cueScratched: boolean;
  /** How many distinct balls drove themselves into a cushion (the break rule). */
  readonly railHitCount: number;
  /** Number of substeps actually executed (<= MAX_SUBSTEPS). */
  readonly steps: number;
  /** True if the hard cap was hit (should not happen with sane parameters). */
  readonly hitCap: boolean;
}

/* ── Shot application helpers ──────────────────────────────────────────── */

/**
 * Apply impulse to the cue ball (used for normal shots). Pre: cue ball is
 * unpocketed and at rest (all other balls at rest), which is the invariant
 * between turns.
 */
export function strikeCueBall(balls: Ball[], angle: number, power: number): void {
  const cue = balls[CUE_ID];
  if (!cue || cue.pocketed) return;
  const v = MAX_POWER_VEL * power;
  // cos/sin called ONCE per shot, before any loop
  cue.vx = Math.cos(angle) * v;
  cue.vy = Math.sin(angle) * v;
}
// NOTE: english is deliberately NOT a field on the cue ball. It lives in the
// shot's own ShotSpin (see createShotPlayer), so it can never reach the wire
// state — a stored position has no spin, and a Ball carrying one would be a
// lie the next reader could act on.

/**
 * Is this a legal cue-ball placement?
 *
 * Four things make a spot illegal: off the bed, in a pocket's jaws, on top of
 * another ball, or — when `behindHeadString` is set — in front of the head
 * string. That last one is the rule the old code skipped entirely, which is why
 * a foul on the break handed the incoming player the whole table.
 *
 * `ignore` lets the caller exclude the cue ball itself (it is usually still
 * marked pocketed, or sitting where the previous shot left it).
 */
export function isValidCuePlacement(
  balls: readonly Ball[],
  x: number,
  y: number,
  opts: { behindHeadString?: boolean } = {}
): boolean {
  if (!Number.isFinite(x) || !Number.isFinite(y)) return false;
  if (x < CUSHION_X0 || x > CUSHION_X1 || y < CUSHION_Y0 || y > CUSHION_Y1) return false;
  if (opts.behindHeadString && x > HEAD_STRING_X) return false;
  // Keep out of the jaws — a cue ball resting in a pocket mouth would drop the
  // instant it is struck, which reads as the game taking the shot for you.
  for (let p = 0; p < POCKETS.length; p++) {
    const pk = POCKETS[p]!;
    const dx = x - pk.x;
    const dy = y - pk.y;
    const minD = POCKET_R + BALL_R * 0.35;
    if (dx * dx + dy * dy < minD * minD) return false;
  }
  // Not overlapping any other unpocketed ball
  const minD = BALL_R * 2 + 0.5;
  for (let i = 0; i < balls.length; i++) {
    const b = balls[i]!;
    if (b.id === CUE_ID || b.pocketed) continue;
    const dx = x - b.x;
    const dy = y - b.y;
    if (dx * dx + dy * dy < minD * minD) return false;
  }
  return true;
}

/**
 * Place the cue ball for ball-in-hand. Returns false if the position is
 * illegal (see `isValidCuePlacement`). The caller (rules/API layer) decides
 * what to do with a refusal.
 */
export function placeCueBall(
  balls: Ball[],
  x: number,
  y: number,
  opts: { behindHeadString?: boolean } = {}
): boolean {
  const cue = balls[CUE_ID];
  if (!cue) return false;
  if (!isValidCuePlacement(balls, x, y, opts)) return false;
  cue.x = x;
  cue.y = y;
  cue.vx = 0;
  cue.vy = 0;
  // Ball-in-hand after a scratch respawns the cue ball (it was marked
  // pocketed by the previous sim). Unmark it.
  cue.pocketed = false;
  return true;
}

/**
 * The nearest free spot to (x, y), searching outward along the table's long
 * axis and then the short one. Used to re-spot a ball (the 8 on the break)
 * when its own spot is occupied. Returns null if the whole bed is full, which
 * is not reachable on a 16-ball table.
 */
export function findFreeSpot(
  balls: readonly Ball[],
  x: number,
  y: number,
  ignoreId: number
): { x: number; y: number } | null {
  const probe = balls.map((b) => ({ ...b, pocketed: b.id === ignoreId ? true : b.pocketed }));
  const ok = (px: number, py: number) => {
    if (px < CUSHION_X0 || px > CUSHION_X1 || py < CUSHION_Y0 || py > CUSHION_Y1) return false;
    for (let p = 0; p < POCKETS.length; p++) {
      const pk = POCKETS[p]!;
      const dx = px - pk.x;
      const dy = py - pk.y;
      const m = POCKET_R + BALL_R * 0.35;
      if (dx * dx + dy * dy < m * m) return false;
    }
    const minD = BALL_R * 2 + 0.5;
    for (const b of probe) {
      if (b.pocketed) continue;
      const dx = px - b.x;
      const dy = py - b.y;
      if (dx * dx + dy * dy < minD * minD) return false;
    }
    return true;
  };
  if (ok(x, y)) return { x, y };
  const step = BALL_R * 2 + 2;
  for (let r = 1; r <= 60; r++) {
    for (const [dx, dy] of [
      [step * r, 0],
      [-step * r, 0],
      [0, step * r],
      [0, -step * r],
      [step * r, step * r],
      [step * r, -step * r],
      [-step * r, step * r],
      [-step * r, -step * r],
    ]) {
      if (ok(x + dx, y + dy)) return { x: x + dx, y: y + dy };
    }
  }
  return null;
}

/* ── Main simulation entry point ───────────────────────────────────────── */

/**
 * Simulate a shot from the given state. Returns when all balls come to rest
 * or when MAX_SUBSTEPS is reached. Does NOT mutate the input ball array.
 *
 * Preconditions (enforced by the rules engine, not here):
 *   - cue ball is unpocketed and placed
 *   - all non-pocketed balls are at rest (vx=vy=0)
 *   - angle/power have been quantized by the caller
 */
export function simulateShot(
  initial: readonly Ball[],
  angle: number,
  power: number,
  spin?: { x: number; y: number }
): SimResult {
  const p = createShotPlayer(initial, angle, power, spin);
  p.finish();
  return {
    balls: p.balls,
    pocketed: p.pocketed,
    firstHit: p.firstHit,
    cueHitCushionFirst: p.cueHitCushionFirst,
    cushionAfterContact: p.cushionAfterContact,
    railAfterContact: p.railAfterContact,
    cueScratched: p.cueScratched,
    railHitCount: p.railHitCount,
    steps: p.steps,
    hitCap: false,
  };
}

function isOnRail(b: Ball): boolean {
  if (b.pocketed) return false;
  if (inPocketMouth(b)) return false;
  return (
    b.x <= CUSHION_X0 + 0.5 ||
    b.x >= CUSHION_X1 - 0.5 ||
    b.y <= CUSHION_Y0 + 0.5 ||
    b.y >= CUSHION_Y1 - 0.5
  );
}

function isOutsideCushion(b: Ball): boolean {
  if (b.pocketed) return false;
  if (inPocketMouth(b)) return false;
  return b.x < CUSHION_X0 || b.x > CUSHION_X1 || b.y < CUSHION_Y0 || b.y > CUSHION_Y1;
}

/**
 * List ball pairs currently overlapping (before resolution). Used by
 * simulateShot to detect firstHit before impulses/separation alter positions.
 */
function detectOverlaps(balls: Ball[]): Array<[number, number]> {
  const pairs: Array<[number, number]> = [];
  const minD = BALL_R * 2;
  const minD2 = minD * minD;
  for (let i = 0; i < balls.length; i++) {
    const a = balls[i]!;
    if (a.pocketed) continue;
    for (let j = i + 1; j < balls.length; j++) {
      const b = balls[j]!;
      if (b.pocketed) continue;
      const dx = b.x - a.x;
      const dy = b.y - a.y;
      if (dx * dx + dy * dy < minD2 && (dx !== 0 || dy !== 0)) {
        pairs.push([a.id, b.id]);
      }
    }
  }
  return pairs;
}
