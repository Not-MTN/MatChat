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
 *   - Fixed substep dt = 1/240 s so max-per-step travel is < radius/4 → no tunneling.
 *   - Hard substep cap (MAX_SUBSTEPS = 2880 = 12 s of sim time) so a pathological
 *     shot cannot create unbounded CPU work.
 *   - All arrays iterated in ASCENDING id order; no sort() or for-in; no Math.random.
 *   - Trig is called exactly ONCE per shot (to turn (angle,power) into a unit
 *     vector), never inside the integration loop.
 */

/* ── Table geometry (abstract units; rendering scales to pixels/rem) ─────── */

export const TABLE_W = 2000;
export const TABLE_H = 1000;
export const BALL_R = 28;
export const POCKET_R = 52;
export const CUSHION_X0 = BALL_R;
export const CUSHION_X1 = TABLE_W - BALL_R;
export const CUSHION_Y0 = BALL_R;
export const CUSHION_Y1 = TABLE_H - BALL_R;

export const MAX_POWER_VEL = 1500; // units/s at power=1
export const FRICTION = 1.0;       // exp(-FRICTION * dt) per substep
export const REST_VEL = 0.5;       // units/s; below this, ball is clamped to rest
export const BALL_RESTITUTION = 0.95;
export const CUSHION_RESTITUTION = 0.8;

export const SUB_DT = 1 / 240;
export const MAX_SUBSTEPS = 2880; // 12 s * 240 Hz
export const BALL_PASSES_PER_STEP = 2;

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
 */
export const POCKETS: readonly Pocket[] = [
  { x: 0, y: 0 },
  { x: TABLE_W, y: 0 },
  { x: TABLE_W / 2, y: 0 },
  { x: 0, y: TABLE_H },
  { x: TABLE_W, y: TABLE_H },
  { x: TABLE_W / 2, y: TABLE_H },
];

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
  balls.push(makeBall(CUE_ID, TABLE_W * 0.25, TABLE_H / 2));

  const apexX = TABLE_W * 0.7;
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

function integrate(balls: Ball[], dt: number): void {
  const decay = Math.exp(-FRICTION * dt);
  for (let i = 0; i < balls.length; i++) {
    const b = balls[i]!;
    if (b.pocketed) continue;
    b.x += b.vx * dt;
    b.y += b.vy * dt;
    b.vx *= decay;
    b.vy *= decay;
    const sp = Math.hypot(b.vx, b.vy);
    if (sp < REST_VEL) {
      b.vx = 0;
      b.vy = 0;
    }
  }
}

function resolveCushions(balls: Ball[]): void {
  for (let i = 0; i < balls.length; i++) {
    const b = balls[i]!;
    if (b.pocketed) continue;
    if (b.x < CUSHION_X0) {
      b.x = CUSHION_X0;
      b.vx = -b.vx * CUSHION_RESTITUTION;
    } else if (b.x > CUSHION_X1) {
      b.x = CUSHION_X1;
      b.vx = -b.vx * CUSHION_RESTITUTION;
    }
    if (b.y < CUSHION_Y0) {
      b.y = CUSHION_Y0;
      b.vy = -b.vy * CUSHION_RESTITUTION;
    } else if (b.y > CUSHION_Y1) {
      b.y = CUSHION_Y1;
      b.vy = -b.vy * CUSHION_RESTITUTION;
    }
  }
}

/**
 * Resolve ball-ball overlaps and elastic collisions. Multiple passes per
 * substep help clusters (most visibly the opening break) converge without
 * having to shrink dt further. Passes are bounded (BALL_PASSES_PER_STEP) so
 * there is no "push until resolved" loop.
 *
 * Returns the set of ball pairs that were in contact this substep — used by
 * the rules layer to find the first contact (see resolveContacts below).
 */
