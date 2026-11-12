#!/usr/bin/env node
// Deploy-time recovery-bot webhook registration for Vercel production builds.
//
// Why this exists alongside runtime `ensureRecoveryBotWebhook`:
//   Vercel "Sensitive" environment variables cannot be pulled locally via
//   `vercel env pull`, so operators cannot run `npm run bots:setup` from a
//   workstation against Vercel-stored secrets. Registering webhooks during
//   production deploys (and lazily re-verifying at runtime) makes Telegram and
//   Bale bots work out of the box without exposing secrets outside Vercel.
//
// Safety rules:
//   1. Runs ONLY on Vercel production (`VERCEL === "1" && VERCEL_ENV === "production"`),
//      never on preview branches (so previews never hijack production webhooks)
//      and never during local/CI builds.
//   2. Never logs bot credentials or secret webhook URLs.
//   3. Never fails the build on transient external network errors; runtime
//      pairing (`ensureRecoveryBotWebhook`) retries automatically.

function stripQuotes(raw) {
  if (!raw) return "";
  const trimmed = String(raw).trim();
  if (
    (trimmed.startsWith('"') && trimmed.endsWith('"')) ||
    (trimmed.startsWith("'") && trimmed.endsWith("'"))
  ) {
    return trimmed.slice(1, -1).trim();
  }
  return trimmed;
}

function normalizeBotCredential(raw) {
  let cleaned = stripQuotes(raw);
  if (!cleaned) return "";
  const fullUrlMatch = /\/bot([0-9]+:[A-Za-z0-9_-]+)/i.exec(cleaned);
  if (fullUrlMatch?.[1]) return fullUrlMatch[1];
  if (/^bot[0-9]+:/i.test(cleaned)) cleaned = cleaned.slice(3);
  return cleaned;
}

function resolveProductionOrigin() {
  const candidates = [
    process.env.RECOVERY_BOT_PUBLIC_URL,
    process.env.BETTER_AUTH_URL,
    process.env.NEXT_PUBLIC_SITE_URL,
    process.env.VERCEL_PROJECT_PRODUCTION_URL,
  ];
  for (const raw of candidates) {
    const cleaned = stripQuotes(raw);
    if (!cleaned) continue;
    const withScheme = /^https?:\/\//i.test(cleaned) ? cleaned : `https://${cleaned}`;
    try {
      const parsed = new URL(withScheme);
      if (parsed.protocol === "https:" && parsed.hostname !== "localhost" && parsed.hostname !== "127.0.0.1") {
        return parsed.origin;
      }
    } catch {
      // Try next candidate.
    }
  }
  return null;
}

async function registerProvider(provider, origin) {
  const prefix = provider === "telegram" ? "TELEGRAM" : "BALE";
  const botKey = normalizeBotCredential(process.env[`${prefix}_BOT_TOKEN`]);
  const hookKey = stripQuotes(process.env[`${prefix}_WEBHOOK_SECRET`]);
  if (!botKey || !hookKey) {
    console.log(`[vercel-setup-bots] ${provider}: skipped (not configured)`);
    return;
  }

  const apiRoot = provider === "telegram" ? "https://api.telegram.org" : "https://tapi.bale.ai";
  const callbackEndpoint =
    provider === "bale"
      ? `${origin}/api/bots/bale/webhook/${encodeURIComponent(hookKey)}`
      : `${origin}/api/bots/telegram/webhook`;
  const payload =
    provider === "telegram"
      ? { url: callbackEndpoint, secret_token: hookKey, allowed_updates: ["message"] }
      : { url: callbackEndpoint };

  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), 8_000);
  try {
    const response = await fetch(`${apiRoot}/bot${botKey}/setWebhook`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(payload),
      signal: controller.signal,
    });
    const body = await response.json().catch(() => null);
    if (response.ok && body?.ok === true && body.result !== false) {
      console.log(`[vercel-setup-bots] ${provider}: webhook registered -> ${origin}`);
    } else {
      console.warn(
        `[vercel-setup-bots] ${provider}: webhook registration returned status ${response.status} (runtime will retry)`
      );
    }
  } catch {
    console.warn(`[vercel-setup-bots] ${provider}: webhook registration unreachable during build (runtime will retry)`);
  } finally {
    clearTimeout(timeout);
  }
}

async function main() {
  if (process.env.VERCEL !== "1" || process.env.VERCEL_ENV !== "production") {
    return;
  }
  const origin = resolveProductionOrigin();
  if (!origin) {
    console.warn("[vercel-setup-bots] Skipping: no public HTTPS origin found.");
    return;
  }
  await registerProvider("telegram", origin);
  await registerProvider("bale", origin);
}

await main();
