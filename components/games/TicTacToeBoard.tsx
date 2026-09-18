"use client";
import React from "react";
import type { Seat } from "@/lib/games/types";

/**
 * The tic-tac-toe board — drawn, not photographed.
 *
 * ── WHY SVG STROKES AND NOT GLYPHS ──────────────────────────────────────────
 * "✕" and "○" as text render in whatever font the device falls back to, which
 * is how a game ends up looking like three different apps across three phones.
 * These marks are paths: two strokes that overshoot their crossing for the X, a
 * circle that almost closes for the O, both with round caps and a small
 * PER-CELL rotation from a fixed table. The wobble is deterministic (never
 * Math.random — a server/client or hydration mismatch in "hand-drawn" would be
 * a flicker on every render) and is the entire personality of the board: it
 * reads as sketched in the chat rather than as a spreadsheet widget.
 *
 * ── ORIENTATION ─────────────────────────────────────────────────────────────
 * ONE orientation, for both seats. Tic-tac-toe has no sides: the grid is
 * symmetric under a 180° turn AND under a row flip, so "your row at the bottom"
 * buys nothing a chess board's flip does — it only makes the same position look
 * different to the two people playing it, which is how a shared screen becomes
 * an argument. Cell 0 is the top-left cell for everybody, the aria coordinates
 * say the same row and column to both seats, and the winning stroke is the same
 * path from both seats. The wire never renumbers anything either: a move is
 * `{ cell }` in one coordinate system, start to finish.
 *
 * ── WHY THE DRAW IS CSS AND NOT SMIL ────────────────────────────────────────
 * The marks used to sit at `stroke-dashoffset="1"` as their BASE attribute and
 * relied on an inline `<animate>` to bring them to 0. SMIL in an SVG that React
 * inserts after the document loaded does not reliably start, so a mark that
 * never animated was a mark that never appeared: an empty-looking board with a
 * server that insisted the cell was taken. The dash offset is now 0 at rest —
 * visible with no CSS at all — and the sketch-in is a keyframe that runs FROM
 * the hidden state with `fill-mode: backwards` (.ttt-mark in globals.css). An
 * animation that never runs leaves the mark on screen, which is the only safe
 * direction to fail in.
 *
 * ── ONE SOURCE OF TRUTH ─────────────────────────────────────────────────────
 * This component has no rules in it. Which cells are tappable is `playable`
 * (computed by the card from the server's view: active, my turn, nothing in
 * flight); what a tap means is the engine's business. The board is a canvas
 * that reports coordinates.
 */

/** Fixed wobble per cell index (degrees) — deterministic "hand-drawn" feel. */
const WOBBLE = [-2.5, 1.8, -1.2, 2.2, -1.8, 1.4, -2.0, 1.6, -1.4] as const;

const CELL = 56; // logical px per cell; the SVG scales to its container
const PAD = 6; // stroke overshoot room

function Mark({ value, cell }: { value: 1 | 2; cell: number }) {
  const rot = WOBBLE[cell % WOBBLE.length];
  /**
   * Both marks share one stroke recipe: `pathLength={1}` normalizes the path so
   * `stroke-dasharray="1"` is exactly one path-length of dash, and the CSS
   * (.ttt-mark) animates the offset from 1 → 0 once, on mount. The BASE
   * `stroke-dashoffset` is 0 — fully drawn — so a browser that ignores the
   * animation, a stylesheet that never loaded, or a screen reader's plain DOM
   * all still see the mark. Only the animation starts hidden.
   *
   * `ttt-mark-late` staggers the X's second stroke behind the first, so the two
   * read as one pen moving rather than as a stamp.
   */
  const stroke = {
    className: "stroke-current ttt-mark",
    strokeWidth: 5,
    strokeLinecap: "round" as const,
    fill: "none",
    pathLength: 1,
    strokeDasharray: "1",
    strokeDashoffset: 0,
  };
  if (value === 1) {
    // X — seat 0. Two strokes, each a touch longer than the cell's inner box,
    // crossing slightly off-center so it reads as drawn rather than typeset.
    return (
      <g transform={`rotate(${rot} ${CELL / 2} ${CELL / 2})`}>
        <path
          d={`M ${PAD + 6} ${PAD + 4} L ${CELL - PAD - 4} ${CELL - PAD - 6}`}
          {...stroke}
        />
        <path
          d={`M ${CELL - PAD - 5} ${PAD + 6} L ${PAD + 5} ${CELL - PAD - 4}`}
          {...stroke}
          className="stroke-current ttt-mark ttt-mark-late"
        />
      </g>
    );
  }
  // O — seat 1. A circle that stops just short of closing: the gap is the
  // seam every real pen leaves.
  return (
    <g transform={`rotate(${rot} ${CELL / 2} ${CELL / 2})`}>
      <path
        d={`M ${CELL / 2 + 14} ${PAD + 12}
            A 17 17 0 1 0 ${CELL / 2 + 17} ${CELL / 2 + 6}`}
        {...stroke}
        className="stroke-current ttt-mark ttt-mark-slow"
      />
    </g>
  );
}

