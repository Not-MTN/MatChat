/**
 * Structured server logging.
 *
 * ── WHY THIS EXISTS ──────────────────────────────────────────────────────────
 * The app logged with bare `console.log`/`console.error` and free-text strings.
 * On a platform that gives you one flat, searchable stream per deployment that
 * is close to useless for the questions that actually get asked at 3am:
 * "which requests failed?", "did the reconnect storm start before the DB
 * latency or after?", "was this one user or everyone?". And free text has a
 * second problem specific to this app: the things nearest to a failing
 * operation are exactly the things that must never be printed — session
 * cookies, reset tokens, private message bodies.
 *
 * So: one line per event, JSON, fixed vocabulary (`msg` + `code`), plus an
 * allowlist of field NAMES rather than a denylist of values. A denylist always
 * misses the field someone added last week.
 *
 * ── CORRELATION ─────────────────────────────────────────────────────────────
 * `requestId` is minted (or adopted from an upstream `x-request-id`) once per
 * request by `enterRequestScope`, which `resolveSession` calls — the first line of
 * nearly every API route — and is then carried by the AsyncLocalStorage in this
 * module. So a line written 40 calls deep, inside a query helper or a push
 * fan-out, is attributable to the request that caused it without any function in
 * between having to thread a parameter. The four routes that answer without a
 * session (`/api/health`, `/api/cron/cleanup`, `/api/migrate`, the Better Auth
 * catch-all) call `enterRequestScope` themselves. There is no proxy involved: Next
 * runs it before the handler and possibly in another process, so an id minted there
 * could not be carried here by anything except a header round-trip.
 *
 * ── METRICS ─────────────────────────────────────────────────────────────────
 * Counters live in `counters`/`timings` because a serverless process is not a good place
 * to keep a histogram (it is frozen between invocations and dies eventually),
 * but they are cheap to emit and turn a log search into a rate. Anything that
 * needs to survive a restart belongs in an external sink, and this module is
 * written so that swapping the writer is a one-function change.
 */

import { AsyncLocalStorage } from "node:async_hooks";
import { randomBytes } from "node:crypto";

export type LogLevel = "debug" | "info" | "warn" | "error";

export type LogFields = Record<string, unknown>;

const store = new AsyncLocalStorage<{ requestId: string }>();

/**
 * Fields whose VALUES are never emitted, matched on the key name so a new
 * field is redacted by default rather than by memory.
 */
const SECRET_KEY_RE =
  /(secret|token|password|passwd|cookie|authorization|apikey|api_key|accesskey|privatekey|credential|session|signature|vapid|p256dh|authkey|resetlink|verification)/i;

/**
 * Values that are secrets regardless of what they were called: a bearer token
 * pasted into a `detail` string, a Neon URL with an embedded password, a JWT.
 */
const SECRET_VALUE_RE = [
  /\b(Bearer|Basic)\s+[A-Za-z0-9._~+/-]{8,}=*/i,
  /\beyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\b/, // JWT
  /\b[a-z][a-z0-9+.-]*:\/\/[^/\s:@]+:[^/\s@]+@/, // URL with userinfo
  /\bsk_(?:live|proj|ant)[A-Za-z0-9_-]{10,}/, // common API-key shapes
  /\bblob_[A-Za-z0-9_]{16,}/, // Vercel Blob read-write token
];

/** Strings that look like a person's message content, not a diagnostic. */
const PRIVATE_VALUE_KEYS = new Set(["content", "body", "text", "message", "caption", "html"]);

/** The id is copied into every line of a request, so it must not be a way to write
 * arbitrary text into the log stream. */
const REQUEST_ID_SHAPE = /^[A-Za-z0-9._-]{1,32}$/;

export function newRequestId(): string {
  return randomBytes(8).toString("hex");
}

/**
 * The correlation id for an incoming request: an upstream `x-request-id` when it
 * is well-formed, a fresh one otherwise.
 *
 * Trusting the header is what makes a load balancer's or a preview proxy's id
 * useful — but it is also client-controlled input, and an id that fails this shape
 * is *replaced*, not sanitised: a 10 KB header or a newline would otherwise be
 * pasted into every line that request produces, which turns the log into somewhere
 * to write to.
 */
export function requestIdFor(req: { headers: { get(name: string): string | null } }): string {
  const inbound = req.headers.get("x-request-id");
  return inbound && REQUEST_ID_SHAPE.test(inbound) ? inbound : newRequestId();
}

