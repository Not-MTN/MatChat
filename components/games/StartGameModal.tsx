"use client";
import { Trans as PersianText } from "@/lib/i18n";
import React, { useState } from "react";
import { toastBad, toastInfo } from "@/lib/ui-toast";
import { Modal } from "@/components/ui/Modal";
import { userLabel, type ChatSummary } from "@/lib/chat-format";
import { GAME_KINDS, engineFor, kindIcon, kindLabel, seatRangeOf } from "@/lib/games";
import { hasBot } from "@/lib/games/ai";
import {
  BOT_MODES,
  BOT_MODE_LABEL,
  type BotMode,
} from "@/lib/games/bot";
import { isBotUser } from "@/lib/games/bot";
import { useGameChallenge } from "@/lib/games/client";

/**
 * "Which game?" — the whole picker.
 *
 * One row per kind in the LIVE registry (icon + label from the engine, so
 * adding a game adds a row here without editing this file), one tap sends the
 * invite. There is no board preview and no settings: a challenge is a question
 * ("want to play?"), and the answer is the other person's — every choice after
 * that (accept, first move, rematch) happens in the card the invite creates.
 *
 * Against the COMPUTER the question has no one to ask: the bot accepts in the
 * same request, so the sheet instead asks for a difficulty (the four tiers),
 * and only lists kinds the bot can actually play — a kind without a bot would
 * render a menu item that always fails.
 *
 * The clientKey is minted once per opening of the sheet and REUSED across
 * retries: that is the whole point of the key — a tap that timed out and a tap
 * again are the same intent, and the server's idempotency turns the second one
 * into a replay of the first instead of a duplicate invite.
 */
export function StartGameModal({
  open,
  chat,
  onClose,
  onJump,
}: {
  open: boolean;
  /** The chat the challenge would anchor to; the sheet decides eligibility. */
  chat: ChatSummary | null;
  onClose: () => void;
  /** Handed the new card's message id so the caller can scroll the thread to it. */
  onJump: (messageId: string) => void;
}) {
  // Eligibility lives HERE rather than at the call site: a game is a two-person
  // session anchored to a DIRECT chat, so a group, channel or secret chat
  // renders nothing (the server would refuse the challenge anyway — the same
  // "no door that cannot open" rule as the attach-menu entry). Keeping the
  // decision in one component is also what keeps ChatWindow's footprint at a
  // prop and a render, inside its line budget.
  const peer = chat?.type === "direct" ? chat.peer : null;
  if (!peer) return null;
  return (
    <Modal open={open} onClose={onClose} size="sm">
      {open && (
        <Body
          opponentId={peer.id}
          opponentName={userLabel({
            name: peer.name,
            displayName: peer.displayName,
            username: peer.username,
          })}
          onClose={onClose}
          onCreated={(result) => onJump(result.messageId)}
        />
      )}
    </Modal>
  );
}

