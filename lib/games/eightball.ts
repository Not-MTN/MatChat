import { z } from "zod";
import {
  BALL_IDS,
  CUE_ID,
  EIGHT_ID,
  FOOT_SPOT_X,
  HEAD_STRING_X,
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
  findFreeSpot,
  initialBalls,
  isValidCuePlacement,
  placeCueBall,
  quantizeAngle,
  quantizePos,
  quantizePower,
  quantizeSpin,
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
 *
 * ── THE RULEBOOK THIS IMPLEMENTS ─────────────────────────────────────────
 * WPA-style 8-ball, the version played in halls and on TV, with two
 * deliberate simplifications (both noted where they bite):
 *
 *   1. The break is taken from behind the head string, and it is only legal if
 *      a ball is pocketed OR at least four balls are driven to a cushion. An
 *      illegal break is a foul.
 *   2. BALL-IN-HAND HAS TWO SIZES, and this is the rule the engine used to get
 *      wrong. After a foul during normal play the incoming player has the
 *      whole table. After a foul ON THE BREAK they have only the kitchen —
 *      behind the head string — and may not strike a kitchen ball first. The
 *      old engine gave the whole table every time, so a scratch on the break
 *      let the incoming player drop the cue on the 8-ball's doorstep.
 *   3. The 8 on the break is spotted, not a loss: potting it does not end the
 *      game either way, it goes back on the foot spot and play continues.
 *
 * Not implemented (would need shot-by-shot refereeing this engine cannot see):
 * push-outs, three consecutive fouls, and the "cue must leave the kitchen and
 * return" clause — here a kitchen shot simply must first contact a ball that
 * was outside the kitchen when the shot was taken.
 */

/* ── Constants ─────────────────────────────────────────────────────────── */

/** Maximum number of shot entries stored in state.shots */
const MAX_SHOTS_LOG = 100;

/** Balls that must reach a cushion for a break to count as legal. */
export const BREAK_RAIL_MIN = 4;

export type Group = "solids" | "stripes";

/**
 * How much of the table a ball-in-hand placement covers.
 *   "table"   — anywhere on the bed (a foul during normal play)
 *   "kitchen" — behind the head string only (a foul on the break)
 */
export type BallInHandZone = "table" | "kitchen";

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
 * English, as a fraction of the tip's offset from the cue ball's centre:
 * (0,0) is dead centre, +y is above centre (follow), -y below (draw), and
 * +/-x is the sides. Bounded to the whole ball here so a slider overshoot is
 * a rejection rather than a silent clamp; `quantizeSpin` then maps the usable
 * part of that range onto a 1/32 grid and caps it at MAX_SPIN_OFFSET, because
 * a tip physically cannot strike the very edge of the ball.
 */
const spinSchema = z.number().finite().min(-1).max(1);

/**
 * The ONE input a client may send. Strict: any extra key is rejected, so a
 * client cannot smuggle a winner, pocket list, final position, or velocity.
 *
 * cueBallX/cueBallY are ONLY accepted when state.ballInHand is true; the
 * server validates that in applyMove rather than in zod because it depends
 * on state. They appear in the schema because the SHAPE of a ball-in-hand
 * move legitimately carries them; they are refused when the game is not in
 * ball-in-hand mode, and on the opening break they are OPTIONAL — omitting
 * them means "break from the head spot where the cue already sits".
 */
export const eightBallMoveSchema = z.strictObject({
  angle: angleSchema,
  power: powerSchema,
  spinX: spinSchema.optional(),
  spinY: spinSchema.optional(),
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
  /**
   * English, when the shot had any. Absent rather than 0 on the overwhelming
   * majority of shots, so a centred strike costs the log nothing — the shots
   * array is bounded but it still lives inside a byte-capped state envelope.
   */
  sx?: number;
  sy?: number;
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
  /**
   * Which part of the table that placement covers. Absent (or "table") on any
   * state written before this rule existed, which is why it is optional: an
   * in-flight game from the old engine keeps playing, it just gets the whole
   * table for the remainder of the hand it is already in.
   */
  bih?: BallInHandZone;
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

/** Which zone a ball-in-hand placement covers, defaulting old states to the table. */
export function bihZoneOf(state: Pick<EightBallState, "ballInHand" | "bih">): BallInHandZone | null {
  if (!state.ballInHand) return null;
  return state.bih === "kitchen" ? "kitchen" : "table";
}

/**
 * Is (x, y) a legal cue placement for this state?
 *
 * One source of truth for both the server's verdict and the board's validity
 * ring — the client must never show "you may place here" for a spot the server
 * is about to refuse, because that is a tap that dies.
 */
export function canPlaceCueBall(
  state: Pick<EightBallState, "balls" | "ballInHand" | "bih">,
  x: number,
  y: number
): boolean {
  const zone = bihZoneOf(state);
  if (zone === null) return false;
  const behindHeadString = zone === "kitchen";
  return isValidCuePlacement(ballStatesToPhysics(state.balls), x, y, { behindHeadString });
}

/**
 * Does the kitchen actually have room? A foul on the break hands over the
 * kitchen, and if every spot behind the head string is blocked the honest
 * answer is "then take the table" — a rule that can produce an unplayable
 * position is worse than the rule it enforces.
 */
function kitchenHasRoom(balls: readonly Ball[]): boolean {
  const step = BALL_R;
  for (let x = CUSHION_X0; x <= HEAD_STRING_X; x += step) {
    for (let y = CUSHION_Y0; y <= CUSHION_Y1; y += step) {
      if (isValidCuePlacement(balls, x, y, { behindHeadString: true })) return true;
    }
  }
  return false;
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
      // The opening break is itself a ball-in-hand behind the head string —
      // that is where a real game starts, and it costs nothing to say so.
      // The placement is OPTIONAL on this shot (see applyMove), so "just
      // break" still works.
      ballInHand: true,
      bih: "kitchen",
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
    // English quantizes the same way on the client, so both sides derive the
    // identical 1/32-grid value and the replay cannot drift from the result.
    const spinX = quantizeSpin(move.spinX ?? 0);
    const spinY = quantizeSpin(move.spinY ?? 0);

    // Load physics state
    const phy = ballStatesToPhysics(state.balls);

    // Where every ball sits BEFORE the shot — the kitchen rule judges first
    // contact against the table as it was, not as the balls end up.
    const preShotX = new Map<number, number>();
    for (const b of phy) preShotX.set(b.id, b.x);

    // A ball-in-hand zone the incoming player cannot actually use is not a
    // zone: fall back to the table rather than handing over a dead position.
    const wantedZone = bihZoneOf(state);
    const zone: BallInHandZone | null =
      wantedZone === "kitchen" && !kitchenHasRoom(phy) ? "table" : wantedZone;

    // Handle cue ball placement for ball-in-hand
    if (zone !== null) {
      const supplied = move.cueBallX !== undefined && move.cueBallY !== undefined;
      if (supplied) {
        const cx = quantizePos(move.cueBallX!);
        const cy = quantizePos(move.cueBallY!);
        if (!isValidCuePlacement(phy, cx, cy, { behindHeadString: zone === "kitchen" })) {
          return { ok: false, reason: "invalid-move" };
        }
        if (!placeCueBall(phy, cx, cy, { behindHeadString: zone === "kitchen" })) {
          return { ok: false, reason: "invalid-move" };
        }
      } else if (state.isBreak) {
        // Breaking from the head spot is legal by definition — the rack's own
        // opening frame puts the cue behind the head string. Not supplying a
        // placement means "break from where it is".
        const cue = phy[CUE_ID]!;
        if (cue.pocketed || !placeCueBall(phy, cue.x, cue.y, { behindHeadString: true })) {
          return { ok: false, reason: "invalid-move" };
        }
      } else {
        return { ok: false, reason: "invalid-move" };
      }
    } else {
      // Not ball-in-hand: client must not send cueBallX/Y
      if (move.cueBallX !== undefined || move.cueBallY !== undefined) {
        return { ok: false, reason: "invalid-move" };
      }
      // Cue ball must be present (unpocketed) on the table. If a stored state
      // somehow has a pocketed cue and no ball-in-hand, heal it onto the head
      // spot rather than refusing forever — a game that can never be played
      // again is worse than a slightly generous placement.
      const cue = phy[CUE_ID]!;
      if (cue.pocketed) {
        const spot =
          findFreeSpot(phy, HEAD_STRING_X, TABLE_H / 2, CUE_ID) ??
          findFreeSpot(phy, TABLE_W / 2, TABLE_H / 2, CUE_ID);
        if (!spot || !placeCueBall(phy, spot.x, spot.y)) {
          return { ok: false, reason: "invalid-move" };
        }
      }
    }

    // Run physics
    const sim = simulateShot(phy, angle, powerQ, { x: spinX, y: spinY });

    // Classify the result
    const pocketedCue = sim.cueScratched;
    const pocketedObjects = sim.pocketed.filter((id) => id !== CUE_ID);
    const pocketedEight = pocketedObjects.includes(EIGHT_ID);

    const myGroup = playerGroup(state, seat);
    const onEight = myGroup !== null && playerHasClearedGroup(state, seat);

    // Foul detection (in evaluation order — first matching foul is the reason)
    let foul: string | null = null;
    if (state.isBreak) {
      // ── THE BREAK ────────────────────────────────────────────────────────
      if (pocketedCue) foul = "scratch";
      else if (sim.firstHit === null) foul = "no-contact";
      else if (pocketedObjects.length === 0 && sim.railHitCount < BREAK_RAIL_MIN) {
        // Four balls to a rail, or a ball down. Anything less is a safety
        // disguised as a break, and the incoming player gets the kitchen.
        foul = "illegal-break";
      }
    } else {
      if (pocketedCue) foul = "scratch";
      else if (sim.firstHit === null) foul = "no-contact";
      else {
        const firstId = sim.firstHit;
        if (zone === "kitchen") {
          // Behind the head string you may not strike a kitchen ball first.
          const fx = preShotX.get(firstId);
          if (fx !== undefined && fx <= HEAD_STRING_X) foul = "hit-kitchen-first";
        }
        if (!foul) {
          if (state.groups === null) {
            // Open table: anything but the 8 is a legal first contact.
            if (firstId === EIGHT_ID) foul = "hit-eight-first";
          } else if (onEight) {
            if (firstId !== EIGHT_ID) foul = "not-hitting-eight";
          } else {
            const ownSet = myGroup === "solids" ? SOLIDS : STRIPES;
            if (!ownSet.has(firstId)) foul = "wrong-group-first";
          }
        }
      }
      // Nothing down and nothing driven to a rail after contact.
      if (!foul && pocketedObjects.length === 0 && !sim.railAfterContact) {
        foul = "no-rail";
      }
    }

    // ── THE 8-BALL ──────────────────────────────────────────────────────────
    let winSeat: Seat | null = null;
    let reason: string | undefined;
    let finished = false;

    if (pocketedEight) {
      if (state.isBreak) {
        // The 8 on the break is neither a win nor a loss: it is spotted and
        // play carries on. (WPA lets the breaker re-rack instead; spotting is
        // the version that does not need a second consent.)
      } else if (onEight && !foul) {
        finished = true;
        winSeat = seat;
        reason = "eight";
      } else {
        // Down too early, or down on a foul: the shooter loses on the spot.
        finished = true;
        winSeat = otherSeat(seat);
        reason = onEight ? "eight-foul" : "eight-early";
      }
    }

    // Build post-shot ball state
    const finalBalls = physicsToBallStates(sim.balls);

    // Re-spot an 8 potted on the break: foot spot if it is free, otherwise the
    // nearest free spot. It comes back on the table and stays in play.
    if (state.isBreak && pocketedEight && !finished) {
      const eight = finalBalls[EIGHT_ID]!;
      const spot = findFreeSpot(
        finalBalls.map((b) => ({ id: b.id, x: b.x, y: b.y, vx: 0, vy: 0, pocketed: b.p === 1 })),
        FOOT_SPOT_X,
        TABLE_H / 2,
        EIGHT_ID
      );
      if (spot) {
        eight.x = spot.x;
        eight.y = spot.y;
        eight.p = 0;
      }
    }

    // Cue ball after a scratch: it stays marked pocketed so the board shows it
    // gone, and the incoming player's placement revives it.
    let nextZone: BallInHandZone | null = null;
    if (pocketedCue && !finished) {
      // placeCueBall unmarks it on the next shot.
    } else {
      const cueBs = finalBalls[CUE_ID]!;
      if (cueBs.p === 1 && !pocketedCue) cueBs.p = 0;
    }

    // Assign groups on open-table play (first legal pot after the break).
    let nextGroups = state.groups;
    if (
      !foul &&
      !finished &&
      state.groups === null &&
      !state.isBreak &&
      pocketedObjects.length > 0
    ) {
      const firstDown = pocketedObjects.find((id) => id !== EIGHT_ID);
      if (firstDown !== undefined) {
        const g = groupOf(firstDown);
        if (g === "solids") nextGroups = { solids: seat, stripes: otherSeat(seat) };
        else if (g === "stripes") nextGroups = { stripes: seat, solids: otherSeat(seat) };
      }
    }
    // Potting on the break never assigns a group — the table stays open.
    if (state.isBreak && !finished) nextGroups = null;

    // ── TURN ────────────────────────────────────────────────────────────────
    let nextTurn: Seat = state.turn;
    let nextFoulMsg: string | null = null;

    if (finished) {
      nextTurn = otherSeat(seat); // inert: result is set
      // Record the foul even though the game is over: "you won, they scratched
      // on the 8" and "you won, they sank it clean" are the same result with
      // different stories, and the shot log is the only place that keeps it.
      nextFoulMsg = foul;
    } else if (foul) {
      nextTurn = otherSeat(seat);
      // The size of the incoming player's ball-in-hand is decided by WHEN the
      // foul happened, not by the foul itself.
      nextZone = state.isBreak ? "kitchen" : "table";
      nextFoulMsg = foul;
    } else {
      let continueTurn: boolean;
      if (state.isBreak) {
        continueTurn = pocketedObjects.length > 0;
      } else if (state.groups === null) {
        continueTurn = pocketedObjects.length > 0 && !pocketedObjects.includes(EIGHT_ID);
      } else if (onEight) {
        continueTurn = false;
      } else {
        const ownSet = myGroup === "solids" ? SOLIDS : STRIPES;
        continueTurn = pocketedObjects.some((id) => ownSet.has(id));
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
    if (spinX !== 0) rec.sx = spinX;
    if (spinY !== 0) rec.sy = spinY;
    if (zone !== null && move.cueBallX !== undefined && move.cueBallY !== undefined) {
      rec.cx = quantizePos(move.cueBallX);
      rec.cy = quantizePos(move.cueBallY);
    }
    if (nextFoulMsg) rec.foul = nextFoulMsg;
    shotsLog.push(rec);
    if (shotsLog.length > MAX_SHOTS_LOG) shotsLog.splice(0, shotsLog.length - MAX_SHOTS_LOG);

    const nextBallInHand = nextZone !== null && !finished;
    const nextState: EightBallState = {
      v: state.v,
      turn: nextTurn,
      balls: finalBalls,
      groups: nextGroups,
      isBreak: false, // break only the first shot of the game
      ballInHand: nextBallInHand,
      lastFoul: nextFoulMsg,
      shots: shotsLog,
      result: finished ? { winner: winSeat, reason: reason ?? "eight" } : null,
    };
    // Only carry the zone while there is a hand to take; a stale `bih` on a
    // state with ballInHand:false would be a lie the next reader could act on.
    if (nextBallInHand && nextZone) nextState.bih = nextZone;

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
  HEAD_STRING_X,
  FOOT_SPOT_X,
  BREAK_RAIL_MIN,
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
