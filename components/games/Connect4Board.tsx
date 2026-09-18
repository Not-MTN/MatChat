"use client";
import React from "react";
import { userLabel } from "@/lib/chat-format";
import { CONNECT4_CELLS, CONNECT4_COLS, CONNECT4_ROWS, landingRow } from "@/lib/games/connect4";
import type { Seat } from "@/lib/games/types";
import type { GamePlayerInfo } from "@/lib/games/client";

/**
 * The Connect 4 board — 7 columns, 6 rows, drawn the way the tic-tac-toe board
 * is drawn: plain SVG shapes, no images, no animation, no gradients. Same board
 * treatment, same bubble scale, so the two games read as one product.
 *
 * ── NO FLIP ─────────────────────────────────────────────────────────────────
 * Tic-tac-toe tips its board toward the viewer (seat 1 sees the rows reversed);
 * this one does not, and cannot: gravity fixes the bottom row and both players
 * are standing on the same floor. Cell indices, paint order and aria
 * coordinates are therefore ONE canonical grid for both seats — the §59 problem
 * (three mappings that must agree) is side-stepped rather than re-solved.
 *
 * ── A COLUMN IS THE MOVE ────────────────────────────────────────────────────
 * The taps are seven full-height columns, not 42 cells: a disc goes where
 * gravity puts it, and the SERVER decides that, not the click. The board only
 * reports which column was chosen.
 *
 * ── SHAPE, NOT COLOUR ───────────────────────────────────────────────────────
 * Seat 0 is a solid disc, seat 1 a ring — the same call tic-tac-toe makes with
 * X and O, for the same reasons: everything draws in `currentColor`, so the
 * board is legible on an incoming bubble, on the outgoing teal gradient and in
 * day mode without a palette per surface, and the two players stay
 * distinguishable to a colourblind one. (Accent-coloured discs were the obvious
 * alternative and are nearly invisible on the outgoing bubble: 1.4:1.)
 *
 * ── ONE SOURCE OF TRUTH ─────────────────────────────────────────────────────
 * No rules live here: `playable` comes from the server's view (active, my turn,
 * nothing in flight), and the full-column test and the optimistic landing row
 * come from the engine.
 */

const CELL = 40; // logical px per cell; the SVG scales to its container
const PAD = 8; // the frame's breathing room around the grid
const WIDTH = PAD * 2 + CONNECT4_COLS * CELL;
const HEIGHT = PAD * 2 + CONNECT4_ROWS * CELL;
const RING = 14; // an empty cell's hole
const DISC = 12.5; // a played disc, just inside its hole

/** Trim float noise out of path data (readable DOM, stable assertions). */
const n = (v: number) => Math.round(v * 100) / 100;

/** Paint coordinates of a cell — row 0 is the BOTTOM row, for both seats. */
function center(row: number, column: number): { cx: number; cy: number } {
  return {
    cx: PAD + column * CELL + CELL / 2,
    cy: PAD + (CONNECT4_ROWS - 1 - row) * CELL + CELL / 2,
  };
}

/** A closed circle as one arc-pair path — the building block of both discs. */
function circlePath(cx: number, cy: number, r: number): string {
  return `M ${n(cx - r)} ${n(cy)} a ${n(r)} ${n(r)} 0 1 0 ${n(2 * r)} 0 a ${n(r)} ${n(r)} 0 1 0 ${n(-2 * r)} 0`;
}

/**
 * One disc: solid for seat 0, a ring (even-odd, so the hole is whatever is
 * behind it) for seat 1. `r` scales it for the board or the legend.
 */
export function Disc({
  cx,
  cy,
  seat,
  r = DISC,
  opacity,
  testid,
}: {
  cx: number;
  cy: number;
  seat: 0 | 1;
  r?: number;
  opacity?: number;
  testid?: string;
}) {
  const d =
    seat === 0
      ? circlePath(cx, cy, r)
      : `${circlePath(cx, cy, r)} ${circlePath(cx, cy, r * 0.48)}`;
  return (
    <path
      d={d}
      fillRule={seat === 0 ? undefined : "evenodd"}
      fill="currentColor"
      opacity={opacity}
      data-testid={testid}
      data-seat={seat}
    />
  );
}

