"use client";
import { useState } from "react";
import { toast } from "sonner";
import { userLabel } from "@/lib/chat-format";
import {
  useGameMove,
  useGameRematch,
  useGameResign,
  useGameRespond,
  type GameSummary,
  type GameView,
} from "@/lib/games/client";

/**
 * The seat-relative vocabulary every game surface speaks — the chat card, the
 * hub's board sheet, and any future surface. One copy, because "You won" and
 * "{name} won" are the SAME fact seen from two seats, and two components
 * translating it independently is how one of them eventually says the wrong
 * thing about who won.
 *
 * Nothing here decides anything: verdicts come from the server's view
 * (winnerSeat, status), names from the server's player rows, legality from the
 * engine. These functions only TRANSLATE server state into sentences and
 * forward taps into mutations.
 */

/** The client-side read of a tic-tac-toe envelope. Malformed → null → no board. */
export function tttFromState(
  state: Record<string, unknown>
): { board: number[]; line: number[] | null; reason: string | null } | null {
  const raw = state.board;
  if (!Array.isArray(raw) || raw.length !== 9) return null;
  const board = raw.map((v) => (typeof v === "number" && v >= 0 && v <= 2 ? Math.trunc(v) : 0));
  const result = state.result as { line?: unknown; reason?: unknown } | null | undefined;
  let line: number[] | null = null;
  if (result && Array.isArray(result.line)) {
    const nums = result.line.filter((n): n is number => typeof n === "number" && n >= 0 && n <= 8);
    if (nums.length === 3) line = nums;
  }
  return { board, line, reason: result && typeof result.reason === "string" ? result.reason : null };
}

/** A seat's player, named the way the rest of the app names people. */
export function playerName(view: GameView, seat: number | null): string {
  if (seat === null) return "The other player";
  const player = view.players.find((p) => p.seat === seat);
  if (!player) return "The other player";
  return userLabel({
    name: player.name,
    displayName: player.displayName,
    username: player.username,
  });
}

/** The opponent of the viewer (or null-safe fallbacks when seats are unknown). */
export function opponentName(view: GameView): string {
  const me = view.yourSeat;
  return playerName(view, me === null ? null : me === 0 ? 1 : 0);
}

/** The one status sentence for a full view: whose turn, who won, what died. */
export function statusLine(view: GameView): string {
  const me = view.yourSeat;
  const other = opponentName(view);
  switch (view.status) {
    case "invited":
      return view.createdBySeat === me
        ? `Waiting for ${other} to accept…`
        : `${playerName(view, view.createdBySeat)} invited you`;
    case "active":
      return view.turnSeat === me ? "Your turn" : `${other}'s turn`;
    case "finished": {
      const ttt = tttFromState(view.state);
      const resigned = ttt?.reason === "resign";
      if (view.winnerSeat === null) return "Draw";
      const iWon = view.winnerSeat === me;
      if (resigned) return iWon ? `${other} resigned` : "You resigned";
      return iWon ? "You won 🎉" : `${other} won`;
    }
    case "declined":
      return "Invite declined";
    case "expired":
      return "Invite expired";
    case "abandoned":
      return "Game abandoned";
    default:
      return "";
  }
}

/** The hub row's short label — a summary has no state, only seats and flags. */
export function summaryStatus(s: GameSummary): string {
  switch (s.status) {
    case "invited":
      return s.invitedByYou ? "Awaiting reply" : "New invite";
    case "active":
      return s.yourTurn ? "Your turn" : "Waiting on them";
    case "finished":
      return s.winnerSeat === null ? "Draw" : s.winnerSeat === s.yourSeat ? "Won" : "Lost";
    case "declined":
      return "Declined";
    case "expired":
      return "Expired";
    case "abandoned":
      return "Abandoned";
    default:
      return "";
  }
}

/**
 * The three mutations a surface can perform on a session, plus the ONE cell of
 * local optimism (the in-flight move, painted before the server answers).
 *
 * `view` may be undefined while the query is loading: the hooks are called
 * unconditionally (rules of hooks) and every action guards on the view, so a
 * surface can wire its buttons before the first answer arrives and they simply
 * do nothing until it does.
 */
export function useGameActions(view: GameView | undefined) {
  const respond = useGameRespond();
  const move = useGameMove();
  const rematch = useGameRematch();
  const resign = useGameResign();

  /** The cell whose move is in flight — painted now, reconciled by the answer. */
  const [pendingCell, setPendingCell] = useState<number | null>(null);

  const play = (cell: number) => {
    if (!view || view.status !== "active" || pendingCell !== null || move.isPending) return;
    if (view.yourSeat === null || view.turnSeat !== view.yourSeat) return;
    setPendingCell(cell);
    move.mutate(
      { gameId: view.id, move: { cell } },
      {
        onSettled: () => setPendingCell(null),
        onError: (err) => {
          toast.error(err instanceof Error ? err.message : "Couldn't play that move");
        },
      }
    );
  };

  const answer = (action: "accept" | "decline") => {
    if (!view) return;
    respond.mutate(
      { gameId: view.id, action },
      {
        onError: (err) => {
          toast.error(err instanceof Error ? err.message : "Couldn't answer the invite");
        },
      }
    );
  };

  const proposeRematch = () => {
    if (!view) return;
    rematch.mutate(
      { gameId: view.id },
      {
        onError: (err) => {
          toast.error(err instanceof Error ? err.message : "Couldn't propose a rematch");
        },
      }
    );
  };

  /** Concede an active game. The server records it as a finished loss. */
  const giveUp = () => {
    if (!view || view.status !== "active") return;
    resign.mutate(view.id, {
      onError: (err) => {
        toast.error(err instanceof Error ? err.message : "Couldn't resign");
      },
    });
  };

  const playable =
    !!view &&
    view.status === "active" &&
    view.yourSeat !== null &&
    view.turnSeat === view.yourSeat &&
    pendingCell === null &&
    !move.isPending;

  const invited = view?.status === "invited";
  const isInvitee = invited && view !== undefined && view.createdBySeat !== view.yourSeat;

  return { respond, move, rematch, resign, pendingCell, play, answer, proposeRematch, giveUp, playable, isInvitee };
}
