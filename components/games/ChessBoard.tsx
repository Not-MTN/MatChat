"use client";
import React from "react";
import { userLabel } from "@/lib/chat-format";
import {
  CHESS_SQUARES,
  PROMOTIONS,
  chessLegalMoves,
  inCheck,
  pieceColor,
  pieceType,
  squareName,
  chess,
} from "@/lib/games/chess";
import type { ChessMove, ChessState } from "@/lib/games/chess";
import type { Seat } from "@/lib/games/types";
import type { GamePlayerInfo } from "@/lib/games/client";

/**
 * The chess board — 64 squares, drawn the way the other boards are drawn: one
 * SVG, no images, no animation, no rules of its own.
 *
 * ── ONE FLIP, AND THE THREE THINGS THAT MUST AGREE ──────────────────────────
 * Chess has no gravity, so the board tips toward its viewer: seat 1 (Black)
 * sees rank 1 at the bottom, seat 0 (White) sees rank 8 there. That is the §59
 * problem again — a paint order, a coordinate system and an aria label that can
 * each be right on their own and wrong together — so the rule here is that the
 * flip is applied in EXACTLY ONE place (`paintOf`) and everything else, aria
 * labels included, keeps the canonical square name. A screen reader says "e4"
 * no matter which way the board is turned, because "e4" is a fact about the
 * position and "top-left" is a fact about a viewer.
 *
 * ── SHAPE AND WEIGHT, NOT COLOUR ALONE ──────────────────────────────────────
 * Both sides are drawn with the SOLID glyph set (♚♛♜♝♞♟), so a piece's shape
 * says what it is and its fill says whose it is: ivory with a dark edge, or
 * near-black with a light one. The two differ in luminance by ~13:1, so the
 * board stays legible to a colourblind player, on an incoming bubble, on the
 * outgoing teal gradient and in day mode — the squares carry their own wood
 * palette (the pool table's precedent) instead of borrowing a palette from
 * whichever surface happens to be behind them.
 *
 * ── NO RULES HERE ───────────────────────────────────────────────────────────
 * `playable` comes from the server's view; which squares light up comes from
 * `chessLegalMoves` — the SAME module the server judges with. A dot on a square
 * is the engine's opinion, never the board's guess, so the two can never
 * disagree about what was legal when the server answers.
 */

const CELL = 40;
const PAD = 16; // room for the coordinate labels around the grid
const BOARD = PAD * 2 + 8 * CELL;

const LIGHT_SQUARE = "#e9d9b8";
const DARK_SQUARE = "#96704a";
const FRAME = "#3a2a1c";
const IVORY = "#f7f2e4";
const INK = "#20180f";

/** The solid glyph set, by piece type (index 0 unused). */
const GLYPH = ["", "♟", "♞", "♝", "♜", "♛", "♚"];
/** The outline set — what the promotion picker shows a White player. */
const OUTLINE = ["", "♙", "♘", "♗", "♖", "♕", "♔"];

/** The material each side starts with, counted once from the opening position. */
const OPENING_COUNTS = countMaterial(chess.initialState().board);

function countMaterial(board: readonly number[]): Record<string, number> {
  const counts: Record<string, number> = {};
  for (const piece of board) {
    if (piece === 0) continue;
    const key = `${pieceColor(piece)}:${pieceType(piece)}`;
    counts[key] = (counts[key] ?? 0) + 1;
  }
  return counts;
}

/** Where a canonical square is painted, for this viewer. THE one flip. */
function paintOf(square: number, flip: boolean): { x: number; y: number } {
  const file = square & 7;
  const row = square >> 3;
  const paintedFile = flip ? 7 - file : file;
  const paintedRow = flip ? 7 - row : row;
  return { x: PAD + paintedFile * CELL, y: PAD + paintedRow * CELL };
}

