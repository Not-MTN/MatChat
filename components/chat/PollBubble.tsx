"use client";
import { useFormat, useT as useUiText } from "@/lib/i18n";
import { Trans as PersianText } from "@/lib/i18n";
import React, { useEffect, useState } from "react";
import { toastBad } from "@/lib/ui-toast";
import { pollRefFromMessage, type MessageRow } from "@/lib/chat-format";
import { usePoll, usePollClose, usePollVote } from "@/lib/chat-queries";
import { CheckMini, Spinner } from "./icons";

/**
 * A poll inside a message bubble: the question, the options with their bars, and
 * the one control that ends it.
 *
 * ── WHAT IS DRAWN FROM WHERE ────────────────────────────────────────────────
 * The question, the option labels and the multi-select rule come from the message
 * row the thread already has, so the bubble is complete the moment the message is
 * on screen. The numbers — votes per option, how many people voted, my own ballot,
 * whether it is closed — come from the poll's own query (usePoll). That split is
 * what makes a vote cost one request instead of a thread refetch, and it is why a
 * poll with no tally yet still reads as a poll rather than as a blank bubble.
 *
 * ── WHY THE BALLOT IS SENT WHOLE ────────────────────────────────────────────
 * A tap does not send "toggle option 2"; it sends the ballot the UI now shows
 * (`[2]`, or `[]` to retract). A delta would make a lost response and a lost vote
 * indistinguishable, and the client would have to reconcile against a tally whose
 * writes it cannot see. The server answers with the recounted poll, which the
 * mutation writes straight into the cache — so the voter sees the true numbers
 * immediately, and everyone else gets them from the realtime frame.
 *
 * A single-choice poll votes on tap (one tap, one ballot — the messenger gesture);
 * a multi-select poll accumulates a selection locally and sends it on "Vote",
 * because there is no moment at which a half-built selection is a ballot.
 */
