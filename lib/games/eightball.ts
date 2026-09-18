import { z } from "zod";
import {
  BALL_IDS,
  CUE_ID,
  EIGHT_ID,
  NUM_BALLS,
  POCKETS,
  TABLE_H,
  TABLE_W,
  CUSHION_X0,
  CUSHION_X1,
  CUSHION_Y0,
  CUSHION_Y1,
  POCKET_R,
  BALL_R,
  initialBalls,
  placeCueBall,
  quantizeAngle,
  quantizePos,
  quantizePower,
  simulateShot,
  type Ball,
} from "./pool/physics";
import {
  GAME_STATE_VERSION,
  otherSeat,
  type ApplyResult,
  type GameEngine,
  type Seat,
  type StateEnvelope,
} from "./types";

/**
 * 8-ball pool engine.
 *
 * LAYERING (Phase 6 §10): this file is rules + state. It imports the pure
 * physics module, feeds it a quantified shot, reads back the SimResult, and
 * decides foul / group / win / turn. It never imports the database, React, or
 * server-only modules — same shape as tictactoe.ts and connect4.ts so that
 * the same engine runs in both environments.
 *
 * BALL NUMBERING:
 *   0    = cue
 *   1..7 = solids
 *   8    = eight (black)
 *   9..15 = stripes
 */

/* ── Constants ─────────────────────────────────────────────────────────── */

/** Maximum number of shot entries stored in state.shots */
const MAX_SHOTS_LOG = 100;

export type Group = "solids" | "stripes";

const SOLIDS: ReadonlySet<number> = new Set([1, 2, 3, 4, 5, 6, 7]);
const STRIPES: ReadonlySet<number> = new Set([9, 10, 11, 12, 13, 14, 15]);
const OBJECT_BALLS: ReadonlySet<number> = new Set([
  1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14, 15,
]);

function isSolid(id: number): boolean {
  return SOLIDS.has(id);
}
function isStripe(id: number): boolean {
  return STRIPES.has(id);
}
function groupOf(id: number): Group | null {
  if (isSolid(id)) return "solids";
  if (isStripe(id)) return "stripes";
  return null;
}

/* ── Wire (move) schema ────────────────────────────────────────────────── */

const angleSchema = z.number().finite().min(-Math.PI * 4).max(Math.PI * 4);
const powerSchema = z.number().finite().min(0).max(1);
const coordSchema = z.number().finite();

/**
 * The ONE input a client may send. Strict: any extra key is rejected, so a
 * client cannot smuggle a winner, pocket list, final position, or velocity.
 *
 * cueBallX/cueBallY are ONLY accepted when state.ballInHand is true; the
 * server validates that in applyMove rather than in zod because it depends
 * on state. They appear in the schema because the SHAPE of a ball-in-hand
 * move legitimately carries them; they are ignored (refused) when the game
 * is not in ball-in-hand mode.
 */
export const eightBallMoveSchema = z.strictObject({
  angle: angleSchema,
  power: powerSchema,
  cueBallX: coordSchema.optional(),
  cueBallY: coordSchema.optional(),
});

export type EightBallMove = z.infer<typeof eightBallMoveSchema>;

/* ── State shape ───────────────────────────────────────────────────────── */

export interface BallState {
  id: number;
  x: number;
  y: number;
  p: 0 | 1; // pocketed
}

export interface ShotRecord {
  a: number;    // quantized angle
  pw: number;   // quantized power
  cx?: number;  // cue-ball placement if ball-in-hand
  cy?: number;
  pk: number[]; // pocketed this shot (ids, in order)
  foul?: string;
}

export interface EightBallState extends StateEnvelope {
  /** Seat whose turn it is. */
  turn: Seat;
  /** Balls 0..15. Position is only meaningful when p === 0. */
  balls: BallState[];
  /**
   * Group assignment. null while the table is open (break and any play
   * before a legal ball of one group is pocketed). Once set, maps each seat
   * to the group they must clear before the 8.
   */
  groups: null | { solids: Seat; stripes: Seat };
  /** True only for the very first shot (the break). */
  isBreak: boolean;
  /** True if the current player must place the cue ball before shooting. */
  ballInHand: boolean;
  /** Human-readable reason for the last foul (for the card status line). */
  lastFoul: string | null;
  /** Append-only log of shots; last entry is the most recent. */
  shots: ShotRecord[];
}

/* ── Helpers ───────────────────────────────────────────────────────────── */

function ballStatesToPhysics(bs: BallState[]): Ball[] {
  const out: Ball[] = [];
  for (let i = 0; i < bs.length; i++) {
    const s = bs[i]!;
    out.push({
      id: s.id,
      x: s.x,
      y: s.y,
      vx: 0,
      vy: 0,
      pocketed: s.p === 1,
    });
  }
  return out;
}

