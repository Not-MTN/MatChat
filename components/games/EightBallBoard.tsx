"use client";
import { Trans as PersianText, useT as usePersianText } from "@/lib/i18n";
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, useSyncExternalStore } from "react";
import type { EBBall } from "./game-ui";
import { ebFromState } from "./game-ui";
import type { BallInHandZone, EightBallMove } from "@/lib/games/eightball";
import {
  BALL_R as PHYS_BALL_R,
  POCKET_R as PHYS_POCKET_R,
  TABLE_H,
  TABLE_W,
  HEAD_STRING_X,
  CUE_ID,
  EIGHT_ID,
  POCKETS as PHYS_POCKETS,
  createShotPlayer,
  isValidCuePlacement,
  placeCueBall,
  quantizeAngle,
  quantizePower,
  quantizePos,
  quantizeSpin,
  type Ball as PhysBall,
  type ShotPlayer,
} from "@/lib/games/pool/physics";
import { getSfxEnabled, getSfxEnabledServer, poolSfx, subscribeSfx } from "./pool-sfx";

/**
 * 8-Ball Pool board.
 *
 * Authority: every displayed "rest position" comes from `view.state` (the
 * server snapshot). When the user shoots we OPTIMISTICALLY run the same
 * deterministic physics locally and animate balls frame-by-frame until they
 * settle. When the server responds the authoritative state snaps in (which
 * should match the client prediction byte-for-byte on the same physics
 * version). A mismatch is invisible — the server wins, same contract Connect 4
 * uses.
 *
 * ── THREE THINGS THIS LAYOUT IS BUILT AROUND ─────────────────────────────
 *
 * 1. NOTHING FLOATS ON THE FELT. The turn banner, the foul notice and the
 *    result card all live in a strip ABOVE the table. They used to be painted
 *    over the playing surface, which is exactly where the balls are — a player
 *    on the break could not see the rack behind "🚀 Your break". The felt is
 *    now reserved for the felt.
 *
 * 2. THE TABLE IS AS BIG AS THE SCREEN. The canvas backing store is sized to
 *    devicePixelRatio (so it is sharp, not stretched) and the CSS box is sized
 *    to whatever the container offers. "Theatre" mode fills the viewport, and
 *    on a portrait phone it can rotate the table 90° so a 2:1 landscape game
 *    gets the long axis of the screen — the single biggest playability win on
 *    a phone, and the reason a fullscreen button alone was not enough: iOS
 *    Safari has no element fullscreen to press. Theatre is an overlay, so the
 *    controls live INSIDE the shell with the felt (one set of buttons, arranged
 *    for the glass) and the table is sized against the screen minus them: a
 *    fullscreen board you have to leave fullscreen to shoot is not a fix.
 *
 * 3. AIMING DOES NOT NEED A PRECISE FINGER. A drag anywhere on the table aims
 *    the stick (pull back from the cue ball, the way a real stroke works) and
 *    sets power from the pull distance. On TOUCH the release only ARMS the
 *    shot — a separate Shoot button fires it — so a thumb that slips costs
 *    nothing. On a mouse the release still shoots, because that is what a
 *    desktop player's hand already does. Fine-aim nudges and a power slider
 *    are there for the last degree and the last five percent.
 */

/* ── Geometry ──────────────────────────────────────────────────────────── */

/** Rail thickness, in table units, drawn around the playing surface. */
const PAD = 100;
const VIEW_W = TABLE_W + PAD * 2;
const VIEW_H = TABLE_H + PAD * 2;
const BALL_R = PHYS_BALL_R;
const POCKET_R = PHYS_POCKET_R;

/** How far a drag has to travel to reach full power, in table units. */
const PULL_FULL = 460;
/** Shorter than this a drag is a tap, not a shot. */
const TAP_SLOP = 12;

/**
 * Theatre: the shell's padding plus the gap between felt and chrome, i.e. the
 * part of the screen the table can never have. The chrome's own height is
 * measured at runtime (it changes when the rotate button appears); this is
 * only the fixed gutter around it.
 */
const THEATRE_GUTTER = 28;
/**
 * What the chrome is assumed to cost on the very first fullscreen frame,
 * before a measurement exists — one floor per arrangement, because the two
 * differ by a spin picker and a rotate button. Deliberately on the high side:
 * a table sized a little small corrects itself a frame later, while one sized
 * too big pushes the Shoot button off the glass until the measurement lands.
 */
const THEATRE_CHROME_FLOOR_WIDE = 124;
const THEATRE_CHROME_FLOOR_STACKED = 216;
/**
 * Below this viewport height a 2:1 table and its controls cannot both be on
 * screen, so the inline board offers fullscreen instead of making the player
 * scroll from the felt to the Shoot button and back for every shot.
 */
const CRAMPED_VIEWPORT_H = 620;

/**
 * Shot playback speed. The simulation's own clock is real — a hard shot takes
 * ~3.5 s of sim time — but nobody wants to watch 3.5 s of felt. Playing the
 * deterministic replay at 1.45× is purely cosmetic: the frames come from the
 * same physics the server ran, only faster.
 */
const PLAYBACK_RATE = 1.45;

/** BALL COLORS (indexed by ball id 0..15) */
const BALL_COLORS: Record<number, { fill: string; stripe?: boolean; text?: string }> = {
  0:  { fill: "#f8f6ec" }, // cue
  1:  { fill: "#f2c31f", text: "1" },
  2:  { fill: "#1f5bb5", text: "2" },
  3:  { fill: "#cf2f2b", text: "3" },
  4:  { fill: "#5b2b7e", text: "4" },
  5:  { fill: "#ef7a1a", text: "5" },
  6:  { fill: "#1c7a41", text: "6" },
  7:  { fill: "#8a2526", text: "7" },
  8:  { fill: "#131313", text: "8" },
  9:  { fill: "#f2c31f", stripe: true, text: "9" },
  10: { fill: "#1f5bb5", stripe: true, text: "10" },
  11: { fill: "#cf2f2b", stripe: true, text: "11" },
  12: { fill: "#5b2b7e", stripe: true, text: "12" },
  13: { fill: "#ef7a1a", stripe: true, text: "13" },
  14: { fill: "#1c7a41", stripe: true, text: "14" },
  15: { fill: "#8a2526", stripe: true, text: "15" },
};

const SOLID_IDS = [1, 2, 3, 4, 5, 6, 7];
const STRIPE_IDS = [9, 10, 11, 12, 13, 14, 15];

/** Deterministic felt speckle (hash-noise, NOT Math.random, so the texture is
    identical on every render of every client). */
const FELT_DOTS: Array<[number, number, number, number]> = (() => {
  const out: Array<[number, number, number, number]> = [];
  let s = 0x1a2b3c4d;
  const rand = () => {
    s ^= s << 13; s ^= s >>> 17; s ^= s << 5; s = s >>> 0;
    return s / 0xffffffff;
  };
  for (let i = 0; i < 700; i++) out.push([rand(), rand(), 0.6 + rand() * 1.6, 0.012 + rand() * 0.035]);
  return out;
})();

/* ── Props ─────────────────────────────────────────────────────────────── */

export interface PoolBoardProps {
  state: Record<string, unknown>;
  playable: boolean;
  isMyTurn: boolean;
  myGroup: "solids" | "stripes" | null;
  onShoot: (move: EightBallMove) => void;
  pending: boolean;
  lastFoul: string | null;
  ballInHand: boolean;
  /** Which part of the table a ball-in-hand placement covers. */
  bihZone?: BallInHandZone | null;
  isBreak: boolean;
  result: { winner: number | null; reason: string } | null;
  yourSeat: number | null;
  /** Player labels come from the same authoritative view as the board. */
  players?: ReadonlyArray<{
    seat: number;
    name: string | null;
    displayName: string | null;
    username: string;
  }>;
  /** "card" renders inside a chat bubble: no theatre button, tighter chrome. */
  size?: "card" | "full";
}

/** A ball visually sinking into a pocket (physics already owns its removal). */
interface SinkFx {
  id: number;
  fromX: number;
  fromY: number;
  toX: number;
  toY: number;
  t0: number;
}
const SINK_MS = 260;

/**
 * A contact the simulation actually resolved, handed to us for free by
 * `ShotPlayer.impacts`. The renderer used to re-derive these by scanning all
 * 120 ball pairs every frame, which cost work AND was a guess: the pairs it
 * found are the ones that happen to overlap at frame boundaries, not the ones
 * the physics settled. These are the real ones, with the closing speed that
 * decides how loud the click is, how big the flash is and how hard the phone
 * buzzes.
 */
interface ImpactFx {
  x: number;
  y: number;
  v: number;
  rail: boolean;
  t0: number;
}
const IMPACT_MS = 240;
/** Below this closing speed a contact is felt as nothing — a settling kiss. */
const IMPACT_MIN_V = 90;

/**
 * How long the stick takes to pull back and strike before the simulation is
 * allowed to start. Without it the balls teleport from "aimed" to "moving",
 * which is the single biggest thing that made the old board feel like a
 * diagram rather than a table.
 */
const STROKE_MS = 230;
/** Pull-back at full power, and how far the tip drives THROUGH the ball. */
const STROKE_PULL_MAX = 130;
const STROKE_FOLLOW_THROUGH = 20;

/**
 * Best-effort haptics. Only some mobile browsers implement `vibrate`; every
 * other one is a no-op, and a browser that refuses must not cost us a frame.
 */
function buzz(closingSpeed: number): void {
  if (typeof navigator === "undefined" || typeof navigator.vibrate !== "function") return;
  const ms = Math.round(8 + Math.min(1, closingSpeed / 5000) * 22);
  try {
    navigator.vibrate(ms);
  } catch {
    /* vibration is a courtesy, never a requirement */
  }
}

/** The pocket (table coords) nearest to a point. */
function nearestPocket(x: number, y: number): { x: number; y: number } {
  let best = PHYS_POCKETS[0]!;
  let bestD = Infinity;
  for (const pk of PHYS_POCKETS) {
    const d = (pk.x - x) * (pk.x - x) + (pk.y - y) * (pk.y - y);
    if (d < bestD) {
      bestD = d;
      best = pk;
    }
  }
  return best;
}

/* ── The board ─────────────────────────────────────────────────────────── */

