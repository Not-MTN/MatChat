"use client";
import { useInfiniteQuery, useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { ApiError, apiErrorMessage } from "@/lib/chat-queries";
import type { MessageRow } from "@/lib/chat-format";
import type { GameStatus, Seat } from "@/lib/games/types";

/**
 * The games API, client side.
 *
 * ── ONE GAME, ONE KEY ───────────────────────────────────────────────────────
 * A card in the thread and a row in the hub are the SAME session, and both read
 * it through ["game", id] — so a move updates every surface showing it with one
 * cache write, and a realtime frame (which names the game and nothing else)
 * lands on exactly that key plus the ["games"] lists. The transcript is never
 * refetched for a move: the card message does not change, only the view does.
 *
 * ── WHY THE TYPES ARE DECLARED AGAIN HERE ───────────────────────────────────
 * PollView precedent: the server module (lib/games/queries.ts) owns the query
 * that BUILDS the shape; this file owns the shape as the wire delivers it. A
 * type-only import would couple the client bundle's types to a module that
 * imports the database handle, and the two copies are the contract's two ends —
 * they meet in the JSON, which is the only place they were ever promised to.
 * `Seat`/`GameStatus` come from lib/games/types.ts, which is isomorphic by
 * design (the constants and unions are client knowledge too).
 *
 * ── OPTIMISM ────────────────────────────────────────────────────────────────
 * Mutations write the server's answer straight into the cache (the poll-vote
 * pattern): the server already computed the next position, so refetching would
 * ask a question that was just answered. The board MAY render one step ahead
 * locally for instant feel, but the authoritative paint is the returned view —
 * a 409 (someone moved first) throws ApiError, and the frame that follows
 * refetches the truth.
 */

export type GamePlayerInfo = {
  userId: string;
  seat: number;
  name: string | null;
  displayName: string | null;
  username: string;
  image: string | null;
};

export type GameView = {
  id: string;
  kind: string;
  status: GameStatus;
  /** Engine-owned; opaque to everything but the board component. */
  state: Record<string, unknown>;
  moveCount: number;
  yourSeat: Seat | null;
  turnSeat: Seat | null;
  winnerSeat: Seat | null;
  createdBySeat: Seat | null;
  players: GamePlayerInfo[];
  chatId: string;
  challengeMessageId: string | null;
  rematchOf: string | null;
  rematchId: string | null;
  /** The computer's difficulty on a bot game; null on human games. */
  aiMode: string | null;
  /** The host's engine-validated settings (map/mode/rules); null when the kind has none. */
  config: Record<string, unknown> | null;
  expiresAt: string | null;
  startedAt: string | null;
  finishedAt: string | null;
  createdAt: string;
  updatedAt: string;
};

export type GameSummary = {
  id: string;
  kind: string;
  status: GameStatus;
  moveCount: number;
  yourTurn: boolean;
  invitedByYou: boolean;
  winnerSeat: Seat | null;
  chatId: string;
  /**
   * The seat the viewer is on this session — 0-3, not just 0/1: a party table
   * seats four, which is exactly why the summary also carries a count.
   */
  yourSeat: Seat;
  /** How many seats the session has: 2 for a duel, 4 for a party table. */
  playerCount: number;
  /** Whose turn it is, AS A SEAT. Null when nobody's (invite, finished). */
  turnSeat: Seat | null;
  /** The seat that created the session (the viewer's, on an invite they sent). */
  inviterSeat: Seat | null;
  /**
   * ONE other player, representative rather than exclusive: a four-seat table
   * has three opponents and a summary row names the first of them (the lowest
   * other seat, deterministic). `playerCount` is what says there are more.
   */
  opponent: (Omit<GamePlayerInfo, "seat"> & { seat: Seat }) | null;
  /** The computer's difficulty on a bot game; null on human games. */
  aiMode: string | null;
  /** The host's engine-validated settings; null when the kind has none. */
  config: Record<string, unknown> | null;
  expiresAt: string | null;
  createdAt: string;
  updatedAt: string;
  finishedAt: string | null;
};

export type GameStats = {
  played: number;
  wins: number;
  losses: number;
  draws: number;
};

export const gameKeys = {
  /** One session. The realtime frame invalidates this key by name. */
  game: (gameId: string) => ["game", gameId] as const,
  /** Prefix for every list — a frame invalidates mounted hub queries with it. */
  games: ["games"] as const,
  mine: (withStats: boolean) => ["games", "mine", withStats ? "1" : "0"] as const,
  /** The history's page cache (an infinite query owns its cursor internally). */
  history: ["games", "history"] as const,
};

async function getJson<T>(url: string, signal?: AbortSignal): Promise<T> {
  const res = await fetch(url, { signal, cache: "no-store" });
  const body = await res.json().catch(() => null);
  if (!res.ok) throw new ApiError(res.status, apiErrorMessage(res.status, body));
  return body as T;
}

async function postJson<T>(url: string, payload: unknown): Promise<T> {
  const res = await fetch(url, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(payload),
  });
  const body = await res.json().catch(() => null);
  if (!res.ok) throw new ApiError(res.status, apiErrorMessage(res.status, body));
  return body as T;
}

/* ── Reads ─────────────────────────────────────────────────────────────────── */

/** Late HTTP responses must never rewind an already-observed move. */
export function latestGameView(previous: GameView | undefined, incoming: GameView): GameView {
  if (!previous || previous.id !== incoming.id) return incoming;
  if (previous.moveCount > incoming.moveCount) return previous;
  if (previous.moveCount === incoming.moveCount && previous.updatedAt > incoming.updatedAt) return previous;
  return incoming;
}

