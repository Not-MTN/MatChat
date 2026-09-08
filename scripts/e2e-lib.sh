#!/usr/bin/env bash
# Shared helpers for the HTTP end-to-end scripts (e2e-smoke, e2e-uploads,
# e2e-recovery). Source this file; it defines no test cases of its own.
#
# ── WHY THE SESSION COOKIE IS PRESSED ONTO THE WIRE BY HAND ───────────────────
# curl's cookie jar is the obvious way to carry a session, and it is also a way
# for these scripts to pass while testing nothing. The session cookie is
# `Secure` in any production build (lib/auth.ts sets useSecureCookies from
# NODE_ENV), and a jar will not send a Secure cookie over `http://127.0.0.1`,
# which is exactly how CI reaches the server. Every request would then go out
# unauthenticated, and a test that only checks "the response is a JSON error"
# would still be green.
#
# So the cookie is extracted from the response headers and passed back as a
# literal `-b name=value` string, which curl sends regardless of scheme. It also
# makes each script's assertions state exactly which identity they were sent
# under, instead of hiding that in a temp file.
#
# The name is not hardcoded: it is taken from the server's own Set-Cookie, so the
# same script works against a development server (`matchat.session_token`) and a
# production one (`__Secure-matchat.session_token`).

# session_cookie <header-dump>  →  "name=value" of the session cookie, or empty.
session_cookie() {
  local src="$1"
  # Accept either a header dump (path) or the headers themselves, so a caller
  # that used `curl -D "$HDR"` cannot accidentally pass the filename and then
  # silently run every later request unauthenticated.
  if [ -f "$src" ]; then src=$(cat "$src"); fi
  printf '%s\n' "$src" \
    | tr -d '\r' \
    | sed -nE 's/^[Ss]et-[Cc]ookie:[[:space:]]*([^;=]*matchat\.session_token)=([^;]*).*/\1=\2/p' \
    | head -1 \
    | sed -E 's/=$//'
}

# ck <label> <condition-exit-code>  — 0 means pass, anything else fails loudly.
E2E_PASS=0
E2E_FAIL=0
ck() {
  if [ "$2" = "0" ]; then
    E2E_PASS=$((E2E_PASS + 1))
  else
    E2E_FAIL=$((E2E_FAIL + 1))
    echo "  ✗ $1"
  fi
}

section() {
  echo
  echo "── $1 ──"
}

e2e_summary() {
  echo
  echo "PASS=$E2E_PASS FAIL=$E2E_FAIL"
  [ "$E2E_FAIL" = "0" ]
}

# Sign in against $BASE and set SESSION to a cookie string usable with `-b`.
# Fails the run immediately if no session cookie comes back, because every later
# assertion would otherwise be testing the anonymous path.
signin() {
  local email="$1" password="$2" headers
  headers=$(curl -s -D - -o /dev/null -H "Origin: $BASE" -H 'Content-Type: application/json' \
    -d "{\"email\":\"$email\",\"password\":\"$password\"}" "$BASE/api/auth/sign-in/email")
  SESSION=$(session_cookie "$headers")
  if [ -z "$SESSION" ]; then
    echo "FATAL: sign-in for $email returned no session cookie; refusing to run the rest." >&2
    printf '%s\n' "$headers" | grep -i '^HTTP/\|x-' | sed 's/^/    /' >&2
    exit 2
  fi
}