export function EightBallBoard(props: PoolBoardProps) {
  const translateStaticLabel = usePersianText();
  const {
    state, playable, isMyTurn, myGroup, onShoot, pending, lastFoul,
    ballInHand, bihZone, isBreak, result, yourSeat, players, size = "full",
  } = props;
  const zone: BallInHandZone | null = ballInHand ? (bihZone === "kitchen" ? "kitchen" : "table") : null;

  const eb = useMemo(() => ebFromState(state), [state]);
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const shellRef = useRef<HTMLDivElement | null>(null);
  const tableRef = useRef<HTMLDivElement | null>(null);

  /* ── Sizing: CSS box from the container, backing store from the DPR ──── */
  const [cssW, setCssW] = useState(640);
  const [dpr, setDpr] = useState(1);
  useLayoutEffect(() => {
    const el = tableRef.current;
    if (!el) return;
    const measure = () => {
      const rect = el.getBoundingClientRect();
      const w = Math.max(220, Math.floor(rect.width || 640));
      setCssW((prev) => (Math.abs(prev - w) < 1 ? prev : w));
      const r = typeof window !== "undefined" ? Math.min(3, window.devicePixelRatio || 1) : 1;
      setDpr((prev) => (prev === r ? prev : r));
    };
    measure();
    if (typeof ResizeObserver === "undefined") return;
    const ro = new ResizeObserver(measure);
    ro.observe(el);
    return () => ro.disconnect();
  }, []);

  const cssH = Math.round((cssW * VIEW_H) / VIEW_W);

  /* ── Theatre + rotation ─────────────────────────────────────────────── */
  const [theatre, setTheatre] = useState(false);
  const [rotated, setRotated] = useState(false);
  const soundOn = useSyncExternalStore(subscribeSfx, getSfxEnabled, getSfxEnabledServer);
  /**
   * The theatre shell's own box, and the height of the chrome inside it. Both
   * are measured rather than derived from `window`, because the shell — not
   * the window — is what fullscreen actually shows.
   */
  const [shellBox, setShellBox] = useState({ w: 0, h: 0 });
  const [measuredChromeH, setMeasuredChromeH] = useState(0);
  const chromeRef = useRef<HTMLDivElement | null>(null);

  /** Live viewport, so theatre mode can size the table to fit both axes. */
  const [vp, setVp] = useState({ w: 1024, h: 768 });
  useEffect(() => {
    if (typeof window === "undefined") return;
    const read = () => setVp({ w: window.innerWidth, h: window.innerHeight });
    read();
    window.addEventListener("resize", read);
    window.addEventListener("orientationchange", read);
    return () => {
      window.removeEventListener("resize", read);
      window.removeEventListener("orientationchange", read);
    };
  }, []);

  useEffect(() => {
    if (typeof document === "undefined") return;
    const prev = document.body.style.overflow;
    if (theatre) document.body.style.overflow = "hidden";
    return () => {
      document.body.style.overflow = prev;
    };
  }, [theatre]);

  const toggleTheatre = useCallback(() => {
    setTheatre((on) => {
      const next = !on;
      const el = shellRef.current;
      if (next && el && typeof el.requestFullscreen === "function") {
        void el.requestFullscreen?.().catch(() => {
          /* iOS Safari has no element fullscreen — the CSS overlay is the fallback */
        });
        // Leaving theatre must also leave rotation — a sideways table with no
        // chrome around it is just a confusing page.
        setRotated(false);
      } else if (!next && typeof document !== "undefined" && document.fullscreenElement) {
        void document.exitFullscreen?.().catch(() => {});
      }
      return next;
    });
  }, []);

  /*
   * Measure the theatre while it is up: the shell's box (what fullscreen is
   * really showing — on iOS `window.innerHeight` counts the area under the URL
   * bar, which would size a table whose controls then hang off the bottom) and
   * the chrome inside it (status line + controls), which is what the table has
   * to leave room for. ResizeObserver, because the chrome's height changes
   * under us when the rotate button appears on a portrait screen.
   */
  useLayoutEffect(() => {
    /*
     * Nothing to measure outside theatre — the inline table is sized by its
     * container. A box left over from the previous fullscreen session is kept:
     * as a first-frame estimate it beats the window's own size, and the
     * measurement below replaces it a moment later.
     */
    if (typeof window === "undefined" || !theatre) return;
    const measure = () => {
      const shell = shellRef.current;
      if (shell) {
        const r = shell.getBoundingClientRect();
        setShellBox((prev) =>
          Math.abs(prev.w - r.width) < 1 && Math.abs(prev.h - r.height) < 1
            ? prev
            : { w: Math.round(r.width), h: Math.round(r.height) }
        );
      }
      const chrome = chromeRef.current;
      if (chrome) {
        const h = Math.round(chrome.getBoundingClientRect().height);
        setMeasuredChromeH((prev) => (prev === h ? prev : h));
      }
    };
    measure();
    window.addEventListener("resize", measure);
    window.addEventListener("orientationchange", measure);
    if (typeof ResizeObserver === "undefined") {
      return () => {
        window.removeEventListener("resize", measure);
        window.removeEventListener("orientationchange", measure);
      };
    }
    const ro = new ResizeObserver(measure);
    if (shellRef.current) ro.observe(shellRef.current);
    if (chromeRef.current) ro.observe(chromeRef.current);
    return () => {
      ro.disconnect();
      window.removeEventListener("resize", measure);
      window.removeEventListener("orientationchange", measure);
    };
  }, [theatre]);

  /*
   * Leaving fullscreen has to leave theatre, whichever way it happens. A
   * browser with element fullscreen exits on its own Esc and says so through
   * `fullscreenchange`; a browser without one (iOS Safari) has no event to
   * fire, so the overlay listens for Esc itself. Without this the overlay
   * outlived the fullscreen it was imitating.
   */
  useEffect(() => {
    if (!theatre || typeof document === "undefined") return;
    const onFullscreenChange = () => {
      if (!document.fullscreenElement) setTheatre(false);
    };
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape" && !document.fullscreenElement) setTheatre(false);
    };
    document.addEventListener("fullscreenchange", onFullscreenChange);
    document.addEventListener("keydown", onKeyDown);
    return () => {
      document.removeEventListener("fullscreenchange", onFullscreenChange);
      document.removeEventListener("keydown", onKeyDown);
    };
  }, [theatre]);

  /* ── Interaction state ──────────────────────────────────────────────── */
  const animRef = useRef<{ player: ShotPlayer } | null>(null);
  const renderBallsRef = useRef<PhysBall[] | null>(null);
  const rafTickRef = useRef(0);
  const [animating, setAnimating] = useState(false);

  /** Live placement drag (table units). */
  const [placing, setPlacing] = useState<{ x: number; y: number; valid: boolean } | null>(null);
  /** Committed cue-ball placement (table units). */
  const [placed, setPlaced] = useState<{ x: number; y: number } | null>(null);
  /** The current aim. Held after a touch release so Shoot can fire it. */
  const [aim, setAim] = useState<{ angle: number; power: number } | null>(null);
  const [dragging, setDragging] = useState(false);
  /**
   * English, as a fraction of the tip's offset from the cue ball's centre.
   * Quantized on the way out with the same `quantizeSpin` the server uses, so
   * what the player picks is exactly what the server simulates.
   */
  const [spin, setSpin] = useState<{ x: number; y: number }>({ x: 0, y: 0 });
  /** True between a touch release and the Shoot tap. */
  const armed = aim !== null && !dragging;

  // Shot-replay bookkeeping for an incoming opponent shot.
  const prevBallsRef = useRef<PhysBall[] | null>(null);
  const prevShotsLenRef = useRef<number | null>(null);
  const selfShotRef = useRef(false);
  const sinkFxRef = useRef<Map<number, SinkFx>>(new Map());
  const impactFxRef = useRef<ImpactFx[]>([]);
  /** The stick's animated stroke, live only for the STROKE_MS before the sim. */
  const strokeRef = useRef<{ angle: number; power: number; x: number; y: number; t0: number } | null>(null);
  /**
   * Cumulative roll per ball, in radians. A ball rolling without slipping
   * turns by arcLength / BALL_R, so this is the whole of the extra state the
   * rotation needs — and it deliberately lives here rather than in the wire
   * state. Rotation is what a ball LOOKS like, not where it IS: two seats may
   * see a slightly different seam without the game differing by a byte, and a
   * stored position that carried a spin would be a lie the next reader could
   * act on.
   */
  const rollRef = useRef<Map<number, { roll: number; dx: number; dy: number }>>(new Map());
  const lastFoulRef = useRef<string | null>(lastFoul);

  /* ── Shot playback ──────────────────────────────────────────────────── */
  const animateShot = useCallback(
    (
      startBalls: PhysBall[],
      angle: number,
      power: number,
      cuePos?: { x: number; y: number },
      spinUsed?: { x: number; y: number }
    ) => {
      const working = startBalls.map((b) => ({ ...b }));
      if (cuePos) placeCueBall(working, cuePos.x, cuePos.y);
      const player = createShotPlayer(working, angle, power, spinUsed);
      setAnimating(true);
      renderBallsRef.current = player.balls.map((b) => ({ ...b }));
      sinkFxRef.current.clear();
      impactFxRef.current.length = 0;
      const cue0 = working[CUE_ID]!;
      // The stroke plays first; the simulation is held still until it lands.
      strokeRef.current = { angle, power, x: cue0.x, y: cue0.y, t0: performance.now() };

      const seenSunk = new Set(player.pocketed);
      const lastPos = new Map<number, { x: number; y: number }>();
      for (const b of player.balls) lastPos.set(b.id, { x: b.x, y: b.y });
      // For the click/rail sounds: last frame's positions + who was on a rail.
      const wasTouching = new Map<number, boolean>();

      let lastT = performance.now();
      const tick = (t: number) => {
        if (animRef.current?.player !== player) return;
        const dt = Math.min(0.05, (t - lastT) / 1000);
        lastT = t;
        // Hold the table still while the stick pulls back and strikes.
        const stroke = strokeRef.current;
        if (stroke && t - stroke.t0 < STROKE_MS) {
          rafTickRef.current = requestAnimationFrame(tick);
          return;
        }
        if (stroke) {
          strokeRef.current = null;
          poolSfx.cue(power);
          buzz(1200 + power * 3000);
        }
        player.advance(dt * PLAYBACK_RATE);

        // New pots → sink effect + the pocket sound.
        for (const id of player.pocketed) {
          if (seenSunk.has(id)) continue;
          seenSunk.add(id);
          const from = lastPos.get(id) ?? { x: TABLE_W / 2, y: TABLE_H / 2 };
          const pk = nearestPocket(from.x, from.y);
          sinkFxRef.current.set(id, { id, fromX: from.x, fromY: from.y, toX: pk.x, toY: pk.y, t0: performance.now() });
          poolSfx.pocket();
        }

        // Transients, straight from the simulation's own contact log.
        let loudest = 0;
        let railHit = 0;
        let haptic = 0;
        const live = player.balls;
        const fxNow = performance.now();
        // Keep only flashes still visible; a long break can produce many
        // contacts and should not leave an ever-growing render-side log.
        impactFxRef.current = impactFxRef.current.filter((fx) => fxNow - fx.t0 < IMPACT_MS);
        for (const im of player.impacts) {
          if (im.v < IMPACT_MIN_V) continue;
          const strength = Math.min(1, im.v / 5000);
          if (im.rail) railHit = Math.max(railHit, Math.min(1, im.v / 4000));
          else loudest = Math.max(loudest, strength);
          haptic = Math.max(haptic, im.v);
          impactFxRef.current.push({ x: im.x, y: im.y, v: im.v, rail: im.rail, t0: fxNow });
        }
        // A rail contact the cushion gap let through without an impulse still
        // deserves a tick of sound; the physics only reports resolved contacts.
        for (let i = 0; i < live.length; i++) {
          const a = live[i]!;
          if (a.pocketed) continue;
          const onRailNow =
            a.x <= BALL_R + 1 || a.x >= TABLE_W - BALL_R - 1 || a.y <= BALL_R + 1 || a.y >= TABLE_H - BALL_R - 1;
          if (onRailNow && !wasTouching.get(a.id) && Math.hypot(a.vx, a.vy) > 40) {
            railHit = Math.max(railHit, Math.min(1, Math.hypot(a.vx, a.vy) / 4000));
          }
          wasTouching.set(a.id, onRailNow);
        }
        if (loudest > 0) poolSfx.click(loudest);
        if (railHit > 0) poolSfx.rail(railHit);
        if (haptic > 0) buzz(haptic);

        // Rolling: advance each ball's rotation by the arc it just covered.
        for (const b of live) {
          const prev = lastPos.get(b.id)!;
          const dist = Math.hypot(b.x - prev.x, b.y - prev.y);
          if (!b.pocketed && dist > 0.001) {
            const e = rollRef.current.get(b.id) ?? { roll: 0, dx: 1, dy: 0 };
            e.roll += dist / BALL_R;
            e.dx = (b.x - prev.x) / dist;
            e.dy = (b.y - prev.y) / dist;
            rollRef.current.set(b.id, e);
          }
          lastPos.set(b.id, { x: b.x, y: b.y });
        }
        renderBallsRef.current = live.map((b) => ({ ...b }));

        if (player.done) {
          animRef.current = null;
          setTimeout(() => {
            if (!animRef.current) {
              renderBallsRef.current = null;
              setAnimating(false);
            }
          }, 320);
          return;
        }
        rafTickRef.current = requestAnimationFrame(tick);
      };
      rafTickRef.current = requestAnimationFrame(tick);
      animRef.current = { player };
    },
    []
  );

  useEffect(
    () => () => {
      cancelAnimationFrame(rafTickRef.current);
      animRef.current = null;
      strokeRef.current = null;
    },
    []
  );

  /* ── Reconcile an authoritative snapshot ─────────────────────────────── */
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
          typeof shot.cx === "number" && typeof shot.cy === "number" ? { x: shot.cx, y: shot.cy } : undefined;
        animRef.current = null;
        renderBallsRef.current = null;
        animateShot(
          prevBalls,
          shot.a,
          shot.pw,
          cuePos,
          typeof shot.sx === "number" || typeof shot.sy === "number"
            ? { x: shot.sx ?? 0, y: shot.sy ?? 0 }
            : undefined
        );
        const t = setTimeout(() => {
          setPlacing(null);
          setPlaced(null);
          setAim(null);
        }, 0);
        return () => clearTimeout(t);
      }
    }

    // Hard reset.
    animRef.current = null;
    renderBallsRef.current = null;
    strokeRef.current = null;
    impactFxRef.current.length = 0;
    sinkFxRef.current.clear();
    const t = setTimeout(() => {
      setAnimating(false);
      setPlacing(null);
      setPlaced(null);
      setAim(null);
    }, 0);
    return () => clearTimeout(t);
  }, [state, animateShot]);

  /* ── The balls to paint ─────────────────────────────────────────────── */
  const snapshotBalls = useMemo<PhysBall[] | null>(
    () =>
      eb
        ? eb.balls.map((b: EBBall) => ({ id: b.id, x: b.x, y: b.y, vx: 0, vy: 0, pocketed: b.p === 1 }))
        : null,
    [eb]
  );
  useEffect(() => {
    prevBallsRef.current = snapshotBalls;
  }, [snapshotBalls]);

  const [frameBalls, setFrameBalls] = useState<PhysBall[] | null>(null);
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

  const ballsToRender = useMemo<PhysBall[] | null>(() => {
    const base = frameBalls ?? snapshotBalls;
    if (!base) return null;
    // While a placement is chosen but not yet shot, the server snapshot still
    // has the cue pocketed — paint it where the player put it.
    if (placed) {
      return base.map((b) => (b.id === CUE_ID ? { ...b, x: placed.x, y: placed.y, pocketed: false } : b));
    }
    return base;
  }, [frameBalls, snapshotBalls, placed]);

  const cueOnTable = useMemo(() => {
    const cue = ballsToRender?.[CUE_ID];
    return !!cue && !cue.pocketed;
  }, [ballsToRender]);

  // On the 8: every ball of my group is down and the game is still running.
  const onEightNow = useMemo(() => {
    if (!ballsToRender || !myGroup || eb?.result) return false;
    const ids = myGroup === "solids" ? SOLID_IDS : STRIPE_IDS;
    return ids.every((id) => ballsToRender[id]?.pocketed === true);
  }, [ballsToRender, myGroup, eb]);

  // A foul that just landed gets its sound once.
  useEffect(() => {
    if (lastFoul && lastFoul !== lastFoulRef.current) poolSfx.foul();
    lastFoulRef.current = lastFoul;
  }, [lastFoul]);

  // Win / lose sting, once per result.
  const resultRef = useRef<string | null>(null);
  useEffect(() => {
    const r = result;
    const key = r ? `${r.winner}:${r.reason}` : null;
    if (key && key !== resultRef.current) {
      if (r && r.winner === yourSeat) poolSfx.win();
      else if (r && r.winner !== null) poolSfx.lose();
    }
    resultRef.current = key;
  }, [result, yourSeat]);

  const canPlay = !!eb && playable && isMyTurn && !pending && !animating && !result;
  /**
   * The opening break is the ONE ball-in-hand that may be taken without
   * choosing a spot: the cue already sits on the head spot, which is behind the
   * head string by construction, and the engine accepts a placement-less break
   * as "break from where it is". So the break never forces a drag first.
   */
  const canBreakFromSpot = isBreak && zone !== null && !placed;
  const needsPlacement = zone !== null && !placed && !canBreakFromSpot;

  /* ── Paint ──────────────────────────────────────────────────────────── */
  useEffect(() => {
    let raf = 0;
    const draw = () => {
      const c = canvasRef.current;
      if (!c) {
        raf = requestAnimationFrame(draw);
        return;
      }
      const wantW = Math.max(1, Math.round(cssW * dpr));
      const wantH = Math.max(1, Math.round(cssH * dpr));
      if (c.width !== wantW || c.height !== wantH) {
        c.width = wantW;
        c.height = wantH;
      }
      const ctx = c.getContext("2d");
      if (ctx) {
        const now = performance.now();
        const sinkMap = sinkFxRef.current;
        if (sinkMap.size) {
          for (const [id, fx] of sinkMap) if (now - fx.t0 > SINK_MS) sinkMap.delete(id);
        }
        render(ctx, wantW, wantH, {
          balls: ballsToRender ?? [],
          aim: canPlay && !needsPlacement ? aim : null,
          stroke: strokeRef.current,
          placing: canPlay && needsPlacement ? placing : null,
          myGroup,
          zone,
          onEight: onEightNow,
          result: result ?? null,
          sinks: [...sinkMap.values()],
          impacts: impactFxRef.current,
          rolls: rollRef.current,
          canPlay,
          cueOnTable,
          now,
        });
      }
      raf = requestAnimationFrame(draw);
    };
    raf = requestAnimationFrame(draw);
    return () => cancelAnimationFrame(raf);
  }, [ballsToRender, aim, placing, myGroup, zone, onEightNow, result, canPlay, needsPlacement, cssW, cssH, dpr, cueOnTable]);

  /* ── Pointer ────────────────────────────────────────────────────────── */

  /** Client coords → table coords, rotation-aware. */
  const toTable = useCallback(
    (clientX: number, clientY: number): { x: number; y: number } => {
      const el = canvasRef.current;
      if (!el) return { x: 0, y: 0 };
      const r = el.getBoundingClientRect();
      let lx: number;
      let ly: number;
      let lw: number;
      let lh: number;
      if (rotated) {
        // rotate(90deg): the bounding box is the swapped box. Derivation:
        // local (u,v) → screen offset (H − v, u), so invert that.
        lx = clientY - r.top;
        ly = r.width - (clientX - r.left);
        lw = r.height;
        lh = r.width;
      } else {
        lx = clientX - r.left;
        ly = clientY - r.top;
        lw = r.width;
        lh = r.height;
      }
      if (lw <= 0 || lh <= 0) return { x: 0, y: 0 };
      return {
        x: (lx / lw) * VIEW_W - PAD,
        y: (ly / lh) * VIEW_H - PAD,
      };
    },
    [rotated]
  );

  const placementOk = useCallback(
    (x: number, y: number, balls: PhysBall[]): boolean => {
      const probe = balls.map((b) => ({ ...b, pocketed: b.id === CUE_ID ? true : b.pocketed }));
      return isValidCuePlacement(probe, x, y, { behindHeadString: zone === "kitchen" });
    },
    [zone]
  );

  const onPointerDown = (ev: React.PointerEvent) => {
    if (!canPlay || !ballsToRender) return;
    const p = toTable(ev.clientX, ev.clientY);
    (ev.currentTarget as HTMLElement).setPointerCapture?.(ev.pointerId);
    setDragging(true);
    if (needsPlacement) {
      const ok = placementOk(p.x, p.y, ballsToRender);
      setPlacing({ x: p.x, y: p.y, valid: ok });
      return;
    }
    const cue = ballsToRender[CUE_ID];
    if (!cue || cue.pocketed) return;
    setAim(aimFrom(cue.x, cue.y, p.x, p.y));
  };

  const onPointerMove = (ev: React.PointerEvent) => {
    if (!dragging || !canPlay || !ballsToRender) return;
    const p = toTable(ev.clientX, ev.clientY);
    if (needsPlacement) {
      setPlacing({ x: p.x, y: p.y, valid: placementOk(p.x, p.y, ballsToRender) });
      return;
    }
    const cue = ballsToRender[CUE_ID];
    if (!cue || cue.pocketed) return;
    setAim(aimFrom(cue.x, cue.y, p.x, p.y));
  };

  const onPointerUp = (ev: React.PointerEvent) => {
    (ev.currentTarget as HTMLElement).releasePointerCapture?.(ev.pointerId);
    if (!dragging) return;
    setDragging(false);
    if (!canPlay || !ballsToRender) return;

    if (needsPlacement) {
      if (placing?.valid) {
        setPlaced({ x: quantizePos(placing.x), y: quantizePos(placing.y) });
        poolSfx.place();
      }
      // An invalid release keeps the previous commitment (there may be none),
      // so a thumb that slides off the felt costs nothing.
      setPlacing(null);
      return;
    }
    // A mouse or pen release fires — that is the gesture a desktop hand makes.
    // A touch release only ARMS the shot, so a slipped thumb is free.
    if (ev.pointerType === "mouse" || ev.pointerType === "pen") {
      if (aim && aim.power > 0) fire(aim.angle, aim.power);
      else setAim(null);
    }
  };

  const fire = (angle: number, power: number) => {
    if (!ballsToRender || !canPlay) return;
    const cue = ballsToRender[CUE_ID];
    if (!cue) return;
    // A hand must be placed before it is shot — except the opening break,
    // which the engine takes from the head spot when no placement is sent.
    if (zone !== null && !placed && !canBreakFromSpot) return;
    const qAngle = quantizeAngle(angle);
    const qPower = quantizePower(power);
    if (qPower <= 0) return;
    const qSpinX = quantizeSpin(spin.x);
    const qSpinY = quantizeSpin(spin.y);
    const move: EightBallMove = { angle: qAngle, power: qPower };
    if (qSpinX !== 0) move.spinX = qSpinX;
    if (qSpinY !== 0) move.spinY = qSpinY;
    const spinUsed = qSpinX !== 0 || qSpinY !== 0 ? { x: qSpinX, y: qSpinY } : undefined;
    let snapPlaced: { x: number; y: number } | undefined;
    if (zone !== null && placed) {
      snapPlaced = { x: quantizePos(placed.x), y: quantizePos(placed.y) };
      move.cueBallX = snapPlaced.x;
      move.cueBallY = snapPlaced.y;
    }
    selfShotRef.current = true;
    animateShot(ballsToRender, qAngle, qPower, snapPlaced, spinUsed);
    setPlaced(null);
    setPlacing(null);
    setAim(null);
    onShoot(move);
  };

  const nudge = (delta: number) => {
    setAim((a) => (a ? { ...a, angle: quantizeAngle(a.angle + delta) } : a));
  };
  const setPower = (p: number) => {
    const v = Math.min(1, Math.max(0.05, p));
    setAim((a) => (a ? { ...a, power: quantizePower(v) } : { angle: 0, power: quantizePower(v) }));
  };

  /* ── Render ─────────────────────────────────────────────────────────── */
  const activeSeat = yourSeat === null ? null : isMyTurn ? yourSeat : 1 - yourSeat;
  const playerLabel = (seat: number): string => {
    const player = players?.find((p) => p.seat === seat);
    return player?.displayName || player?.name || player?.username ||
      (yourSeat === seat ? "You" : "Opponent");
  };
  const status = statusFor({
    result, yourSeat, pending, animating, canPlay, isMyTurn, playable,
    isBreak, zone, placing, placed, aim, lastFoul, onEightNow,
  });

  const RATIO = VIEW_W / VIEW_H;

  /* ── Theatre geometry ────────────────────────────────────────────────────
     Theatre is a `fixed` overlay, and where the browser allows it a real
     element fullscreen — either way the shell IS the screen, so the shell's
     own box is the honest measure of the space the table has. (`window
     .innerHeight` on iOS includes the area under the URL bar, which would
     push the controls off the bottom of the glass.) The chrome sharing that
     screen is measured rather than guessed, because its height changes when
     the rotate button appears or the spin picker is dropped for a row. */
  const boxW = shellBox.w || vp.w;
  const boxH = shellBox.h || vp.h;
  /**
   * Too short a screen for a 2:1 table AND its controls — the honest answer is
   * fullscreen, so the inline board says so rather than making the player
   * scroll from the felt to the Shoot button for every shot.
   */
  const cramped = vp.h < CRAMPED_VIEWPORT_H;
  /**
   * A landscape screen has width to spare and no height at all, so the whole
   * control set shares ONE band there; portrait stacks it in two rows under
   * the felt. Same controls, arranged for the glass they are on.
   */
  const wideTheatre = theatre && boxW >= boxH;
  /** The measured chrome, with a per-arrangement floor for the first frame. */
  const chromeH = theatre
    ? Math.max(measuredChromeH, wideTheatre ? THEATRE_CHROME_FLOOR_WIDE : THEATRE_CHROME_FLOOR_STACKED)
    : 0;
  const availW = Math.max(220, boxW - THEATRE_GUTTER);
  const availH = Math.max(140, boxH - THEATRE_GUTTER - chromeH);

  // In theatre the table has to fit BOTH axes and leave room for the controls
  // that live in there with it. Rotated, its long side runs down the screen,
  // so the limits swap — that swap is the whole point of rotating.
  const tableStyle: React.CSSProperties = rotated
    ? {
        width: Math.max(220, Math.min(availH, availW * RATIO)),
        aspectRatio: `${VIEW_W} / ${VIEW_H}`,
      }
    : theatre
      ? { maxWidth: Math.max(220, availH * RATIO), aspectRatio: `${VIEW_W} / ${VIEW_H}` }
      : { aspectRatio: `${VIEW_W} / ${VIEW_H}` };

  /* ── The controls, defined once ──────────────────────────────────────────
     Every control exists ONCE here and is then arranged. That placement is
     not a detail: theatre mode is a fixed overlay (and, where the browser
     supports it, a real element fullscreen), so a control rendered outside
     the shell is a control the player cannot reach — going fullscreen used
     to produce a beautiful big table with no Shoot button anywhere on the
     screen. Three arrangements, one set of buttons: roomy under the inline
     table, one band beside the felt in landscape theatre, two rows under it
     in portrait theatre. */

  const powerPct = Math.round((aim?.power ?? 0) * 100);
  const power = aim?.power ?? 0;
  /** The two states that take the shot controls away: not your turn, or a hand still to place. */
  const controlsOff = !canPlay || needsPlacement;
  const mustPlaceFirst = zone !== null && !placed && !canBreakFromSpot;

  const powerSlider = (
    <input
      type="range"
      min={5}
      max={100}
      step={1}
      value={powerPct}
      disabled={controlsOff}
      onChange={(e) => setPower(Number(e.target.value) / 100)}
      aria-label={translateStaticLabel("Shot power")}
      className="pool-range h-8 min-h-8 flex-1 disabled:opacity-40"
    />
  );

  /** The bar is the inline board's at-a-glance read; fullscreen gets a pill. */
  const powerBar = (
    <div className="relative h-2.5 flex-1 overflow-hidden rounded-full bg-black/45 ring-1 ring-white/10">
      <div
        className="h-full rounded-full transition-[width] duration-75"
        style={{ width: `${powerPct}%`, background: powerGradient(power) }}
      />
    </div>
  );

  const powerReadout = (
    <span
      className={
        theatre
          ? "w-11 shrink-0 rounded-md py-0.5 text-center text-[11px] font-bold tabular-nums text-white"
          : "w-9 shrink-0 text-end text-[11px] font-bold tabular-nums text-white/75"
      }
      style={theatre ? { background: powerGradient(power) } : undefined}
    >
      {powerPct}%
    </span>
  );

  const nudgeBtn = (dir: -1 | 1) => (
    <button
      type="button"
      onClick={() => nudge(dir * 0.004)}
      disabled={controlsOff || !aim}
      aria-label={dir < 0 ? "Aim left" : "Aim right"}
      className={`flex items-center justify-center rounded-xl bg-white/[0.07] text-[16px] text-white/80 ring-1 ring-white/10 transition active:scale-95 disabled:opacity-30 ${
        theatre ? "h-10 w-10 shrink-0" : "h-11 min-h-11 w-11"
      }`}
    >
      {dir < 0 ? "⟲" : "⟳"}
    </button>
  );

  const shootBtn = (
    <button
      type="button"
      onClick={() => {
        if (aim) fire(aim.angle, aim.power);
      }}
      disabled={!canPlay || !aim || aim.power <= 0 || mustPlaceFirst}
      className="flex h-11 min-h-11 min-w-[112px] flex-1 items-center justify-center gap-1.5 rounded-xl bg-emerald-500 px-3 text-[14px] font-extrabold text-white shadow-[0_10px_30px_-12px_rgba(16,185,129,0.9)] transition active:scale-[0.98] disabled:bg-white/10 disabled:text-white/40 disabled:shadow-none"
    >
      🎯 {canBreakFromSpot && !placed ? "Break from the spot" : armed ? "Fire!" : "Shoot"}
    </button>
  );

  const placeHint = (
    <span
      className={`flex items-center justify-center rounded-xl bg-sky-400/10 px-3 text-[12px] font-semibold text-sky-100 ring-1 ring-sky-300/25 ${
        theatre ? "h-11 min-h-11 min-w-[112px] flex-1" : "h-11 min-h-11 flex-1"
      }`}
    >
      {theatre
        ? "Place the cue ball first"
        : placing
          ? placing.valid
            ? "Release to place the cue ball"
            : "Can't place the cue ball there"
          : zone === "kitchen"
            ? "Drag on the shaded kitchen to place the cue ball"
            : "Drag on the table to place the cue ball"}
    </span>
  );

  const moveCueBtn = (
    <button
      type="button"
      onClick={() => {
        setPlaced(null);
        setAim(null);
      }}
      aria-label={translateStaticLabel("Move the cue ball")}
      className={`flex items-center justify-center rounded-xl bg-white/[0.07] font-semibold text-white/75 ring-1 ring-white/10 transition active:scale-95 ${
        theatre ? "h-11 w-11 shrink-0 text-[15px]" : "h-11 min-h-11 px-3 text-[12px]"
      }`}
    >
      {theatre ? "↺" : "Move cue"}
    </button>
  );

  const centerSpinBtn = (
    <button
      type="button"
      onClick={() => setSpin({ x: 0, y: 0 })}
      disabled={!canPlay || (spin.x === 0 && spin.y === 0)}
      aria-label={translateStaticLabel("Center cue ball spin")}
      className={`flex shrink-0 items-center justify-center rounded-lg bg-white/[0.07] font-bold text-white/70 ring-1 ring-white/10 transition active:scale-95 disabled:opacity-30 ${
        theatre ? "h-10 w-10 text-[15px]" : "ms-auto h-9 min-h-9 px-2 text-[11px]"
      }`}
    >
      {theatre ? "◎" : "Center"}
    </button>
  );

  const soundBtn = (
    <button
      type="button"
      onClick={() => poolSfx.toggle()}
      aria-label={soundOn ? "Mute table sounds" : "Unmute table sounds"}
      aria-pressed={soundOn}
      className={`flex items-center justify-center rounded-xl bg-white/[0.07] text-white/80 ring-1 ring-white/10 transition active:scale-95 ${
        theatre ? "h-10 w-10 shrink-0 text-[14px]" : "h-11 min-h-11 w-11 text-[15px]"
      }`}
    >
      {soundOn ? "🔊" : "🔇"}
    </button>
  );

  const fullscreenBtn = (
    <button
      type="button"
      onClick={toggleTheatre}
      aria-label={theatre ? "Exit full screen" : "Full screen"}
      aria-pressed={theatre}
      className="flex h-11 min-h-11 w-11 items-center justify-center rounded-xl bg-white/[0.07] text-[15px] text-white/80 ring-1 ring-white/10 transition active:scale-95"
    >
      {theatre ? "⤡" : "⛶"}
    </button>
  );

  /** Portrait-phone nudge: the long way round is the big way round. */
  const rotateBtn = (
    <button
      type="button"
      onClick={() => setRotated((r) => !r)}
      className="flex h-10 min-h-10 w-full items-center justify-center gap-2 rounded-xl bg-sky-400/10 text-[12.5px] font-semibold text-sky-100 ring-1 ring-sky-300/25 transition active:scale-[0.99]"
    >
      🔄 {rotated ? "Turn the table back" : "Turn the table sideways — a much bigger table"}
    </button>
  );

  const spinPicker = <SpinPicker value={spin} onChange={setSpin} disabled={controlsOff} />;

  const controls = (
    <div
      className={theatre ? "flex w-full flex-col gap-1.5" : "mt-2 flex flex-col gap-2"}
      data-pool-controls=""
    >
      {theatre ? (
        wideTheatre ? (
          /* One band: spin, fine aim, power, fire. A landscape phone has the
             width for all of it side by side, and not the height for two rows. */
          <div className="flex w-full items-center gap-1.5">
            {spinPicker}
            {centerSpinBtn}
            {nudgeBtn(-1)}
            {powerSlider}
            {powerReadout}
            {nudgeBtn(1)}
            {mustPlaceFirst ? placeHint : shootBtn}
            {zone !== null && placed ? moveCueBtn : null}
            {size === "full" ? soundBtn : null}
          </div>
        ) : (
          <>
            <div className="flex w-full items-center gap-1.5">
              {nudgeBtn(-1)}
              {powerSlider}
              {powerReadout}
              {nudgeBtn(1)}
            </div>
            <div className="flex w-full items-center gap-1.5">
              {spinPicker}
              {mustPlaceFirst ? placeHint : shootBtn}
              {zone !== null && placed ? moveCueBtn : null}
              {centerSpinBtn}
              {size === "full" ? soundBtn : null}
            </div>
          </>
        )
      ) : (
        <>
          {/* Power */}
          <div className="flex items-center gap-2">
            <span className="w-11 shrink-0 text-[10px] font-bold uppercase tracking-wider text-white/45">
              <PersianText text={"Power"} />
            </span>
            {powerBar}
            {powerReadout}
          </div>

          <div className="flex items-center gap-1.5">{powerSlider}</div>

          {/* English / spin */}
          <div className="flex items-center gap-3 rounded-2xl bg-black/20 px-3 py-2 ring-1 ring-white/10">
            {spinPicker}
            <div className="min-w-0">
              <div className="text-[11px] font-extrabold uppercase tracking-[0.16em] text-white/65">
                English
              </div>
              <div className="mt-0.5 text-[12px] leading-4 text-white/55">{spinLabel(spin)}</div>
            </div>
            {centerSpinBtn}
          </div>

          {/* Aim + fire */}
          <div className="flex flex-wrap items-center gap-1.5">
            {nudgeBtn(-1)}
            {nudgeBtn(1)}
            {mustPlaceFirst ? (
              placeHint
            ) : (
              <>
                {shootBtn}
                {zone !== null && placed ? moveCueBtn : null}
              </>
            )}
            {size === "full" ? (
              <>
                {soundBtn}
                {fullscreenBtn}
              </>
            ) : null}
          </div>
        </>
      )}

      {/* Portrait theatre: the long way round is the big way round. The
          condition is the same measured box that chose the arrangement, not a
          media query — a desktop window dragged into a portrait shape gets the
          same honest answer as a phone. */}
      {theatre && !wideTheatre ? rotateBtn : null}

      {/* The rulebook is reading matter; fullscreen is for playing. */}
      {theatre ? null : <Rules />}
    </div>
  );

  /* The theatre chrome: one status line and the controls, wrapped together
     because together they are exactly what the table has to leave room for.
     Without the line a fullscreen player cannot see whose shot it is, or that
     a foul just handed them ball in hand. */
  const theatreChrome = (
    <div
      ref={chromeRef}
      className="mt-2 flex w-full max-w-[720px] shrink-0 flex-col gap-1.5"
      data-pool-theatre-chrome=""
    >
      <div
        className="flex min-h-[28px] w-full items-center justify-center gap-2 rounded-lg bg-white/[0.06] px-2 py-1 text-center ring-1 ring-white/10"
        aria-live="polite"
        data-pool-theatre-status=""
      >
        {result ? (
          <span className="text-[12.5px] font-extrabold text-white">
            {result.winner === yourSeat
              ? "🏆 You won!"
              : result.winner === null
                ? "🤝 Draw"
                : "💥 You lost"}
          </span>
        ) : (
          <>
            <span
              className={`shrink-0 text-[12px] font-bold ${canPlay ? "text-emerald-100" : "text-white/80"}`}
            >
              {status.headline}
            </span>
            {status.note ? <span className="truncate text-[11px] text-white/55">{status.note}</span> : null}
          </>
        )}
      </div>
      {controls}
    </div>
  );

  const table = (
    <div
      ref={shellRef}
      className={
        theatre
          ? "fixed inset-0 z-50 flex flex-col items-center justify-center overflow-hidden bg-[#05070f] p-2"
          : "relative w-full"
      }
      data-pool-shell=""
    >
      <div
        ref={tableRef}
        /* shrink-0: the felt keeps its shape. If the chrome were ever taller
           than measured, the shell clips rather than squashing the table into
           an ellipse — a distorted table is a lie about where the balls are. */
        className={rotated ? "pool-rotated relative shrink-0" : "relative w-full shrink-0"}
        style={tableStyle}
        data-pool-table=""
      >
        <canvas
          ref={canvasRef}
          className="block h-full w-full touch-none select-none rounded-[14px] shadow-[0_24px_70px_-24px_rgba(0,0,0,0.85)]"
          style={{
            width: rotated ? "100%" : cssW,
            height: rotated ? "100%" : cssH,
            cursor: canPlay ? (needsPlacement ? "cell" : "crosshair") : "default",
          }}
          onPointerDown={onPointerDown}
          onPointerMove={onPointerMove}
          onPointerUp={onPointerUp}
          onPointerCancel={() => {
            setDragging(false);
            setPlacing(null);
          }}
          onContextMenu={(e) => e.preventDefault()}
        />
      </div>

      {/* Inside the shell, so fullscreen takes the controls with it. */}
      {theatre ? theatreChrome : controls}

      {theatre && (
        <button
          type="button"
          onClick={toggleTheatre}
          aria-label={translateStaticLabel("Exit full screen")}
          className="absolute end-2 top-2 z-10 flex h-9 w-9 items-center justify-center rounded-full bg-white/10 text-[15px] text-white/80 ring-1 ring-white/15 backdrop-blur transition hover:bg-white/20"
        >
          ⤢
        </button>
      )}
    </div>
  );

  return (
    <div className="mx-auto w-full max-w-[min(100%,940px)]" data-pool-board="">
      {/* ── Two-player HUD: turn and identity stay above the felt ───────── */}
      <div
        className="mb-2 grid grid-cols-2 gap-2"
        data-pool-players=""
        aria-label={translateStaticLabel("Pool players")}
      >
        {[0, 1].map((seat) => {
          const active = activeSeat === seat && !result;
          const winner = result?.winner === seat;
          const isYou = yourSeat === seat;
          return (
            <div
              key={seat}
              className={`flex min-h-11 items-center justify-between rounded-xl px-3 py-2 ring-1 transition ${
                active
                  ? "bg-emerald-400/15 text-emerald-50 ring-emerald-300/40 shadow-[0_8px_22px_-16px_rgba(52,211,153,0.95)]"
                  : winner
                    ? "bg-amber-300/15 text-amber-50 ring-amber-300/40"
                    : "bg-white/[0.045] text-white/60 ring-white/10"
              }`}
            >
              <span className="flex min-w-0 items-center gap-2">
                <span className={`h-2.5 w-2.5 shrink-0 rounded-full ${active ? "bg-emerald-300" : winner ? "bg-amber-300" : "bg-white/25"}`} />
                <span className="truncate text-[12px] font-extrabold">
                  {isYou ? "You" : playerLabel(seat)}
                </span>
              </span>
              <span className="ms-2 shrink-0 text-[10px] font-bold uppercase tracking-wider opacity-70">
                {winner ? "Winner" : active ? "At the table" : isYou ? "You" : "Waiting"}
              </span>
            </div>
          );
        })}
      </div>

      {/* ── The status strip: ABOVE the felt, never on it ─────────────── */}
      <div
        className="mb-2 flex min-h-[38px] flex-wrap items-center justify-center gap-x-2 gap-y-1 rounded-xl bg-white/[0.06] px-3 py-1.5 text-center ring-1 ring-white/10"
        aria-live="polite"
        data-pool-status=""
      >
        {result ? (
          <span className="relative">
            {result.winner === yourSeat && <Confetti />}
            <span className="text-[14px] font-extrabold text-white">
              {result.winner === yourSeat ? "🏆 You won!" : result.winner === null ? "🤝 Draw" : "💥 You lost"}
            </span>
            <span className="ms-2 text-[11.5px] font-medium text-white/60">
              {resultReason(result.reason, result.winner === yourSeat)}
            </span>
          </span>
        ) : (
          <>
            <span
              className={`turn-bob inline-flex items-center gap-1.5 rounded-full px-2.5 py-1 text-[11.5px] font-bold tracking-wide ring-1 ${
                canPlay
                  ? "bg-emerald-400/15 text-emerald-100 ring-emerald-300/30"
                  : "bg-black/40 text-white/80 ring-white/15"
              }`}
            >
              {status.headline}
            </span>
            {status.note && <span className="text-[11.5px] text-white/60">{status.note}</span>}
          </>
        )}
        <span className="ms-auto flex items-center gap-1.5">
          {onEightNow && !result && (
            <span className="rounded-full bg-amber-400/20 px-2 py-0.5 text-[10.5px] font-extrabold text-amber-200 ring-1 ring-amber-300/40">
              <PersianText text={"🎱 Take the 8"} />
            </span>
          )}
          {myGroup && !result && (
            <span
              className={`flex items-center gap-1 rounded-full px-2 py-0.5 text-[10.5px] font-bold ring-1 ${
                myGroup === "solids"
                  ? "bg-amber-300/15 text-amber-200 ring-amber-300/30"
                  : "bg-sky-300/15 text-sky-200 ring-sky-300/30"
              }`}
            >
              <span className={`inline-block h-2 w-2 rounded-full ${myGroup === "solids" ? "bg-amber-300" : "bg-sky-300"}`} />
              <PersianText text={"You:"} /> {myGroup}
            </span>
          )}
        </span>
      </div>

      {/* A screen too short to hold a 2:1 table AND its controls is a screen
          where the player scrolls between the two halves of one shot. Say
          what fixes it instead of leaving them to find the ⛶ by luck. */}
      {!theatre && size === "full" && cramped && (
        <button
          type="button"
          onClick={toggleTheatre}
          className="mb-2 flex min-h-10 w-full items-center justify-center gap-2 rounded-xl bg-sky-400/10 px-3 text-[12.5px] font-semibold text-sky-100 ring-1 ring-sky-300/25 transition active:scale-[0.99]"
          data-pool-cramped-hint=""
        >
          <PersianText text={"⛶ Bigger table — play full screen"} />
        </button>
      )}

      {table}

      {ballsToRender && <BallTray balls={ballsToRender} myGroup={myGroup} />}
    </div>
  );
}

