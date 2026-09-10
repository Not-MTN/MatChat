/**
 * Outbound email — one interface, swappable providers.
 *
 * ── WHY AN ABSTRACTION INSTEAD OF A CLIENT ───────────────────────────────────
 * Authentication email is the one thing in this app that *cannot* fail
 * silently: a signup that never delivers its verification link and a password
 * reset that never arrives are both indistinguishable, for the user, from "the
 * site is broken". So the sending path needs three properties:
 *
 *   1. It must work in development with zero configuration and zero accounts —
 *      the `outbox` provider writes the message to `.data/mail` (gitignored)
 *      and logs the subject, which is what makes the whole reset flow testable
 *      on a laptop.
 *   2. It must never invent credentials. If no provider is configured in
 *      production, sending reports `not-configured`; the UI then says so.
 *      Nothing here generates a key, and nothing falls back to a transport
 *      that will quietly drop the message.
 *   3. The provider must be replaceable without touching a caller. Every
 *      provider implements the same `send()` interface, so switching from
 *      Resend to Postmark or Gmail is an environment variable, not a refactor.
 *
 * HTTP APIs remain the primary production transports. The optional Gmail
 * provider uses SMTP solely as a no-domain, low-volume bridge; it opens, awaits
 * and closes one TLS connection per message rather than relying on a
 * process-local mail pool.
 *
 * ── SECRETS AND LOGS ────────────────────────────────────────────────────────
 * Provider keys are read from the environment per call and never logged.
 * Message bodies (which contain verification and reset links) are never
 * logged either — only the recipient count, the subject and the outcome.
 */

import nodemailer from "nodemailer";
import { logger } from "@/lib/log";
const FETCH_TIMEOUT_MS = 10_000;

export type EmailMessage = {
  to: string;
  subject: string;
  /** Plain-text part. Required — every provider gets both parts. */
  text: string;
  html: string;
  /** Display name used in `From:` when the provider supports it. */
  replyTo?: string;
};

export type EmailSendResult =
  | { ok: true; provider: EmailProviderName }
  /**
   * `retryable` separates "the provider hiccuped, the user should try again"
   * from "the message will keep failing until an operator changes something" —
   * no provider configured, or a provider that rejected the credentials/sender
   * outright. Callers surface both to the user; only the first one says "try
   * again".
   */
  | { ok: false; provider: EmailProviderName | null; reason: string; retryable: boolean };

export type EmailProviderName = "resend" | "postmark" | "sendgrid" | "gmail" | "outbox";

export type EmailProvider = {
  name: EmailProviderName;
  configured(): boolean;
  send(message: EmailMessage): Promise<void>;
};

/**
 * The `From:` address. Required for every real provider, including Gmail; for
 * Gmail it should be the dedicated Gmail account or one of its configured
 * "Send mail as" aliases. Surrounding quotes (a copy artifact from snippets
 * like `EMAIL_FROM="MatChat <noreply@matchat.app>"`) are stripped.
 */
export function emailFrom(): string | null {
  const from = cleanEnvValue(process.env.EMAIL_FROM || "");
  return from || null;
}

/** The support address offered in the footer of every transactional email. */
export function emailReplyTo(): string | null {
  const v = (process.env.EMAIL_REPLY_TO || "").trim();
  return v || null;
}

/** `https://host` used to build links inside emails. */
export function publicBaseUrl(): string {
  const explicit = (process.env.NEXT_PUBLIC_SITE_URL || process.env.BETTER_AUTH_URL || "").trim();
  if (explicit) return explicit.replace(/\/+$/, "");
  const prod = (process.env.VERCEL_PROJECT_PRODUCTION_URL || "").trim();
  if (prod) return `https://${prod.replace(/^https?:\/\//, "")}`;
  const url = (process.env.VERCEL_URL || "").trim();
  if (url) return `https://${url.replace(/^https?:\/\//, "")}`;
  return "http://localhost:3000";
}

async function postJson(
  url: string,
  headers: Record<string, string>,
  body: unknown
): Promise<{ status: number; text: string }> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), FETCH_TIMEOUT_MS);
  try {
    const res = await fetch(url, {
      method: "POST",
      headers: { "content-type": "application/json", ...headers },
      body: JSON.stringify(body),
      signal: controller.signal,
      cache: "no-store",
    });
    return { status: res.status, text: await res.text().catch(() => "") };
  } finally {
    clearTimeout(timer);
  }
}