/** A hole, a disc, and the ring the winning four wear. */
function Cell({
  row,
  column,
  value,
  won,
  dropDelay,
}: {
  row: number;
  column: number;
  value: number;
  won: boolean;
  /** Mount-assembly stagger (ms); 0 once the game is in play. */
  dropDelay: number;
}) {
  const { cx, cy } = center(row, column);
  return (
    <g>
      <circle
        cx={cx}
        cy={cy}
        r={RING}
        className={value === 0 ? "text-ink/25" : "text-ink/15"}
        fill="none"
        stroke="currentColor"
        strokeWidth={2}
      />
      {value !== 0 && (
        // The disc falls in from above the frame and settles with a small
        // bounce — mounted on first paint per cell, so the initial rack
        // cascades bottom-up and each later move drops exactly once.
        <g
          className="c4-disc-drop"
          style={{
            ["--c4-drop" as string]: `-${Math.round(cy - PAD / 2)}px`,
            ["--c4-delay" as string]: `${dropDelay}ms`,
          }}
        >
          <Disc cx={cx} cy={cy} seat={value === 1 ? 0 : 1} testid="c4-disc" />
        </g>
      )}
      {/* The winning run wears a bold outer ring — drawn in currentColor so it
          reads on the outgoing bubble too, where the accent would not. */}
      {won && (
        <circle
          cx={cx}
          cy={cy}
          r={RING + 3.5}
          fill="none"
          stroke="currentColor"
          strokeWidth={3}
          data-testid="c4-win-ring"
          data-cell={row * CONNECT4_COLS + column}
          className="c4-win-ring"
        />
      )}
    </g>
  );
}

