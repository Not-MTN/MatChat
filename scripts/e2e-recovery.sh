#!/usr/bin/env bash
# End-to-end recovery smoke: the flows that only exist over HTTP.
#
#   sign-up → e-mail verification → password reset → old sessions dead
#
# What makes this worth running against a real server rather than in-process:
# every step here depends on the *combination* of Better Auth's route dispatch,
# the mail transport writing a link, the token store, the cookie attributes and
# the rate limiter. An in-process test can pass with the cookies mis-set, the
# link pointing at a route that 404s, or a token that is redeemable twice — and
# those are precisely the failures that strand a real user with no way back into
# their account.
#
# Usage:
#   BASE=http://127.0.0.1:3000 EMAIL_OUTBOX_DIR=/tmp/mail scripts/e2e-recovery.sh
#
# Prerequisites (all enforced below, so a missing one fails with a reason rather
# than looking like a broken product):
#   • the server runs with EMAIL_PROVIDER=outbox + EMAIL_DEV_OUTBOX=1 and
#     EMAIL_OUTBOX_DIR pointing at the same directory this script reads;
#   • no authentication is required of the caller — everything here is done with
#     a literal session cookie (see e2e-lib.sh for why not a jar).
set -u
BASE="${BASE:-http://localhost:3000}"
. "$(dirname "$0")/e2e-lib.sh"
OUTBOX="${EMAIL_OUTBOX_DIR:-$PWD/.data/mail}"
BODY="$(mktemp)"
HDR="$(mktemp)"
trap 'rm -f "$BODY" "$HDR"' EXIT

# Usernames must satisfy lib/username-rules.ts (^[a-z0-9_.]+$, 3–32 chars) —
# the pre-flight refuses anything else with 422 INVALID_USERNAME before the
# account is ever created. These generators used hyphens ("recover-…"), which
# the rules have never allowed since sign-up got its pre-flight: every check
# downstream of the sign-up then cascaded to failure (and took the CI e2e job
# with them). Same shape as e2e-smoke.sh's compliant "smoke$(date +%s)$$".
UA="recover$(date +%s)$$"
EMAIL="$UA@matchat.local"
P1="First Correct Horse 1!"
P2="Second Correct Horse 2!"
UNKNOWN="nobody-$UA@matchat.local"

# ── the mail outbox is a prerequisite, not an optional extra ──────────────────
section "Outbox"
ck "EMAIL_OUTBOX_DIR exists ($OUTBOX)" "$([ -d "$OUTBOX" ] && echo 0 || echo 1)"
ck "…and is writable" "$([ -w "$OUTBOX" ] && echo 0 || echo 1)"

# The most recent message written to a given address, newest first.
latest_mail() { ls -1t "$OUTBOX" 2>/dev/null | grep -F "$1" | head -1; }
# Pull a link's query-token out of an .eml (quoted-printable-safe: the tokens are
# alphanumeric, and the URL is written on one line by the mail templates).
token_in() { grep -o "$1=[A-Za-z0-9._~%+/-]*" "$2" 2>/dev/null | tail -1 | sed 's/^[^=]*=//'; }

# Verification state as a client sees it. /api/me deliberately does not carry
# emailVerified (which of the addresses you own are confirmed is not the client's
# business), so this asks Better Auth's own session endpoint — the same source the
# in-app banner reads.
verified() {
  curl -s -b "$1" "$BASE/api/auth/get-session" | grep -Eq '"emailVerified":(true|1)' \
    && echo yes || echo no
}

# ── sign-up ───────────────────────────────────────────────────────────────────
section "Sign-up"
CODE=$(curl -s -o "$BODY" -w '%{http_code}' -D "$HDR" \
  -H "Origin: $BASE" -H 'Content-Type: application/json' \
  -d "{\"email\":\"$EMAIL\",\"password\":\"$P1\",\"name\":\"Recovery Smoke\",\"username\":\"$UA\"}" \
  "$BASE/api/auth/sign-up/email")
ck "sign-up returns 200 (got $CODE)" "$([ "$CODE" = "200" ] && echo 0 || echo 1)"
A="$(session_cookie "$HDR")"
ck "…and sets a session cookie" "$([ -n "$A" ] && echo 0 || echo 1)"
ck "…on a HttpOnly cookie" "$(grep -i 'set-cookie' "$HDR" | grep -qi 'httponly' && echo 0 || echo 1)"
ck "…SameSite=Lax (not None: a chat app has no cross-site auth)" \
  "$(grep -i 'set-cookie' "$HDR" | grep -qi 'samesite=lax' && echo 0 || echo 1)"
