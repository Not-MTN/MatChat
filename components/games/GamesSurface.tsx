"use client";
import React, { useCallback, useState } from "react";
import { useTopbarHeight } from "@/components/use-topbar-height";
import { useOverlayBack } from "@/components/use-back-navigation";
import { ArrowBack, Spinner } from "@/components/chat/icons";
import { formatWhen, userLabel } from "@/lib/chat-format";
import { kindIcon, kindLabel } from "@/lib/games";
import { useGameHistory, useMyGames, type GameSummary } from "@/lib/games/client";
import { summaryStatus } from "./game-ui";
import { GameBoardSurface } from "./GameBoardSurface";

/**
 * Games — a mode of the main pane, like Music and like a chat: back returns to
 * the list instantly, and the sessions keep living (the realtime stream feeds
 * the same ["game"]/["games"] keys whether or not this pane is mounted).
 *
 * Two tabs, because the two lists answer different questions:
 *   • Playing — everything unfinished (your turn first, the server's order),
 *     which is the list that needs a glance, not a scroll. The lifetime record
 *     sits above it: one row of numbers, earned, never ranked — there is no
 *     leaderboard in this app and this strip is not the seed of one.
 *   • History — finished games, newest first, keyset-paged. A row is a memory:
 *     who, what, and how it ended.
 *
 * A row opens the board sheet (GameBoardSurface) rather than jumping into the
 * chat: the hub is for playing and glancing, and the sheet's "Open chat" is the
 * bridge when the conversation is what you actually wanted.
 */
type Tab = "playing" | "history";

export function GamesSurface({ onBack }: { onBack: () => void }) {
  const [tab, setTab] = useState<Tab>("playing");
  const [openGameId, setOpenGameId] = useState<string | null>(null);

  // Both lists stay mounted on their keys; the tabs only decide which query is
  // enabled, so switching back is instant (cache) instead of a refetch spin.
  const mine = useMyGames(true);
  const history = useGameHistory(tab === "history");

  const topbarRef = useTopbarHeight();

  // Back closes the board sheet instead of leaving the pane (the PlaylistSheet
  // precedent): hooks above the early return, as always.
  const closeBoard = useCallback(() => setOpenGameId(null), []);
  useOverlayBack(!!openGameId, closeBoard);

  if (openGameId) {
    return <GameBoardSurface gameId={openGameId} onBack={closeBoard} />;
  }

  const stats = mine.data?.stats;
  const rows = tab === "playing" ? (mine.data?.games ?? []) : historyPages(history.data);

  return (
    <div className="flex h-full min-h-0 flex-1 flex-col bg-canvas" data-games-surface="">
      <header
        ref={topbarRef}
        className="shrink-0 border-b border-line/60 bg-panel/70 px-3 pb-0 pt-2.5 backdrop-blur-2xl"
      >
        <div className="flex items-center gap-2">
          <button
            type="button"
            onClick={onBack}
            aria-label="Back"
            className="flex h-9 w-9 items-center justify-center rounded-full text-mist transition-all hover:bg-hover hover:text-ink active:scale-95"
          >
            <ArrowBack />
          </button>
          <div className="min-w-0 flex-1">
            <h1 className="flex items-center gap-2 text-[16px] font-bold leading-tight">
              <span className="bg-gradient-to-r from-accent to-[#a855f7] bg-clip-text text-transparent">
                Games
              </span>
            </h1>
            <p className="truncate text-[11px] text-fog">
              {stats && stats.played > 0
                ? `${stats.played} played · ${stats.wins}W ${stats.losses}L ${stats.draws}D`
                : "Challenge anyone from a chat"}
            </p>
          </div>
        </div>

        <div className="mt-2 flex gap-1" role="tablist" aria-label="Game lists">
          {(
            [
              ["playing", "Playing"],
              ["history", "History"],
            ] as [Tab, string][]
          ).map(([id, label]) => (
            <button
              key={id}
              type="button"
              role="tab"
              aria-selected={tab === id}
              onClick={() => setTab(id)}
              className={`rounded-t-lg px-3 py-1.5 text-[13px] font-semibold transition-colors ${
                tab === id
                  ? "border-b-2 border-accent text-ink"
                  : "border-b-2 border-transparent text-mist hover:text-ink"
              }`}
            >
              {label}
            </button>
          ))}
        </div>
      </header>

      <div className="min-h-0 flex-1 overflow-y-auto">
        {isLoadingFor(tab, mine.isPending, history.isPending) ? (
          <p className="flex items-center justify-center gap-1.5 py-10 text-[13px] text-mist">
            <Spinner className="h-3.5 w-3.5" /> loading…
          </p>
        ) : rows.length === 0 ? (
          <div className="flex flex-col items-center gap-1 px-6 py-12 text-center">
            <span aria-hidden className="text-[34px]">
              🎮
            </span>
            <p className="text-[14px] font-semibold text-ink">
              {tab === "playing" ? "Nothing in play" : "No finished games yet"}
            </p>
            <p className="max-w-[280px] text-[12.5px] text-mist">
              {tab === "playing"
                ? "Open a chat with someone and send a challenge from the attach menu — the game lives right there in the conversation."
                : "Games you finish will collect here, with the record they left behind."}
            </p>
          </div>
        ) : (
          <div className="flex flex-col py-1">
            {rows.map((s) => (
              <GameRow key={s.id} game={s} onOpen={() => setOpenGameId(s.id)} />
            ))}
            {tab === "history" && history.hasNextPage && (
              <button
                type="button"
                onClick={() => void history.fetchNextPage()}
                disabled={history.isFetchingNextPage}
                className="mx-auto my-2 rounded-lg px-3 py-1.5 text-[13px] font-semibold text-accent transition-colors hover:bg-black/5 disabled:opacity-50"
              >
                {history.isFetchingNextPage ? "Loading…" : "Load older"}
              </button>
            )}
          </div>
        )}
      </div>
    </div>
  );
}

