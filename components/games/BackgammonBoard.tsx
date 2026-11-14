"use client";

import { Trans as PersianText } from "@/lib/i18n";
import React, { useState } from "react";
import type { GamePlayerInfo } from "@/lib/games/client";
import { BACKGAMMON_BAR, backgammonLegalMoves } from "@/lib/games/backgammon";
import type { Seat } from "@/lib/games/types";
import { turnBadge, type BackgammonView } from "./game-ui";

/**
 * The backgammon table — the eighth kind, and the first one that is played
 * with TWO dice off a position both players can see in full.
 *
 * ── A REAL BOARD, DRAWN THE WAY IT SITS ─────────────────────────────────────
 * The layout is a backgammon board seen from above: two rows of twelve points
 * with a band between them carrying the two bearing-off trays, and the bar
 * running the FULL height of the field between the two six-point blocks —
 * yours on the side your 1-point is on, yours being the bottom-right corner.
 * The bar is drawn once, at table level, rather than per row: each player's
 * stranded checkers stack from their own end of it (the opponent's off the
 * top, yours up from the bottom), which is the one piece of state neither
 * seat can read off a point. The state's point numbers are mapped into that
 * view by ONE function (`placeOf`); nothing else in this file knows which way
 * round the board is. Narrow screens keep all thirteen tracks — the bar stops
 * being wide, it never stops being in the middle — and the CSS does the
 * re-fitting, never the component.
 *
 * ── THE BOARD NEVER DECIDES WHAT IS LEGAL ───────────────────────────────────
 * `backgammonLegalMoves` is the engine's own function — the same one the
 * server runs before it applies a move — so the targets this board paints are
 * exactly the moves the server will accept, including the dice-usage rules
 * (play both if you can; with one die playable it must be the higher; if even
 * the higher has no move, nothing is offered and the turn passes). Tapping a
 * target sends `{action:"play", from, die}` and lets the server work out
 * where the checker lands; tapping a checker only SELECTS it.
 *
 * ── WHAT MOVES MOVES, AND WHY IT CANNOT LIE ─────────────────────────────────
 * Every animation is a read of `lastEvent` — the one sentence the state says
 * about what just happened — and every one RESTS in its final position: the
 * base style is the finished picture, keyframes only supply where it starts,
 * so a render that runs no animation (or a user who asked for none) still
 * sees the correct table. Selection is local state, and it dies the moment
 * the position the selection was made for stops existing — a picked checker
 * never outlives the move it was aimed at.
 */

/** The two halves of the board, and the four quadrants inside them. */
type Place = { row: "top" | "bottom"; column: number };

/**
 * Where a point sits for one viewer. The viewer's own 1-point is the
 * bottom-right corner and their checkers run right-to-left along the bottom
 * row, up the left edge and back along the top — which is what makes the
 * board "theirs" rather than a diagram with numbers on it.
 */
function placeOf(index: number, viewer: number): Place {
  // Re-number from the viewer's own 1-point: their home is 0-5, always.
  const own = viewer === 0 ? index : 23 - index;
  return own < 12
    ? { row: "bottom", column: 11 - own }
    : { row: "top", column: own - 12 };
}

/** Who owns a point: 1 seat 0, -1 seat 1, 0 empty. */
function ownerOf(count: number): 0 | 1 | -1 {
  return count === 0 ? 0 : count > 0 ? 1 : -1;
}

function playerFor(players: GamePlayerInfo[], seat: number): GamePlayerInfo | undefined {
  return players.find((player) => player.seat === seat);
}

function playerLabel(player: GamePlayerInfo | undefined, seat: number): string {
  if (!player) return `Player ${seat + 1}`;
  return player.displayName || player.name || player.username || `Player ${seat + 1}`;
}

function shortName(label: string): string {
  return label.split(" ")[0] ?? label;
}

/** "the 22-point", said the way the viewer numbers their own board. */
function pointName(index: number, viewer: number): string {
  const own = viewer === 0 ? index : 23 - index;
  return `${own + 1}-point`;
}

