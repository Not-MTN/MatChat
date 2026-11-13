"use client";
import { useEffect } from "react";

/**
 * Seed the composer with text shared from another app (7.7).
 *
 * A shared message lands as a DRAFT, never as a send: the person still chooses
 * the conversation and can still edit the words. It is written once — the
 * parent reports consumption — so switching chats does not paste the same text
 * into the next one, and an existing draft is never overwritten by it.
 */
export function useSharedDraft(
  initialDraft: string | undefined,
  setDraft: (next: string | ((prev: string) => string)) => void,
  onConsumed: (() => void) | undefined
): void {
  useEffect(() => {
    if (!initialDraft) return;
    setDraft((prev: string) => (prev.trim() ? prev : initialDraft));
    onConsumed?.();
  }, [initialDraft, setDraft, onConsumed]);
}
