"use client";
import React, { useEffect, useRef, useState } from "react";
import { EmojiPicker } from "@/components/chat/EmojiPicker";
import { MAX_MESSAGE_LENGTH } from "@/lib/constants";

/** Composer height cap before it starts scrolling internally. */
const MAX_TEXTAREA_HEIGHT = 140;
/** Show the "characters left" counter once the draft gets close to the limit. */
const COUNTER_THRESHOLD = MAX_MESSAGE_LENGTH - 300;

/**
 * The message composer: attach, auto-growing textarea, emoji and send.
 *
 * Extracted from ChatWindow so the emoji picker's anchor is the emoji *button*
 * rather than the whole composer — which is what lets the picker sit exactly
 * above that button and flip/clamp on small screens instead of being pinned to
 * the full width of the bar and overflowing.
 */
export function Composer({
  onSend,
  sending,
  onUnavailable,
  replyTo,
  onCancelReply,
}: {
  onSend: (content: string) => void;
  sending: boolean;
  onUnavailable: (what: string) => void;
  /** The message being replied to, shown as a cancellable banner. */
  replyTo?: { id: string; name: string; excerpt: string } | null;
  onCancelReply?: () => void;
}) {
  const [draft, setDraft] = useState("");
  const [pickerOpen, setPickerOpen] = useState(false);

  const inputRef = useRef<HTMLTextAreaElement>(null);
  const emojiBtnRef = useRef<HTMLButtonElement>(null);

  // Focus the composer when a reply starts, so you can just begin typing.
  useEffect(() => {
    if (replyTo) inputRef.current?.focus();
  }, [replyTo]);

  // Auto-grow the textarea with the draft, capped.
  useEffect(() => {
    const el = inputRef.current;
    if (!el) return;
    el.style.height = "0px";
    el.style.height = `${Math.min(el.scrollHeight, MAX_TEXTAREA_HEIGHT)}px`;
  }, [draft]);

  const submit = () => {
    const content = draft.trim();
    if (!content || sending) return;
    onSend(content);
    setDraft("");
    setPickerOpen(false);
    // Reset the height immediately so the bar doesn't stay tall for a frame.
    requestAnimationFrame(() => {
      const el = inputRef.current;
      if (el) el.style.height = "auto";
    });
  };

  /** Insert at the caret rather than appending, so emoji land where you're typing. */
  const insertEmoji = (emoji: string) => {
    const el = inputRef.current;
    if (!el) {
      setDraft((d) => d + emoji);
      return;
    }
    const start = el.selectionStart ?? draft.length;
    const end = el.selectionEnd ?? draft.length;
    const next = draft.slice(0, start) + emoji + draft.slice(end);
    if (next.length > MAX_MESSAGE_LENGTH) return;
    setDraft(next);
    requestAnimationFrame(() => {
      el.focus();
      const caret = start + emoji.length;
      el.setSelectionRange(caret, caret);
    });
  };

  const hasDraft = draft.trim().length > 0;
  const remaining = MAX_MESSAGE_LENGTH - draft.length;

  return (
    <div className="composer-wrap">
      {replyTo && (
        <div className="reply-banner">
          <span className="reply-banner-bar" aria-hidden />
          <span className="reply-banner-body">
            <span className="reply-banner-name">Replying to {replyTo.name}</span>
            <span className="reply-banner-text">{replyTo.excerpt}</span>
          </span>
          <button
            type="button"
            onClick={onCancelReply}
            aria-label="Cancel reply"
            className="reply-banner-close"
          >
            <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.3" strokeLinecap="round">
              <path d="M18 6 6 18M6 6l12 12" />
            </svg>
          </button>
        </div>
      )}

      <div className={`composer ${pickerOpen ? "is-focused" : ""}`}>
        <button
          type="button"
          onClick={() => onUnavailable("Attachments")}
          aria-label="Attach a file"
          className="composer-btn"
        >
          <PaperclipIcon />
        </button>

        <div className="composer-field">
          <textarea
            ref={inputRef}
            value={draft}
            onChange={(e) => setDraft(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === "Enter" && !e.shiftKey) {
                e.preventDefault();
                submit();
              }
              // Escape abandons a reply without clearing what you have typed.
              if (e.key === "Escape" && replyTo) {
                e.preventDefault();
                onCancelReply?.();
              }
            }}
            rows={1}
            placeholder="Message"
            maxLength={MAX_MESSAGE_LENGTH}
            aria-label="Message"
            className="composer-input"
          />
          {draft.length > COUNTER_THRESHOLD && (
            <span className={`composer-counter ${remaining < 40 ? "is-low" : ""}`}>
              {remaining}
            </span>
          )}
        </div>

        <button
          ref={emojiBtnRef}
          type="button"
          onClick={() => setPickerOpen((v) => !v)}
          aria-label="Insert emoji"
          aria-expanded={pickerOpen}
          className={`composer-btn ${pickerOpen ? "is-active" : ""}`}
        >
          <SmileIcon />
        </button>

        {hasDraft ? (
          <button
            type="button"
            onClick={submit}
            disabled={sending}
            aria-label="Send message"
            className="composer-send"
          >
            {sending ? <SpinnerIcon /> : <SendIcon />}
          </button>
        ) : (
          <button
            type="button"
            onClick={() => onUnavailable("Voice messages")}
            aria-label="Record a voice message"
            className="composer-btn"
          >
            <MicIcon />
          </button>
        )}
      </div>

      <EmojiPicker
        open={pickerOpen}
        anchorRef={emojiBtnRef}
        onClose={() => setPickerOpen(false)}
        onPick={insertEmoji}
        prefer="top"
        align="end"
        title="Insert emoji"
      />
    </div>
  );
}

