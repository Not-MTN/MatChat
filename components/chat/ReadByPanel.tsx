"use client";
import { useT as useUiText, useFormat, type UiFormat } from "@/lib/i18n";
import { RowSkeletonList } from "@/components/ui/RowSkeleton";
import { Trans as PersianText, useT as usePersianText } from "@/lib/i18n";
import React from "react";
import { createPortal } from "react-dom";
import { useReadBy } from "@/lib/chat-queries";
import { Avatar } from "@/components/ui/Avatar";
import { useProfileCard } from "@/components/profile/ProfileCardProvider";
import { CheckIcon } from "./icons";

/**
 * "Who has seen this" — the group answer to the double tick.
 *
 * One list: the people who have seen it, most recent first, plus a count. No
 * "not yet" column. In a large group that column is almost everyone, it tells
 * you nothing you can act on, and it turns a three-line answer into a scroll.
 * The count line still says how many are outstanding, without naming them.
 *
 * Somebody who turned receipts off is simply absent, and deliberately not
 * reported as outstanding anywhere: naming them, even in a "hasn't seen it"
 * column, publishes the opposite of what they asked for.
 *
 * Rendered through a portal on purpose. It is triggered from inside a message
 * row, and message rows carry a CSS transform for their enter animation; a
 * transform makes `position: fixed` relative to the transformed ancestor, so a
 * modal mounted there would be sized to one message instead of the viewport.
 */
export function ReadByPanel({
  open,
  onClose,
  chatId,
  messageId,
}: {
  open: boolean;
  onClose: () => void;
  chatId: string | null;
  messageId: string | null;
}) {
  const localizedUi = useUiText();
  const translateStaticLabel = usePersianText();
  const fmt = useFormat();
  const { openPopout } = useProfileCard();
  const { data, isLoading } = useReadBy(open ? chatId : null, open ? messageId : null);

  // Escape closes it. The shared <Modal> would handle this for us, but the
  // portal puts us outside it, so the one key we must not swallow is wired here.
  React.useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") onClose();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [open, onClose]);

  if (!open || typeof document === "undefined") return null;

  const read = data?.read ?? [];
  const total = data?.totalOthers ?? 0;
  const outstanding = Math.max(0, total - read.length);

  return createPortal(
    <div
      className="mc-backdrop fade-in fixed inset-0 z-[80] flex flex-col overflow-y-auto p-4 backdrop-blur-[2px]"
      onClick={onClose}
      onKeyDown={(e) => {
        if (e.target !== e.currentTarget) return;
        if (e.key === "Enter" || e.key === " ") {
          e.preventDefault();
          onClose();
        }
      }}
      role="presentation"
    >
      <div
        role="dialog"
        aria-modal="true"
        aria-label={translateStaticLabel("Who has seen this message")}
        className="mc-modal mx-auto my-auto w-full max-w-sm overflow-hidden rounded-2xl border border-line/60 bg-pop/95 shadow-pop backdrop-blur-sm"
        onClick={(e) => e.stopPropagation()}
        onKeyDown={(e) => e.stopPropagation()}
      >
        <div className="p-4">
          <h2 className="text-sm font-semibold text-ink"><PersianText text={"Seen by"} /></h2>

          {isLoading ? (
            <div className="mt-3">
              <RowSkeletonList rows={3} avatarSize={32} className="px-0" />
            </div>
          ) : data && !data.visible ? (
            /* Mutuality: receipts are a two-way switch, so a viewer who turned
               theirs off does not get to read anybody else's. */
            <p className="py-3 text-xs leading-relaxed text-mist">
              <PersianText text={"You have read receipts turned off, so you can't see who has read this. Turn them on in Settings → Privacy to see it — and to be seen."} />
            </p>
          ) : data ? (
            <div className="mt-3">
              <p className="mb-2 text-[11px] font-medium uppercase tracking-wide text-mist">
                {total === 0
                  ? localizedUi("No one else is in this chat")
                  : `${read.length} of ${total} ${read.length === 1 ? "has" : "have"} seen this`}
              </p>

              {read.length === 0 ? (
                <p className="py-3 text-xs text-mist">
                  <PersianText text={"No one has opened this yet."} />
                  {outstanding > 1 ? ` ${outstanding} people are still to see it.` : ""}
                </p>
              ) : (
                <ul className="max-h-[52vh] space-y-0.5 overflow-y-auto pe-1">
                  {read.map((person) => (
                    <li key={person.id} className="flex items-center gap-2.5 rounded-xl px-1 py-1.5">
                      {/*
                        The name and the face open the same card a message avatar
                        does (4.34). "Who has seen this" is exactly the moment
                        you want to know who someone is — and before this, the
                        list was a dead end.
                      */}
                      <button
                        type="button"
                        onClick={(e) => openPopout(person.id, e.currentTarget)}
                        aria-label={translateStaticLabel("Open profile")}
                        className="shrink-0 rounded-full focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent/50"
                      >
                        <Avatar label={person.name} src={person.image} size={32} />
                      </button>
                      <button
                        type="button"
                        onClick={(e) => openPopout(person.id, e.currentTarget)}
                        className="min-w-0 flex-1 text-start focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent/50"
                      >
                        <span className="block truncate text-[13px] text-ink">{person.name}</span>
                        {person.readAt && (
                          <span className="block truncate text-[11px] text-mist">
                            {formatSeen(person.readAt, fmt, localizedUi)}
                          </span>
                        )}
                      </button>
                      <span className="shrink-0 text-accent" aria-label={translateStaticLabel("Seen")}>
                        <CheckIcon />
                      </span>
                    </li>
                  ))}
                </ul>
              )}
            </div>
          ) : (
            <p className="py-3 text-xs text-mist"><PersianText text={"Couldn't load the read list."} /></p>
          )}
        </div>

        <button
          type="button"
          onClick={onClose}
          className="w-full border-t border-line/60 px-4 py-3 text-center text-xs font-medium text-accent transition-colors hover:bg-hover-2"
        >
          <PersianText text={"Close"} />
        </button>
      </div>
    </div>,
    document.body
  );
}

/** "Seen 14:32" — inside a live chat the time matters more than the date. */
function formatSeen(iso: string, fmt: UiFormat, t: (text: string) => string): string {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return t("Seen");
  const sameDay = d.toDateString() === new Date().toDateString();
  return sameDay
    ? `${t("Seen")} ${fmt.time(d)}`
    : `${t("Seen")} ${fmt.day(d)} ${fmt.time(d)}`;
}
