"use client";
import { useT as useUiText } from "@/lib/i18n";
import { Trans as PersianText, useT as usePersianText } from "@/lib/i18n";
import React, { useEffect, useMemo, useState } from "react";
import { MAX_MESSAGE_LENGTH, TIMED_MEDIA_OPTIONS } from "@/lib/constants";
import { formatBytes } from "./uploads";
import { IconButton } from "@/components/ui/IconButton";
import { ImageEditor } from "./ImageEditor";
import { VideoTrimmer } from "./VideoTrimmer";
import { EditGlyph, PaperclipMini, ScissorsGlyph, Send, XMini, XTiny } from "./icons";

export function AttachmentComposer({
  files,
  caption,
  timedSeconds,
  onCaptionChange,
  onTimedChange,
  onRemove,
  onReplace,
  onCancel,
  onSend,
}: {
  files: File[];
  caption: string;
  /** Self-destruct timer chosen for a single media item (null = normal). */
  timedSeconds: number | null;
  onCaptionChange: (value: string) => void;
  onTimedChange: (value: number | null) => void;
  onRemove: (index: number) => void;
  /** Replace the staged file at `index` with an edited copy (image editor). */
  onReplace: (index: number, file: File) => void;
  onCancel: () => void;
  onSend: () => void;
}) {
  const localizedUi = useUiText();
  const translateStaticLabel = usePersianText();
  /** Index of the image currently open in the editor, or null. */
  const [editingIndex, setEditingIndex] = useState<number | null>(null);
  /** Index of the video currently open in the preview/trimmer, or null. */
  const [trimmingIndex, setTrimmingIndex] = useState<number | null>(null);
  /** Transient message shown above the staged row (e.g. trim failures). */
  const [stagedError, setStagedError] = useState<string | null>(null);
  // Derived from the files, so a memo rather than state-in-an-effect. The
  // effect below exists purely to revoke them once they are no longer rendered.
  const previews = useMemo(
    () =>
      files.map((f) =>
        f.type.startsWith("image/") || f.type.startsWith("video/")
          ? URL.createObjectURL(f)
          : null
      ),
    [files]
  );

  // Timed/self-destructing media only exists for a single photo or video (the
  // server enforces the same rule); anything else must send as a normal
  // message. Voice messages never pass through here, so audio is excluded too.
  const canTimeLimit =
    files.length === 1 &&
    (files[0].type.startsWith("image/") || files[0].type.startsWith("video/")) &&
    !files[0].type.startsWith("audio/");

  useEffect(() => {
    return () => {
      for (const u of previews) if (u) URL.revokeObjectURL(u);
    };
  }, [previews]);

  const total = files.reduce((sum, f) => sum + f.size, 0);
  const editingFile =
    editingIndex !== null && editingIndex >= 0 && editingIndex < files.length
      ? files[editingIndex]
      : null;
  const trimmingFile =
    trimmingIndex !== null && trimmingIndex >= 0 && trimmingIndex < files.length
      ? files[trimmingIndex]
      : null;

  return (
    <div className="absolute inset-x-0 bottom-0 z-40 border-t border-line bg-panel/97 px-3 pb-3 pt-2.5 backdrop-blur-xl sm:px-4">
      {trimmingFile ? (
        <VideoTrimmer
          file={trimmingFile}
          onCancel={() => setTrimmingIndex(null)}
          onSave={(blob, mime) => {
            const ext = mime.includes("mp4") ? "mp4" : "webm";
            const trimmed = new File(
              [blob],
              trimmingFile.name.replace(/\.[^.]+$/, "") + "-trimmed." + ext,
              { type: mime }
            );
            onReplace(trimmingIndex!, trimmed);
            setTrimmingIndex(null);
          }}
          onError={(message) => {
            setStagedError(message);
            setTimeout(() => setStagedError(null), 4000);
          }}
        />
      ) : null}
      {editingFile ? (
        <ImageEditor
          file={editingFile}
          onCancel={() => setEditingIndex(null)}
          onSave={(blob) => {
            const edited = new File([blob], editingFile.name.replace(/\.[^.]+$/, "") + "-edited.jpg", {
              type: "image/jpeg",
            });
            onReplace(editingIndex!, edited);
            setEditingIndex(null);
          }}
        />
      ) : null}
      <div className="mb-2 flex items-center gap-2">
        <span className="flex-1 text-[13px] font-semibold text-ink">
          {files.length === 1 ? files[0].name : `${files.length} files`}
          <span className="ms-2 font-normal text-mist">{formatBytes(total)}</span>
        </span>
        <IconButton label="Cancel attachment" onClick={onCancel}>
          <XMini />
        </IconButton>
      </div>

      {stagedError ? (
        <p className="mb-1.5 text-[11px] font-medium text-danger">{stagedError}</p>
      ) : null}

      <div className="mb-2 flex gap-2 overflow-x-auto pb-1">
        {files.map((file, i) => (
          <div key={`${file.name}-${i}`} className="relative shrink-0">
            {previews[i] && file.type.startsWith("image/") ? (
              <div className="group/img relative">
                {/* eslint-disable-next-line @next/next/no-img-element */}
                <img
                  src={previews[i]!}
                  alt={file.name}
                  className="h-[68px] w-[68px] rounded-xl object-cover ring-1 ring-line" loading="lazy" decoding="async" />
                <button
                  type="button"
                  onClick={() => setEditingIndex(i)}
                  aria-label={`Edit ${file.name}`}
                  className="absolute inset-x-0 bottom-0 flex items-center justify-center gap-1 rounded-b-xl bg-black/55 py-1 text-[10px] font-bold text-white opacity-0 backdrop-blur-[1px] transition-opacity hover:opacity-100 focus-visible:opacity-100 group-hover/img:opacity-100"
                >
                  <EditGlyph /> <PersianText text={"Edit"} />
                </button>
              </div>
            ) : previews[i] && file.type.startsWith("video/") ? (
              <div className="group/img relative">
                <video
                  src={previews[i]!}
                  muted
                  className="h-[68px] w-[68px] rounded-xl object-cover ring-1 ring-line"
                />
                <button
                  type="button"
                  onClick={() => {
                    setStagedError(null);
                    setTrimmingIndex(i);
                  }}
                  aria-label={`Preview and trim ${file.name}`}
                  className="absolute inset-x-0 bottom-0 flex items-center justify-center gap-1 rounded-b-xl bg-black/55 py-1 text-[10px] font-bold text-white opacity-0 backdrop-blur-[1px] transition-opacity hover:opacity-100 focus-visible:opacity-100 group-hover/img:opacity-100"
                >
                  <ScissorsGlyph /> Trim
                </button>
              </div>
            ) : previews[i] ? (
              <video
                src={previews[i]!}
                muted
                className="h-[68px] w-[68px] rounded-xl object-cover ring-1 ring-line"
              />
            ) : (
              <span className="flex h-[68px] w-[68px] flex-col items-center justify-center gap-1 rounded-xl bg-panel-2 px-1 ring-1 ring-line">
                <span className="text-accent">
                  <PaperclipMini />
                </span>
                <span className="w-full truncate px-1 text-center text-[9px] text-mist">
                  {file.name}
                </span>
              </span>
            )}
            <button
              onClick={() => onRemove(i)}
              aria-label={`Remove ${file.name}`}
              className="absolute -end-1 -top-1 flex h-5 w-5 items-center justify-center rounded-full bg-panel text-mist ring-1 ring-line transition-colors hover:text-ink"
            >
              <XTiny />
            </button>
          </div>
        ))}
      </div>

      {canTimeLimit ? (
        <div className="mb-2 flex flex-wrap items-center gap-2">
          <span className="text-[13px] font-semibold text-ink">
            {timedSeconds ? localizedUi("Self-destructs") : localizedUi("Send as")}
          </span>
          <div
            role="radiogroup"
            aria-label={translateStaticLabel("Timed media")}
            className="flex overflow-hidden rounded-full border border-line bg-panel-2"
          >
            <button
              type="button"
              role="radio"
              aria-checked={!timedSeconds}
              onClick={() => onTimedChange(null)}
              className={`px-3 py-1 text-xs font-semibold transition-colors ${
                !timedSeconds ? "bg-accent text-white" : "text-mist hover:text-ink"
              }`}
            >
              <PersianText text={"Normal"} />
            </button>
            <button
              type="button"
              role="radio"
              aria-checked={!!timedSeconds}
              onClick={() => onTimedChange(timedSeconds ?? TIMED_MEDIA_OPTIONS[0])}
              className={`px-3 py-1 text-xs font-semibold transition-colors ${
                timedSeconds ? "bg-accent text-white" : "text-mist hover:text-ink"
              }`}
            >
              <PersianText text={"Timer"} />
            </button>
          </div>
          {timedSeconds ? (
            <div className="flex items-center gap-1.5" role="radiogroup" aria-label={translateStaticLabel("Timer length")}>
              {TIMED_MEDIA_OPTIONS.map((sec) => (
                <button
                  key={sec}
                  type="button"
                  role="radio"
                  aria-checked={timedSeconds === sec}
                  onClick={() => onTimedChange(sec)}
                  className={`min-w-[34px] rounded-full px-2 py-1 text-xs font-semibold tabular-nums transition-colors ${
                    timedSeconds === sec
                      ? "bg-accent/15 text-accent ring-1 ring-accent/50"
                      : "bg-panel-2 text-mist hover:text-ink"
                  }`}
                >
                  {sec}s
                </button>
              ))}
              <span className="ms-1 hidden text-[11px] text-fog sm:inline">
                <PersianText text={"Starts when someone opens it"} />
              </span>
            </div>
          ) : null}
        </div>
      ) : null}

      <div className="flex items-end gap-2">
        <input
          value={caption}
          onChange={(e) => onCaptionChange(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === "Enter" && !e.shiftKey) {
              e.preventDefault();
              onSend();
            }
          }}
          placeholder={translateStaticLabel("Add a caption…")}
          maxLength={MAX_MESSAGE_LENGTH}
          aria-label={translateStaticLabel("Caption")}
          autoFocus
          dir="auto" className="mc-chat-text min-w-0 flex-1 rounded-2xl bg-panel-2 px-3.5 py-2.5 text-ink placeholder:text-fog focus:outline-none focus:ring-2 focus:ring-accent/60"
        />
        <button
          onClick={onSend}
          aria-label={translateStaticLabel("Send attachment")}
          className="flex h-10 w-10 shrink-0 items-center justify-center rounded-full bg-accent text-white transition-transform hover:scale-105 active:scale-95"
        >
          <Send />
        </button>
      </div>
    </div>
  );
}
