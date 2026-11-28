"use client";
import { useT as useUiText } from "@/lib/i18n";
import { Trans as PersianText, useT as usePersianText } from "@/lib/i18n";
import { useEffect, useRef, useState } from "react";
import { toastInfo } from "@/lib/ui-toast";
import { useCancelScheduled, useScheduleMessage, useScheduledMessages } from "@/lib/chat-queries";
import { TimerIcon, XMini } from "./icons";

/**
 * How much lead time the server insists on before a scheduled send (`> 30s`, see
 * `scheduleMessageSchema`). Mirrored here so the picker cannot offer a time that
 * is going to be refused, and so a refusal tells the person the same rule the
 * server applies instead of a round trip that comes back "Invalid request body".
 */
const MIN_LEAD_MS = 30_000;

/**
 * A `datetime-local` value as a real instant, in the person's own timezone.
 *
 * Parsed by hand rather than with `new Date(value)`. That value has no timezone
 * and no seconds ("2026-09-15T09:00"), and it is exactly the shape whose parsing
 * has differed between engines — older Safari returns an Invalid Date for it,
 * which surfaced as "Could not schedule that — Invalid time value" with nothing
 * on screen to fix. Splitting the string gives one behaviour everywhere.
 *
 * Returns null for anything that is not that shape, so the caller can say "pick a
 * time" rather than sending NaN to the server.
 */
export function localDateTimeToDate(value: string): Date | null {
  const m = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2})(?::(\d{2}))?$/.exec(value.trim());
  if (!m) return null;
  const [, y, mo, d, h, mi, sec] = m;
  const date = new Date(
    Number(y),
    Number(mo) - 1,
    Number(d),
    Number(h),
    Number(mi),
    Number(sec ?? 0)
  );
  return Number.isNaN(date.getTime()) ? null : date;
}

/**
 * The earliest time the picker should accept, as a `datetime-local` value.
 *
 * A whole minute at least MIN_LEAD_MS away, rounded up: the field only holds
 * minutes, so the honest floor is "the first minute that is not going to be
 * refused". Without this the picker happily offered the minute that was already
 * running, and picking the next minute failed half the time depending on how far
 * into the current one the person was.
 */
