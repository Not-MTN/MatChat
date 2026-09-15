import { ticTacToe } from "./tictactoe";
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
 * Adding Connect 4 later is: one literal in GameKind (lib/games/types.ts), one
 * engine module, one line here, one board component. The verify harness (§50)
 * fails if a registered engine breaks the contract those four pieces assume.
 */
export const ENGINES: Record<GameKind, AnyGameEngine> = {
  tictactoe: ticTacToe,
};

/** Every kind this deployment can play — the zod enum source for the API. */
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
