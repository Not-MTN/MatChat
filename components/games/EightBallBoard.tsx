"use client";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import type { EBBall } from "./game-ui";
import { ebFromState } from "./game-ui";
import type { EightBallMove } from "@/lib/games/eightball";
import {
  BALL_R as PHYS_BALL_R,
  POCKET_R as PHYS_POCKET_R,
  TABLE_H,
  TABLE_W,
  CUE_ID,
  EIGHT_ID,
  POCKETS as PHYS_POCKETS,
  createShotPlayer,
  placeCueBall,
  quantizeAngle,
  quantizePower,
  quantizePos,
  type Ball as PhysBall,
  type ShotPlayer,
} from "@/lib/games/pool/physics";

/**
 * 8-Ball Pool board.
 *
 * Authority: every displayed "rest position" comes from `view.state` (the
 * server snapshot). When the user shoots we OPTIMISTICALLY run the same
 * deterministic physics locally and animate balls frame-by-frame until
 * they settle. When the server responds the authoritative state snaps in
 * (which should match the client prediction byte-for-byte on the same
 * physics version). A mismatch (old JS, tampering, or version skew) is
 * invisible — the server wins, which is the same contract Connect 4 uses.
 */

/** Display (CSS) size of the table surface. */
const DISP_W = 640;
const DISP_H = Math.round((DISP_W * TABLE_H) / TABLE_W); // 320
const SCALE = DISP_W / TABLE_W;
const BALL_R = PHYS_BALL_R * SCALE;
const POCKET_R = PHYS_POCKET_R * SCALE;
const CUSHION = 10; // felt/wood frame thickness in display px

/** BALL COLORS (indexed by ball id 0..15) */
const BALL_COLORS: Record<number, { fill: string; stripe?: boolean; text?: string }> = {
  0:  { fill: "#f8f6ec" }, // cue
  1:  { fill: "#f2d13a", text: "1" },
  2:  { fill: "#265aa8", text: "2" },
  3:  { fill: "#c7312f", text: "3" },
  4:  { fill: "#5b2b7e", text: "4" },
  5:  { fill: "#e67922", text: "5" },
  6:  { fill: "#21713d", text: "6" },
  7:  { fill: "#8a2526", text: "7" },
  8:  { fill: "#141414", text: "8" },
  9:  { fill: "#f2d13a", stripe: true, text: "9" },
  10: { fill: "#265aa8", stripe: true, text: "10" },
  11: { fill: "#c7312f", stripe: true, text: "11" },
  12: { fill: "#5b2b7e", stripe: true, text: "12" },
  13: { fill: "#e67922", stripe: true, text: "13" },
  14: { fill: "#21713d", stripe: true, text: "14" },
  15: { fill: "#8a2526", stripe: true, text: "15" },
};

function toCanvas(x: number, y: number): [number, number] {
  return [CUSHION + x * SCALE, CUSHION + y * SCALE];
}
function toPhysics(cx: number, cy: number): [number, number] {
  return [(cx - CUSHION) / SCALE, (cy - CUSHION) / SCALE];
}

/** A ball visually sinking into a pocket (physics already owns its removal). */
interface SinkFx {
  id: number;
  fromX: number; fromY: number;   // canvas px — ball's last on-table spot
  toX: number; toY: number;       // canvas px — pocket center
  t0: number;                     // ms timestamp
}
const SINK_MS = 240;

/** The pocket (canvas coords) closest to a given canvas point. */
function toPhysicsNearPocket(cx: number, cy: number): [number, number] {
  let best: [number, number] = [toCanvas(PHYS_POCKETS[0]!.x, PHYS_POCKETS[0]!.y)[0], toCanvas(PHYS_POCKETS[0]!.x, PHYS_POCKETS[0]!.y)[1]];
  let bestD = Infinity;
  for (const pk of PHYS_POCKETS) {
    const [px, py] = toCanvas(pk.x, pk.y);
    const d = (px - cx) * (px - cx) + (py - cy) * (py - cy);
    if (d < bestD) { bestD = d; best = [px, py]; }
  }
  return best;
}

/** Deterministic felt speckle: 480 fixed dots (hash-noise, NOT Math.random,
    so the texture is identical on every render of every client). */
const FELT_DOT_COUNT = 480;
const FELT_DOTS: Array<[number, number, number, number]> = (() => {
  const out: Array<[number, number, number, number]> = [];
  let s = 0x1a2b3c4d;
  const rand = () => {
    // xorshift32 — stable, cheap, and identical everywhere
    s ^= s << 13; s ^= s >>> 17; s ^= s << 5; s = s >>> 0;
    return s / 0xffffffff;
  };
  for (let i = 0; i < FELT_DOT_COUNT; i++) {
    out.push([rand(), rand(), 0.4 + rand() * 0.9, 0.02 + rand() * 0.05]);
  }
  return out;
})();

export interface PoolBoardProps {
  state: Record<string, unknown>;
  playable: boolean;
  isMyTurn: boolean;
  myGroup: "solids" | "stripes" | null;
  onShoot: (move: EightBallMove) => void;
  pending: boolean;
  lastFoul: string | null;
  ballInHand: boolean;
  isBreak: boolean;
  result: { winner: number | null; reason: string } | null;
  yourSeat: number | null;
}

type Animating = {
  /** Identity token: a tick loop only advances while it owns animRef. */
  player: ShotPlayer;
};