export function earliestSchedulableMinute(now = Date.now()): string {
  const earliest = new Date(Math.ceil((now + MIN_LEAD_MS) / 60_000) * 60_000);
  const pad = (n: number) => String(n).padStart(2, "0");
  return `${earliest.getFullYear()}-${pad(earliest.getMonth() + 1)}-${pad(earliest.getDate())}T${pad(earliest.getHours())}:${pad(earliest.getMinutes())}`;
}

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
  menuTrigger = false,
  returnFocusRef,
}: {
  chatId: string;
  /** The composer's current text, read when the user confirms. */
  getDraft: () => string;
  /** If the composer is replying to something, the queued message replies too. */
  replyToId?: string | null;
  /** Called once the message is queued, so the composer can clear itself. */
  onScheduled: () => void;
  /** The composer can open this from its attachment menu instead of showing a second button. */
  menuTrigger?: boolean;
  returnFocusRef?: React.RefObject<HTMLButtonElement | null>;
}) {
  const localizedUi = useUiText();
  const translateStaticLabel = usePersianText();
  const [open, setOpen] = useState(false);
  const [when, setWhen] = useState("");
  const [confirming, setConfirming] = useState(false);
  const inputRef = useRef<HTMLInputElement | null>(null);
  const rootRef = useRef<HTMLDivElement | null>(null);
  const triggerRef = useRef<HTMLButtonElement | null>(null);

  useEffect(() => {
    if (!menuTrigger) return;
    const show = (event: Event) => {
      if ((event as CustomEvent<string>).detail === chatId) setOpen(true);
    };
    window.addEventListener("matchat:open-scheduled", show);
    return () => window.removeEventListener("matchat:open-scheduled", show);
  }, [chatId, menuTrigger]);

  useEffect(() => {
    if (!open) return;
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key !== "Escape") return;
      event.stopPropagation();
      setOpen(false);
      (returnFocusRef?.current ?? triggerRef.current)?.focus();
    };
    const onPointerDown = (event: PointerEvent) => {
      if (!rootRef.current?.contains(event.target as Node)) setOpen(false);
    };
    document.addEventListener("keydown", onKeyDown);
    document.addEventListener("pointerdown", onPointerDown);
    return () => {
      document.removeEventListener("keydown", onKeyDown);
      document.removeEventListener("pointerdown", onPointerDown);
    };
  }, [open, returnFocusRef]);

  const { data } = useScheduledMessages(chatId);
  const schedule = useScheduleMessage(chatId);
  const cancel = useCancelScheduled(chatId);
  const queued = data?.scheduled ?? [];
  const pending = queued.filter((s) => s.status === "pending");
  const failed = queued.filter((s) => s.status === "failed");

  const queue = async () => {
    const content = getDraft().trim();
    if (!content) {
      toastInfo("Type the message first");
      return;
    }
    if (!when) {
      toastInfo("Pick a time");
      inputRef.current?.focus();
      return;
    }
    const at = localDateTimeToDate(when);
    if (!at) {
      toastInfo("That time could not be read — pick it again");
      inputRef.current?.focus();
      return;
    }
    // Refused here, in the same words the server uses, rather than posted and
    // bounced back as "Invalid request body": the rule is about the time the
    // person just picked, so it belongs next to the field they picked it in.
    if (at.getTime() - Date.now() < MIN_LEAD_MS) {
      toastInfo(`Pick a time at least ${MIN_LEAD_MS / 1000} seconds from now`);
      inputRef.current?.focus();
      return;
    }
    setConfirming(true);
    try {
      await schedule.mutateAsync({ content, scheduledAt: at.toISOString(), replyToId: replyToId ?? null });
      setWhen("");
      setOpen(false);
      onScheduled();
      toastInfo("Scheduled", { description: "It will be sent at the time you picked, give or take a minute." });
    } catch (err) {
      toastInfo("Could not schedule that", { description: (err as Error)?.message });
    } finally {
      setConfirming(false);
    }
  };

  return (
    <div ref={rootRef} className="relative">
      <button
        ref={triggerRef}
        type="button"
        hidden={menuTrigger}
        onClick={() => setOpen((v) => !v)}
        aria-label={translateStaticLabel("Send this message later")}
        aria-expanded={open}
        className={menuTrigger ? "hidden" : `flex h-9 w-9 shrink-0 items-center justify-center rounded-full transition-colors ${
          open || pending.length > 0 ? "bg-accent/15 text-accent" : "text-mist hover:bg-hover hover:text-ink"
        }`}
      >
        <TimerIcon size={16} />
        {pending.length > 0 ? (
          <span className="absolute -end-0.5 -top-0.5 flex h-4 min-w-4 items-center justify-center rounded-full bg-accent px-1 text-[9px] font-bold text-white">
            {pending.length}
          </span>
        ) : null}
      </button>

      {open ? (
        <div className="absolute bottom-11 start-0 z-30 w-72 rounded-2xl border border-line/60 bg-panel/95 p-3 shadow-pop backdrop-blur-sm">
          <div className="mb-2 flex items-center justify-between">
            <h3 className="text-[13px] font-semibold text-ink"><PersianText text={"Send later"} /></h3>
            <button
              type="button"
              onClick={() => setOpen(false)}
              aria-label={translateStaticLabel("Close")}
              className="text-mist hover:text-ink"
            >
              <XMini />
            </button>
          </div>

          <label className="mb-1 block text-[11px] text-mist" htmlFor="scheduled-at">
            <PersianText text={"When (your local time)"} />
          </label>
          <input
            id="scheduled-at"
            ref={inputRef}
            type="datetime-local"
            value={when}
            /*
              `min` is recomputed on every render — cheap, and it is the only way
              this can be right for a sheet that stays open while the clock moves
              past the minute it was opened in. It only constrains the picker; the
              check in queue() is what actually refuses a time.
            */
            min={earliestSchedulableMinute()}
            onChange={(e) => setWhen(e.target.value)}
            className="mb-2 w-full rounded-lg border border-line bg-panel-2 px-2 py-1.5 text-[13px] text-ink outline-none focus:border-accent"
          />
          <p className="mb-2 text-[11px] leading-snug text-mist">
            <PersianText text={"Delivered on the first run after that moment, so allow up to a minute."} />
          </p>
          <button
            type="button"
            onClick={() => void queue()}
            disabled={confirming || schedule.isPending}
            className="w-full rounded-full bg-accent px-3 py-2 text-[13px] font-semibold text-white disabled:opacity-50"
          >
            {schedule.isPending ? localizedUi("Queueing…") : localizedUi("Queue this message")}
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
                        onSuccess: () => toastInfo("Cancelled — nothing was sent"),
                        onError: (err) => toastInfo("Could not cancel", { description: (err as Error)?.message }),
                      })
                    }
                    aria-label={translateStaticLabel("Cancel this scheduled message")}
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
