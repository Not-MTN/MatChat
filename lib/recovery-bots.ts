import { createHmac, randomBytes, timingSafeEqual } from "node:crypto";
import { and, eq, gt, isNull } from "drizzle-orm";
import type { Db } from "@/lib/db";
import { recoveryBotLinkChallenges, recoveryBotLinks } from "@/db/schema";
import { derivedSecret } from "@/lib/secrets";

export const RECOVERY_BOT_PROVIDERS = ["telegram", "bale"] as const;
export type RecoveryBotProvider = (typeof RECOVERY_BOT_PROVIDERS)[number];

export function isRecoveryBotProvider(value: unknown): value is RecoveryBotProvider {
  return typeof value === "string" && RECOVERY_BOT_PROVIDERS.includes(value as RecoveryBotProvider);
}

type BotConfig = { token: string; username: string; apiRoot: string; linkRoot: string; webhookSecret: string };

export function recoveryBotConfig(provider: RecoveryBotProvider): BotConfig | null {
  const prefix = provider === "telegram" ? "TELEGRAM" : "BALE";
  const token = process.env[`${prefix}_BOT_TOKEN`]?.trim();
  const username = process.env[`${prefix}_BOT_USERNAME`]?.trim().replace(/^@/, "");
  const webhookSecret = process.env[`${prefix}_WEBHOOK_SECRET`]?.trim();
  if (!token || !username || !webhookSecret || !/^[A-Za-z0-9_]{3,64}$/.test(username)) return null;
  return {
    token,
    username,
    apiRoot: provider === "telegram" ? "https://api.telegram.org" : "https://tapi.bale.ai",
    linkRoot: provider === "telegram" ? "https://t.me" : "https://ble.ir",
    webhookSecret,
  };
}

function challengeDigest(provider: RecoveryBotProvider, value: string): string {
  const key = Buffer.from(derivedSecret("matchat/recovery-bot-link/v1"), "hex");
  return createHmac("sha256", key).update(`${provider}:${value}`).digest("hex");
}

export async function createRecoveryBotPairing(
  db: Db,
  userId: string,
  provider: RecoveryBotProvider
): Promise<{ code: string; link: string; expiresAt: Date }> {
  const config = recoveryBotConfig(provider);
  if (!config) throw new Error(`${provider} recovery bot is not configured`);

  const code = randomBytes(18).toString("base64url");
  const expiresAt = new Date(Date.now() + 10 * 60 * 1000);
  await db.delete(recoveryBotLinkChallenges).where(
    and(eq(recoveryBotLinkChallenges.userId, userId), eq(recoveryBotLinkChallenges.provider, provider))
  );
  await db.insert(recoveryBotLinkChallenges).values({
    userId,
    provider,
    codeHash: challengeDigest(provider, code),
    expiresAt,
  });

  const link = `${config.linkRoot}/${config.username}?start=${encodeURIComponent(code)}`;
  return { code, link, expiresAt };
}

export async function completeRecoveryBotPairing(
  db: Db,
  provider: RecoveryBotProvider,
  code: string,
  chatId: string,
  providerUserId: string,
  username: string | null
): Promise<{ ok: true; userId: string } | { ok: false }> {
  if (!/^[A-Za-z0-9_-]{20,32}$/.test(code) || !chatId || !providerUserId) return { ok: false };
  const digest = challengeDigest(provider, code);
  try {
    const userId = await db.transaction(async (tx) => {
      const [challenge] = await tx
        .update(recoveryBotLinkChallenges)
        .set({ usedAt: new Date() })
        .where(
          and(
            eq(recoveryBotLinkChallenges.provider, provider),
            eq(recoveryBotLinkChallenges.codeHash, digest),
            isNull(recoveryBotLinkChallenges.usedAt),
            gt(recoveryBotLinkChallenges.expiresAt, new Date())
          )
        )
        .returning({ userId: recoveryBotLinkChallenges.userId });
      if (!challenge) return null;

      await tx
        .insert(recoveryBotLinks)
        .values({ userId: challenge.userId, provider, chatId, providerUserId, username })
        .onConflictDoUpdate({
          target: [recoveryBotLinks.userId, recoveryBotLinks.provider],
          set: { chatId, providerUserId, username, linkedAt: new Date() },
        });
      return challenge.userId;
    });
    return userId ? { ok: true, userId } : { ok: false };
  } catch {
    // This external account is already linked elsewhere, or the account has a
    // conflicting provider identity. The transaction leaves the challenge
    // unspent on database failure and never reveals which user owns the chat.
    return { ok: false };
  }
}

export async function removeRecoveryBotLink(db: Db, userId: string, provider: RecoveryBotProvider): Promise<void> {
  await db.delete(recoveryBotLinks).where(
    and(eq(recoveryBotLinks.userId, userId), eq(recoveryBotLinks.provider, provider))
  );
}