function SendIcon() {
  return (
    <svg width="19" height="19" viewBox="0 0 24 24" fill="currentColor" aria-hidden>
      <path d="M3.4 20.4 21.85 12.6a.65.65 0 0 0 0-1.2L3.4 3.6a.6.6 0 0 0-.83.67L4.1 11.1c.04.26.25.46.5.5l8.9 1.2-8.9 1.2c-.26.04-.47.24-.5.5l-1.53 6.83a.6.6 0 0 0 .83.67Z" />
    </svg>
  );
}
function PaperclipIcon() {
  return (
    <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.9" strokeLinecap="round" strokeLinejoin="round" aria-hidden>
      <path d="m21.44 11.05-9.19 9.19a6 6 0 0 1-8.49-8.49l8.57-8.57A4 4 0 1 1 18 8.84l-8.59 8.57a2 2 0 0 1-2.83-2.83l8.49-8.48" />
    </svg>
  );
}
function SmileIcon() {
  return (
    <svg width="21" height="21" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden>
      <circle cx="12" cy="12" r="9" />
      <path d="M8.5 14.5s1.3 1.8 3.5 1.8 3.5-1.8 3.5-1.8" />
      <path d="M9 9.5h.01M15 9.5h.01" strokeWidth="2.6" />
    </svg>
  );
}
function MicIcon() {
  return (
    <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden>
      <path d="M12 2a3 3 0 0 0-3 3v7a3 3 0 0 0 6 0V5a3 3 0 0 0-3-3Z" />
      <path d="M19 10v2a7 7 0 0 1-14 0v-2" />
      <path d="M12 19v3" />
    </svg>
  );
}
function SpinnerIcon() {
  return (
    <svg width="18" height="18" viewBox="0 0 24 24" fill="none" className="composer-spinner" aria-hidden>
      <circle cx="12" cy="12" r="9" stroke="currentColor" strokeWidth="2.6" opacity="0.25" />
      <path d="M21 12a9 9 0 0 0-9-9" stroke="currentColor" strokeWidth="2.6" strokeLinecap="round" />
    </svg>
  );
}