/** The squares a coordinate move names ("e2e4", "e7e8q") — for the last-move mark. */
function readCoordinate(text: string | undefined): { from: number; to: number } | null {
  if (!text || text.length < 4) return null;
  const nameToIndex = (name: string) => {
    const file = "abcdefgh".indexOf(name[0]);
    const rank = Number(name[1]);
    if (file < 0 || !rank) return -1;
    return (8 - rank) * 8 + file;
  };
  const from = nameToIndex(text.slice(0, 2));
  const to = nameToIndex(text.slice(2, 4));
  return from < 0 || to < 0 ? null : { from, to };
}

export function ChessBoard({
  state,
  yourSeat,
  players,
  turnSeat,
  playable,
  pending,
  onMove,
  size = "card",
}: {
  /** The server's position, already read into the engine's shape. */
  state: ChessState;
  yourSeat: Seat | null;
  players?: readonly GamePlayerInfo[];
  turnSeat?: Seat | null;
  /** True only when it is the viewer's turn and nothing is in flight. */
  playable: boolean;
  /** The move in flight — painted one step ahead, replaced by the answer. */
  pending?: ChessMove | null;
  onMove?: (move: ChessMove) => void;
  /** "card" fits inside a bubble; "full" is the hub/board surface size. */
  size?: "card" | "full";
}) {
  const flip = yourSeat === 1;
  const px = size === "full" ? 480 : 250;
  /**
   * Local UI state, tagged with the ply count it belongs to. When the position
   * moves on — the server's answer, a refetch, a frame from the other phone —
   * whatever was selected belonged to the OLD position, and the tag is how that
   * is noticed during the render instead of in an effect (which would paint the
   * stale selection first and clear it a frame later).
   */
  const [ui, setUi] = React.useState<{
    plies: number;
    selected: number | null;
    promotion: { from: number; to: number } | null;
  }>({ plies: state.moves.length, selected: null, promotion: null });
  if (ui.plies !== state.moves.length) {
    setUi({ plies: state.moves.length, selected: null, promotion: null });
  }
  const selected = ui.selected;
  const promotion = ui.promotion;

  /**
   * The engine's own legal-move list, and only when there is a move to make:
   * generating it for a finished game or an opponent's turn would be work with
   * nothing to paint, and the list is what the target dots are drawn from.
   */
  const legal = React.useMemo(
    () => (playable ? chessLegalMoves(state) : []),
    [playable, state]
  );
  const mine = yourSeat;
  const selectable = React.useMemo(() => {
    const set = new Set<number>();
    if (!playable || mine === null) return set;
    for (const m of legal) if (pieceColor(state.board[m.from]) === mine) set.add(m.from);
    return set;
  }, [legal, playable, mine, state.board]);

  const targets = React.useMemo(
    () => (selected === null ? [] : legal.filter((m) => m.from === selected)),
    [legal, selected]
  );
  const targetSquares = React.useMemo(() => new Set(targets.map((m) => m.to)), [targets]);
  const lastMove = readCoordinate(state.moves[state.moves.length - 1]);
  const check = state.result ? false : inCheck(state.board, state.turn);
  /**
   * The square the last move captured on, or null. Read from the SAN the engine
   * wrote (an "x" means a capture) rather than re-derived from the position, so
   * the board never forms a second opinion about the rules — including the
   * en-passant case, where the captured pawn is not on the square moved to.
   */
  const lastSan = state.san[state.san.length - 1];
  const capturedOn = lastMove !== null && lastSan?.includes("x") ? lastMove.to : null;
  /** The king in check, so the badge has somewhere to point. */
  const checkedKing = check ? state.board.findIndex((piece) => piece !== 0 && pieceType(piece) === 6 && pieceColor(piece) === state.turn) : -1;
  const material = countMaterial(state.board);
  const pendingFrom = pending?.from ?? null;
  const pendingTo = pending?.to ?? null;

  const choose = (square: number) => {
    if (!playable) return;
    const moves = targets.filter((m) => m.to === square);
    if (moves.length > 0) {
      // A promotion is four legal moves to one square — the player picks which.
      if (moves.length > 1 && moves.every((m) => m.promo !== undefined)) {
        setUi((current) => ({ ...current, promotion: { from: moves[0].from, to: square } }));
        return;
      }
      onMove?.({ from: moves[0].from, to: moves[0].to });
      setUi((current) => ({ ...current, selected: null, promotion: null }));
      return;
    }
    setUi((current) => ({ ...current, selected: selectable.has(square) ? square : null }));
  };

  const capturedBy = (seat: Seat): number[] => {
    const out: number[] = [];
    for (const type of [5, 4, 3, 2, 1]) {
      const start = OPENING_COUNTS[`${otherSeatOf(seat)}:${type}`] ?? 0;
      const now = material[`${otherSeatOf(seat)}:${type}`] ?? 0;
      for (let i = 0; i < start - now; i++) out.push(type);
    }
    return out;
  };
  /**
   * Material balance, in the usual point values (1/3/3/5/9). Counting captured
   * pieces tells you what is gone; the number tells you whether it matters —
   * a bishop for a knight is an even trade and should not look like a loss.
   */
  const PIECE_VALUE = [0, 1, 3, 3, 5, 9, 0];
  const materialScore = (seat: Seat) =>
    [1, 2, 3, 4, 5].reduce(
      (total, type) => total + (material[`${seat}:${type}`] ?? 0) * PIECE_VALUE[type],
      0
    );
  const balance = materialScore(0) - materialScore(1);

  const verdict = state.result
    ? state.result.reason === "checkmate"
      ? "Checkmate"
      : state.result.reason === "stalemate"
        ? "Stalemate"
        : state.result.reason === "repetition"
          ? "Draw — threefold repetition"
          : state.result.reason === "fifty"
            ? "Draw — 50 moves without progress"
            : state.result.reason === "material"
              ? "Draw — no mating material"
              : state.result.reason === "resign"
                ? "Resigned"
                : "Game over"
    : null;

  return (
    <div
      className={size === "full" ? "mx-auto w-full max-w-[480px]" : "w-[250px] max-w-full"}
      data-testid="chess-board"
      data-flip={flip ? "1" : "0"}
    >
      <svg
        viewBox={`0 0 ${BOARD} ${BOARD}`}
        width={px}
        height={px}
        role="grid"
        aria-label="Chess board"
        className="h-auto w-full"
      >
        <rect x={PAD / 2} y={PAD / 2} width={BOARD - PAD} height={BOARD - PAD} rx={10} fill={FRAME} />

        {/* Coordinate labels — canonical names, painted on the viewer's side. */}
        {Array.from({ length: 8 }, (_, i) => {
          const file = flip ? 7 - i : i;
          const rank = flip ? i + 1 : 8 - i;
          return (
            <g key={`coords-${i}`} aria-hidden className="fill-white/55 text-[9px] font-bold">
              <text x={PAD + i * CELL + CELL / 2} y={BOARD - 5} textAnchor="middle">
                {"abcdefgh"[file]}
              </text>
              <text x={5} y={PAD + i * CELL + CELL / 2 + 3} textAnchor="middle">
                {rank}
              </text>
            </g>
          );
        })}

        {/* The 64 squares, in canonical order; the flip lives in paintOf alone. */}
        {Array.from({ length: CHESS_SQUARES }, (_, square) => {
          const file = square & 7;
          const row = square >> 3;
          const { x, y } = paintOf(square, flip);
          const light = (file + row) % 2 === 0;
          const isLast = lastMove !== null && (lastMove.from === square || lastMove.to === square);
          const isPending = pendingFrom === square || pendingTo === square;
          return (
            <g key={square} role="gridcell" aria-label={squareLabel(state.board, square)} data-square={square}>
              <rect x={x} y={y} width={CELL} height={CELL} fill={light ? LIGHT_SQUARE : DARK_SQUARE} />
              {(isLast || isPending) && (
                <rect
                  x={x}
                  y={y}
                  width={CELL}
                  height={CELL}
                  fill={isPending ? "#f6c453" : "#ffffff"}
                  opacity={isPending ? 0.4 : 0.22}
                  className={isPending ? undefined : "chess-last-move"}
                  data-testid={isPending ? "chess-pending" : "chess-last-move"}
                  data-square={square}
                />
              )}
              {/* A capture flashes once on the square it happened on — read
                  from the engine's own SAN, so the board never re-judges. */}
              {capturedOn === square && (
                <rect
                  x={x + 2}
                  y={y + 2}
                  width={CELL - 4}
                  height={CELL - 4}
                  rx={6}
                  fill="none"
                  stroke="#c0392b"
                  strokeWidth={4}
                  className="chess-capture-flash"
                  pointerEvents="none"
                  data-testid="chess-capture"
                />
              )}
              {selected === square && (
                <rect
                  x={x + 1.5}
                  y={y + 1.5}
                  width={CELL - 3}
                  height={CELL - 3}
                  fill="none"
                  stroke="#2f9e6e"
                  strokeWidth={3}
                  className="chess-selected-ring"
                  data-testid="chess-selected"
                />
              )}
              {/* The king in check is ringed: the CHECK badge says it, this
                  shows where. */}
              {checkedKing === square && (
                <circle
                  cx={x + CELL / 2}
                  cy={y + CELL / 2}
                  r={CELL / 2 - 2}
                  fill="none"
                  stroke="#c0392b"
                  strokeWidth={3}
                  className="chess-check-pulse"
                  pointerEvents="none"
                  data-testid="chess-checked-king"
                />
              )}
            </g>
          );
        })}

        {/* Pieces — the in-flight one is painted at its destination already. */}
        {state.board.map((piece, square) => {
          if (piece === 0) return null;
          if (square === pendingFrom) return null;
          const { x, y } = paintOf(square, flip);
          const seat = pieceColor(piece);
          const justMoved = lastMove !== null && lastMove.to === square && pendingTo !== square;
          return (
            <Piece
              key={square}
              piece={piece}
              x={x}
              y={y}
              testid="chess-piece"
              square={square}
              opacity={square === pendingTo ? 0.65 : 1}
              seatAttr={seat}
              className={justMoved ? "chess-piece-land" : undefined}
              from={justMoved ? paintOf(lastMove.from, flip) : null}
            />
          );
        })}
        {pending && pendingTo !== null && pendingFrom !== null && state.board[pendingFrom] !== 0 && (
          <Piece
            piece={pending.promotion ? promotionCode(pending.promotion, yourSeat ?? 0) : state.board[pendingFrom]}
            x={paintOf(pendingTo, flip).x}
            y={paintOf(pendingTo, flip).y}
            testid="chess-pending-piece"
            square={pendingTo}
            opacity={0.65}
            className="chess-pending-piece"
          />
        )}

        {/* Target dots — the engine's list, not the board's opinion. */}
        {state.board.map((piece, square) => {
          if (!targetSquares.has(square)) return null;
          const { x, y } = paintOf(square, flip);
          const capture = piece !== 0;
          return capture ? (
            <rect
              key={`t-${square}`}
              x={x + 2}
              y={y + 2}
              width={CELL - 4}
              height={CELL - 4}
              fill="none"
              stroke="#2f9e6e"
              strokeWidth={3.5}
              rx={6}
              className="chess-target-pop"
              pointerEvents="none"
              data-testid="chess-target"
              data-square={square}
            />
          ) : (
            <circle
              key={`t-${square}`}
              cx={x + CELL / 2}
              cy={y + CELL / 2}
              r={6}
              fill="#2f9e6e"
              opacity={0.85}
              className="chess-target-pop"
              pointerEvents="none"
              data-testid="chess-target"
              data-square={square}
            />
          );
        })}

        {/* The taps, LAST so they own the pointer. */}
        {Array.from({ length: CHESS_SQUARES }, (_, square) => {
          const { x, y } = paintOf(square, flip);
          const isTarget = targetSquares.has(square);
          const isSelectable = selectable.has(square);
          const live = playable && (isTarget || isSelectable);
          return (
            <g
              key={`tap-${square}`}
              role="button"
              aria-label={tapLabel(state.board, square, isTarget, isSelectable)}
              aria-disabled={live ? undefined : true}
              tabIndex={live ? 0 : -1}
              className={live ? "chess-tap-live group cursor-pointer focus:outline-none" : "outline-none"}
              onClick={live ? () => choose(square) : undefined}
              onKeyDown={
                live
                  ? (e) => {
                      if (e.key === "Enter" || e.key === " ") {
                        e.preventDefault();
                        choose(square);
                      }
                    }
                  : undefined
              }
              data-testid="chess-square"
              data-square={square}
              data-target={isTarget ? "1" : "0"}
              data-selectable={isSelectable ? "1" : "0"}
              data-playable={live ? "1" : "0"}
            >
              <rect
                x={x}
                y={y}
                width={CELL}
                height={CELL}
                className="fill-transparent stroke-transparent stroke-[3px] group-focus-visible:stroke-accent"
              />
            </g>
          );
        })}

        {check && (
          <g data-testid="chess-check" role="status">
            <rect x={BOARD / 2 - 34} y={PAD - 13} width={68} height={15} rx={7.5} fill="#c0392b" className="chess-check-pulse" />
            <text x={BOARD / 2} y={PAD - 2.5} textAnchor="middle" className="fill-white text-[9.5px] font-black tracking-wide">
              CHECK
            </text>
          </g>
        )}
      </svg>

      {/* The promotion picker: one square, four legal answers. */}
      {promotion && (
        <div
          className="chess-pop-in mt-2 flex items-center justify-center gap-1.5 rounded-xl border border-white/10 bg-black/40 p-2"
          data-testid="chess-promotion"
          role="group"
          aria-label="Choose a promotion piece"
        >
          {PROMOTIONS.map((option) => (
            <button
              key={option.letter}
              type="button"
              aria-label={`Promote to ${option.letter === "q" ? "queen" : option.letter === "r" ? "rook" : option.letter === "b" ? "bishop" : "knight"}`}
              className="grid h-10 w-10 place-items-center rounded-lg bg-white/10 text-[22px] leading-none text-white transition-colors hover:bg-white/25"
              onClick={() => {
                onMove?.({ from: promotion.from, to: promotion.to, promotion: option.letter as ChessMove["promotion"] });
                setUi((current) => ({ ...current, selected: null, promotion: null }));
              }}
              data-testid="chess-promotion-option"
              data-piece={option.letter}
            >
              <span aria-hidden>{(yourSeat === 0 ? OUTLINE : GLYPH)[option.type]}</span>
            </button>
          ))}
          <button
            type="button"
            onClick={() => setUi((current) => ({ ...current, promotion: null }))}
            className="ms-1 rounded-lg px-2 py-1 text-[11px] font-bold text-white/60 hover:text-white"
          >
            Cancel
          </button>
        </div>
      )}

      {/* Captured material: the one thing a board cannot say by itself. */}
      {players && players.length === 2 && (
        <div className="mt-1.5 flex items-center justify-between gap-2 text-[11px]" data-testid="chess-legend">
          {[...players]
            .sort((a, b) => a.seat - b.seat)
            .map((p) => {
              const name = userLabel({ name: p.name, displayName: p.displayName, username: p.username });
              const seat = p.seat === 0 || p.seat === 1 ? (p.seat as Seat) : 0;
              const toMove = p.seat === turnSeat && !state.result;
              const taken = capturedBy(seat);
              return (
                <span
                  key={p.userId}
                  className={`flex min-w-0 items-center gap-1 ${toMove ? "font-semibold text-ink" : "text-mist"}`}
                  aria-current={toMove ? "true" : undefined}
                >
                  <span aria-hidden className="text-[13px] leading-none text-ink/80">
                    {seat === 0 ? "♔" : "♚"}
                  </span>
                  <span className="truncate">{p.seat === yourSeat ? "You" : name}</span>
                  {taken.length > 0 && (
                    <span aria-label={`captured ${taken.length} pieces`} className="text-[10px] tracking-tight text-mist">
                      {taken.map((t) => GLYPH[t]).join("")}
                    </span>
                  )}
                  {(seat === 0 ? balance : -balance) > 0 && (
                    <span className="text-[10px] font-bold text-accent" aria-label="ahead on material">
                      +{seat === 0 ? balance : -balance}
                    </span>
                  )}
                </span>
              );
            })}
        </div>
      )}

      {verdict && (
        <p className="chess-pop-in mt-2 text-center text-[12px] font-bold text-ink" data-testid="chess-verdict" role="status">
          {verdict}
        </p>
      )}

      {/* The score sheet — room for it only on the full surface. */}
      {size === "full" && state.san.length > 0 && (
        <div
          className="mt-2 max-h-28 overflow-y-auto rounded-xl border border-white/10 bg-black/30 px-2.5 py-2 text-[11.5px] leading-relaxed text-white/75"
          data-testid="chess-moves"
          aria-label="Move list"
        >
          {Array.from({ length: Math.ceil(state.san.length / 2) }, (_, i) => (
            <span key={i} className="me-2 inline-block whitespace-nowrap">
              <span className="text-white/40">{i + 1}.</span> {state.san[i * 2]}
              {state.san[i * 2 + 1] ? ` ${state.san[i * 2 + 1]}` : ""}
            </span>
          ))}
        </div>
      )}
    </div>
  );
}

