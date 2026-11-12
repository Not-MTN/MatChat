"use client";
import { Trans as PersianText, useT as usePersianText } from "@/lib/i18n";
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
 * SVG, no images, and no rules of its own.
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
 * ── VECTOR PIECES, NOT FONT GLYPHS ──────────────────────────────────────────
 * The pieces used to be the Unicode chess characters (♟♞♝♜♛♚) in a <text> node,
 * with an SVG `fill` doing the colour work. On platforms whose font fallback
 * hands those code points to the EMOJI face — most phones — the character
 * paints its own colour and the fill is ignored, so both armies came out the
 * same dark grey and "whose piece is this" had to be guessed from position.
 * (Even where the fill did win, the stroke weight was the font's, not ours.)
 * So each piece is now a self-contained Staunton silhouette: ONE path set for
 * all six types, and the same geometry for both sides, so a piece's SHAPE says
 * what it is and its FILL says whose it is — ivory with a dark edge, or
 * near-black with a light one. Nothing here can render differently by
 * device, because nothing here asks a font for help.
 *
 * ── SHAPE AND WEIGHT, NOT COLOUR ALONE ──────────────────────────────────────
 * The two sides differ in luminance by ~13:1, so the board stays legible to a
 * colourblind player, on an incoming bubble, on the outgoing teal gradient and
 * in day mode — the squares carry their own wood palette (the pool table's
 * precedent) instead of borrowing a palette from whichever surface happens to
 * be behind them.
 *
 * ── NO RULES HERE ───────────────────────────────────────────────────────────
 * `playable` comes from the server's view; which squares light up comes from
 * `chessLegalMoves` — the SAME module the server judges with. A dot on a square
 * is the engine's opinion, never the board's guess, so the two can never
 * disagree about what was legal when the server answers.
 */

const CELL = 40;
const PAD = 16; // room for the frame around the grid
const BOARD = PAD * 2 + 8 * CELL;

const LIGHT_SQUARE = "#e9d9b8";
const DARK_SQUARE = "#96704a";
const FRAME_TOP = "#4a3624";
const FRAME_BOTTOM = "#2c1f13";
const IVORY = "#f8f3e3";
const INK = "#241b12";
/** Coordinate labels, painted into the corner of the square that holds them. */
const COORD_ON_LIGHT = "#8a6842";
const COORD_ON_DARK = "#f0e2c4";
const ACCENT = "#10B981";

/**
 * The six Staunton silhouettes, each a single closed path in a 100×100 design
 * box (y down, base at ~92). One set for both sides — the seat is carried by
 * the fill, never by a second shape, so a white pawn and a black pawn are the
 * SAME drawing in two inks.
 */
const PIECE_PATH = {
  pawn:
    "M50,10 C57.2,10 63,15.8 63,23 C63,27.2 60.9,30.9 57.7,33.2 " +
    "C60.3,35.3 62,38.4 62,41.8 C62,44.6 61,47.2 59.3,49.4 " +
    "C66.5,56 70.5,66.5 70.5,79 L70.5,83 C70.5,88.8 65.8,93 60,93 " +
    "L40,93 C34.2,93 29.5,88.8 29.5,83 L29.5,79 " +
    "C29.5,66.5 33.5,56 40.7,49.4 C39,47.2 38,44.6 38,41.8 " +
    "C38,38.4 39.7,35.3 42.3,33.2 C39.1,30.9 37,27.2 37,23 " +
    "C37,15.8 42.8,10 50,10 Z",
  knight:
    "M40,7 C48,8 55,12 58.5,18 C62,25 65,33 67,42 C70,53 72.5,64 74,76 " +
    "L76,83 C77,87.5 74,91.5 69.5,91.5 L30.5,91.5 C26,91.5 23,87.5 24,83 L25.5,74 " +
    "C26.5,66 28,60 31.5,54.5 C27,52.5 23.5,49 21,44.5 C18,39.5 16.5,35 17.5,31.5 " +
    "C18.5,27.5 21,25.5 24.5,24.5 C29,23 33.5,20.5 36.5,16.5 C38,13 39,9.5 40,7 Z",
  bishop:
    "M50,12 C53.8,12 56.8,15 56.8,18.8 C56.8,21 55.9,23 54.5,24.5 " +
    "C60.5,31.5 63.5,40 63.5,48 C63.5,51 62.4,53.6 60.7,55.6 " +
    "C67.5,61.5 70.5,70 70.5,80.5 L70.5,84 C70.5,88.9 66.6,92 62,92 " +
    "L38,92 C33.4,92 29.5,88.9 29.5,84 L29.5,80.5 " +
    "C29.5,70 32.5,61.5 39.3,55.6 C37.6,53.6 36.5,51 36.5,48 " +
    "C36.5,40 39.5,31.5 45.5,24.5 C44.1,23 43.2,21 43.2,18.8 " +
    "C43.2,15 46.2,12 50,12 Z",
  rook:
    "M26,12 L37,12 L37,19 L44,19 L44,12 L56,12 L56,19 L63,19 L63,12 L74,12 " +
    "L74,46 C74,50 75,52 77,55 L78,60 L78,86 C78,89 76,91 73,91 " +
    "L27,91 C24,91 22,89 22,86 L22,60 L23,55 C25,52 26,50 26,46 Z",
  queen:
    "M50,9 L58,31 L65,14 L72,31 L80,24 L70,48 C74,56 76,68 76,80 " +
    "L76,84 C76,88.9 72.1,92 67.5,92 L32.5,92 C27.9,92 24,88.9 24,84 " +
    "L24,80 C24,68 26,56 30,48 L20,24 L28,31 L35,14 L42,31 Z",
  king:
    "M28,48 C24,36 26,26 34,23 C42,20 58,20 66,23 C74,26 76,36 72,48 " +
    "C76,56 78,68 78,80 L78,84 C78,88.9 74.1,92 69.5,92 L30.5,92 " +
    "C25.9,92 22,88.9 22,84 L22,80 C22,68 24,56 28,48 Z",
} as const;

/** Filled sub-paths that sit ON TOP of the silhouette (cross, crown pearls). */
const PIECE_OVERLAY: Partial<Record<PieceName, string>> = {
  queen:
    "M46.6,9 a3.4,3.4 0 1,0 6.8,0 a3.4,3.4 0 1,0 -6.8,0 Z " +
    "M61.6,14 a3.4,3.4 0 1,0 6.8,0 a3.4,3.4 0 1,0 -6.8,0 Z " +
    "M76.6,24 a3.4,3.4 0 1,0 6.8,0 a3.4,3.4 0 1,0 -6.8,0 Z " +
    "M31.6,14 a3.4,3.4 0 1,0 6.8,0 a3.4,3.4 0 1,0 -6.8,0 Z " +
    "M16.6,24 a3.4,3.4 0 1,0 6.8,0 a3.4,3.4 0 1,0 -6.8,0 Z",
  king:
    "M50,4 C52.2,4 54,5.8 54,8 L54,26 L46,26 L46,8 C46,5.8 47.8,4 50,4 Z " +
    "M40,11 L60,11 L60,17 L40,17 Z",
} as const;

/** Stroke-only character: the knight's eye and mane, the bishop's slit, … */
const PIECE_DETAIL: Partial<Record<PieceName, string>> = {
  knight:
    "M32.5,30.5 C34,32 36,32 37.5,30.5 M20,36.5 C21.5,37.5 23,37 24,35.5 " +
    "M48,15 C50,25 52,35 56.5,43.5 M25,25 C27,28 30,30 33.5,31",
  bishop: "M55.5,27 L44.5,47 M38,54.5 L62,54.5",
  rook: "M27,33 L73,33 M25,60 L75,60",
  queen: "M29,52 L71,52",
  king: "M36,26 C38,34 40,38 42,44 M64,26 C62,34 60,38 58,44 M30,48 L70,48",
} as const;

type PieceName = keyof typeof PIECE_PATH;

/** The design name of a piece code — `data-piece`, and the key into the paths. */
const PIECE_NAMES: Record<number, PieceName> = {
  1: "pawn",
  2: "knight",
  3: "bishop",
  4: "rook",
  5: "queen",
  6: "king",
};
const NAME_OF = (type: number): PieceName => PIECE_NAMES[type] ?? "pawn";
const NAME_FOR_PICKER = (letter: string): PieceName =>
  letter === "q" ? "queen" : letter === "r" ? "rook" : letter === "b" ? "bishop" : "knight";
const LABEL_FOR_PICKER = (letter: string) =>
  letter === "q" ? "queen" : letter === "r" ? "rook" : letter === "b" ? "bishop" : "knight";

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
  const translateStaticLabel = usePersianText();
  const px = size === "full" ? 480 : 250;
  /**
   * The viewer's seat tips the board (seat 1 sees rank 1 at the bottom), and
   * the flip control — full surface only — lets either side turn it back. The
   * flip still lives in `paintOf` alone; this is just which way it points.
   */
  const [flipped, setFlipped] = React.useState(yourSeat === 1);
  const flip = flipped;
  /** The score sheet follows the last move (see the effect below). */
  const movesRef = React.useRef<HTMLOListElement | null>(null);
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
    hover: number | null;
  }>({ plies: state.moves.length, selected: null, promotion: null, hover: null });
  if (ui.plies !== state.moves.length) {
    setUi({ plies: state.moves.length, selected: null, promotion: null, hover: null });
  }
  const selected = ui.selected;
  const promotion = ui.promotion;
  const hover = ui.hover;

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
  /**
   * The score sheet follows the last move: when a ply lands — a reply from the
   * other phone, the answer to your own — the list scrolls to the bottom, where
   * the eye already is. A new game starts at the top; a shorter list (never,
   * but a refetch) settles at whatever its end is.
   */
  React.useEffect(() => {
    const el = movesRef.current;
    if (el) el.scrollTop = el.scrollHeight;
  }, [state.san.length]);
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
      setUi((current) => ({ ...current, selected: null, promotion: null, hover: null }));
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

  /** The canonical square under a painted edge position — for the corner labels. */
  const rankLabelAt = (square: number) => {
    if ((square & 7) !== (flip ? 7 : 0)) return null;
    return String(8 - (square >> 3));
  };
  const fileLabelAt = (square: number) => {
    if ((square >> 3) !== (flip ? 0 : 7)) return null;
    return "abcdefgh"[square & 7];
  };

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
        aria-label={translateStaticLabel("Chess board")}
        className="h-auto w-full select-none"
      >
        <defs>
          <linearGradient id="chess-frame" x1="0" y1="0" x2="0" y2="1">
            <stop offset="0" stopColor={FRAME_TOP} />
            <stop offset="1" stopColor={FRAME_BOTTOM} />
          </linearGradient>
        </defs>
        <rect x={PAD / 2} y={PAD / 2} width={BOARD - PAD} height={BOARD - PAD} rx={10} fill="url(#chess-frame)" />
        {/* A hairline between frame and felt keeps the grid from sinking into it. */}
        <rect x={PAD - 1.5} y={PAD - 1.5} width={BOARD - 2 * PAD + 3} height={BOARD - 2 * PAD + 3} rx={3} fill="none" stroke="#00000038" strokeWidth={1.5} pointerEvents="none" />

        {/* The 64 squares, in canonical order; the flip lives in paintOf alone.
            Coordinate labels ride in the corner of the square that holds them,
            painted AFTER the fill (the first rect of the cell is the square),
            in the square's own contrast — a fact about the square, so it
            belongs to the cell and turns with it. */}
        {Array.from({ length: CHESS_SQUARES }, (_, square) => {
          const file = square & 7;
          const row = square >> 3;
          const { x, y } = paintOf(square, flip);
          const light = (file + row) % 2 === 0;
          const isLast = lastMove !== null && (lastMove.from === square || lastMove.to === square);
          const isPending = pendingFrom === square || pendingTo === square;
          const rankLabel = rankLabelAt(square);
          const fileLabel = fileLabelAt(square);
          const coordColor = light ? COORD_ON_LIGHT : COORD_ON_DARK;
          return (
            <g key={square} role="gridcell" aria-label={squareLabel(state.board, square)} data-square={square}>
              <rect x={x} y={y} width={CELL} height={CELL} fill={light ? LIGHT_SQUARE : DARK_SQUARE} />
              {rankLabel !== null && (
                <text x={x + 4.5} y={y + 10.5} aria-hidden className="pointer-events-none" fill={coordColor} fontSize={9} fontWeight={700}>
                  {rankLabel}
                </text>
              )}
              {fileLabel !== null && (
                <text x={x + CELL - 4.5} y={y + CELL - 4} textAnchor="end" aria-hidden className="pointer-events-none" fill={coordColor} fontSize={9} fontWeight={700}>
                  {fileLabel}
                </text>
              )}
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
                  stroke={ACCENT}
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
          const seat = pieceColor(piece) ?? 0;
          const justMoved = lastMove !== null && lastMove.to === square && pendingTo !== square;
          const hot = playable && hover === square && selectable.has(square);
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
              hovered={hot}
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
              stroke={ACCENT}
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
              fill={ACCENT}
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
              onMouseEnter={live ? () => setUi((current) => (current.hover === square ? current : { ...current, hover: square })) : undefined}
              onMouseLeave={() => setUi((current) => (current.hover === square ? { ...current, hover: null } : current))}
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
                fill="transparent"
                stroke="transparent"
                strokeWidth={3}
                className="group-focus-visible:stroke-accent"
              />
            </g>
          );
        })}

        {check && (
          <g data-testid="chess-check" role="status">
            <rect x={BOARD / 2 - 34} y={PAD - 13} width={68} height={15} rx={7.5} fill="#c0392b" className="chess-check-pulse" />
            <text
              x={BOARD / 2}
              y={PAD - 2.5}
              textAnchor="middle"
              fill="#ffffff"
              fontSize={9.5}
              fontWeight={900}
              letterSpacing="0.08em"
            >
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
          aria-label={translateStaticLabel("Choose a promotion piece")}
        >
          {PROMOTIONS.map((option) => (
            <button
              key={option.letter}
              type="button"
              aria-label={`Promote to ${LABEL_FOR_PICKER(option.letter)}`}
              className="flex h-12 w-11 flex-col items-center justify-center gap-0.5 rounded-lg bg-white/10 transition-colors hover:bg-white/25"
              onClick={() => {
                onMove?.({ from: promotion.from, to: promotion.to, promotion: option.letter as ChessMove["promotion"] });
                setUi((current) => ({ ...current, selected: null, promotion: null, hover: null }));
              }}
              data-testid="chess-promotion-option"
              data-piece={option.letter}
            >
              <MiniPiece name={NAME_FOR_PICKER(option.letter)} seat={(yourSeat ?? 0) as Seat} px={26} />
              <span className="text-[9px] font-bold uppercase tracking-wide text-white/70">
                {LABEL_FOR_PICKER(option.letter)}
              </span>
            </button>
          ))}
          <button
            type="button"
            onClick={() => setUi((current) => ({ ...current, promotion: null }))}
            className="ms-1 rounded-lg px-2 py-1 text-[11px] font-bold text-white/60 hover:text-white"
          >
            <PersianText text={"Cancel"} />
          </button>
        </div>
      )}

      {/* Captured material: the one thing a board cannot say by itself. */}
      {players && players.length === 2 && (
        <div className="mt-2 flex items-center justify-between gap-2" data-testid="chess-legend">
          {[...players]
            .sort((a, b) => a.seat - b.seat)
            .map((p) => {
              const name = userLabel({ name: p.name, displayName: p.displayName, username: p.username });
              const seat = p.seat === 0 || p.seat === 1 ? (p.seat as Seat) : 0;
              const toMove = p.seat === turnSeat && !state.result;
              const taken = capturedBy(seat);
              const ahead = seat === 0 ? balance : -balance;
              return (
                <span
                  key={p.userId}
                  className={`flex min-w-0 items-center gap-1.5 rounded-full border py-1 ps-1.5 pe-2.5 text-[11px] transition-colors ${
                    toMove
                      ? "border-accent/50 bg-accent/10 font-semibold text-ink"
                      : "border-white/10 bg-black/25 text-mist"
                  }`}
                  aria-current={toMove ? "true" : undefined}
                >
                  <MiniPiece name="king" seat={seat} px={15} />
                  <span className="truncate">{p.seat === yourSeat ? "You" : name}</span>
                  {taken.length > 0 && (
                    <span aria-label={`captured ${taken.length} pieces`} className="flex items-center">
                      {taken.slice(0, 5).map((t, i) => (
                        <MiniPiece key={`${t}-${i}`} name={NAME_OF(t)} seat={otherSeatOf(seat)} px={11} className="-ms-0.5" />
                      ))}
                      {taken.length > 5 && <span className="text-[9px] font-bold text-mist">+{taken.length - 5}</span>}
                    </span>
                  )}
                  {ahead > 0 && (
                    <span className="text-[10px] font-bold text-accent" aria-label={translateStaticLabel("ahead on material")}>
                      +{ahead}
                    </span>
                  )}
                </span>
              );
            })}
        </div>
      )}

      {verdict && (
        <p className="chess-pop-in mx-auto mt-2 w-fit rounded-full border border-white/10 bg-black/30 px-3 py-1 text-center text-[12px] font-bold text-ink" data-testid="chess-verdict" role="status">
          {verdict}
        </p>
      )}

      {/* The score sheet — room for it only on the full surface. */}
      {size === "full" && (
        <div className="mt-2 flex items-center justify-between px-0.5">
          <h2 className="text-[11px] font-bold uppercase tracking-wider text-mist" aria-hidden>
            <PersianText text={"Moves"} />
          </h2>
          <button
            type="button"
            onClick={() => setFlipped((f) => !f)}
            aria-label={translateStaticLabel("Flip board")}
            title={translateStaticLabel("Flip board")}
            className="flex h-7 w-7 items-center justify-center rounded-md text-white/50 transition-colors hover:bg-white/10 hover:text-white"
          >
            <svg viewBox="0 0 24 24" width="14" height="14" fill="none" stroke="currentColor" strokeWidth="2.4" strokeLinecap="round" strokeLinejoin="round" aria-hidden>
              <path d="M3 12a9 9 0 0 1 15.5-6.2L21 8" />
              <path d="M21 3v5h-5" />
              <path d="M21 12a9 9 0 0 1-15.5 6.2L3 16" />
              <path d="M3 21v-5h5" />
            </svg>
          </button>
        </div>
      )}
      {size === "full" && state.san.length > 0 && (
        <ol
          ref={movesRef}
          className="chess-moves-scroll mt-1 max-h-28 space-y-0.5 overflow-y-auto rounded-xl border border-white/10 bg-black/30 px-2.5 py-2"
          data-testid="chess-moves"
          aria-label={translateStaticLabel("Move list")}
        >
          {Array.from({ length: Math.ceil(state.san.length / 2) }, (_, i) => (
            <li key={i} className="grid grid-cols-[2rem_1fr_1fr] items-center gap-x-1 text-[11.5px] leading-relaxed">
              <span className="font-bold text-white/40">{i + 1}.{" "}</span>
              <span className={i * 2 === state.san.length - 1 ? "font-bold text-white" : "text-white/80"}>{state.san[i * 2]}</span>
              {state.san[i * 2 + 1] ? (
                <span className={i * 2 + 1 === state.san.length - 1 ? "font-bold text-white" : "text-white/80"}>{" "}{state.san[i * 2 + 1]}</span>
              ) : (
                <span aria-hidden>{" "}</span>
              )}
            </li>
          ))}
        </ol>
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

/**
 * One piece, one seat, one square. The outer group carries identity (testid,
 * side, type) and any MOTION — the landing slide animates ITS transform, in
 * board units, while placement and hover scaling live on the inner groups, so
 * the three transform concerns can never cancel each other.
 */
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
  hovered = false,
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
  /** Lift: the piece is yours and under the cursor — it says "tap me". */
  hovered?: boolean;
}) {
  const seat = pieceColor(piece) ?? seatAttr ?? 0;
  const white = seat === 0;
  const fill = white ? IVORY : INK;
  const edge = white ? INK : IVORY;
  const type = NAME_OF(pieceType(piece));
  const s = CELL * 0.86;
  const off = (CELL - s) / 2;
  // Hover lifts from the base centre so the foot stays planted.
  const cx = x + CELL / 2;
  const base = y + CELL - 2.5;
  const lift = hovered ? 1.07 : 1;
  return (
    <g
      className={className}
      style={
        from
          ? ({ ["--chess-dx" as string]: `${from.x - x}px`, ["--chess-dy" as string]: `${from.y - y}px` } as React.CSSProperties)
          : undefined
      }
      opacity={opacity}
      pointerEvents="none"
      aria-hidden
      data-testid={testid}
      data-square={square}
      data-piece={type}
      data-seat={seatAttr ?? seat}
    >
      {/* The hover lift scales from the base centre; it lives on its own group
          (with its own transition, always defined so the lift eases back down
          as well as up) so the landing animation on the parent can never
          compose with it into a jump. */}
      <g transform={`translate(${cx} ${base}) scale(${lift}) translate(${-cx} ${-base})`} className="chess-piece-hoverable">
        <g transform={`translate(${x + off} ${y + off}) scale(${s / 100})`}>
          <path d={PIECE_PATH[type]} fill={fill} stroke={edge} strokeWidth={3.4} strokeLinejoin="round" style={{ paintOrder: "stroke" }} />
          {PIECE_OVERLAY[type] !== undefined && (
            <path d={PIECE_OVERLAY[type]} fill={fill} stroke={edge} strokeWidth={2.6} strokeLinejoin="round" style={{ paintOrder: "stroke" }} />
          )}
          {PIECE_DETAIL[type] !== undefined && (
            <path d={PIECE_DETAIL[type]} fill="none" stroke={edge} strokeWidth={2.2} strokeLinecap="round" opacity={0.9} />
          )}
        </g>
      </g>
    </g>
  );
}

/**
 * A piece at chrome scale — the promotion picker, the captured rows, the
 * legend. Same geometry and same inks as the board, so the legend's "captured
 * a knight" is literally the knight, in the colour it was.
 */
function MiniPiece({
  name,
  seat,
  px,
  className,
}: {
  name: PieceName;
  seat: Seat;
  px: number;
  className?: string;
}) {
  const white = seat === 0;
  const fill = white ? IVORY : INK;
  const edge = white ? INK : IVORY;
  return (
    <svg viewBox="0 0 100 100" width={px} height={px} aria-hidden className={className}>
      <path d={PIECE_PATH[name]} fill={fill} stroke={edge} strokeWidth={3.4} strokeLinejoin="round" style={{ paintOrder: "stroke" }} />
      {PIECE_OVERLAY[name] !== undefined && (
        <path d={PIECE_OVERLAY[name]} fill={fill} stroke={edge} strokeWidth={2.6} strokeLinejoin="round" style={{ paintOrder: "stroke" }} />
      )}
      {PIECE_DETAIL[name] !== undefined && (
        <path d={PIECE_DETAIL[name]} fill="none" stroke={edge} strokeWidth={2.2} strokeLinecap="round" opacity={0.9} />
      )}
    </svg>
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
