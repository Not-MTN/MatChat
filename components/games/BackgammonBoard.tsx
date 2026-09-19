"use client";

import React, { useState } from "react";
import type { GamePlayerInfo } from "@/lib/games/client";
import { BACKGAMMON_BAR, backgammonLegalMoves } from "@/lib/games/backgammon";
import type { Seat } from "@/lib/games/types";
import type { BackgammonView } from "./game-ui";

/**
 * The backgammon table — the eighth kind, and the first one that is played
 * with TWO dice off a position both players can see in full.
 *
 * ── THE BOARD TURNS, THE NUMBERS DO NOT ──────────────────────────────────────
 * Every seat sees its own home board at the bottom-right, the way it would
 * across a real table, and the point numbers the state uses are mapped into
 * that view by ONE function (`placeOf`). Nothing else in this file knows which
 * way round the board is: the checkers, the bar, the trays and the dice all
 * read from the state, and a checker's column is `placeOf(index, viewer)`.
 * That is chess's "one flip, one home" rule applied to a board with 24 points
 * and a bar.
 *
 * ── THE BOARD NEVER DECIDES WHAT IS LEGAL ────────────────────────────────────
 * `backgammonLegalMoves` is the engine's own function — the same one the server
 * runs before it applies a move — so the targets this board paints are exactly
 * the moves the server will accept, including the dice-usage rules (play both
 * if you can; with one die playable it must be the higher) that are otherwise
 * invisible. Tapping a target sends `{action:"play", from, die}` and lets the
 * server work out where the checker lands; tapping a checker only SELECTS it.
 *
 * ── A PLAYER WITH NOTHING TO PLAY PASSES, AND THE BOARD SAYS SO ──────────────
 * When no die can be used the engine offers one move, the pass, and the table
 * shows a Pass button with the dice that could not be used. The board has no
 * timer and no effect: it paints what the server sent, and the animation is CSS
 * keyed off the classes the state puts on the tree.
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

/** "the 22-point", said the way the browser can hear it. */
function pointName(index: number, viewer: number): string {
  const own = viewer === 0 ? index : 23 - index;
  return `${own + 1}-point`;
}

/** A die: its pips, and nothing else. */
function Die({ die, spent = false }: { die: number; spent?: boolean }) {
  const PIPS: Record<number, number[]> = {
    1: [4],
    2: [0, 8],
    3: [0, 4, 8],
    4: [0, 2, 6, 8],
    5: [0, 2, 4, 6, 8],
    6: [0, 2, 3, 5, 6, 8],
  };
  return (
    <span className={`bg-die ${spent ? "bg-die-spent" : ""}`} data-testid="bg-die" data-die={die} aria-label={`Die ${die}`}>
      {Array.from({ length: 9 }, (_, cell) => (
        <i key={cell} className={PIPS[die]?.includes(cell) ? "bg-pip" : ""} />
      ))}
    </span>
  );
}

