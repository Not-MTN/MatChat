/** Shared text hygiene for AI prompts and model output — strip control chars, cap length. */
export function cleanText(s: string, max: number): string {
  return String(s ?? "")
    .replace(/[\u0000-\u001F\u007F]/g, " ")
    .trim()
    .slice(0, max);
}
