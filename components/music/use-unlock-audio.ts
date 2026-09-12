"use client";
import { useCallback } from "react";
import { unlockAudio } from "@/lib/player";

/**
 * Returns pointer/touch handlers that unlock the shared <audio> under the same
 * user gesture that starts play. Essential on iOS Safari / some Android
 * WebViews where a delayed play() after fetch() is treated as non-gesture.
 */
export function useUnlockAudio() {
  return useCallback(() => {
    unlockAudio();
  }, []);
}
