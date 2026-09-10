/** Explicit operator action: authenticates to Gmail, but never sends email. */
import { readFileSync } from "node:fs";
import { parseEnv } from "node:util";

async function main() {
  const args = process.argv.slice(2);
  if (args.includes("--help")) {
    console.log("Usage: npm run email:diagnose -- [--config=.env.gmail-check.local]");
    console.log("Uses current process variables unless a file is explicitly supplied. Requires Node 20.12+. Sends no email; prints no credentials.");
    return;
  }
  if (args.length > 1 || (args.length === 1 && !args[0].startsWith("--config="))) {
    throw new Error("Invalid arguments. Run npm run email:diagnose -- --help.");
  }
  if (args[0]) {
    let values: Record<string, string | undefined>;
    try {
      values = parseEnv(readFileSync(args[0].slice("--config=".length), "utf8"));
    } catch {
      // Do not echo parser errors: an env-file error can contain a secret.
      throw new Error("Could not read the supplied environment file.");
    }
    // An explicit file is authoritative for mail settings: stale shell variables
    // must not silently override it. Do not load unrelated database/auth secrets.
    for (const key of [
      "EMAIL_PROVIDER", "EMAIL_FROM", "EMAIL_DEV_OUTBOX", "RESEND_API_KEY",
      "POSTMARK_SERVER_TOKEN", "SENDGRID_API_KEY", "GMAIL_USER", "GMAIL_APP_PASSWORD",
    ]) {
      if (values[key] === undefined) delete process.env[key];
      else process.env[key] = values[key];
    }
  }
  const { diagnoseGmail } = await import("../lib/email");
  const result = await diagnoseGmail();
  console.log(JSON.stringify(result, null, 2));
  if (!result.ok) process.exitCode = 1;
}

main().catch(() => {
  // Unexpected library errors must not dump transport options or file contents.
  console.error("Gmail diagnostic could not run. Check arguments (--help), file readability, and Node version. No credential details were logged.");
  process.exitCode = 1;
});
