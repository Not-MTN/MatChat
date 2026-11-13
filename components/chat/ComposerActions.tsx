"use client";
import { useT as usePersianText } from "@/lib/i18n";
import React, { useRef, useState } from "react";
import {
  MESSAGE_SEND_EFFECTS,
  type MessageSendEffectId,
} from "@/lib/chat-themes";
import { SparklePrismIcon } from "@/components/ui/AppIcons";

export type RecordMode = "voice" | "video" | "video_message";

export interface ComposerActionsProps {
  emojiBtnRef?: React.RefObject<HTMLButtonElement | null>;
  emojiOpen: boolean;
  onToggleEmoji: () => void;
  emojiDisabled?: boolean;

  hasContent: boolean;
  onSend: () => void;
  onSendWithEffect?: (effect: MessageSendEffectId) => void;
  sendDisabled?: boolean;
  editing?: boolean;

  recording: boolean;
  recordMode: RecordMode;
  lockArmed?: boolean;
  cancelArmed?: boolean;
  recorderDisabled?: boolean;
  onHoldStart: (e: React.PointerEvent<HTMLButtonElement>) => void;
  onHoldMove: (e: React.PointerEvent<HTMLButtonElement>) => void;
  onHoldEnd: (e: React.PointerEvent<HTMLButtonElement>) => void;
}

/**
 * Right-hand controls of the message composer:
 * `[Emoji] ([FX] [Send] | [Record])`.
 * When `onSendWithEffect` is supplied and `hasContent && !editing`, users can
 * tap the FX sparkle pill OR long-press / right-click Send to launch iMessage ×
 * Telegram Send Effects (Slam, Loud, Gentle, Invisible Ink, Neon Laser, Confetti).
 */
export function ComposerActions({
  emojiBtnRef,
  emojiOpen,
  onToggleEmoji,
  emojiDisabled,
  hasContent,
  onSend,
  onSendWithEffect,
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
}: ComposerActionsProps) {
  const translateStaticLabel = usePersianText();
  const [fxOpen, setFxOpen] = useState(false);
  const holdTimerRef = useRef<number | null>(null);
  const longPressedRef = useRef(false);

  const showSend = hasContent || !!editing;
  const isFxMenuVisible = fxOpen && Boolean(onSendWithEffect) && showSend && !editing;

  return (
    <div className="relative flex shrink-0 items-center gap-0.5 self-end">
      {/* Floating Send-with-Effect Menu */}
      {isFxMenuVisible && onSendWithEffect && (
        <div
          role="menu"
          aria-label={translateStaticLabel("Send with effect")}
          className="absolute bottom-12 end-0 z-50 w-56 rounded-2xl border border-line bg-panel/95 p-2 shadow-modal backdrop-blur-sm"
        >
          <div className="px-2 pb-1.5 pt-0.5 text-[10px] font-extrabold uppercase tracking-wider text-mist">
            {translateStaticLabel("Send with Effect")}
          </div>
          <div className="space-y-1">
            {MESSAGE_SEND_EFFECTS.map((fx) => (
              <button
                key={fx.id}
                type="button"
                onClick={() => {
                  setFxOpen(false);
                  onSendWithEffect(fx.id);
                }}
                className="flex w-full items-center justify-between gap-2 rounded-xl px-2.5 py-1.5 text-start transition hover:bg-hover"
              >
                <div className="min-w-0">
                  <div className="text-xs font-bold text-ink">{fx.label}</div>
                  <div className="truncate text-[10px] text-fog">
                    {fx.subtitle}
                  </div>
                </div>
                <span
                  className={`shrink-0 rounded-full px-2 py-0.5 text-[9px] font-extrabold uppercase ${fx.badgeColor}`}
                >
                  FX
                </span>
              </button>
            ))}
          </div>
        </div>
      )}

      <button
        ref={emojiBtnRef}
        type="button"
        onClick={onToggleEmoji}
        disabled={emojiDisabled}
        aria-label={translateStaticLabel("Emoji")}
        aria-expanded={emojiOpen}
        className={`mc-press flex h-9 w-9 shrink-0 items-center justify-center rounded-full transition-colors disabled:opacity-40 ${
          emojiOpen ? "bg-hover-2 text-accent" : "text-mist hover:bg-hover-2 hover:text-ink"
        }`}
      >
        <SmileyIcon />
      </button>

      {showSend && onSendWithEffect && !editing && (
        <button
          type="button"
          onClick={() => setFxOpen((v) => !v)}
          disabled={sendDisabled}
          aria-label={translateStaticLabel("Send effects")}
          title={translateStaticLabel("Send with effect (or hold Send)")}
          className={`flex h-8 w-8 shrink-0 items-center justify-center rounded-full transition-colors disabled:opacity-40 ${
            fxOpen ? "bg-accent/20 text-accent" : "text-mist hover:bg-hover-2 hover:text-accent"
          }`}
        >
          <SparklePrismIcon size={15} />
        </button>
      )}

      {showSend ? (
        <button
          type="button"
          onClick={() => {
            if (longPressedRef.current) {
              longPressedRef.current = false;
              return;
            }
            onSend();
          }}
          onContextMenu={(e) => {
            if (onSendWithEffect && !editing) {
              e.preventDefault();
              setFxOpen((v) => !v);
            }
          }}
          onPointerDown={() => {
            if (!onSendWithEffect || editing) return;
            longPressedRef.current = false;
            holdTimerRef.current = window.setTimeout(() => {
              longPressedRef.current = true;
              setFxOpen(true);
            }, 340);
          }}
          onPointerUp={() => {
            if (holdTimerRef.current) {
              window.clearTimeout(holdTimerRef.current);
              holdTimerRef.current = null;
            }
          }}
          onPointerLeave={() => {
            if (holdTimerRef.current) {
              window.clearTimeout(holdTimerRef.current);
              holdTimerRef.current = null;
            }
          }}
          disabled={sendDisabled}
          aria-label={editing ? "Save edit" : "Send message"}
          className="mc-press flex h-9 w-9 shrink-0 items-center justify-center rounded-full bg-accent text-white shadow-sm transition-transform hover:brightness-105 active:scale-95 disabled:opacity-40"
        >
          {editing ? <CheckIcon /> : <SendIcon />}
        </button>
      ) : (
        <button
          type="button"
          disabled={recorderDisabled}
          onPointerDown={onHoldStart}
          onPointerMove={onHoldMove}
          onPointerUp={onHoldEnd}
          onPointerCancel={onHoldEnd}
          onLostPointerCapture={onHoldEnd}
          aria-label={
            recordMode === "voice"
              ? "Record a voice message (hold to record, tap to switch to video)"
              : "Record a video message (hold to record, tap to switch to voice)"
          }
          title={translateStaticLabel("Hold to record · tap to switch voice/video")}
          className={`mc-press flex h-9 w-9 shrink-0 touch-none select-none items-center justify-center rounded-full transition-colors disabled:opacity-40 ${
            recording
              ? cancelArmed
                ? "scale-110 bg-danger text-white shadow-md"
                : lockArmed
                  ? "scale-110 bg-emerald-500 text-white shadow-md"
                  : "scale-125 bg-accent text-white shadow-lg ring-4 ring-accent/25"
              : "text-mist hover:bg-hover-2 hover:text-ink"
          }`}
        >
          {recordMode === "voice" ? <MicIcon /> : <CameraCircleIcon />}
        </button>
      )}
    </div>
  );
}

