"use client";
import { useT as useUiText } from "@/lib/i18n";
import { Trans as PersianText, useT as usePersianText } from "@/lib/i18n";
import React, { useEffect, useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useTopbarHeight } from "@/components/use-topbar-height";
import { ArrowBack, Spinner } from "@/components/chat/icons";
import { engineFor, kindIcon, kindLabel } from "@/lib/games";
import { BOT_MODE_LABEL, type BotMode } from "@/lib/games/bot";
import { useGame, type GameView } from "@/lib/games/client";
import { subscribeRealtime } from "@/lib/realtime-client";
import type { SpectateGameView } from "@/lib/games-arena";
import { GameBoard } from "./GameBoard";
import { statusLine, useGameActions, versusLine } from "./game-ui";

/**
 * One game, full size — the sheet the hub opens.
 *
 * It is the SAME session the chat card shows (one ["game", id] key feeds both),
 * so a move made here repaints the card in the thread without either surface
 * knowing about the other. What this sheet adds over the card is room: a
 * full-size board, the invite controls at thumb height, and the one bridge back
 * into the conversation — "Open chat" fires the same `matchat:open-chat` event
 * a music share uses, so the shell (which owns the panes) does the navigation
 * and this component never has to know how the app is laid out.
 *
 * The verdict sentences, actions and optimism all come from ./game-ui — the
 * card and this sheet are two windows, not two implementations.
 */
