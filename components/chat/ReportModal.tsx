"use client";
import React, { useCallback, useState } from "react";
import { toast } from "sonner";
import { Modal } from "@/components/ui/Modal";
import { REPORT_REASONS, useFileReport } from "@/lib/chat-queries";
import type { ReportTargetKind } from "@/lib/chat-queries";

/**
 * The state behind every "Report" affordance: what is being reported, and whether
 * the sheet is open. It is a hook rather than local state in ChatWindow because the
 * entry points are scattered (a message's menu, a profile sheet, later a channel's
 * info panel), and each of them should hold one line of wiring instead of its own
 * copy of the shape — a report target typed differently per caller is how a report
 * ends up about the wrong id.
 */
export function useReportTarget() {
  const [target, setTarget] = useState<ReportTarget | null>(null);
  const reportMessage = useCallback((message: { id: string; senderName?: string | null }) => {
    setTarget({
      kind: "message",
      id: message.id,
      label: message.senderName ? `a message from ${message.senderName}` : "a message",
    });
  }, []);
  return {
    target,
    open: !!target,
    close: () => setTarget(null),
    reportMessage,
    reportPerson: (userId: string, label: string) => setTarget({ kind: "user", id: userId, label }),
  };
}

export type ReportTarget = { kind: ReportTargetKind; id: string; label: string };

/**
 * Filing a report about a message, a person, or a chat.
 *
 * Two fields, and the reason list is fixed rather than free text: a queue a person
 * can sort, count and triage is a queue that gets worked, and a wall of prose is one
 * that gets ignored. The optional note is where the actual detail goes; it is read
 * by an operator and by nobody else — in particular it is never shown back to the
 * reported account, which is how "report" features turn into a harassment vector
 * when the target gets to see what was said.
 *
 * The reporter is told only that the report was received. Not the queue depth, not
 * whether others reported the same thing, not what the outcome was: each of those is
 * a fact about other people's accounts, and a moderation pipeline that leaks them
 * becomes a way to map who is being investigated.
 */
export function ReportModal({
  open,
  onClose,
  target,
}: {
  open: boolean;
  onClose: () => void;
  target: ReportTarget | null;
}) {
  const file = useFileReport();
  /*
   * Deliberately nothing is pre-selected. The obvious implementation — default the
   * radio group to its first entry — files a report under a category the reporter
   * never read, and a queue full of "spam" that only ever meant "I tapped send" is a
   * queue an operator stops trusting. One extra tap on the reporter's side buys a
   * reason that was actually chosen.
   */
  const [reason, setReason] = useState<string | null>(null);
  const [details, setDetails] = useState("");

  const submit = () => {
    if (!target || !reason) return;
    file.mutate(
      { targetType: target.kind, targetId: target.id, reason, details: details.trim() || undefined },
      {
        onSuccess: () => {
          setDetails("");
          onClose();
          toast("Report sent. An operator will review it.");
        },
        onError: (err) =>
          toast.error(err instanceof Error ? err.message : "Could not send that report"),
      }
    );
  };

  return (
    <Modal open={open && !!target} onClose={onClose} size="sm">
      <div className="w-full max-w-[420px] rounded-2xl border border-line bg-panel p-4">
        <h2 className="text-[16px] font-bold text-ink">Report</h2>
        <p className="mt-1 text-[13px] leading-snug text-mist">
          About {target?.kind === "message" ? "this message" : target?.kind === "chat" ? "this chat" : "this person"}
          {target?.label ? `: ${target.label}` : ""}. Reports are read by an operator, not by the account you are
          reporting.
        </p>

        <div className="mt-3 space-y-1" role="radiogroup" aria-label="Reason" aria-required="true">
          {REPORT_REASONS.map(([value, label]) => (
            <label
              key={value}
              className={`flex cursor-pointer items-center gap-2 rounded-xl px-2 py-1.5 text-[14px] transition-colors ${
                reason === value ? "bg-hover-2 text-ink" : "text-ink hover:bg-hover-2"
              }`}
            >
              <input
                type="radio"
                name="report-reason"
                checked={reason === value}
                onChange={() => setReason(value)}
                className="h-4 w-4 accent-[var(--color-accent)]"
              />
              {label}
            </label>
          ))}
        </div>

        {reason ? null : (
          <p className="mt-1 px-2 text-[12px] text-mist">Pick a reason — it decides who reads it first.</p>
        )}

        <textarea
          value={details}
          onChange={(e) => setDetails(e.target.value)}
          maxLength={500}
          rows={3}
          placeholder="Anything else an operator should know? (optional)"
          aria-label="Details for the operator"
          className="mc-input mt-3 w-full resize-none text-[14px]"
        />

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
            disabled={file.isPending || !reason}
            className="rounded-xl bg-danger px-3.5 py-2 text-[13.5px] font-semibold text-white disabled:opacity-50"
          >
            {file.isPending ? "Sending…" : "Send report"}
          </button>
        </div>
      </div>
    </Modal>
  );
}