export function EightBallBoard(props: PoolBoardProps) {
  const { state, playable, isMyTurn, myGroup, onShoot, pending, lastFoul, ballInHand, isBreak, result, yourSeat } = props;
  const eb = useMemo(() => ebFromState(state), [state]);
  const canvasRef = useRef<HTMLCanvasElement | null>(null);

  // Balls we render — either server rest state OR a locally-animating shot.
  const animRef = useRef<Animating | null>(null);
  const renderBallsRef = useRef<PhysBall[] | null>(null);
  const rafTickRef = useRef(0);
  const [animating, setAnimating] = useState(false);

  // Interaction state (declared before effects that reset it)
  const [aim, setAim] = useState<{ sx: number; sy: number; cx: number; cy: number } | null>(null);
  const [placing, setPlacing] = useState<{ x: number; y: number; valid: boolean } | null>(null);
  const [placed, setPlaced] = useState<{ x: number; y: number } | null>(null);

  // Shot-replay bookkeeping: the previous rest state + how many shots the
  // log had there, so an incoming opponent shot can be ANIMATED from the
  // previous layout (using the log's angle/power/placement) instead of
  // snapped teleported.
  const prevBallsRef = useRef<PhysBall[] | null>(null);
  const prevShotsLenRef = useRef<number | null>(null);
  const selfShotRef = useRef(false);

  // Pocket-sink effects, spawned by the tick when physics reports a new
  // sunk ball. Free-running cosmetics: a Map of ball id → effect.
  const sinkFxRef = useRef<Map<number, SinkFx>>(new Map());

  const animateShot = useCallback((startBalls: PhysBall[], angle: number, power: number, cuePos?: { x: number; y: number }) => {
    const working = startBalls.map((b) => ({ ...b }));
    if (cuePos) placeCueBall(working, cuePos.x, cuePos.y);
    const player = createShotPlayer(working, angle, power);
    setAnimating(true);
    renderBallsRef.current = player.balls.map((b) => ({ ...b }));
    sinkFxRef.current.clear();
    // Sink tracking: balls already sunk at shot start don't re-animate.
    const seenSunk = new Set(player.pocketed);
    // The last frame's on-table positions (for sink-effect start points).
    const lastPos = new Map<number, [number, number]>();
    for (const b of player.balls) lastPos.set(b.id, b.pocketed ? [0, 0] : toCanvas(b.x, b.y));
    let lastT = performance.now();
    const tick = (t: number) => {
      // Self-terminate if a newer animation or a hard reset replaced us.
      if (animRef.current?.player !== player) return;
      const dt = Math.min(0.05, (t - lastT) / 1000);
      lastT = t;
      player.advance(dt);
      // Spawn sink effects for balls that went down THIS frame — animate
      // them from their last on-table position INTO the pocket they fell in.
      if (player.pocketed.length > 0) {
        for (const id of player.pocketed) {
          if (seenSunk.has(id)) continue;
          seenSunk.add(id);
          const [fx, fy] = lastPos.get(id) ?? [DISP_W / 2, DISP_H / 2];
          const [px, py] = toPhysicsNearPocket(fx, fy);
          sinkFxRef.current.set(id, { id, fromX: fx, fromY: fy, toX: px, toY: py, t0: performance.now() });
        }
      }
      // Newest positions become the source for the NEXT frame's sink spawns.
      for (const b of player.balls) {
        lastPos.set(b.id, b.pocketed ? lastPos.get(b.id) ?? [0, 0] : toCanvas(b.x, b.y));
      }
      renderBallsRef.current = player.balls.map((b) => ({ ...b }));
      if (player.done) {
        animRef.current = null;
        // Hold the predicted final frame briefly, then release to snapshot.
        setTimeout(() => {
          if (!animRef.current) {
            renderBallsRef.current = null;
            setAnimating(false);
          }
        }, 350);
        return;
      }
      rafTickRef.current = requestAnimationFrame(tick);
    };
    rafTickRef.current = requestAnimationFrame(tick);
    animRef.current = { player };
  }, []);

  // Unmount hygiene: stop the animation loop.
  useEffect(() => () => {
    cancelAnimationFrame(rafTickRef.current);
    animRef.current = null;
  }, []);

  // On authoritative state change:
  //   - our own shot acked mid-flight   → let the optimistic animation finish
  //                                       (its ending IS this state).
  //   - an opponent shot grew the log   → REPLAY it from the previous rest
  //                                       balls instead of snapping.
  //   - anything else                   → hard reset.
  useEffect(() => {
    const ebNow = ebFromState(state);
    const prevLen = prevShotsLenRef.current;
    const prevBalls = prevBallsRef.current;
    prevShotsLenRef.current = ebNow ? ebNow.shots.length : null;

    let selfAck = false;
    if (selfShotRef.current) {
      selfShotRef.current = false;
      selfAck = true;
      // Our optimistic animation is mid-flight — its deterministic end equals
      // the acked state, so just let it finish and release.
      if (animRef.current) return;
    }

    if (!selfAck && ebNow && prevLen !== null && prevBalls && ebNow.shots.length === prevLen + 1) {
      const shot = ebNow.shots[ebNow.shots.length - 1]!;
      if (typeof shot.a === "number" && typeof shot.pw === "number" && !ebNow.isBreak) {
        const cuePos =
          typeof shot.cx === "number" && typeof shot.cy === "number"
            ? { x: shot.cx, y: shot.cy }
            : undefined;
        animRef.current = null; // any prior loop self-terminates on its guard
        renderBallsRef.current = null;
        animateShot(prevBalls, shot.a, shot.pw, cuePos);
        const t = setTimeout(() => {
          setAim(null);
          setPlacing(null);
          setPlaced(null);
        }, 0);
        return () => clearTimeout(t);
      }
    }

    // Hard reset.
    animRef.current = null;
    renderBallsRef.current = null;
    sinkFxRef.current.clear();
    const t = setTimeout(() => {
      setAnimating(false);
      setAim(null);
      setPlacing(null);
      setPlaced(null);
    }, 0);
    return () => clearTimeout(t);
  }, [state, animateShot]);

  const canvasW = DISP_W + CUSHION * 2;
  const canvasH = DISP_H + CUSHION * 2;

  // Build physics ball array from the active view (animating or snapshot).
  // The ref is read inside a useEffect-driven rAF; for JSX rendering we
  // mirror into state via animVersion to keep React's model consistent.
  // The snapshot is a PURE derivation of the wire state — computed in render,
  // so the tray/status/canvas paint on the very first frame with no
  // effect-deferred setState.
  const snapshotBalls = useMemo<PhysBall[] | null>(
    () =>
      eb
        ? eb.balls.map((b: EBBall) => ({
            id: b.id,
            x: b.x,
            y: b.y,
            vx: 0,
            vy: 0,
            pocketed: b.p === 1,
          }))
        : null,
    [eb]
  );
  // Keep the shot-replay source in sync with the newest rest state. Declared
  // AFTER the state-change effect above so that effect saw the PREVIOUS rest
  // state when it decided to replay.
  useEffect(() => {
    prevBallsRef.current = snapshotBalls;
  }, [snapshotBalls]);
  // Animation frames commit to this state var; when not animating it's null.
  const [frameBalls, setFrameBalls] = useState<PhysBall[] | null>(null);
  // Drive frameBalls from the animation loop via state commits — never read
  // the ref inside render. setFrameBalls is inside rAF, so it fires outside
  // the effect's own commit and does not cascade.
  useEffect(() => {
    if (!animating) {
      const t = setTimeout(() => setFrameBalls(null), 0);
      return () => clearTimeout(t);
    }
    let id = 0;
    const loop = () => {
      const cur = renderBallsRef.current;
      if (cur) setFrameBalls(cur.map((b) => ({ ...b })));
      id = requestAnimationFrame(loop);
    };
    id = requestAnimationFrame(loop);
    return () => cancelAnimationFrame(id);
  }, [animating]);
  const ballsToRender = frameBalls ?? snapshotBalls;

  // On-the-8 hint: every ball of my group is down and the game isn't over.
  const onEightNow = useMemo(() => {
    const balls = ballsToRender;
    if (!balls || !myGroup || eb?.result) return false;
    const ids = myGroup === "solids" ? SOLID_IDS : STRIPE_IDS;
    return ids.every((id) => balls[id]?.pocketed === true);
  }, [ballsToRender, myGroup, eb]);

  // Render loop
  useEffect(() => {
    let raf = 0;
    const draw = () => {
      const c = canvasRef.current;
      if (!c) { raf = requestAnimationFrame(draw); return; }
      const ctx = c.getContext("2d");
      if (!ctx) return;
      let balls = ballsToRender;
      const canAim = !!eb && balls && !pending && !animRef.current && playable && isMyTurn;
      const showPlacing =
        canAim && ballInHand && (placing || !placed);
      // While ball-in-hand is placed (not yet shot), show the cue ball at the
      // chosen spot even though the server snapshot still has it pocketed.
      if (placed && balls) {
        balls = balls.map((b) =>
          b.id === CUE_ID ? { ...b, x: placed.x, y: placed.y, pocketed: false } : b
        );
      }
      const now = performance.now();
      const sinkMap = sinkFxRef.current;
      if (sinkMap.size) {
        for (const [id, fx] of sinkMap) if (now - fx.t0 > SINK_MS) sinkMap.delete(id);
      }
      render(ctx, balls ?? [], aim, showPlacing ? placing : null, myGroup, eb?.result ?? null, sinkMap.values(), onEightNow, now);
      raf = requestAnimationFrame(draw);
    };
    raf = requestAnimationFrame(draw);
    return () => cancelAnimationFrame(raf);
  }, [ballsToRender, aim, placing, placed, ballInHand, pending, playable, isMyTurn, myGroup, eb, yourSeat, onEightNow]);

  /* ── Pointer handling ─────────────────────────────────────────────── */

  function getRel(ev: React.PointerEvent): { x: number; y: number } {
    const rect = (ev.currentTarget as HTMLElement).getBoundingClientRect();
    return {
      x: ((ev.clientX - rect.left) / rect.width) * canvasW,
      y: ((ev.clientY - rect.top) / rect.height) * canvasH,
    };
  }

  function isValidPlacementPos(px: number, py: number, ballsArr: PhysBall[]): boolean {
    const out: PhysBall[] = ballsArr.map((b) => ({ ...b }));
    // Temporarily hide the cue for placement validation if it's pocketed.
    const cue = out[CUE_ID]!;
    const prevPocketed = cue.pocketed;
    cue.pocketed = true;
    const ok = placeCueBall(out, px, py);
    cue.pocketed = prevPocketed;
    return ok;
  }

  function onPointerDown(ev: React.PointerEvent) {
    if (!eb || !ballsToRender || !playable || !isMyTurn || pending || animRef.current) return;
    const { x, y } = getRel(ev);
    if (ballInHand && !placed) {
      // Step 1: drag anywhere to position the cue ball (live validity ring).
      const [px, py] = toPhysics(x, y);
      const ok = isValidPlacementPos(px, py, ballsToRender);
      setPlacing({ x, y, valid: ok });
      (ev.currentTarget as HTMLElement).setPointerCapture?.(ev.pointerId);
      return;
    }
    // Step 2 (or normal play): start the aim drag anchored at the cue ball —
    // either its table position or the spot the player just placed it at.
    const cue = ballsToRender[CUE_ID];
    if (!cue || (cue.pocketed && !placed)) return;
    const cp = placed ?? { x: cue.x, y: cue.y };
    const [csx, csy] = toCanvas(cp.x, cp.y);
    setAim({ sx: csx, sy: csy, cx: x, cy: y });
    (ev.currentTarget as HTMLElement).setPointerCapture?.(ev.pointerId);
  }

  function onPointerMove(ev: React.PointerEvent) {
    const { x, y } = getRel(ev);
    if (placing && ballInHand) {
      const [px, py] = toPhysics(x, y);
      setPlacing({ x, y, valid: isValidPlacementPos(px, py, ballsToRender ?? []) });
      return;
    }
    if (aim) setAim({ ...aim, cx: x, cy: y });
  }

  function onPointerUp(ev: React.PointerEvent) {
    if (!eb || !ballsToRender) return;
    (ev.currentTarget as HTMLElement).releasePointerCapture?.(ev.pointerId);
    if (placing && ballInHand) {
      const [px, py] = toPhysics(placing.x, placing.y);
            if (placing.valid) {
        setPlaced({ x: quantizePos(px), y: quantizePos(py) });
        setPlacing(null);
      } else {
        setPlacing(null);
      }
      return;
    }
    if (!aim) return;
    const cue = ballsToRender[CUE_ID];
    if (!cue) { setAim(null); return; }
    const cuePos = placed ?? { x: cue.x, y: cue.y };
    const [csx, csy] = toCanvas(cuePos.x, cuePos.y);
    const dx = aim.cx - csx;
    const dy = aim.cy - csy;
    const dist = Math.hypot(dx, dy);
    setAim(null);
    if (dist < 14) {
      // Tiny drag = tap. With ball-in-hand, a tap after placing means
      // "reposition" — drop back into placement mode.
      if (ballInHand && placed) setPlaced(null);
      return;
    }
    // Pool: drag AWAY from the ball to pull the stick back; shot goes opposite.
    const angle = Math.atan2(-dy, -dx);
    const power = Math.min(1, Math.max(0.08, dist / 220));
    const qAngle = quantizeAngle(angle);
    const qPower = quantizePower(power);
    const move: EightBallMove = { angle: qAngle, power: qPower };
    const snapPlaced = placed ? { x: quantizePos(placed.x), y: quantizePos(placed.y) } : null;
    if (ballInHand && snapPlaced) {
      move.cueBallX = snapPlaced.x;
      move.cueBallY = snapPlaced.y;
    }
    // Optimistic animation. The ack will land during (or right after) flight;
    // the state-change effect sees selfShotRef and either lets it finish or
    // snaps if the ack beat us.
    selfShotRef.current = true;
    animateShot(ballsToRender, qAngle, qPower, snapPlaced ?? undefined);
    setPlaced(null);
    setPlacing(null);
    onShoot(move);
  }

  /* ── Render ──────────────────────────────────────────────────────── */

  return (
    <div className="relative mx-auto select-none" style={{ width: "100%", maxWidth: canvasW }}>
      <canvas
        ref={canvasRef}
        width={canvasW}
        height={canvasH}
        className="block w-full h-auto touch-none rounded-xl shadow-[0_20px_60px_-20px_rgba(0,0,0,0.7)]"
        style={{
          aspectRatio: `${canvasW} / ${canvasH}`,
          cursor: playable && isMyTurn && !pending && !animating
            ? (ballInHand ? (placing ? "grabbing" : "crosshair") : "crosshair")
            : "default",
        }}
        onPointerDown={onPointerDown}
        onPointerMove={onPointerMove}
        onPointerUp={onPointerUp}
        onPointerCancel={() => { setAim(null); }}
      />

      {/* Floating turn banner — the headline, bobbing gently over the felt. */}
      {!result && (
        <div className="pointer-events-none absolute inset-x-0 top-2.5 flex justify-center">
          <span className="turn-bob inline-flex items-center gap-1.5 rounded-full bg-black/55 px-3 py-1 text-[11px] font-bold tracking-wide text-white/90 ring-1 ring-white/15 backdrop-blur-sm">
            {pending || animating
              ? "Rolling…"
              : playable && isMyTurn && ballInHand
                ? "🎯 Ball in hand — place & shoot"
                : playable && isMyTurn
                  ? isBreak
                    ? "🚀 Your break — smash the rack!"
                    : "🎯 Your shot"
                  : "⏳ Opponent's shot…"}
          </span>
        </div>
      )}

      {/* End-of-game reveal — pops over the table with confetti on a win. */}
      {result && (
        <div className="pointer-events-none absolute inset-0 z-10 flex items-center justify-center rounded-xl bg-black/40 backdrop-blur-[2px]">
          <div className="game-result-pop relative rounded-2xl bg-gradient-to-b from-white/15 to-white/5 px-8 py-6 text-center ring-1 ring-white/25 shadow-2xl">
            {result.winner === yourSeat && <Confetti />}
            <div className="text-4xl" aria-hidden>
              {result.winner === yourSeat ? "🏆" : result.winner === null ? "🤝" : "💥"}
            </div>
            <div className="mt-1.5 text-lg font-extrabold text-white">
              {result.winner === yourSeat ? "You won!" : result.winner === null ? "Draw" : "You lost"}
            </div>
            <div className="mt-1 text-[11px] font-medium text-white/60">
              {resultReason(result.reason, result.winner === yourSeat)}
            </div>
          </div>
        </div>
      )}

      {/* Power meter */}
      {aim && (() => {
        const dx = aim.cx - aim.sx;
        const dy = aim.cy - aim.sy;
        const dist = Math.min(1, Math.max(0, Math.hypot(dx, dy) / 220));
        return (
          <div className="pointer-events-none absolute inset-x-3 bottom-3 flex items-center gap-2">
            <div className="h-2 flex-1 overflow-hidden rounded-full bg-black/40 ring-1 ring-white/10">
              <div
                className="h-full rounded-full transition-[width] duration-75"
                style={{
                  width: `${Math.round(dist * 100)}%`,
                  background:
                    dist < 0.5
                      ? "linear-gradient(90deg,#10b981,#84cc16)"
                      : dist < 0.85
                        ? "linear-gradient(90deg,#84cc16,#f59e0b)"
                        : "linear-gradient(90deg,#f59e0b,#ef4444)",
                }}
              />
            </div>
            <span className="w-9 text-right text-[10px] font-bold text-white/80">
              {Math.round(dist * 100)}%
            </span>
          </div>
        );
      })()}

      {/* Status / help */}
      <div className="mt-2 flex items-center justify-between text-[11px] text-white/60">
        <span>
          {result
            ? (result.winner === yourSeat
              ? "You won 🎉 Sink the 8 to win."
              : result.winner === null
                ? "Draw"
                : "You lost.")
            : pending || animating
              ? "Balls rolling…"
              : ballInHand && isMyTurn && playable
                ? placing
                  ? placing.valid ? "Release to place the cue ball" : "Can't place there"
                  : placed
                    ? "Drag from the cue ball to aim"
                    : "Drag on the table to place the cue ball"
                : playable && isMyTurn
                  ? isBreak
                    ? "🎯 Break — drag from cue to shoot"
                    : "Drag from the cue to aim & shoot"
                  : !isMyTurn
                    ? lastFoul
                      ? `Foul: ${foulText(lastFoul)} — your ball in hand`
                      : "Opponent's shot…"
                    : ""}
        </span>
        <span className="flex items-center gap-2">
          {onEightNow && !result && (
            <span className="rounded-full bg-amber-400/20 px-2 py-0.5 font-extrabold text-amber-200 ring-1 ring-amber-300/40">
              🎱 Take the 8
            </span>
          )}
          {myGroup && (
            <span className={`flex items-center gap-1 font-bold ${myGroup === "solids" ? "text-amber-200" : "text-sky-200"}`}>
              <span className={`inline-block h-2.5 w-2.5 rounded-full ${myGroup === "solids" ? "bg-amber-300" : "bg-sky-300"}`} />
              You: {myGroup}
            </span>
          )}
        </span>
      </div>

      {/* Ball tray — sunk balls per group, live from the render state */}
      {ballsToRender && <BallTray balls={ballsToRender} myGroup={myGroup} />}
    </div>
  );
}