/** Cut a provider's error body down to something safe to show an operator. */
function providerError(text: string): string {
  const oneLine = text.replace(/\s+/g, " ").trim();
  return oneLine.slice(0, 200) || "the provider gave no detail";
}

/** Google's browser challenge is not proof that the password is incorrect. */
export function gmailLoginFailure(reason: string): "web-login-required" | "credentials-rejected" | null {
  if (/WebLoginRequired|please log in (?:with|via) your web browser|5\.7\.14/i.test(reason)) {
    return "web-login-required";
  }
  if (/invalid login|username and password not accepted|application-specific password required|5\.7\.8/i.test(reason)) {
    return "credentials-rejected";
  }
  return null;
}

/** Safe user-facing copy; never return the provider's raw response or credentials. */
export function verificationEmailFailureMessage(result: Extract<EmailSendResult, { ok: false }>): string {
  if (result.provider === "gmail" && gmailLoginFailure(result.reason) === "web-login-required") {
    return "Google is refusing this server's Gmail sign-in and requires an account security review. The verification email was not sent. The server administrator must resolve the Gmail login before trying again.";
  }
  return result.retryable
    ? "The verification email could not be sent. Please try again."
    : "The mail provider refused the send because of a sending-account, credentials, or sender configuration problem. The verification email was not sent. The server administrator must check the mail delivery logs before trying again.";
}

/**
 * Is this failure worth retrying, or is it a rejection that will repeat until
 * an operator fixes the configuration? Defaults to retryable (a network blip,
 * a provider outage, a 429 quota) — the false cases are the ones where a
 * provider has looked at our credentials and said no:
 *
 *   • Gmail SMTP answering 535/5.7.x to AUTH ("Invalid login", "Username and
 *     Password not accepted", "Please log in via your web browser"). That is
 *     Google rejecting the GMAIL_USER / GMAIL_APP_PASSWORD pair — retrying
 *     cannot succeed until the env vars (or the Google account) change.
 *   • HTTP providers answering 4xx other than 429 — a revoked API key, an
 *     unverified `EMAIL_FROM` domain, a blocked sender. Same conclusion.
 */
function failureRetryable(reason: string): boolean {
  const low = reason.toLowerCase();
  if (gmailLoginFailure(reason)) return false;
  // HTTP providers throw "… responded <status>: …" (see each provider above).
  const status = low.match(/responded (\d{3})/)?.[1];
  if (status) {
    const code = Number(status);
    if (code >= 400 && code < 500 && code !== 429) return false;
  }
  return true;
}

const resend: EmailProvider = {
  name: "resend",
  configured: () => !!process.env.RESEND_API_KEY?.trim(),
  async send(message) {
    const res = await postJson(
      "https://api.resend.com/emails",
      { authorization: `Bearer ${process.env.RESEND_API_KEY!.trim()}` },
      {
        from: emailFrom(),
        to: [message.to],
        subject: message.subject,
        text: message.text,
        html: message.html,
        ...(message.replyTo ? { reply_to: message.replyTo } : {}),
      }
    );
    if (res.status >= 200 && res.status < 300) return;
    throw new Error(`resend responded ${res.status}: ${providerError(res.text)}`);
  },
};

const postmark: EmailProvider = {
  name: "postmark",
  configured: () => !!process.env.POSTMARK_SERVER_TOKEN?.trim(),
  async send(message) {
    const res = await postJson(
      "https://api.postmarkapp.com/email",
      { "x-postmark-server-token": process.env.POSTMARK_SERVER_TOKEN!.trim(), accept: "application/json" },
      {
        From: emailFrom(),
        To: message.to,
        Subject: message.subject,
        TextBody: message.text,
        HtmlBody: message.html,
        ...(message.replyTo ? { ReplyTo: message.replyTo } : {}),
        MessageStream: "outbound",
      }
    );
    if (res.status >= 200 && res.status < 300) return;
    throw new Error(`postmark responded ${res.status}: ${providerError(res.text)}`);
  },
};

