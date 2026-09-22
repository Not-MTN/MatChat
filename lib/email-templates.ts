/**
 * Transactional email bodies.
 *
 * Templates live apart from the transport (lib/email.ts) for two reasons: the
 * transport must stay provider-neutral, and these strings are the only place a
 * token ever leaves the process. So the two rules that matter — never put a
 * secret in a log, never put more than one secret in an email — are enforced
 * here, once.
 *
 * Every link is built from `publicBaseUrl()` rather than a value the client
 * sent: a reset link whose target came from the request body would be an open
 * redirect handing a valid token to an attacker's domain.
 */

import { emailReplyTo, publicBaseUrl } from "@/lib/email";

const APP_NAME = "MatChat";
/** Shown to the user as the validity window. Must match the configured expiry. */
export const RESET_LINK_VALIDITY_MINUTES = 15;
export const VERIFICATION_LINK_VALIDITY_HOURS = 24;

function escapeHtml(value: string): string {
  return value
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

/**
 * Only allow an absolute http(s) URL from OUR OWN origin into a link.
 *
 * The token comes from Better Auth and the path from this file, so in the happy
 * path there is nothing to guard against — but if the base URL is ever fed from
 * the environment of a fork or a preview, a `javascript:` or attacker-hosted
 * base would end up in a message that users are primed to click.
 */
function safeActionUrl(raw: string): string | null {
  try {
    const url = new URL(raw);
    const base = new URL(publicBaseUrl());
    if (url.protocol !== "https:" && url.protocol !== "http:") return null;
    if (url.origin !== base.origin) return null;
    return url.toString();
  } catch {
    return null;
  }
}

function layout(params: {
  heading: string;
  intro: string;
  actionLabel?: string;
  actionUrl?: string | null;
  note?: string;
}): string {
  const { heading, intro, actionLabel, actionUrl, note } = params;
  const button =
    actionLabel && actionUrl
      ? `<a href="${escapeHtml(actionUrl)}" style="display:inline-block;background:#4f8cff;color:#fff;text-decoration:none;padding:12px 20px;border-radius:10px;font-weight:600">${escapeHtml(actionLabel)}</a>`
      : "";
  const fallback =
    actionLabel && actionUrl
      ? `<p style="margin:16px 0 0;font-size:13px;color:#8b93a7">Button not working? Copy this link into your browser:<br><span style="word-break:break-all">${escapeHtml(actionUrl)}</span></p>`
      : "";
  return [
    `<!doctype html><html><body style="margin:0;background:#0b1220;color:#e6e9f0;font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,sans-serif">`,
    `<div style="max-width:520px;margin:0 auto;padding:32px 20px">`,
    `<div style="font-size:13px;letter-spacing:.08em;text-transform:uppercase;color:#8b93a7">${APP_NAME}</div>`,
    `<h1 style="font-size:22px;margin:12px 0 8px">${escapeHtml(heading)}</h1>`,
    `<p style="font-size:15px;line-height:1.6;color:#c2c8d6;margin:0">${intro}</p>`,
    button ? `<p style="margin:24px 0 0">${button}${fallback}</p>` : "",
    note ? `<p style="margin:24px 0 0;font-size:13px;line-height:1.6;color:#8b93a7">${note}</p>` : "",
    `<p style="margin:28px 0 0;font-size:12px;color:#6f7788">You are receiving this because this address was used on ${APP_NAME}. If you did not ask for it, you can ignore this message.</p>`,
    `</div></body></html>`,
  ].join("");
}

function replyFooter(): string {
  const reply = emailReplyTo();
  return reply ? `Questions? Reply to this message and we will help: ${reply}` : "";
}

/** The only two messages this app sends unprompted, plus one security notice. */

export function verificationEmail(params: { url: string; name?: string | null }) {
  const url = safeActionUrl(params.url);
  const hello = params.name?.trim() ? `Hi ${params.name.trim()},` : "Hi,";
  return {
    subject: `Confirm your email address on ${APP_NAME}`,
    text: [
      `${hello}`,
      "",
      "One more step: confirm this address so you can recover your account if you",
      `ever forget your password. The link expires in ${VERIFICATION_LINK_VALIDITY_HOURS} hours.`,
      "",
      url ?? "(open the MatChat app to request a new link)",
      "",
      replyFooter(),
    ].join("\n"),
    html: layout({
      heading: "Confirm your email",
      intro: `${escapeHtml(hello)} One more step — confirm this address so you can recover your account if you ever forget your password. The link expires in ${VERIFICATION_LINK_VALIDITY_HOURS} hours.`,
      actionLabel: "Confirm email address",
      actionUrl: url,
      note: replyFooter(),
    }),
  };
}

export function passwordResetEmail(params: { url: string; name?: string | null }) {
  const url = safeActionUrl(params.url);
  const hello = params.name?.trim() ? `Hi ${params.name.trim()},` : "Hi,";
  return {
    subject: `Reset your ${APP_NAME} password`,
    text: [
      `${hello}`,
      "",
      "Someone asked to reset the password on this account.",
      `The link below works once and expires in ${RESET_LINK_VALIDITY_MINUTES} minutes.`,
      "Resetting also signs every other device out.",
      "",
      url ?? "(open the MatChat app to request a new link)",
      "",
      "If this wasn't you, nothing has changed yet — just ignore this message and",
      "consider changing your password from Settings → Privacy & security →",
      "Password & sessions.",
      "",
      replyFooter(),
    ].join("\n"),
    html: layout({
      heading: "Reset your password",
      intro: `${escapeHtml(hello)} Someone asked to reset the password on this account. The link works once and expires in ${RESET_LINK_VALIDITY_MINUTES} minutes. Resetting also signs every other device out.`,
      actionLabel: "Choose a new password",
      actionUrl: url,
      note: "If this wasn't you, nothing has changed yet — ignore this message and consider changing your password from Settings → Privacy & security → Password & sessions.",
    }),
  };
}

/**
 * Sent AFTER a password was changed (by the owner or through a reset link).
 *
 * This is the one email worth sending unprompted: it is how a person finds out
 * about an account takeover while it is still reversible.
 */
export function passwordChangedEmail(params: { name?: string | null; when?: Date }) {
  const when = (params.when ?? new Date()).toISOString().replace("T", " ").slice(0, 16);
  return {
    subject: `Your ${APP_NAME} password was changed`,
    text: [
      "Your password was just changed.",
      "",
      `Time (UTC): ${when}`,
      "All other sessions were signed out.",
      "",
      "If you did not do this, reset your password immediately and remove any",
      "devices you do not recognise from Settings → Privacy & security.",
      "",
      replyFooter(),
    ].join("\n"),
    html: layout({
      heading: "Password changed",
      intro: `Your ${APP_NAME} password was just changed at ${escapeHtml(when)} UTC, and every other session was signed out.`,
      note: "If you did not do this, reset your password immediately and review Settings → Privacy & security.",
    }),
  };
}

/**
 * Sent to the NEW address when the owner asks to change their login email.
 *
 * Clicking the link is what performs the change (Better Auth's
 * `change-email-verification` token), so the copy states the consequence
 * plainly: until this link is opened, the old address stays the login and
 * keeps receiving password resets. A recipient who never asked for this learns
 * from the first sentence that someone typed their address into someone else's
 * account settings — and that ignoring the message leaves nothing changed.
 */
export function emailChangeVerificationEmail(params: {
  url: string;
  newEmail: string;
  name?: string | null;
}) {
  const url = safeActionUrl(params.url);
  const hello = params.name?.trim() ? `Hi ${params.name.trim()},` : "Hi,";
  return {
    subject: `Confirm your new ${APP_NAME} login email`,
    text: [
      `${hello}`,
      "",
      `Someone — hopefully you — asked to make ${params.newEmail} the login email`,
      `for a ${APP_NAME} account. Opening the link below moves the account to this`,
      `address; until then nothing has changed. The link expires in ${VERIFICATION_LINK_VALIDITY_HOURS} hours.`,
      "",
      url ?? "(open the MatChat app to request a new link)",
      "",
      "If this wasn't you, just ignore this message — no account of yours is",
      "affected, and the address stays with its current owner.",
      "",
      replyFooter(),
    ].join("\n"),
    html: layout({
      heading: "Confirm your new login email",
      intro: `${escapeHtml(hello)} Someone — hopefully you — asked to make <strong>${escapeHtml(params.newEmail)}</strong> the login email for a ${APP_NAME} account. Opening the link below moves the account to this address; until then nothing has changed. The link expires in ${VERIFICATION_LINK_VALIDITY_HOURS} hours.`,
      actionLabel: "Make this my login email",
      actionUrl: url,
      note: "If this wasn't you, just ignore this message — no account of yours is affected, and the address stays with its current owner.",
    }),
  };
}

/**
 * Sent to the OLD address the moment an email change is requested.
 *
 * This is the takeover tripwire for the change flow: whoever holds the current
 * login email must learn that a move away from it was started, while the move
 * is still only a link sitting in someone else's inbox. It names the
 * destination so the owner can tell \"my new address\" from \"an attacker's
 * address\" at a glance, and it says what still has to happen (the new address
 * must be verified) so a worried reader knows the account is not gone yet.
 */
export function emailChangeRequestedEmail(params: {
  newEmail: string;
  name?: string | null;
  when?: Date;
}) {
  const when = (params.when ?? new Date()).toISOString().replace("T", " ").slice(0, 16);
  return {
    subject: `Your ${APP_NAME} login email change was requested`,
    text: [
      "Someone asked to change the login email on your account.",
      "",
      `Time (UTC): ${when}`,
      `Requested new address: ${params.newEmail}`,
      "",
      "Nothing has changed yet — the move completes only after the new address",
      "is verified by opening the link sent to it. Your current address still",
      "signs you in and still receives password resets.",
      "",
      "If this was you, open the link in your new inbox to finish.",
      "If it wasn't, change your password immediately from Settings → Privacy",
      "& security, and remove any devices you do not recognise.",
      "",
      replyFooter(),
    ].join("\n"),
    html: layout({
      heading: "Login email change requested",
      intro: `Someone asked to change the login email on your account to <strong>${escapeHtml(params.newEmail)}</strong> at ${escapeHtml(when)} UTC. Nothing has changed yet — the move completes only after the new address is verified, and this address still signs you in.`,
      note: "If this was you, open the link in your new inbox to finish. If it wasn't, change your password immediately from Settings → Privacy & security.",
    }),
  };
}

/**
 * Sent to the OLD address when an email change COMPLETES — the moment the
 * confirmation link is redeemed and the login actually moves.
 *
 * The request-time tripwire (emailChangeRequestedEmail) announces the
 * *intent*; this announces the *fact*, and it is the one that matters in a
 * takeover: once the move completes, password resets go to the attacker's
 * address, so "reset your password" — the tripwire's advice — is already too
 * late by the time a victim reads this. The recovery steps here are the ones
 * that still work: act from a device that is STILL signed in (sessions
 * survive an email change), move the login back, then change the password and
 * evict unknown devices. And when no session survives, say plainly that the
 * reset path is gone and the only door left is the support address.
 *
 * The sender is the GET wrapper around Better Auth's /verify-email endpoint
 * (app/api/auth/[...all]/route.ts), only after the redemption itself answered
 * success — a failed or refused link never produces this mail. Delivery is
 * best-effort like the tripwire: the change is already done, and failing here
 * must not turn a completed redemption into an error for the user.
 */
export function emailChangeCompletedEmail(params: {
  newEmail: string;
  name?: string | null;
  when?: Date;
}) {
  const when = (params.when ?? new Date()).toISOString().replace("T", " ").slice(0, 16);
  const hello = params.name?.trim() ? `Hi ${params.name.trim()},` : "Hi,";
  return {
    subject: `Your ${APP_NAME} login email was changed`,
    text: [
      `${hello}`,
      "",
      `The login email on your ${APP_NAME} account was changed at ${when} UTC.`,
      "This address no longer signs in, and password resets now go to:",
      "",
      `    ${params.newEmail}`,
      "",
      "If this was you, there is nothing to do.",
      "",
      "If it wasn't, your account may be compromised. Act now:",
      "  1. On any device that is still signed in, open Settings → Privacy &",
      "     security → Login email, move the login back to this address, then",
      "     change your password under Password & sessions and sign out every",
      "     device you do not recognise.",
      "  2. If nothing is signed in anywhere, a password reset can no longer",
      "     reach you — reply to this message and we will help you recover the",
      "     account.",
      "",
      replyFooter(),
    ].join("\n"),
    html: layout({
      heading: "Login email changed",
      intro: `${escapeHtml(hello)} The login email on your ${APP_NAME} account was changed at ${escapeHtml(when)} UTC. This address no longer signs in, and password resets now go to <strong>${escapeHtml(params.newEmail)}</strong>. If this was you, there is nothing to do.`,
      note: "If it wasn't you, your account may be compromised: from a device that is still signed in, open Settings → Privacy & security → Login email, move the login back, change your password under Password & sessions, and sign out every device you do not recognise. If nothing is signed in anywhere, a password reset can no longer reach you — reply to this message and we will help.",
    }),
  };
}
