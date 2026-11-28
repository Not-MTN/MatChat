"use client";
import { Trans as PersianText, useT as usePersianText } from "@/lib/i18n";
import React, { useCallback, useState } from "react";
import { useTopbarHeight } from "@/components/use-topbar-height";
import { useOverlayBack } from "@/components/use-back-navigation";
import { ArrowBack } from "@/components/chat/icons";
import { formatWhen } from "@/lib/chat-format";
import { GAME_KINDS, kindIcon, kindLabel } from "@/lib/games";
import { useGameHistory, useMyGames, type GameSummary } from "@/lib/games/client";
import { summaryStatus, summaryVersus } from "./game-ui";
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
type Tab = "playing" | "history" | "trophies";

export function GamesSurface({
  onBack,
  onStartChat,
}: {
  onBack: () => void;
  /**
   * The shell's own "new chat" modal. The empty state's action has to lead
   * somewhere a person can actually get a game going — a challenge needs a
   * direct chat — and that modal is the shell's, not this pane's (the pane is
   * a mode of the main pane, it does not own the app's overlays).
   */
  onStartChat?: () => void;
}) {
  const translateStaticLabel = usePersianText();
  const [tab, setTab] = useState<Tab>("playing");
  const [openGameId, setOpenGameId] = useState<string | null>(null);

  // Both lists stay mounted on their keys; the tabs only decide which query is
  // enabled, so switching back is instant (cache) instead of a refetch spin.
  const mine = useMyGames(true);
  const history = useGameHistory(tab === "history");
  const [trophyData, setTrophyData] = useState<{
    me: {
      played: number;
      wins: number;
      losses: number;
      draws: number;
      winRate: number;
      eloRating: number;
      tier: string;
      byGame: { kind: string; title: string; played: number; wins: number; losses: number; draws: number }[];
    };
    standings: {
      userId: string;
      username: string;
      name: string | null;
      displayName: string | null;
      image: string | null;
      isSelf: boolean;
      stats: { eloRating: number; tier: string; played: number; wins: number; losses: number; draws: number };
    }[];
  } | null>(null);
  const [trophyLoading, setTrophyLoading] = useState(false);

  const loadTrophies = useCallback(async () => {
    setTrophyLoading(true);
    try {
      const res = await fetch("/api/games/leaderboard", { cache: "no-store" });
      if (res.ok) {
        setTrophyData(await res.json());
      }
    } finally {
      setTrophyLoading(false);
    }
  }, []);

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
  const loading = tab === "trophies" ? trophyLoading : isLoadingFor(tab, mine.isPending, history.isPending);
  const errored = tab === "trophies" ? false : failedFor(tab, mine.isError, history.isError);

  return (
    <div className="flex h-full min-h-0 flex-1 flex-col bg-canvas" data-games-surface="">
      <header
        ref={topbarRef}
        className="shrink-0 border-b border-line/60 bg-panel/70 px-3 pb-0 pt-2.5 backdrop-blur-sm"
      >
        <div className="flex items-center gap-2">
          <button
            type="button"
            onClick={onBack}
            aria-label={translateStaticLabel("Back")}
            className="flex h-9 w-9 items-center justify-center rounded-full text-mist transition-colors hover:bg-hover hover:text-ink active:scale-95"
          >
            <ArrowBack />
          </button>
          <div className="min-w-0 flex-1">
            <h1 className="flex items-center gap-2 text-[16px] font-bold leading-tight">
              <span className="bg-gradient-to-r from-accent to-brand-violet bg-clip-text text-transparent">
                <PersianText text={"Games"} />
              </span>
            </h1>
            <p className="truncate text-[11px] text-fog">
              {stats && stats.played > 0
                ? `${stats.played} played · ${stats.wins}W ${stats.losses}L ${stats.draws}D`
                : "Challenge anyone from a chat"}
            </p>
          </div>
        </div>

        <div className="mt-2 flex gap-1" role="tablist" aria-label={translateStaticLabel("Game lists")}>
          {(
            [
              ["playing", "Playing"],
              ["history", "History"],
              ["trophies", "Trophies"],
            ] as [Tab, string][]
          ).map(([id, label]) => (
            <button
              key={id}
              type="button"
              role="tab"
              aria-selected={tab === id}
              onClick={() => {
                setTab(id);
                if (id === "trophies" && !trophyData && !trophyLoading) {
                  void loadTrophies();
                }
              }}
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
        {/* An error is NOT an empty list. Showing "Nothing in play" for a
            network failure tells someone their games are gone when the truth
            is that a request did not come back — so the failed list says so
            and offers the retry, the way the board sheet already does. */}
        {errored ? (
          <div className="mx-4 mt-4 rounded-lg border border-line bg-panel px-4 py-3 text-center">
            <p className="text-[13px] text-ink"><PersianText text={"Couldn't load your games."} /></p>
            <button
              type="button"
              onClick={() => void (tab === "playing" ? mine.refetch() : history.refetch())}
              className="mt-1 text-[13px] font-semibold text-accent hover:underline"
            >
              <PersianText text={"Try again"} />
            </button>
          </div>
        ) : loading ? (
          /* Rows-shaped placeholders, not a spinner in the middle: the list
             keeps its own height through the load, so nothing jumps when the
             games arrive (the shelf skeletons in Music are the precedent). */
          <div className="flex flex-col py-1" aria-hidden>
            {[0, 1, 2].map((i) => (
              <div key={i} className="flex items-center gap-3 px-3 py-2.5">
                <div className="h-10 w-10 shrink-0 animate-pulse rounded-full bg-panel-2" />
                <div className="min-w-0 flex-1">
                  <div className="h-3 w-2/5 animate-pulse rounded bg-panel-2" />
                  <div className="mt-1.5 h-2.5 w-3/5 animate-pulse rounded bg-panel-2" />
                </div>
                <div className="h-2.5 w-8 shrink-0 animate-pulse rounded bg-panel-2" />
              </div>
            ))}
          </div>
        ) : tab === "trophies" ? (
          <div className="mx-auto max-w-2xl space-y-4 p-4">
            {trophyData ? (
              <>
                <div className="rounded-2xl border border-line bg-panel p-4">
                  <div className="flex items-center justify-between gap-3">
                    <div>
                      <div className="text-[11px] font-bold uppercase tracking-wider text-accent">
                        <PersianText text={"Your Competitive Rating"} />
                      </div>
                      <div className="mt-0.5 flex items-baseline gap-2">
                        <span className="text-2xl font-black text-ink">
                          {trophyData.me.eloRating} ELO
                        </span>
                        <span className="rounded-full bg-accent/15 px-2.5 py-0.5 text-xs font-bold text-accent">
                          {trophyData.me.tier}
                        </span>
                      </div>
                    </div>
                    <div className="text-end text-xs text-mist">
                      <div className="font-bold text-ink">{trophyData.me.winRate}% Win Rate</div>
                      <div>
                        {trophyData.me.wins}W · {trophyData.me.losses}L · {trophyData.me.draws}D
                      </div>
                    </div>
                  </div>
                  {trophyData.me.byGame.length > 0 && (
                    <div className="mt-3 grid grid-cols-2 gap-2 border-t border-line/60 pt-3 sm:grid-cols-3">
                      {trophyData.me.byGame.map((g) => (
                        <div key={g.kind} className="rounded-xl bg-inset/50 px-2.5 py-2 text-xs">
                          <div className="truncate font-bold text-ink">{g.title}</div>
                          <div className="text-[11px] text-fog">
                            {g.wins}W · {g.losses}L · {g.draws}D
                          </div>
                        </div>
                      ))}
                    </div>
                  )}
                </div>

                <div className="rounded-2xl border border-line bg-panel p-4">
                  <div className="mb-2.5 text-xs font-bold uppercase tracking-wider text-mist">
                    <PersianText text={"Friends & Contacts Standings"} />
                  </div>
                  <div className="divide-y divide-line/60">
                    {trophyData.standings.map((row, idx) => (
                      <div
                        key={row.userId}
                        className="flex items-center gap-3 py-2 text-xs"
                      >
                        <span className="w-5 text-center font-mono font-bold text-fog">
                          #{idx + 1}
                        </span>
                        <div className="min-w-0 flex-1">
                          <span className="font-bold text-ink">
                            {row.displayName || row.name || `@${row.username}`}
                          </span>
                          {row.isSelf && (
                            <span className="ms-1.5 rounded bg-accent/15 px-1.5 py-0.5 text-[10px] font-bold text-accent">
                              You
                            </span>
                          )}
                          <div className="text-[11px] text-fog">
                            {row.stats.tier} · {row.stats.wins}W {row.stats.losses}L
                          </div>
                        </div>
                        <span className="font-mono text-sm font-black text-ink">
                          {row.stats.eloRating}
                        </span>
                      </div>
                    ))}
                  </div>
                </div>
              </>
            ) : (
              <p className="py-8 text-center text-xs text-fog">
                <PersianText text={"Play games with contacts to build your Trophy Room."} />
              </p>
            )}
          </div>
        ) : rows.length === 0 ? (
          <HubEmpty tab={tab} onStartChat={onStartChat} />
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

/** Which of the two queries this tab is actually looking at, failed or not. */
function failedFor(tab: Tab, mineError: boolean, historyError: boolean): boolean {
  return tab === "playing" ? mineError : historyError;
}

/**
 * The hub with nothing in it.
 *
 * Shaped like the Music pane's empty hints (dashed card, one sentence, one
 * action) because the two panes are the same kind of place. The sentence has
 * to do three jobs — say what Games IS, say it takes two people, and say how
 * to start — because this is the first thing most people see here and there
 * is no onboarding after it. The game names come from the registry, so adding
 * a kind rewrites this sentence rather than leaving it a lie.
 */
function HubEmpty({ tab, onStartChat }: { tab: Tab; onStartChat?: () => void }) {
  const kinds = GAME_KINDS.map((k) => kindLabel(k)).join(" or ");
  return (
    <div className="mx-4 mt-4 flex flex-col items-center rounded-2xl border border-dashed border-line/60 bg-panel/30 px-6 py-7 text-center backdrop-blur-sm">
      {/* Both kinds, from the registry — the row of icons says "these two"
          without this file ever naming one. */}
      <span aria-hidden className="text-[24px] leading-none">
        {GAME_KINDS.map((k) => kindIcon(k)).join(" ")}
      </span>
      <p className="mt-2 text-[14px] font-semibold text-ink">
        {tab === "playing" ? "Nothing in play" : "No finished games yet"}
      </p>
      <p className="mt-1 max-w-[280px] text-[13px] leading-snug text-mist">
        {tab === "playing"
          ? `Games are two-player — ${kinds} — played with someone in a direct chat. Send a challenge and the board lives right there in the conversation.`
          : "Games you finish will collect here, with the record they left behind."}
      </p>
      {tab === "playing" && onStartChat ? (
        <button
          type="button"
          onClick={onStartChat}
          className="mt-3 rounded-lg bg-accent px-4 py-2 text-[13px] font-semibold text-white transition-colors hover:bg-accent-strong"
        >
          <PersianText text={"Start a chat"} />
        </button>
      ) : null}
    </div>
  );
}

/** Flatten the infinite query's pages into the row list the tab renders. */
function historyPages(
  data: { pages: { games: GameSummary[] }[] } | undefined
): GameSummary[] {
  if (!data) return [];
  return data.pages.flatMap((page) => page.games);
}

function GameRow({ game, onOpen }: { game: GameSummary; onOpen: () => void }) {
  const versus = summaryVersus(game);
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
          <span className="truncate text-[12px] text-mist">{versus}</span>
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
