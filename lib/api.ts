import { NextResponse } from "next/server";
import type { z } from "zod";
import { auth } from "@/lib/auth";
import { db } from "@/lib/db";
import { accountIsActive } from "@/lib/moderation";
import { enterRequestScope, logger } from "@/lib/log";

/**
 * Shared helpers for API route handlers.
 *
 * Every handler needs the same three things: an authenticated user, a validated
 * request body/query, and a consistent error shape. Extracting them keeps the
 * routes short and — importantly for scripts/verify.ts — keeps the logic that
 * actually matters in lib/queries.ts where it can be executed.
 */

export type AuthUser = {
  id: string;
  email: string;
  emailVerified: boolean;
  name?: string | null;
  createdAt?: Date;
  updatedAt?: Date;
  username?: string | null;
  displayName?: string | null;
  bio?: string | null;
  image?: string | null;
};

/**
 * The authenticated user AND the raw session *token* of the current request,
 * resolved from a single Better Auth getSession call.
 *
 * These two facts are read together by a few routes (list active sessions, log
 * out everywhere else) that previously called getSession twice — once in
 * requireUser() and once in currentSessionToken() — doubling a per-request DB
 * lookup. Keeping them as one function lets those routes pay for exactly one
 * getSession. Routes that only need the user call requireUser(), which now just
 * drops the token from this same single result.
 *
 * The token is the Better Auth session_token cookie decoded from its signature;
 * it lets a caller tell its own active session apart from the others so the
 * current device is never signed out by "log out everywhere else".
 */
export type SessionIdentity = {
  user: AuthUser | null;
  token: string | null;
};

async function resolveSession(req: Request): Promise<SessionIdentity> {
  // Every API route's first act is a session lookup, so binding the correlation id
  // here gives every log line the request produces — queries, upload verification,
  // push fan-out — without touching 63 handler files. See enterRequestScope.
  enterRequestScope(req);
  try {
    const session = await auth.api.getSession({ headers: req.headers });
    if (session?.user && !(await accountIsActive(db, session.user.id))) return { user: null, token: null };
    return {
      user: (session?.user as AuthUser | undefined) ?? null,
      token: (session?.session as { token?: string } | undefined)?.token ?? null,
    };
  } catch (err) {
    // Database failures (missing DATABASE_URL, Neon down, tables not migrated)
    // previously bubbled as unhandled rejections and turned every /api/* into
    // a 500 with no body. Treat them as unauthenticated, but log so Vercel
    // runtime logs show the root cause.
    logger.error("session lookup failed, answering 401", err, { code: "session_lookup_failed" });
    if (!process.env.DATABASE_URL) {
      logger.error("DATABASE_URL is not set — every authenticated request will be 401 until it is configured", {
        code: "db_unconfigured",
      });
    }
    const msg = err instanceof Error ? err.message : String(err);
    if (/relation .* does not exist/i.test(msg)) {
      logger.error("database tables missing — run `npm run db:push` against the Neon DATABASE_URL", {
        code: "db_tables_missing",
        error: err,
      });
    } else {
      logger.error("session resolution failed", { code: "session_lookup_failed", error: err });
    }
    return { user: null, token: null };
  }
}

/** Current user from the session cookie, or null. Full DB-backed validation. */
export async function requireUser(req: Request): Promise<AuthUser | null> {
  return (await resolveSession(req)).user;
}

/**
 * Returns the user and session token in ONE getSession call (no duplicate DB
 * lookup) for the handful of routes that need both.
 */
export async function requireSession(req: Request): Promise<SessionIdentity> {
  return resolveSession(req);
}

export const unauthorized = () =>
  NextResponse.json({ error: "Unauthorized" }, { status: 401 });

export const forbidden = () =>
  NextResponse.json({ error: "Forbidden" }, { status: 403 });

export const notFound = (what = "Resource") =>
  NextResponse.json({ error: `${what} not found` }, { status: 404 });

export const badRequest = (error: string, details?: unknown) =>
  NextResponse.json({ error, ...(details ? { details } : {}) }, { status: 400 });

type ParseResult<T> =
  | { ok: true; data: T }
  | { ok: false; response: NextResponse };