/* ── Ball tray ─────────────────────────────────────────────────────── */

const SOLID_IDS = [1, 2, 3, 4, 5, 6, 7];
const STRIPE_IDS = [9, 10, 11, 12, 13, 14, 15];

function BallTray({ balls, myGroup }: { balls: PhysBall[]; myGroup: "solids" | "stripes" | null }) {
  const sunk = new Set<number>(balls.filter((b) => b.pocketed).map((b) => b.id));
  return (
    <div className="mt-1.5 flex items-center justify-center gap-3" aria-label="Balls pocketed">
      <GroupTray ids={SOLID_IDS} sunk={sunk} active={myGroup === "solids"} label="Solids" />
      <MiniBall id={8} sunk={sunk.has(8)} active={false} />
      <GroupTray ids={STRIPE_IDS} sunk={sunk} active={myGroup === "stripes"} label="Stripes" />
    </div>
  );
}

function GroupTray({ ids, sunk, active, label }: { ids: number[]; sunk: Set<number>; active: boolean; label: string }) {
  return (
    <div
      className={`flex items-center gap-1 rounded-full px-2 py-1 transition-all ${
        active
          ? "bg-white/10 ring-1 ring-white/25"
          : "bg-white/[0.03]"
      }`}
      title={label}
    >
      {ids.map((id) => (
        <MiniBall key={id} id={id} sunk={sunk.has(id)} active={active} />
      ))}
    </div>
  );
}

