"use client";
import React from "react";
import { gameRefFromMessage, type MessageRow } from "@/lib/chat-format";
import { useGame } from "@/lib/games/client";
import { Spinner } from "@/components/chat/icons";
import { GameBoard } from "./GameBoard";
import { opponentName, statusLine, useGameActions } from "./game-ui";

/**
 * The one game surface inside a chat: challenge, live status and final result
 * are the SAME card, because they are the same session at different ages. A
 * separate "result message" would be a second row that can disagree with the
 * first — the poll taught this app that a card reads its live numbers from its
 * own query and its identity from the message row.
 *
 * ── WHAT IS DRAWN FROM WHERE ────────────────────────────────────────────────
 * The label and icon come from the message's metadata snapshot (so the card
 * says "Tic-Tac-Toe ⭕" the instant the row exists, even before any query
 * answers, and even for a kind the registry has since retired). Everything
 * that can CHANGE — status, board, whose turn, who won — comes from the game's
 * own query (["game", id]), which a move mutates in place and a realtime frame
 * invalidates. The transcript is never refetched to repaint a card.
 *
 * ── OPTIMISM, ONE CELL DEEP ─────────────────────────────────────────────────
 * A tap paints the pending mark immediately and sends the move; the server's
 * view lands in the cache and replaces the guess. A refusal toasts the server's
 * own sentence and the frame that follows refetches the truth — so the board
 * can flash a wrong mark for a frame but can never KEEP one. The mechanics
 * (actions, verdict sentences, state parsing) live in ./game-ui, shared with
 * the hub's board sheet: one translation of server state, two surfaces.
 */
export function GameCard({ message, mine }: { message: MessageRow; mine: boolean }) {
  const ref = gameRefFromMessage(message);
  const query = useGame(ref?.gameId ?? null);
  const view = query.data;
  const actions = useGameActions(view);

  if (!ref) return null;

  const icon = ref.icon ?? "🎮";
  const label = ref.label ?? "Game";

  return (
    <div className="flex w-[min(290px,78vw)] flex-col gap-2" data-game={ref.gameId}>
      {/* Identity line: the snapshot icon+label, and who it is against.
          The status sentence names the opponent where it naturally can
          ("Ada's turn", "Ada won"), but a draw, an expiry or an abandoned
          game names nobody — and a card sitting in a thread months later
          should still say who the other player was. */}
      <div className="flex min-w-0 items-baseline gap-1.5">
        <span aria-hidden className="text-[15px] leading-none">
          {icon}
        </span>
        <p className="truncate text-[15px] font-semibold leading-snug text-inherit">{label}</p>
        {view && view.players.length > 0 ? (
          <span className={`truncate text-[12.5px] ${mine ? "text-out-meta" : "text-mist/80"}`}>
            vs {opponentName(view)}
          </span>
        ) : null}
      </div>

      {query.isError ? (
        // A 404 here means the session is gone (or was never the caller's); the
        // snapshot still says what it was. Anything else offers the retry.
        <div className="rounded-lg border border-line bg-black/10 px-2.5 py-2">
          <p className="text-[13px] text-inherit">This game isn&apos;t available anymore.</p>
          <button
            type="button"
            onClick={() => void query.refetch()}
            className="mt-1 text-[13px] font-semibold text-accent hover:underline"
          >
            Try again
          </button>
        </div>
      ) : !view ? (
        <p className={`flex items-center gap-1 text-[13px] ${mine ? "text-out-meta" : "text-mist/80"}`}>
          <Spinner className="h-3 w-3" /> loading…
        </p>
      ) : (
        <>
          {/* The board, when the kind has one we can draw. An unknown kind
              renders as a status card — retired engines stay readable. The
              wrapper's colour IS the board's ink: every piece draws in
              currentColor, so one board is legible on an outgoing bubble and
              on an incoming one alike. */}
          {view && (
            <div className={mine ? "text-white/90" : "text-ink"}>
              <GameBoard view={view} actions={actions} />
            </div>
          )}

          <div className="flex items-center gap-2 text-[11px] leading-none">
            {/*
              Polite live region: the sentence is the only thing on the card
              that says whose move it is, and it changes without the person
              touching anything — the opponent's move arrives as a frame and
              "Ada's turn" becomes "Your turn". Announcing it is what makes the
              card usable without watching it. (The app's precedent is the
              typing indicator; polite, because a move is not an emergency.)
            */}
            <span
              className={mine ? "text-out-meta" : "text-mist/80"}
              data-game-status=""
              aria-live="polite"
            >
              {statusLine(view)}
            </span>
            {view.status === "active" && view.turnSeat === view.yourSeat && (
              <span
                className={`rounded-full px-1.5 py-0.5 font-semibold ${
                  mine ? "bg-white/15 text-out-meta" : "bg-accent/15 text-accent"
                }`}
              >
                Your move
              </span>
            )}
          </div>

          {/* The invite controls: only the invited party sees them, and only
              until one answer lands — the server keeps the second one out. */}
          {actions.isInvitee && (
            <div className="flex items-center gap-2">
              <button
                type="button"
                onClick={() => actions.answer("accept")}
                disabled={actions.respond.isPending}
                className="rounded-lg bg-accent px-2.5 py-1.5 text-[13px] font-semibold text-white transition-colors hover:bg-accent-strong disabled:opacity-50"
              >
                {actions.respond.isPending ? "…" : "Accept"}
              </button>
              <button
                type="button"
                onClick={() => actions.answer("decline")}
                disabled={actions.respond.isPending}
                className="rounded-lg border border-line px-2.5 py-1.5 text-[13px] font-semibold text-inherit transition-colors hover:bg-black/10 disabled:opacity-50"
              >
                Decline
              </button>
            </div>
          )}

          {/* A finished game offers the next one — which is a NEW invite the
              other person must accept; "Rematch proposed" is the honest label
              for the button's corpse, because consent is not automatic. */}
          {view.status === "finished" &&
            (view.rematchId ? (
              <span className={`text-[12px] font-medium ${mine ? "text-out-meta" : "text-mist/80"}`}>
                Rematch proposed
              </span>
            ) : (
              <button
                type="button"
                onClick={actions.proposeRematch}
                disabled={actions.rematch.isPending}
                className="self-start rounded-lg bg-accent px-2.5 py-1.5 text-[13px] font-semibold text-white transition-colors hover:bg-accent-strong disabled:opacity-50"
              >
                {actions.rematch.isPending ? "Sending…" : "Play again"}
              </button>
            ))}
        </>
      )}
    </div>
  );
}
