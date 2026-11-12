import { createHash, createHmac, randomBytes, timingSafeEqual } from "node:crypto";
import { and, eq, sql } from "drizzle-orm";
import type { Db } from "@/lib/db";
import { recoveryBotLinkChallenges, recoveryBotLinks } from "@/db/schema";
import { publicBaseUrl } from "@/lib/email";
import { logger } from "@/lib/log";
import { platformRows } from "@/lib/platform-write-lock";
import { derivedSecret } from "@/lib/secrets";

export const RECOVERY_BOT_PROVIDERS = ["telegram", "bale"] as const;
export type RecoveryBotProvider = (typeof RECOVERY_BOT_PROVIDERS)[number];

export function isRecoveryBotProvider(value: unknown): value is RecoveryBotProvider {
  return typeof value === "string" && RECOVERY_BOT_PROVIDERS.includes(value as RecoveryBotProvider);
}

export class RecoveryBotNotConfiguredError extends Error {
  constructor(provider: RecoveryBotProvider) {
    super(`${provider} recovery bot is not configured`);
    this.name = "RecoveryBotNotConfiguredError";
  }
}

type BotCredentials = {
  token: string;
  apiRoot: string;
  linkRoot: string;
  webhookSecret: string;
};

export type BotConfig = BotCredentials & {
  username: string;
};

const HANDLE_RE = /^[A-Za-z0-9_.-]{3,64}$/;
const WEBHOOK_CACHE_TTL_MS = 30 * 60 * 1000;

/** Resolved @username cache keyed by sha256(provider:botToken) when BOT_USERNAME needed getMe. */
const resolvedBotUsernames = new Map<string, string>();
/** Per-instance timestamp cache of recently registered webhooks, keyed by sha256(provider:webhookUrl). */
const registeredWebhooks = new Map<string, number>();
const inflightWebhooks = new Map<string, Promise<boolean>>();

function stripSurroundingQuotes(raw: string | undefined): string {
  if (!raw) return "";
  const trimmed = raw.trim();
  if (
    (trimmed.startsWith('"') && trimmed.endsWith('"')) ||
    (trimmed.startsWith("'") && trimmed.endsWith("'"))
  ) {
    return trimmed.slice(1, -1).trim();
  }
  return trimmed;
}

export function normalizeBotToken(raw: string | undefined): string {
  let cleaned = stripSurroundingQuotes(raw);
  if (!cleaned) return "";
  const fullUrlMatch = /\/bot([0-9]+:[A-Za-z0-9_-]+)/i.exec(cleaned);
  if (fullUrlMatch?.[1]) return fullUrlMatch[1];
  if (/^bot[0-9]+:/i.test(cleaned)) cleaned = cleaned.slice(3);
  return cleaned;
}

export function normalizeBotUsername(raw: string | undefined): string {
  let cleaned = stripSurroundingQuotes(raw);
  if (!cleaned) return "";
  const urlMatch =
    /^(?:https?:\/\/)?(?:www\.)?(?:t\.me|telegram\.me|ble\.ir|web\.bale\.ai)\/@?([A-Za-z0-9_.-]{3,64})(?:[/?#].*)?$/i.exec(
      cleaned
    );
  if (urlMatch?.[1]) return urlMatch[1];
  cleaned = cleaned.replace(/^@+/, "");
  return HANDLE_RE.test(cleaned) ? cleaned : "";
}

function cacheKey(scope: string, material: string): string {
  return createHash("sha256").update(`${scope}:${material}`).digest("hex");
}

export function recoveryBotCredentials(provider: RecoveryBotProvider): BotCredentials | null {
  const prefix = provider === "telegram" ? "TELEGRAM" : "BALE";
  const botToken = normalizeBotToken(process.env[`${prefix}_BOT_TOKEN`]);
  const webhookSecret = stripSurroundingQuotes(process.env[`${prefix}_WEBHOOK_SECRET`]);
  if (!botToken || !webhookSecret) return null;
  return {
    token: botToken,
    apiRoot: provider === "telegram" ? "https://api.telegram.org" : "https://tapi.bale.ai",
    linkRoot: provider === "telegram" ? "https://t.me" : "https://ble.ir",
    webhookSecret,
  };
}

export function recoveryBotConfig(provider: RecoveryBotProvider): BotConfig | null {
  const creds = recoveryBotCredentials(provider);
  if (!creds) return null;
  const prefix = provider === "telegram" ? "TELEGRAM" : "BALE";
  const envUsername = normalizeBotUsername(process.env[`${prefix}_BOT_USERNAME`]);
  const username = envUsername || resolvedBotUsernames.get(cacheKey(provider, creds.token)) || "";
  if (!username) return null;
  return { ...creds, username };
}

/**
 * Resolve full bot config including `@username`. When `*_BOT_TOKEN` and
 * `*_WEBHOOK_SECRET` are configured on the deployment but `*_BOT_USERNAME` was
 * omitted or set to a display name instead of the bot's `@handle`, queries
 * `getMe` once and caches the handle in memory.
 */
export async function resolveRecoveryBotConfig(provider: RecoveryBotProvider): Promise<BotConfig | null> {
  const syncConfig = recoveryBotConfig(provider);
  if (syncConfig) return syncConfig;
  const creds = recoveryBotCredentials(provider);
  if (!creds) return null;

  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), 5_000);
  try {
    const response = await fetch(`${creds.apiRoot}/bot${creds.token}/getMe`, {
      method: "GET",
      signal: controller.signal,
      cache: "no-store",
    });
    if (!response.ok) return null;
    const body = (await response.json().catch(() => null)) as {
      ok?: boolean;
      result?: { username?: string };
    } | null;
    const username = body?.ok === true ? normalizeBotUsername(body.result?.username) : "";
    if (!username) return null;
    resolvedBotUsernames.set(cacheKey(provider, creds.token), username);
    return { ...creds, username };
  } catch {
    return null;
  } finally {
    clearTimeout(timeout);
  }
}

