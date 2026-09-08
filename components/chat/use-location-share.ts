"use client";
import { useCallback } from "react";
import { toast } from "sonner";

/** What `/api/messages/location` takes — the same fields `useSendLocation` sends. */
export interface LocationSendFields {
  chatId: string;
  latitude: number;
  longitude: number;
  label?: string;
  replyToId?: string | null;
  clientKey?: string;
}

/** PERMISSION_DENIED in the Geolocation spec. */
const GEO_DENIED = 1;

/**
 * "Where I am right now", as a tap on the composer.
 *
 * Asked of the browser at the moment of the tap, never watched: there is no
 * tracking loop here, one `getCurrentPosition` per press. `maximumAge` lets a
 * five-minute-old fix answer a request that is indoors and slow, which is the
 * difference between a pin and a spinner; the accuracy the server keeps is ~100 m
 * either way (see lib/queries → metadata).
 *
 * Any caption already typed becomes the place label, because "the corner table"
 * attached to a coordinate is the whole reason people send one.
 *
 * The permission error is spelled out per case because "User denied Geolocation"
 * is not a sentence that tells anyone which of the two fixes they have: change a
 * browser setting, or try again outdoors.
 */
export function useLocationShare({
  chatId,
  draft,
  replyTo,
  sendLocation,
  closePopovers,
  clearComposer,
}: {
  chatId: string;
  draft: string;
  replyTo: { id: string } | null;
  sendLocation: { mutate: (fields: LocationSendFields) => void };
  /** The picker/popover layer, dismissed before a browser prompt steals focus. */
  closePopovers: () => void;
  /** Runs once the send is on its way, so a refused prompt keeps the caption. */
  clearComposer: () => void;
}) {
  return useCallback(() => {
    closePopovers();
    if (typeof navigator === "undefined" || !("geolocation" in navigator)) {
      toast.error("This browser cannot share a location");
      return;
    }
    navigator.geolocation.getCurrentPosition(
      (pos) => {
        sendLocation.mutate({
          chatId,
          latitude: pos.coords.latitude,
          longitude: pos.coords.longitude,
          label: draft.trim() || undefined,
          replyToId: replyTo?.id ?? null,
          clientKey: crypto.randomUUID(),
        });
        clearComposer();
      },
      (err) =>
        toast.error(
          // TS's lib.dom types the code as a plain number, so the constant is
          // spelled out rather than reached for off the error object.
          err.code === GEO_DENIED
            ? "Location is blocked for this site in your browser settings"
            : "Could not read your position — check the browser's permission prompt and try again"
        ),
      { enableHighAccuracy: false, timeout: 10_000, maximumAge: 5 * 60_000 }
    );
  }, [chatId, clearComposer, closePopovers, draft, replyTo, sendLocation]);
}
