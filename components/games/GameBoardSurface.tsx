"use client";
import React, { useEffect, useState } from "react";
import { useTopbarHeight } from "@/components/use-topbar-height";
import { ArrowBack, Spinner } from "@/components/chat/icons";
import { engineFor, kindIcon, kindLabel } from "@/lib/games";
import { useGame } from "@/lib/games/client";
import { GameBoard } from "./GameBoard";
import { opponentName, statusLine, useGameActions } from "./game-ui";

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
export function GameBoardSurface({ gameId, onBack }: { gameId: string; onBack: () => void }) {
  const query = useGame(gameId);
  const view = query.data;
  const actions = useGameActions(view);
  const topbarRef = useTopbarHeight();

  const openChat = () => {
    if (!view) return;
    // The shell listens for this (the music-share precedent): it closes this
    // pane and opens the chat, so navigation stays the shell's decision.
    window.dispatchEvent(
      new CustomEvent("matchat:open-chat", { detail: { chatId: view.chatId } })
    );
  };

  return (
    <div className="flex h-full min-h-0 flex-1 flex-col bg-canvas" data-game-board="">
      <header
        ref={topbarRef}
        className="shrink-0 border-b border-line/60 bg-panel/70 px-3 pb-2.5 pt-2.5 backdrop-blur-2xl"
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
            <h1 className="flex items-center gap-2 text-[16px] font-bold leading-tight text-ink">
              <span aria-hidden>{view ? kindIcon(view.kind) : "🎮"}</span>
              <span className="truncate">{view ? kindLabel(view.kind) : "Game"}</span>
            </h1>
            <p className="truncate text-[11px] text-fog">
              {view ? `vs ${opponentName(view)}` : "Loading…"}
            </p>
          </div>
          {view && (
            <button
              type="button"
              onClick={openChat}
              className="flex h-8 items-center rounded-full bg-inset px-3 text-[12px] font-bold text-mist transition-all hover:bg-hover hover:text-ink active:scale-95"
            >
              Open chat
            </button>
          )}
        </div>
      </header>

      <div className="flex min-h-0 flex-1 flex-col items-center overflow-y-auto px-4 py-6">
        {query.isError ? (
          <div className="rounded-lg border border-line bg-panel px-4 py-3 text-center">
            <p className="text-[13px] text-ink">This game isn&apos;t available anymore.</p>
            <button
              type="button"
              onClick={() => void query.refetch()}
              className="mt-1 text-[13px] font-semibold text-accent hover:underline"
            >
              Try again
            </button>
          </div>
        ) : !view ? (
          <p className="flex items-center gap-1.5 text-[13px] text-mist">
            <Spinner className="h-3.5 w-3.5" /> loading…
          </p>
        ) : (
          <>
            {/* An unregistered kind (a retired engine) draws no board — the
                status line above still says what the game was and how it ended. */}
            {engineFor(view.kind) ? (
              <div className="text-ink">
                <GameBoard view={view} actions={actions} size="full" />
              </div>
            ) : (
              <p className="text-[13px] text-mist">No board to draw for this game.</p>
            )}

            {/*
              The board sheet's verdict line, and its only sentence about whose
              move it is. Polite live region for the same reason as the card's:
              the turn can change under you (a frame lands, the opponent has
              moved) and "Ada's turn" becomes "Your turn" with no interaction.
            */}
            <p
              className="mt-4 text-[15px] font-semibold text-ink"
              data-game-status=""
              aria-live="polite"
            >
              {statusLine(view)}
            </p>

            {view.status === "active" && (
              <ResignButton
                pending={actions.resign.isPending}
                onResign={actions.giveUp}
              />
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
                  className="flex min-h-11 items-center rounded-lg border border-line px-4 text-[14px] font-semibold text-ink transition-colors hover:bg-black/10 disabled:opacity-50 sm:min-h-0 sm:py-2"
                >
                  Decline
                </button>
              </div>
            )}

            {view.status === "finished" &&
              (view.rematchId ? (
                <p className="mt-3 text-[13px] font-medium text-mist">Rematch proposed</p>
              ) : (
                <button
                  type="button"
                  onClick={actions.proposeRematch}
                  disabled={actions.rematch.isPending}
                  className="mt-3 flex min-h-11 items-center rounded-lg bg-accent px-4 text-[14px] font-semibold text-white transition-colors hover:bg-accent-strong disabled:opacity-50 sm:min-h-0 sm:py-2"
                >
                  {actions.rematch.isPending ? "Sending…" : "Play again"}
                </button>
              ))}
          </>
        )}
      </div>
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
function ResignButton({ pending, onResign }: { pending: boolean; onResign: () => void }) {
  const [armed, setArmed] = useState(false);
  useEffect(() => {
    if (!armed) return;
    const t = setTimeout(() => setArmed(false), 4000);
    return () => clearTimeout(t);
  }, [armed]);
  return (
    <div className="flex flex-col items-center">
      <button
        type="button"
        disabled={pending}
        onClick={() => {
          if (armed) onResign();
          else setArmed(true);
        }}
        /* min-h-11 on phones, the app's own rule for a control a thumb has to
           hit (Music's sheets do the same, then relax with sm:min-h-0). */
        className={`mt-3 flex min-h-11 items-center rounded-lg border px-4 text-[13px] font-semibold transition-colors disabled:opacity-50 sm:min-h-0 sm:py-1.5 ${
          armed
            ? "border-danger/50 text-danger hover:bg-danger/10"
            : "border-line text-mist hover:bg-black/10 hover:text-ink"
        }`}
      >
        {pending ? "…" : armed ? "Tap again to resign" : "Resign"}
      </button>
      {/* Arming is the moment to say what happens: the first tap only asks,
          and a question that does not name the consequence is not consent. */}
      {armed && !pending ? (
        <p className="mt-1.5 max-w-[280px] text-center text-[12px] text-mist">
          Resigning ends this game now and counts as a loss.
        </p>
      ) : null}
    </div>
  );
}