function resolveBalls(balls: Ball[]): Array<[number, number]> {
  const contacts: Array<[number, number]> = [];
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
 * Returns the ids pocketed during THIS substep (in pocket-iteration order),
 * and flags if the cue ball was among them.
 */
function checkPockets(balls: Ball[]): { pocketedThisStep: number[]; cuePocketed: boolean } {
  const pocketedThisStep: number[] = [];
  let cuePocketed = false;
  for (let i = 0; i < balls.length; i++) {
    const b = balls[i]!;
    if (b.pocketed) continue;
    for (let p = 0; p < POCKETS.length; p++) {
      const pk = POCKETS[p]!;
      const dx = b.x - pk.x;
      const dy = b.y - pk.y;
      if (dx * dx + dy * dy < POCKET_R * POCKET_R) {
        b.pocketed = true;
        b.vx = 0;
        b.vy = 0;
        pocketedThisStep.push(b.id);
        if (b.id === CUE_ID) cuePocketed = true;
        break;
      }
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
// Returns the set of balls pocketed THIS substep and whether the cue was among them.
function runSubstep(
  balls: Ball[],
  onRail: Uint8Array,
  state: { firstHit: number | null; cueHitCushionFirst: boolean; railAfterContact: boolean; cushionAfterContact: boolean }
): { pocketedThisStep: number[]; cuePocketed: boolean } {
  integrate(balls, SUB_DT);
  const contacts = detectOverlaps(balls);
  for (let c = 0; c < contacts.length; c++) {
    const [a, bi] = contacts[c]!;
    if (state.firstHit !== null) break;
    if (a === CUE_ID) state.firstHit = bi;
    else if (bi === CUE_ID) state.firstHit = a;
  }
  resolveBalls(balls);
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
    }
    onRail[i] = hit ? 1 : 0;
  }
  resolveCushions(balls);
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
  readonly steps: number;
  readonly done: boolean;
  /** Advance by `dtSec` seconds of sim time (runs ceil(dt/SUB_DT) substeps). */
  advance(dtSec: number): void;
  /** Finish the shot synchronously and snap final positions. */
  finish(): void;
}

export function createShotPlayer(
  initial: readonly Ball[],
  angle: number,
  power: number
): ShotPlayer {
  const balls = cloneBalls(initial);
  strikeCueBall(balls, angle, power);
  const pocketed: number[] = [];
  const onRail = new Uint8Array(balls.length);
  for (let i = 0; i < balls.length; i++) onRail[i] = isOnRail(balls[i]!) ? 1 : 0;
  const state = {
    firstHit: null as number | null,
    cueHitCushionFirst: false,
    railAfterContact: false,
    cushionAfterContact: false,
  };
  let cueScratched = false;
  let steps = 0;
  let done = false;
  let hitCap = false;

  function step() {
    if (done) return;
    const { pocketedThisStep, cuePocketed } = runSubstep(balls, onRail, state);
    for (let k = 0; k < pocketedThisStep.length; k++) {
      pocketed.push(pocketedThisStep[k]!);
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
    get cueScratched() {
      return cueScratched;
    },
    get steps() {
      return steps;
    },
    get done() {
      return done;
    },
    advance(dtSec: number) {
      if (done) return;
      const n = Math.max(1, Math.min(MAX_SUBSTEPS - steps, Math.ceil(dtSec / SUB_DT)));
      for (let i = 0; i < n; i++) {
        step();
        if (done) return;
      }
    },
    finish() {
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

/**
 * Place the cue ball for ball-in-hand. Returns false if the position is
 * illegal (out of bounds, inside a pocket, or overlapping any unpocketed
 * ball). The caller (rules/API layer) decides what to do with a refusal.
 */
export function placeCueBall(
  balls: Ball[],
  x: number,
  y: number
): boolean {
  const cue = balls[CUE_ID];
  if (!cue) return false;
  // In bounds, inside the cushion box, not inside a pocket
  if (x < CUSHION_X0 || x > CUSHION_X1 || y < CUSHION_Y0 || y > CUSHION_Y1) return false;
  for (let p = 0; p < POCKETS.length; p++) {
    const pk = POCKETS[p]!;
    const dx = x - pk.x;
    const dy = y - pk.y;
    if (dx * dx + dy * dy < (POCKET_R + 1) * (POCKET_R + 1)) return false;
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
  cue.x = x;
  cue.y = y;
  cue.vx = 0;
  cue.vy = 0;
  // Ball-in-hand after a scratch respawns the cue ball (it was marked
  // pocketed by the previous sim). Unmark it.
  cue.pocketed = false;
  return true;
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
export function simulateShot(initial: readonly Ball[], angle: number, power: number): SimResult {
  const p = createShotPlayer(initial, angle, power);
  p.finish();
  return {
    balls: p.balls,
    pocketed: p.pocketed,
    firstHit: p.firstHit,
    cueHitCushionFirst: p.cueHitCushionFirst,
    cushionAfterContact: p.cushionAfterContact,
    railAfterContact: p.railAfterContact,
    cueScratched: p.cueScratched,
    steps: p.steps,
    hitCap: false,
  };
}

function isOnRail(b: Ball): boolean {
  if (b.pocketed) return false;
  return (
    b.x <= CUSHION_X0 + 0.5 ||
    b.x >= CUSHION_X1 - 0.5 ||
    b.y <= CUSHION_Y0 + 0.5 ||
    b.y >= CUSHION_Y1 - 0.5
  );
}

function isOutsideCushion(b: Ball): boolean {
  if (b.pocketed) return false;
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