export function recoveryBotBaseUrl(): string {
  const explicit = stripSurroundingQuotes(process.env.RECOVERY_BOT_PUBLIC_URL);
  if (explicit) {
    const withScheme = /^https?:\/\//i.test(explicit) ? explicit : `https://${explicit}`;
    return withScheme.replace(/\/+$/, "");
  }
  return publicBaseUrl().replace(/\/+$/, "");
}

function normalizeBaseOrigin(baseUrl: string): string | null {
  const cleaned = stripSurroundingQuotes(baseUrl);
  if (!cleaned) return null;
  const candidate = /^https?:\/\//i.test(cleaned) ? cleaned : `https://${cleaned}`;
  try {
    const parsed = new URL(candidate);
    return parsed.origin;
  } catch {
    return null;
  }
}

function canAutoRegisterWebhook(baseOrigin: string): boolean {
  try {
    const parsed = new URL(baseOrigin);
    if (parsed.protocol !== "https:") return false;
    const host = parsed.hostname.toLowerCase();
    if (
      host === "localhost" ||
      host === "127.0.0.1" ||
      host === "::1" ||
      host === "[::1]" ||
      host.endsWith(".local")
    ) {
      return false;
    }
    // Never let a Vercel preview branch hijack production bot webhooks unless
    // RECOVERY_BOT_PUBLIC_URL was explicitly pointed at a canonical host.
    if (
      process.env.VERCEL_ENV &&
      process.env.VERCEL_ENV !== "production" &&
      !stripSurroundingQuotes(process.env.RECOVERY_BOT_PUBLIC_URL)
    ) {
      return false;
    }
    return true;
  } catch {
    return false;
  }
}

function challengeDigest(provider: RecoveryBotProvider, value: string): string {
  const key = Buffer.from(derivedSecret("matchat/recovery-bot-link/v1"), "hex");
  return createHmac("sha256", key).update(`${provider}:${value}`).digest("hex");
}

function isExpectedConstraintConflict(err: unknown): boolean {
  if (!err || typeof err !== "object") return false;
  const record = err as { code?: unknown; message?: unknown; cause?: unknown };
  const pgCode =
    typeof record.code === "string"
      ? record.code
      : record.cause && typeof record.cause === "object" && typeof (record.cause as { code?: unknown }).code === "string"
        ? ((record.cause as { code: string }).code)
        : "";
  if (pgCode === "23505" || pgCode === "23503") return true;
  const msg = typeof record.message === "string" ? record.message : "";
  return /duplicate key|unique constraint|foreign key constraint|23505|23503/i.test(msg);
}

export async function createRecoveryBotPairing(
  db: Db,
  userId: string,
  provider: RecoveryBotProvider,
  options?: { baseUrl?: string }
): Promise<{ code: string; link: string; botUsername: string; expiresAt: Date }> {
  const config = await resolveRecoveryBotConfig(provider);
  if (!config) throw new RecoveryBotNotConfiguredError(provider);

  await ensureRecoveryBotWebhook(provider, options?.baseUrl);

  const code = randomBytes(18).toString("base64url");
  const expiresAt = new Date(Date.now() + 10 * 60 * 1000);
  await db
    .delete(recoveryBotLinkChallenges)
    .where(and(eq(recoveryBotLinkChallenges.userId, userId), eq(recoveryBotLinkChallenges.provider, provider)));
  await db.insert(recoveryBotLinkChallenges).values({
    userId,
    provider,
    codeHash: challengeDigest(provider, code),
    expiresAt,
  });

  const link = `${config.linkRoot}/${config.username}?start=${encodeURIComponent(code)}`;
  return { code, link, botUsername: config.username, expiresAt };
}

