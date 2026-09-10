/** Offline SMTP regression tests. Never connects to Google or sends real mail. */
import assert from "node:assert/strict";
import nodemailer from "nodemailer";
import { spawnSync } from "node:child_process";
import { mkdtempSync, writeFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { diagnoseGmail, gmailLoginFailure, resolveProvider, sendEmail, verificationEmailFailureMessage } from "../lib/email";

const WEB_LOGIN = "Invalid login: 534-5.7.9 Please log in with your web browser and then try again. 534 5.7.9 https://support.google.com/mail/?p=WebLoginRequired";

async function main() {
  const savedEnv = { ...process.env };
  const originalCreateTransport = nodemailer.createTransport;
  let options: any;
  let verifies = 0;
  let sends = 0;
  let closes = 0;
  let failure: Error | null = null;
  (nodemailer as any).createTransport = (config: any) => {
    options = config;
    return {
      async verify() { verifies++; if (failure) throw failure; return true; },
      async sendMail() { sends++; if (failure) throw failure; return {}; },
      close() { closes++; },
    };
  };
  try {
    process.env.EMAIL_PROVIDER = "gmail";
    process.env.EMAIL_FROM = '"MatChat <sender@example.test>"';
    process.env.GMAIL_USER = ' "sender@example.test" ';
    process.env.GMAIL_APP_PASSWORD = ' "abcd efgh ijkl mnop"\n';
    assert.equal(resolveProvider()?.name, "gmail");
    const success = await diagnoseGmail();
    assert.equal(success.code, "smtp-authenticated");
    assert.equal(success.ok, true);
    assert.equal(success.configuration.appPasswordCharacters, 16);
    assert.equal(success.configuration.fromPresent, true);
    assert.equal(options.auth.user, "sender@example.test");
    assert.equal(options.auth.pass, "abcdefghijklmnop");
    assert.equal(options.host, "smtp.gmail.com");
    assert.equal(options.port, 465);
    assert.equal(options.secure, true);
    for (const key of ["connectionTimeout", "greetingTimeout", "socketTimeout"]) assert.equal(options[key], 10_000);
    assert.equal(options.debug, false);
    assert.equal(options.logger, false);
    assert.equal(verifies, 1);
    assert.equal(sends, 0);
    assert.equal(closes, 1);
    const diagnosticOptions = options;
    const sent = await sendEmail({ to: "recipient@example.test", subject: "Test", text: "Test", html: "<p>Test</p>" });
    assert.equal(sent.ok, true);
    assert.deepEqual(options, diagnosticOptions, "diagnosis and sending use identical settings");
    assert.equal(sends, 1);
    assert.equal(closes, 2);

    assert.equal(gmailLoginFailure(WEB_LOGIN), "web-login-required");
    assert.equal(gmailLoginFailure("534 Please log in via your web browser"), "web-login-required");
    assert.equal(gmailLoginFailure("534-5.7.14 challenge"), "web-login-required");
    assert.equal(gmailLoginFailure("Invalid login: 535-5.7.8 Username and Password not accepted"), "credentials-rejected");
    // 5.7.9 alone may mean an App Password is required, not a browser challenge.
    assert.equal(gmailLoginFailure("534-5.7.9 Application-specific password required"), "credentials-rejected");
    assert.equal(gmailLoginFailure("Connection timed out"), null);

    failure = new Error(WEB_LOGIN);
    const challenged = await diagnoseGmail();
    assert.equal(challenged.ok, false);
    assert.equal(challenged.code, "web-login-required");
    assert.equal(closes, 3, "failed verify closes the transport");
    const failedSend = await sendEmail({ to: "recipient@example.test", subject: "Test", text: "Test", html: "Test" });
    assert.equal(failedSend.ok, false);
    if (failedSend.ok) throw new Error("Expected failure");
    assert.equal(failedSend.retryable, false);
    const message = verificationEmailFailureMessage(failedSend);
    assert.match(message, /Google.*security review/);
    assert.doesNotMatch(message, /password is incorrect|sending credentials|WebLoginRequired/);
    assert.equal(closes, 4);

    failure = new Error("Invalid login: 535-5.7.8 Username and Password not accepted");
    assert.equal((await diagnoseGmail()).code, "credentials-rejected");
    failure = Object.assign(new Error("private response containing a secret"), { code: "ETIMEDOUT" });
    const network = await diagnoseGmail();
    assert.equal(network.code, "connection-failed");
    failure = new Error("private response containing a secret");
    const unknown = await diagnoseGmail();
    assert.equal(unknown.code, "smtp-check-failed");
    for (const report of [success, challenged, network, unknown]) {
      assert.doesNotMatch(JSON.stringify(report), /sender@example|abcdefghijklmnop|abcd efgh|private response containing a secret/);
    }
    assert.equal(closes, 7);
    assert.equal(sends, 2, "diagnostic failures never attempt a send");

    assert.match(verificationEmailFailureMessage({ ok: false, provider: "resend", reason: "resend responded 422: unverified sender", retryable: false }), /sender configuration/);
    assert.match(verificationEmailFailureMessage({ ok: false, provider: "gmail", reason: "timeout", retryable: true }), /Please try again/);
    // Even a browser-looking response from another provider must not blame Google.
    assert.doesNotMatch(verificationEmailFailureMessage({ ok: false, provider: "postmark", reason: WEB_LOGIN, retryable: false }), /Google/);

    const before = verifies;
    process.env.GMAIL_USER = "MatChat <sender@example.test>";
    assert.equal((await diagnoseGmail()).code, "invalid-user-format");
    process.env.GMAIL_USER = "sender@example.test";
    process.env.GMAIL_APP_PASSWORD = "not-an-app-password";
    assert.equal((await diagnoseGmail()).code, "invalid-app-password-format");
    delete process.env.GMAIL_APP_PASSWORD;
    const missing = await diagnoseGmail();
    assert.equal(missing.code, "missing-credentials");
    assert.equal(missing.configuration.userPresent, true);
    assert.equal(missing.configuration.appPasswordPresent, false);
    process.env.GMAIL_APP_PASSWORD = "abcdefghijklmnop";
    process.env.EMAIL_PROVIDER = "outbox";
    process.env.EMAIL_DEV_OUTBOX = "1";
    assert.equal((await diagnoseGmail()).code, "provider-not-gmail");
    assert.equal(verifies, before, "invalid config never attempts network access");
    // Test the actual CLI without networking: invalid file credentials must
    // override even valid-looking inherited credentials, never be printed.
    const dir = mkdtempSync(join(tmpdir(), "matchat-gmail-cli-"));
    try {
      const path = join(dir, ".env.gmail-check.local");
      const privateValue = "private-invalid-password";
      writeFileSync(path, `EMAIL_PROVIDER=gmail\nGMAIL_USER=sender@example.test\nGMAIL_APP_PASSWORD=${privateValue}\n`, { mode: 0o600 });
      const cli = (...args: string[]) => spawnSync(process.execPath,
        ["--import", "tsx", "scripts/diagnose-gmail.ts", ...args], {
          encoding: "utf8", timeout: 15_000,
          env: { ...process.env, EMAIL_PROVIDER: "gmail", GMAIL_APP_PASSWORD: "abcdefghijklmnop" },
        });
      const invalid = cli(`--config=${path}`);
      assert.equal(invalid.status, 1);
      assert.equal(JSON.parse(invalid.stdout).code, "invalid-app-password-format");
      assert.doesNotMatch(invalid.stdout + invalid.stderr, /private-invalid-password|sender@example/);
      // Missing file keys must not be filled from stale shell variables.
      writeFileSync(path, "EMAIL_PROVIDER=gmail\n", { mode: 0o600 });
      const missingFileKeys = cli(`--config=${path}`);
      assert.equal(missingFileKeys.status, 1);
      assert.equal(JSON.parse(missingFileKeys.stdout).code, "missing-credentials");
      assert.equal(cli("--help").status, 0);
      assert.equal(cli("--invalid").status, 1);
      assert.equal(cli(`--config=${join(dir, "absent")}`).status, 1);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
    console.log("Gmail diagnostic, CLI, shared transport, normalization, and error-copy regression checks passed (offline).");
  } finally {
    nodemailer.createTransport = originalCreateTransport;
    for (const key of Object.keys(process.env)) if (!(key in savedEnv)) delete process.env[key];
    Object.assign(process.env, savedEnv);
  }
}

main().catch((err) => { console.error(err); process.exitCode = 1; });