/** "No remembered roll". One shared array, so comparing against it is cheap. */
const NO_DICE: number[] = [];

/** Same dice, same order. */
function sameDice(a: readonly number[], b: readonly number[]): boolean {
  return a.length === b.length && a.every((die, i) => die === b[i]);
}

/**
 * Whether every die in `dice` can be matched to its own copy in `pool`
 * (multiset containment): [6] fits in [6, 3]; [6, 6] does not.
 */
function isSubsetOfDice(dice: readonly number[], pool: readonly number[]): boolean {
  const left = [...pool];
  for (const die of dice) {
    const at = left.indexOf(die);
    if (at < 0) return false;
    left.splice(at, 1);
  }
  return true;
}

/** A die: its pips, nothing else. Spent dice stay on the table, dimmed. */
function Die({ die, spent, index }: { die: number; spent?: boolean; index: number }) {
  const PIPS: Record<number, number[]> = {
    1: [4],
    2: [0, 8],
    3: [0, 4, 8],
    4: [0, 2, 6, 8],
    5: [0, 2, 4, 6, 8],
    6: [0, 2, 3, 5, 6, 8],
  };
  return (
    <span
      className={`bg-die ${spent ? "bg-die-spent" : ""}`}
      data-testid="bg-die"
      data-die={die}
      data-spent={spent ? "1" : "0"}
      style={{ "--bg-delay": `${index * 75}ms` } as React.CSSProperties}
      aria-label={`Die ${die}${spent ? ", already played" : ""}`}
    >
      {Array.from({ length: 9 }, (_, cell) => (
        <i key={cell} className={PIPS[die]?.includes(cell) ? "bg-pip" : ""} />
      ))}
    </span>
  );
}

/** A stack of checkers on one point (or the bar). Five discs, then the count. */
function Stack({ count, seat, selected }: { count: number; seat: number; selected?: boolean }) {
  const shown = Math.min(count, 5);
  const tone = seat === 0 ? "a" : "b";
  return (
    <span
      className={`bg-stack bg-stack-${tone} ${selected ? "bg-stack-picked" : ""}`}
      aria-hidden
    >
      {Array.from({ length: shown }, (_, i) => (
        <i key={i} className={`bg-disc bg-disc-${tone}`} />
      ))}
      {count > 5 && <b className="bg-stack-count">{count}</b>}
    </span>
  );
}

