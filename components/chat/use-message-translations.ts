"use client";
import { useCallback, useState } from "react";
import { toastInfo } from "@/lib/ui-toast";
import type { MessageRow } from "@/lib/chat-format";
import { translateMessage } from "@/lib/on-device-translate";

/**
 * On-device translations for the open thread (7.14).
 *
 * ── WHAT IT KEEPS, AND WHAT IT REFUSES TO KEEP ────────────────────────────
 * A `Record<messageId, string>` for the mounted thread and nothing else. No
 * persistence, no query cache, no server round trip: the translation is a
 * reading aid, and a second copy of somebody's words is exactly the shadow copy
 * a chat with secret conversations should not leave behind. Leaving the thread
 * drops every one of them.
 *
 * ── WHY THE FAILURE COPY IS LONG ──────────────────────────────────────────
 * "Couldn't translate" on its own invites the assumption that the text went
 * somewhere and came back broken. It did not go anywhere, and the toast says so:
 * the model runs in the browser, so the failure is about the DEVICE, not about
 * the message.
 */
export function useMessageTranslations(target: "en" | "fa") {
  const [translations, setTranslations] = useState<Record<string, string>>({});
  const [translatingId, setTranslatingId] = useState<string | null>(null);

  const requestTranslate = useCallback(
    async (message: MessageRow) => {
      // Toggle: a second tap puts the original back, because a translation you
      // cannot dismiss is one more reason to stop trusting the bubble.
      if (translations[message.id]) {
        setTranslations((prev) => {
          const next = { ...prev };
          delete next[message.id];
          return next;
        });
        return;
      }
      const body = message.content?.trim();
      if (!body) return;
      setTranslatingId(message.id);
      const result = await translateMessage(body, target);
      setTranslatingId((current) => (current === message.id ? null : current));
      if (!result.ok) {
        toastInfo(
          result.reason === "unsupported"
            ? "This browser can't translate on-device"
            : "Couldn't translate that message",
          {
            description:
              result.reason === "unsupported"
                ? "Translation runs in the browser so the text never leaves your device. Chrome and Edge support it today."
                : "Nothing was sent anywhere — the text stayed on this device.",
          }
        );
        return;
      }
      setTranslations((prev) => ({ ...prev, [message.id]: result.text }));
    },
    [translations, target]
  );

  return { translations, translatingId, requestTranslate };
}
