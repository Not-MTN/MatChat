"use client";
import { Trans as PersianText, useT as usePersianText } from "@/lib/i18n";
import React, { useRef, useState } from "react";
import { toast } from "sonner";
import { useCreatePoll } from "@/lib/chat-queries";
import { Modal } from "@/components/ui/Modal";

/**
 * Compose a poll: the question, 2–10 options, and whether more than one may be
 * picked.
 *
 * The server re-checks every one of these rules (createPollSchema) — this screen
 * is the shape of the request, not its authority. The two that the user can
 * actually get wrong have their reasons written where the choice is made: the
 * option floor ("a poll of one option is a statement, not a question") and the
 * multi-select switch, which cannot be changed after the poll is sent.
 *
 * An empty option row is simply not sent, so a half-typed fifth row does not fail
 * the whole poll; only the rows with text count, and fewer than two of them leaves
 * the Send button inert. Pressing Enter in an option row adds the next row, which
 * is the fastest way to type three answers in a row.
 */
export function CreatePollModal({
  open,
  chatId,
  onClose,
  onCreated,
}: {
  open: boolean;
  chatId: string;
  onClose: () => void;
  /** Handed the created poll's ids so the caller can scroll to its bubble. */
  onCreated: (result: { pollId: string; messageId: string }) => void;
}) {
  return (
    <Modal open={open} onClose={onClose} size="md">
      {open && <Body chatId={chatId} onClose={onClose} onCreated={onCreated} />}
    </Modal>
  );
}

const MAX_OPTIONS = 10;