/** A compact two-axis cue-ball widget: top is follow, bottom is draw. */
function SpinPicker({
  value,
  onChange,
  disabled,
}: {
  value: { x: number; y: number };
  onChange: (next: { x: number; y: number }) => void;
  disabled: boolean;
}) {
  const translateStaticLabel = usePersianText();
  const size = 76;
  const radius = 31;
  const setFromPointer = (ev: React.PointerEvent<HTMLDivElement>) => {
    const rect = ev.currentTarget.getBoundingClientRect();
    let x = (ev.clientX - (rect.left + rect.width / 2)) / (rect.width / 2);
    // Screen y is inverted: the top of the widget is follow, the bottom draw.
    let y = ((rect.top + rect.height / 2) - ev.clientY) / (rect.height / 2);
    const length = Math.hypot(x, y);
    if (length > 1) {
      x /= length;
      y /= length;
    }
    onChange({
      x: Math.round(Math.max(-0.85, Math.min(0.85, x * 0.85)) * 32) / 32,
      y: Math.round(Math.max(-0.85, Math.min(0.85, y * 0.85)) * 32) / 32,
    });
  };
  const dotX = size / 2 + (value.x / 0.85) * radius;
  const dotY = size / 2 - (value.y / 0.85) * radius;
  return (
    <div
      role="group"
      aria-label={translateStaticLabel("Cue ball spin")}
      data-pool-spin=""
      className={`relative shrink-0 select-none touch-none ${disabled ? "opacity-40" : ""}`}
      style={{ width: size, height: size }}
      onPointerDown={(ev) => {
        if (disabled) return;
        ev.currentTarget.setPointerCapture?.(ev.pointerId);
        setFromPointer(ev);
      }}
      onPointerMove={(ev) => {
        if (!disabled && ev.currentTarget.hasPointerCapture?.(ev.pointerId)) setFromPointer(ev);
      }}
      onPointerUp={(ev) => ev.currentTarget.releasePointerCapture?.(ev.pointerId)}
      onPointerCancel={(ev) => ev.currentTarget.releasePointerCapture?.(ev.pointerId)}
    >
      <div className="absolute inset-1 rounded-full bg-gradient-to-br from-white via-slate-100 to-slate-300 shadow-[inset_-5px_-6px_10px_rgba(15,23,42,0.28),0_5px_12px_rgba(0,0,0,0.22)] ring-1 ring-white/80">
        <span className="absolute inset-x-0 top-1.5 text-center text-[8px] font-black uppercase tracking-widest text-slate-500/70"><PersianText text={"follow"} /></span>
        <span className="absolute inset-x-0 bottom-1.5 text-center text-[8px] font-black uppercase tracking-widest text-slate-500/70"><PersianText text={"draw"} /></span>
        <span
          className="absolute h-3.5 w-3.5 -translate-x-1/2 -translate-y-1/2 rounded-full bg-rose-500 shadow-[0_2px_5px_rgba(190,24,93,0.55)] ring-2 ring-rose-200/80 transition-[left,top] duration-75"
          style={{ left: `${dotX}px`, top: `${dotY}px` }}
        />
      </div>
    </div>
  );
}