const sendgrid: EmailProvider = {
  name: "sendgrid",
  configured: () => !!process.env.SENDGRID_API_KEY?.trim(),
  async send(message) {
    const res = await postJson(
      "https://api.sendgrid.com/v3/mail/send",
      { authorization: `Bearer ${process.env.SENDGRID_API_KEY!.trim()}` },
      {
        personalizations: [{ to: [{ email: message.to }] }],
        from: { email: emailFrom() ?? "", name: "MatChat" },
        ...(message.replyTo ? { reply_to: { email: message.replyTo } } : {}),
        subject: message.subject,
        content: [
          { type: "text/plain", value: message.text },
          { type: "text/html", value: message.html },
        ],
      }
    );
    if (res.status >= 200 && res.status < 300) return;
    throw new Error(`sendgrid responded ${res.status}: ${providerError(res.text)}`);
  },
};

/**
 * Credentials for the deliberately small Gmail SMTP option.
 *
 * This is useful for a personal/beta deployment that has a dedicated Gmail
 * inbox but no custom domain yet. Gmail accepts an *app password* here, never
 * the Google Account password. Whitespace is stripped because Google displays
 * its 16-character app passwords in groups of four.
 */
function gmailCredentials(): { user: string; appPassword: string } | null {
  const user = cleanEnvValue(process.env.GMAIL_USER ?? "");
  // Internal spaces are Google's display grouping (abcd efgh ijkl mnop);
  // the 16 characters are what reach the server.
  const appPassword = cleanEnvValue(process.env.GMAIL_APP_PASSWORD ?? "").replace(/\s/g, "");
  return user && appPassword ? { user, appPassword } : null;
}

/**
 * Trim whitespace and one layer of surrounding quotes off an environment
 * value copied from a dashboard or a docs snippet (which often shows values
 * quoted, e.g. `GMAIL_APP_PASSWORD="abcd efgh ijkl mnop"`). A stray quote
 * around the app password silently corrupts it — Google answers 535 "Username
 * and Password not accepted" — and the same hygiene is already applied to
 * DATABASE_URL and the trusted-origin list elsewhere in this repo. Real Gmail
 * app passwords are letters/digits only, so this can never alter a genuine
 * one; an address cannot start or end with a quote either.
 */
function cleanEnvValue(value: string): string {
  let s = value.trim();
  if (s.length >= 2) {
    const first = s[0];
    const last = s[s.length - 1];
    if ((first === '"' && last === '"') || (first === "'" && last === "'")) {
      s = s.slice(1, -1).trim();
    }
  }
  return s;
}

/** Sending and the operator's login check must use identical SMTP settings. */
function createGmailTransport(credentials: { user: string; appPassword: string }) {
  return nodemailer.createTransport({
    host: "smtp.gmail.com",
    port: 465,
    secure: true,
    auth: { user: credentials.user, pass: credentials.appPassword },
    connectionTimeout: FETCH_TIMEOUT_MS,
    greetingTimeout: FETCH_TIMEOUT_MS,
    socketTimeout: FETCH_TIMEOUT_MS,
    // Never enable protocol logging: SMTP AUTH contains credentials.
    logger: false,
    debug: false,
  });
}

/**
 * Operator-only CLI diagnostic, not a public health check. Performs SMTP AUTH
 * but sends no message and issues no verification token. All returned details
 * are fixed strings/metadata; raw provider errors and secrets never leave here.
 */
