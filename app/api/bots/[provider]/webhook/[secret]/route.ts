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
  context: { params: Promise<{ provider: string; secret: string }> }
) {
  const { provider: rawProvider, secret: rawSecret } = await context.params;
  if (!isRecoveryBotProvider(rawProvider)) return NextResponse.json({ error: "Not found" }, { status: 404 });
  const provider = rawProvider;
  let suppliedSecret = rawSecret;
  try {
    suppliedSecret = decodeURIComponent(rawSecret);
  } catch {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }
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
    return NextResponse.json({ error: "Temporary webhook failure" }, { status: 503 });
  }
}