/**
 * The power ramp's colour, in one place: green is a soft shot, amber is a
 * normal one, red is a break. Both the inline bar and the fullscreen pill read
 * it, so the two cannot disagree about what a number means.
 */
function powerGradient(p: number): string {
  return p < 0.5
    ? "linear-gradient(90deg,#10b981,#84cc16)"
    : p < 0.85
      ? "linear-gradient(90deg,#84cc16,#f59e0b)"
      : "linear-gradient(90deg,#f59e0b,#ef4444)";
}

function spinLabel(value: { x: number; y: number }): string {
  if (value.x === 0 && value.y === 0) return "Dead centre";
  const vertical = value.y > 0.1 ? "Follow" : value.y < -0.1 ? "Draw" : "";
  const horizontal = value.x > 0.1 ? "right english" : value.x < -0.1 ? "left english" : "";
  return [vertical, horizontal].filter(Boolean).join(" + ") || "Light touch";
}

/* ── Aim maths ─────────────────────────────────────────────────────────── */

/**
 * Pull-back slingshot: the stick points from the finger THROUGH the cue ball,
 * so the ball travels away from wherever you dragged. Power is the pull
 * distance, which is the one thing a thumb can do accurately on glass.
 */
function aimFrom(cueX: number, cueY: number, px: number, py: number): { angle: number; power: number } {
  const dx = px - cueX;
  const dy = py - cueY;
  const dist = Math.hypot(dx, dy);
  if (dist < TAP_SLOP) return { angle: 0, power: 0 };
  return {
    angle: Math.atan2(-dy, -dx),
    power: Math.min(1, Math.max(0.08, dist / PULL_FULL)),
  };
}