export async function diagnoseGmail() {
  const credentials = gmailCredentials();
  const provider = resolveProvider()?.name ?? null;
  const configuration = {
    provider,
    userPresent: !!cleanEnvValue(process.env.GMAIL_USER ?? ""),
    appPasswordPresent: !!cleanEnvValue(process.env.GMAIL_APP_PASSWORD ?? ""),
    appPasswordCharacters: credentials?.appPassword.length ?? 0,
    fromPresent: !!emailFrom(),
  };
  const finish = (ok: boolean, code: string, message: string) => ({ ok, code, message, configuration });
  if (!credentials) {
    return finish(false, "missing-credentials", "GMAIL_USER and GMAIL_APP_PASSWORD must both be set.");
  }
  if (provider !== "gmail") {
    return finish(false, "provider-not-gmail", "This environment does not select Gmail. Check EMAIL_PROVIDER and whether the Gmail credentials are present.");
  }
  if (!/^[^\s<>@]+@[^\s<>@]+\.[^\s<>@]+$/.test(credentials.user)) {
    return finish(false, "invalid-user-format", "GMAIL_USER must be a bare email address, not a display name or a value containing spaces.");
  }
  if (!/^[a-zA-Z0-9]{16}$/.test(credentials.appPassword)) {
    return finish(false, "invalid-app-password-format", "Expected a 16-character Google App Password after removing grouping spaces and surrounding quotes. No login was attempted.");
  }
  const transport = createGmailTransport(credentials);
  try {
    await transport.verify();
    return finish(true, "smtp-authenticated", "Gmail accepted SMTP authentication from this machine. This does not verify EMAIL_FROM, delivery, or the credentials used by an existing Vercel deployment.");
  } catch (err) {
    const reason = err instanceof Error ? err.message : String(err);
    const failure = gmailLoginFailure(reason);
    if (failure === "web-login-required") {
      return finish(false, failure, "Gmail was reached but refused SMTP login with a browser/security challenge. This does not establish whether the password is correct. Compare this result with the deployed server using the same credentials.");
    }
    if (failure === "credentials-rejected") {
      return finish(false, failure, "Gmail rejected SMTP authentication. Check the mailbox/App Password pairing and account restrictions; this is not a sender-address or delivery failure.");
    }
    const code = (err as { code?: string } | null)?.code;
    if (["ETIMEDOUT", "EDNS", "ECONNECTION", "ESOCKET", "ECONNREFUSED", "ENOTFOUND"].includes(code ?? "")) {
      return finish(false, "connection-failed", "SMTP connection, DNS, or TLS failed. Authentication has not been confirmed. Check network access to smtp.gmail.com:465.");
    }
    return finish(false, "smtp-check-failed", "SMTP verification failed for another reason. No message was sent. Consult the provider's account diagnostics.");
  } finally {
    transport.close();
  }
}

/**
 * Gmail SMTP transport.
 *
 * Kept as a separate provider rather than treating a Gmail account as a
 * generic `from` address for another service: a provider cannot authenticate
 * gmail.com on our behalf, and passing a normal Google password to an app is
 * both unsafe and no longer supported. This connection is created and awaited
 * per message (no serverless-hostile SMTP pool), then closed before the request
 * returns. It is intentionally a low-volume bridge, not a bulk-mail service.
 */
const gmail: EmailProvider = {
  name: "gmail",
  configured: () => gmailCredentials() !== null,
  async send(message) {
    const credentials = gmailCredentials();
    const from = emailFrom();
    if (!credentials || !from) {
      throw new Error("Gmail SMTP requires GMAIL_USER, GMAIL_APP_PASSWORD and EMAIL_FROM.");
    }

    const transport = createGmailTransport(credentials);

    try {
      await transport.sendMail({
        from,
        to: message.to,
        subject: message.subject,
        text: message.text,
        html: message.html,
        ...(message.replyTo ? { replyTo: message.replyTo } : {}),
      });
    } finally {
      transport.close();
    }
  },
};

/**
 * Development provider: the message is written to disk instead of the internet.
 *
 * The file contains the real verification/reset link, which is the entire point
 * — a flow you can only exercise against an inbox is a flow nobody tests. It
 * lands under `.data/mail`, which is gitignored, and only this provider (or an
 * explicitly opted-in one) ever writes there.
 */
const outbox: EmailProvider = {
  name: "outbox",
  configured: () => process.env.NODE_ENV !== "production" || process.env.EMAIL_DEV_OUTBOX === "1",
  async send(message) {
    const fs = await import("node:fs/promises");
    const dir = process.env.EMAIL_OUTBOX_DIR || `${process.cwd()}/.data/mail`;
    await fs.mkdir(dir, { recursive: true });
    const stamp = new Date().toISOString().replace(/[:.]/g, "-");
    const safeTo = message.to.replace(/[^a-z0-9@._-]/gi, "_");
    const file = `${dir}/${stamp}-${safeTo}.eml`;
    const raw = [
      `To: ${message.to}`,
      `From: ${emailFrom() ?? "MatChat <dev@localhost>"}`,
      message.replyTo ? `Reply-To: ${message.replyTo}` : "",
      `Subject: ${message.subject}`,
      `Content-Type: text/html; charset=utf-8`,
      "",
      message.html,
      "",
      "-- plain text part --",
      message.text,
    ]
      .filter(Boolean)
      .join("\n");
    await fs.writeFile(file, raw, "utf8");
  },
};

