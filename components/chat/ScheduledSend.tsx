"use client";
import { useRef, useState } from "react";
import { toast } from "sonner";
import { useCancelScheduled, useScheduleMessage, useScheduledMessages } from "@/lib/chat-queries";
import { TimerIcon, XMini } from "./icons";

/**
 * "Send this later", from the composer.
 *
 * Lives in its own file for two reasons: ChatWindow is at its line budget, and
 * this is a self-contained concern — a trigger, a time picker, and the queue it
 * writes to. Nothing about it needs the composer's state except the text, which
 * it asks for at the moment of queueing rather than subscribing to.
 *
 * Two honest limitations, both stated in the UI rather than discovered later:
 *
 *   • The time is a wall-clock moment, not "in 20 minutes". A scheduler that
 *     silently interpreted a timezone differently from the person using it is
 *     worse than one that makes them pick a time.
 *   • A queued message is delivered on the first run of the job after its time
 *     arrives, so it can be up to a minute late. The queue says so, because
 *     "send at 9:00" arriving at 9:00:40 should not look like a bug.
 *
 * Secret chats do not get this control at all: their text is encrypted at the
 * moment of sending, and a queued row would have to sit in the database in the
 * clear until its time came. The route refuses it too — see
 * app/api/messages/scheduled/route.ts.
 */
export function ScheduledSend({
  chatId,
  getDraft,
  replyToId,
  onScheduled,
}: {
  chatId: string;
  /** The composer's current text, read when the user confirms. */
  getDraft: () => string;
  /** If the composer is replying to something, the queued message replies too. */
  replyToId?: string | null;
  /** Called once the message is queued, so the composer can clear itself. */
  onScheduled: () => void;
}) {
  const [open, setOpen] = useState(false);
  const [when, setWhen] = useState("");
  const [confirming, setConfirming] = useState(false);
  const inputRef = useRef<HTMLInputElement | null>(null);

  const { data } = useScheduledMessages(chatId);
  const schedule = useScheduleMessage(chatId);
  const cancel = useCancelScheduled(chatId);
  const queued = data?.scheduled ?? [];
  const pending = queued.filter((s) => s.status === "pending");
  const failed = queued.filter((s) => s.status === "failed");

  const queue = async () => {
    const content = getDraft().trim();
    if (!content) {
      toast("Type the message first");
      return;
    }
    if (!when) {
      toast("Pick a time");
      inputRef.current?.focus();
      return;
    }
    setConfirming(true);
    try {
      await schedule.mutateAsync({ content, scheduledAt: new Date(when).toISOString(), replyToId: replyToId ?? null });
      setWhen("");
      setOpen(false);
      onScheduled();
      toast("Scheduled", { description: "It will be sent at the time you picked, give or take a minute." });
    } catch (err) {
      toast("Could not schedule that", { description: (err as Error)?.message });
    } finally {
      setConfirming(false);
    }
  };

  return (
    <div className="relative">
      <button
        type="button"
        onClick={() => setOpen((v) => !v)}
        aria-label="Send this message later"
        aria-expanded={open}
        className={`flex h-9 w-9 shrink-0 items-center justify-center rounded-full transition-colors ${
          open || pending.length > 0 ? "bg-accent/15 text-accent" : "text-mist hover:bg-hover hover:text-ink"
        }`}
      >
        <TimerIcon size={16} />
        {pending.length > 0 ? (
          <span className="absolute -right-0.5 -top-0.5 flex h-4 min-w-4 items-center justify-center rounded-full bg-accent px-1 text-[9px] font-bold text-white">
            {pending.length}
          </span>
        ) : null}
      </button>

      {open ? (
        <div className="absolute bottom-11 left-0 z-30 w-72 rounded-2xl border border-line bg-panel p-3 shadow-pop">
          <div className="mb-2 flex items-center justify-between">
            <h3 className="text-[13px] font-semibold text-ink">Send later</h3>
            <button
              type="button"
              onClick={() => setOpen(false)}
              aria-label="Close"
              className="text-mist hover:text-ink"
            >
              <XMini />
            </button>
          </div>

          <label className="mb-1 block text-[11px] text-mist" htmlFor="scheduled-at">
            When (your local time)
          </label>
          <input
            id="scheduled-at"
            ref={inputRef}
            type="datetime-local"
            value={when}
            onChange={(e) => setWhen(e.target.value)}
            className="mb-2 w-full rounded-lg border border-line bg-panel-2 px-2 py-1.5 text-[13px] text-ink outline-none focus:border-accent"
          />
          <p className="mb-2 text-[11px] leading-snug text-mist">
            Delivered on the first run after that moment, so allow up to a minute.
          </p>
          <button
            type="button"
            onClick={() => void queue()}
            disabled={confirming || schedule.isPending}
            className="w-full rounded-full bg-accent px-3 py-2 text-[13px] font-semibold text-white disabled:opacity-50"
          >
            {schedule.isPending ? "Queueing…" : "Queue this message"}
          </button>

          {pending.length > 0 ? (
            <ul className="mt-3 space-y-1.5">
              {pending.map((entry) => (
                <li
                  key={entry.id}
                  className="flex items-start gap-2 rounded-lg border border-line bg-panel-2 p-2"
                >
                  <div className="min-w-0 flex-1">
                    <p className="truncate text-[12px] text-ink">{entry.content}</p>
                    <p className="text-[11px] text-mist">
                      {new Date(entry.scheduledAt).toLocaleString(undefined, {
                        dateStyle: "medium",
                        timeStyle: "short",
                      })}
                    </p>
                  </div>
                  <button
                    type="button"
                    onClick={() =>
                      cancel.mutate(entry.id, {
                        onSuccess: () => toast("Cancelled — nothing was sent"),
                        onError: (err) => toast("Could not cancel", { description: (err as Error)?.message }),
                      })
                    }
                    aria-label="Cancel this scheduled message"
                    className="shrink-0 text-mist transition-colors hover:text-danger"
                  >
                    <XMini />
                  </button>
                </li>
              ))}
            </ul>
          ) : null}

          {failed.map((entry) => (
            <p key={entry.id} role="alert" className="mt-2 rounded-lg border border-danger/40 bg-danger/10 p-2 text-[11px] text-danger">
              &ldquo;{entry.content.slice(0, 60)}&rdquo; could not be sent
              {entry.lastError ? ` — ${entry.lastError}` : ""}.
            </p>
          ))}
        </div>
      ) : null}
    </div>
  );
}
