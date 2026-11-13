"use client";
import { useT as usePersianText } from "@/lib/i18n";
import React from "react";
import type { UploadMeta } from "./uploads";
import { FileBoxIcon, XMini } from "./icons";

/**
 * The uploaded-but-unsent attachments sitting in the composer, one removable
 * chip each. Living here (not in ChatWindow) keeps the chat window under its
 * line-count guard while the chips still save, restore and send with the draft.
 */
export function DraftAttachmentChips({
  attachments,
  onRemove,
}: {
  attachments: UploadMeta[];
  onRemove: (index: number) => void;
}) {
  const translateStaticLabel = usePersianText();
  if (attachments.length === 0) return null;

  return (
    <div className="mb-1.5 flex flex-wrap gap-1.5" aria-label={translateStaticLabel("Attachments waiting to send")}>
      {attachments.map((a, i) => (
        <div
          key={`${a.key || a.url}-${i}`}
          className="modal-in flex items-center gap-1.5 rounded-full border border-line bg-pop/95 py-1 ps-1 pe-1 shadow-sm backdrop-blur-xl"
        >
          {a.type === "photo" || a.type === "video" || a.type === "gif" ? (
            // eslint-disable-next-line @next/next/no-img-element
            <img src={a.url} alt="" className="h-6 w-6 rounded-full object-cover" loading="lazy" decoding="async" />
          ) : (
            <span className="flex h-6 w-6 items-center justify-center rounded-full bg-hover-2 text-mist">
              <FileBoxIcon />
            </span>
          )}
          <span className="max-w-[180px] truncate text-xs font-medium text-ink">{a.filename || a.type}</span>
          <button
            aria-label={translateStaticLabel("Remove attachment")}
            onClick={() => onRemove(i)}
            className="flex h-6 w-6 items-center justify-center rounded-full text-mist transition-colors hover:bg-hover-2 hover:text-ink"
          >
            <XMini />
          </button>
        </div>
      ))}
    </div>
  );
}
