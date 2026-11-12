import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import { db } from "@/lib/db";
import { logger } from "@/lib/log";
import { enforceLimit } from "@/lib/rate-limit";
import { readBody, requireUnlockedUser } from "@/lib/api";
import {
  createRecoveryBotPairing,
  listRecoveryBotLinks,
  RECOVERY_BOT_PROVIDERS,
  RecoveryBotNotConfiguredError,
  removeRecoveryBotLink,
  resolveRecoveryBotConfig,
} from "@/lib/recovery-bots";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const providerSchema = z.object({ provider: z.enum(RECOVERY_BOT_PROVIDERS) });

/** List recovery bots without returning their platform chat identifiers. */
export async function GET(req: NextRequest) {
  const gate = await requireUnlockedUser(req);
  if (!gate.ok) return gate.response;
  const [links, configs] = await Promise.all([
    listRecoveryBotLinks(db, gate.user.id),
    Promise.all(RECOVERY_BOT_PROVIDERS.map((provider) => resolveRecoveryBotConfig(provider))),
  ]);
  const byProvider = new Map(links.map((link) => [link.provider, link]));
  return NextResponse.json(
    {
      providers: RECOVERY_BOT_PROVIDERS.map((provider, idx) => {
        const link = byProvider.get(provider);
        const config = configs[idx];
        return {
          provider,
          configured: !!config,
          botUsername: config?.username ?? null,
          linked: !!link,
          username: link?.username ?? null,
          linkedAt: link?.linkedAt ?? null,
        };
      }),
    },
    { headers: { "Cache-Control": "no-store" } }
  );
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
  } catch (err) {
    if (err instanceof RecoveryBotNotConfiguredError) {
      return NextResponse.json({ error: "That recovery bot is not configured yet." }, { status: 503 });
    }
    logger.error("could not create recovery bot pairing link", err, {
      code: "recovery_bot_pairing_create_failed",
      provider: parsed.data.provider,
    });
    return NextResponse.json(
      { error: "Could not prepare a recovery link right now. Please try again." },
      { status: 503 }
    );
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