export function TicTacToeBoard({
  board,
  yourSeat,
  winningLine,
  playable,
  pendingCell,
  onPlay,
  size = "card",
}: {
  /** The nine server cells (0 empty, 1 = seat 0, 2 = seat 1), unflipped. */
  board: readonly number[];
  yourSeat: Seat | null;
  /** Cells of the finished line, when the state carries one. */
  winningLine?: readonly number[] | null;
  /** True only when it is the viewer's turn and nothing is in flight. */
  playable: boolean;
  /** The cell whose move has been tapped but not yet confirmed — painted now. */
  pendingCell?: number | null;
  onPlay?: (cell: number) => void;
  /** "card" fits inside a bubble; "full" is the hub/board surface size. */
  size?: "card" | "full";
}) {
  // One paint order, both seats: cell 0 is always the top-left cell (see the
  // orientation note above). Nothing here is viewer-relative except the WORDS
  // a cell is labelled with — "your X" from one seat is "their X" from the
  // other, and the geometry is identical.
  const order = [0, 1, 2, 3, 4, 5, 6, 7, 8];
  // "full" fills the sheet up to a comfortable cap instead of a hard 300px:
  // the same board is 358px wide on a phone and 420px on a tablet, and neither
  // has to squint. The SVG scales from its viewBox, so only the box changes.
  const px = size === "full" ? 420 : 180;

  const win = winningLine ?? null;

  return (
    <div
      className={size === "full" ? "mx-auto w-full max-w-[420px]" : "w-[180px] max-w-full"}
      data-testid="ttt-board"
    >
      <svg
        viewBox={`0 0 ${CELL * 3} ${CELL * 3}`}
        width={px}
        height={px}
        role="grid"
        aria-label="Tic-tac-toe board"
        className="h-auto w-full"
      >
        {/* The grid: four strokes drawn past their intersections, like a pen
            that does not stop exactly at the corner. */}
        <g className="text-ink/45" stroke="currentColor" strokeWidth={2.5} strokeLinecap="round">
          <path d={`M ${CELL - 1} 4 L ${CELL + 1} ${CELL * 3 - 4}`} />
          <path d={`M ${CELL * 2 + 1} 5 L ${CELL * 2 - 1} ${CELL * 3 - 5}`} />
          <path d={`M 4 ${CELL + 1} L ${CELL * 3 - 4} ${CELL - 1}`} />
          <path d={`M 5 ${CELL * 2 - 1} L ${CELL * 3 - 5} ${CELL * 2 + 1}`} />
        </g>

        {order.map((cell, pos) => {
          const value = board[cell] ?? 0;
          // The pending mark paints in the tap's own frame — this is the whole
          // "instant feel" budget: one cell of local optimism, reconciled by
          // the server's view (which the mutation writes to the cache) or
          // rolled back by the refetch a 409 frame triggers.
          const shown = value === 0 && pendingCell === cell && yourSeat !== null ? yourSeat + 1 : value;
          const row = Math.floor(pos / 3);
          const col = pos % 3;
          const onWin = win?.includes(cell) ?? false;
          const tappable = playable && value === 0 && pendingCell == null;
          return (
            <g key={cell} transform={`translate(${col * CELL} ${row * CELL})`}>
              {tappable && (
                <rect
                  x={1}
                  y={1}
                  width={CELL - 2}
                  height={CELL - 2}
                  rx={6}
                  className="fill-transparent hover:fill-black/10"
                />
              )}
              <CellButton
                cell={cell}
                row={Math.floor(cell / 3)}
                col={cell % 3}
                shown={shown}
                yourSeat={yourSeat}
                disabled={!tappable}
                onPlay={onPlay}
              />
              {shown !== 0 && (
                <g
                  className={
                    onWin
                      ? "text-accent"
                      : shown === 1
                        ? "text-ink/85"
                        : "text-ink/70"
                  }
                  pointerEvents="none"
                >
                  <Mark value={shown as 1 | 2} cell={cell} />
                </g>
              )}
            </g>
          );
        })}

        {/* The finishing stroke through the winning triple — drawn last so it
            sits over the marks, in the accent color, with the same wobble. */}
        {win && win.length === 3 && <WinStroke line={win} />}
      </svg>
    </div>
  );
}