function MiniBall({ id, sunk, active }: { id: number; sunk: boolean; active: boolean }) {
  const c = BALL_COLORS[id];
  if (!c) return null;
  return (
    <span
      aria-hidden
      className="inline-block rounded-full transition-all duration-300"
      style={{
        width: 14,
        height: 14,
        background: c.stripe
          ? `linear-gradient(to bottom, #f8f6ec 18%, ${c.fill} 18%, ${c.fill} 82%, #f8f6ec 82%)`
          : c.fill,
        border: "1px solid rgba(0,0,0,0.45)",
        opacity: sunk ? 1 : 0.18,
        transform: sunk ? "scale(1)" : "scale(0.8)",
        boxShadow: sunk && active ? "0 0 6px rgba(255,255,255,0.45)" : "none",
      }}
    />
  );
}

/** End-of-game confetti. Fixed choreography (hand-tuned offsets — no
    Math.random at render), reduced-motion-safe via the global CSS gate. */
const CONFETTI: Array<{ ch: string; fx: number; fy: number; fr: number; fd: number; fs: number }> = [
  { ch: "🎉", fx: -120, fy: -90,  fr: 1.6,  fd: 0,    fs: 18 },
  { ch: "✨", fx: 110,  fy: -100, fr: -1.2, fd: 0.05, fs: 16 },
  { ch: "🎊", fx: -80,  fy: -70,  fr: 2.2,  fd: 0.12, fs: 16 },
  { ch: "🎉", fx: 90,   fy: -60,  fr: -2.0, fd: 0.1,  fs: 14 },
  { ch: "⭐", fx: -140, fy: -30,  fr: 1.0,  fd: 0.18, fs: 13 },
  { ch: "✨", fx: 140,  fy: -20,  fr: -1.6, fd: 0.22, fs: 13 },
  { ch: "🎊", fx: 60,   fy: -110, fr: 1.8,  fd: 0.28, fs: 12 },
  { ch: "⭐", fx: -40,  fy: -120, fr: -1.0, fd: 0.26, fs: 12 },
  { ch: "🎉", fx: 20,   fy: -80,  fr: 2.4,  fd: 0.32, fs: 11 },
  { ch: "💫", fx: -100, fy: -50,  fr: 0.8,  fd: 0.36, fs: 12 },
];

