"use client";
import { Trans as PersianText } from "@/lib/i18n";
import React from "react";
import { gameRefFromMessage, type MessageRow } from "@/lib/chat-format";
import { useGame } from "@/lib/games/client";
import { statusLine, useGameActions, versusLine } from "./game-ui";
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
 * ── WHY IT IS `min(300px, 100%)` WIDE AND PAINTS NO COLOUR OF ITS OWN ───────
 * The card lives inside a message bubble, which is at most 82% of the thread
 * wide (70% on desktop). A fixed 320px card overflowed the bubble on every
 * phone — the white box poked out of its dark bar — and its hardcoded white
 * ignored the theme, so in night mode its `text-ink` labels were white on
 * white. It now sizes like the music and voice cards and borrows the bubble's
 * colours (see the palette block in the component).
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
export function GameCard({ message, mine }: { message: MessageRow; mine: boolean }) {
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

  // Two lines only: the game's name, then one sentence. The opponent is named
  // in that sentence when it does not already say who ("Your turn" → "vs Mira
  // · Your turn"; "Mira invited you" stays as it is). A third "vs Mira" column
  // beside the title used to squeeze it to "Tic-T…" at phone widths.
  const detail = (() => {
    if (!view) return "Tap to open in Games";
    const line = statusLine(view);
    const versus = versusLine(view);
    if (!versus) return line;
    // A duel that already names the other player stays ONE sentence
    // ("Mira's turn"). A party table is different: its line can name at most
    // one of three opponents, so the table leads — "vs Mira +2 · Sam's turn".
    const single = view.players.filter((p) => p.seat !== view.yourSeat).length === 1;
    return single && line.includes(versus.slice(3)) ? line : `${versus} · ${line}`;
  })();

  // ── Palette ────────────────────────────────────────────────────────────────
  // The card paints NOTHING opaque of its own. It sits inside a bubble whose
  // colours are the user's (theme, day/night, the outgoing-bubble colour from
  // Settings), so it borrows them: translucent washes over the bubble, text
  // in the bubble's ink, and the same `media-well` frame the voice and music
  // cards use — including their day-mode overrides in globals.css. A fixed
  // white card with `text-ink` on it was invisible white-on-white in dark
  // themes and a foreign object in every other one.
  const meta = mine ? "text-out-meta" : "text-mist/80";
  const frame = mine ? "border-white/15 bg-black/10" : "border-line/60 bg-black/[0.06]";
  const divider = mine ? "border-white/10" : "border-line/60";
  const primaryBtn = mine
    ? "bg-white/90 text-black hover:bg-white"
    : "bg-accent text-white hover:bg-accent-strong";
  const quietBtn = mine
    ? "border border-white/20 text-inherit hover:bg-white/10"
    : "border border-line text-inherit hover:bg-black/5";
  const pill = yourTurn
    ? mine
      ? "bg-white/90 text-black"
      : "bg-accent text-white group-hover:bg-accent-strong"
    : mine
      ? "bg-white/15 text-out-meta"
      : "bg-accent/15 text-accent group-hover:bg-accent/25";

  return (
    <div
      data-game
      data-game-status={status}
      className={`media-well w-[min(300px,100%)] overflow-hidden rounded-xl border transition-shadow ${frame} ${
        decided ? "opacity-70" : ""
      } ${awaitingMe ? "ring-1 ring-accent/40" : ""}`}
    >
      <button
        type="button"
        onClick={openGame}
        className={`group flex w-full items-center gap-3 px-2.5 py-2 text-start transition-colors hover:bg-black/5 ${
          yourTurn ? "bg-accent/10" : ""
        }`}
      >
        <span
          aria-hidden
          className={`grid h-11 w-11 shrink-0 place-items-center rounded-xl text-[22px] ${
            mine ? "bg-white/15" : yourTurn ? "bg-accent/15" : "bg-black/10"
          }`}
        >
          {icon}
        </span>
        <span className="min-w-0 flex-1">
          <span className="block truncate text-[14px] font-bold leading-snug text-inherit">{label}</span>
          <span className={`flex min-w-0 items-center gap-1.5 text-[12px] ${meta}`}>
            {yourTurn && <LivePulse />}
            <span className={`truncate ${yourTurn || awaitingMe ? "font-semibold text-inherit" : ""}`}>
              {detail}
            </span>
          </span>
        </span>
        <span className={`shrink-0 rounded-full px-2 py-1 text-[11px] font-bold ${pill}`}>
          {yourTurn ? "Play" : "Open"}
        </span>
      </button>

      {/* The decision row. Separate buttons, full width, nothing nested. */}
      {awaitingMe || awaitingThem || canRematch ? (
        <div className={`flex gap-2 border-t px-2.5 py-2 ${divider}`}>
          {awaitingMe && (
            <>
              <button
                type="button"
                data-testid="game-accept"
                onClick={() => actions.answer("accept")}
                disabled={pending}
                className={`min-h-9 flex-1 rounded-xl px-3 py-1.5 text-[13px] font-bold transition-colors disabled:opacity-60 ${primaryBtn}`}
              >
                {pending ? "…" : "Accept"}
              </button>
              <button
                type="button"
                data-testid="game-decline"
                onClick={() => actions.answer("decline")}
                disabled={pending}
                className={`min-h-9 rounded-xl px-3 py-1.5 text-[13px] font-bold transition-colors disabled:opacity-60 ${quietBtn}`}
              >
                <PersianText text={"Decline"} />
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
              className={`min-h-9 flex-1 rounded-xl px-3 py-1.5 text-[13px] font-bold transition-colors hover:text-danger disabled:opacity-60 ${quietBtn}`}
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
              className={`min-h-9 flex-1 rounded-xl border px-3 py-1.5 text-[13px] font-bold transition-colors disabled:opacity-60 ${
                mine
                  ? "border-white/20 bg-white/10 text-inherit hover:bg-white/20"
                  : "border-accent/30 bg-accent/10 text-accent hover:bg-accent/20"
              }`}
            >
              {actions.rematch.isPending ? "…" : "Play again"}
            </button>
          )}
        </div>
      ) : null}
    </div>
  );
}