export function BackgammonBoard({
  game,
  yourSeat,
  players,
  turnSeat,
  playable,
  onMove,
  size = "full",
}: {
  game: BackgammonView;
  yourSeat: number | null;
  players: GamePlayerInfo[];
  turnSeat: number | null;
  /** The server's answer to "may this viewer move at all" — the gate, not a hint. */
  playable: boolean;
  onMove: (move: Record<string, unknown>) => void;
  size?: "card" | "full";
}) {
  /** The point (or the bar) whose checker is picked up. */
  const [picked, setPicked] = useState<number | null>(null);

  const viewer = yourSeat ?? 0;
  const me = yourSeat;
  const myTurn = playable && me !== null && game.turn === me;
  const finished = game.result !== null;
  /** The seat the view says is on move — the same number the engine's seatOf
   *  answers, and the one the highlight is drawn from. */
  const active = turnSeat ?? game.turn;

  /**
   * The engine's own answer, computed for THIS viewer: every move the server
   * would accept right now, bar entries and bear-offs included.
   */
  const legal = me === null || !myTurn ? [] : backgammonLegalMoves(game, me as Seat);
  const targets = picked === null ? [] : legal.filter((step) => step.from === picked);

  /** The picked checker: a point, or the bar. */
  const canPick = (index: number) => myTurn && legal.some((step) => step.from === index);

  const pick = (index: number) => {
    if (!canPick(index)) return;
    setPicked((current) => (current === index ? null : index));
  };

  const play = (from: number, die: number) => {
    setPicked(null);
    onMove({ action: "play", from, die });
  };

  /** Stuck: it is the viewer's turn, dice are on the table, and nothing can move. */
  const stuck = myTurn && game.dice.length > 0 && legal.length === 0;
  const myBar = me === null ? 0 : game.bar[me];
  const myOff = me === null ? 0 : game.off[me];
  const foeSeat = me === null ? 1 - viewer : 1 - me;
  const foeBar = game.bar[foeSeat] ?? 0;
  const foeOff = game.off[foeSeat] ?? 0;
  const mustEnter = myTurn && myBar > 0;

  const total = (seat: number) =>
    game.points.reduce((sum, count) => sum + (ownerOf(count) === (seat === 0 ? 1 : -1) ? Math.abs(count) : 0), 0) +
    game.bar[seat] +
    game.off[seat];

  /* ── the dice on the table, as thrown ─────────────────────────────────────
   * The state only carries the dice STILL to be played. Which of the thrown
   * pair has been spent is read off the roll event: when one arrives the full
   * pair is remembered, and everything thrown that is no longer on the table
   * is spent. A double is remembered the same way — four copies, identical, so
   * "which copy" is the wrong question and dimming by count is the whole of it.
   */
  /*
   * The memory is STATE, not a ref. It decides what is painted (which dice are
   * dimmed), and a ref read during render is invisible to React: the compiler
   * may reuse a render that never saw the write, and `react-hooks/refs`
   * rejects it for exactly that reason. This is React's own pattern for
   * "remember something from an earlier render" — compare, and set during
   * render only when the value really changed, so it settles in one extra
   * pass and can never loop.
   */
  const [rollStart, setRollStart] = useState<number[]>([]);
  const thrown = game.lastEvent?.kind === "roll" ? game.lastEvent.dice : rollStart;
  /**
   * The remembered pair is only usable while the dice on the table are a
   * subset of it. A turn that began with a pass keeps the pass — not the roll
   * — as its last event, so a board that first paints such a position has no
   * memory of what was thrown and falls back to painting exactly what is on
   * the table (nothing dimmed) rather than the wrong pair.
   */
  const thrownStillFits = thrown.length > 0 && isSubsetOfDice(game.dice, thrown);
  const diceTable = thrownStillFits ? thrown : game.dice;
  // Keep the pair while it fits, forget it the moment it does not.
  const nextRollStart = thrownStillFits ? thrown : NO_DICE;
  if (!sameDice(rollStart, nextRollStart)) setRollStart(nextRollStart);
  const spentFlags = (() => {
    const remaining = [...game.dice];
    return diceTable.map((die) => {
      const at = remaining.indexOf(die);
      if (at < 0) return true;
      remaining.splice(at, 1);
      return false;
    });
  })();
  /** The dice re-mount (and re-deal) when the event behind them changes — a
   *  refetch of the same position keeps the same key and plays nothing. */
  const diceKey = `${game.turn}|${game.dice.join(",")}|${
    game.lastEvent ? JSON.stringify(game.lastEvent) : "none"
  }`;
  const justRolled = game.lastEvent?.kind === "roll";

  /* ── what just happened, as pixels ────────────────────────────────────────
   * One read of `lastEvent`, three decorations, all of them resting in the
   * finished picture: the moved checker lands from where it came, the hit
   * checker flies to the bar, the borne-off one flies to the tray. The
   * offsets are point-cell fractions (the animated wrapper fills a cell), so
   * no layout measurement is involved and nothing here can be wrong by more
   * than a few pixels of easing. */
  const lastMove = game.lastEvent?.kind === "move" ? game.lastEvent : null;

  const landStyle = (index: number): React.CSSProperties | undefined => {
    if (!lastMove || lastMove.to !== index || lastMove.borneOff) return undefined;
    const to = placeOf(index, viewer);
    let ax: number;
    let ay: number;
    if (lastMove.from === BACKGAMMON_BAR) {
      // Out of the bar: sideways to the target's column, and out of the band.
      ax = (6 - to.column) * 105;
      ay = to.row === "top" ? 62 : -62;
    } else {
      const from = placeOf(lastMove.from, viewer);
      ax = (to.column - from.column) * 105;
      ay = from.row === to.row ? 0 : to.row === "bottom" ? 142 : -142;
    }
    return { "--bg-ax": `${ax}%`, "--bg-ay": `${ay}%` } as React.CSSProperties;
  };

  const ghost = (() => {
    if (!lastMove) return null;
    if (lastMove.borneOff && lastMove.from !== null) {
      const at = placeOf(lastMove.from, viewer);
      return {
        key: `fx-off-${lastMove.seat}-${lastMove.from}-${lastMove.die}`,
        seat: lastMove.seat,
        at: lastMove.from,
        vars: {
          // Off the board's outer rail and into the tray on the way.
          "--bg-ax": `${(11 - at.column) * 105 + 55}%`,
          "--bg-ay": at.row === "bottom" ? "-78%" : "78%",
        } as React.CSSProperties,
      };
    }
    if (lastMove.hit && lastMove.to !== null) {
      const at = placeOf(lastMove.to, viewer);
      return {
        key: `fx-hit-${lastMove.seat}-${lastMove.to}-${lastMove.die}`,
        seat: lastMove.seat === 0 ? 1 : 0,
        at: lastMove.to,
        vars: {
          // The victim flies to the bar, which is level with the band.
          "--bg-ax": `${(6 - at.column) * 105}%`,
          "--bg-ay": `${at.row === "top" ? 72 : -72}%`,
        } as React.CSSProperties,
      };
    }
    return null;
  })();
  const flash = lastMove?.hit && lastMove.to !== null ? lastMove.to : null;

  /* ── a selection dies with the position it was made for ─────────────────── */
  const posKey = `${game.turn}|${game.dice.join(",")}|${game.points.join(",")}|${game.bar.join(",")}`;
  // State for the same reason as `rollStart` above: this is compared during
  // render, and a ref must not be.
  const [lastPos, setLastPos] = useState(posKey);
  if (lastPos !== posKey) {
    setLastPos(posKey);
    if (picked !== null) setPicked(null);
  }

  /* ── the one sentence the table is living through ───────────────────────── */
  const status = (() => {
    if (finished) return "";
    if (game.dice.length === 0) return "Waiting for the dice";
    if (myTurn && stuck) return "No legal move — pass";
    if (myTurn && mustEnter) {
      // Entry lands in the OPPONENT's home board; the names come from the
      // engine's own legal list, so a covered entry is never promised.
      const entries = legal
        .filter((step) => step.from === BACKGAMMON_BAR && step.to !== null)
        .map((step) => pointName(step.to!, viewer));
      if (entries.length > 0) return `You're on the bar — enter on the ${entries.join(" or the ")}`;
      return "No legal move — pass";
    }
    if (myTurn) {
      const left = game.dice.length;
      if (left > 2) return `Your turn — a double, ${left} moves to play`;
      if (left === 2) return "Your turn — play your dice";
      return "Your turn — one move to play";
    }
    const who = shortName(playerLabel(playerFor(players, game.turn), game.turn));
    return `${who} is playing`;
  })();

  const event = (() => {
    const e = game.lastEvent;
    if (!e) return null;
    const who = shortName(playerLabel(playerFor(players, e.seat), e.seat));
    if (e.kind === "roll") {
      if (e.dice.length > 2) return `${who} rolled ${e.dice[0]} twice — a double, four moves to play`;
      return `${who} rolled ${e.dice[0]} and ${e.dice[1]}`;
    }
    if (e.kind === "pass") {
      const what = e.dice.length > 2 ? `${e.dice[0]} twice` : e.dice.join(" and ");
      return `${who} could not use ${what} — turn passed`;
    }
    if (e.borneOff) return `${who} bore a checker off with the ${e.die}`;
    const where = e.from === BACKGAMMON_BAR ? "from the bar" : `with the ${e.die}`;
    return `${who} moved ${where}${e.hit ? " and hit" : ""}`;
  })();

  const verdict = (() => {
    if (!game.result) return "";
    const { winner, reason } = game.result;
    if (reason === "deadlock") return "Neither player can move — drawn";
    if (reason === "resign")
      return winner === me
        ? "You take it — they conceded"
        : `${shortName(playerLabel(playerFor(players, winner ?? 0), winner ?? 0))} takes it — they conceded`;
    const scored = winner === me ? "You" : shortName(playerLabel(playerFor(players, winner ?? 0), winner ?? 0));
    const word = reason === "backgammon" ? "Backgammon" : reason === "gammon" ? "Gammon" : "Single";
    const pts = game.result.points?.[winner ?? 0] ?? 1;
    return `${scored} won — ${word}, ${pts} point${pts === 1 ? "" : "s"}`;
  })();

  const columns = (row: "top" | "bottom") =>
    Array.from({ length: 12 }, (_, column) => {
      const entry = Array.from({ length: 24 }, (_, index) => index).find(
        (index) => placeOf(index, viewer).row === row && placeOf(index, viewer).column === column
      );
      return entry ?? -1;
    });

  const point = (index: number) => {
    if (index < 0) return null;
    const count = game.points[index] ?? 0;
    const owner = ownerOf(count);
    const place = placeOf(index, viewer);
    const isPicked = picked === index && myTurn;
    const movable = myTurn && !isPicked && legal.some((step) => step.from === index);
    /**
     * The moves that LAND here, as whole steps rather than just their dice:
     * the button has to carry the checker it picks up (`from`) and the die it
     * spends, because the engine works out the destination from those two and
     * the destination must never be the thing that travels.
     */
    const here = targets.filter((step) => step.to === index);
    return (
      <div
        key={index}
        data-testid="bg-point"
        data-index={index}
        data-count={Math.abs(count)}
        data-owner={owner === 1 ? "a" : owner === -1 ? "b" : "none"}
        data-mine={me !== null && ((me === 0 && owner === 1) || (me === 1 && owner === -1)) ? "1" : "0"}
        data-row={place.row}
        data-column={place.column}
        className={[
          "bg-point",
          place.row === "top" ? "bg-point-down" : "bg-point-up",
          owner === 0 ? "bg-point-open" : "",
          here.length > 0 ? "bg-point-target" : "",
        ]
          .filter(Boolean)
          .join(" ")}
      >
        {owner !== 0 && (
          <button
            type="button"
            data-testid="bg-checker"
            data-index={index}
            aria-label={`${pointName(index, viewer)}, ${Math.abs(count)} ${owner === 1 ? "ivory" : "oxblood"} ${
              Math.abs(count) === 1 ? "checker" : "checkers"
            }${canPick(index) ? " — tap to move" : ""}`}
            aria-pressed={isPicked}
            disabled={!canPick(index)}
            onClick={() => pick(index)}
            className="bg-checker"
          >
            <span
              className={`bg-stack-layer${landStyle(index) ? " bg-stack-land" : ""}`}
              style={landStyle(index)}
            >
              <Stack count={Math.abs(count)} seat={owner === 1 ? 0 : 1} selected={isPicked} />
            </span>
          </button>
        )}
        {movable && <i className="bg-movable-dot" aria-hidden />}
        {flash === index && <span key={`fx-flash-${lastMove?.seat}-${lastMove?.from}-${lastMove?.die}`} className="bg-flash" aria-hidden />}
        {ghost && ghost.at === index && (
          <span key={ghost.key} className="bg-ghost" style={ghost.vars} aria-hidden>
            <i className={`bg-disc bg-disc-${ghost.seat === 0 ? "a" : "b"}`} />
          </span>
        )}
        {here.map((step) => (
          <button
            key={step.die}
            type="button"
            data-testid="bg-target"
            data-from={step.from}
            data-die={step.die}
            data-to={index}
            aria-label={`Play the ${step.die}${step.from === BACKGAMMON_BAR ? " from the bar" : ""} to the ${pointName(index, viewer)}`}
            onClick={() => play(step.from, step.die)}
            className="bg-target"
          >
            {step.die}
          </button>
        ))}
      </div>
    );
  };

  /** One bearing-off tray: who it belongs to, what is off, and the targets
   *  the picked checker can leave the board from. */
  const tray = (seat: number) => {
    const isMine = seat === me;
    const off = isMine ? myOff : foeOff;
    const name = isMine ? "You" : shortName(playerLabel(playerFor(players, seat), seat));
    const tone = seat === 0 ? "a" : "b";
    const discs = Math.min(off, 10);
    const bearOffs = isMine ? targets.filter((step) => step.borneOff) : [];
    return (
      <div
        className={`bg-off-area ${isMine ? "bg-off-mine" : "bg-off-foe"} ${active === seat && !finished ? "bg-off-live" : ""}`}
        data-testid="bg-off"
        data-seat={seat}
        data-count={off}
      >
        {bearOffs.map((step) => (
          <button
            key={step.die}
            type="button"
            data-testid="bg-target"
            data-from={step.from}
            data-die={step.die}
            data-to="off"
            aria-label={`Bear off with the ${step.die}`}
            onClick={() => play(step.from, step.die)}
            className="bg-target bg-target-off"
          >
            {step.die}
          </button>
        ))}
        <div className="bg-off-head">
          <small>{name}</small>
          <b>{off}</b>
          <span>off</span>
        </div>
        <div className="bg-off-row" aria-hidden>
          {Array.from({ length: discs }, (_, i) => (
            <i
              key={i}
              className={`bg-off-disc bg-disc-${tone} ${
                isMine && lastMove?.kind === "move" && lastMove.borneOff && lastMove.seat === seat && i === discs - 1
                  ? "bg-off-pop"
                  : ""
              }`}
            />
          ))}
          {off > 10 && <em className="bg-off-more">+{off - 10}</em>}
        </div>
      </div>
    );
  };

  const medal = finished
    ? game.result?.winner === null
      ? "🤝"
      : game.result?.winner === me
        ? "🏆"
        : "🎲"
    : "";

  return (
    <div
      className={`bg-shell ${size === "card" ? "bg-shell-card" : ""} ${active === me && !finished ? "bg-shell-mine" : ""}`}
      data-bg-board=""
      data-bg-viewer={yourSeat ?? -1}
      data-bg-turn={active}
    >
      <div className="bg-table">
        <div className="bg-half bg-half-top">{columns("top").map((index) => point(index))}</div>

        {/*
         * The band: the two bearing-off trays, with the bar's own track left
         * empty between them — the bar itself is a table-level child and runs
         * the full height of the field, which is where a real one sits.
         */}
        <div className="bg-band">
          {tray(foeSeat)}
          {tray(me ?? 0)}
        </div>

        <div className="bg-half bg-half-bottom">{columns("bottom").map((index) => point(index))}</div>

        {/*
         * The bar. Both players' stranded checkers are drawn on it, from their
         * own end, because it is the one place on the board where a checker is
         * neither on a point nor off the board. A bar checker is a legal SOURCE
         * like any other, so the viewer's is picked up the same way — and the
         * entry targets it paints are the far edge's points, which is what the
         * engine's own list says. The opponent's is a read, never a control.
         */}
        <div
          className={`bg-bar ${mustEnter ? "bg-bar-live" : ""}`}
          data-testid="bg-bar"
          data-seat={me ?? -1}
          data-count={myBar}
          // The stacks themselves are decoration (each is aria-hidden), so the
          // bar states both counts in one sentence: the viewer's is announced
          // again by its own button, but the opponent's has nowhere else to be.
          role="group"
          aria-label={
            me === null
              ? undefined
              : `The bar — ${myBar} of your checkers and ${foeBar} of ${shortName(
                  playerLabel(playerFor(players, foeSeat), foeSeat)
                )}'s waiting to enter`
          }
        >
          {me !== null && foeBar > 0 && (
            <span className="bg-bar-foe">
              <Stack count={foeBar} seat={foeSeat} />
            </span>
          )}
          {me !== null && (
            <button
              type="button"
              data-testid="bg-checker"
              data-index={BACKGAMMON_BAR}
              data-bar={myBar}
              data-turn={active === me ? "you" : "them"}
              aria-label={`The bar — ${myBar} ${myBar === 1 ? "checker" : "checkers"} to enter${
                canPick(BACKGAMMON_BAR) ? ", tap to pick one up" : ""
              }`}
              aria-pressed={picked === BACKGAMMON_BAR}
              disabled={!canPick(BACKGAMMON_BAR)}
              onClick={() => pick(BACKGAMMON_BAR)}
              className="bg-bar-mine"
            >
              {myBar > 0 ? (
                <Stack count={myBar} seat={me} selected={picked === BACKGAMMON_BAR} />
              ) : (
                <span className="bg-bar-empty" />
              )}
            </button>
          )}
        </div>
      </div>

      <div className="bg-rack">
        <div className={`bg-turn ${myTurn ? "bg-turn-mine" : ""}`} data-testid="bg-turn" data-seat={active}>
          <i className="bg-turn-dot" aria-hidden />
          {/* One vocabulary for every board — see `turnBadge`. */}
          <b>
            {finished
              ? "Game over"
              : turnBadge(
                  { status: "active", turnSeat: active, yourSeat },
                  (seat) => shortName(playerLabel(playerFor(players, seat), seat))
                )}
          </b>
          {myTurn && game.dice.length > 0 && !finished && (
            <span>{game.dice.length > 2 ? `${game.dice.length} to play` : game.dice.length === 2 ? "2 to play" : "1 to play"}</span>
          )}
        </div>

        <div className={`bg-dice ${active === me ? "bg-dice-mine" : ""} ${justRolled ? "bg-dice-roll" : ""}`} data-testid="bg-dice" data-turn={active}>
          {game.dice.length === 0 ? (
            <span className="bg-dice-empty" data-testid="bg-dice-empty">
              —
            </span>
          ) : (
            <span key={diceKey} className="bg-dice-set">
              {diceTable.map((die, i) => (
                <Die key={`${diceKey}-${die}-${i}`} die={die} spent={spentFlags[i]} index={i} />
              ))}
            </span>
          )}
        </div>

        {!finished && (
          <p className="bg-status" data-testid="bg-status" aria-live="polite">
            {status}
          </p>
        )}
        {event && !finished && (
          <p className="bg-event" data-testid="bg-event">
            {event}
          </p>
        )}

        {stuck && (
          <button
            type="button"
            data-testid="bg-pass"
            onClick={() => onMove({ action: "pass" })}
            className="bg-pass"
          >
            <PersianText text={"Pass — no legal move"} />
          </button>
        )}
      </div>

      {finished && (
        <div className="bg-result" data-testid="bg-result">
          <div className="bg-result-rays" aria-hidden />
          {game.result?.winner === me &&
            Array.from({ length: 10 }, (_, i) => (
              <span
                key={i}
                className="confetti-piece"
                style={
                  {
                    "--fx": `${(i - 5) * 26}px`,
                    "--fy": `${-44 - (i % 4) * 15}px`,
                    "--fr": `${((i * 47) % 90) - 45}deg`,
                    "--fd": `${i * 45}ms`,
                    left: `${18 + (i % 5) * 16}%`,
                    top: `${30 + (i % 3) * 18}%`,
                  } as React.CSSProperties
                }
                aria-hidden
              >
                {["🎲", "✨", "🏆", "⭐"][i % 4]}
              </span>
            ))}
          <div className="bg-result-card">
            <span className="bg-result-medal" aria-hidden>
              {medal}
            </span>
            <b>{verdict}</b>
            {game.result?.points && (
              <div className="bg-result-row">
                {[0, 1].map((seat) => (
                  <span key={seat} data-testid="bg-score" data-seat={seat}>
                    <i>{shortName(playerLabel(playerFor(players, seat), seat))}</i>
                    <b>{game.result?.points?.[seat] ?? 0}</b>
                    <em>{total(seat)} <PersianText text={"still on board"} /></em>
                  </span>
                ))}
              </div>
            )}
          </div>
        </div>
      )}
    </div>
  );
}