const PROVIDERS: EmailProvider[] = [resend, postmark, sendgrid, gmail];

/**
 * The provider this process will use.
 *
 * `EMAIL_PROVIDER` pins it (and is validated, because a typo in a production
 * env var silently switching transports is exactly the kind of bug this module
 * exists to prevent); otherwise the first configured provider wins and the
 * dev outbox is the last resort.
 */
export function resolveProvider(): EmailProvider | null {
  const forced = (process.env.EMAIL_PROVIDER || "").trim().toLowerCase();
  if (forced) {
    const match =
      forced === "outbox" || forced === "dev"
        ? outbox
        : PROVIDERS.find((p) => p.name === forced) ?? null;
    if (!match) {
      logger.error("EMAIL_PROVIDER names an unknown provider — refusing to send", undefined, {
              code: "mail_provider_unknown",
              configured: [...PROVIDERS.map((p) => p.name), "outbox"].join(","),
            });
      return null;
    }
    if (!match.configured()) {
      logger.error("the selected email provider has no credentials — refusing to send", {
              code: "mail_provider_unconfigured",
            });
      return null;
    }
    return match;
  }
  const live = PROVIDERS.find((p) => p.configured());
  if (live) return live;
  return outbox.configured() ? outbox : null;
}

/** Whether mail can leave this process at all. Drives the UI's copy. */
export function emailConfigured(): boolean {
  const provider = resolveProvider();
  if (!provider) return false;
  // Real providers additionally need a From: address; the outbox does not.
  return provider.name === "outbox" || !!emailFrom();
}

/**
 * Send one email. Never throws — the caller gets a result it can show.
 *
 * This is deliberate: the callers are Better Auth's `sendResetPassword` /
 * `sendVerificationEmail` callbacks and a settings screen, and an exception
 * from inside Better Auth's signup handler would turn a successful account
 * creation into a failed one over a mail outage.
 */
export async function sendEmail(message: EmailMessage): Promise<EmailSendResult> {
  const provider = resolveProvider();
  if (!provider) {
    return {
      ok: false,
      provider: null,
      reason: "No email provider is configured on this deployment.",
      retryable: false,
    };
  }
  if (provider.name !== "outbox" && !emailFrom()) {
    return {
      ok: false,
      provider: provider.name,
      reason: "EMAIL_FROM is not set, so the provider has no sender address.",
      retryable: false,
    };
  }

  try {
    await provider.send(message);
    // Subject and recipient are useful in production logs; the body is not,
    // because it carries the token that resets someone's password.
    logger.info("email sent", { code: "mail_sent", provider: provider.name, subject: message.subject });
    return { ok: true, provider: provider.name };
  } catch (err) {
    const reason = err instanceof Error ? err.message : String(err);
    const retryable = failureRetryable(reason);
    logger.error("email delivery failed", undefined, {
      code: "mail_send_failed",
      provider: provider.name,
      subject: message.subject,
      reason,
      // False = a credentials/sender rejection: retrying is pointless until
      // the operator changes the configuration. Lets the operator tell "mail
      // is down, retry" apart from "mail is misconfigured, fix it" at a glance.
      retryable,
    });
    return { ok: false, provider: provider.name, reason, retryable };
  }
}

/** Test/diagnostic hook: which provider would be used, and why. */
export function emailStatus(): {
  configured: boolean;
  provider: EmailProviderName | null;
  from: string | null;
  reason?: string;
} {
  const provider = resolveProvider();
  if (!provider) {
    return { configured: false, provider: null, from: emailFrom(), reason: "no provider configured" };
  }
  if (provider.name !== "outbox" && !emailFrom()) {
    return { configured: false, provider: provider.name, from: null, reason: "EMAIL_FROM is not set" };
  }
  return { configured: true, provider: provider.name, from: emailFrom() };
}