function Confetti() {
  return (
    <span aria-hidden className="pointer-events-none absolute inset-0 grid grid-cols-1 grid-rows-1 place-items-center overflow-visible">
      {CONFETTI.map((p, i) => (
        <span
          key={i}
          className="confetti-piece col-start-1 row-start-1"
          style={{
            fontSize: p.fs,
            ["--fx" as string]: `${p.fx}px`,
            ["--fy" as string]: `${p.fy}px`,
            ["--fr" as string]: `${p.fr}rad`,
            ["--fd" as string]: `${p.fd}s`,
          }}
        >
          {p.ch}
        </span>
      ))}
    </span>
  );
}

/** Friendly caption under the result headline. */
function resultReason(reason: string, won: boolean): string {
  switch (reason) {
    case "legal-8": return won ? "Clean finish on the 8-ball" : "They finished the 8-ball";
    case "early-8": return won ? "They sank the 8 too early" : "Early 8 — the table decided";
    case "disconnected": return "Opponent disconnected";
    default: return reason.replace(/-/g, " ");
  }
}

function foulText(f: string): string {
  switch (f) {
    case "scratch": return "scratch";
    case "no-contact": return "no ball hit";
    case "no-rail": return "no rail after contact";
    case "wrong-group-first": return "hit wrong ball first";
    case "hit-eight-first": return "hit 8-ball early";
    case "not-hitting-eight": return "didn't hit the 8";
    default: return f;
  }
}

/* ── Canvas render ────────────────────────────────────────────────── */