/* ── The status sentence ───────────────────────────────────────────────── */

function statusFor(a: {
  result: { winner: number | null; reason: string } | null;
  yourSeat: number | null;
  pending: boolean;
  animating: boolean;
  canPlay: boolean;
  isMyTurn: boolean;
  playable: boolean;
  isBreak: boolean;
  zone: BallInHandZone | null;
  placing: { valid: boolean } | null;
  placed: { x: number; y: number } | null;
  aim: { power: number } | null;
  lastFoul: string | null;
  onEightNow: boolean;
}): { headline: string; note: string | null } {
  if (a.pending || a.animating) return { headline: "🎱 Rolling…", note: "Balls in motion" };
  if (!a.isMyTurn) {
    return {
      headline: "⏳ Opponent's shot…",
      note: a.lastFoul ? `Foul: ${foulText(a.lastFoul)} — your ball in hand` : null,
    };
  }
  if (!a.canPlay) return { headline: "⏳ Waiting…", note: null };
  if (a.zone !== null && !a.placed) {
    return {
      headline: "🎯 Ball in hand — place the cue ball",
      note: a.zone === "kitchen" ? "Behind the head string only" : "Anywhere on the table",
    };
  }
  if (a.isBreak) {
    return {
      headline: "🚀 Your Break",
      note: "Pull back from the cue, then Break — or place it in the kitchen first",
    };
  }
  if (a.onEightNow) {
    return { headline: "🎱 Take the 8", note: "Sink it to win — but not with a foul" };
  }
  return {
    headline: "🎯 Your shot",
    note: a.aim && a.aim.power > 0 ? "Fine-tune, then Shoot" : "Drag from the cue to aim & shoot",
  };
}

