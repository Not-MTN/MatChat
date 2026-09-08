import { NextRequest, NextResponse } from "next/server";
import { db } from "@/lib/db";
import { enforceLimit } from "@/lib/rate-limit";
import { getTwoStepHash } from "@/lib/queries";
import { recoveryCodeStatus, regenerateRecoveryCodes } from "@/lib/recovery-codes";
import { recoveryCodesRegenerateSchema } from "@/lib/validation";
import { readBody, requireUnlockedUser } from "@/lib/api";

/**
 * GET /api/security/two-step/recovery — how many codes are left.
 *
 * The counts are the only thing this returns. The codes themselves are never
 * readable after they are minted (only their hashes are stored), so there is
 * nothing here to steal — which is also why the settings page can show
 * "2 of 10 used" without weakening anything.
 */
export async function GET(req: NextRequest) {
  const gate = await requireUnlockedUser(req);
  if (!gate.ok) return gate.response;
  const hash = await getTwoStepHash(db, gate.user.id);
  const status = await recoveryCodeStatus(db, gate.user.id, !!hash);
  return NextResponse.json(status);
}

/**
 * POST /api/security/two-step/recovery — mint a fresh set, show it once.
 *
 * Gated behind an unlocked two-step session on purpose: regenerating does not
 * need the passcode *again*, but it does need the session that already proved
 * it, because the response is the only moment the plaintext codes exist and
 * whoever can read that response can spend them. Someone locked out of their
 * passcode therefore cannot refresh the set — they redeem a code first, which is
 * `/api/security/two-step/recover`, and that path is metered to five attempts.
 */
export async function POST(req: NextRequest) {
  const gate = await requireUnlockedUser(req);
  if (!gate.ok) return gate.response;

  const limited = await enforceLimit(db, "securityOp", `user:${gate.user.id}`);
  if (limited) return limited;

  const parsed = await readBody(req, recoveryCodesRegenerateSchema);
  if (!parsed.ok) return parsed.response;
  const codes = await regenerateRecoveryCodes(db, gate.user.id, parsed.data.count);
  // one-time by construction: the response is the only place these bytes exist.
  return NextResponse.json({ ok: true, codes, count: codes.length });
}