function physicsToBallStates(phy: readonly Ball[]): BallState[] {
  const out: BallState[] = new Array(phy.length);
  for (let i = 0; i < phy.length; i++) {
    const b = phy[i]!;
    out[i] = { id: b.id, x: b.x, y: b.y, p: b.pocketed ? 1 : 0 };
  }
  return out;
}

function initialBallStates(): BallState[] {
  return physicsToBallStates(initialBalls());
}

function playerGroup(state: EightBallState, seat: Seat): Group | null {
  if (!state.groups) return null;
  return state.groups.solids === seat ? "solids" : "stripes";
}

function playerHasClearedGroup(state: EightBallState, seat: Seat): boolean {
  const g = playerGroup(state, seat);
  if (g === null) return false;
  const set = g === "solids" ? SOLIDS : STRIPES;
  for (const b of state.balls) {
    if (set.has(b.id) && b.p === 0) return false;
  }
  return true;
}

/* ── Validation of ball-in-hand placement area ────────────────────────── */

function isValidPlacementArea(x: number, y: number, balls: BallState[]): boolean {
  // MVP simplification: ball-in-hand is anywhere on the table (no head-string
  // restriction after break). We still enforce: in bounds, not in a pocket,
  // not overlapping any unpocketed object ball.
  if (x < CUSHION_X0 || x > CUSHION_X1 || y < CUSHION_Y0 || y > CUSHION_Y1) return false;
  for (let p = 0; p < POCKETS.length; p++) {
    const pk = POCKETS[p]!;
    const dx = x - pk.x;
    const dy = y - pk.y;
    if (dx * dx + dy * dy < (POCKET_R + 1) * (POCKET_R + 1)) return false;
  }
  const minD = BALL_R * 2 + 0.5;
  for (const b of balls) {
    if (b.id === CUE_ID || b.p === 1) continue;
    const dx = x - b.x;
    const dy = y - b.y;
    if (dx * dx + dy * dy < minD * minD) return false;
  }
  return true;
}

/* ── The engine ────────────────────────────────────────────────────────── */