/* ── Ball tray ─────────────────────────────────────────────────────────── */

function BallTray({ balls, myGroup }: { balls: PhysBall[]; myGroup: "solids" | "stripes" | null }) {
  const translateStaticLabel = usePersianText();
  const sunk = new Set<number>(balls.filter((b) => b.pocketed).map((b) => b.id));
  return (
    <div className="mt-2 flex items-center justify-center gap-2.5" aria-label={translateStaticLabel("Balls pocketed")}>
      <GroupTray ids={SOLID_IDS} sunk={sunk} active={myGroup === "solids"} label="Solids" />
      <MiniBall id={8} sunk={sunk.has(8)} active={false} />
      <GroupTray ids={STRIPE_IDS} sunk={sunk} active={myGroup === "stripes"} label="Stripes" />
    </div>
  );
}

function GroupTray({
  ids, sunk, active, label,
}: {
  ids: number[];
  sunk: Set<number>;
  active: boolean;
  label: string;
}) {
  return (
    <div
      className={`flex items-center gap-1 rounded-full px-2 py-1 transition-colors ${
        active ? "bg-white/10 ring-1 ring-white/25" : "bg-white/[0.03]"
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
      className="inline-block rounded-full transition-colors duration-300"
      style={{
        width: 15,
        height: 15,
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
  { ch: "🎉", fx: -120, fy: -90, fr: 1.6, fd: 0, fs: 18 },
  { ch: "✨", fx: 110, fy: -100, fr: -1.2, fd: 0.05, fs: 16 },
  { ch: "🎊", fx: -80, fy: -70, fr: 2.2, fd: 0.12, fs: 16 },
  { ch: "🎉", fx: 90, fy: -60, fr: -2.0, fd: 0.1, fs: 14 },
  { ch: "⭐", fx: -140, fy: -30, fr: 1.0, fd: 0.18, fs: 13 },
  { ch: "✨", fx: 140, fy: -20, fr: -1.6, fd: 0.22, fs: 13 },
  { ch: "🎊", fx: 60, fy: -110, fr: 1.8, fd: 0.28, fs: 12 },
  { ch: "⭐", fx: -40, fy: -120, fr: -1.0, fd: 0.26, fs: 12 },
  { ch: "🎉", fx: 20, fy: -80, fr: 2.4, fd: 0.32, fs: 11 },
  { ch: "💫", fx: -100, fy: -50, fr: 0.8, fd: 0.36, fs: 12 },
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

/** Friendly caption beside the result headline. */
function resultReason(reason: string, won: boolean): string {
  switch (reason) {
    case "eight":
      return won ? "Clean finish on the 8-ball" : "They finished on the 8-ball";
    case "eight-foul":
      return won ? "They fouled on the 8-ball" : "The 8 went down on a foul";
    case "eight-early":
      return won ? "They sank the 8 too early" : "The 8 went down too early";
    case "resign":
      return won ? "Opponent resigned" : "You resigned";
    default:
      return reason.replace(/-/g, " ");
  }
}

export function foulText(f: string): string {
  switch (f) {
    case "scratch":
      return "scratch — cue ball potted";
    case "no-contact":
      return "no ball was hit";
    case "no-rail":
      return "no rail after contact";
    case "wrong-group-first":
      return "wrong group hit first";
    case "hit-eight-first":
      return "the 8 was hit first";
    case "not-hitting-eight":
      return "the 8 was not hit";
    case "illegal-break":
      return "illegal break — four balls must reach a rail";
    case "hit-kitchen-first":
      return "a kitchen ball was hit first";
    default:
      return f.replace(/-/g, " ");
  }
}

/* ── The rules this table plays by ─────────────────────────────────────── */

/**
 * A collapsible rulebook.
 *
 * 8-ball has more than one rulebook and the differences are exactly the ones
 * people argue about — how big a ball-in-hand is, what counts as a legal
 * break, what the 8 does on the break. A board that silently picks one reads
 * as broken to anyone who learned another, so it says which one it picked and
 * why, in the same place the player is standing.
 */
function Rules() {
  const [open, setOpen] = useState(false);
  return (
    <div className="mt-1 rounded-xl bg-white/[0.03] ring-1 ring-white/[0.07]">
      <button
        type="button"
        onClick={() => setOpen((o) => !o)}
        aria-expanded={open}
        className="flex min-h-10 w-full items-center gap-2 px-3 py-2 text-start text-[12px] font-semibold text-white/60 transition hover:text-white/85"
      >
        <span aria-hidden>📖</span>
        <PersianText text={"Rules this table plays by"} />
        <span aria-hidden className="ms-auto text-white/40">
          {open ? "▴" : "▾"}
        </span>
      </button>
      {open && (
        <ul className="space-y-1.5 px-3 pb-3 text-[12px] leading-relaxed text-white/60">
          <li>
            <b className="text-white/80"><PersianText text={"Break."} /></b> <PersianText text={"Shot from behind the head string. Legal if a ball is potted or at least four balls reach a rail — anything less is a foul."} />
          </li>
          <li>
            <b className="text-white/80"><PersianText text={"Open table."} /></b> <PersianText text={"Potting on the break assigns nothing. The first ball you pot legally after that decides your group."} />
          </li>
          <li>
            <b className="text-white/80"><PersianText text={"Ball in hand comes in two sizes."} /></b>{" "}
            After a foul in play you get the <em><PersianText text={"whole table"} /></em> — that is the
            standard rule, not a giveaway. After a foul <em><PersianText text={"on the break"} /></em>{" "}
            you get only the <em><PersianText text={"kitchen"} /></em>, behind the head string, and you
            may not strike a kitchen ball first.
          </li>
          <li>
            <b className="text-white/80"><PersianText text={"Fouls."} /></b> <PersianText text={"Scratching, hitting nothing, hitting the wrong group first, and potting nothing while no ball reaches a rail."} />
          </li>
          <li>
            <b className="text-white/80"><PersianText text={"The 8."} /></b> <PersianText text={"Potted on the break it is spotted and play goes on — nobody wins or loses. Later, it wins only after your group is clear, and potting it early or on a foul loses the game on the spot."} />
          </li>
          <li className="text-white/40">
            <PersianText text={"Not played here: push-outs and three-foul loss. English is available in the cue-ball picker below; it bends cushion rebounds and changes the cue ball's post-contact path."} />
          </li>
        </ul>
      )}
    </div>
  );
}

/* ── Canvas render ─────────────────────────────────────────────────────── */

interface RenderInput {
  balls: PhysBall[];
  aim: { angle: number; power: number } | null;
  /** A real stroke in progress; aim is hidden while this is present. */
  stroke: { angle: number; power: number; x: number; y: number; t0: number } | null;
  placing: { x: number; y: number; valid: boolean } | null;
  myGroup: "solids" | "stripes" | null;
  zone: BallInHandZone | null;
  onEight: boolean;
  result: { winner: number | null; reason: string } | null;
  sinks: SinkFx[];
  impacts: ImpactFx[];
  rolls: Map<number, { roll: number; dx: number; dy: number }>;
  canPlay: boolean;
  cueOnTable: boolean;
  now: number;
}

/** Cushion band thickness and the gap left at each pocket, in table units. */
const CUSHION_BAND = 30;
const CORNER_GAP = 66;
const SIDE_GAP = 58;

function render(ctx: CanvasRenderingContext2D, w: number, h: number, inp: RenderInput): void {
  const k = w / VIEW_W;
  ctx.setTransform(k, 0, 0, k, PAD * k, PAD * k);
  ctx.clearRect(-PAD, -PAD, VIEW_W, VIEW_H);

  /* Wood frame */
  const grd = ctx.createLinearGradient(0, -PAD, 0, TABLE_H + PAD);
  grd.addColorStop(0, "#7a4a1e");
  grd.addColorStop(0.35, "#55300f");
  grd.addColorStop(0.7, "#3f230c");
  grd.addColorStop(1, "#2c1707");
  ctx.fillStyle = grd;
  roundRect(ctx, -PAD, -PAD, VIEW_W, VIEW_H, 26);
  ctx.fill();
  // Frame edge light
  ctx.strokeStyle = "rgba(255,214,150,0.18)";
  ctx.lineWidth = 2;
  roundRect(ctx, -PAD + 3, -PAD + 3, VIEW_W - 6, VIEW_H - 6, 23);
  ctx.stroke();

  /* Rail sights */
  ctx.fillStyle = "rgba(255,241,208,0.85)";
  const sight = (sx: number, sy: number) => {
    ctx.beginPath();
    ctx.moveTo(sx, sy - 7);
    ctx.lineTo(sx + 7, sy);
    ctx.lineTo(sx, sy + 7);
    ctx.lineTo(sx - 7, sy);
    ctx.closePath();
    ctx.fill();
  };
  for (const f of [1, 2, 3, 5, 6, 7]) {
    const sx = (TABLE_W * f) / 8;
    sight(sx, -PAD / 2);
    sight(sx, TABLE_H + PAD / 2);
  }
  sight(-PAD / 2, TABLE_H / 2);
  sight(TABLE_W + PAD / 2, TABLE_H / 2);

  /* Cushions — four bands with real gaps where the pockets are. This is the
     same geometry the physics uses, so what looks like a pocket IS one. */
  ctx.fillStyle = "#0d6b3d";
  const band = (x: number, y: number, bw: number, bh: number) => {
    roundRect(ctx, x, y, bw, bh, 5);
    ctx.fill();
  };
  // top & bottom
  band(CORNER_GAP, -CUSHION_BAND, TABLE_W / 2 - SIDE_GAP - CORNER_GAP, CUSHION_BAND);
  band(TABLE_W / 2 + SIDE_GAP, -CUSHION_BAND, TABLE_W / 2 - SIDE_GAP - CORNER_GAP, CUSHION_BAND);
  band(CORNER_GAP, TABLE_H, TABLE_W / 2 - SIDE_GAP - CORNER_GAP, CUSHION_BAND);
  band(TABLE_W / 2 + SIDE_GAP, TABLE_H, TABLE_W / 2 - SIDE_GAP - CORNER_GAP, CUSHION_BAND);
  // left & right
  band(-CUSHION_BAND, CORNER_GAP, CUSHION_BAND, TABLE_H - CORNER_GAP * 2);
  band(TABLE_W, CORNER_GAP, CUSHION_BAND, TABLE_H - CORNER_GAP * 2);
  // cushion nose highlight
  ctx.strokeStyle = "rgba(255,255,255,0.12)";
  ctx.lineWidth = 2;
  ctx.beginPath();
  ctx.moveTo(CORNER_GAP, 0);
  ctx.lineTo(TABLE_W / 2 - SIDE_GAP, 0);
  ctx.moveTo(TABLE_W / 2 + SIDE_GAP, 0);
  ctx.lineTo(TABLE_W - CORNER_GAP, 0);
  ctx.moveTo(CORNER_GAP, TABLE_H);
  ctx.lineTo(TABLE_W - CORNER_GAP, TABLE_H);
  ctx.stroke();

  /* Felt */
  ctx.save();
  roundRect(ctx, 0, 0, TABLE_W, TABLE_H, 4);
  ctx.clip();
  const felt = ctx.createRadialGradient(TABLE_W / 2, TABLE_H / 2, 80, TABLE_W / 2, TABLE_H / 2, TABLE_W * 0.75);
  felt.addColorStop(0, "#12854c");
  felt.addColorStop(0.6, "#0c6a3c");
  felt.addColorStop(1, "#07482a");
  ctx.fillStyle = felt;
  ctx.fillRect(0, 0, TABLE_W, TABLE_H);
  for (const [u, v, r, a] of FELT_DOTS) {
    ctx.fillStyle = `rgba(255,255,255,${a.toFixed(3)})`;
    ctx.fillRect(u * TABLE_W, v * TABLE_H, r, r);
  }
  // shadow under the cushions
  const inner = ctx.createLinearGradient(0, 0, 0, 60);
  inner.addColorStop(0, "rgba(0,0,0,0.32)");
  inner.addColorStop(1, "rgba(0,0,0,0)");
  ctx.fillStyle = inner;
  ctx.fillRect(0, 0, TABLE_W, 60);
  const inner2 = ctx.createLinearGradient(0, TABLE_H, 0, TABLE_H - 60);
  inner2.addColorStop(0, "rgba(0,0,0,0.32)");
  inner2.addColorStop(1, "rgba(0,0,0,0)");
  ctx.fillStyle = inner2;
  ctx.fillRect(0, TABLE_H - 60, TABLE_W, 60);

  /* Head string, head spot, foot spot */
  ctx.strokeStyle = "rgba(255,255,255,0.10)";
  ctx.lineWidth = 2;
  ctx.beginPath();
  ctx.moveTo(HEAD_STRING_X, 4);
  ctx.lineTo(HEAD_STRING_X, TABLE_H - 4);
  ctx.stroke();
  ctx.fillStyle = "rgba(255,255,255,0.16)";
  for (const sx of [HEAD_STRING_X, TABLE_W * 0.7, TABLE_W * 0.5]) {
    ctx.beginPath();
    ctx.arc(sx, TABLE_H / 2, 5, 0, Math.PI * 2);
    ctx.fill();
  }

  /* Kitchen shading while a behind-the-head-string placement is owed */
  if (inp.zone === "kitchen" && inp.canPlay) {
    const pulse = (Math.sin(inp.now / 420) + 1) / 2;
    ctx.fillStyle = `rgba(56,189,248,${(0.07 + pulse * 0.05).toFixed(3)})`;
    ctx.fillRect(0, 0, HEAD_STRING_X, TABLE_H);
    ctx.strokeStyle = `rgba(125,211,252,${(0.35 + pulse * 0.3).toFixed(3)})`;
    ctx.lineWidth = 3;
    ctx.setLineDash([16, 12]);
    ctx.beginPath();
    ctx.moveTo(HEAD_STRING_X, 0);
    ctx.lineTo(HEAD_STRING_X, TABLE_H);
    ctx.stroke();
    ctx.setLineDash([]);
    ctx.fillStyle = "rgba(186,230,253,0.75)";
    ctx.font = "bold 30px ui-sans-serif, system-ui, sans-serif";
    ctx.textAlign = "center";
    ctx.textBaseline = "middle";
    ctx.fillText("KITCHEN", HEAD_STRING_X / 2, TABLE_H * 0.12);
  }
  ctx.restore();

  /* Pockets */
  for (const pk of PHYS_POCKETS) {
    const lip = ctx.createRadialGradient(pk.x, pk.y, POCKET_R * 0.4, pk.x, pk.y, POCKET_R + 16);
    lip.addColorStop(0, "rgba(0,0,0,0.95)");
    lip.addColorStop(0.75, "rgba(0,0,0,0.55)");
    lip.addColorStop(1, "rgba(0,0,0,0)");
    ctx.fillStyle = lip;
    ctx.beginPath();
    ctx.arc(pk.x, pk.y, POCKET_R + 16, 0, Math.PI * 2);
    ctx.fill();
    ctx.beginPath();
    ctx.arc(pk.x, pk.y, POCKET_R + 5, 0, Math.PI * 2);
    ctx.fillStyle = "#150d06";
    ctx.fill();
    ctx.beginPath();
    ctx.arc(pk.x, pk.y, POCKET_R, 0, Math.PI * 2);
    ctx.fillStyle = "#000";
    ctx.fill();
    // brass jaw catch-light
    ctx.beginPath();
    ctx.arc(pk.x, pk.y, POCKET_R + 3, Math.PI * 1.05, Math.PI * 1.95);
    ctx.strokeStyle = "rgba(255,214,140,0.22)";
    ctx.lineWidth = 3;
    ctx.stroke();
  }

  /* Group halo under the cue */
  const cue = inp.balls[CUE_ID];
  if (inp.myGroup && cue && !cue.pocketed && !inp.result) {
    const glow = ctx.createRadialGradient(cue.x, cue.y, BALL_R * 1.2, cue.x, cue.y, BALL_R * 5);
    glow.addColorStop(0, inp.myGroup === "solids" ? "rgba(251,191,36,0.13)" : "rgba(56,189,248,0.13)");
    glow.addColorStop(1, "rgba(0,0,0,0)");
    ctx.fillStyle = glow;
    ctx.beginPath();
    ctx.arc(cue.x, cue.y, BALL_R * 5, 0, Math.PI * 2);
    ctx.fill();
  }

  /* "Take the 8" pulse */
  if (inp.onEight && !inp.result) {
    const eight = inp.balls[EIGHT_ID];
    if (eight && !eight.pocketed) {
      const pulse = (Math.sin(inp.now / 260) + 1) / 2;
      ctx.beginPath();
      ctx.arc(eight.x, eight.y, BALL_R + 5 + pulse * 5, 0, Math.PI * 2);
      ctx.strokeStyle = `rgba(251,191,36,${(0.3 + pulse * 0.4).toFixed(3)})`;
      ctx.lineWidth = 3;
      ctx.stroke();
    }
  }

  /* Balls — the seam and number rotate by arcLength / BALL_R while moving. */
  for (const b of inp.balls) {
    if (b.pocketed) continue;
    const roll = inp.rolls.get(b.id);
    drawBall(ctx, b.id, b.x, b.y, 1, 1, roll?.roll ?? 0);
  }

  /* Real contact flashes — not guessed frame-overlap. */
  for (const fx of inp.impacts) {
    const age = inp.now - fx.t0;
    if (age < 0 || age >= IMPACT_MS) continue;
    const p = age / IMPACT_MS;
    const strength = Math.min(1, fx.v / 5000);
    const radius = BALL_R * (0.42 + p * (0.95 + strength * 0.8));
    ctx.save();
    ctx.globalAlpha = (1 - p) * (0.3 + strength * 0.7);
    ctx.strokeStyle = fx.rail ? "#fbbf24" : "#e0f2fe";
    ctx.lineWidth = fx.rail ? 4 : 3;
    ctx.beginPath();
    ctx.arc(fx.x, fx.y, radius, 0, Math.PI * 2);
    ctx.stroke();
    ctx.lineWidth = 2;
    for (let i = 0; i < 6; i++) {
      const a = (Math.PI * 2 * i) / 6 + (fx.rail ? 0.25 : 0);
      const inner = radius + 5;
      const outer = inner + 10 + strength * 16;
      ctx.beginPath();
      ctx.moveTo(fx.x + Math.cos(a) * inner, fx.y + Math.sin(a) * inner);
      ctx.lineTo(fx.x + Math.cos(a) * outer, fx.y + Math.sin(a) * outer);
      ctx.stroke();
    }
    ctx.restore();
  }

  /* Sink effects */
  for (const fx of inp.sinks) {
    const age = inp.now - fx.t0;
    if (age >= SINK_MS) continue;
    const p = Math.max(0, age / SINK_MS);
    const e = 1 - (1 - p) * (1 - p);
    drawBall(
      ctx,
      fx.id,
      fx.fromX + (fx.toX - fx.fromX) * e,
      fx.fromY + (fx.toY - fx.fromY) * e,
      1 - 0.6 * e,
      1 - 0.65 * e,
      inp.rolls.get(fx.id)?.roll ?? 0
    );
  }

  /* Placement ghost */
  if (inp.placing) {
    ctx.save();
    ctx.globalAlpha = inp.placing.valid ? 0.8 : 0.4;
    drawBall(ctx, CUE_ID, inp.placing.x, inp.placing.y, 1, 1);
    ctx.globalAlpha = 1;
    ctx.beginPath();
    ctx.arc(inp.placing.x, inp.placing.y, BALL_R + 6, 0, Math.PI * 2);
    ctx.strokeStyle = inp.placing.valid ? "rgba(52,211,153,0.9)" : "rgba(248,113,113,0.95)";
    ctx.lineWidth = 3;
    ctx.setLineDash(inp.placing.valid ? [] : [8, 6]);
    ctx.stroke();
    ctx.setLineDash([]);
    if (!inp.placing.valid) {
      ctx.beginPath();
      const r = BALL_R + 14;
      ctx.moveTo(inp.placing.x - r * 0.5, inp.placing.y - r * 0.5);
      ctx.lineTo(inp.placing.x + r * 0.5, inp.placing.y + r * 0.5);
      ctx.moveTo(inp.placing.x + r * 0.5, inp.placing.y - r * 0.5);
      ctx.lineTo(inp.placing.x - r * 0.5, inp.placing.y + r * 0.5);
      ctx.strokeStyle = "rgba(248,113,113,0.9)";
      ctx.lineWidth = 4;
      ctx.stroke();
    }
    ctx.restore();
  }

  /* Aim guide + cue stick. During a shot the guide becomes a real stroke:
     pull back, pause for the player's eye, then drive through the cue ball. */
  const shot = inp.aim ?? (inp.stroke ? { angle: inp.stroke.angle, power: inp.stroke.power } : null);
  if (shot && shot.power > 0 && cue && !cue.pocketed && !inp.result) {
    const ux = Math.cos(shot.angle);
    const uy = Math.sin(shot.angle);
    const pull = shot.power;
    const predict = inp.aim ? predictAim(inp.balls, cue.x, cue.y, ux, uy) : null;

    ctx.save();
    if (predict) {
      ctx.setLineDash([10, 12]);
    ctx.lineDashOffset = -((inp.now / 26) % 22);
    ctx.strokeStyle =
      pull < 0.5
        ? `rgba(255,255,255,${(0.55 + pull * 0.3).toFixed(3)})`
        : pull < 0.85
          ? "rgba(251,191,36,0.85)"
          : "rgba(251,113,133,0.9)";
    ctx.lineWidth = 2 + pull * 2;
    ctx.beginPath();
    ctx.moveTo(cue.x, cue.y);
    ctx.lineTo(predict.end.x, predict.end.y);
    ctx.stroke();
    ctx.setLineDash([]);

    if (predict && predict.ghost) {
      // where the cue arrives
      ctx.beginPath();
      ctx.arc(predict.ghost.x, predict.ghost.y, BALL_R, 0, Math.PI * 2);
      ctx.fillStyle = "rgba(255,255,255,0.12)";
      ctx.fill();
      ctx.strokeStyle = "rgba(255,255,255,0.55)";
      ctx.lineWidth = 2;
      ctx.setLineDash([7, 6]);
      ctx.stroke();
      ctx.setLineDash([]);
      // where the object ball goes
      const tx = predict.ghost.tx - predict.ghost.x;
      const ty = predict.ghost.ty - predict.ghost.y;
      const tl = Math.hypot(tx, ty) || 1;
      ctx.beginPath();
      ctx.moveTo(predict.ghost.tx, predict.ghost.ty);
      ctx.lineTo(predict.ghost.tx + (tx / tl) * 190, predict.ghost.ty + (ty / tl) * 190);
      ctx.strokeStyle = "rgba(255,255,255,0.42)";
      ctx.lineWidth = 3;
      ctx.stroke();
      // ring the target
      ctx.beginPath();
      ctx.arc(predict.ghost.tx, predict.ghost.ty, BALL_R + 5, 0, Math.PI * 2);
      ctx.strokeStyle = "rgba(255,255,255,0.5)";
      ctx.lineWidth = 2.5;
      ctx.stroke();
    } else if (predict && predict.reflect) {
      ctx.beginPath();
      ctx.moveTo(predict.end.x, predict.end.y);
      ctx.lineTo(predict.reflect.x, predict.reflect.y);
      ctx.strokeStyle = "rgba(255,255,255,0.22)";
      ctx.lineWidth = 2;
      ctx.setLineDash([8, 12]);
      ctx.stroke();
      ctx.setLineDash([]);
    }
    }

    // The stick itself. A held aim sits pulled back; a live stroke eases from
    // its full draw into a short follow-through so the contact has weight.
    const strokeP = inp.stroke
      ? Math.max(0, Math.min(1, (inp.now - inp.stroke.t0) / STROKE_MS))
      : 0;
    const strokePull = inp.stroke
      ? strokeP < 0.55
        ? 1
        : Math.max(0, 1 - (strokeP - 0.55) / 0.45)
      : 0;
    const gap =
      BALL_R + 8 + (inp.stroke ? pull * STROKE_PULL_MAX * strokePull : pull * 70) -
      (inp.stroke ? strokeP * STROKE_FOLLOW_THROUGH : 0);
    const len = BALL_R * 15;
    const bx = cue.x - ux * gap;
    const by = cue.y - uy * gap;
    const ex = cue.x - ux * (gap + len);
    const ey = cue.y - uy * (gap + len);
    ctx.lineCap = "round";
    // butt
    ctx.strokeStyle = "#3a2a17";
    ctx.lineWidth = 9;
    ctx.beginPath();
    ctx.moveTo(cue.x - ux * (gap + len * 0.55), cue.y - uy * (gap + len * 0.55));
    ctx.lineTo(ex, ey);
    ctx.stroke();
    // shaft
    ctx.strokeStyle = "#e3c48c";
    ctx.lineWidth = 7;
    ctx.beginPath();
    ctx.moveTo(bx, by);
    ctx.lineTo(cue.x - ux * (gap + len * 0.6), cue.y - uy * (gap + len * 0.6));
    ctx.stroke();
    // ferrule + tip
    ctx.strokeStyle = "#f3f0e2";
    ctx.lineWidth = 7;
    ctx.beginPath();
    ctx.moveTo(bx, by);
    ctx.lineTo(cue.x - ux * (gap - 5), cue.y - uy * (gap - 5));
    ctx.stroke();
    ctx.strokeStyle = "#2f6fb5";
    ctx.lineWidth = 7;
    ctx.beginPath();
    ctx.moveTo(cue.x - ux * (gap - 5), cue.y - uy * (gap - 5));
    ctx.lineTo(cue.x - ux * (gap - 10), cue.y - uy * (gap - 10));
    ctx.stroke();
    ctx.restore();
  }

  ctx.setTransform(1, 0, 0, 1, 0, 0);
}

function drawBall(
  ctx: CanvasRenderingContext2D,
  id: number,
  x: number,
  y: number,
  scale: number,
  alpha: number,
  rotation = 0
): void {
  const c = BALL_COLORS[id];
  if (!c) return;
  const r = BALL_R * scale;
  ctx.save();
  ctx.globalAlpha = alpha;

  // shadow
  ctx.beginPath();
  ctx.ellipse(x + 3, y + 5, r * 0.98, r * 0.82, 0, 0, Math.PI * 2);
  ctx.fillStyle = "rgba(0,0,0,0.38)";
  ctx.fill();

  // body
  ctx.beginPath();
  ctx.arc(x, y, r, 0, Math.PI * 2);
  ctx.save();
  ctx.clip();
  if (c.stripe) {
    ctx.fillStyle = "#f8f6ec";
    ctx.fillRect(x - r, y - r, r * 2, r * 2);
    // The stripe is a longitudinal marking on a rolling sphere, not a table
    // overlay. Rotate it around the ball's centre as the ball travels.
    ctx.save();
    ctx.translate(x, y);
    ctx.rotate(rotation);
    ctx.fillStyle = c.fill;
    ctx.fillRect(-r, -r * 0.5, r * 2, r);
    ctx.restore();
  } else {
    ctx.fillStyle = id === CUE_ID ? "#f8f6ec" : c.fill;
    ctx.fillRect(x - r, y - r, r * 2, r * 2);
  }
  // spherical shading: a single offset radial does the whole volume
  const shade = ctx.createRadialGradient(x - r * 0.34, y - r * 0.38, r * 0.08, x, y, r * 1.15);
  shade.addColorStop(0, "rgba(255,255,255,0.5)");
  shade.addColorStop(0.42, "rgba(255,255,255,0.04)");
  shade.addColorStop(0.78, "rgba(0,0,0,0.16)");
  shade.addColorStop(1, "rgba(0,0,0,0.5)");
  ctx.fillStyle = shade;
  ctx.fillRect(x - r, y - r, r * 2, r * 2);

  // number disc
  if (c.text) {
    ctx.save();
    ctx.translate(x, y);
    ctx.rotate(rotation);
    ctx.beginPath();
    ctx.arc(0, 0, r * 0.46, 0, Math.PI * 2);
    ctx.fillStyle = "#f9f7ee";
    ctx.fill();
    ctx.fillStyle = "#141414";
    ctx.font = `bold ${Math.round(r * 0.62)}px ui-sans-serif, system-ui, sans-serif`;
    ctx.textAlign = "center";
    ctx.textBaseline = "middle";
    ctx.fillText(c.text, 0, r * 0.03);
    ctx.restore();
  } else if (id === CUE_ID) {
    ctx.save();
    ctx.translate(x, y);
    ctx.rotate(rotation);
    ctx.beginPath();
    ctx.arc(-r * 0.22, -r * 0.3, r * 0.09, 0, Math.PI * 2);
    ctx.fillStyle = "#d94f3a";
    ctx.fill();
    ctx.restore();
  }
  ctx.restore();

  // specular
  ctx.beginPath();
  ctx.ellipse(x - r * 0.36, y - r * 0.4, r * 0.2, r * 0.14, -0.6, 0, Math.PI * 2);
  ctx.fillStyle = "rgba(255,255,255,0.75)";
  ctx.fill();

  // rim
  ctx.beginPath();
  ctx.arc(x, y, r, 0, Math.PI * 2);
  ctx.strokeStyle = id === EIGHT_ID ? "rgba(255,255,255,0.16)" : "rgba(0,0,0,0.28)";
  ctx.lineWidth = 1.5;
  ctx.stroke();
  ctx.restore();
}

function roundRect(
  ctx: CanvasRenderingContext2D,
  x: number,
  y: number,
  w: number,
  h: number,
  r: number
): void {
  ctx.beginPath();
  ctx.moveTo(x + r, y);
  ctx.arcTo(x + w, y, x + w, y + h, r);
  ctx.arcTo(x + w, y + h, x, y + h, r);
  ctx.arcTo(x, y + h, x, y, r);
  ctx.arcTo(x, y, x + w, y, r);
  ctx.closePath();
}

/**
 * Ray-march the aim line to the first object ball or cushion. Everything is in
 * table units, so the numbers are the physics' own numbers — the guide cannot
 * drift from what the shot will actually do.
 */
function predictAim(
  balls: PhysBall[],
  sx: number,
  sy: number,
  ux: number,
  uy: number
): {
  end: { x: number; y: number };
  ghost?: { x: number; y: number; tx: number; ty: number };
  reflect?: { x: number; y: number };
} {
  const startX = sx + ux * (BALL_R + 0.5);
  const startY = sy + uy * (BALL_R + 0.5);

  let closestT = Infinity;
  let closestBX = 0;
  let closestBY = 0;
  let hit = false;
  for (const b of balls) {
    if (b.id === CUE_ID || b.pocketed) continue;
    const dx = b.x - startX;
    const dy = b.y - startY;
    const proj = dx * ux + dy * uy;
    if (proj <= 0) continue;
    const perp2 = dx * dx + dy * dy - proj * proj;
    const rSum = BALL_R * 2;
    if (perp2 > rSum * rSum) continue;
    const t = proj - Math.sqrt(rSum * rSum - perp2);
    if (t < closestT) {
      closestT = t;
      closestBX = b.x;
      closestBY = b.y;
      hit = true;
    }
  }

  let railT = Infinity;
  if (ux > 0) railT = Math.min(railT, (TABLE_W - BALL_R - startX) / ux);
  if (ux < 0) railT = Math.min(railT, (BALL_R - startX) / ux);
  if (uy > 0) railT = Math.min(railT, (TABLE_H - BALL_R - startY) / uy);
  if (uy < 0) railT = Math.min(railT, (BALL_R - startY) / uy);
  if (!isFinite(railT)) railT = 4000;

  const endT = Math.min(closestT, railT);
  const end = { x: startX + ux * endT, y: startY + uy * endT };
  const out: {
    end: { x: number; y: number };
    ghost?: { x: number; y: number; tx: number; ty: number };
    reflect?: { x: number; y: number };
  } = { end };

  if (hit && closestT <= railT) {
    out.ghost = { x: end.x, y: end.y, tx: closestBX, ty: closestBY };
  } else {
    let rx = ux;
    let ry = uy;
    if (Math.abs(end.x - BALL_R) < 1 || Math.abs(end.x - (TABLE_W - BALL_R)) < 1) rx = -ux;
    if (Math.abs(end.y - BALL_R) < 1 || Math.abs(end.y - (TABLE_H - BALL_R)) < 1) ry = -uy;
    out.reflect = { x: end.x + rx * 260, y: end.y + ry * 260 };
  }
  return out;
}
