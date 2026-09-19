import { NextResponse } from "next/server";
import type { Db } from "@/lib/db";
import { usernameTaken } from "@/lib/queries";
import {
  USERNAME_MAX,
  USERNAME_MIN,
  USERNAME_PATTERN,
  normalizeUsername,
  usernameProblem,
} from "@/lib/username-rules";

/**
 * Sign-up pre-flight: the checks Better Auth cannot phrase.
 *
 * `username` is an `additionalFields` column with a unique index. Better Auth
 * knows nothing about it beyond "a required string": when the insert trips the
 * index it catches the database error and answers a generic
 * `422 FAILED_TO_CREATE_USER` ("Failed to create user"). That is the sentence a
 * person sees when they pick a handle somebody already has — the most ordinary
 * thing that goes wrong on a registration form, reported as a server fault
 * with no hint of what to change. This module runs BEFORE Better Auth on
 * `POST /api/auth/sign-up/email` and answers those cases in plain words:
 *
 *   • a handle that is too short, too long, or made of the wrong characters;
 *   • a handle that is already taken (case-insensitively — the profile query
 *     `usernameTaken` compares `lower()`, and so does this).
 *
 * It also NORMALISES the handle (trim + lowercase) on its way through, by
 * rebuilding the request with the cleaned body, so an API client that sends
 * "Demo" cannot register a second, visually identical account next to "demo".
 * The web form already lowercases as you type; this makes the server the rule.
 *
 * Enumeration: yes, this tells an anonymous caller whether a username exists.
 * Usernames are public handles (they are shown on every message and are
 * searchable), the endpoint sits behind the per-IP sign-up limit
 * (lib/auth-rate-limit.ts, 20/hour), and the alternative — letting the insert
 * fail — leaked the same fact via a slower, ruder error. E-mail is deliberately
 * NOT pre-checked here: Better Auth owns that answer and its policy.
 */

export { USERNAME_MAX, USERNAME_MIN, USERNAME_PATTERN, normalizeUsername, usernameProblem };

export function isSignUpRequest(req: Request): boolean {
  if (req.method !== "POST") return false;
  return new URL(req.url).pathname.endsWith("/sign-up/email");
}

const NO_STORE = {
  "cache-control": "private, no-cache, no-store, max-age=0, must-revalidate",
  pragma: "no-cache",
};

function refuse(code: string, message: string): NextResponse {
  // `message` AND `error`: the browser client surfaces `message`; older
  // callers read `error`. Same shape as the other refusals on this route.
  return NextResponse.json({ message, error: message, code }, { status: 422, headers: NO_STORE });
}

export type SignUpPrecheck =
  | { kind: "refuse"; response: NextResponse }
  | { kind: "proceed"; request: Request };

/**
 * Inspect a sign-up request. Returns either a refusal to send back as-is, or
 * the request to hand to Better Auth — the original when nothing needed
 * changing, a rebuilt one when the username was normalised. Never consumes the
 * caller's body (it reads a clone), so the original stays usable.
 *
 * Anything that is not a well-formed JSON object with a string username is
 * passed through untouched: Better Auth's own validation answers those.
 */
export async function precheckSignUp(req: Request, db?: Db): Promise<SignUpPrecheck> {
  let body: unknown;
  try {
    body = await req.clone().json();
  } catch {
    return { kind: "proceed", request: req };
  }
  if (!body || typeof body !== "object" || Array.isArray(body)) return { kind: "proceed", request: req };
  const raw = (body as Record<string, unknown>).username;
  if (typeof raw !== "string") return { kind: "proceed", request: req };

  const username = normalizeUsername(raw);
  const problem = usernameProblem(username);
  if (problem) return { kind: "refuse", response: refuse("INVALID_USERNAME", problem) };

  const handle = db ?? (await import("@/lib/db")).db;
  if (await usernameTaken(handle, username)) {
    return {
      kind: "refuse",
      response: refuse("USERNAME_TAKEN", "That username is already taken. Try another one."),
    };
  }

  if (username === raw) return { kind: "proceed", request: req };
  const headers = new Headers(req.headers);
  // The rebuilt body has a different length; let the runtime compute it.
  headers.delete("content-length");
  const request = new Request(req.url, {
    method: req.method,
    headers,
    body: JSON.stringify({ ...(body as Record<string, unknown>), username }),
  });
  return { kind: "proceed", request };
}