export function Connect4Board({
  board,
  yourSeat,
  players,
  turnSeat,
  winningLine,
  playable,
  pendingColumn,
  onPlay,
  size = "card",
}: {
  /** The 42 server cells (0 empty, 1 = seat 0, 2 = seat 1), bottom row first. */
  board: readonly number[];
  yourSeat: Seat | null;
  /** Both players, for the caption that says which disc is whose. */
  players?: readonly GamePlayerInfo[];
  /** Seat to move; null once the game is over — the caption marks this one. */
  turnSeat?: Seat | null;
  /** Cells of the winning run, when the state carries one. */
  winningLine?: readonly number[] | null;
  /** True only when it is the viewer's turn and nothing is in flight. */
  playable: boolean;
  /** The column whose disc has been sent but not yet confirmed — painted now. */
  pendingColumn?: number | null;
  onPlay?: (column: number) => void;
  /** "card" fits inside a bubble; "full" is the hub/board surface size. */
  size?: "card" | "full";
}) {
  const win = winningLine ?? null;
  // The optimistic disc: the engine's OWN answer for where a drop lands, used
  // only to paint one frame ahead. The server's view replaces it, and a
  // conflict (someone moved first) refetches and takes it away again.
  const ghostRow =
    pendingColumn !== null && pendingColumn !== undefined && yourSeat !== null
      ? landingRow(board, pendingColumn)
      : null;

  // The aim ghost: hovering a playable column previews where a drop would
  // land. Purely local, purely visual — the server still decides.
  const [hoverColumn, setHoverColumn] = React.useState<number | null>(null);
  const hoverRow =
    playable && hoverColumn !== null && yourSeat !== null
      ? landingRow(board, hoverColumn)
      : null;

  // Which cells already held a disc when the board first painted (lazy state:
  // frozen at mount, render-pure). Those cascade bottom-up; discs that arrive
  // later — moves — drop instantly without the stagger.
  const [boardAtMount] = React.useState(board);

  // "full" fills the sheet up to a cap rather than a hard 330px, so the board
  // grows on a tablet and stays thumb-sized on a phone. The SVG scales from
  // its viewBox, so only the box changes.
  const px = size === "full" ? 480 : 250;

  return (
    <div
      className={size === "full" ? "mx-auto w-full max-w-[480px]" : "w-[250px] max-w-full"}
      data-testid="c4-board"
    >
      <svg
        viewBox={`0 0 ${WIDTH} ${HEIGHT}`}
        width={px}
        height={Math.round((px * HEIGHT) / WIDTH)}
        role="grid"
        aria-label="Connect 4 board"
        className="h-auto w-full"
      >
        {/* The frame: one rounded stroke around the grid. */}
        <rect
          x={PAD / 2}
          y={PAD / 2}
          width={WIDTH - PAD}
          height={HEIGHT - PAD}
          rx={14}
          className="text-ink/45"
          fill="none"
          stroke="currentColor"
          strokeWidth={2.5}
        />

        {board.slice(0, CONNECT4_CELLS).map((value, idx) => {
          const row = Math.floor(idx / CONNECT4_COLS);
          const column = idx % CONNECT4_COLS;
          const whose =
            value === 0
              ? "empty"
              : yourSeat === null
                ? `seat ${value - 1} disc`
                : value - 1 === yourSeat
                  ? "your disc"
                  : "their disc";
          return (
            <g
              key={idx}
              role="gridcell"
              aria-label={`Column ${column + 1}, row ${row + 1} from the bottom: ${whose}`}
              pointerEvents="none"
              data-cell={idx}
            >
              <Cell
                row={row}
                column={column}
                value={value}
                won={win?.includes(idx) ?? false}
                dropDelay={boardAtMount[idx] !== 0 ? row * 55 : 0}
              />
            </g>
          );
        })}

        {/* The aim ghost — a translucent disc where a hover would land. */}
        {hoverRow !== null && hoverColumn !== null && pendingColumn == null && (
          <g pointerEvents="none" opacity={0.35} data-testid="c4-hover-ghost">
            <circle
              cx={center(hoverRow, hoverColumn).cx}
              cy={center(hoverRow, hoverColumn).cy}
              r={DISC}
              fill="none"
              stroke="currentColor"
              strokeWidth={2.5}
              strokeDasharray="4 3"
            />
          </g>
        )}

        {/* The in-flight disc, painted where the SHARED engine says it would
            land — reconciled or rolled back by the server's answer. */}
        {ghostRow !== null && pendingColumn !== null && pendingColumn !== undefined && (
          <g
            pointerEvents="none"
            data-testid="c4-pending"
            data-row={ghostRow}
            data-column={pendingColumn}
            className="c4-disc-drop"
            style={{ ["--c4-drop" as string]: `-${Math.round(center(ghostRow, pendingColumn).cy - PAD / 2)}px` }}
            opacity={0.6}
          >
            <Disc
              {...center(ghostRow, pendingColumn)}
              seat={yourSeat === 0 ? 0 : 1}
              testid="c4-pending-disc"
            />
          </g>
        )}

        {/* The seven taps, LAST so they own the pointer: one column each, the
            full height of the board, because the row is not the player's to
            choose. Transparent, so the discs stay visible and only the hover
            tint shows through. */}
        {Array.from({ length: CONNECT4_COLS }, (_, column) => (
          <ColumnButton
            key={column}
            column={column}
            playable={playable && landingRow(board, column) !== null && pendingColumn == null}
            onPlay={onPlay}
            onHover={setHoverColumn}
          />
        ))}
      </svg>

      {players && players.length === 2 && (
        <Legend players={players} yourSeat={yourSeat} turnSeat={turnSeat ?? null} />
      )}
    </div>
  );
}

