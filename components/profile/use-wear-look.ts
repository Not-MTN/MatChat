"use client";
import { useCallback } from "react";
import { toastBad, toastOk } from "@/lib/ui-toast";
import { useMe, useUpdateMe } from "@/lib/chat-queries";
import type { SavedProfileLook } from "@/lib/discord-profile";
import { currentLookSnapshot, lookToProfileUpdate } from "@/lib/profile-looks";

/**
 * Put a look on the signed-in person's own profile, straight away, with Undo.
 *
 * There is no confirmation step on purpose: the app's rule is to act and offer
 * a way back rather than to ask first. The way back restores exactly what the
 * card was wearing before, taken at the moment of the tap.
 */
export function useWearLook() {
  const { data: me } = useMe();
  const updateMe = useUpdateMe();

  const wear = useCallback(
    (look: SavedProfileLook, message: string) => {
      if (!me) return;
      const before = currentLookSnapshot(me);
      updateMe.mutate(lookToProfileUpdate(look, me.profileStyle), {
        onSuccess: () => {
          toastOk(message, {
            // Undo is the only way back to the old look, so the toast stays
            // twice as long as an ordinary one.
            duration: 8000,
            action: {
              label: "Undo",
              onClick: () =>
                updateMe.mutate(before, {
                  onError: (err) =>
                    toastBad((err as Error)?.message || "Couldn't put your old look back"),
                }),
            },
          });
        },
        onError: (err) => toastBad((err as Error)?.message || "Couldn't copy this look"),
      });
    },
    [me, updateMe]
  );

  return { wear, ready: Boolean(me), pending: updateMe.isPending };
}
