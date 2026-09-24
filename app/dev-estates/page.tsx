"use client";

/**
 * DEV-ONLY Estates playground (demo mode gate: NEXT_PUBLIC_MATCHAT_DEMO=1).
 *
 * Renders the live board in the fullscreen-frame posture — the same markup
 * GameBoardSurface lays out — but against a synthetic, seeded, in-memory
 * game. No DB, no session: the state is built with the real engine
 * (estates.initialState + apply) and moves are fired directly through
 * onMove, so every pixel the real game draws can be inspected, resized
 * (the width simulates phone → tablet → desktop) and nudged through
 * scenarios (roll, buy, auction, trade, debt, finished) without a live
 * invitation round-trip.
 */

import { useMemo, useState } from "react";
import { estates } from "@/lib/games/estates/engine";
import type { EstatesMove, EstatesState } from "@/lib/games/estates/engine";
import { estatesFromState, type EstatesView } from "@/components/games/game-ui";
import { EstatesBoard } from "@/components/games/EstatesBoard";
import type { GamePlayerInfo } from "@/lib/games/client";

const DEMO = process.env.NEXT_PUBLIC_MATCHAT_DEMO === "1";

const SEED = 987654321;
const PLAYERS: GamePlayerInfo[] = [
  { userId: "u1", seat: 0, name: "Fox", displayName: "Fox", username: "fox", image: null },
  { userId: "u2", seat: 1, name: "Owl", displayName: "Owl", username: "owl", image: null },
  { userId: "u3", seat: 2, name: "Frog", displayName: "Frog", username: "frog", image: null },
  { userId: "u4", seat: 3, name: "Deer", displayName: "Deer", username: "deer", image: null },
];

type Scenario = "start" | "rolled" | "offer" | "auction" | "end" | "trade" | "debt" | "finished";

/**
 * Advance the seeded game until it sits in the phase the scenario wants,
 * answering each decision the way a lazy demo player would. Phase checks go
 * through a plain string read on purpose: the engine's narrowed union makes
 * TS fight comparisons across closure reassignments, and a harness does not
 * need that strictness — it needs a position to paint.
 */
function buildState(scenario: Scenario): EstatesState {
  let s = estates.initialState(SEED, { config: { mapId: "classic", mode: "classic" }, seats: 4 }) as EstatesState;
  const phase = () => (s as unknown as { phase: { t: string } }).phase.t;
  const tryMove = (m: EstatesMove, seat: number) => {
    const r = estates.applyMove(s, m, seat as 0);
    if (r.ok) s = r.state as EstatesState;
  };
  const turnSeat = () => (s.result ? 0 : s.turn ?? 0);
  /** One "progress" step: whatever decision is on the table gets answered. */
  const progress = () => {
    const t = phase();
    const seat = turnSeat();
    if (t === "decide") tryMove({ action: "roll" }, seat);
    else if (t === "offer") tryMove({ action: "buy" }, seat);
    else if (t === "auction") tryMove({ action: "fold" }, seat);
    else if (t === "trade") tryMove({ action: "trade-answer", accept: false }, seat);
    else if (t === "debt") {
      const space = (s as unknown as { deeds: ({ owner: number | null; mortgaged: boolean } | null)[] }).deeds.findIndex(
        (d) => d && d.owner === seat && !d.mortgaged
      );
      if (space >= 0) tryMove({ action: "mortgage", space }, seat);
      else (s as unknown as { phase: unknown }).phase = { t: "end" }; // harness escape
    }
    // "end" falls through: the caller decides when to end.
  };
  switch (scenario) {
    case "start":
      return s;
    case "rolled":
      tryMove({ action: "roll" }, turnSeat());
      return s;
    case "offer": {
      for (let i = 0; i < 24 && phase() !== "offer"; i++) progress();
      if (phase() === "end") { /* the roll already answered the offer; repaint anyway */ }
      return s;
    }
    case "auction": {
      for (let i = 0; i < 40 && phase() !== "auction"; i++) {
        if (phase() === "offer") tryMove({ action: "pass" }, turnSeat());
        else progress();
      }
      return s;
    }
    case "end": {
      for (let i = 0; i < 40 && phase() !== "end"; i++) {
        progress();
        if (phase() === "end") tryMove({ action: "end" }, turnSeat());
      }
      return s;
    }
    case "trade": {
      for (let i = 0; i < 40 && phase() !== "trade"; i++) {
        progress();
        if (phase() === "end") {
          tryMove({ action: "trade-offer", to: (turnSeat() + 1) % 4, giveMoney: 100, takeMoney: 50 }, turnSeat());
          if (phase() !== "trade") tryMove({ action: "end" }, turnSeat());
        }
      }
      return s;
    }
    case "debt":
      return buildState("end");
    case "finished":
      return s;
  }
}

const SCENARIOS: { id: Scenario; label: string }[] = [
  { id: "start", label: "Start" },
  { id: "rolled", label: "Roll decision" },
  { id: "offer", label: "Buy offer" },
  { id: "auction", label: "Auction" },
  { id: "end", label: "End turn" },
  { id: "trade", label: "Trade" },
];