export function GameBoardSurface({
  gameId,
  onBack,
  variant = "dark",
}: {
  gameId: string;
  onBack: () => void;
  /**
   * "dark" is the modern gaming-aesthetic default used by GameLibraryHub.
   * "light" is kept for backwards compatibility with any other shell that
   * might mount this (e.g. the old GamesSurface still imported in a few
   * places during the transition).
   */
  variant?: "dark" | "light";
}) {
  const localizedUi = useUiText();
  const translateStaticLabel = usePersianText();
  const qc = useQueryClient();
  const query = useGame(gameId);
  const [replayOpen, setReplayOpen] = useState(false);
  const [replayPly, setReplayPly] = useState<number | null>(null);

  // Only invoke spectator/replay endpoint if caller isn't a seated player (404 on useGame)
  // OR if the player explicitly opens the Replay Scrubber on a finished game.
  const spectateEnabled = Boolean(gameId) && (query.isError || replayOpen);
  const spectateQ = useQuery({
    queryKey: ["game-spectate", gameId],
    enabled: spectateEnabled,
    queryFn: async () => {
      const res = await fetch(`/api/games/${encodeURIComponent(gameId)}/spectate`, {
        cache: "no-store",
      });
      if (!res.ok) throw new Error("Unavailable");
      return (await res.json()) as SpectateGameView;
    },
  });

  // SSE-driven spectator updates — zero polling or timers
  useEffect(() => {
    if (!spectateEnabled) return;
    return subscribeRealtime((ev) => {
      if (
        (ev.type === "game" && ev.gameId === gameId) ||
        (spectateQ.data?.game.chatId && ev.chatId === spectateQ.data.game.chatId)
      ) {
        void qc.invalidateQueries({ queryKey: ["game-spectate", gameId] });
      }
    });
  }, [gameId, qc, spectateEnabled, spectateQ.data?.game.chatId]);

  const view: GameView | undefined = query.data ?? spectateQ.data?.game;
  const isSpectator = !query.data && Boolean(spectateQ.data?.isSpectator);
  const replayFrames = spectateQ.data?.replay ?? [];
  const actions = useGameActions(view);
  const topbarRef = useTopbarHeight();
  const dark = variant === "dark";

  const effectiveBoardView: GameView | undefined =
    view && replayOpen && replayPly !== null && replayFrames[replayPly]
      ? {
          ...view,
          yourSeat: null,
          state: replayFrames[replayPly]!.state,
        }
      : view;

  /**
   * The fullscreen posture: a kind whose engine declares `fullscreen` (the
   * room-shaped boards) plays edge-to-edge — the scroll column becomes a
   * fixed frame, the board fills it, and the sheet's own status line and
   * resign move under the shell instead of above it. Pending sessions keep
   * the classic scrollable sheet, because the invite answers live there.
   * The decision reads a registry CAPABILITY, never a kind name.
   */
  const fs =
    dark &&
    !!view &&
    (view.status === "active" || view.status === "finished") &&
    engineFor(view.kind)?.fullscreen === true;

  const openChat = () => {
    if (!view) return;
    window.dispatchEvent(
      new CustomEvent("matchat:open-chat", { detail: { chatId: view.chatId } })
    );
  };

  const t = {
    root: dark
      ? "relative flex h-full min-h-0 flex-1 flex-col bg-gradient-to-b from-game-hub-1 via-game-hub-2 to-game-hub-1 text-white"
      : "flex h-full min-h-0 flex-1 flex-col bg-canvas",
    header: dark
      ? "shrink-0 border-b border-white/10 bg-white/5 px-3 pb-2.5 pt-2.5 backdrop-blur-sm"
      : "shrink-0 border-b border-line/60 bg-panel/70 px-3 pb-2.5 pt-2.5 backdrop-blur-sm",
    back: dark
      ? "flex h-9 w-9 items-center justify-center rounded-full text-white/60 transition-colors hover:bg-white/10 hover:text-white active:scale-95"
      : "flex h-9 w-9 items-center justify-center rounded-full text-mist transition-colors hover:bg-hover hover:text-ink active:scale-95",
    h1: dark ? "text-white" : "text-ink",
    sub: dark ? "text-white/50" : "text-fog",
    openChat: dark
      ? "flex h-8 items-center rounded-full bg-white/10 px-3 text-[12px] font-bold text-white/80 transition-colors hover:bg-white/20 hover:text-white active:scale-95"
      : "flex h-8 items-center rounded-full bg-inset px-3 text-[12px] font-bold text-mist transition-colors hover:bg-hover hover:text-ink active:scale-95",
    errorBox: dark
      ? "rounded-lg border border-white/10 bg-white/5 px-4 py-3 text-center"
      : "rounded-lg border border-line bg-panel px-4 py-3 text-center",
    errorText: dark ? "text-[13px] text-white/90" : "text-[13px] text-ink",
    loading: dark
      ? "flex items-center gap-1.5 text-[13px] text-white/60"
      : "flex items-center gap-1.5 text-[13px] text-mist",
    /**
     * The board's host row — FULL WIDTH on purpose. The scroll pane is an
     * `items-center` flex column, and a default flex item shrink-wraps to its
     * content. Every board shell reads this row with `width: min(100%, …)`,
     * and that percentage is circular against a shrink-to-fit parent, so it
     * fell back to each table's intrinsic width — which the newest tables
     * barely have: backgammon's shell is a size container (its contents
     * contribute nothing), so the whole board collapsed to its padding with
     * every point stacked inside the others, and Estates' ring of `1fr`
     * columns squeezed to its tiles' minimums. One definite width here gives
     * every board the containing block its CSS already asks for; each shell
     * still centers itself and caps at its own max.
     */
    boardWrap: dark ? "w-full text-white" : "w-full text-ink",
    noBoard: dark ? "text-[13px] text-white/60" : "text-[13px] text-mist",
    status: dark
      ? "mt-4 text-[15px] font-semibold text-white"
      : "mt-4 text-[15px] font-semibold text-ink",
    decline: dark
      ? "flex min-h-11 items-center rounded-lg border border-white/15 bg-white/5 px-4 text-[14px] font-semibold text-white/90 transition-colors hover:bg-white/10 disabled:opacity-50 sm:min-h-0 sm:py-2"
      : "flex min-h-11 items-center rounded-lg border border-line px-4 text-[14px] font-semibold text-ink transition-colors hover:bg-black/10 disabled:opacity-50 sm:min-h-0 sm:py-2",
    rematchNote: dark ? "mt-3 text-[13px] font-medium text-white/60" : "mt-3 text-[13px] font-medium text-mist",
  };

  const replayControls = <>
            {replayOpen && spectateQ.isPending && <p role="status" className={t.loading}>Loading replay…</p>}
            {replayOpen && spectateQ.isError && <p role="alert" className={t.noBoard}>Replay could not be loaded. Close and reopen it to retry.</p>}
            {replayOpen && spectateQ.isSuccess && replayFrames.length === 0 && <p role="status" className={t.noBoard}>Replay is unavailable for this game.</p>}
            {replayOpen && replayFrames.length > 0 && (
              <div
                data-replay-scrubber=""
                className="mt-3 flex w-full max-w-md flex-col gap-2 rounded-2xl border border-white/15 bg-black/35 p-3 backdrop-blur-sm"
              >
                <div className="flex items-center justify-between text-xs font-bold">
                  <span>
                    📼 {localizedUi("Move")} {replayPly ?? 0} / {replayFrames.length - 1}
                  </span>
                </div>
                <div className="flex items-center gap-2">
                  <button
                    type="button"
                    onClick={() => setReplayPly(0)}
                    aria-label={translateStaticLabel("First move")}
                    className="rounded bg-white/10 px-2 py-1 text-xs font-bold"
                  >
                    ⏮
                  </button>
                  <button
                    type="button"
                    onClick={() => setReplayPly((p) => Math.max(0, (p ?? 0) - 1))}
                    aria-label={translateStaticLabel("Previous move")}
                    className="rounded bg-white/10 px-2 py-1 text-xs font-bold"
                  >
                    ◀
                  </button>
                  <input
                    type="range"
                    aria-label={translateStaticLabel("Replay move")}
                    min={0}
                    max={Math.max(0, replayFrames.length - 1)}
                    value={replayPly ?? 0}
                    onChange={(e) => setReplayPly(Number(e.target.value))}
                    className="flex-1 accent-emerald-400"
                  />
                  <button
                    type="button"
                    onClick={() =>
                      setReplayPly((p) =>
                        Math.min(replayFrames.length - 1, (p ?? 0) + 1)
                      )
                    }
                    aria-label={translateStaticLabel("Next move")}
                    className="rounded bg-white/10 px-2 py-1 text-xs font-bold"
                  >
                    ▶
                  </button>
                  <button
                    type="button"
                    onClick={() => setReplayPly(replayFrames.length - 1)}
                    aria-label={translateStaticLabel("Last move")}
                    className="rounded bg-white/10 px-2 py-1 text-xs font-bold"
                  >
                    ⏭
                  </button>
                </div>
              </div>
            )}
  </>;

  return (
    <div className={t.root} data-game-board="">
      {/* Aurora glows — subtle, like the hub, but tucked behind the header. */}
      {dark && (
        <>
          <div className="pointer-events-none absolute inset-x-0 top-0 h-64 bg-gradient-to-b from-fuchsia-500/10 via-violet-500/5 to-transparent" />
          <div className="pointer-events-none absolute end-0 top-20 h-72 w-72 rounded-full bg-sky-500/10 blur-3xl" />
          <div className="pointer-events-none absolute start-0 top-32 h-72 w-72 rounded-full bg-fuchsia-500/10 blur-3xl" />
        </>
      )}
      <header ref={topbarRef} className={t.header}>
        <div className="relative z-10 flex items-center gap-2">
          <button
            type="button"
            onClick={onBack}
            aria-label={translateStaticLabel("Back")}
            className={t.back}
          >
            <ArrowBack />
          </button>
          <div className="min-w-0 flex-1">
            <h1 className={`flex items-center gap-2 text-[16px] font-bold leading-tight ${t.h1}`}>
              <span aria-hidden>{view ? kindIcon(view.kind) : "🎮"}</span>
              <span className="truncate">{view ? kindLabel(view.kind) : "Game"}</span>
            </h1>
            <p className={`truncate text-[11px] ${t.sub}`}>
              {view ? (
                <span className="flex items-center gap-1.5">
                  <span className="truncate">{versusLine(view)}</span>
                  {/* The computer's difficulty, when this game has one: a fact
                      the server recorded at creation (and rematch-inherited),
                      shown for the whole life of the game. */}
                  {view.aiMode && (
                    <span
                      data-testid="board-ai-mode"
                      className={`shrink-0 rounded-full px-1.5 py-px text-[10px] font-bold uppercase tracking-wide ${
                        dark ? "bg-white/15 text-white/80" : "bg-inset text-mist"
                      }`}
                    >
                      {BOT_MODE_LABEL[view.aiMode as BotMode] ?? view.aiMode}
                    </span>
                  )}
                </span>
              ) : (
                "Loading…"
              )}
            </p>
          </div>
          {isSpectator && (
            <span
              data-spectator-badge=""
              className="shrink-0 rounded-full border border-emerald-400/40 bg-emerald-500/20 px-2.5 py-1 text-[11px] font-extrabold text-emerald-300"
            >
              👁 {localizedUi("Live Spectator")}
            </span>
          )}
          {view?.status === "finished" && (
            <button
              type="button"
              onClick={() => {
                const next = !replayOpen;
                setReplayOpen(next);
                setReplayPly(next ? 0 : null);
              }}
              data-replay-toggle=""
              className={t.openChat}
            >
              📼 {replayOpen ? localizedUi("Exit Replay") : localizedUi("Replay")}
            </button>
          )}
          {view && (
            <button type="button" onClick={openChat} className={t.openChat}>
              <PersianText text={"Open chat"} />
            </button>
          )}
        </div>
      </header>

      {fs && view ? (
        <div className="games-sheet-fs relative z-10 flex min-h-0 flex-1 flex-col">
          <div className="games-sheet-fs-board min-h-0 w-full text-white">
            {engineFor(view.kind) ? (
              <GameBoard view={effectiveBoardView ?? view} actions={actions} size="full" />
            ) : (
              <p className="p-4 text-[13px] text-white/60"><PersianText text={"No board to draw for this game."} /></p>
            )}
          </div>
          {replayOpen && <div className="flex shrink-0 justify-center px-3 pb-2">{replayControls}</div>}
          {view.status === "active" && !actions.isInvitee && !actions.isInviter && (
            <div className="flex shrink-0 justify-center pb-1">
              <ResignButton pending={actions.resign.isPending} onResign={actions.giveUp} dark={dark} />
            </div>
          )}
          {view.status === "finished" && view.rematchId ? (
            <p className="shrink-0 py-2 text-center text-[13px] font-medium text-white/60"><PersianText text={"Rematch proposed"} /></p>
          ) : view.status === "finished" ? (
            <div className="flex shrink-0 justify-center pb-1">
              <button
                type="button"
                onClick={actions.proposeRematch}
                disabled={actions.rematch.isPending}
                className="flex min-h-9 items-center rounded-lg bg-accent px-4 text-[13px] font-semibold text-white transition-colors hover:bg-accent-strong disabled:opacity-50"
              >
                {actions.rematch.isPending ? localizedUi("Sending…") : "Play again"}
              </button>
            </div>
          ) : null}
        </div>
      ) : (
        <div className="relative z-10 flex min-h-0 flex-1 flex-col items-center overflow-y-auto px-3 py-3 sm:px-4 sm:py-6">
        {query.isError && spectateQ.isError ? (
          <div className={t.errorBox}>
            <p className={t.errorText}><PersianText text={"This game isn't available anymore."} /></p>
            <button
              type="button"
              onClick={() => {
                void query.refetch();
                void spectateQ.refetch();
              }}
              className="mt-1 text-[13px] font-semibold text-accent hover:underline"
            >
              <PersianText text={"Try again"} />
            </button>
          </div>
        ) : !view || !effectiveBoardView ? (
          <p className={t.loading}>
            <Spinner className="h-3.5 w-3.5" /> loading…
          </p>
        ) : (
          <>
            {engineFor(view.kind) ? (
              <div className={t.boardWrap}>
                <GameBoard view={effectiveBoardView} actions={actions} size="full" />
              </div>
            ) : (
              <p className={t.noBoard}><PersianText text={"No board to draw for this game."} /></p>
            )}

            {replayControls}

            <p className={t.status} data-game-status="" aria-live="polite">
              {statusLine(view)}
            </p>

            {view.status === "active" && !isSpectator && (
              <ResignButton pending={actions.resign.isPending} onResign={actions.giveUp} dark={dark} />
            )}

            {actions.isInvitee && (
              <div className="mt-3 flex items-center gap-2">
                <button
                  type="button"
                  onClick={() => actions.answer("accept")}
                  disabled={actions.respond.isPending}
                  className="flex min-h-11 items-center rounded-lg bg-accent px-4 text-[14px] font-semibold text-white transition-colors hover:bg-accent-strong disabled:opacity-50 sm:min-h-0 sm:py-2"
                >
                  {actions.respond.isPending ? "…" : "Accept"}
                </button>
                <button
                  type="button"
                  onClick={() => actions.answer("decline")}
                  disabled={actions.respond.isPending}
                  className={t.decline}
                >
                  <PersianText text={"Decline"} />
                </button>
              </div>
            )}

            {actions.isInviter && (
              /**
               * The creator's way out. An invite only ends when the other side
               * answers it, so without this the person who sent one is stuck
               * watching "Waiting for …" until the 7-day TTL runs out. It is the
               * same one-shot consent the invitee uses — the queries layer reads
               * a decline from the creator as a withdrawal of their own offer.
               */
              <button
                type="button"
                data-testid="game-cancel"
                onClick={() => actions.answer("decline")}
                disabled={actions.respond.isPending}
                className={`mt-3 ${t.decline}`}
              >
                {actions.respond.isPending ? "…" : "Cancel invite"}
              </button>
            )}

            {view.status === "finished" && !isSpectator &&
              (view.rematchId ? (
                <p className={t.rematchNote}><PersianText text={"Rematch proposed"} /></p>
              ) : (
                <button
                  type="button"
                  onClick={actions.proposeRematch}
                  disabled={actions.rematch.isPending}
                  className="mt-3 flex min-h-11 items-center rounded-lg bg-accent px-4 text-[14px] font-semibold text-white transition-colors hover:bg-accent-strong disabled:opacity-50 sm:min-h-0 sm:py-2"
                >
                  {actions.rematch.isPending ? localizedUi("Sending…") : "Play again"}
                </button>
              ))}
          </>
        )}
      </div>
      )}
    </div>
  );
}

