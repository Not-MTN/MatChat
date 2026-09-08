import { NextRequest, NextResponse } from "next/server";
import { db } from "@/lib/db";
import { enforceLimit } from "@/lib/rate-limit";
import { getTwoStepHash, setTwoStepHash } from "@/lib/queries";
import { twoStepDisableSchema, twoStepEnableSchema } from "@/lib/validation";
import { badRequest, readBody, requireSession, unauthorized } from "@/lib/api";
import { clearRecoveryCodes } from "@/lib/recovery-codes";
import {
  TWO_STEP_COOKIE,
  hashTwoStepPassword,
  readTwoStepCookie,
  unlockCookieAttributes,
  verifyTwoStepPassword,
} from "@/lib/two-step";

export async function GET(req: NextRequest) {
  const { user, token } = await requireSession(req);
  if (!user) return unauthorized();
  const hash = await getTwoStepHash(db, user.id);
  const unlocked = !hash || readTwoStepCookie(req.cookies.get(TWO_STEP_COOKIE)?.value, user.id, token ?? "");
  return NextResponse.json({ enabled: !!hash, unlocked });
}

export async function POST(req: NextRequest) {
  const user = (await requireSession(req)).user;
  if (!user) return unauthorized();
  const limited = await enforceLimit(db, "securityOp", `user:${user.id}`);
  if (limited) return limited;
  const parsed = await readBody(req, twoStepEnableSchema);
  if (!parsed.ok) return parsed.response;
  const existing = await getTwoStepHash(db, user.id);
  if (existing) return badRequest("Two-step is already enabled. Disable it first to change the password.");
  await setTwoStepHash(db, user.id, hashTwoStepPassword(parsed.data.password));
  // Enabling also unlocks: the person who just proved the password should not
  // be immediately locked out of their own session by the switch they flipped.
  const res = NextResponse.json({ ok: true, enabled: true });
  const { token } = await requireSession(req);
  if (token) {
    const { TWO_STEP_COOKIE, signTwoStepCookie, unlockCookieAttributes } = await import("@/lib/two-step");
    res.cookies.set(TWO_STEP_COOKIE, signTwoStepCookie(user.id, token), unlockCookieAttributes());
  }
  return res;
}

export async function DELETE(req: NextRequest) {
  const user = (await requireSession(req)).user;
  if (!user) return unauthorized();
  // Disabling also checks the two-step password, so it is another guess oracle.
  const limited = await enforceLimit(db, "securityOp", `user:${user.id}`);
  if (limited) return limited;
  const parsed = await readBody(req, twoStepDisableSchema);
  if (!parsed.ok) return parsed.response;
  const hash = await getTwoStepHash(db, user.id);
  if (!hash) return NextResponse.json({ ok: true, enabled: false });
  if (!verifyTwoStepPassword(parsed.data.password, hash)) {
    return badRequest("Two-step password is incorrect.");
  }
  await setTwoStepHash(db, user.id, null);
  // A recovery code is only meaningful as a way back into a guarded account.
  // Turning the guard off must not leave ten spendable secrets behind — they are
  // the one thing in this table an attacker would happily find.
  const cleared = await clearRecoveryCodes(db, user.id);
  const res = NextResponse.json({ ok: true, enabled: false, recoveryCodesCleared: cleared });
  // Clearing two-step must also clear the unlock it granted, with the same
  // attributes it was set with (a cookie can only be deleted by matching path).
  res.cookies.set(TWO_STEP_COOKIE, "", { ...unlockCookieAttributes(), maxAge: 0 });
  res.cookies.delete(TWO_STEP_COOKIE);
  return res;
}
