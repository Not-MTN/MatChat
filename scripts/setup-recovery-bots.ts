import {
  RECOVERY_BOT_PROVIDERS,
  recoveryBotBaseUrl,
  recoveryBotCredentials,
  setRecoveryBotWebhook,
} from "../lib/recovery-bots";

/** Manual deployment hook registration: npm run bots:setup */
async function main() {
  const base = recoveryBotBaseUrl();
  let failures = 0;
  let configured = 0;
  for (const provider of RECOVERY_BOT_PROVIDERS) {
    if (!recoveryBotCredentials(provider)) {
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
  } else if (failures) {
    process.exitCode = 1;
  }
}

void main();