function SmileyIcon() {
  return (
    <svg width="21" height="21" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.9" strokeLinecap="round" strokeLinejoin="round">
      <circle cx="12" cy="12" r="10" />
      <path d="M8 14s1.5 2 4 2 4-2 4-2" />
      <line x1="9" y1="9" x2="9.01" y2="9" strokeWidth="2.6" />
      <line x1="15" y1="9" x2="15.01" y2="9" strokeWidth="2.6" />
    </svg>
  );
}

function SendIcon() {
  return (
    <svg width="17" height="17" viewBox="0 0 24 24" fill="currentColor" className="translate-x-[1px] rtl:-translate-x-[1px] rtl:-scale-x-100">
      <path d="M3.4 20.4l17.45-7.48a1 1 0 0 0 0-1.84L3.4 3.6a.993.993 0 0 0-1.39.91L2 9.12c0 .5.37.93.87.99L17 12 2.87 13.88c-.5.07-.87.5-.87 1l.01 4.61c0 .71.73 1.2 1.39.91z" />
    </svg>
  );
}

function CheckIcon() {
  return (
    <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.5" strokeLinecap="round" strokeLinejoin="round">
      <polyline points="20 6 9 17 4 12" />
    </svg>
  );
}

function MicIcon() {
  return (
    <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.9" strokeLinecap="round" strokeLinejoin="round">
      <rect x="9" y="2" width="6" height="12" rx="3" />
      <path d="M5 10a7 7 0 0 0 14 0" />
      <line x1="12" y1="19" x2="12" y2="22" />
    </svg>
  );
}

function CameraCircleIcon() {
  return (
    <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.9" strokeLinecap="round" strokeLinejoin="round">
      <circle cx="12" cy="12" r="9.5" strokeDasharray="2.5 2.5" />
      <polygon points="10.5 8.8 16 12 10.5 15.2 10.5 8.8" fill="currentColor" stroke="none" />
    </svg>
  );
}
