"use client";
import React from "react";
import { gameRefFromMessage, type MessageRow } from "@/lib/chat-format";
import { useGame } from "@/lib/games/client";
import { opponentName, statusLine, useGameActions } from "./game-ui";
import { LivePulse } from "./GameChrome";

/**
 * In-chat game chip.
 *
 * Games have been moved to the dedicated Games hub (components/games/GameLibraryHub)
 * for a polished, game-library experience. Chat no longer renders an inline
 * board; instead a compact, attractive chip sits in the thread and tapping it
 * opens the Games hub directly into the matching game. This keeps the
 * conversation legible while preserving the one-card-per-session invite
 * model (chats anchor games for realtime/auth — see docs/GAMES.md).
 */
export function GameCard({ message, mine }: { message: MessageRow; mine: boolean }) {
  const ref = gameRefFromMessage(message);
  const query = useGame(ref?.gameId ?? null);
  const view = query.data;
  const actions = useGameActions(view);

  if (!ref) return null;

  const icon = ref.icon ?? "🎮";
  const label = ref.label ?? "Game";
  const yourTurn =
    !!view &&
    view.status === "active" &&
    view.yourSeat !== null &&
    view.turnSeat === view.yourSeat;

  const openGame = () => {
    if (!ref?.gameId) return;
    window.dispatchEvent(
      new CustomEvent("matchat:open-game", { detail: { gameId: ref.gameId } })
    );
  };

  return (
    <button
      type="button"
      data-game
      data-game-status
      onClick={openGame}
      className={`group flex w-[min(300px,80vw)] items-center gap-3 rounded-2xl border px-3 py-2.5 text-start transition-all hover:-translate-y-0.5 active:translate-y-0 ${
        mine
          ? "border-white/20 bg-gradient-to-br from-white/15 to-white/5 text-white"
          : "border-black/10 bg-white text-ink shadow-sm"
      } ${yourTurn ? "shadow-[0_0_18px_-2px_rgba(52,211,153,0.5)]" : ""}`}
    >
      <span
        aria-hidden
        className={`grid h-11 w-11 shrink-0 place-items-center rounded-xl text-[22px] ${
          mine ? "bg-white/15" : "bg-black/5"
        }`}
      >
        {icon}
      </span>
      <span className="min-w-0 flex-1">
        <span className="flex items-baseline gap-1.5">
          <span className="truncate text-[14px] font-bold leading-snug">{label}</span>
          {view ? (
            <span className={`truncate text-[12px] ${mine ? "text-white/60" : "text-mist"}`}>
              vs {opponentName(view)}
            </span>
          ) : null}
        </span>
        <span className={`flex items-center gap-1.5 truncate text-[12px] ${mine ? "text-white/70" : "text-mist"}`}>
          {yourTurn && <LivePulse />}
          <span className={`truncate ${yourTurn ? "font-semibold" : ""}`}>
            {view ? statusLine(view) : "Tap to open in Games"}
          </span>
        </span>
      </span>
      <span
        className={`shrink-0 rounded-full px-2 py-1 text-[11px] font-bold ${
          mine
            ? "bg-white/15 text-white/90 group-hover:bg-white/25"
            : "bg-accent/15 text-accent group-hover:bg-accent/25"
        }`}
      >
        Open
      </span>

      {/* Accept / Decline for invited games shown inline for fast response */}
      {view && actions.isInvitee && !mine && (
        <span className="ms-1 flex gap-1.5" onClick={(e) => e.stopPropagation()}>
          <button
            type="button"
            onClick={() => actions.answer("accept")}
            disabled={actions.respond.isPending}
            className="rounded-lg bg-accent px-2 py-1 text-[12px] font-bold text-white hover:bg-accent-strong disabled:opacity-50"
          >
            {actions.respond.isPending ? "…" : "Accept"}
          </button>
          <button
            type="button"
            onClick={() => actions.answer("decline")}
            disabled={actions.respond.isPending}
            className="rounded-lg border border-black/10 px-2 py-1 text-[12px] font-bold text-ink hover:bg-black/5 disabled:opacity-50"
          >
            Decline
          </button>
        </span>
      )}
    </button>
  );
}