function Body({
  opponentId,
  opponentName,
  onClose,
  onCreated,
}: {
  opponentId: string;
  opponentName: string;
  onClose: () => void;
  onCreated: (result: { gameId: string; messageId: string }) => void;
}) {
  const challenge = useGameChallenge();
  // One key per sheet opening — see the docstring; useState's initializer runs
  // once per mount, and the sheet unmounts on close.
  const [clientKey] = useState(() => crypto.randomUUID());
  const [picked, setPicked] = useState<string | null>(null);
  /** The kind whose difficulty row is expanded (computer games only). */
  const [modePick, setModePick] = useState<string | null>(null);

  /**
   * WHO THIS SHEET CAN CHALLENGE. It is anchored to a direct chat, so it can
   * name exactly ONE opponent — and a challenge to a game whose table starts
   * above two seats is a request the server refuses. That is why the four-seat
   * kinds are not listed here: a menu item that always fails is worse than an
   * absent one, and the hub's "New game" sheet, which knows how many people a
   * kind needs, is where those games start. A host-sized table (a RANGE whose
   * minimum is two, like Estates) IS listed — one opponent is a legal table
   * for it. The list still comes from the registry (`GAME_KINDS`, normalized
   * through `seatRangeOf`), honoring the engine's own `uiPlayable` gate (a
   * kind registered ahead of its board, like Estates, stays off every menu
   * until its surface ships), so a new 1v1-capable game appears here without
   * an edit.
   *
   * Against the computer the list narrows further: only kinds with a registered
   * bot, because the bot's "accept" is the deployment itself and a kind it
   * cannot play would create a game nobody can ever answer.
   */
  const againstBot = isBotUser(opponentId);
  const offered = GAME_KINDS.filter(
    (kind) =>
      engineFor(kind)!.uiPlayable !== false &&
      seatRangeOf(engineFor(kind)).min <= 2 &&
      (!againstBot || hasBot(kind))
  );

  const send = (kind: string, mode?: BotMode) => {
    if (challenge.isPending) return;
    setPicked(kind);
    challenge.mutate(
      { opponentId, kind, aiMode: mode, clientKey },
      {
        onSuccess: (result) => {
          onCreated({ gameId: result.game.id, messageId: result.message.id });
          if (result.game.status === "active" && typeof window !== "undefined") {
            window.dispatchEvent(
              new window.CustomEvent("matchat:open-game", { detail: { gameId: result.game.id } })
            );
          }
          if (result.existed) {
            toastInfo("That invite was already sent — here it is.");
          }
        },
        onError: (err) => {
          setPicked(null);
          toastBad(err instanceof Error ? err.message : "Couldn't send the invite");
        },
      }
    );
  };

  return (
    <div className="flex flex-col gap-1">
      <h2 className="px-1 pb-1 text-[15px] font-semibold text-ink">
        <PersianText text={"Challenge"} /> {opponentName}
      </h2>
      <p className="px-1 pb-2 text-[12px] text-mist">
        {againstBot
          ? "The computer accepts instantly — pick a difficulty to start."
          : "They'll get an invite in this chat. Nothing starts until they accept."}
      </p>
      {offered.map((kind) => {
        const botKind = againstBot && hasBot(kind);
        return (
          <React.Fragment key={kind}>
            <button
              type="button"
              onClick={() =>
                botKind
                  ? setModePick(modePick === kind ? null : kind)
                  : send(kind)
              }
              disabled={challenge.isPending}
              // Named for what the press DOES, the way a sticker tile is
              // ("Send 🎉 sticker"): a human row sends, a computer row opens
              // the difficulty choice under it.
              aria-label={
                botKind
                  ? `Choose a difficulty for ${kindLabel(kind)}`
                  : `Send a ${kindLabel(kind)} challenge`
              }
              className="flex items-center gap-2.5 rounded-lg px-2.5 py-2 text-start transition-colors hover:bg-black/10 disabled:opacity-50"
            >
              <span aria-hidden className="w-6 text-center text-[18px] leading-none">
                {kindIcon(kind)}
              </span>
              <span className="text-[14px] font-medium text-ink">{kindLabel(kind)}</span>
              {botKind && (
                <span className="ms-auto text-[12px] font-bold text-accent">
                  {modePick === kind ? "Close" : "Choose difficulty →"}
                </span>
              )}
              {!botKind && picked === kind && challenge.isPending && (
                <span className="ms-auto text-[12px] text-mist"><PersianText text={"Sending…"} /></span>
              )}
            </button>
            {botKind && modePick === kind && (
              <div className="ms-6 flex flex-col gap-1" data-testid="sheet-bot-modes">
                {BOT_MODES.map((mode) => (
                  <button
                    key={mode}
                    type="button"
                    disabled={challenge.isPending}
                    onClick={() => send(kind, mode)}
                    aria-label={`Play ${kindLabel(kind)} against the computer at ${BOT_MODE_LABEL[mode]}`}
                    data-testid={`sheet-bot-${mode}`}
                    className="flex items-center gap-2.5 rounded-lg bg-black/5 px-2.5 py-2 text-start transition-colors hover:bg-black/10 disabled:opacity-50"
                  >
                    <span className="text-[13px] font-semibold text-ink">
                      {BOT_MODE_LABEL[mode]}
                    </span>
                    {picked === kind && challenge.isPending && (
                      <span className="ms-auto text-[12px] text-mist"><PersianText text={"Starting…"} /></span>
                    )}
                  </button>
                ))}
              </div>
            )}
          </React.Fragment>
        );
      })}
      <button
        type="button"
        onClick={onClose}
        className="mt-1 self-end rounded-lg px-2.5 py-1.5 text-[13px] font-semibold text-mist transition-colors hover:bg-black/10"
      >
        <PersianText text={"Cancel"} />
      </button>
    </div>
  );
}