export const eightBall: GameEngine<EightBallState, EightBallMove> = {
  kind: "eightball" as const,
  label: "8-Ball Pool",
  icon: "🎱",
  moveSchema: eightBallMoveSchema,
  maxStateBytes: 16384,

  initialState(): EightBallState {
    return {
      v: GAME_STATE_VERSION,
      turn: 0,
      balls: initialBallStates(),
      groups: null,
      isBreak: true,
      ballInHand: false,
      lastFoul: null,
      shots: [],
      result: null,
    };
  },

  seatOf(state): Seat | null {
    return state.result ? null : state.turn;
  },

  applyMove(state, move, seat): ApplyResult<EightBallState> {
    if (state.result) return { ok: false, reason: "game-over" };
    if (seat !== state.turn) return { ok: false, reason: "not-your-turn" };

    // Envelope sanity
    if (
      state.v !== GAME_STATE_VERSION ||
      !Array.isArray(state.balls) ||
      state.balls.length !== NUM_BALLS ||
      !Array.isArray(state.shots)
    ) {
      return { ok: false, reason: "invalid-move" };
    }
    for (const b of state.balls) {
      if (
        !b ||
        typeof b.id !== "number" ||
        b.id < 0 ||
        b.id >= NUM_BALLS ||
        typeof b.x !== "number" ||
        typeof b.y !== "number" ||
        (b.p !== 0 && b.p !== 1)
      ) {
        return { ok: false, reason: "invalid-move" };
      }
    }

    // Quantize inputs (defense against last-bit-float weirdness)
    const angle = quantizeAngle(move.angle);
    const powerQ = quantizePower(move.power);
    if (powerQ <= 0) return { ok: false, reason: "invalid-move" }; // zero-power shot is nothing

    // Load physics state
    const phy = ballStatesToPhysics(state.balls);

    // Handle cue ball placement for ball-in-hand
    if (state.ballInHand) {
      if (move.cueBallX === undefined || move.cueBallY === undefined) {
        return { ok: false, reason: "invalid-move" };
      }
      const cx = quantizePos(move.cueBallX);
      const cy = quantizePos(move.cueBallY);
      if (!isValidPlacementArea(cx, cy, state.balls)) {
        return { ok: false, reason: "invalid-move" };
      }
      const placed = placeCueBall(phy, cx, cy);
      if (!placed) return { ok: false, reason: "invalid-move" };
    } else {
      // Not ball-in-hand: client must not send cueBallX/Y
      if (move.cueBallX !== undefined || move.cueBallY !== undefined) {
        return { ok: false, reason: "invalid-move" };
      }
      // Cue ball must be present (unpocketed) on the table
      const cue = phy[CUE_ID]!;
      if (cue.pocketed) {
        // Stored state is inconsistent — refuse rather than crash
        return { ok: false, reason: "invalid-move" };
      }
    }

    // Run physics
    const sim = simulateShot(phy, angle, powerQ);

    // Classify the result
    const pocketedCue = sim.cueScratched;
    const pocketedObjects = sim.pocketed.filter((id) => id !== CUE_ID);
    const pocketedEight = pocketedObjects.includes(EIGHT_ID);

    // Foul detection (in evaluation order — first matching foul is the reason)
    let foul: string | null = null;
    if (powerQ <= 0) foul = "no-shot";
    else if (pocketedCue) foul = "scratch";
    else if (sim.firstHit === null) foul = "no-contact";
    else {
      // On the break: first hit must be any rack ball (any of 1..15) — not the
      // cushion first. sim.firstHit is already set to the first contacted
      // object ball or null; null is the no-contact case above.
      const firstId = sim.firstHit;
      const myGroup = playerGroup(state, seat);
      const onEight = myGroup !== null && playerHasClearedGroup(state, seat);

      if (state.groups === null && !state.isBreak) {
        // Open table (post-break, not yet assigned): first hit must be an
        // object ball that is NOT the 8, unless player is shooting the 8
        // (which requires clearing their group first — so 8-first is always
        // a foul here).
        if (firstId === EIGHT_ID) foul = "hit-eight-first";
      } else if (onEight) {
        // Shooting the 8: must hit the 8 first
        if (firstId !== EIGHT_ID) foul = "not-hitting-eight";
      } else if (myGroup !== null) {
        // Must hit own group first
        const ownSet = myGroup === "solids" ? SOLIDS : STRIPES;
        if (!ownSet.has(firstId)) foul = "wrong-group-first";
      }
      // Break: any ball-first contact is fine (firstHit !== null means a
      // rack ball was hit). Cushion-first is already captured above by
      // firstHit === null (no-contact).
    }

    // "No rail after contact": if we didn't foul yet, and no ball was
    // pocketed, and no ball hit a cushion after first contact, it's a foul.
    if (!foul && pocketedObjects.length === 0 && !sim.railAfterContact) {
      foul = "no-rail";
    }
    // On the break: pocketing the cue (scratch) is already handled above.
    // If no object ball was hit AND no ball hit a rail — that's also covered
    // (foul = no-contact). However on a legal break at least one ball must
    // be pocketed OR four balls must hit a rail. We simplify: break is legal
    // if any ball is pocketed OR any ball hit a rail after contact (which
    // for the break is true for most any real hit). If we have pocketedCue
    // we already called scratch. If pocketedObjects.length>0, fine. If
    // railAfterContact, fine. Else "no-rail" foul already applied above.

    // Determine win/loss for eight-ball pocketing
    let winSeat: Seat | null = null;
    let reason: string | undefined;
    let finished = false;

    const myGroup = playerGroup(state, seat);
    const onEight = myGroup !== null && playerHasClearedGroup(state, seat);

    if (pocketedEight) {
      if (onEight && !foul) {
        // Legal 8-ball pocketing
        finished = true;
        winSeat = seat;
        reason = "eight";
      } else {
        // 8-ball pocketed illegally (early pocketing, or fouled on the shot)
        finished = true;
        winSeat = otherSeat(seat);
        reason = "eight-foul";
      }
    }

    // Build post-shot ball state (Cue ball handling after scratch)
    const finalBalls = physicsToBallStates(sim.balls);

    // After a scratch, respawn logic: the cue ball was pocketed. It stays
    // marked pocketed in the final state (so the client's board shows it
    // gone), and ballInHand is true for the next player. On the next shot,
    // the client sends cueBallX/Y and placeCueBall() is called, which
    // unmarks pocketed.
    let nextBallInHand = false;
    if (pocketedCue && !finished) {
      nextBallInHand = true;
      // Keep cue marked p=1; placeCueBall will unmark it on the next shot.
    } else {
      // Ensure cue is unpocketed if it wasn't scratched
      const cueBs = finalBalls[CUE_ID]!;
      if (cueBs.p === 1 && !pocketedCue) {
        // Defensive: physics didn't mark cue pocketed but ended p=1 — should
        // not happen, but repair: snap back on table (shouldn't happen).
        cueBs.p = 0;
      }
    }

    // Assign groups on open-table play (first legal pocket).
    let nextGroups = state.groups;
    if (!foul && !finished && state.groups === null && !state.isBreak && pocketedObjects.length > 0) {
      // First legal pocket of a non-8 ball assigns groups. If both solids
      // and stripes went in (rare but possible), the shooter's group is
      // whichever came first (the first ball legally down).
      const firstDown = pocketedObjects.find((id) => id !== EIGHT_ID);
      if (firstDown !== undefined) {
        const g = groupOf(firstDown);
        if (g === "solids") {
          nextGroups = { solids: seat, stripes: otherSeat(seat) };
        } else if (g === "stripes") {
          nextGroups = { stripes: seat, solids: otherSeat(seat) };
        }
      }
    }
    // On the break: pocketing a ball does NOT assign groups (table stays
    // open); the breaker continues their turn if they didn't foul.
    if (state.isBreak && !finished) {
      nextGroups = null;
    }

    // Determine next turn:
    //   - Foul → turn changes, opponent has ball-in-hand
    //   - Win → game over
    //   - Otherwise, continue turn if player pocketed one of their own
    //     (or, on open table / break, pocketed any object ball legally)
    let nextTurn: Seat = state.turn;
    let nextFoulMsg: string | null = null;

    if (finished) {
      nextTurn = otherSeat(seat); // value is inert (result set)
    } else if (foul) {
      nextTurn = otherSeat(seat);
      nextBallInHand = true;
      nextFoulMsg = foul;
    } else {
      // No foul. Does the player continue?
      let continueTurn = false;
      if (state.isBreak) {
        // Break: continue if any ball pocketed legally (cue didn't scratch,
        // and some object went down)
        continueTurn = pocketedObjects.length > 0;
      } else if (state.groups === null) {
        // Open table: continue if pocketed any object ball legally
        continueTurn = pocketedObjects.length > 0 && !pocketedObjects.includes(EIGHT_ID);
      } else {
        // Assigned table: continue if pocketed one of player's own group
        const ownSet = myGroup === "solids" ? SOLIDS : STRIPES;
        continueTurn = pocketedObjects.some((id) => ownSet.has(id));
        // If player is on the eight and pocketed the eight legally,
        // `finished` is true above and we don't reach here.
      }
      if (!continueTurn) nextTurn = otherSeat(seat);
    }

    // Append shot record
    const shotsLog = state.shots.slice();
    const rec: ShotRecord = {
      a: angle,
      pw: powerQ,
      pk: sim.pocketed.slice(),
    };
    if (state.ballInHand && move.cueBallX !== undefined && move.cueBallY !== undefined) {
      rec.cx = quantizePos(move.cueBallX);
      rec.cy = quantizePos(move.cueBallY);
    }
    if (nextFoulMsg) rec.foul = nextFoulMsg;
    shotsLog.push(rec);
    if (shotsLog.length > MAX_SHOTS_LOG) shotsLog.splice(0, shotsLog.length - MAX_SHOTS_LOG);

    const nextState: EightBallState = {
      v: state.v,
      turn: nextTurn,
      balls: finalBalls,
      groups: nextGroups,
      isBreak: false, // break only the first shot of the game
      ballInHand: nextBallInHand && !finished,
      lastFoul: nextFoulMsg,
      shots: shotsLog,
      result: finished
        ? {
            winner: winSeat,
            reason: reason ?? "eight",
          }
        : null,
    };

    return {
      ok: true,
      state: nextState,
      finished,
      winnerSeat: winSeat,
      reason,
    };
  },
};

/* ── Convenience exports for the UI ───────────────────────────────────── */

/** Parse an opaque wire state into EightBallState (or null if malformed). */
export function eightBallFromState(raw: Record<string, unknown>): EightBallState | null {
  if (!raw || typeof raw !== "object") return null;
  if ((raw as { v?: unknown }).v !== GAME_STATE_VERSION) return null;
  const balls = (raw as { balls?: unknown }).balls;
  if (!Array.isArray(balls)) return null;
  // Light validation only — the real gate is applyMove's envelope check.
  return raw as unknown as EightBallState;
}

export const EIGHTBALL_CONSTANTS = {
  TABLE_W,
  TABLE_H,
  BALL_R,
  POCKET_R,
  CUSHION_X0,
  CUSHION_X1,
  CUSHION_Y0,
  CUSHION_Y1,
  POCKETS: POCKETS as ReadonlyArray<{ x: number; y: number }>,
  BALL_IDS,
  CUE_ID,
  EIGHT_ID,
  SOLIDS: [...SOLIDS],
  STRIPES: [...STRIPES],
  OBJECT_BALLS: [...OBJECT_BALLS],
  isSolid,
  isStripe,
  groupOf,
} as const;
