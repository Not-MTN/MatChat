import { NextRequest, NextResponse } from "next/server";
import { db } from "@/lib/db";
import { enforceLimit } from "@/lib/rate-limit";
import { getTwoStepHash } from "@/lib/queries";
import { twoStepVerifySchema } from "@/lib/validation";
import { badRequest, readBody, requireSession, unauthorized } from "@/lib/api";
import {
  TWO_STEP_COOKIE,
  readTwoStepCookie,
  signTwoStepCookie,
  unlockCookieAttributes,
  verifyTwoStepPassword,
} from "@/lib/two-step";

export async function POST(req: NextRequest) {
  const { user, token } = await requireSession(req);
  if (!user || !token) return unauthorized();

  // This endpoint checks a secret, so it is guessable by repetition. The
  // two-step password is short by design, which makes throttling essential.
  const limited = await enforceLimit(db, "securityOp", `user:${user.id}`);
  if (limited) return limited;

  const parsed = await readBody(req, twoStepVerifySchema);
  if (!parsed.ok) return parsed.response;
  const hash = await getTwoStepHash(db, user.id);
  if (!hash) return NextResponse.json({ ok: true, unlocked: true });
  if (!verifyTwoStepPassword(parsed.data.password, hash)) {
    return badRequest("Two-step password is incorrect.");
  }
  const res = NextResponse.json({ ok: true, unlocked: true });
  // Attributes come from lib/two-step so every writer gets the same `secure`
  // rule as the session cookies — an unlock must never cross the wire in clear.
  res.cookies.set(TWO_STEP_COOKIE, signTwoStepCookie(user.id, token), unlockCookieAttributes());
  return res;
}

export async function GET(req: NextRequest) {
  const { user, token } = await requireSession(req);
  if (!user) return unauthorized();
  const hash = await getTwoStepHash(db, user.id);
  const unlocked = !hash || readTwoStepCookie(req.cookies.get(TWO_STEP_COOKIE)?.value, user.id, token ?? "");
  return NextResponse.json({ enabled: !!hash, unlocked });
}