function isLoadingFor(tab: Tab, minePending: boolean, historyPending: boolean): boolean {
  return tab === "playing" ? minePending : historyPending;
}

/** Flatten the infinite query's pages into the row list the tab renders. */
function historyPages(
  data: { pages: { games: GameSummary[] }[] } | undefined
): GameSummary[] {
  if (!data) return [];
  return data.pages.flatMap((page) => page.games);
}

function GameRow({ game, onOpen }: { game: GameSummary; onOpen: () => void }) {
  const opponent = game.opponent
    ? userLabel({
        name: game.opponent.name,
        displayName: game.opponent.displayName,
        username: game.opponent.username,
      })
    : "Unknown player";
  const status = summaryStatus(game);
  const hot = game.status === "active" && game.yourTurn;
  return (
    <button
      type="button"
      onClick={onOpen}
      className="flex w-full items-center gap-3 px-3 py-2.5 text-start transition-colors hover:bg-hover"
    >
      <span
        aria-hidden
        className="grid h-10 w-10 shrink-0 place-items-center rounded-full bg-inset text-[18px]"
      >
        {kindIcon(game.kind)}
      </span>
      <span className="min-w-0 flex-1">
        <span className="flex items-baseline gap-1.5">
          <span className="truncate text-[14px] font-semibold text-ink">{kindLabel(game.kind)}</span>
          <span className="truncate text-[12.5px] text-mist">vs {opponent}</span>
        </span>
        <span className={`block truncate text-[12px] ${hot ? "font-semibold text-accent" : "text-mist"}`}>
          {status}
          {game.status === "invited" && !game.invitedByYou ? " — tap to answer" : ""}
        </span>
      </span>
      <span className="shrink-0 text-[11px] tabular-nums text-mist">
        {formatWhen(game.updatedAt)}
      </span>
    </button>
  );
}
