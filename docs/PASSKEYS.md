# Passkeys (WebAuthn)

MatChat accepts passkeys: sign in with your face, fingerprint, PIN or a
hardware security key instead of the password, and register/remove passkeys
under Settings → Security. The implementation is the
[`@better-auth/passkey`](https://better-auth.com/docs/plugins/passkey) plugin
(same 1.7.x line as `better-auth` itself — see `docs/DEPENDENCIES.md`), with
SimpleWebAuthn doing the cryptographic ceremonies underneath.

## What exists

- **Sign in with a passkey** — a "Use a passkey" button on the login page, plus
  conditional UI: the email field carries the `webauthn` autocomplete hint and
  the page preloads a passkey challenge, so browsers that support autofill
  offer the account's passkeys right in the form.
- **Manage passkeys** — Settings → Security → Passkeys lists them (with a
  device-bound/synced label and registration date), adds new ones and removes
  them with a two-tap confirm.
- **Sensible labels** — a passkey added without a name is stored with the
  authenticator's model name (resolved from its AAGUID via the plugin's
  best-effort list), so the list shows "Google Password Manager" rather than a
  blank.

## The security model, and the one rule that matters

A passkey outlives the session that registered it — that is its point — which
makes **registration** the privilege to protect:

- Registration requires the live session (the plugin default).
- Every management endpoint (`generate-register-options`, `register`,
  `verify-registration`, `list-user-passkeys`, `delete-passkey`,
  `update-passkey`) is additionally gated by `app/api/auth/[...all]/route.ts`:
  a session that has **not cleared two-step** gets the same 423
  `TWO_STEP_REQUIRED` as password change and session revocation. Someone
  holding only a locked shell cannot plant a credential on the account.
- The sign-in ceremony (`generate-authenticate-options`, `authenticate`,
  `verify-authentication`) is deliberately **not** gated — it is how a
  legitimate user gets back in.
- Registration is audited: `passkey_registered` log lines carry the user id
  and the authenticator's AAGUID.
- Signing in with a passkey lands in the same place every other sign-in does:
  a fresh session, the login-history row recorded server-side, and two-step
  still applies to the session (a passkey does not bypass it).

## How the RP id works

The WebAuthn Relying Party id is derived from the auth `baseURL` hostname:
`localhost` in development, the deployment's domain in production, and the
preview/tunnel host on previews. A passkey is bound to the host it was
created on — **a passkey registered on a preview deployment does not work on
production, and vice versa**. That is the protocol, not a bug. The verify
harness pins the derivation (`rpID: passkeyRpId()`), so a hardcoded domain
cannot silently break previews.

`origin` is deliberately unset in the plugin config: verification then uses
the browser's own `Origin` header, the only value that stays true across
localhost, Vercel previews and sandbox tunnels (same reasoning as
`allowedDevOrigins`).

## Storage

One table, `passkey` (`db/migrations/0038_passkeys.sql`): the credential's
public key, its id (indexed — a passkey sign-in is one lookup by credential
id), a signature counter, device type, backup state, transports, and the
AAGUID. Rows cascade away with the user. Plugin models get no id from Better
Auth's pg adapter, so the primary key is supplied in JS — the same
`supportsUUIDs` trap documented at the top of `lib/auth.ts`.

## Trying it locally

Chrome DevTools → More tools → WebAuthn → enable the virtual authenticator,
then register a passkey in Settings → Security and sign out: the login page
should offer it. Firefox has no built-in virtual authenticator; a hardware key
or platform passkey works the same way.

## Honest limits

- Passkeys are **host-bound**, as above.
- There is no **device approval flow** for new sign-ins (a known remaining
  item in `docs/HARDENING_REPORT.md` §16's authentication score).
- Conditional UI is browser-dependent; the explicit button is the fallback
  and always works.

The Chromium browser suite includes `e2e/passkey-suspension.spec.ts`, using a
virtual authenticator on the demo localhost RP. Real authenticators and live
Vercel/Neon are not covered by that test.
