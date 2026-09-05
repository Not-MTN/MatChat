"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import type { RectLike, XAlign } from "./Popover";

/**
 * The four popovers that float over the message thread: the emoji picker, the
 * attachment menu, the per-message reaction strip and the per-message "more"
 * menu.
 *
 * Extracted from ChatWindow.tsx in Phase 12. These were eight pieces of state,
 * two refs and an effect scattered through the component, all governed by one
 * invariant that was easy to miss when reading them apart: AT MOST ONE popover
 * is open at a time. Opening any of them closes the rest, which is why every
 * open* function below clears the others rather than only setting its own
 * state.
 *
 * Positioning stays here too. Anchors are captured as plain rectangles rather
 * than element references so the Popover can clamp to the viewport without
 * reading layout during render.
 */

/** Turn a live element into the plain rectangle Popover expects. */
function rectFrom(el: Element): RectLike {
  const r = el.getBoundingClientRect();
  return {
    top: r.top,
    left: r.left,
    right: r.right,
    bottom: r.bottom,
    width: r.width,
    height: r.height,
  };
}

export interface ChatPopovers {
  emojiOpen: boolean;
  emojiAnchor: RectLike | null;
  attachOpen: boolean;
  attachAnchor: RectLike | null;
  reactionFor: string | null;
  reactionAnchor: RectLike | null;
  reactionAlign: XAlign;
  reactionTriggerRef: React.RefObject<HTMLElement | null>;
  moreFor: string | null;
  moreAnchor: RectLike | null;
  moreAlign: XAlign;
  moreTriggerRef: React.RefObject<HTMLElement | null>;
  /** Close every popover. Safe to call when none is open. */
  closeAll: () => void;
  /** Toggle the emoji picker anchored to `button`. */
  toggleEmoji: (button: HTMLElement | null) => void;
  /** Toggle the attachment menu anchored to `button`. */
  toggleAttach: (button: HTMLElement | null) => void;
  /** Toggle the reaction strip for a message; `find` locates its trigger. */
  toggleReactionFor: (messageId: string, trigger: HTMLElement | null) => void;
  /** Toggle the "more" menu for a message. */
  toggleMoreFor: (messageId: string, trigger: HTMLElement | null) => void;
}

export function useChatPopovers(): ChatPopovers {
  const [emojiOpen, setEmojiOpen] = useState(false);
  const [emojiAnchor, setEmojiAnchor] = useState<RectLike | null>(null);
  const [attachOpen, setAttachOpen] = useState(false);
  const [attachAnchor, setAttachAnchor] = useState<RectLike | null>(null);

  const [reactionFor, setReactionFor] = useState<string | null>(null);
  const [reactionAnchor, setReactionAnchor] = useState<RectLike | null>(null);
  const [reactionAlign, setReactionAlign] = useState<XAlign>("start");
  const reactionTriggerRef = useRef<HTMLElement | null>(null);

  const [moreFor, setMoreFor] = useState<string | null>(null);
  const [moreAnchor, setMoreAnchor] = useState<RectLike | null>(null);
  const [moreAlign, setMoreAlign] = useState<XAlign>("start");
  const moreTriggerRef = useRef<HTMLElement | null>(null);

  const closeAll = useCallback(() => {
    setEmojiOpen(false);
    setEmojiAnchor(null);
    setReactionFor(null);
    setReactionAnchor(null);
    setMoreFor(null);
    setMoreAnchor(null);
    setAttachOpen(false);
    setAttachAnchor(null);
  }, []);

  // Read-current refs let the per-message togglers stay referentially stable.
  // The memoized message list is compared against these callbacks, so a new
  // identity on every render would re-render every bubble. Synced in an effect
  // because writing a ref during render is not safe in concurrent React.
  const reactionForRef = useRef<string | null>(null);
  const moreForRef = useRef<string | null>(null);
  useEffect(() => {
    reactionForRef.current = reactionFor;
    moreForRef.current = moreFor;
  }, [reactionFor, moreFor]);

  const toggleEmoji = useCallback(
    (button: HTMLElement | null) => {
      if (emojiOpen) {
        closeAll();
        return;
      }
      if (!button) return;
      setEmojiAnchor(rectFrom(button));
      setEmojiOpen(true);
      setAttachOpen(false);
      setAttachAnchor(null);
      setMoreFor(null);
      setReactionFor(null);
    },
    [emojiOpen, closeAll]
  );

  const toggleAttach = useCallback(
    (button: HTMLElement | null) => {
      if (attachOpen) {
        closeAll();
        return;
      }
      if (!button) return;
      setAttachAnchor(rectFrom(button));
      setAttachOpen(true);
      setEmojiOpen(false);
      setEmojiAnchor(null);
      setMoreFor(null);
      setReactionFor(null);
    },
    [attachOpen, closeAll]
  );

  const toggleReactionFor = useCallback((messageId: string, trigger: HTMLElement | null) => {
    if (reactionForRef.current === messageId) {
      setReactionFor(null);
      setReactionAnchor(null);
      return;
    }
    setMoreFor(null);
    setMoreAnchor(null);
    if (!trigger) return;
    const r = trigger.getBoundingClientRect();
    reactionTriggerRef.current = trigger;
    // Flip the strip's growth direction near the right edge so it never opens
    // off-screen.
    setReactionAlign(r.left + r.width / 2 > window.innerWidth / 2 ? "end" : "start");
    setReactionAnchor(rectFrom(trigger));
    setReactionFor(messageId);
  }, []);

  const toggleMoreFor = useCallback((messageId: string, trigger: HTMLElement | null) => {
    if (moreForRef.current === messageId) {
      setMoreFor(null);
      setMoreAnchor(null);
      return;
    }
    setReactionFor(null);
    setReactionAnchor(null);
    if (!trigger) return;
    const r = trigger.getBoundingClientRect();
    moreTriggerRef.current = trigger;
    setMoreAlign(r.left + r.width / 2 > window.innerWidth / 2 ? "end" : "start");
    setMoreAnchor(rectFrom(trigger));
    setMoreFor(messageId);
  }, []);

  return {
    emojiOpen,
    emojiAnchor,
    attachOpen,
    attachAnchor,
    reactionFor,
    reactionAnchor,
    reactionAlign,
    reactionTriggerRef,
    moreFor,
    moreAnchor,
    moreAlign,
    moreTriggerRef,
    closeAll,
    toggleEmoji,
    toggleAttach,
    toggleReactionFor,
    toggleMoreFor,
  };
}
