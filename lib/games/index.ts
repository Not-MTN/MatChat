import { chess } from "./chess";
import { connect4 } from "./connect4";
import { eightBall } from "./eightball";
import { ticTacToe } from "./tictactoe";
import { hokm, hokm2 } from "./hokm";
import { uno, uno2 } from "./uno";
import { backgammon } from "./backgammon";
import { estates } from "./estates/engine";
import type { AnyGameEngine, GameKind } from "./types";

/**
 * The registry: every game MatChat knows, in one object.
 *
 * This is the ONLY place a new kind is announced to the server. Routes resolve
 * `games.kind` through `engineFor` and then speak exclusively to the
 * `AnyGameEngine` interface — which is the mechanical meaning of "adding a game
 * must not touch infrastructure": the route files, the schema, the realtime
 * plumbing and the card never mention a kind by name.
 *
 * Connect 4 proved the claim: it arrived as one literal in GameKind, one engine
 * module (lib/games/connect4.ts), one line here, one board component — and zero
 * changes to any route, query, table, migration, realtime frame or card.
 * 8-Ball Pool (Phase 7+) arrived the same way: physics in lib/games/pool/, the
 * engine in lib/games/eightball.ts, and this line.
 *
 * Hokm is the one module holding TWO engines: the four-player partnership game
 * and its two-player variant share the deck, the trick rules and the kot
 * scoring, so they are one file and two registry lines — still zero changes to
 * any route, table or frame, because the queries layer asks the engine how many
 * seats it fills (`seats`) and how to redact a state (`redact`) instead of
 * naming a kind.
 *
 * UNO arrived the same way, one game later: the 108-card deck, the matching,
 * the effects and the scoring live in lib/games/uno.ts, and the classic
 * four-player table and the two-player duel are two lines here.
 *
 * Backgammon is the eighth kind and the first one that ROLLS: the dice come
 * out of the same stored seed the dealt games use, so a game whose moves are
 * all recorded replays byte for byte even though nobody can predict it twice.
 *
 * MatChat Estates is the tenth — the first whose table the HOST sizes (2–8
 * seats through `seats: {min,max}`) and the first to register before its
 * board exists: full server truth, menu-hidden until the Estates board ships,
 * which is what `uiPlayable: false` on the engine records. One line here,
 * again zero changes to any route, query, table, migration, frame or card.
 */
export const ENGINES: Record<GameKind, AnyGameEngine> = {
  tictactoe: ticTacToe,
  connect4,
  eightball: eightBall,
  hokm,
  hokm2,
  chess,
  uno,
  uno2,
  backgammon,
  estates,
};

/**
 * The order kinds are OFFERED in (the challenge picker), which is independent
 * of the object's own key order — presentation, not identity. `engineFor`
 * below reads the object, so a reorder here changes a menu and nothing else.
 */
export const GAME_KINDS = Object.keys(ENGINES) as GameKind[];

/**
 * Resolve a kind as stored in the database or claimed by a request. Unknown
 * kinds answer null and the ROUTE decides what that means (400 on input, a
 * refused view on a row that outlived its engine) — a registry that throws
 * would turn one retired game into a 500 on someone's history page.
 */
export function engineFor(kind: string): AnyGameEngine | null {
  return Object.prototype.hasOwnProperty.call(ENGINES, kind)
    ? ENGINES[kind as GameKind]
    : null;
}

/** Display helpers for surfaces that hold a kind string and nothing else. */
export function kindLabel(kind: string): string {
  return engineFor(kind)?.label ?? "Game";
}

export function kindIcon(kind: string): string {
  return engineFor(kind)?.icon ?? "🎮";
}

export * from "./types";
