"use client";
import { Trans as PersianText } from "@/lib/i18n";
import React from "react";
import { Popover } from "./Popover";
import { MenuGroup, MenuItem } from "./MessageList";
import { FileBoxIcon, GameIcon, MusicIcon, PhotoIcon, PollIcon, VideoIcon, TimerIcon } from "./icons";

/**
 * The composer's paperclip menu — one place that answers "what can I send here".
 *
 * Extracted from ChatWindow for the same reason the staged-attachment sheet was:
 * that file has a line-count guard because it is the one component every chat
 * feature edits, and each feature's two-line menu entry is what pushes it over.
 * The entries themselves are one line each here; the reasoning they need lives in
 * this docstring instead of in six inline comments.
 *
 * WHAT IS NOT OFFERED, AND WHY
 *   • Polls, in a secret chat. The question and every option would sit in the
 *     clear in `polls.options` while every vote is a server-side write, so the
 *     route refuses them. A menu item that always fails is worse than an item
 *     that is absent, so `onPoll` is simply not passed there.
 *   • Record video message does not record anything itself: it switches the
 *     composer's record button into video mode, because the capture is a
 *     press-and-hold gesture and a menu tap must never start a recording.
 *   • Photo/video and Document both stage files through the same uploader
 *     (`onPhoto`/`onDocument` pick them apart only for the file-input accept
 *     hint); the difference the user sees is which picker opens.
 */
export function AttachMenu({
  open,
  anchor,
  triggerRef,
  onClose,
  onPhoto,
  onRecordVideo,
  onDocument,
  onMusic,
  onPoll,
  onGame,
  onSchedule,
  onTimer,
  timerSeconds,
}: {
  open: boolean;
  /** Where the popover is pinned; null while the button has not been measured. */
  anchor: { top: number; left: number; right: number; bottom: number; width: number; height: number } | null;
  triggerRef: React.RefObject<HTMLButtonElement | null>;
  onClose: () => void;
  onPhoto: () => void;
  onRecordVideo: () => void;
  onDocument: () => void;
  onMusic: () => void;
  /** Omitted in a secret chat, where the server refuses polls. */
  onPoll?: () => void;
  /**
   * Omitted everywhere except a DIRECT chat: a game is a session between
   * exactly two people anchored to their chat, so the server refuses it in
   * groups, channels and secret chats — and an entry that always fails is
   * worse than an absent one (the poll rule).
   */
  onGame?: () => void;
  onSchedule?: () => void;
  onTimer?: () => void;
  timerSeconds?: number | null;
}) {
  /** Close first, then act: the menu must not stay open over the thing it opened. */
  const run = (fn: () => void) => () => {
    onClose();
    fn();
  };

  return (
    <Popover
      open={open && !!anchor}
      anchor={anchor}
      onClose={onClose}
      triggerRef={triggerRef}
      alignX="start"
      preferY="above"
      width={240}
      zIndex={66}
    >
      {/* Items only while open: the closed menu is re-rendered with the
          composer on every keystroke, and a closed Popover discards its
          children anyway. */}
      {open && anchor && (
        <div className="overflow-hidden rounded-2xl border border-line/60 bg-pop/90 p-1 shadow-pop backdrop-blur-sm">
          <MenuGroup>
            <MenuItem icon={<PhotoIcon />} onClick={run(onPhoto)}>
              <PersianText text={"Photo or video"} />
            </MenuItem>
            <MenuItem icon={<VideoIcon />} onClick={run(onRecordVideo)}>
              <PersianText text={"Record video message"} />
            </MenuItem>
            <MenuItem icon={<FileBoxIcon />} onClick={run(onDocument)}>
              <PersianText text={"Document / file"} />
            </MenuItem>
            <MenuItem icon={<MusicIcon />} onClick={run(onMusic)}>
              <PersianText text={"Music / audio"} />
            </MenuItem>
            {onSchedule && <MenuItem icon={<TimerIcon size={16} />} onClick={run(onSchedule)}><PersianText text="Send later" /></MenuItem>}
            {onTimer && <MenuItem icon={<TimerIcon size={16} />} onClick={run(onTimer)}><PersianText text="Self-destruct timer" />{timerSeconds ? ` · ${timerSeconds}s` : " · off"}</MenuItem>}
            {onPoll && (
              <MenuItem icon={<PollIcon />} onClick={run(onPoll)}>
                <PersianText text={"Poll"} />
              </MenuItem>
            )}
            {onGame && (
              <MenuItem icon={<GameIcon />} onClick={run(onGame)}>
                <PersianText text={"Game"} />
              </MenuItem>
            )}
          </MenuGroup>
        </div>
      )}
    </Popover>
  );
}
