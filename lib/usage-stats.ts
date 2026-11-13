"use client";
/**
 * Privacy-first product counters (backlog 5.10).
 *
 * ── WHAT THIS IS, AND WHAT IT DELIBERATELY IS NOT ───────────────────────────
 * This is a local tally of "how much of this is being used": messages sent,
 * searches run, palettes opened, calls started, settings changed. It lives in
 * localStorage, it never leaves the device, and it is readable — and clearable —
 * from Settings. No identifiers, no per-user rows, no third-party script, no
 * network call. `lib/log.ts` already counts *server* events (5xx, push failures)
 * for operators; this counts *product* use for the people building it.
 *
 * ── WHY NOT A DATABASE TABLE ────────────────────────────────────────────────
 * A row per event is a log of everything everyone does, which is precisely the
 * thing this design exists to avoid. A tally is enough to answer the only
 * question it is meant to answer — "which surfaces are dead and which are
 * load-bearing" — and a tally can be summed by asking people to paste it in,
 * without the deployment ever holding it.
 *
 * ── WHY THE NAMES ARE A CLOSED SET ──────────────────────────────────────────
 * `count()` takes a key from `USAGE_EVENTS`, so no call site can invent one and
 * no free text (a search query, a chat name) can ever reach storage. That is the
 * difference between a counter and a leak.
 */

export const USAGE_STORAGE_KEY = "matchat:usage:v1";

export const USAGE_EVENTS = [
  "message.sent",
  "search.run",
  "palette.open",
  "settings.changed",
  "call.started",
  "voice.joined",
  "game.started",
  "music.play",
  "story.posted",
  "offline.send.queued",
] as const;

export type UsageEvent = (typeof USAGE_EVENTS)[number];

/**
 * One event counted more than once in a session is still one key.
 *
 * The shape is the whole privacy story: a count and a last-used timestamp, in a
 * single object under one key. There is no session id, no device id and no user
 * id anywhere in it — which is what makes it safe to show the user verbatim.
 */
export type UsageTally = {
  counts: Partial<Record<UsageEvent, number>>;
  firstAt: string;
  lastAt: string;
};

function isEvent(key: string): key is UsageEvent {
  return (USAGE_EVENTS as readonly string[]).includes(key);
}

function emptyTally(now: Date): UsageTally {
  return { counts: {}, firstAt: now.toISOString(), lastAt: now.toISOString() };
}

/** Read the tally. Never throws: storage can be disabled, full or corrupt. */
export function readUsage(now: Date = new Date()): UsageTally {
  if (typeof window === "undefined") return emptyTally(now);
  try {
    const raw = window.localStorage.getItem(USAGE_STORAGE_KEY);
    if (!raw) return emptyTally(now);
    const parsed = JSON.parse(raw) as Partial<UsageTally>;
    const counts: Partial<Record<UsageEvent, number>> = {};
    for (const [key, value] of Object.entries(parsed.counts ?? {})) {
      if (isEvent(key) && typeof value === "number" && Number.isFinite(value) && value > 0) {
        counts[key] = Math.floor(value);
      }
    }
    return {
      counts,
      firstAt: typeof parsed.firstAt === "string" ? parsed.firstAt : now.toISOString(),
      lastAt: typeof parsed.lastAt === "string" ? parsed.lastAt : now.toISOString(),
    };
  } catch {
    // A corrupt value is not worth repairing: a tally's only job is to be
    // approximately true, and starting over costs nothing but one day's counts.
    return emptyTally(now);
  }
}

/**
 * Count one event.
 *
 * Deliberately silent about failure. This is called from inside send handlers
 * and navigation; a full disk or a private-mode browser must never be able to
 * make a message fail to send.
 */
export function countUsage(event: UsageEvent, now: Date = new Date()): void {
  if (typeof window === "undefined" || !isEvent(event)) return;
  try {
    const tally = readUsage(now);
    tally.counts[event] = (tally.counts[event] ?? 0) + 1;
    tally.lastAt = now.toISOString();
    window.localStorage.setItem(USAGE_STORAGE_KEY, JSON.stringify(tally));
  } catch {
    /* a counter is not allowed to break the thing it is counting */
  }
}

export function clearUsage(): void {
  if (typeof window === "undefined") return;
  try {
    window.localStorage.removeItem(USAGE_STORAGE_KEY);
  } catch {
    /* see countUsage */
  }
}

/**
 * The tally as rows a human can read, biggest first.
 *
 * Labels are the keys with their dots turned into spaces — deliberately not a
 * translated string table. A settings screen that mirrors a developer's event
 * names is honest about being a developer's tool; prettifying them would imply
 * this is a polished product surface rather than the escape hatch it is.
 */
export function usageRows(tally: UsageTally): Array<{ event: UsageEvent; count: number; label: string }> {
  return Object.entries(tally.counts)
    .filter(([, count]) => typeof count === "number" && count > 0)
    .map(([event, count]) => ({
      event: event as UsageEvent,
      count: count as number,
      label: event.replace(/\./g, " "),
    }))
    .sort((a, b) => b.count - a.count || a.event.localeCompare(b.event));
}

/** Total events counted, for the summary line. */
export function usageTotal(tally: UsageTally): number {
  return Object.values(tally.counts).reduce<number>((sum, n) => sum + (n ?? 0), 0);
}
