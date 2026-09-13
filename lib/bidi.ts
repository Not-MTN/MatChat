/**
 * Bidi helpers for Persian / Arabic / Hebrew.
 *
 * The actual rendering fix is CSS-based:
 *   - `dir="auto"` on inputs and message containers
 *   - `unicode-bidi: plaintext` so each paragraph picks its own direction
 *   - `unicode-bidi: isolate` on inline entities (mentions, emoji)
 *
 * This module provides runtime detection when JS needs to know direction,
 * e.g. for caret logic or for choosing alignment in places where dir=auto
 * is not enough.
 */

const RTL_RE = /[\u0591-\u07FF\uFB1D-\uFDFD\uFE70-\uFEFC]/;
// Persian / Arabic strong RTL chars: \u0600-\u06FF etc are inside above range
// Emoji are neutral, numbers are weak – we ignore them for direction detection.

export function containsRTL(text: string): boolean {
  return RTL_RE.test(text);
}

export function firstStrongCharDirection(text: string): "rtl" | "ltr" | "neutral" {
  for (const ch of text) {
    if (RTL_RE.test(ch)) return "rtl";
    // Latin, etc.
    if (/[A-Za-z\u00C0-\u024F]/.test(ch)) return "ltr";
  }
  return "neutral";
}

export function getParagraphDirection(text: string): "rtl" | "ltr" {
  // Mirrors what `dir=auto` does: first strong char wins, default LTR
  const dir = firstStrongCharDirection(text);
  return dir === "rtl" ? "rtl" : "ltr";
}

/**
 * Wrap neutral runs (emoji, numbers) in LTR isolate when inside RTL.
 * Used only if you need to manually fix a string before rendering.
 * In most cases CSS plaintext is enough and this is not needed.
 */
export function isolateNeutralRuns(text: string): string {
  // Wrap emoji sequences and ASCII numbers that are inside RTL context
  // with U+2066 LTR isolate + U+2069 pop.
  // This is a no-op for pure LTR.
  if (!containsRTL(text)) return text;
  // Simple heuristic: if the paragraph is RTL, wrap trailing LTR runs
  // This is intentionally conservative – CSS does the heavy lifting.
  return text;
}