/**
 * Atomically claim the single-use pairing challenge and upsert the user's link
 * in a single PostgreSQL data-modifying CTE.
 *
 * Production runs on `drizzle-orm/neon-http`, which rejects `db.transaction()`
 * with `No transactions support in neon-http driver`. Executing a single CTE
 * statement preserves full PostgreSQL statement atomicity on both Neon HTTP and
 * PGlite: if `(provider, chat_id)` already belongs to another MatChat account,
 * the `23505` unique violation aborts the entire statement so `used_at` stays
 * `NULL` and the challenge is not spent.
 */
export async function completeRecoveryBotPairing(
  db: Db,
  provider: RecoveryBotProvider,
  code: string,
  chatId: string,
  providerUserId: string,
  username: string | null
): Promise<{ ok: true; userId: string } | { ok: false }> {
  const cleanChatId = chatId.trim();
  const cleanProviderUserId = providerUserId.trim();
  if (!/^[A-Za-z0-9_-]{20,32}$/.test(code) || !cleanChatId || !cleanProviderUserId) {
    return { ok: false };
  }
  const normalizedUsername = username?.trim().replace(/^@+/, "") || null;
  const digest = challengeDigest(provider, code);
  try {
    const output = await db.execute(sql`
      WITH claimed AS (
        UPDATE "recovery_bot_link_challenges"
        SET "used_at" = now()
        WHERE "provider" = ${provider}
          AND "code_hash" = ${digest}
          AND "used_at" IS NULL
          AND "expires_at" > now()
        RETURNING "user_id"
      ),
      linked AS (
        INSERT INTO "recovery_bot_links" ("user_id", "provider", "chat_id", "provider_user_id", "username", "linked_at")
        SELECT "user_id", ${provider}, ${cleanChatId}, ${cleanProviderUserId}, ${normalizedUsername}, now()
        FROM claimed
        ON CONFLICT ("user_id", "provider") DO UPDATE SET
          "chat_id" = EXCLUDED."chat_id",
          "provider_user_id" = EXCLUDED."provider_user_id",
          "username" = EXCLUDED."username",
          "linked_at" = now()
        RETURNING "user_id"
      )
      SELECT "user_id" FROM linked
    `);
    const [row] = platformRows<{ user_id: string }>(output);
    return row?.user_id ? { ok: true, userId: row.user_id } : { ok: false };
  } catch (err) {
    if (isExpectedConstraintConflict(err)) {
      // Another MatChat account already owns this external chat_id (or the user
      // row disappeared). Keep the challenge unspent and never disclose who owns it.
      return { ok: false };
    }
    logger.error("recovery bot pairing database query failed", err, {
      code: "recovery_bot_pairing_failed",
      provider,
    });
    throw err;
  }
}

export async function removeRecoveryBotLink(db: Db, userId: string, provider: RecoveryBotProvider): Promise<void> {
  await db
    .delete(recoveryBotLinks)
    .where(and(eq(recoveryBotLinks.userId, userId), eq(recoveryBotLinks.provider, provider)));
}

export async function listRecoveryBotLinks(db: Db, userId: string) {
  return db
    .select({
      provider: recoveryBotLinks.provider,
      username: recoveryBotLinks.username,
      linkedAt: recoveryBotLinks.linkedAt,
    })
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

function serializeChatId(chatId: string): number | string {
  const trimmed = chatId.trim();
  if (/^-?\d+$/.test(trimmed)) {
    const parsed = Number(trimmed);
    if (Number.isSafeInteger(parsed)) return parsed;
  }
  return trimmed;
}

export async function sendRecoveryBotMessage(
  provider: RecoveryBotProvider,
  chatId: string,
  text: string
): Promise<boolean> {
  const creds = recoveryBotCredentials(provider);
  if (!creds) return false;
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), 8_000);
  try {
    const response = await fetch(`${creds.apiRoot}/bot${creds.token}/sendMessage`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ chat_id: serializeChatId(chatId), text }),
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

/** Bale has no secret-token header; its webhook authenticates via path or query secret. */
export function matchesRecoveryBotWebhookSecret(
  provider: RecoveryBotProvider,
  suppliedSecret: string | null
): boolean {
  const creds = recoveryBotCredentials(provider);
  const cleanedSupplied = suppliedSecret?.trim() ?? "";
  if (!creds || !cleanedSupplied) return false;
  const expected = Buffer.from(creds.webhookSecret);
  const supplied = Buffer.from(cleanedSupplied);
  return expected.length === supplied.length && timingSafeEqual(expected, supplied);
}