/**
 * One column's hit target: a transparent, full-height rect that reports the
 * column — the tic-tac-toe board's precedent (semantics on the group, pointer
 * area on the rect), widened from a cell to a column. A full column, or one
 * that is not yours to play, is not a control at all: it drops out of the tab
 * order, so a keyboard player never lands on a dead drop.
 */
function ColumnButton({
  column,
  playable,
  onPlay,
  onHover,
}: {
  column: number;
  playable: boolean;
  onPlay?: (column: number) => void;
  onHover?: (column: number | null) => void;
}) {
  const label = playable ? `Play column ${column + 1}` : `Column ${column + 1}`;
  return (
    <g
      role="button"
      aria-label={label}
      aria-disabled={playable ? undefined : true}
      tabIndex={playable ? 0 : -1}
      onMouseEnter={playable ? () => onHover?.(column) : undefined}
      onMouseLeave={playable ? () => onHover?.(null) : undefined}
      onFocus={playable ? () => onHover?.(column) : undefined}
      onBlur={playable ? () => onHover?.(null) : undefined}
      /**
       * `group`, so the rect below can draw the focus indicator ITSELF.
       *
       * The app's global `[role="button"]:focus-visible` ring is a CSS outline,
       * and outlines do not paint reliably on SVG children — the board's
       * controls are `<g>` elements, so the global rule was bought with
       * `focus:outline-none` and never replaced: a keyboard player moved the
       * focus through seven columns with nothing on screen to say which one it
       * was on. Drawing the ring inside the SVG is the one indicator that
       * renders everywhere, on any surface, at any size.
       */
      className={playable ? "group cursor-pointer focus:outline-none" : "outline-none"}
      onClick={playable ? () => onPlay?.(column) : undefined}
      onKeyDown={
        playable
          ? (e) => {
              // SVG elements do not fire click on Enter everywhere; the board
              // is keyboard-playable or it is not playable.
              if (e.key === "Enter" || e.key === " ") {
                e.preventDefault();
                onPlay?.(column);
              }
            }
          : undefined
      }
      data-testid="c4-column"
      data-column={column}
      data-playable={playable ? "1" : "0"}
    >
      <rect
        x={PAD + column * CELL}
        y={PAD}
        width={CELL}
        height={HEIGHT - PAD * 2}
        rx={10}
        className={
          playable
            ? "fill-transparent stroke-transparent stroke-[3px] hover:fill-hover-2 group-focus-visible:fill-accent/10 group-focus-visible:stroke-accent"
            : "fill-transparent"
        }
      />
    </g>
  );
}

/**
 * Which disc is whose — the one thing a shape-only board cannot say on its own.
 * Two discs and two names, and the player to move is the one in ink with the
 * ring. A caption, not a scoreboard: there is no scoreboard in this app.
 */
function Legend({
  players,
  yourSeat,
  turnSeat,
}: {
  players: readonly GamePlayerInfo[];
  yourSeat: Seat | null;
  turnSeat: Seat | null;
}) {
  return (
    <div className="mt-1.5 flex items-center justify-center gap-3 text-[11px]" data-testid="c4-legend">
      {[...players]
        .sort((a, b) => a.seat - b.seat)
        .map((p) => {
          const name = userLabel({
            name: p.name,
            displayName: p.displayName,
            username: p.username,
          });
          const mine = yourSeat !== null && p.seat === yourSeat;
          const toMove = p.seat === turnSeat;
          return (
            <span
              key={p.userId}
              className={`flex min-w-0 items-center gap-1 ${toMove ? "font-semibold text-ink" : "text-mist"}`}
              aria-current={toMove ? "true" : undefined}
            >
              <svg width="12" height="12" viewBox="0 0 12 12" aria-hidden className="shrink-0">
                <Disc cx={6} cy={6} r={5.25} seat={p.seat === 0 ? 0 : 1} />
              </svg>
              <span className="truncate">{mine ? "You" : name}</span>
            </span>
          );
        })}
    </div>
  );
}
