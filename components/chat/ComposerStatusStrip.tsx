"use client";
import React from "react";
import { useT } from "@/lib/i18n";
import type { UploadMeta } from "./uploads";
import { FileBoxIcon, XMini } from "./icons";
import { previewText } from "./MessageList";

/**
 * Everything the composer has to say about the message you are part-way through
 * writing, in ONE strip.
 *
 * It used to be four independent blocks stacked above the input, each with its
 * own border, radius, blur and margin: a reply quote, a row of attachment chips,
 * an undo-send bar and a recording badge. Replying to a message with two photos
 * attached and an undo window open drew three floating cards and pushed the
 * textarea half a screen up — and each card had been designed on its own, so
 * three of them together read as three unrelated notices.
 *
 * The strip is one surface. It shows the strongest single mode (reply or edit)
 * with an attachment count beside it, and the chips expand only when there is
 * something to remove. Undo is separate on purpose: it is not about the draft,
 * it is about a message that has already left.
 */
export function ComposerStatusStrip({
  editing,
  replyTo,
  attachments,
  onCancel,
  onRemoveAttachment,
}: {
  /** The message being edited, if any — wins over a reply target. */
  editing: { content: string | null; type?: string; attachments?: { type: string }[] } | null;
  replyTo: { content: string | null; type?: string; attachments?: { type: string }[] } | null;
  attachments: UploadMeta[];
  onCancel: () => void;
  onRemoveAttachment: (index: number) => void;
}) {
  const t = useT();
  const target = editing ?? replyTo;
  if (!target && attachments.length === 0) return null;

  const verb = editing ? t("Editing message") : t("Replying");
  const summary = target ? previewText(target as Parameters<typeof previewText>[0]) : "";
  const photos = attachments.filter((a) => a.type === "photo" || a.type === "video" || a.type === "gif");
  const photoCount = photos.length;
  const otherCount = attachments.length - photoCount;

  return (
    <div
      data-composer-strip=""
      className="mb-1.5 overflow-hidden rounded-2xl border border-line/60 bg-pop/90 shadow-sm backdrop-blur-sm"
    >
      {target ? (
        <div className="flex items-center gap-2 px-3 py-2">
          {/* A bar, not an icon: it reads as "this message, quoted" at a glance. */}
          <span className="h-8 w-1 shrink-0 rounded-full bg-accent" aria-hidden="true" />
          <span className="min-w-0 flex-1">
            <span className="block text-[11px] font-semibold text-accent">{verb}</span>
            <span className="mt-0.5 block truncate text-[12px] text-mist">{summary}</span>
          </span>
          {attachments.length > 0 ? (
            <span className="shrink-0 rounded-full bg-hover-2 px-2 py-0.5 text-[11px] font-semibold text-mist">
              {photoCount > 0
                ? `${photoCount} ${photoCount === 1 ? t("photo") : t("photos")}`
                : ""}
              {photoCount > 0 && otherCount > 0 ? " · " : ""}
              {otherCount > 0 ? `${otherCount} ${otherCount === 1 ? t("file") : t("files")}` : ""}
            </span>
          ) : null}
          <button
            type="button"
            onClick={onCancel}
            aria-label={t("Cancel")}
            className="flex h-7 w-7 shrink-0 items-center justify-center rounded-full text-mist transition-colors hover:bg-hover-2 hover:text-ink"
          >
            <XMini />
          </button>
        </div>
      ) : null}

      {attachments.length > 0 ? (
        <div
          className={`flex flex-wrap gap-1.5 px-2.5 pb-2 ${target ? "border-t border-line/40 pt-2" : "pt-2.5"}`}
          aria-label={t("Attachments waiting to send")}
        >
          {attachments.map((a, i) => (
            <div
              key={`${a.key || a.url}-${i}`}
              className="modal-in flex items-center gap-1.5 rounded-full border border-line bg-panel py-1 ps-1 pe-1"
            >
              {a.type === "photo" || a.type === "video" || a.type === "gif" ? (
                // eslint-disable-next-line @next/next/no-img-element
                <img src={a.url} alt="" className="h-6 w-6 rounded-full object-cover" loading="lazy" decoding="async" />
              ) : (
                <span className="flex h-6 w-6 items-center justify-center rounded-full bg-hover-2 text-mist">
                  <FileBoxIcon />
                </span>
              )}
              <span className="max-w-[180px] truncate text-[12px] font-medium text-ink">
                {a.filename || a.type}
              </span>
              <button
                type="button"
                aria-label={t("Remove attachment")}
                onClick={() => onRemoveAttachment(i)}
                className="flex h-6 w-6 items-center justify-center rounded-full text-mist transition-colors hover:bg-hover-2 hover:text-ink"
              >
                <XMini />
              </button>
            </div>
          ))}
        </div>
      ) : null}
    </div>
  );
}
