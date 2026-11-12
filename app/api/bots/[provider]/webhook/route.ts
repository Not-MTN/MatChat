import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import { db } from "@/lib/db";
import { enforceLimit } from "@/lib/rate-limit";
import { readBody } from "@/lib/api";
import {
  answerRecoveryBotUpdate,
  isRecoveryBotProvider,
  matchesRecoveryBotWebhookSecret,
} from "@/lib/recovery-bots";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const updateSchema = z.record(z.string(), z.unknown());

export async function POST(
  req: NextRequest,
  context: { params: Promise<{ provider: string }> }
) {
  const { provider: rawProvider } = await context.params;
  if (!isRecoveryBotProvider(rawProvider)) return NextResponse.json({ error: "Not found" }, { status: 404 });
  const provider = rawProvider;
  const suppliedSecret =
    provider === "telegram"
      ? req.headers.get("x-telegram-bot-api-secret-token")
      : (req.headers.get("x-bale-bot-api-secret-token") ??
        req.headers.get("x-telegram-bot-api-secret-token") ??
        new URL(req.url).searchParams.get("secret"));
  if (!matchesRecoveryBotWebhookSecret(provider, suppliedSecret)) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }
  const limited = await enforceLimit(db, "recoveryBotWebhook", `provider:${provider}`);
  if (limited) return limited;

  const parsed = await readBody(req, updateSchema);
  if (!parsed.ok) return parsed.response;
  try {
    await answerRecoveryBotUpdate(provider, parsed.data, db);
    return NextResponse.json({ ok: true });
  } catch {
    // Non-2xx tells Telegram/Bale to retry delivery. Do not echo update payloads
    // (which contain user/chat identifiers) or bot credentials into logs.
    return NextResponse.json({ error: "Temporary webhook failure" }, { status: 503 });
  }
}