/** A stack of checkers on one point. Five discs, then the count. */
function Stack({ count, seat, selected }: { count: number; seat: number; selected?: boolean }) {
  const shown = Math.min(count, 5);
  return (
    <span className={`bg-stack bg-stack-${seat === 0 ? "a" : "b"} ${selected ? "bg-stack-picked" : ""}`} aria-hidden>
      {Array.from({ length: shown }, (_, i) => (
        <span key={i} className="bg-disc" />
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
  const targets =
    picked === null ? [] : legal.filter((step) => step.from === picked);

  /** The picked checker: a point, or -1 for "nothing", or the bar. */
  const canPick = (index: number) =>
    myTurn && legal.some((step) => step.from === index);

  const pick = (index: number) => {
    if (!canPick(index)) return;
    setPicked((current) => (current === index ? null : index));
  };

  const play = (from: number, die: number) => {
    setPicked(null);
    onMove({ action: "play", from, die });
  };

  const stuck = myTurn && legal.length === 0;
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

  /** The one sentence the table is living through. */
  const status = (() => {
    if (finished) return "";
    if (game.dice.length === 0) return "Waiting for the dice";
    if (myTurn && stuck) return "No legal move — pass";
    // Entry lands in the OPPONENT's home board, which in the viewer's own
    // numbering is their (25 - die)-point — true for both seats, which is why
    // the sentence does not need to know which one is looking at it.
    if (myTurn && mustEnter) {
      const entries = game.dice.map((die) => `your ${25 - die}-point`).join(" or ");
      return `You are on the bar — enter on ${entries}`;
    }
    if (myTurn) return game.dice.length > 2 ? "Your turn — a double, four moves to play" : "Your turn — play a die";
    const who = shortName(playerLabel(playerFor(players, game.turn), game.turn));
    return `${who} is playing`;
  })();

  const event = (() => {
    const e = game.lastEvent;
    if (!e) return null;
    const who = shortName(playerLabel(playerFor(players, e.seat), e.seat));
    if (e.kind === "roll") return `${who} rolled ${e.dice.length > 2 ? `${e.dice[0]} twice` : e.dice.join(" and ")}`;
    if (e.kind === "pass") return `${who} has no move — turn passed`;
    if (e.borneOff) return `${who} bore a checker off`;
    return `${who} played ${e.from === BACKGAMMON_BAR ? "from the bar" : `${e.die}`}${e.hit ? " and hit" : ""}`;
  })();

  const verdict = (() => {
    if (!game.result) return "";
    const { winner, reason } = game.result;
    if (reason === "deadlock") return "Neither player can move — drawn";
    if (reason === "resign") return winner === me ? "You take it — they conceded" : `${shortName(playerLabel(playerFor(players, winner ?? 0), winner ?? 0))} takes it — they conceded`;
    const scored = winner === me ? "You" : shortName(playerLabel(playerFor(players, winner ?? 0), winner ?? 0));
    const word = reason === "backgammon" ? "Backgammon" : reason === "gammon" ? "Gammon" : "Single";
    return `${scored} won — ${word}, ${game.result.points?.[winner ?? 0] ?? 1} point${(game.result.points?.[winner ?? 0] ?? 1) === 1 ? "" : "s"}`;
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
    const isPicked = picked === index;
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
        data-row={placeOf(index, viewer).row}
        data-column={placeOf(index, viewer).column}
        className={[
          "bg-point",
          placeOf(index, viewer).row === "top" ? "bg-point-down" : "bg-point-up",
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
            aria-label={`${pointName(index, viewer)}, ${Math.abs(count)} ${owner === 1 ? "dark" : "light"} ${
              Math.abs(count) === 1 ? "checker" : "checkers"
            }${canPick(index) ? " — tap to move" : ""}`}
            aria-pressed={isPicked}
            disabled={!canPick(index)}
            onClick={() => pick(index)}
            className="bg-checker"
          >
            <Stack count={Math.abs(count)} seat={owner === 1 ? 0 : 1} selected={isPicked} />
          </button>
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

  return (
    <div
      className={`bg-shell ${size === "card" ? "bg-shell-card" : ""} ${active === me && !finished ? "bg-shell-mine" : ""}`}
      data-bg-board=""
      data-bg-viewer={yourSeat ?? -1}
      data-bg-turn={active}
    >
      {/* The opponent's tray: how much of their fifteen is already off. */}
      <div className="bg-tray bg-tray-foe" data-testid="bg-off" data-seat={foeSeat} data-count={foeOff}>
        <small>{shortName(playerLabel(playerFor(players, foeSeat), foeSeat))}</small>
        <b>{foeOff}</b>
        <span>off</span>
        {foeBar > 0 && (
          <span className="bg-bar-note" data-testid="bg-bar" data-seat={foeSeat} data-count={foeBar}>
            {foeBar} on the bar
          </span>
        )}
      </div>

      <div className="bg-table">
        <div className="bg-half bg-half-top">{columns("top").map((index) => point(index))}</div>

        {/*
         * The bar, and the one checker on it that the viewer has to move first.
         * A bar checker is a legal SOURCE like any other, so it is picked up the
         * same way — and the entry targets it paints are the far edge's points,
         * which is what the engine's own list says.
         */}
        <div className="bg-bar" data-testid="bg-bar-strip">
          {me !== null && (
            <button
              type="button"
              data-testid="bg-checker"
              data-index={BACKGAMMON_BAR}
              data-bar={myBar}
              data-turn={active === me ? "you" : "them"}
              aria-label={`Your bar, ${myBar} ${myBar === 1 ? "checker" : "checkers"}`}
              aria-pressed={picked === BACKGAMMON_BAR}
              disabled={!canPick(BACKGAMMON_BAR)}
              onClick={() => pick(BACKGAMMON_BAR)}
              className="bg-bar-mine"
            >
              {myBar > 0 ? <Stack count={myBar} seat={me} selected={picked === BACKGAMMON_BAR} /> : <span className="bg-bar-empty" />}
            </button>
          )}
        </div>

        <div className="bg-half bg-half-bottom">{columns("bottom").map((index) => point(index))}</div>
      </div>

      <div className="bg-side">
        <div className={`bg-dice ${active === me ? "bg-dice-mine" : ""}`} data-testid="bg-dice" data-turn={active}>
          {game.dice.length === 0 ? (
            <span className="bg-dice-empty" data-testid="bg-dice-empty">
              —
            </span>
          ) : (
            game.dice.map((die, i) => <Die key={`${die}-${i}`} die={die} />)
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
            Pass — no legal move
          </button>
        )}

        <div className="bg-tray bg-tray-mine" data-testid="bg-off" data-seat={me ?? -1} data-count={myOff}>
          {/* Bearing off is a destination with no point under it, so its
              target lives where the checker goes: the tray. */}
          {targets
            .filter((step) => step.borneOff)
            .map((step) => (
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
          <small>You</small>
          <b>{myOff}</b>
          <span>off</span>
          {myBar > 0 && (
            <span className="bg-bar-note" data-testid="bg-bar" data-seat={me ?? -1} data-count={myBar}>
              {myBar} on the bar
            </span>
          )}
        </div>
      </div>

      {finished && (
        <div className="bg-result" data-testid="bg-result">
          <div className="bg-result-card">
            <span className="bg-result-medal" aria-hidden>
              {game.result?.winner === null ? "🤝" : game.result?.winner === me ? "🏆" : "🎲"}
            </span>
            <b>{verdict}</b>
            {game.result?.points && (
              <div className="bg-result-row">
                {[0, 1].map((seat) => (
                  <span key={seat} data-testid="bg-score" data-seat={seat}>
                    <i>{shortName(playerLabel(playerFor(players, seat), seat))}</i>
                    <b>{game.result?.points?.[seat] ?? 0}</b>
                    <em>{total(seat)} on the board</em>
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
