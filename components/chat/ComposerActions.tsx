"use client";
import { type RefObject } from "react";
import type { RecordingMode } from "./RecorderBar";
import { Mic, Send, Smile, Video } from "./icons";

/**
 * The buttons at the right-hand end of the composer: emoji, and then either
 * send or record.
 *
 * ── Why the emoji button lives outside the send/record either-or ────────────
 * The reported bug ("after you start typing you can't type emojis") was a shape,
 * not a handler. The box's right-hand side used to be EITHER the emoji button and
 * the record button OR the send button, so the first character typed unmounted
 * the smiley and the picker — which needs its trigger to anchor to — could not be
 * opened again for that message. Every messenger draws it the other way round: the
 * mic is what makes way for send, and the emoji button never moves.
 *
 * It is its own component so that rule is something you can render and look at
 * (see the composer section of scripts/ui-verify.ts) rather than a property of a
 * 2,000-line file that a later edit can quietly undo.
 */
export function ComposerActions({
  emojiBtnRef,
  emojiOpen,
  onToggleEmoji,
  emojiDisabled,
  hasContent,
  onSend,
  sendDisabled,
  editing,
  recording,
  recordMode,
  lockArmed,
  cancelArmed,
  recorderDisabled,
  onHoldStart,
  onHoldMove,
  onHoldEnd,
}: {
  emojiBtnRef: RefObject<HTMLButtonElement | null>;
  emojiOpen: boolean;
  onToggleEmoji: () => void;
  emojiDisabled: boolean;
  /** Anything typed or attached: send takes the record button's place. */
  hasContent: boolean;
  onSend: () => void;
  sendDisabled: boolean;
  editing: boolean;
  recording: boolean;
  recordMode: RecordingMode;
  lockArmed: boolean;
  cancelArmed: boolean;
  recorderDisabled: boolean;
  onHoldStart: (e: React.PointerEvent<HTMLButtonElement>) => void;
  onHoldMove: (e: React.PointerEvent<HTMLButtonElement>) => void;
  onHoldEnd: (e: React.PointerEvent<HTMLButtonElement>) => void;
}) {
  return (
    <>
  {/*
    The emoji picker is always offered, so an emoji can be added to a
    message that has already been started.

    It used to be one half of an either/or: the box's right-hand side was
    EITHER the emoji button and the record button OR a send button, so the
    first character typed replaced the smiley with send and the picker
    became unreachable for that message ("after you start typing you can't
    type emojis"). Every messenger draws it the other way round: the mic
    is what makes way for send, and the emoji button never moves.
  */}
  <button
    ref={emojiBtnRef}
    onClick={onToggleEmoji}
    disabled={emojiDisabled}
    aria-label="Emoji"
    className={`flex h-9 w-9 shrink-0 items-center justify-center rounded-full transition-colors disabled:opacity-40 hover:bg-hover-2 ${
      emojiOpen ? "bg-hover-2 text-accent" : "text-mist hover:text-ink"
    }`}
  >
    <Smile />
  </button>

  {hasContent ? (
    <button
      onClick={onSend}
      disabled={sendDisabled}
      aria-label={editing ? "Save edit" : "Send message"}
      className="flex h-9 w-9 shrink-0 items-center justify-center rounded-full bg-accent text-white glow-accent transition-transform hover:scale-105 active:scale-95 disabled:opacity-50"
    >
      <Send />
    </button>
  ) : (
    <>
      {/*
        A recording is bytes like any other file, so a secret chat takes
        it too: uploadRecording seals the clip before it is uploaded and
        sendMedia seals the caption. What a secret chat still refuses is
        hosted media — a sticker or GIF is a URL, not bytes.
      */}
      <button
        type="button"
        disabled={recorderDisabled}
        aria-label={
          recording
            ? "Recording in progress"
            : recordMode === "video_message"
              ? "Record a video message (hold). Tap to switch to voice."
              : "Record a voice message (hold). Tap to switch to video."
        }
        onPointerDown={onHoldStart}
        onPointerMove={onHoldMove}
        onPointerUp={onHoldEnd}
        onPointerCancel={onHoldEnd}
        onLostPointerCapture={onHoldEnd}
        onContextMenu={(e) => e.preventDefault()}
        style={{ touchAction: "none" }}
        className={`flex h-9 w-9 shrink-0 select-none items-center justify-center rounded-full transition-colors disabled:opacity-40 [-webkit-touch-callout:none] ${
          recording
            ? "bg-danger/15 text-danger"
            : lockArmed
              ? "bg-accent text-white glow-accent"
              : cancelArmed
                ? "bg-danger text-white"
                : "text-mist hover:bg-hover-2 hover:text-ink"
        }`}
      >
        {recording ? (
          <span className="relative flex h-2.5 w-2.5">
            <span className="absolute inline-flex h-full w-full animate-ping rounded-full bg-danger opacity-75" />
            <span className="relative inline-flex h-2.5 w-2.5 rounded-full bg-danger" />
          </span>
        ) : recordMode === "video_message" ? (
          <Video />
        ) : (
          <Mic />
        )}
      </button>
    </>
  )}
    </>
  );
}
