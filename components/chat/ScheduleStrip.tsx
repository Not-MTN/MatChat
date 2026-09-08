"use client";
import React, { useState } from "react";
import { toast } from "sonner";
import {
  useCancelScheduled,
  useScheduleMessage,
  useScheduledMessages,
  type ScheduledEntry,
} from "@/lib/chat-queries";

/**
 * The strip above the composer that owns everything about queued sends: what is
 * waiting, when it will go, and the form that adds one.
 *
 * It lives outside ChatWindow for the reason the file size is a checked property:
 * ChatWindow coordinates a thread, and a schedule editor is a form with its own
 * rules (an absolute instant, a local wall-clock value, a floor of one minute).
 * Keeping it here means those rules can be read, and changed, without wading
 * through scroll pins and upload state.
 *
 * `onSubmit` receives the raw `datetime-local` string rather than a Date: the
 * caller owns the zone arithmetic and the rejection of a time that is too close,
 * so the "why did my schedule not take" answer lives in one place.
 */
export function useScheduleComposer(
  chatId: string,
  draft: string,
  replyToId: string | null,
  onQueued: () => void
) {
  const [open, setOpen] = useState(false);
  const [value, setValue] = useState("");
  const schedule = useScheduleMessage(chatId);
  const cancelQueued = useCancelScheduled(chatId);
  const { data: queuedData } = useScheduledMessages(chatId);
  const queued = queuedData?.scheduled ?? [];

  /**
   * Queue what is in the box for later, then clear the box — the message is no
   * longer a draft, it is a promise the server holds.
   *
   * The one-minute floor is not a preference: the sweep that delivers these runs on
   * a cron whose finest useful granularity is a minute, so "send in ten seconds"
   * would silently miss, and a silent miss is the failure people remember. The input
   * is `datetime-local`, a wall clock in the viewer's zone, and the value is sent as
   * an absolute instant — so a laptop closed on a train and opened in another zone
   * still fires at the moment that was chosen.
   */
  const submit = (raw: string) => {
    const text = draft.trim();
    if (!text) return;
    const when = new Date(raw);
    if (Number.isNaN(when.getTime())) {
      toast.error("Pick a date and time");
      return;
    }
    if (when.getTime() - Date.now() < 60_000) {
      toast.error("Choose a time at least a minute ahead");
      return;
    }
    schedule.mutate(
      { content: text, scheduledAt: when.toISOString(), replyToId },
      {
        onSuccess: () => {
          onQueued();
          setOpen(false);
          setValue("");
          toast.success(`Scheduled for ${formatWhen(when)}`);
        },
        onError: (err) => toast.error(err instanceof Error ? err.message : "Could not schedule that"),
      }
    );
  };

  return {
    open,
    /** The composer's clock button pre-fills fifteen minutes out — the time most
     *  "later" means, and never a value the submit path would refuse. */
    toggle: () => {
      const turning = !open;
      if (turning && !value) setValue(localInputValue(new Date(Date.now() + 15 * 60_000)));
      setOpen(turning);
    },
    strip: (
      <ScheduleStripView
        queued={queued}
        open={open}
        value={value}
        canSubmit={!!draft.trim()}
        pending={schedule.isPending}
        onValueChange={setValue}
        onOpenChange={setOpen}
        onSubmit={submit}
        onCancel={(id) =>
          cancelQueued.mutate(id, {
            onSuccess: () => toast("Cancelled — it will not be sent"),
            onError: (err) => toast.error(err instanceof Error ? err.message : "Could not cancel that"),
          })
        }
      />
    ),
  };
}

function ScheduleStripView({
  queued,
  open,
  value,
  canSubmit,
  pending,
  onValueChange,
  onOpenChange,
  onSubmit,
  onCancel,
}: {
  queued: ScheduledEntry[];
  open: boolean;
  value: string;
  canSubmit: boolean;
  pending: boolean;
  onValueChange: (next: string) => void;
  onOpenChange: (next: boolean) => void;
  onSubmit: (raw: string) => void;
  onCancel: (id: string) => void;
}) {
  if (!open && queued.length === 0) return null;

  return (
    <div className="mx-3 mb-1 space-y-1 rounded-2xl border border-line bg-panel-2 px-3 py-2">
      {queued.length > 0 && (
        <ul className="space-y-1">
          {queued.map((entry) => (
            <li key={entry.id} className="flex items-center gap-2 text-[13px] text-ink">
              <span className="shrink-0 text-mist">Scheduled {formatWhen(new Date(entry.scheduledAt))}</span>
              <span className="min-w-0 flex-1 truncate opacity-80">{entry.content}</span>
              <button
                type="button"
                onClick={() =>
                  onCancel(entry.id)
                }
                className="shrink-0 rounded-lg px-2 py-0.5 text-[12.5px] font-semibold text-mist hover:bg-hover-2 hover:text-ink"
              >
                Cancel
              </button>
            </li>
          ))}
        </ul>
      )}

      {open && (
        <form
          className="flex flex-wrap items-center gap-2"
          onSubmit={(e) => {
            e.preventDefault();
            if (!canSubmit || pending) return;
            onSubmit(value);
          }}
        >
          <label className="text-[13px] text-mist" htmlFor="schedule-at">
            Send at
          </label>
          {/* No `min` attribute: `Date.now()` in a render is impure, and the floor
              belongs in submitScheduled where it can also say why. */}
          <input
            id="schedule-at"
            type="datetime-local"
            value={value}
            onChange={(e) => onValueChange(e.target.value)}
            className="mc-input w-[220px] py-1"
          />
          <button
            type="submit"
            disabled={pending || !value || !canSubmit}
            className="rounded-xl bg-accent px-3 py-1.5 text-[13px] font-semibold text-white disabled:opacity-50"
          >
            {pending ? "Queuing…" : "Schedule"}
          </button>
          <button
            type="button"
            onClick={() => onOpenChange(false)}
            aria-label="Stop scheduling"
            className="rounded-xl px-2 py-1.5 text-[13px] text-mist hover:bg-hover-2 hover:text-ink"
          >
            Close
          </button>
          <span className="text-[12px] text-mist">Delivered within a minute of the time you pick.</span>
        </form>
      )}
    </div>
  );
}

function formatWhen(when: Date): string {
  if (Number.isNaN(when.getTime())) return "…";
  return new Intl.DateTimeFormat(undefined, {
    hour: "2-digit",
    minute: "2-digit",
    day: "numeric",
    month: "short",
  }).format(when);
}

/**
 * `datetime-local` takes a wall-clock string in the *viewer's* zone, never an
 * instant: an ISO timestamp with a zone suffix would be read back as local time and
 * shift every schedule by the UTC offset.
 */
function localInputValue(when: Date): string {
  const pad = (n: number) => String(n).padStart(2, "0");
  return `${when.getFullYear()}-${pad(when.getMonth() + 1)}-${pad(when.getDate())}T${pad(
    when.getHours()
  )}:${pad(when.getMinutes())}`;
}