# Better Auth echoes the session token in the JSON body for non-browser clients.
# That is tolerable ONLY while it is the same single-use-per-sign-in value the
# cookie already carries (not an extra, longer-lived credential) and the response
# cannot be cached — a shared proxy storing this body would hand the account to
# the next reader. Both properties are asserted here because both are invisible
# from the app's own code.
ck "the body is marked no-store" \
  "$(grep -i '^cache-control' "$HDR" | grep -qi 'no-store' && echo 0 || echo 1)"
BODY_TOKEN=$(sed -nE 's/.*"token":"([^"]+)".*/\1/p' "$BODY" | head -1)
CK_TOKEN=${A#*=}
CK_TOKEN=${CK_TOKEN%%.*}
ck "the body's token is the session cookie's own value, not a second credential" \
  "$([ -n "$BODY_TOKEN" ] && [ "$BODY_TOKEN" = "$CK_TOKEN" ] && echo 0 || echo 1)"
ck "…and the httpOnly cookie carries its signature (the body's token alone is not a session)" \
  "$(printf '%s' "$A" | grep -q '\.' && echo 0 || echo 1)"
ck "the new account is logged in" \
  "$(curl -s -o /dev/null -w '%{http_code}' -b "$A" "$BASE/api/me" | grep -qx 200 && echo 0 || echo 1)"

# A duplicate registration must not disclose that the address exists in a way an
# attacker can bank on: the status is checked, and the body must not contain the
# already-taken address itself.
DUP=$(curl -s -o "$BODY" -w '%{http_code}' -H "Origin: $BASE" -H 'Content-Type: application/json' \
  -d "{\"email\":\"$EMAIL\",\"password\":\"$P1\",\"name\":\"Dup\",\"username\":\"dup$UA\"}" \
  "$BASE/api/auth/sign-up/email")
ck "a second sign-up with the same address is refused (got $DUP)" "$([ "$DUP" != "200" ] && echo 0 || echo 1)"

# ── e-mail verification ───────────────────────────────────────────────────────
section "E-mail verification"
VFILE=$(latest_mail "$EMAIL")
ck "a verification mail was written" "$([ -n "${VFILE:-}" ] && echo 0 || echo 1)"
VTOKEN=$(token_in "verify-email?token" "$OUTBOX/${VFILE:-/dev/null}")
ck "…and it carries a verification token" "$([ -n "$VTOKEN" ] && echo 0 || echo 1)"
ck "…that is not trivially short (${#VTOKEN} chars)" "$([ "${#VTOKEN}" -ge 20 ] && echo 0 || echo 1)"
ck "the mail never contains the account password" \
  "$(grep -qF "$P1" "$OUTBOX/${VFILE:-/dev/null}" 2>/dev/null && echo 1 || echo 0)"

VCODE=$(curl -s -o "$BODY" -w '%{http_code}' -b "$A" -H "Origin: $BASE" \
  "$BASE/api/auth/verify-email?token=$VTOKEN")
ck "GET /api/auth/verify-email succeeds (got $VCODE)" "$([ "$VCODE" = "200" ] && echo 0 || echo 1)"
ck "…and the address is now verified" "$([ "$(verified "$A")" = yes ] && echo 0 || echo 1)"

# Re-presenting a spent verification token is not the risk this flow has: the
# token is a signed, expiring claim that says "the owner of this address clicked
# the link", so a second redemption is a no-op. The risk that IS specific to it —
# and the bug class this guards — is a *confused deputy*: someone redeems their
# own link while holding someone else's session and gets that other account
# marked verified. So the check is made against a second, unrelated account.
UB="recovtwo$(date +%s)$$"
UB_EMAIL="$UB@matchat.local"
curl -s -o "$BODY" -D "$HDR" -H "Origin: $BASE" -H 'Content-Type: application/json' \
  -d "{\"email\":\"$UB_EMAIL\",\"password\":\"$P1\",\"name\":\"Other\",\"username\":\"$UB\"}" \
  "$BASE/api/auth/sign-up/email" > /dev/null
B0="$(session_cookie "$HDR")"
curl -s -o "$BODY" -w '%{http_code}' -b "$B0" -H "Origin: $BASE" \
  "$BASE/api/auth/verify-email?token=$VTOKEN" > /dev/null
ck "a foreign verification token does not verify the wrong account" \
  "$([ "$(verified "$B0")" = no ] && echo 0 || echo 1)"
ck "…the address on the token is the one that got verified" \
  "$([ "$(verified "$A")" = yes ] && echo 0 || echo 1)"

GARBAGE=$(curl -s -o /dev/null -w '%{http_code}' -H "Origin: $BASE" \
  "$BASE/api/auth/verify-email?token=not-a-signed-token")
ck "an unsigned token is refused (got $GARBAGE)" "$([ "$GARBAGE" != "200" ] && echo 0 || echo 1)"

# ── password reset ────────────────────────────────────────────────────────────
section "Password reset"
RCODE=$(curl -s -o "$BODY" -w '%{http_code}' -H "Origin: $BASE" -H 'Content-Type: application/json' \
  -d "{\"email\":\"$EMAIL\",\"redirectTo\":\"/reset-password\"}" \
  "$BASE/api/auth/request-password-reset")
RBODY=$(cat "$BODY")
ck "request-password-reset returns 200 for a registered address (got $RCODE)" "$([ "$RCODE" = "200" ] && echo 0 || echo 1)"
ck "…and the success body says a link is on its way, not 'if an account exists'" \
  "$(printf '%s' "$RBODY" | grep -qi 'on its way' && echo 0 || echo 1)"

# Forgot-password reports a REAL failure when nothing was sent (the old uniform
# 200 "check your email" was a fake receipt: an unregistered address and a dead
# mail transport were invisible). The failure is one neutral body for every
# cause, so the response still never says WHICH of the two it was.
UCODE=$(curl -s -o "$BODY" -w '%{http_code}' -H "Origin: $BASE" -H 'Content-Type: application/json' \
  -d "{\"email\":\"$UNKNOWN\",\"redirectTo\":\"/reset-password\"}" \
  "$BASE/api/auth/request-password-reset")
UBODY=$(cat "$BODY")
ck "an unregistered address gets an error status (got $UCODE) — no fake receipt" \
  "$([ "$UCODE" != "200" ] && echo 0 || echo 1)"
ck "…whose body names the RESET_EMAIL_NOT_SENT code" \
  "$(printf '%s' "$UBODY" | grep -q 'RESET_EMAIL_NOT_SENT' && echo 0 || echo 1)"
ck "…and does not claim a link was sent" \
  "$(printf '%s' "$UBODY" | grep -qiv 'status.*true' && printf '%s' "$UBODY" | grep -qi 'nothing was sent' && echo 0 || echo 1)"
ck "…and no reset mail is written for it" "$([ -z "$(latest_mail "$UNKNOWN")" ] && echo 0 || echo 1)"

sleep 1
RFILE=$(latest_mail "$EMAIL")
RTOKEN=$(token_in "reset-password?token" "$OUTBOX/${RFILE:-/dev/null}")
ck "a reset mail arrived with a token" "$([ -n "$RTOKEN" ] && echo 0 || echo 1)"
ck "…addressed to the account on file" "$(grep -qi "^To:.*$EMAIL" "$OUTBOX/${RFILE:-/dev/null}" 2>/dev/null && echo 0 || echo 1)"
ck "…and does not contain the current password" \
  "$(grep -qF "$P1" "$OUTBOX/${RFILE:-/dev/null}" 2>/dev/null && echo 1 || echo 0)"
# The link legitimately appears three times in the message (button, fallback
# text, plain-text part), so "exactly once" would be a wrong assertion. What
# matters is that the token never escapes a URL: not in the Subject, not in a
# "your code is X" line that a mail forwarder or a screen reader would leak.
MAIL_LINES=$(grep -cF "$RTOKEN" "$OUTBOX/${RFILE:-/dev/null}" 2>/dev/null || true)
URL_LINES=$(grep -F "$RTOKEN" "$OUTBOX/${RFILE:-/dev/null}" 2>/dev/null | grep -c "token=$RTOKEN" || true)
ck "…and the token only ever appears inside a redemption URL ($URL_LINES of $MAIL_LINES lines)" \
  "$([ "${MAIL_LINES:-0}" -ge 1 ] && [ "$MAIL_LINES" = "$URL_LINES" ] && echo 0 || echo 1)"
ck "…never in the Subject line" \
  "$(grep -i '^subject' "$OUTBOX/${RFILE:-/dev/null}" | grep -qF "$RTOKEN" && echo 1 || echo 0)"

BEFORE=$(curl -s -o /dev/null -w '%{http_code}' -b "$A" "$BASE/api/me")
ck "the signed-in session works before the reset (got $BEFORE)" "$([ "$BEFORE" = "200" ] && echo 0 || echo 1)"

PCODE=$(curl -s -o "$BODY" -w '%{http_code}' -H "Origin: $BASE" -H 'Content-Type: application/json' \
  -d "{\"token\":\"$RTOKEN\",\"newPassword\":\"$P2\"}" "$BASE/api/auth/reset-password")
ck "reset-password accepts the token (got $PCODE)" "$([ "$PCODE" = "200" ] && echo 0 || echo 1)"

REUSE=$(curl -s -o /dev/null -w '%{http_code}' -H "Origin: $BASE" -H 'Content-Type: application/json' \
  -d "{\"token\":\"$RTOKEN\",\"newPassword\":\"Third Correct Horse 3!\"}" "$BASE/api/auth/reset-password")
ck "the reset token is single-use (reuse got $REUSE)" "$([ "$REUSE" != "200" ] && echo 0 || echo 1)"

BAD=$(curl -s -o /dev/null -w '%{http_code}' -H "Origin: $BASE" -H 'Content-Type: application/json' \
  -d "{\"token\":\"deadbeef-dead-beef-dead-beefdeadbeef\",\"newPassword\":\"Fourth Try 444!\"}" \
  "$BASE/api/auth/reset-password")
ck "a made-up token is refused (got $BAD)" "$([ "$BAD" != "200" ] && echo 0 || echo 1)"

OLD=$(curl -s -o /dev/null -w '%{http_code}' -H "Origin: $BASE" -H 'Content-Type: application/json' \
  -d "{\"email\":\"$EMAIL\",\"password\":\"$P1\"}" "$BASE/api/auth/sign-in/email")
ck "the OLD password no longer signs in (got $OLD)" "$([ "$OLD" != "200" ] && echo 0 || echo 1)"

CODE2=$(curl -s -o "$BODY" -w '%{http_code}' -D "$HDR" -H "Origin: $BASE" -H 'Content-Type: application/json' \
  -d "{\"email\":\"$EMAIL\",\"password\":\"$P2\"}" "$BASE/api/auth/sign-in/email")
B="$(session_cookie "$HDR")"
ck "the NEW password signs in (got $CODE2)" "$([ "$CODE2" = "200" ] && echo 0 || echo 1)"

AFTER=$(curl -s -o /dev/null -w '%{http_code}' -b "$A" "$BASE/api/me")
ck "the pre-reset session is revoked at the server (got $AFTER, want 401)" \
  "$([ "$AFTER" = "401" ] && echo 0 || echo 1)"
AFTER2=$(curl -s -o /dev/null -w '%{http_code}' -b "$B" "$BASE/api/me")
ck "…while the post-reset session works (got $AFTER2)" "$([ "$AFTER2" = "200" ] && echo 0 || echo 1)"

# ── the limiter is attached to the credential routes ──────────────────────────
section "Credential rate limiting"
# Deliberately last: this trips a limit, and a tripped limit on the credential
# routes would otherwise poison every check above.
codes=""
for i in 1 2 3 4 5 6 7 8 9 10 11; do
  codes="$codes$(curl -s -o "$BODY" -w '%{http_code} ' -H "Origin: $BASE" -H 'Content-Type: application/json' \
    -d "{\"email\":\"$EMAIL\",\"password\":\"Wrong Password $i!\"}" \
    "$BASE/api/auth/sign-in/email")"
done
ck "repeated attempts against one account get 429 (saw: $codes)" \
  "$(printf '%s' "$codes" | grep -q '429' && echo 0 || echo 1)"
ck "…and 429 answers say so in the body, not just the status" \
  "$(grep -qi 'try again\|too many\|rate' "$BODY" && echo 0 || echo 1)"
ck "…and carry a Retry-After the client can honour" \
  "$(curl -s -D - -o /dev/null -H "Origin: $BASE" -H 'Content-Type: application/json' \
     -d "{\"email\":\"$EMAIL\",\"password\":\"Wrong Password 12!\"}" "$BASE/api/auth/sign-in/email" \
     | grep -qi '^retry-after: [0-9]' && echo 0 || echo 1)"
# The correct half of a limiter: a locked account must not be locked out of
# *reading* with an already-valid session.
STILL_OK=$(curl -s -o /dev/null -w '%{http_code}' -b "$B" "$BASE/api/me")
ck "…while an existing session keeps working during the lockout (got $STILL_OK)" \
  "$([ "$STILL_OK" = "200" ] && echo 0 || echo 1)"

# ── sign-out ──────────────────────────────────────────────────────────────────
section "Sign-out"
OUTCODE=$(curl -s -o /dev/null -w '%{http_code}' -D "$HDR" -b "$B" -H "Origin: $BASE" \
  -H 'Content-Type: application/json' -d '{}' "$BASE/api/auth/sign-out")
ck "sign-out returns 200 (got $OUTCODE)" "$([ "$OUTCODE" = "200" ] && echo 0 || echo 1)"
ck "…and tells the browser to drop the cookie" \
  "$(grep -i 'set-cookie' "$HDR" | grep -Eqi 'max-age=0|expires=Thu, 01 Jan 1970|matchat\.session_token=;' && echo 0 || echo 1)"
GONE=$(curl -s -o /dev/null -w '%{http_code}' -b "$B" "$BASE/api/me")
ck "…the token is dead even when replayed by hand (got $GONE)" "$([ "$GONE" = "401" ] && echo 0 || echo 1)"

e2e_summary
