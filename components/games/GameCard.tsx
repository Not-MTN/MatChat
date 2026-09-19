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
 *
 * ── WHY THE CHIP IS A DIV HOLDING A BUTTON, NOT A BUTTON HOLDING BUTTONS ────
 * The invite actions used to be nested INSIDE the card's own <button>: invalid
 * HTML (interactive content cannot nest), which browsers and screen readers
 * each resolve in their own way, and a layout that had to fit an icon, a
 * title, a status line, "Open", "Accept" and "Decline" on one 300px row. The
 * card is now a container: one button for "take me to the game", and — when
 * there is something to decide — a second row of buttons under it, each with
 * room to be pressed.
 *
 * ── WHO SEES WHAT ───────────────────────────────────────────────────────────
 *   invited, and it is not mine → Accept / Decline
 *   invited, and I sent it      → Cancel invite (the queries layer accepts a
 *                                 decline from either member; for the creator
 *                                 it is a withdrawal)
 *   finished                    → Play again (a rematch is a fresh invite)
 *   anything else               → just the chip
 * The identity comes from the SERVER's view (createdBySeat vs yourSeat), never
 * from `mine`: `mine` says who wrote the MESSAGE, which is the same person for
 * a forwarded thread or a re-sent card, and the wrong person offering to accept
 * somebody else's invite is worse than a chip with no buttons.
 */
export function GameCard({ message }: { message: MessageRow; mine: boolean }) {
  const ref = gameRefFromMessage(message);
  const query = useGame(ref?.gameId ?? null);
  const view = query.data;
  const actions = useGameActions(view);

  if (!ref) return null;

  const icon = ref.icon ?? "🎮";
  const label = ref.label ?? "Game";
  const status = view?.status ?? "loading";
  const yourTurn =
    !!view &&
    view.status === "active" &&
    view.yourSeat !== null &&
    view.turnSeat === view.yourSeat;
  const awaitingMe = !!view && actions.isInvitee;
  const awaitingThem = !!view && actions.isInviter;
  /** A finished game can be replayed; a rematch already in flight cannot be doubled. */
  const canRematch = !!view && view.status === "finished" && view.rematchId === null;
  const decided = status === "declined" || status === "expired" || status === "abandoned";

  const openGame = () => {
    if (!ref?.gameId) return;
    window.dispatchEvent(
      new CustomEvent("matchat:open-game", { detail: { gameId: ref.gameId } })
    );
  };

  const pending = actions.respond.isPending;

  return (
    <div
      data-game
      data-game-status={status}
      className={`w-[min(320px,80vw)] overflow-hidden rounded-2xl border transition-shadow ${
        decided
          ? "border-black/10 bg-white/60 text-mist opacity-80"
          : awaitingMe
            ? "border-accent/40 bg-white text-ink shadow-[0_6px_24px_-12px_rgba(52,211,153,0.75)]"
            : "border-black/10 bg-white text-ink shadow-sm"
      }`}
    >
      <button
        type="button"
        onClick={openGame}
        className={`group flex w-full items-center gap-3 px-3 py-2.5 text-start transition-colors hover:bg-black/[0.03] ${
          yourTurn ? "bg-accent/[0.07]" : ""
        }`}
      >
        <span
          aria-hidden
          className={`grid h-11 w-11 shrink-0 place-items-center rounded-xl text-[22px] ${
            yourTurn ? "bg-accent/15" : "bg-black/5"
          }`}
        >
          {icon}
        </span>
        <span className="min-w-0 flex-1">
          <span className="flex items-baseline gap-1.5">
            <span className="truncate text-[14px] font-bold leading-snug">{label}</span>
            {view ? (
              <span className="truncate text-[12px] text-mist">vs {opponentName(view)}</span>
            ) : null}
          </span>
          <span className="flex items-center gap-1.5 truncate text-[12px] text-mist">
            {yourTurn && <LivePulse />}
            <span className={`truncate ${yourTurn || awaitingMe ? "font-semibold text-ink" : ""}`}>
              {view ? statusLine(view) : "Tap to open in Games"}
            </span>
          </span>
        </span>
        <span
          className={`shrink-0 rounded-full px-2 py-1 text-[11px] font-bold ${
            yourTurn
              ? "bg-accent text-white group-hover:bg-accent-strong"
              : "bg-accent/15 text-accent group-hover:bg-accent/25"
          }`}
        >
          {yourTurn ? "Play" : "Open"}
        </span>
      </button>

      {/* The decision row. Separate buttons, full width, nothing nested. */}
      {awaitingMe || awaitingThem || canRematch ? (
        <div className="flex gap-2 border-t border-black/5 bg-black/[0.02] px-3 py-2.5">
          {awaitingMe && (
            <>
              <button
                type="button"
                data-testid="game-accept"
                onClick={() => actions.answer("accept")}
                disabled={pending}
                className="min-h-9 flex-1 rounded-xl bg-accent px-3 py-1.5 text-[13px] font-bold text-white transition-colors hover:bg-accent-strong disabled:opacity-60"
              >
                {pending ? "…" : "Accept"}
              </button>
              <button
                type="button"
                data-testid="game-decline"
                onClick={() => actions.answer("decline")}
                disabled={pending}
                className="min-h-9 rounded-xl border border-black/10 bg-white px-3 py-1.5 text-[13px] font-bold text-ink transition-colors hover:bg-black/5 disabled:opacity-60"
              >
                Decline
              </button>
            </>
          )}
          {awaitingThem && (
            /**
             * The withdrawal. An invite with no way out is an invite that has to
             * be answered by somebody else, so the person who sent it can take
             * it back: same one-shot consent, same row, no confirmation dialog
             * for an action that costs nothing to undo (challenge them again).
             */
            <button
              type="button"
              data-testid="game-cancel"
              onClick={() => actions.answer("decline")}
              disabled={pending}
              className="min-h-9 flex-1 rounded-xl border border-black/10 bg-white px-3 py-1.5 text-[13px] font-bold text-ink transition-colors hover:border-red-300 hover:bg-red-50 hover:text-red-600 disabled:opacity-60"
            >
              {pending ? "…" : "Cancel invite"}
            </button>
          )}
          {canRematch && (
            <button
              type="button"
              data-testid="game-rematch"
              onClick={actions.proposeRematch}
              disabled={actions.rematch.isPending}
              className="min-h-9 flex-1 rounded-xl border border-accent/30 bg-accent/10 px-3 py-1.5 text-[13px] font-bold text-accent transition-colors hover:bg-accent/20 disabled:opacity-60"
            >
              {actions.rematch.isPending ? "…" : "Play again"}
            </button>
          )}
        </div>
      ) : null}
    </div>
  );
}
