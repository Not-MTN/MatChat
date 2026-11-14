/**
 * The two pieces of arithmetic behind the staff health page (5.11).
 *
 * Split out of the panel for one reason: they are the only part with a verdict in
 * them, and a verdict that lives inside JSX can only be tested by rendering it.
 * Here the thresholds are data, so the tile's colour and its sentence cannot
 * drift apart — and `verify` can assert the table without a browser.
 */

/** A human duration, in the vocabulary a status line uses. */
export function humanAge(seconds: number | null): string {
  if (seconds === null) return "never";
  if (seconds < 60) return `${seconds}s ago`;
  if (seconds < 3600) return `${Math.floor(seconds / 60)}m ago`;
  if (seconds < 86_400) return `${Math.floor(seconds / 3600)}h ago`;
  return `${Math.floor(seconds / 86_400)}d ago`;
}

/**
 * The lag thresholds, in one place so the colour and the sentence cannot disagree.
 *
 * The cleanup job is expected to run on a schedule; two missed ticks is a
 * warning, six is a failure. Stated as data rather than as three inline
 * comparisons in the JSX, because "the tile is amber but the text says fine" is
 * the classic dashboard bug.
 */
export function jobVerdict(lagSeconds: number | null, running: boolean): "ok" | "warn" | "bad" {
  if (running) return "ok";
  if (lagSeconds === null) return "bad";
  if (lagSeconds > 6 * 3600) return "bad";
  if (lagSeconds > 2 * 3600) return "warn";
  return "ok";
}
