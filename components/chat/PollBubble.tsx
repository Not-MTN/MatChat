"use client";
import React, { useState } from "react";
import { toast } from "sonner";
import { usePoll, usePollClose, usePollVote } from "@/lib/chat-queries";
import type { PollRef } from "@/lib/chat-format";

/**
 * The poll inside a message bubble.
 *
 * It renders from `pollRef` — the labels snapshotted on the message row — before
 * its tally query has answered, so opening a chat with three old polls is three
 * complete bubbles and three small background requests, not three blank boxes that
 * pop. If the tally never arrives (a poll deleted under a stale tab), the bubble
 * still shows the question and says so, instead of an empty frame.
 *
 * Voting is optimistic in the gentlest sense: the client waits for the server's
 * answer, because a poll you think you won and did not is worse than a poll that
 * took 80 ms to register. The server's tally is written straight into the cache.
 */
export function PollBubble({ pollRef, mine }: { pollRef: PollRef; mine: boolean }) {
  const { data: poll, isError } = usePoll(pollRef.pollId);
  const vote = usePollVote();
  const close = usePollClose();
  // Which option the tap is *aimed* at, so the box can fill in before the answer.
  const [pending, setPending] = useState<number | null>(null);

  const closed = !!poll?.closedAt;
  const selected = new Set(poll?.myVotes ?? []);
  const total = poll?.totalVoters ?? 0;
  // The server's copy wins if it has one; the row's own text is enough to draw
  // the bubble meanwhile, which is the whole point of storing the snapshot.
  const question = poll?.question ?? pollRef.question;

  const toggle = (index: number) => {
    if (closed || vote.isPending) return;
    let next: number[];
    if (pollRef.allowMultiple) {
      next = selected.has(index) ? [...selected].filter((i) => i !== index) : [...selected, index];
    } else {
      // Tapping the marked box again retracts: "never mind" is the most common
      // second thought, and a poll that cannot be retracted is a poll people
      // reload the page to fix.
      next = selected.size === 1 && selected.has(index) ? [] : [index];
    }
    setPending(index);
    vote.mutate(
      { pollId: pollRef.pollId, options: next },
      {
        onSuccess: () => setPending(null),
        onError: (err) => {
          setPending(null);
          toast.error(err instanceof Error ? err.message : "Could not record your vote");
        },
      }
    );
  };

  return (
    <div className="w-[min(360px,70vw)] min-w-0 select-none">
      <div className="mb-1 flex items-center gap-1.5 text-[11px] font-bold uppercase tracking-wide opacity-70">
        <PollGlyph />
        Poll
      </div>
      {question ? <div className="mb-2 text-[15px] font-semibold leading-snug">{question}</div> : null}

      <div className="space-y-1">
        {pollRef.options.map((option) => {
          const votes = poll?.options.find((o) => o.index === option.index)?.votes ?? 0;
          const share = total > 0 ? Math.round((votes / total) * 100) : 0;
          const isMine = selected.has(option.index);
          const dim = pending === option.index;
          return (
            <button
              key={option.index}
              type="button"
              onClick={() => toggle(option.index)}
              disabled={closed || vote.isPending}
              aria-pressed={isMine}
              className={`relative block w-full overflow-hidden rounded-xl px-2 py-1.5 text-left text-[14px] leading-snug transition-opacity ${
                closed ? "cursor-default" : "hover:bg-black/5"
              } ${dim ? "opacity-60" : ""}`}
            >
              {total > 0 && (
                <span
                  className="absolute inset-y-0 left-0 rounded-xl bg-black/10"
                  style={{ width: `${closed || isMine ? share : Math.min(share, 100)}%` }}
                  aria-hidden
                />
              )}
              <span className="relative flex items-center gap-2">
                <Mark checked={isMine} multiple={pollRef.allowMultiple} />
                <span className="min-w-0 flex-1 truncate">{option.label}</span>
                {poll ? <span className="shrink-0 text-[12px] font-semibold tabular-nums opacity-80">{share}%</span> : null}
              </span>
            </button>
          );
        })}
      </div>

      <div className="mt-1.5 flex items-center justify-between gap-2 text-[11px] opacity-75">
        <span>
          {isError
            ? "Votes unavailable right now"
            : total === 0
              ? pollRef.allowMultiple
                ? "No votes yet — choose any option"
                : "No votes yet"
              : `${total} ${total === 1 ? "vote" : "votes"}`}
          {closed ? " · closed" : ""}
        </span>
        {mine && !closed ? (
          <button
            type="button"
            onClick={() =>
              close.mutate(pollRef.pollId, {
                onError: (err) => toast.error(err instanceof Error ? err.message : "Could not close the poll"),
              })
            }
            className="rounded-lg px-1.5 py-0.5 font-semibold underline-offset-2 hover:bg-black/10 hover:underline"
          >
            End poll
          </button>
        ) : null}
      </div>
    </div>
  );
}

function PollGlyph() {
  return (
    <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.4" strokeLinecap="round" aria-hidden>
      <path d="M5 20V10M12 20V4M19 20v-7" />
    </svg>
  );
}

function Mark({ checked, multiple }: { checked: boolean; multiple: boolean }) {
  return (
    <span
      className={`flex h-[15px] w-[15px] shrink-0 items-center justify-center border ${
        multiple ? "rounded-[5px]" : "rounded-full"
      } ${checked ? "border-current bg-current/20" : "border-current/45"}`}
      aria-hidden
    >
      {checked ? (
        <svg width="10" height="10" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="3.2" strokeLinecap="round">
          <path d="M20 6 9 17l-5-5" />
        </svg>
      ) : null}
    </span>
  );
}