function Body({
  chatId,
  onClose,
  onCreated,
}: {
  chatId: string;
  onClose: () => void;
  onCreated: (result: { pollId: string; messageId: string }) => void;
}) {
  const translateStaticLabel = usePersianText();
  const [question, setQuestion] = useState("");
  const [options, setOptions] = useState<string[]>(["", ""]);
  const [allowMultiple, setAllowMultiple] = useState(false);
  const [anonymous, setAnonymous] = useState(false);
  const [closesAt, setClosesAt] = useState("");
  const listRef = useRef<HTMLDivElement | null>(null);
  const create = useCreatePoll();

  const filled = options.map((o) => o.trim()).filter(Boolean);
  const canSend = question.trim().length >= 3 && filled.length >= 2 && !create.isPending;

  const setOption = (index: number, value: string) => {
    setOptions((prev) => prev.map((o, i) => (i === index ? value : o)));
  };

  const addOption = () => {
    setOptions((prev) => (prev.length >= MAX_OPTIONS ? prev : [...prev, ""]));
    // Focus lands on the row that was just added, so typing continues without a
    // reach back to the pointer.
    requestAnimationFrame(() => {
      const rows = listRef.current?.querySelectorAll("input");
      rows?.[rows.length - 1]?.focus();
    });
  };

  const submit = () => {
    if (!canSend) return;
    const instant = closesAt ? new Date(closesAt) : null;
    if (instant && (!Number.isFinite(instant.getTime()) || instant.getTime() <= Date.now() + 30_000)) {
      toast.error(translateStaticLabel("Choose a closing time at least 30 seconds from now.")); return;
    }
    const payload = { chatId, question: question.trim(), options: filled, allowMultiple, anonymous, closesAt: instant?.toISOString() ?? null };
    create.mutate(payload, {
      onSuccess: (result) => {
        onCreated({ pollId: result.pollId, messageId: result.messageId });
        onClose();
      },
      onError: (err) => toast.error(err instanceof Error ? err.message : "Couldn't create the poll"),
    });
  };

  return (
    <div className="flex flex-col">
      <div className="border-b border-line/60 px-4 py-3">
        <h2 className="text-[15px] font-semibold text-ink"><PersianText text={"New poll"} /></h2>
        <p className="mt-0.5 text-xs text-mist">
          <PersianText text={"Everyone in this chat can vote once. The result stays visible after it closes."} />
        </p>
      </div>

      <div className="px-4 py-3">
        <label className="mb-1.5 block text-xs font-medium text-mist" htmlFor="poll-question">
          <PersianText text={"Question"} />
        </label>
        <input
          id="poll-question"
          value={question}
          onChange={(e) => setQuestion(e.target.value.slice(0, 200))}
          maxLength={200}
          dir="auto" placeholder={translateStaticLabel("What should we do on Friday?")}
          autoFocus
          className="mc-input"
        />

        <label className="mb-1.5 mt-4 block text-xs font-medium text-mist"><PersianText text={"Options"} /></label>
        <div ref={listRef} className="flex flex-col gap-2">
          {options.map((value, index) => (
            <div key={index} className="flex items-center gap-2">
              <input
                value={value}
                onChange={(e) => setOption(index, e.target.value.slice(0, 100))}
                maxLength={100}
                placeholder={`${translateStaticLabel("Option")} ${index + 1}`}
                aria-label={`${translateStaticLabel("Option")} ${index + 1}`}
                onKeyDown={(e) => {
                  if (e.key !== "Enter") return;
                  e.preventDefault();
                  // Enter on the last row adds another; otherwise it moves on.
                  if (index === options.length - 1 && options.length < MAX_OPTIONS) addOption();
                  else listRef.current?.querySelectorAll("input")[index + 1]?.focus();
                }}
                dir="auto" className="mc-input"
              />
              {/* The first two rows have no remove button: a poll needs both. */}
              {options.length > 2 && (
                <button
                  type="button"
                  onClick={() => setOptions((prev) => prev.filter((_, i) => i !== index))}
                  aria-label={`${translateStaticLabel("Remove option")} ${index + 1}`}
                  className="shrink-0 rounded-lg px-2 py-1 text-lg leading-none text-mist transition-colors hover:text-ink"
                >
                  ×
                </button>
              )}
            </div>
          ))}
        </div>

        <button
          type="button"
          onClick={addOption}
          disabled={options.length >= MAX_OPTIONS}
          className="mt-2 text-[13px] font-semibold text-accent transition-colors hover:underline disabled:opacity-40"
        >
          <PersianText text={"+ Add option"} />
        </button>

        <label className="mt-4 flex cursor-pointer items-start gap-2.5 rounded-xl border border-line/60 bg-panel-2/70 p-3 transition-colors hover:bg-panel-2">
          <input
            type="checkbox"
            checked={allowMultiple}
            onChange={(e) => setAllowMultiple(e.target.checked)}
            className="mt-0.5 h-4 w-4 shrink-0 accent-[var(--accent)]"
          />
          <span className="min-w-0">
            <span className="block text-[13px] font-semibold text-ink"><PersianText text={"Allow multiple answers"} /></span>
            <span className="block text-[11px] leading-snug text-mist">
              <PersianText text={"Voters may pick more than one option. This can't be changed afterwards."} />
            </span>
          </span>
        </label>
        <label className="mt-3 flex items-start gap-2.5 rounded-xl border border-line/60 bg-panel-2/70 p-3">
          <input type="checkbox" checked={anonymous} onChange={(e) => setAnonymous(e.target.checked)} className="mt-0.5 h-4 w-4 accent-[var(--accent)]" />
          <span><span className="block text-sm font-semibold text-ink"><PersianText text="Hide who voted" /></span>
            <span className="block text-xs text-mist"><PersianText text="Off: members see which options each person picked. On: only the counts are shown. The server still records ballots to enforce one vote per person, and this can't be changed afterwards." /></span></span>
        </label>
        <label htmlFor="poll-closes-at" className="mt-3 block text-xs text-mist"><PersianText text="Closing time (optional)" /></label>
        <input id="poll-closes-at" type="datetime-local" value={closesAt} onChange={(e) => setClosesAt(e.target.value)} className="mc-input mt-1" />
      </div>

      <div className="border-t border-line/60 px-4 py-3">
        <button
          onClick={submit}
          disabled={!canSend}
          className="w-full rounded-xl bg-gradient-to-r from-accent to-accent-strong py-3 text-[15px] font-semibold text-white shadow-md transition-colors hover:shadow-lg active:scale-[0.99] disabled:opacity-50"
        >
          {translateStaticLabel(create.isPending ? "Creating…" : "Create poll")}
        </button>
        {question.trim().length > 0 && question.trim().length < 3 && (
          <p className="mt-2 text-center text-[11px] text-mist"><PersianText text={"Ask a real question."} /></p>
        )}
        {question.trim().length >= 3 && filled.length < 2 && (
          <p className="mt-2 text-center text-[11px] text-mist">
            <PersianText text={"A poll needs at least two options."} />
          </p>
        )}
      </div>
    </div>
  );
}
