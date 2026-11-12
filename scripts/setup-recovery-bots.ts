import { recoveryBotConfig, setRecoveryBotWebhook, RECOVERY_BOT_PROVIDERS } from "../lib/recovery-bots";
import { publicBaseUrl } from "../lib/email";

/** One-time deployment hook registration: npm run bots:setup */
async function main() {
  const base = (process.env.RECOVERY_BOT_PUBLIC_URL || process.env.BETTER_AUTH_URL || process.env.NEXT_PUBLIC_SITE_URL || publicBaseUrl()).trim();
  let failures = 0;
  let configured = 0;
  for (const provider of RECOVERY_BOT_PROVIDERS) {
    if (!recoveryBotConfig(provider)) {
      console.log(`${provider}: skipped (not configured)`);
      continue;
    }
    configured += 1;
    try {
      const ok = await setRecoveryBotWebhook(provider, base);
      if (ok) console.log(`${provider}: webhook registered`);
      else {
        failures += 1;
        console.error(`${provider}: webhook registration failed`);
      }
    } catch {
      failures += 1;
      console.error(`${provider}: webhook registration failed`);
    }
  }
  if (configured === 0) {
    console.error("No recovery bot is configured.");
    process.exitCode = 1;
  } else if (failures) process.exitCode = 1;
}

void main();