export async function listRecoveryBotLinks(db: Db, userId: string) {
  return db
    .select({ provider: recoveryBotLinks.provider, username: recoveryBotLinks.username, linkedAt: recoveryBotLinks.linkedAt })
    .from(recoveryBotLinks)
    .where(eq(recoveryBotLinks.userId, userId));
}

export async function findRecoveryBotLink(db: Db, userId: string, provider: RecoveryBotProvider) {
  const [row] = await db
    .select({ chatId: recoveryBotLinks.chatId })
    .from(recoveryBotLinks)
    .where(and(eq(recoveryBotLinks.userId, userId), eq(recoveryBotLinks.provider, provider)))
    .limit(1);
  return row ?? null;
}

export async function sendRecoveryBotMessage(
  provider: RecoveryBotProvider,
  chatId: string,
  text: string
): Promise<boolean> {
  const config = recoveryBotConfig(provider);
  if (!config) return false;
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), 8_000);
  try {
    const response = await fetch(`${config.apiRoot}/bot${config.token}/sendMessage`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ chat_id: chatId, text }),
      signal: controller.signal,
      cache: "no-store",
    });
    if (!response.ok) return false;
    const body = (await response.json().catch(() => null)) as { ok?: boolean } | null;
    return body?.ok === true;
  } catch {
    return false;
  } finally {
    clearTimeout(timeout);
  }
}

/** Bale has no documented secret-token header; its webhook URL carries a separate random secret. */
export function matchesRecoveryBotWebhookSecret(
  provider: RecoveryBotProvider,
  suppliedSecret: string | null
): boolean {
  const config = recoveryBotConfig(provider);
  if (!config || !suppliedSecret) return false;
  const expected = Buffer.from(config.webhookSecret);
  const supplied = Buffer.from(suppliedSecret);
  return expected.length === supplied.length && timingSafeEqual(expected, supplied);
}

export function recoveryBotWebhookUrl(provider: RecoveryBotProvider, baseUrl: string): string | null {
  const config = recoveryBotConfig(provider);
  if (!config) return null;
  const url = new URL(`/api/bots/${provider}/webhook`, baseUrl);
  // Telegram sends the secret header when configured; the path/query secret is
  // a fallback that also works for Bale's currently documented webhook shape.
  if (provider === "bale") url.searchParams.set("secret", config.webhookSecret);
  return url.toString();
}

export async function setRecoveryBotWebhook(provider: RecoveryBotProvider, baseUrl: string): Promise<boolean> {
  const config = recoveryBotConfig(provider);
  const webhookUrl = recoveryBotWebhookUrl(provider, baseUrl);
  if (!config || !webhookUrl) return false;
  const response = await fetch(`${config.apiRoot}/bot${config.token}/setWebhook`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({
      url: webhookUrl,
      ...(provider === "telegram" ? { secret_token: config.webhookSecret } : {}),
      allowed_updates: ["message"],
    }),
    cache: "no-store",
  });
  if (!response.ok) return false;
  const body = (await response.json().catch(() => null)) as { ok?: boolean; result?: boolean } | null;
  return body?.ok === true && body.result !== false;
}

export async function answerRecoveryBotUpdate(
  provider: RecoveryBotProvider,
  update: unknown,
  db: Db
): Promise<void> {
  const data = update as {
    message?: {
      text?: string;
      chat?: { id?: string | number; type?: string };
      from?: { id?: string | number; username?: string };
    };
  };
  const message = data?.message;
  const text = message?.text?.trim() ?? "";
  const chatId = message?.chat?.id;
  const fromId = message?.from?.id;
  if (chatId === undefined || fromId === undefined) return;
  if (message?.chat?.type !== "private" || String(chatId) !== String(fromId)) {
    await sendRecoveryBotMessage(provider, String(chatId), "For account security, link and recovery work only in a private chat with this bot.");
    return;
  }

  const start = /^\/start(?:@\w+)?(?:\s+([A-Za-z0-9_-]{20,32}))?\s*$/i.exec(text);
  if (!start?.[1]) {
    await sendRecoveryBotMessage(provider, String(chatId), "Use the secure recovery-link button in MatChat Settings to connect this bot.");
    return;
  }

  const result = await completeRecoveryBotPairing(
    db,
    provider,
    start[1],
    String(chatId),
    String(fromId),
    message.from?.username ?? null
  );
  await sendRecoveryBotMessage(
    provider,
    String(chatId),
    result.ok
      ? "MatChat recovery is now linked to this chat. If you did not initiate this, unlink it in MatChat Security settings."
      : "This MatChat link is invalid or expired. Start again from MatChat Security settings."
  );
}
