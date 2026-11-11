"use client";

import { useEffect, useRef } from "react";

// Shared stack: if two of these overlays are open, Escape belongs to the newest
// one, not to whichever component happened to attach a document listener first.
const stack: Array<{ close: () => void }> = [];
function onKey(event: KeyboardEvent) {
  if (event.key !== "Escape" || event.defaultPrevented || stack.length === 0) return;
  event.preventDefault();
  event.stopPropagation();
  stack[stack.length - 1].close();
}

/** Escape dismisses an active, non-Modal overlay without also closing its parent. */
export function useEscapeClose(open: boolean, onClose: () => void) {
  const closeRef = useRef(onClose);
  useEffect(() => { closeRef.current = onClose; }, [onClose]);
  useEffect(() => {
    if (!open) return;
    const entry = { close: () => closeRef.current() };
    if (stack.length === 0) document.addEventListener("keydown", onKey);
    stack.push(entry);
    return () => {
      const index = stack.indexOf(entry);
      if (index !== -1) stack.splice(index, 1);
      if (stack.length === 0) document.removeEventListener("keydown", onKey);
    };
  }, [open]);
}