/** A cell's hit target. A real <foreignObject>-free SVG button: a transparent
 *  rect with role="gridcell" is not focusable, so the accessible surface is an
 *  HTML button layered by the card... kept simple here: the rect above IS the
 *  pointer target and this element carries the semantics. */
function CellButton({
  cell,
  row,
  col,
  shown,
  yourSeat,
  disabled,
  onPlay,
}: {
  cell: number;
  row: number;
  col: number;
  shown: number;
  /** The viewer's seat, so a cell can say "your X" rather than just "X". */
  yourSeat: Seat | null;
  disabled: boolean;
  onPlay?: (cell: number) => void;
}) {
  /**
   * Ownership first, then the mark — the Connect 4 board's own wording.
   *
   * "X" alone says what is drawn but not whose it is, and a board you cannot
   * ask "which of these are mine?" about is a board you cannot play without
   * counting back through the moves. The mark is kept as well, so what a
   * screen reader announces still lines up with the strokes on screen.
   */
  const whose =
    shown === 0
      ? "empty"
      : yourSeat === null
        ? shown === 1
          ? "X"
          : "O"
        : `${shown - 1 === yourSeat ? "your" : "their"} ${shown === 1 ? "X" : "O"}`;
  const label = `Row ${row + 1}, column ${col + 1}: ${whose}`;
  return (
    <g
      role="gridcell"
      aria-label={label}
      aria-disabled={disabled || undefined}
      tabIndex={disabled ? -1 : 0}
      /**
       * `group`, so the rect below can draw the focus indicator itself. A CSS
       * outline does not paint reliably on SVG children and this cell is a
       * gridcell rather than a button, so the app's global
       * `[role="button"]:focus-visible` ring never applied here — the focus
       * moved through nine cells invisibly. The ring is drawn inside the SVG
       * instead, which renders everywhere and scales with the board.
       */
      className={disabled ? "group outline-none" : "group cursor-pointer focus:outline-none"}
      onClick={disabled ? undefined : () => onPlay?.(cell)}
      onKeyDown={
        disabled
          ? undefined
          : (e) => {
              // SVG elements do not fire click on Enter everywhere; the board
              // is keyboard-playable or it is not playable.
              if (e.key === "Enter" || e.key === " ") {
                e.preventDefault();
                onPlay?.(cell);
              }
            }
      }
    >
      {/* Inset and rounded, so the ring reads as a box around the mark rather
          than as another grid line. Only ever visible under focus-visible. */}
      <rect
        x={2}
        y={2}
        width={CELL - 4}
        height={CELL - 4}
        rx={8}
        className={
          disabled
            ? "fill-transparent"
            : "fill-transparent stroke-transparent stroke-[3px] group-focus-visible:fill-accent/10 group-focus-visible:stroke-accent"
        }
      />
      <title>{label}</title>
    </g>
  );
}

function WinStroke({ line }: { line: readonly number[] }) {
  const center = (cell: number) => {
    // Paint coordinates are canonical coordinates: one board, both seats.
    return { x: (cell % 3) * CELL + CELL / 2, y: Math.floor(cell / 3) * CELL + CELL / 2 };
  };
  const a = center(line[0]);
  const b = center(line[2]);
  // Overshoot both ends a little: the line is drawn THROUGH the marks, past
  // them, the way a person finishes the stroke.
  const dx = b.x - a.x;
  const dy = b.y - a.y;
  const len = Math.hypot(dx, dy) || 1;
  const ux = (dx / len) * 10;
  const uy = (dy / len) * 10;
  return (
    <path
      d={`M ${a.x - ux} ${a.y - uy} L ${b.x + ux} ${b.y + uy}`}
      className="text-accent stroke-current ttt-win"
      strokeWidth={4}
      strokeLinecap="round"
      fill="none"
      opacity={0.9}
      pointerEvents="none"
      data-testid="ttt-win-line"
      pathLength={1}
      strokeDasharray="1"
      strokeDashoffset={0}
    />
  );
}