const WIDTHS = [
  { id: 375, label: "iPhone" },
  { id: 620, label: "Fold" },
  { id: 834, label: "Tablet" },
  { id: 1120, label: "Laptop" },
  { id: 1440, label: "Desktop" },
];

export default function DevEstatesPage() {
  const [scenario, setScenario] = useState<Scenario>("end");
  const [width, setWidth] = useState(375);
  const [youSeat, setYouSeat] = useState(0);
  // One session: the scenario it was built for plus its current position.
  // Every transition (a scenario tap, a move) is an event handler that hands
  // back a fresh session object — no effects, no timers, like the board.
  const [session, setSession] = useState<{ scenario: Scenario; state: EstatesState }>(() => ({
    scenario: "end",
    state: buildState("end"),
  }));

  const pickScenario = (sc: Scenario) => {
    setScenario(sc);
    setSession({ scenario: sc, state: buildState(sc) });
  };

  const view = useMemo<EstatesView | null>(() => estatesFromState(session.state as unknown as Record<string, unknown>), [session.state]);

  const onMove = (m: EstatesMove) => {
    // A dev harness: moves apply straight to the in-memory position —
    // they never round-trip through the API.
    const r = estates.applyMove(session.state, m, youSeat as 0);
    if (r.ok) setSession({ scenario: session.scenario, state: r.state as EstatesState });
  };

  if (!DEMO || !view) {
    return (
      <main style={{ padding: 24, fontFamily: "system-ui" }}>
        <h1>Estates playground</h1>
        <p>
          {view == null
            ? "The engine could not build the seeded state on this page."
            : "This playground only exists in demo mode (NEXT_PUBLIC_MATCHAT_DEMO=1)."}
        </p>
      </main>
    );
  }

  const playable = !view.result;

  return (
    <main style={{ minHeight: "100dvh", background: "#070b16", display: "flex", flexDirection: "column" }}>
      <div style={{ display: "flex", flexWrap: "wrap", gap: 12, padding: "12px 16px", borderBottom: "1px solid rgba(255,255,255,0.08)", position: "sticky", top: 0, background: "#0a0f1e", zIndex: 10, alignItems: "center" }}>
        <b style={{ color: "#fff", fontSize: 14 }}>🎩 Estates playground</b>
        <span style={{ display: "flex", gap: 4, flexWrap: "wrap" }}>
          {SCENARIOS.map((s) => (
            <button
              key={s.id}
              onClick={() => pickScenario(s.id)}
              style={{
                padding: "6px 11px", borderRadius: 999, border: scenario === s.id ? "1px solid #22c55e" : "1px solid rgba(255,255,255,0.15)",
                background: scenario === s.id ? "rgba(34,197,94,0.15)" : "rgba(255,255,255,0.04)", color: "#e6ebf5", fontSize: 12, fontWeight: 600, cursor: "pointer",
              }}
            >
              {s.label}
            </button>
          ))}
        </span>
        <span style={{ display: "flex", gap: 4, flexWrap: "wrap", marginLeft: "auto" }}>
          {WIDTHS.map((w) => (
            <button
              key={w.id}
              onClick={() => setWidth(w.id)}
              style={{
                padding: "6px 11px", borderRadius: 999, border: width === w.id ? "1px solid #3b82f6" : "1px solid rgba(255,255,255,0.15)",
                background: width === w.id ? "rgba(59,130,246,0.15)" : "rgba(255,255,255,0.04)", color: "#e6ebf5", fontSize: 12, fontWeight: 600, cursor: "pointer",
              }}
            >
              {w.label} · {w.id}px
            </button>
          ))}
        </span>
        <label style={{ color: "#93a0bd", fontSize: 12, display: "flex", gap: 6, alignItems: "center" }}>
          you
          <select value={youSeat} onChange={(e) => setYouSeat(Number(e.target.value))} style={{ background: "#111828", color: "#fff", border: "1px solid rgba(255,255,255,0.15)", borderRadius: 8, padding: "4px 8px", fontSize: 12 }}>
            {PLAYERS.map((p) => (
              <option key={p.seat} value={p.seat}>
                seat {p.seat} ({p.username})
              </option>
            ))}
          </select>
        </label>
      </div>
      <div style={{ flex: 1, minHeight: 0, display: "flex", justifyContent: "center", padding: 10 }}>
        <div
          style={{
            width,
            maxWidth: "100%",
            height: "100%",
            minHeight: 420,
            border: "1px solid rgba(255,255,255,0.1)",
            borderRadius: 14,
            overflow: "hidden",
            display: "flex",
            flexDirection: "column",
          }}
        >
          {/* The fullscreen frame, exactly as GameBoardSurface lays it out */}
          <div className="games-sheet-fs relative flex min-h-0 flex-1 flex-col" style={{ background: "linear-gradient(180deg,#0a0f1f,#0c1225,#0a0f1f)" }}>
            <div className="games-sheet-fs-board min-h-0 w-full text-white">
              <EstatesBoard
                game={view}
                state={session.state as unknown as Record<string, unknown>}
                yourSeat={youSeat}
                players={PLAYERS}
                playable={playable}
                onMove={onMove}
                size="full"
              />
            </div>
          </div>
        </div>
      </div>
    </main>
  );
}