export function recoveryBotWebhookUrl(provider: RecoveryBotProvider, baseUrl: string): string | null {
  const creds = recoveryBotCredentials(provider);
  const origin = normalizeBaseOrigin(baseUrl);
  if (!creds || !origin) return null;
  if (provider === "bale") {
    // Path segment avoids proxies or webhook dispatchers stripping query strings;
    // the legacy `?secret=` query parameter remains accepted by the base route.
    return new URL(`/api/bots/bale/webhook/${encodeURIComponent(creds.webhookSecret)}`, origin).toString();
  }
  return new URL(`/api/bots/${provider}/webhook`, origin).toString();
}

export async function setRecoveryBotWebhook(provider: RecoveryBotProvider, baseUrl: string): Promise<boolean> {
  const creds = recoveryBotCredentials(provider);
  const webhookUrl = recoveryBotWebhookUrl(provider, baseUrl);
  if (!creds || !webhookUrl) return false;
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), 8_000);
  try {
    const payload =
      provider === "telegram"
        ? {
            url: webhookUrl,
            secret_token: creds.webhookSecret,
            allowed_updates: ["message"],
          }
        : {
            url: webhookUrl,
          };
    const response = await fetch(`${creds.apiRoot}/bot${creds.token}/setWebhook`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(payload),
      signal: controller.signal,
      cache: "no-store",
    });
    if (!response.ok) return false;
    const body = (await response.json().catch(() => null)) as { ok?: boolean; result?: boolean } | null;
    const ok = body?.ok === true && body.result !== false;
    if (ok) {
      registeredWebhooks.set(cacheKey(provider, webhookUrl), Date.now());
    }
    return ok;
  } catch {
    return false;
  } finally {
    clearTimeout(timeout);
  }
}

/**
 * Lazily ensure the provider's webhook points at this deployment when running
 * on a public HTTPS origin. Cached in memory per serverless instance so steady
 * traffic pays zero network overhead.
 */
export async function ensureRecoveryBotWebhook(
  provider: RecoveryBotProvider,
  baseUrl?: string
): Promise<boolean> {
  const origin = normalizeBaseOrigin(baseUrl ?? recoveryBotBaseUrl());
  if (!origin || !canAutoRegisterWebhook(origin)) return false;
  const webhookUrl = recoveryBotWebhookUrl(provider, origin);
  if (!webhookUrl) return false;

  const key = cacheKey(provider, webhookUrl);
  const lastRegisteredAt = registeredWebhooks.get(key);
  if (lastRegisteredAt && Date.now() - lastRegisteredAt < WEBHOOK_CACHE_TTL_MS) {
    return true;
  }

  const existing = inflightWebhooks.get(key);
  if (existing) return existing;

  const pending = setRecoveryBotWebhook(provider, origin)
    .then((ok) => {
      if (!ok) {
        logger.warn("recovery bot automatic webhook registration did not succeed", {
          code: "recovery_bot_webhook_autoregister_failed",
          provider,
        });
      }
      return ok;
    })
    .finally(() => {
      inflightWebhooks.delete(key);
    });
  inflightWebhooks.set(key, pending);
  return pending;
}

function extractPairingCode(text: string): string | null {
  const trimmed = text.trim();
  if (!trimmed) return null;
  const cmdMatch = /^\/(?:start|link)(?:@[\w.-]+)?\s+([A-Za-z0-9_-]{20,32})\s*$/i.exec(trimmed);
  if (cmdMatch?.[1]) return cmdMatch[1];
  const bareMatch = /^([A-Za-z0-9_-]{20,32})$/.exec(trimmed);
  if (bareMatch?.[1]) return bareMatch[1];
  return null;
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
  const rawChatId = message?.chat?.id;
  const rawFromId = message?.from?.id;
  if (rawChatId === undefined || rawFromId === undefined) return;
  const chatId = String(rawChatId).trim();
  const fromId = String(rawFromId).trim();
  if (!chatId || !fromId) return;

  if (message?.chat?.type?.toLowerCase() !== "private" || chatId !== fromId) {
    await sendRecoveryBotMessage(
      provider,
      chatId,
      "For account security, link and recovery work only in a private chat with this bot."
    );
    return;
  }

  const code = extractPairingCode(text);
  if (!code) {
    await sendRecoveryBotMessage(
      provider,
      chatId,
      "To link your MatChat account, open MatChat Settings → Privacy & security → Recovery bots, tap Link, and tap Start from that button or paste the pairing command here."
    );
    return;
  }

  const result = await completeRecoveryBotPairing(
    db,
    provider,
    code,
    chatId,
    fromId,
    message?.from?.username ?? null
  );
  await sendRecoveryBotMessage(
    provider,
    chatId,
    result.ok
      ? "MatChat recovery is now linked to this chat. If you did not initiate this, unlink it in MatChat Security settings."
      : "This MatChat link is invalid or expired. Start again from MatChat Security settings."
  );
}