function render(
  ctx: CanvasRenderingContext2D,
  balls: PhysBall[],
  aim: { sx: number; sy: number; cx: number; cy: number } | null,
  placing: { x: number; y: number; valid: boolean } | null,
  myGroup: "solids" | "stripes" | null,
  result: { winner: number | null; reason: string } | null,
  sinks: Iterable<SinkFx>,
  onEight: boolean,
  now: number
) {
  const w = ctx.canvas.width, h = ctx.canvas.height;
  const innerW = w - CUSHION * 2, innerH = h - CUSHION * 2;
  ctx.clearRect(0, 0, w, h);

  // Outer wood frame
  const grd = ctx.createLinearGradient(0, 0, 0, h);
  grd.addColorStop(0, "#6b3d17");
  grd.addColorStop(0.5, "#4a2a10");
  grd.addColorStop(1, "#3a220d");
  ctx.fillStyle = grd;
  roundRect(ctx, 0, 0, w, h, 10);
  ctx.fill();
  // Wood sheen band along the top rail
  const sheen = ctx.createLinearGradient(0, 0, 0, CUSHION);
  sheen.addColorStop(0, "rgba(255,220,160,0.22)");
  sheen.addColorStop(1, "rgba(255,220,160,0)");
  ctx.fillStyle = sheen;
  roundRect(ctx, 0, 0, w, h, 10);
  ctx.fill();

  // Rail sights — cream diamonds: 3 between pockets on the long rails,
  // 1 per short rail midpoint. Pure decoration, the real players' aim aid.
  ctx.fillStyle = "rgba(255,241,208,0.8)";
  const sight = (sx: number, sy: number) => {
    ctx.beginPath();
    ctx.moveTo(sx, sy - 2.6);
    ctx.lineTo(sx + 2.6, sy);
    ctx.lineTo(sx, sy + 2.6);
    ctx.lineTo(sx - 2.6, sy);
    ctx.closePath();
    ctx.fill();
  };
  const midY = CUSHION / 2, midX1 = CUSHION / 2, midX2 = w - CUSHION / 2;
  for (const k of [1, 2, 3, 5, 6, 7]) {
    const sx = CUSHION + innerW * (k / 8);
    sight(sx, midY);             // top rail
    sight(sx, h - CUSHION / 2);  // bottom rail
  }
  sight(midX1, CUSHION + innerH / 2);
  sight(midX2, CUSHION + innerH / 2);

  // Inner cushion
  ctx.fillStyle = "#0a4f2e";
  roundRect(ctx, CUSHION, CUSHION, innerW, innerH, 6);
  ctx.fill();
  // Felt top — slightly lighter center gradient
  const felt = ctx.createRadialGradient(w / 2, h / 2, 20, w / 2, h / 2, Math.max(w, h));
  felt.addColorStop(0, "rgba(255,255,255,0.05)");
  felt.addColorStop(1, "rgba(0,0,0,0.35)");
  ctx.fillStyle = felt;
  ctx.save();
  roundRect(ctx, CUSHION, CUSHION, innerW, innerH, 6);
  ctx.fill();
  // Felt texture — deterministic speckle (stable across renders/clients)
  ctx.clip();
  for (const [u, v, r, a] of FELT_DOTS) {
    ctx.fillStyle = `rgba(255,255,255,${a.toFixed(3)})`;
    ctx.fillRect(CUSHION + u * innerW, CUSHION + v * innerH, r, r);
  }
  ctx.restore();

  // Head string / foot spot
  ctx.save();
  ctx.strokeStyle = "rgba(255,255,255,0.06)";
  ctx.lineWidth = 1;
  const headX = CUSHION + TABLE_W * 0.25 * SCALE;
  const footX = CUSHION + TABLE_W * 0.7 * SCALE;
  const centerY = CUSHION + TABLE_H / 2 * SCALE;
  ctx.beginPath();
  ctx.moveTo(headX, CUSHION + 4); ctx.lineTo(headX, h - CUSHION - 4);
  ctx.stroke();
  ctx.fillStyle = "rgba(255,255,255,0.1)";
  ctx.beginPath();
  ctx.arc(footX, centerY, 2.5, 0, Math.PI * 2);
  ctx.fill();
  ctx.restore();

  // Pockets — sunk dark lip into the felt, then pure-black depth with a
  // faint metallic ring catching the light.
  for (const pk of PHYS_POCKETS) {
    const [cx, cy] = toCanvas(pk.x, pk.y);
    ctx.beginPath();
    ctx.arc(cx, cy, POCKET_R + 5, 0, Math.PI * 2);
    const lip = ctx.createRadialGradient(cx, cy, POCKET_R * 0.6, cx, cy, POCKET_R + 5);
    lip.addColorStop(0, "rgba(0,0,0,0)");
    lip.addColorStop(1, "rgba(0,0,0,0.45)");
    ctx.fillStyle = lip;
    ctx.fill();
    ctx.beginPath();
    ctx.arc(cx, cy, POCKET_R + 2, 0, Math.PI * 2);
    ctx.fillStyle = "#1c120b";
    ctx.fill();
    ctx.beginPath();
    ctx.arc(cx, cy, POCKET_R, 0, Math.PI * 2);
    ctx.fillStyle = "#000";
    ctx.fill();
    ctx.beginPath();
    ctx.arc(cx, cy - 1, POCKET_R + 1, Math.PI * 1.05, Math.PI * 1.95);
    ctx.strokeStyle = "rgba(255,214,140,0.18)";
    ctx.lineWidth = 1;
    ctx.stroke();
  }

  // Group-highlight halo under the cue ball if group is chosen — subtle ring indicating target set
  if (myGroup && balls.length) {
    const cue = balls[CUE_ID];
    if (cue && !cue.pocketed && !result) {
      const [ccx, ccy] = toCanvas(cue.x, cue.y);
      const glow = ctx.createRadialGradient(ccx, ccy, BALL_R * 1.2, ccx, ccy, BALL_R * 5);
      glow.addColorStop(0, myGroup === "solids" ? "rgba(251,191,36,0.12)" : "rgba(56,189,248,0.12)");
      glow.addColorStop(1, "rgba(0,0,0,0)");
      ctx.fillStyle = glow;
      ctx.beginPath();
      ctx.arc(ccx, ccy, BALL_R * 5, 0, Math.PI * 2);
      ctx.fill();
    }
  }

  // "Take the 8" — a soft golden pulse when the 8-ball is your finish line.
  if (onEight && !result) {
    const eight = balls[EIGHT_ID];
    if (eight && !eight.pocketed) {
      const [ex, ey] = toCanvas(eight.x, eight.y);
      const pulse = (Math.sin(now / 260) + 1) / 2;
      ctx.beginPath();
      ctx.arc(ex, ey, BALL_R + 3 + pulse * 3, 0, Math.PI * 2);
      ctx.strokeStyle = `rgba(251,191,36,${(0.3 + pulse * 0.35).toFixed(3)})`;
      ctx.lineWidth = 2;
      ctx.stroke();
    }
  }

  // Balls
  for (const b of balls) {
    if (b.pocketed) continue;
    drawBall(ctx, b);
  }

  // Pocket-sink effects — a ball slides & shrinks into the jaws of whatever
  // pocket it fell in. Timed purely off wall-clock; prunes itself by age.
  for (const fx of sinks) {
    const age = now - fx.t0;
    if (age >= SINK_MS) continue;
    const p = Math.max(0, age / SINK_MS);
    const e = 1 - (1 - p) * (1 - p); // ease-out
    const x = fx.fromX + (fx.toX - fx.fromX) * e;
    const y = fx.fromY + (fx.toY - fx.fromY) * e;
    drawBallAt(ctx, fx.id, x, y, 1 - 0.55 * e, 1 - 0.5 * e);
  }

  // Placement ghost
  if (placing) {
    ctx.save();
    ctx.globalAlpha = placing.valid ? 0.65 : 0.35;
    const ghost: PhysBall = {
      id: 0,
      x: (placing.x - CUSHION) / SCALE,
      y: (placing.y - CUSHION) / SCALE,
      vx: 0, vy: 0, pocketed: false,
    };
    drawBall(ctx, ghost);
    if (!placing.valid) {
      const [gx, gy] = toCanvas(ghost.x, ghost.y);
      ctx.strokeStyle = "#ef4444";
      ctx.lineWidth = 2;
      ctx.beginPath();
      ctx.arc(gx, gy, BALL_R + 3, 0, Math.PI * 2);
      ctx.stroke();
    }
    ctx.restore();
  }

  // Aim guide & cue stick
  if (aim) {
    const dx = aim.cx - aim.sx;
    const dy = aim.cy - aim.sy;
    const dist = Math.hypot(dx, dy);
    if (dist > 4) {
      const ux = -dx / dist, uy = -dy / dist; // shot direction (opposite to drag)

      // Predictive aim line — extend in shot direction until it hits a ball or a rail.
      const predict = predictAim(balls, aim.sx, aim.sy, ux, uy);
      if (predict.length > 1) {
        const pull = Math.min(1, dist / 220);
        // The line heats up with power: cool white → amber → hot rose.
        const lineColor = pull < 0.5
          ? `rgba(255,255,255,${(0.5 + pull * 0.25).toFixed(3)})`
          : pull < 0.85
            ? "rgba(251,191,36,0.78)"
            : "rgba(251,113,133,0.85)";
        ctx.save();
        ctx.setLineDash([4, 6]);
        ctx.lineDashOffset = -((now / 40) % 10); // marching ants toward the shot
        ctx.strokeStyle = lineColor;
        ctx.lineWidth = 1.25 + pull;
        ctx.beginPath();
        ctx.moveTo(predict[0]!.x, predict[0]!.y);
        for (let i = 1; i < predict.length; i++) ctx.lineTo(predict[i]!.x, predict[i]!.y);
        ctx.stroke();
        ctx.setLineDash([]);

        // Contact preview: translucent ghost ball where the cue would touch,
        // plus a ring around the target ball.
        if (predict.ghost) {
          ctx.beginPath();
          ctx.arc(predict.ghost.x, predict.ghost.y, BALL_R, 0, Math.PI * 2);
          ctx.fillStyle = "rgba(255,255,255,0.14)";
          ctx.fill();
          ctx.strokeStyle = "rgba(255,255,255,0.6)";
          ctx.lineWidth = 1.25;
          ctx.setLineDash([3, 3]);
          ctx.stroke();
          ctx.setLineDash([]);
          if (typeof predict.targetId === "number") {
            ctx.beginPath();
            ctx.arc(predict.ghost.tx, predict.ghost.ty, BALL_R + 3, 0, Math.PI * 2);
            ctx.strokeStyle = "rgba(255,255,255,0.45)";
            ctx.lineWidth = 1.5;
            ctx.stroke();
          }
        }
        ctx.lineDashOffset = 0;

        // Reflection ghost line, faded
        if (predict.reflect) {
          ctx.strokeStyle = "rgba(255,255,255,0.2)";
          ctx.setLineDash([3, 6]);
          ctx.beginPath();
          ctx.moveTo(predict.reflect.x0, predict.reflect.y0);
          ctx.lineTo(predict.reflect.x1, predict.reflect.y1);
          ctx.stroke();
          ctx.setLineDash([]);
        }
        ctx.restore();
      }

      // Cue stick (wooden, behind the cue ball — further back as power grows)
      const pull = Math.min(1, dist / 220);
      const stickGap = BALL_R + 6 + pull * 22;
      const stickLen = BALL_R * 8;
      ctx.save();
      // stick body
      ctx.strokeStyle = "#d7b37a";
      ctx.lineCap = "round";
      ctx.lineWidth = 4;
      ctx.beginPath();
      ctx.moveTo(aim.sx - ux * stickGap, aim.sy - uy * stickGap);
      ctx.lineTo(aim.sx - ux * (stickGap + stickLen), aim.sy - uy * (stickGap + stickLen));
      ctx.stroke();
      // tip
      ctx.strokeStyle = "#4a7cc7";
      ctx.lineWidth = 4;
      ctx.beginPath();
      ctx.moveTo(aim.sx - ux * (stickGap - 6), aim.sy - uy * (stickGap - 6));
      ctx.lineTo(aim.sx - ux * stickGap, aim.sy - uy * stickGap);
      ctx.stroke();
      ctx.restore();
    }
  }
}