/**
 * Bind the current async execution to this request's id.
 *
 * Called from `resolveSession` — the first line of nearly every API route — rather
 * than from a wrapper around each handler, because Next 16 gives no per-request
 * hook that runs in the handler's own async context (the proxy runs before it, and
 * may not even share a process). `enterWith` associates the id with everything that
 * runs after it in this request's execution, which is exactly the span we care
 * about: the handler body, its queries, its fan-out.
 *
 * Idempotency is per REQUEST OBJECT, not per async context, and that distinction is
 * the whole design:
 *  • a route that calls three gated helpers must log under one id, so the id is
 *    memoised on the request (WeakMap — the entry dies with the request);
 *  • `enterWith` binds the *current* execution context, so on any runtime that
 *    handles consecutive invocations in one context (a warm Lambda/Node function
 *    reused across requests; a test or harness that awaits handlers in a row) an
 *    id inherited from the previous request would otherwise be reused and this
 *    process's logs would attribute one user's lines to another. Re-binding from
 *    the memo keyed on `req` makes that impossible: whoever is running decides the
 *    id, and only they see it again.
 *
 * The id is deliberately NOT echoed on responses: adding a header to 63 route files
 * for a debugging nicety is the kind of change that rots, and the proxy cannot
 * post-process a response it never sees.
 */
const scopeMemo = new WeakMap<object, string>();

export function enterRequestScope(req: { headers: { get(name: string): string | null } }): string {
  const key = req as unknown as object;
  let requestId = scopeMemo.get(key);
  if (requestId === undefined) {
    requestId = requestIdFor(req);
    scopeMemo.set(key, requestId);
  }
  store.enterWith({ requestId });
  return requestId;
}

/** The id of the request this code is running under, if any. */
export function currentRequestId(): string | null {
  return store.getStore()?.requestId ?? null;
}

/**
 * Run `fn` with `requestId` attached to every log line it writes.
 *
 * AsyncLocalStorage propagates through awaits, which is what makes this work in
 * a request handler without touching a single signature in between.
 */
export function withRequestId<T>(requestId: string, fn: () => T): T {
  return store.run({ requestId }, fn);
}

/**
 * Depth bound for the walk below.
 *
 * `logger` promises never to throw, and a cyclic object (a driver error holding a
 * reference to its own client, a request reachable through `body.req`) would
 * otherwise recurse until the stack dies — turning a *handled* error into an
 * unhandled one at exactly the moment the code is trying to report a failure. A cap
 * is enough and cheaper than a visited-set: no diagnostic worth reading nests six
 * levels deep, and a cycle exceeds the cap by definition.
 */
const MAX_SCRUB_DEPTH = 6;

function scrubValue(value: unknown, keyHint?: string, depth = 0): unknown {
  if (depth > MAX_SCRUB_DEPTH) return "[truncated]";
  if (keyHint && PRIVATE_VALUE_KEYS.has(keyHint)) return "[redacted]";
  if (typeof value === "string") {
    const trimmed = value;
    if (SECRET_VALUE_RE.some((re) => re.test(trimmed))) return "[redacted]";
    // Cap: a stack trace or a page of HTML in every line buries the signal.
    return trimmed.length > 800 ? `${trimmed.slice(0, 800)}…` : trimmed;
  }
  if (Array.isArray(value)) return value.slice(0, 20).map((v) => scrubValue(v, undefined, depth + 1));
  if (value instanceof Error) {
    // No key hint here, on purpose. `message` is in PRIVATE_VALUE_KEYS because a
    // field called `message` on this app is a chat body; an *Error's* message is
    // developer text, and redacting it turned every `{ error: err }` field into
    // `{"name":"Error","message":"[redacted]"}` — a log line that says a thing
    // failed and refuses to say why. The value patterns still apply, so an error
    // that echoes a connection string or a bearer token is gone all the same.
    return { name: value.name, message: scrubValue(value.message, undefined, depth + 1) as string };
  }
  if (value && typeof value === "object") {
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(value as Record<string, unknown>)) {
      // A finite number cannot carry a credential, and the operational counters
      // are exactly the fields whose NAMES look secret ("tokens.expired",
      // "sessions.expired"). Redacting them by key name turned the maintenance
      // job's only log line into a row of [redacted] — so numbers are exempt,
      // and every string still goes through the key-name rule.
      if (typeof v === "number" && Number.isFinite(v)) {
        out[k] = v;
        continue;
      }
      out[k] = SECRET_KEY_RE.test(k) ? "[redacted]" : scrubValue(v, k, depth + 1);
    }
    return out;
  }
  return value;
}

function level(): LogLevel {
  const configured = (process.env.MATCHAT_LOG_LEVEL || "").trim().toLowerCase();
  if (configured === "debug" || configured === "info" || configured === "warn" || configured === "error") {
    return configured;
  }
  // Development wants the noise; production wants signal. `debug` is opt-in
  // with MATCHAT_LOG_LEVEL=debug in either case.
  return process.env.NODE_ENV === "production" ? "info" : "debug";
}

const RANK: Record<LogLevel, number> = { debug: 10, info: 20, warn: 30, error: 40 };

