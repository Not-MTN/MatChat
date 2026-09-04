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

/** Current user from the session cookie, or null. Full DB-backed validation. */
export async function requireUser(req: Request): Promise<AuthUser | null> {
  const session = await auth.api.getSession({ headers: req.headers });
  return (session?.user as AuthUser | undefined) ?? null;
}

/**
 * The raw session *token* of the current request (the Better Auth session_token
 * cookie, decoded from its signature). Used to tell a user's active sessions
 * apart so the current device is never signed out by "log out everywhere else".
 * Returns null when the caller has no valid session.
 */
export async function currentSessionToken(req: Request): Promise<string | null> {
  const session = await auth.api.getSession({ headers: req.headers });
  const token = (session?.session as { token?: string } | undefined)?.token;
  return token ?? null;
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