function drawBall(ctx: CanvasRenderingContext2D, b: PhysBall) {
  const [cx, cy] = toCanvas(b.x, b.y);
  drawBallAt(ctx, b.id, cx, cy, 1, 1);
}

/** Draw ball `id` at canvas (cx,cy), optionally shrunk/faded (sink effects). */
function drawBallAt(ctx: CanvasRenderingContext2D, id: number, cx: number, cy: number, scale: number, alpha: number) {
  const c = BALL_COLORS[id];
  if (!c) return;
  const r = BALL_R * scale;
  ctx.save();
  ctx.globalAlpha = alpha;

  // Drop shadow
  ctx.beginPath();
  ctx.arc(cx + 1.5 * scale, cy + 2 * scale, r, 0, Math.PI * 2);
  ctx.fillStyle = "rgba(0,0,0,0.35)";
  ctx.fill();

  // Base
  ctx.beginPath();
  ctx.arc(cx, cy, r, 0, Math.PI * 2);
  ctx.fillStyle = c.fill;
  ctx.fill();

  // Stripe pattern
  if (c.stripe) {
    ctx.save();
    ctx.beginPath();
    ctx.arc(cx, cy, r, 0, Math.PI * 2);
    ctx.clip();
    // white underbody
    ctx.fillStyle = "#f8f6ec";
    ctx.fillRect(cx - r, cy - r, r * 2, r * 2);
    // colored band
    ctx.fillStyle = c.fill;
    ctx.fillRect(cx - r, cy - r * 0.45, r * 2, r * 0.9);
    ctx.restore();
  }

  // Cue ball gets a tiny dot for orientation (no number)
  if (id === CUE_ID) {
    ctx.beginPath();
    ctx.arc(cx - r * 0.2, cy - r * 0.3, r * 0.08, 0, Math.PI * 2);
    ctx.fillStyle = "#d94f3a";
    ctx.fill();
  }

  // Number circle
  if (c.text) {
    ctx.beginPath();
    ctx.arc(cx, cy, r * 0.48, 0, Math.PI * 2);
    ctx.fillStyle = "#f8f6ec";
    ctx.fill();
    ctx.fillStyle = "#111";
    ctx.font = `bold ${Math.round(r * 0.6)}px ui-sans-serif, system-ui, sans-serif`;
    ctx.textAlign = "center";
    ctx.textBaseline = "middle";
    ctx.fillText(c.text, cx, cy + 0.5);
  }

  // Specular highlight
  ctx.beginPath();
  ctx.arc(cx - r * 0.38, cy - r * 0.38, r * 0.3, 0, Math.PI * 2);
  const hl = ctx.createRadialGradient(
    cx - r * 0.38, cy - r * 0.38, 0,
    cx - r * 0.38, cy - r * 0.38, r * 0.3
  );
  hl.addColorStop(0, "rgba(255,255,255,0.65)");
  hl.addColorStop(1, "rgba(255,255,255,0)");
  ctx.fillStyle = hl;
  ctx.fill();

  // 8-ball outline glow for emphasis
  if (id === EIGHT_ID) {
    ctx.beginPath();
    ctx.arc(cx, cy, r + 1, 0, Math.PI * 2);
    ctx.strokeStyle = "rgba(255,255,255,0.12)";
    ctx.lineWidth = 1;
    ctx.stroke();
  }
  ctx.restore();
}