function emit(entry: { level: LogLevel; msg: string; code?: string; fields?: LogFields }) {
  if (RANK[entry.level] < RANK[level()]) return;
  const line: Record<string, unknown> = {
    ts: new Date().toISOString(),
    level: entry.level,
    msg: entry.msg,
    ...(entry.code ? { code: entry.code } : {}),
    ...(entry.fields ? (scrubValue(entry.fields, "fields") as Record<string, unknown>) : {}),
    // After the caller's fields, on purpose: `requestId` is the key this module owns
    // and a field named the same (from a forwarded payload, say) must not be able to
    // re-attribute a line to some other request.
    ...(store.getStore()?.requestId ? { requestId: store.getStore()!.requestId } : {}),
  };
  const text = JSON.stringify(line);
  if (entry.level === "error") console.error(text);
  else if (entry.level === "warn") console.warn(text);
  else console.log(text);
}

/** One structured line. Never throws, never returns anything useful. */
export function log(
  level: LogLevel,
  msg: string,
  fields?: LogFields & { code?: string }
): void {
  const { code, ...rest } = fields ?? {};
  emit({ level, msg, code, fields: Object.keys(rest).length ? rest : undefined });
}

export const logger = {
  debug: (msg: string, fields?: LogFields) => log("debug", msg, fields),
  info: (msg: string, fields?: LogFields) => log("info", msg, fields),
  warn: (msg: string, fields?: LogFields) => log("warn", msg, fields),
  /**
   * `error` takes the caught value second so a cause chain is flattened into the
   * line (a Drizzle failure otherwise logs as "Failed query: …" and the actual
   * reason — missing table, timeout, TLS — is one `.cause` deep and invisible).
   *
   * A plain object in that position is treated as fields instead, because
   * `logger.error("msg", { code })` is the shape the rest of this module uses and
   * silently filing the payload under `error` would be a confusing way to reward
   * the mistake.
   */
  error: (msg: string, error?: unknown, fields?: LogFields) => {
    const asFields =
      error !== undefined && !(error instanceof Error) && typeof error === "object"
        ? (error as LogFields)
        : undefined;
    const detail: LogFields = { ...(asFields ?? fields) };
    if (error !== undefined && asFields === undefined) {
      detail.error = describeError(error);
    }
    log("error", msg, detail);
  },
};

/** Message + code + the deepest cause worth reading, as a plain string. */
export function describeError(error: unknown): string {
  if (error instanceof Error) {
    const cause = (error as { cause?: unknown }).cause;
    const causeMessage =
      cause instanceof Error
        ? cause.message
        : cause && typeof cause === "object"
          ? (cause as { message?: string }).message ?? ""
          : typeof cause === "string"
            ? cause
            : "";
    const code = (error as { code?: string }).code ?? (cause as { code?: string } | undefined)?.code;
    const suffix = code ? ` [${code}]` : "";
    return `${error.message}${causeMessage ? ` — caused by: ${causeMessage}` : ""}${suffix}`;
  }
  return typeof error === "string" ? error : JSON.stringify(describeUnknown(error)) ?? String(error);
}

function describeUnknown(value: unknown): unknown {
  if (value && typeof value === "object") {
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(value as Record<string, unknown>)) {
      out[k] = SECRET_KEY_RE.test(k) ? "[redacted]" : v;
    }
    return out;
  }
  return value;
}

/* ── Metrics ───────────────────────────────────────────────────────────────── */

const counters = new Map<string, number>();
const timings = new Map<string, { count: number; totalMs: number; maxMs: number }>();

/** Bounded so a hostile label set cannot grow the map without limit. */
const MAX_SERIES = 64;

export function increment(metric: string, by = 1): void {
  if (counters.size >= MAX_SERIES && !counters.has(metric)) return;
  counters.set(metric, (counters.get(metric) ?? 0) + by);
}

export function observeDuration(metric: string, ms: number): void {
  if (!Number.isFinite(ms) || ms < 0) return;
  if (timings.size >= MAX_SERIES && !timings.has(metric)) return;
  const prev = timings.get(metric) ?? { count: 0, totalMs: 0, maxMs: 0 };
  timings.set(metric, { count: prev.count + 1, totalMs: prev.totalMs + ms, maxMs: Math.max(prev.maxMs, ms) });
}

/** Time one async operation. Returns whatever the callback returned. */
export async function timed<T>(metric: string, fn: () => Promise<T>): Promise<T> {
  const started = Date.now();
  try {
    return await fn();
  } finally {
    observeDuration(metric, Date.now() - started);
  }
}

/** Snapshot for /api/health (diagnostics only) and local debugging. */
export function metricsSnapshot(): {
  counters: Record<string, number>;
  durations: Record<string, { count: number; avgMs: number; maxMs: number }>;
} {
  const durations: Record<string, { count: number; avgMs: number; maxMs: number }> = {};
  for (const [key, value] of timings) {
    durations[key] = {
      count: value.count,
      avgMs: value.count ? Math.round(value.totalMs / value.count) : 0,
      maxMs: Math.round(value.maxMs),
    };
  }
  return { counters: Object.fromEntries(counters), durations };
}
