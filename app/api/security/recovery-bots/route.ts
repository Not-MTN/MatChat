import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import { db } from "@/lib/db";
import { enforceLimit } from "@/lib/rate-limit";
import { readBody, requireUnlockedUser } from "@/lib/api";
import {
  createRecoveryBotPairing,
  listRecoveryBotLinks,
  RECOVERY_BOT_PROVIDERS,
  recoveryBotConfig,
  removeRecoveryBotLink,
} from "@/lib/recovery-bots";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const providerSchema = z.object({ provider: z.enum(RECOVERY_BOT_PROVIDERS) });

/** List recovery bots without returning their platform chat identifiers. */
export async function GET(req: NextRequest) {
  const gate = await requireUnlockedUser(req);
  if (!gate.ok) return gate.response;
  const links = await listRecoveryBotLinks(db, gate.user.id);
  const byProvider = new Map(links.map((link) => [link.provider, link]));
  return NextResponse.json({
    providers: RECOVERY_BOT_PROVIDERS.map((provider) => {
      const link = byProvider.get(provider);
      return {
        provider,
        configured: !!recoveryBotConfig(provider),
        linked: !!link,
        username: link?.username ?? null,
        linkedAt: link?.linkedAt ?? null,
      };
    }),
  }, { headers: { "Cache-Control": "no-store" } });
}

/** Start a link handshake; the provider identity is bound only by its webhook. */
export async function POST(req: NextRequest) {
  const gate = await requireUnlockedUser(req);
  if (!gate.ok) return gate.response;
  const limited = await enforceLimit(db, "securityOp", `user:${gate.user.id}`);
  if (limited) return limited;
  const parsed = await readBody(req, providerSchema);
  if (!parsed.ok) return parsed.response;
  try {
    const pairing = await createRecoveryBotPairing(db, gate.user.id, parsed.data.provider);
    return NextResponse.json({ ok: true, ...pairing }, { headers: { "Cache-Control": "no-store" } });
  } catch {
    return NextResponse.json({ error: "That recovery bot is not configured yet." }, { status: 503 });
  }
}

/** Unlink requires the user's unlocked, authenticated session. */
export async function DELETE(req: NextRequest) {
  const gate = await requireUnlockedUser(req);
  if (!gate.ok) return gate.response;
  const limited = await enforceLimit(db, "securityOp", `user:${gate.user.id}`);
  if (limited) return limited;
  const parsed = await readBody(req, providerSchema);
  if (!parsed.ok) return parsed.response;
  await removeRecoveryBotLink(db, gate.user.id, parsed.data.provider);
  return NextResponse.json({ ok: true });
}