function roundRect(ctx: CanvasRenderingContext2D, x: number, y: number, w: number, h: number, r: number) {
  ctx.beginPath();
  ctx.moveTo(x + r, y);
  ctx.arcTo(x + w, y, x + w, y + h, r);
  ctx.arcTo(x + w, y + h, x, y + h, r);
  ctx.arcTo(x, y + h, x, y, r);
  ctx.arcTo(x, y, x + w, y, r);
  ctx.closePath();
}

/**
 * Predict the aim line from the cue ball along (ux,uy). Returns a polyline
 * ending at the first object-ball contact or the rail, plus an optional
 * reflection segment. Uses canvas coords.
 */
function predictAim(
  balls: PhysBall[],
  sx: number,
  sy: number,
  ux: number,
  uy: number
): Array<{ x: number; y: number }> & {
  reflect?: { x0: number; y0: number; x1: number; y1: number };
  ghost?: { x: number; y: number; tx: number; ty: number };
  targetId?: number;
} {
  const out: Array<{ x: number; y: number }> = [{ x: sx, y: sy }];
  // Start just outside the cue ball so we don't self-intersect.
  const startX = sx + ux * (BALL_R + 0.5);
  const startY = sy + uy * (BALL_R + 0.5);
  // Ray-circle vs each object ball.
  let closestT = Infinity;
  let closestId = -1;
  let closestBX = 0, closestBY = 0;
  for (const b of balls) {
    if (b.id === CUE_ID || b.pocketed) continue;
    const [bx, by] = toCanvas(b.x, b.y);
    const dx = bx - startX;
    const dy = by - startY;
    const proj = dx * ux + dy * uy;
    if (proj <= 0) continue;
    const perp2 = dx * dx + dy * dy - proj * proj;
    const rSum = BALL_R * 2;
    if (perp2 > rSum * rSum) continue;
    const back = Math.sqrt(rSum * rSum - perp2);
    const t = proj - back;
    if (t < closestT) { closestT = t; closestId = b.id; closestBX = bx; closestBY = by; }
  }
  // Ray vs cushions (in canvas coords — table bounds CUSHION..w-CUSHION)
  const canvasW = DISP_W + 20; const canvasH = DISP_H + 20;
  const x0 = CUSHION, x1 = canvasW - CUSHION, y0 = CUSHION, y1 = canvasH - CUSHION;
  let railT = Infinity;
  if (ux > 0) railT = Math.min(railT, (x1 - startX) / ux);
  if (ux < 0) railT = Math.min(railT, (x0 - startX) / ux);
  if (uy > 0) railT = Math.min(railT, (y1 - startY) / uy);
  if (uy < 0) railT = Math.min(railT, (y0 - startY) / uy);

  const endT = Math.min(closestT, railT);
  if (!isFinite(endT)) {
    out.push({ x: startX + ux * 2000, y: startY + uy * 2000 });
    return out as Array<{ x: number; y: number }> & { reflect?: { x0: number; y0: number; x1: number; y1: number } };
  }
  const ex = startX + ux * endT;
  const ey = startY + uy * endT;
  out.push({ x: ex, y: ey });
  const ret = out as Array<{ x: number; y: number }> & {
    reflect?: { x0: number; y0: number; x1: number; y1: number };
    ghost?: { x: number; y: number; tx: number; ty: number };
    targetId?: number;
  };

  // Contact previews — only when the line ends ON an object ball.
  if (closestT <= endT && closestId >= 0) {
    ret.ghost = { x: ex, y: ey, tx: closestBX, ty: closestBY };
    ret.targetId = closestId;
  }

  if (endT === railT && closestT === Infinity) {
    // Reflect off first rail for one bounce — short preview.
    let rx = ux, ry = uy;
    if (Math.abs(ex - x0) < 0.5 || Math.abs(ex - x1) < 0.5) rx = -ux;
    if (Math.abs(ey - y0) < 0.5 || Math.abs(ey - y1) < 0.5) ry = -uy;
    const len = 140;
    ret.reflect = {
      x0: ex, y0: ey, x1: ex + rx * len, y1: ey + ry * len,
    };
  }
  return ret;
}