export function PollBubble({ message, mine }: { message: MessageRow; mine: boolean }) {
  const localizedUi = useUiText();
  const fmt = useFormat();
  // The row's own copy of the poll; null means this is not a poll we can draw
  // (a malformed metadata object renders nothing rather than a broken bubble).
  const ref = pollRefFromMessage(message);
  const query = usePoll(ref?.pollId ?? null);
  const vote = usePollVote();
  const close = usePollClose();

  /** A multi-select selection in progress. Null = showing the server's ballot. */
  const [pending, setPending] = useState<number[] | null>(null);

  const { refetch } = query;
  useEffect(() => {
    const closesAt = query.data?.closesAt;
    if (!closesAt || query.data?.closedAt) return;
    const wait = new Date(closesAt).getTime() - Date.now();
    // Long timers overflow browsers; focus/reconnect will refresh long-lived polls.
    if (wait < 0 || wait > 2_147_000_000) return;
    const timer = window.setTimeout(() => void refetch(), wait + 100);
    return () => window.clearTimeout(timer);
  }, [query.data?.closesAt, query.data?.closedAt, refetch]);

  if (!ref) return null;

  const poll = query.data;
  const question = ref.question ?? poll?.question ?? "";
  const options = poll?.options ?? ref.options.map((o) => ({ ...o, votes: 0 }));
  const myVotes = pending ?? poll?.myVotes ?? [];
  const closed = !!poll?.closedAt;
  // Nothing may be sent before the tally has answered: "my votes" is part of the
  // ballot, and voting blind could retract a choice the voter made earlier.
  const ready = !!poll;
  const canVote = ready && !closed && !vote.isPending;
  const totalVoters = poll?.totalVoters ?? 0;

  const pick = (index: number) => {
    if (!canVote) return;
    const selectedNow = myVotes.includes(index);
    if (ref.allowMultiple) {
      // The update is a FUNCTION of the previous selection, not of the render
      // this closure captured: two taps that land in the same React batch (a
      // quick double tap) would otherwise both start from the same ballot and
      // the first pick would be silently dropped.
      setPending((prev) => {
        const base = prev ?? poll?.myVotes ?? [];
        return base.includes(index) ? base.filter((i) => i !== index) : [...base, index];
      });
      return;
    }
    // Single choice: the tap IS the ballot. Tapping the option already chosen
    // retracts it, which is the only way back to "I would rather not say" that
    // does not need its own button.
    submit(selectedNow ? [] : [index]);
  };

  const submit = (ballot: number[]) => {
    vote.mutate(
      { pollId: ref.pollId, options: ballot },
      {
        onSuccess: () => setPending(null),
        onError: (err) => {
          setPending(null);
          toastBad(err instanceof Error ? err.message : "Couldn't record your vote");
        },
      }
    );
  };

  const dirty =
    pending !== null &&
    (pending.length !== (poll?.myVotes.length ?? 0) ||
      pending.some((index) => !poll?.myVotes.includes(index)));
  const leader = options.reduce((best, option) => (option.votes > best ? option.votes : best), 0);

  return (
    <div className="flex w-[min(290px,78vw)] flex-col gap-1.5" data-poll={ref.pollId}>
      {question ? (
        <p className="mb-0.5 whitespace-pre-wrap break-words text-[15px] font-semibold leading-snug text-inherit">
          {question}
        </p>
      ) : (
        <p className="mb-0.5 text-[15px] font-semibold leading-snug text-inherit"><PersianText text={"Poll"} /></p>
      )}

      {query.isError ? (
        <div className="rounded-lg border border-line bg-black/10 px-2.5 py-2">
          <p className="text-[13px] text-inherit"><PersianText text={"The results couldn't be loaded."} /></p>
          <button
            type="button"
            onClick={() => void query.refetch()}
            className="mt-1 text-[13px] font-semibold text-accent hover:underline"
          >
            <PersianText text={"Try again"} />
          </button>
        </div>
      ) : (
        <div
          role={ref.allowMultiple ? "group" : "radiogroup"}
          aria-label={question || "Poll"}
          className="flex flex-col gap-1.5"
        >
          {options.map((option) => {
            const selected = myVotes.includes(option.index);
            const percent = totalVoters > 0 ? Math.round((option.votes / totalVoters) * 100) : 0;
            const winning = closed && leader > 0 && option.votes === leader;
            // Named ballots exist only for a poll that is not anonymous; the
            // server sends an empty map otherwise, so this is the whole rule.
            const voters = poll?.votersByOption?.[option.index] ?? [];
            return (
              <div key={option.index} className="flex flex-col gap-0.5">
                <button
                  type="button"
                  disabled={!canVote}
                  onClick={() => pick(option.index)}
                  aria-checked={selected}
                  role={ref.allowMultiple ? "checkbox" : "radio"}
                  className={`media-well relative flex w-full items-center gap-2 overflow-hidden rounded-lg border px-2.5 py-2 text-start transition-colors ${
                    mine ? "border-white/15" : "border-line"
                  } ${canVote ? "bg-black/10 hover:bg-black/20" : "bg-black/10"} ${
                    selected ? "ring-1 ring-current" : ""
                  }`}
                >
                  {/* The bar is decoration: the label and the count beside it are
                      the accessible content, so a screen reader is not read a
                      percentage it has no use for. */}
                  <span
                    aria-hidden
                    className="media-track absolute inset-0 bg-black/15"
                    style={{ borderRadius: "inherit" }}
                  />
                  {percent > 0 && (
                    <span
                      aria-hidden
                      className={`media-fill absolute inset-y-0 start-0 ${mine ? "bg-white/20" : "bg-accent/25"}`}
                      style={{ width: `${percent}%`, borderRadius: "inherit" }}
                    />
                  )}
                  <span
                    aria-hidden
                    className={`relative flex h-4 w-4 shrink-0 items-center justify-center rounded-full border ${
                      selected ? "border-current bg-current/20" : "border-current/40"
                    }`}
                  >
                    {selected && <CheckMini />}
                  </span>
                  <span
                    className={`relative min-w-0 flex-1 break-words text-[14px] leading-snug text-inherit ${
                      winning ? "font-bold" : "font-medium"
                    }`}
                  >
                    {option.label}
                  </span>
                  <span
                    className={`relative shrink-0 text-[11px] tabular-nums ${
                      mine ? "text-out-meta" : "text-mist/80"
                    }`}
                  >
                    {ready ? option.votes : "–"}
                  </span>
                </button>
                {/* Names sit under the option rather than inside the button: the
                    row is the vote control, and a reader tabbing through a
                    radiogroup should not be read a guest list for each choice. */}
                {voters.length > 0 && (
                  <p className="px-2.5 text-[11px] leading-snug text-mist/90" data-poll-voters-for={option.index}>
                    {voters.map((voter) => voter.name).join(", ")}
                    {poll?.votersTruncated ? "…" : ""}
                  </p>
                )}
              </div>
            );
          })}
        </div>
      )}

      {ref.allowMultiple && dirty && !closed ? (
        <button
          type="button"
          onClick={() => submit(pending ?? [])}
          disabled={vote.isPending}
          className="rounded-lg bg-accent px-2.5 py-1.5 text-[13px] font-semibold text-white transition-colors hover:bg-accent-strong disabled:opacity-50"
        >
          {vote.isPending ? localizedUi("Saving…") : pending && pending.length === 0 ? localizedUi("Retract vote") : localizedUi("Vote")}
        </button>
      ) : null}

      {poll?.anonymous && <span className="text-[11px] text-mist"><PersianText text="Anonymous to other members" /></span>}
      {poll?.closesAt && !closed && <span className="text-[11px] text-mist"><PersianText text="Closes" /> {fmt.dateTime(poll.closesAt)}</span>}
      <div className="flex items-center gap-2 text-[11px] leading-none">
        <span className={mine ? "text-out-meta" : "text-mist/80"} data-poll-voters="">
          {!ready && query.isLoading ? (
            <span className="inline-flex items-center gap-1">
              <Spinner className="h-3 w-3" /> <PersianText text={"counting"} />
            </span>
          ) : totalVoters === 1 ? (
            localizedUi("1 vote")
          ) : (
            `${totalVoters} votes`
          )}
        </span>
        {closed && (
          <span
            className={`rounded-full px-1.5 py-0.5 font-semibold ${
              mine ? "bg-white/15 text-out-meta" : "bg-accent/15 text-accent"
            }`}
          >
            <PersianText text={"Closed"} />
          </span>
        )}
        {/*
          Only the creator may close it, and the server decides that — this is the
          button's reason to exist, not its authority. It is a text button rather
          than an icon so a first-time reader does not have to guess what it does,
          and it disappears once the poll is closed: there is no reopen.
        */}
        {mine && ready && !closed && (
          <button
            type="button"
            onClick={() =>
              close.mutate(ref.pollId, {
                onError: (err) =>
                  toastBad(err instanceof Error ? err.message : "Couldn't close the poll"),
              })
            }
            disabled={close.isPending}
            className="ms-auto font-semibold text-accent transition-colors hover:underline disabled:opacity-50"
          >
            {close.isPending ? localizedUi("Closing…") : localizedUi("Close poll")}
          </button>
        )}
      </div>
    </div>
  );
}
