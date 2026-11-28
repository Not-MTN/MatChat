"use client";
import { Trans as PersianText } from "@/lib/i18n";
import React, { useRef, useState } from "react";
import { useDialogFocus } from "@/components/use-dialog-focus";
import dynamic from "next/dynamic";
import type { MusicTrack } from "@/lib/player";
import { MusicIcon } from "@/components/chat/icons";

const MusicPicker = dynamic(
  () => import("@/components/music/MusicPicker").then((m) => m.MusicPicker),
  { ssr: false }
);

/**
 * Composer "Share music" sheet: send a local file, or search free catalogs.
 * Kept out of ChatWindow so the window stays under the UI-verify line budget.
 */
export function MusicShareSheet({
  open,
  onClose,
  onPickFile,
  onPickTrack,
}: {
  open: boolean;
  onClose: () => void;
  onPickFile: () => void;
  onPickTrack: (track: MusicTrack) => void;
}) {
  const [submenu, setSubmenu] = useState<"choose" | "search">("choose");
  const dialogEl = useRef<HTMLDivElement | null>(null);
  useDialogFocus(open, dialogEl);

  if (!open) return null;

  const close = () => {
    setSubmenu("choose");
    onClose();
  };

  return (
    <div className="fixed inset-0 z-[70] flex items-end justify-center sm:items-center" role="presentation">
      <div
        className="mc-backdrop absolute inset-0"
        onClick={close}
        onKeyDown={(e) => {
          if (e.key === "Enter" || e.key === " ") {
            e.preventDefault();
            close();
          }
        }}
        role="presentation"
      />
      <div className="relative z-10 mb-4 w-full max-w-sm px-3 sm:mb-0">
        {submenu === "choose" ? (
          <div
            ref={dialogEl}
            tabIndex={-1}
            role="dialog"
            aria-modal="true"
            aria-label="Share music"
            className="modal-in overflow-hidden rounded-2xl border border-line/60 bg-pop shadow-pop"
          >
            <div className="border-b border-line/60 px-4 py-3">
              <p className="text-[15px] font-semibold text-ink"><PersianText text={"Share music"} /></p>
              <p className="text-[12px] text-mist"><PersianText text={"Send a file, or find a track to share"} /></p>
            </div>
            <button
              type="button"
              onClick={() => {
                close();
                onPickFile();
              }}
              className="flex w-full items-center gap-3 px-4 py-3 text-start transition-colors hover:bg-hover"
            >
              <span className="flex h-9 w-9 items-center justify-center rounded-xl bg-accent/12 text-accent">
                <MusicIcon />
              </span>
              <span>
                <span className="block text-[14px] font-medium text-ink"><PersianText text={"Send your own file"} /></span>
                <span className="block text-[12px] text-fog"><PersianText text={"Upload audio from this device"} /></span>
              </span>
            </button>
            <button
              type="button"
              onClick={() => setSubmenu("search")}
              className="flex w-full items-center gap-3 border-t border-line/60 px-4 py-3 text-start transition-colors hover:bg-hover"
            >
              <span className="flex h-9 w-9 items-center justify-center rounded-xl bg-gradient-to-br from-accent/15 to-brand-violet/10 text-accent">
                <MusicIcon />
              </span>
              <span>
                <span className="block text-[14px] font-medium text-ink"><PersianText text={"Search music to share"} /></span>
                <span className="block text-[12px] text-fog">iTunes previews · Archive full tracks</span>
              </span>
            </button>
            <button
              type="button"
              onClick={close}
              className="w-full border-t border-line/60 px-4 py-2.5 text-center text-[13px] font-semibold text-mist hover:bg-hover hover:text-ink"
            >
              <PersianText text={"Cancel"} />
            </button>
          </div>
        ) : (
          <MusicPicker
            onPick={(track) => {
              close();
              onPickTrack(track);
            }}
            onClose={close}
          />
        )}
      </div>
    </div>
  );
}