function otherSeatOf(seat: Seat): Seat {
  return seat === 0 ? 1 : 0;
}

function promotionCode(letter: NonNullable<ChessMove["promotion"]>, seat: Seat): number {
  const type = letter === "q" ? 5 : letter === "r" ? 4 : letter === "b" ? 3 : 2;
  return type + (seat === 0 ? 0 : 6);
}

function Piece({
  piece,
  x,
  y,
  testid,
  square,
  opacity = 1,
  seatAttr,
  className,
  from,
}: {
  piece: number;
  x: number;
  y: number;
  testid?: string;
  square?: number;
  opacity?: number;
  /** The owning seat, for tests and for anyone styling by side. */
  seatAttr?: Seat | null;
  className?: string;
  /**
   * Where this piece came from, when it just moved. The glyph is keyed by
   * square, so a move mounts a NEW element and there is nothing to transition —
   * instead the landing animation starts it at the old square's offset and
   * brings it here, which reads as the same slide without a piece identity the
   * engine would have to carry.
   */
  from?: { x: number; y: number } | null;
}) {
  const seat = pieceColor(piece);
  const white = seat === 0;
  return (
    <text
      x={x + CELL / 2}
      y={y + CELL / 2 + 1}
      textAnchor="middle"
      dominantBaseline="central"
      fontSize={CELL * 0.82}
      fill={white ? IVORY : INK}
      stroke={white ? INK : IVORY}
      strokeWidth={0.9}
      className={className}
      style={
        from
          ? ({ paintOrder: "stroke", ["--chess-dx" as string]: `${from.x - x}px`, ["--chess-dy" as string]: `${from.y - y}px` } as React.CSSProperties)
          : { paintOrder: "stroke" }
      }
      opacity={opacity}
      pointerEvents="none"
      aria-hidden
      data-testid={testid}
      data-square={square}
      data-piece={GLYPH[pieceType(piece)]}
      data-seat={seatAttr ?? seat}
    >
      {GLYPH[pieceType(piece)]}
    </text>
  );
}

/** The canonical aria sentence for a square — the same words, whichever way the board faces. */
function squareLabel(board: readonly number[], square: number): string {
  const piece = board[square];
  if (piece === 0) return `${squareName(square)}: empty`;
  const who = pieceColor(piece) === 0 ? "white" : "black";
  const what = ["", "pawn", "knight", "bishop", "rook", "queen", "king"][pieceType(piece)];
  return `${squareName(square)}: ${who} ${what}`;
}

function tapLabel(board: readonly number[], square: number, isTarget: boolean, isSelectable: boolean): string {
  if (isTarget) return `Move to ${squareName(square)}${board[square] !== 0 ? ", capturing" : ""}`;
  if (isSelectable) return `Select the piece on ${squareName(square)}`;
  return squareLabel(board, square);
}