/**
 * Resign, with the consent tap built in: conceding is the one irreversible
 * move in the whole feature, so the first press only arms the button ("Tap
 * again to resign") and the arm drops by itself after a few seconds. The card
 * in the chat deliberately has no resign control — a thread is for playing,
 * and the sheet is where a game's hard choices live.
 */
function ResignButton({
  pending,
  onResign,
  dark = false,
}: {
  pending: boolean;
  onResign: () => void;
  dark?: boolean;
}) {
  const [armed, setArmed] = useState(false);
  useEffect(() => {
    if (!armed) return;
    const t = setTimeout(() => setArmed(false), 4000);
    return () => clearTimeout(t);
  }, [armed]);
  const idle = dark
    ? "border-white/15 text-white/70 hover:bg-white/10 hover:text-white"
    : "border-line text-mist hover:bg-black/10 hover:text-ink";
  const armedCls = "border-danger/50 text-danger hover:bg-danger/10";
  const note = dark ? "mt-1.5 max-w-[280px] text-center text-[12px] text-white/50" : "mt-1.5 max-w-[280px] text-center text-[12px] text-mist";
  return (
    <div className="flex flex-col items-center">
      <button
        type="button"
        disabled={pending}
        onClick={() => {
          if (armed) onResign();
          else setArmed(true);
        }}
        className={`mt-3 flex min-h-11 items-center rounded-lg border px-4 text-[13px] font-semibold transition-colors disabled:opacity-50 sm:min-h-0 sm:py-1.5 ${
          armed ? armedCls : idle
        }`}
      >
        {pending ? "…" : armed ? "Tap again to resign" : "Resign"}
      </button>
      {armed && !pending ? (
        <p className={note}>
          <PersianText text={"Resigning ends this game now and counts as a loss."} />
        </p>
      ) : null}
    </div>
  );
}
