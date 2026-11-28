/**
 * Translating toast wrappers — the only place UI feedback may call sonner.
 *
 * Every user-visible message must reach the eyes in the reader's language, and
 * toasts fire from plain callbacks where hooks cannot reach. These wrappers
 * translate through the same table as the rest of the interface (`translate`
 * in lib/i18n.ts) at call time, using a module-level language mirror that the
 * prefs provider keeps current (setUiLanguage). Dynamic text (error messages,
 * composed sentences) passes through untranslated — the table lookup misses
 * and the original string stands.
 *
 * `npm run verify:i18n` enforces the discipline: no other module imports
 * sonner's toast, and every plain-string message routed through these
 * wrappers exists in the Persian table.
 */
import { toast } from "sonner";
import { translate } from "./i18n";

type ToastOptions = Parameters<typeof toast>[1];

let language: "en" | "fa" = "en";

/** Kept current by the prefs provider; toasts fired outside React read it. */
export function setUiLanguage(next: "en" | "fa"): void {
  language = next;
}

const tl = (text: string): string => translate(language, text);

/** Positive feedback — "Saved", "Added", "Copied". */
export function toastOk(message: string, options?: Parameters<typeof toast.success>[1]) {
  return toast.success(tl(message), options);
}

/** Failures — the message should say what to do next, not just what broke. */
export function toastBad(message: string, options?: Parameters<typeof toast.error>[1]) {
  return toast.error(tl(message), options);
}

/** Neutral notices — "Signed out", "Removed". */
export function toastInfo(message: string, options?: ToastOptions) {
  return toast(tl(message), options);
}