/**
 * One session, live. staleTime mirrors the poll tally: the realtime frame says
 * when it changed, so a timer would only duplicate work the stream already does.
 */
export function useGame(gameId: string | null) {
  return useQuery({
    queryKey: gameKeys.game(gameId ?? ""),
    queryFn: ({ signal }) =>
      getJson<{ game: GameView }>(`/api/games/${encodeURIComponent(gameId!)}`, signal).then((r) => r.game),
    structuralSharing: (old, incoming) => latestGameView(old as GameView | undefined, incoming as GameView),
    enabled: !!gameId,
    staleTime: 30_000,
  });
}

/** The hub's live list (your-turn first) plus, optionally, the lifetime record. */
export function useMyGames(withStats = false) {
  return useQuery({
    queryKey: gameKeys.mine(withStats),
    queryFn: () =>
      getJson<{ games: GameSummary[]; stats?: GameStats }>(
        `/api/games?scope=mine${withStats ? "&stats=1" : ""}`
      ),
    staleTime: 30_000,
  });
}

/**
 * Terminal games, newest first, keyset-paged. An infinite query is safe HERE
 * (unlike the message thread, which deliberately stayed a flat cache) because
 * this key is fresh: nothing else reads ["games","history"], so the page shape
 * restructures nothing. `nextBefore` from the route is the only cursor.
 */
export function useGameHistory(enabled = true) {
  return useInfiniteQuery({
    queryKey: gameKeys.history,
    queryFn: ({ pageParam }) =>
      getJson<{ games: GameSummary[]; nextBefore?: string }>(
        `/api/games?scope=history&limit=25${
          pageParam ? `&before=${encodeURIComponent(pageParam)}` : ""
        }`
      ),
    initialPageParam: null as string | null,
    getNextPageParam: (last) => last.nextBefore ?? null,
    staleTime: 60_000,
    enabled,
  });
}

/* ── Writes ────────────────────────────────────────────────────────────────── */

type ChallengeResult = {
  ok: boolean;
  chatId: string;
  game: GameView;
  /** The card row as the sender sees it — the caller scrolls the thread to it. */
  message: MessageRow;
  existed: boolean;
};

/** Send (or replay, via clientKey) an invite. The card message rides along. */
export function useGameChallenge() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (fields: { opponentId?: string; opponentIds?: string[]; kind: string; aiMode?: string; config?: unknown; clientKey?: string }) =>
      postJson<ChallengeResult>(`/api/games`, fields),
    onSuccess: (result) => {
      queryClient.setQueryData(gameKeys.game(result.game.id), result.game);
      // The card is a NEW message and the chat's preview line changed; the hub
      // gained a row. All three lists are prefix-invalidated, mounted or not —
      // an unmounted list simply refetches when it next mounts.
      void queryClient.invalidateQueries({ queryKey: ["messages", result.chatId] });
      void queryClient.invalidateQueries({ queryKey: ["chats"] });
      void queryClient.invalidateQueries({ queryKey: gameKeys.games });
    },
  });
}

/** The shared success path for every in-place transition (respond/move/resign). */
function cacheTransition(
  queryClient: ReturnType<typeof useQueryClient>,
  game: GameView
): void {
  // One key, one value: every card and hub row showing this game repaints.
  queryClient.setQueryData<GameView>(gameKeys.game(game.id), (previous) => latestGameView(previous, game));
  void queryClient.invalidateQueries({ queryKey: gameKeys.games });
}

export function useGameRespond() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (fields: { gameId: string; action: "accept" | "decline" }) =>
      postJson<{ ok: boolean; game: GameView }>(
        `/api/games/${encodeURIComponent(fields.gameId)}/respond`,
        { action: fields.action }
      ),
    onSuccess: (result) => cacheTransition(queryClient, result.game),
  });
}

/**
 * Play a move. `move` is the raw engine descriptor (`{ cell: 4 }` for
 * tic-tac-toe) — the client stays kind-agnostic here and the engine's schema
 * (server side) is the only validator.
 */
export function useGameMove() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (fields: { gameId: string; move: unknown }) =>
      postJson<{ ok: boolean; game: GameView }>(
        `/api/games/${encodeURIComponent(fields.gameId)}/move`,
        fields.move
      ),
    onSuccess: (result) => cacheTransition(queryClient, result.game),
  });
}

export function useGameResign() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (gameId: string) =>
      postJson<{ ok: boolean; game: GameView }>(
        `/api/games/${encodeURIComponent(gameId)}/resign`,
        {}
      ),
    onSuccess: (result) => cacheTransition(queryClient, result.game),
  });
}

/** Propose a rematch: a NEW invite with seats swapped, plus the new card. */
export function useGameRematch() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (fields: { gameId: string; clientKey?: string }) =>
      postJson<ChallengeResult>(
        `/api/games/${encodeURIComponent(fields.gameId)}/rematch`,
        fields.clientKey ? { clientKey: fields.clientKey } : {}
      ),
    onSuccess: (result, variables) => {
      queryClient.setQueryData(gameKeys.game(result.game.id), result.game);
      // The SOURCE game changed too: it now carries rematchId, so its finished
      // card can say "Rematch sent" instead of offering the button again.
      void queryClient.invalidateQueries({ queryKey: gameKeys.game(variables.gameId) });
      void queryClient.invalidateQueries({ queryKey: ["messages", result.chatId] });
      void queryClient.invalidateQueries({ queryKey: ["chats"] });
      void queryClient.invalidateQueries({ queryKey: gameKeys.games });
    },
  });
}