/**
 * The largest JSON body any route will read.
 *
 * Zod bounds the *shape* of a payload — 500 contacts, 4000 characters of message — but
 * `req.json()` has already parsed and materialised every byte by then, so an uncapped
 * body is a memory and CPU bill paid before validation gets a vote. On a memory-limited
 * serverless function, a few concurrent 50 MB posts is an outage, and one session (free
 * to obtain) is enough to try. The largest legitimate request in this app is the contact
 * import at roughly 160 KB, so 1 MB is ~6x headroom rather than a guess.
 *
 * The declared `Content-Length` is checked first because it is free, and the stream is
 * counted as it arrives because a chunked request has no declared length and a lying one
 * is trivial to send. The body is never read past the cap: the reader is cancelled, so a
 * refusal costs the same whether the attacker sent 2 MB or 2 GB.
 */
export const MAX_JSON_BODY_BYTES = 1024 * 1024;

/** 413 with the limit named, so a client bug is diagnosable instead of mysterious. */
export const payloadTooLarge = (maxBytes: number = MAX_JSON_BODY_BYTES) =>
  NextResponse.json(
    { error: `Request body is limited to ${Math.floor(maxBytes / 1024)} KB` },
    { status: 413 }
  );

/**
 * Read a request body up to `limit` bytes, or return null when it is bigger.
 * Null rather than a throw: "too big" is an answered request, not a failure here.
 */
async function readCappedText(req: Request, limit: number): Promise<string | null> {
  if (!req.body) return "";
  const reader = req.body.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    if (!value) continue;
    total += value.byteLength;
    if (total > limit) {
      await reader.cancel().catch(() => undefined);
      return null;
    }
    chunks.push(value);
  }
  const bytes = new Uint8Array(total);
  let offset = 0;
  for (const chunk of chunks) {
    bytes.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return new TextDecoder().decode(bytes);
}

/** Parse and validate a JSON request body. Malformed JSON becomes a 400, oversized 413. */
/**
 * The keys of a parsed object body that the zod schema does not define.
 *
 * zod strips unknown keys by default, so `parsed` here is the *surviving*
 * object. A route that opts into `reportUnknownKeys` turns a stripped field
 * from a silent no-op into a logged fact: `{"isPinned":true}` against a schema
 * that only knows `pinned` answers 200 with nothing pinned, and the person
 * debugging that client bug is owed a log line, not a shrug.
 *
 * Pure and exported so the verify harness can pin its behaviour without
 * plumbing a whole HTTP request.
 */
export function unusedBodyKeys(raw: unknown, parsed: Record<string, unknown>): string[] {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return [];
  return Object.keys(raw as Record<string, unknown>).filter((k) => !(k in parsed));
}

export async function readBody<S extends z.ZodType>(
  req: Request,
  schema: S,
  options?: { maxBytes?: number; reportUnknownKeys?: boolean }
): Promise<ParseResult<z.infer<S>>> {
  const limit = options?.maxBytes ?? MAX_JSON_BODY_BYTES;
  const declared = Number(req.headers.get("content-length"));
  if (Number.isFinite(declared) && declared > limit) {
    return { ok: false, response: payloadTooLarge(limit) };
  }
  const text = await readCappedText(req, limit);
  if (text === null) return { ok: false, response: payloadTooLarge(limit) };

  let raw: unknown;
  try {
    raw = JSON.parse(text);
  } catch {
    return { ok: false, response: badRequest("Request body must be valid JSON") };
  }

  const parsed = schema.safeParse(raw);
  if (!parsed.success) {
    return {
      ok: false,
      response: badRequest("Invalid request body", flattenZod(parsed.error)),
    };
  }
  if (options?.reportUnknownKeys) {
    // Warn, never reject: existing clients and the mobile path send extra
    // fields, and tightening the schema into a hard 400 would break them for
    // the sake of the log. The response stays compatible; the log gets honest.
    const unknown = unusedBodyKeys(raw, parsed.data as Record<string, unknown>);
    if (unknown.length > 0) {
      logger.warn("request body contains keys this endpoint does not use — they were ignored", {
        code: "unused_body_keys",
        keys: unknown.slice(0, 10).join(","),
      });
    }
  }
  return { ok: true, data: parsed.data };
}

/** Parse and validate URL search params. */
export function readQuery<S extends z.ZodType>(
  req: Request,
  schema: S
): ParseResult<z.infer<S>> {
  const raw = Object.fromEntries(new URL(req.url).searchParams.entries());
  const parsed = schema.safeParse(raw);
  if (!parsed.success) {
    return {
      ok: false,
      response: badRequest("Invalid query parameters", flattenZod(parsed.error)),
    };
  }
  return { ok: true, data: parsed.data };
}

