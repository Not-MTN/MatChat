"use client";
import React, { useState } from "react";
import { toast } from "sonner";
import { Modal } from "@/components/ui/Modal";
import { useCreatePoll } from "@/lib/chat-queries";

/**
 * Composing a poll: a question, two to ten options, and one rule.
 *
 * The only field with real logic is the option list, and the two decisions in it
 * are both about not losing what somebody typed:
 *
 *   • an empty row is never a validation error while you are still writing — it is
 *     dropped on submit, and the button says why it is disabled;
 *   • duplicate options are refused by the server (see `createPollSchema`), because
 *     two boxes that say the same thing split a vote in half, and the split is
 *     invisible in the result.
 *
 * `allowMultiple` is chosen here and enforced at the vote (see lib/polls.ts), not
 * remembered by this form — a poll's rules have to outlive the window that created
 * it, including the moment the author reloads the page.
 */
export function PollComposer({
  open,
  onClose,
  chatId,
  replyToId,
}: {
  open: boolean;
  onClose: () => void;
  chatId: string;
  replyToId?: string | null;
}) {
  const create = useCreatePoll();
  const [question, setQuestion] = useState("");
  const [options, setOptions] = useState<string[]>(["", ""]);
  const [allowMultiple, setAllowMultiple] = useState(false);

  const filled = options.map((o) => o.trim()).filter(Boolean);
  const questionOk = question.trim().length >= 3;
  const canSend = questionOk && filled.length >= 2 && !create.isPending;

  const reset = () => {
    setQuestion("");
    setOptions(["", ""]);
    setAllowMultiple(false);
  };

  const submit = () => {
    if (!canSend) return;
    create.mutate(
      {
        chatId,
        question: question.trim(),
        options: filled,
        allowMultiple,
        replyToId: replyToId ?? null,
        // One key per attempt, so a retry on a bad connection cannot ask the same
        // group the same question twice.
        clientKey: crypto.randomUUID(),
      },
      {
        onSuccess: () => {
          reset();
          onClose();
        },
        onError: (err) =>
          toast.error(err instanceof Error ? err.message : "Could not post the poll"),
      }
    );
  };

  return (
    <Modal open={open} onClose={onClose} size="sm">
      <div className="w-full max-w-[420px] rounded-2xl border border-line bg-panel p-4">
        <h2 className="text-[16px] font-bold text-ink">Create poll</h2>

        <label className="mt-3 block text-[12px] font-semibold uppercase tracking-wide text-mist">
          Question
        </label>
        <input
          value={question}
          onChange={(e) => setQuestion(e.target.value)}
          maxLength={200}
          autoFocus
          placeholder="Where should we eat?"
          className="mc-input mt-1"
        />

        <div className="mt-3 flex items-center justify-between">
          <span className="text-[12px] font-semibold uppercase tracking-wide text-mist">Options</span>
          {options.length < 10 && (
            <button
              type="button"
              onClick={() => setOptions([...options, ""])}
              className="rounded-lg px-2 py-1 text-[12.5px] font-semibold text-accent hover:bg-hover-2"
            >
              Add option
            </button>
          )}
        </div>

        <div className="mt-1 space-y-1.5">
          {options.map((option, index) => (
            <div key={index} className="flex items-center gap-2">
              <input
                value={option}
                onChange={(e) => setOptions(options.map((o, i) => (i === index ? e.target.value : o)))}
                maxLength={100}
                placeholder={`Option ${index + 1}`}
                className="mc-input flex-1"
              />
              {options.length > 2 && (
                <button
                  type="button"
                  onClick={() => setOptions(options.filter((_, i) => i !== index))}
                  aria-label={`Remove option ${index + 1}`}
                  className="flex h-7 w-7 shrink-0 items-center justify-center rounded-full text-mist hover:bg-hover-2 hover:text-ink"
                >
                  <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.4" strokeLinecap="round">
                    <path d="M18 6 6 18M6 6l12 12" />
                  </svg>
                </button>
              )}
            </div>
          ))}
        </div>

        <label className="mt-3 flex items-center gap-2 text-[13.5px] text-ink">
          <input
            type="checkbox"
            checked={allowMultiple}
            onChange={(e) => setAllowMultiple(e.target.checked)}
            className="h-4 w-4 accent-[var(--color-accent)]"
          />
          Allow more than one answer
        </label>

        <p className="mt-2 text-[12px] leading-snug text-mist">
          {filled.length < 2
            ? "Two options at least — a yes/no question counts."
            : `Votes are counted per person, and everyone in the chat can see the tally.`}
        </p>

        <div className="mt-3 flex justify-end gap-2">
          <button
            type="button"
            onClick={onClose}
            className="rounded-xl px-3 py-2 text-[13.5px] font-semibold text-mist hover:bg-hover-2 hover:text-ink"
          >
            Cancel
          </button>
          <button
            type="button"
            onClick={submit}
            disabled={!canSend}
            className="rounded-xl bg-accent px-3.5 py-2 text-[13.5px] font-semibold text-white disabled:opacity-50"
          >
            {create.isPending ? "Posting…" : "Post poll"}
          </button>
        </div>
      </div>
    </Modal>
  );
}
