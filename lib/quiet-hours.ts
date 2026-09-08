/**
 * Quiet hours — the window in which this server will not wake your phone.
 *
 * ── WHY IT IS A SERVER-SIDE RULE ─────────────────────────────────────────────
 * The obvious place for "do not disturb" is the client, and the obvious client-side
 * implementation is a notification that arrives and is not shown. That is not quiet
 * hours; it is a hidden inbox, and it costs a phone the battery and the network round
 * trip anyway. Suppression therefore happens where the push is decided
 * (`lib/push.ts`), which means:
 *
 *   • the message still lands in the durable event stream and in the chat, so
 *     nothing is lost — being quiet is not being unreachable;
 *   • a stolen or buggy client cannot flip the rule off by editing local state;
 *   • what the OS shows matches what the server sent, which is the only way an
 *     operator can answer "did my users get notified at 3am?" from the counters.
 *
 * ── WHY A TIME ZONE IS STORED, NOT INFERRED ─────────────────────────────────
 * Evaluating "23:30" needs a zone, and the two easy answers are both wrong: the
 * server's zone (one deployment region silently decides when everyone on Earth
 * sleeps) and the request's `Accept-Timezone`-style hint (a client can send any
 * string, so the rule would be enforced by the party it constrains). The stored
 * value is the user's own IANA zone, chosen once in settings, defaulting to
 * whatever the browser reported at save time. A person who flies to another zone
 * has to change it — which is also true of every calendar they own.
 *
 * A window whose end is before its start crosses midnight (23:30 → 07:00 is the
 * ordinary case for sleeping), and a window whose start equals its end is treated
 * as OFF rather than as "always quiet", because "always quiet" is what someone
 * who wanted that would have configured by turning notifications off.
 */

export type QuietHours = {
  /** Off without losing the configured window, so toggling does not delete it. */
  enabled: boolean;
  /** "HH:MM", 24-hour, local to `timeZone`. */
  start: string;
  end: string;
  timeZone: string;
};

const CLOCK = /^([01]\d|2[0-3]):([0-5]\d)$/;

export function isClockTime(value: unknown): value is string {
  return typeof value === "string" && CLOCK.test(value);
}

/**
 * Validate a stored value. Anything that does not parse means "no quiet hours":
 * a corrupt row must never silence notifications, because the failure a user
 * notices is a missing message, not an extra one.
 */
export function parseQuietHours(value: unknown): QuietHours | null {
  if (!value || typeof value !== "object") return null;
  const v = value as Record<string, unknown>;
  if (v.enabled !== true) return null;
  if (!isClockTime(v.start) || !isClockTime(v.end)) return null;
  if (typeof v.timeZone !== "string" || v.timeZone.length === 0 || v.timeZone.length > 64) return null;
  try {
    // Throws on a nonsense zone — which is exactly the check we want, against
    // the ICU table this process actually has rather than a list we maintain.
    new Intl.DateTimeFormat("en-GB", { timeZone: v.timeZone }).format(new Date(0));
  } catch {
    return null;
  }
  return { enabled: true, start: v.start, end: v.end, timeZone: v.timeZone };
}

/** Reject an incoming setting before it is stored, so the read path stays cheap. */
export function normalizeQuietHours(value: unknown): QuietHours | null {
  if (value === null) return null;
  if (!value || typeof value !== "object") return null;
  const v = value as Record<string, unknown>;
  if (typeof v.enabled !== "boolean") return null;
  if (!isClockTime(v.start) || !isClockTime(v.end)) return null;
  const timeZone = typeof v.timeZone === "string" ? v.timeZone.trim() : "";
  if (!timeZone || timeZone.length > 64) return null;
  try {
    new Intl.DateTimeFormat("en-GB", { timeZone }).format(new Date(0));
  } catch {
    return null;
  }
  return { enabled: v.enabled, start: v.start, end: v.end, timeZone };
}

function minutesOf(clock: string): number {
  const [h, m] = clock.split(":");
  return Number(h) * 60 + Number(m);
}

/** Minutes since midnight in `timeZone`, at the instant `at`. */
export function localMinutes(at: Date, timeZone: string): number | null {
  try {
    const parts = new Intl.DateTimeFormat("en-GB", {
      timeZone,
      hour12: false,
      hour: "2-digit",
      minute: "2-digit",
    }).formatToParts(at);
    const hour = parts.find((p) => p.type === "hour")?.value ?? "";
    const minute = parts.find((p) => p.type === "minute")?.value ?? "";
    const h = Number(hour === "24" ? "0" : hour);
    const m = Number(minute);
    if (!Number.isFinite(h) || !Number.isFinite(m)) return null;
    return h * 60 + m;
  } catch {
    return null;
  }
}

/** Whether `at` falls inside this user's quiet window. */
export function isQuietNow(stored: unknown, at: Date = new Date()): boolean {
  const quiet = parseQuietHours(stored);
  if (!quiet) return false;
  const now = localMinutes(at, quiet.timeZone);
  if (now === null) return false;
  const start = minutesOf(quiet.start);
  const end = minutesOf(quiet.end);
  if (start === end) return false;
  return start < end ? now >= start && now < end : now >= start || now < end;
}

/** A human label for the settings UI, in the user's own zone. */
export function describeQuietHours(quiet: QuietHours): string {
  return `Quiet from ${quiet.start} to ${quiet.end} (${quiet.timeZone})`;
}
