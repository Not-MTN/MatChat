import { NextResponse } from "next/server";
import type { z } from "zod";
import { auth } from "@/lib/auth";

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
  try {
    const session = await auth.api.getSession({ headers: req.headers });
    return {
      user: (session?.user as AuthUser | undefined) ?? null,
      token: (session?.session as { token?: string } | undefined)?.token ?? null,
    };
  } catch (err) {
    // Database failures (missing DATABASE_URL, Neon down, tables not migrated)
    // previously bubbled as unhandled rejections and turned every /api/* into
    // a 500 with no body. Treat them as unauthenticated, but log so Vercel
    // runtime logs show the root cause.
    console.error("[api] auth.api.getSession failed (returning 401):", err);
    if (!process.env.DATABASE_URL) {
      console.error("[api] DATABASE_URL is not set — every authenticated request will be 401 until it is configured.");
    }
    const msg = err instanceof Error ? err.message : String(err);
    if (/relation .* does not exist/i.test(msg)) {
      console.error("[api] Hint: database tables missing — run `npm run db:push` against the Neon DATABASE_URL.");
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

/** Parse and validate a JSON request body. Malformed JSON becomes a 400. */
export async function readBody<S extends z.ZodType>(
  req: Request,
  schema: S
): Promise<ParseResult<z.infer<S>>> {
  let raw: unknown;
  try {
    raw = await req.json();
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