/** Compact, client-friendly field → message map. */
function flattenZod(error: z.ZodError): Record<string, string[]> {
  const out: Record<string, string[]> = {};
  for (const issue of error.issues) {
    const key = issue.path.join(".") || "_";
    (out[key] ??= []).push(issue.message);
  }
  return out;
}

/**
 * Two-step verification enforcement.
 *
 * The feature was fully built server-side (hash, verify endpoint, signed
 * cookie) but nothing ever *checked* it: the gate component existed and was
 * never rendered, so switching two-step on changed nothing at all. A security
 * control that does not deny anything is worse than no control, because the
 * user believes they are protected.
 *
 * `twoStepLocked` is the single answer to "has this session cleared two-step?".
 * It is deliberately fail-closed on the enabled path: if a hash exists and the
 * cookie is missing, expired, bound to another session token, or tampered with,
 * the session is locked.
 */
export async function twoStepLocked(
  req: Request,
  userId: string,
  sessionToken: string | null
): Promise<boolean> {
  const { db } = await import("@/lib/db");
  const { getTwoStepHash } = await import("@/lib/queries");
  const { TWO_STEP_COOKIE, readTwoStepCookie } = await import("@/lib/two-step");

  const hash = await getTwoStepHash(db, userId);
  if (!hash) return false; // Not enabled — nothing to clear.

  // The cookie is bound to the current session token, so it cannot be replayed
  // into a different session.
  const raw = readCookie(req, TWO_STEP_COOKIE);
  return !readTwoStepCookie(raw, userId, sessionToken ?? "");
}

/** Read one cookie from the raw request header (works in route handlers). */
function readCookie(req: Request, name: string): string | undefined {
  const header = req.headers.get("cookie");
  if (!header) return undefined;
  for (const part of header.split(";")) {
    const [k, ...rest] = part.trim().split("=");
    if (k === name) return decodeURIComponent(rest.join("="));
  }
  return undefined;
}

/** The 423 returned to a session that has not cleared two-step yet. */
export const twoStepRequired = () =>
  NextResponse.json(
    {
      error: "Two-step verification required.",
      code: "TWO_STEP_REQUIRED",
    },
    { status: 423 }
  );

/**
 * Two-step gate for handlers that already resolved their user the plain way.
 *
 * `requireUnlockedUser` returns a different shape than `requireUser`, so
 * retrofitting it into the ~35 handlers that predate two-step would have meant
 * rewriting every one of them. This helper is the same check as a single extra
 * line:
 *
 *     const user = await requireUser(req);
 *     if (!user) return unauthorized();
 *     const locked = await gateTwoStep(req, user.id);
 *     if (locked) return locked;
 *
 * WHAT IS DELIBERATELY *NOT* GATED
 * A locked session must still be able to unlock itself and render a shell, so
 * these stay reachable while locked:
 *   • POST /api/security/two-step/verify  — the unlock itself
 *   • GET  /api/security/two-step         — reports enabled/unlocked state
 *   • GET  /api/me, /api/presence, user search — harmless identity reads
 *   • /api/auth/*                          — sign-out must always work
 * Everything else (conversations, contacts, files, settings, password change,
 * account deletion, session revocation) is refused with 423 until unlocked.
 * Before this, two-step protected only chat routes, so a locked session could
 * still change the account password or delete the account outright.
 */
export async function gateTwoStep(
  req: Request,
  userId: string
): Promise<NextResponse | null> {
  const { token } = await resolveSession(req);
  if (await twoStepLocked(req, userId, token)) return twoStepRequired();
  return null;
}

/**
 * Like requireUser, but also refuses sessions that have two-step enabled and
 * have not unlocked. Used by the routes that carry actual conversation content.
 *
 * Returns either the user, or the response the handler should return.
 */
export async function requireUnlockedUser(
  req: Request
): Promise<{ ok: true; user: AuthUser } | { ok: false; response: NextResponse }> {
  const { user, token } = await resolveSession(req);
  if (!user) return { ok: false, response: unauthorized() };
  if (await twoStepLocked(req, user.id, token)) {
    return { ok: false, response: twoStepRequired() };
  }
  return { ok: true, user };
}
