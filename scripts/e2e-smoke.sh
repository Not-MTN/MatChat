#!/usr/bin/env bash
# End-to-end smoke test against a running demo instance (npm run dev:demo).
# Usage: scripts/e2e-smoke.sh
set -u
BASE="${BASE:-http://localhost:3000}"
. "$(dirname "$0")/e2e-lib.sh"

# Fresh auth each run. signin() aborts the run if no session cookie comes back —
# see e2e-lib.sh for why the cookie is carried as a literal string.
signin "demo@matchat.app" "demo1234"
C="$SESSION"
ck "sign-in sets a session cookie" 0

section "Public pages"
for p in login register; do
  code=$(curl -s -o /dev/null -w '%{http_code}' "$BASE/$p")
  ck "/$p returns 200" "$([ "$code" = "200" ] && echo 0 || echo 1)"
done

section "Response security headers"
for path in /login /api/health; do
  headers=$(curl -s -D - -o /dev/null "$BASE$path" | tr -d '\r')
  ck "$path prevents MIME sniffing" "$(printf '%s\n' "$headers" | grep -qi '^x-content-type-options: nosniff$' && echo 0 || echo 1)"
  ck "$path limits cross-origin referrers" "$(printf '%s\n' "$headers" | grep -qi '^referrer-policy: strict-origin-when-cross-origin$' && echo 0 || echo 1)"
  ck "$path does not advertise Next.js" "$(printf '%s\n' "$headers" | grep -qi '^x-powered-by:' && echo 1 || echo 0)"
done

section "Login: the preview origin, and a session that has ended"
# The preview serves the app from a per-session host, https://<port>-<id>.e2b.app,
# and that host is the Origin the browser sends with the sign-in POST. It was
# missing from trustedOrigins while next.config.ts already allowed its assets, so
# the page rendered, the form filled in, and every submit came back 403 "Invalid
# origin". Every other script here signs in as 127.0.0.1, which was on the list —
# which is exactly why the suites stayed green while the preview was unusable.
# This is the check that notices.
#
# The preview host is a DEVELOPMENT-only trust (lib/dev-origins.ts): a real deploy
# trusts its own origin from BETTER_AUTH_URL, and wildcarding *.e2b.app there
# would be a CSRF hole. So the assertion has to know which build it is talking to.
# Ask the page itself — the shell CSP says it plainly: the development variant
# carries 'unsafe-eval' for React's dev stacks, the production one does not
# (lib/csp.ts). A skipped check prints its reason rather than passing quietly.
CSP=$(curl -s -D - -o /dev/null "$BASE/login" | tr -d '\r' | grep -i '^content-security-policy:' || true)
case "$CSP" in
*unsafe-eval*) DEV_SHELL=1 ;;
*) DEV_SHELL=0 ;;
esac
if [ "$DEV_SHELL" = "1" ]; then
  # A different account from the one `signin` used above: attempts are metered
  # per account (8 per 10 minutes, lib/rate-limit.ts) and several suites sign in
  # as the demo user, so this check must not be the thing that trips its limiter.
  # One request carries both the status and the body; this directory keeps no
  # temp files.
  PV=$(curl -s -w '\n%{http_code}' -H 'Origin: https://3000-abcdefghijklmnop.e2b.app' \
    -H 'Content-Type: application/json' \
    -d '{"email":"mira@example.com","password":"demo1234"}' "$BASE/api/auth/sign-in/email")
  PV_CODE="${PV##*$'\n'}"
  PV_BODY="${PV%$'\n'*}"
  ck "a sign-in from the preview host is accepted (got $PV_CODE)" "$([ "$PV_CODE" = "200" ] && echo 0 || echo 1)"
  ck "…and answers with a session, not an error" "$(printf '%s' "$PV_BODY" | grep -q '"token"' && echo 0 || echo 1)"
else
  echo "  (production shell — the preview host is a development-only trust; that half is not asserted)"
fi
# The product's own case — the one the preview check above cannot see. A real
# deployment answers on an address that may appear in no environment variable at
# all (a custom domain added in front of the app, a renamed project, a friend's
# tunnel). trustedOrigins was built purely from configuration, so such an address
# rendered every page and refused every credential POST with 403 "Invalid
# origin": the login form filled in, the button spun, nothing happened. A request
# whose Origin is the host it was addressed to is same-origin by definition —
# true in any build — so this one is asserted in both shells, unlike the preview
# host above.
PRODADDR=$(curl -s -w '\n%{http_code}' -H 'Host: chat.product.example' \
  -H 'Origin: https://chat.product.example' -H 'Content-Type: application/json' \
  -d '{"email":"kenji@example.com","password":"demo1234"}' "$BASE/api/auth/sign-in/email")
PRODADDR_CODE="${PRODADDR##*$'\n'}"
PRODADDR_BODY="${PRODADDR%$'\n'*}"
ck "sign-in works from an address the deployment was never told about (got $PRODADDR_CODE)" \
  "$([ "$PRODADDR_CODE" = "200" ] && echo 0 || echo 1)"
ck "…and answers with a session, not an error" \
  "$(printf '%s' "$PRODADDR_BODY" | grep -q '"token"' && echo 0 || echo 1)"

# …and the same address can create a brand-new account (the second half of the
# report: sign-up was impossible everywhere, including on addresses that were
# configured, because the same origin check guards it).
NEWCOMER="smoke$(date +%s)$$"
SIGNUP=$(curl -s -w '\n%{http_code}' -H 'Host: chat.product.example' \
  -H 'Origin: https://chat.product.example' -H 'Content-Type: application/json' \
  -d "{\"email\":\"$NEWCOMER@example.com\",\"password\":\"Correct-Horse-9!\",\"name\":\"$NEWCOMER\",\"username\":\"$NEWCOMER\"}" \
  "$BASE/api/auth/sign-up/email")
SIGNUP_CODE="${SIGNUP##*$'\n'}"
SIGNUP_BODY="${SIGNUP%$'\n'*}"
ck "a brand-new account can be created (got $SIGNUP_CODE)" "$([ "$SIGNUP_CODE" = "200" ] && echo 0 || echo 1)"
ck "…and it comes back signed in" "$(printf '%s' "$SIGNUP_BODY" | grep -q '"token"' && echo 0 || echo 1)"

STRANGER=$(curl -s -o /dev/null -w '%{http_code}' -H 'Origin: https://evil.example' \
  -H 'Content-Type: application/json' \
  -d '{"email":"mira@example.com","password":"demo1234"}' "$BASE/api/auth/sign-in/email")
ck "a stranger's origin is still refused (got $STRANGER)" "$([ "$STRANGER" = "403" ] && echo 0 || echo 1)"

# A cookie the server no longer recognises is the ordinary end of a session:
# expired, revoked from another device, or signed with a key that died with the
# previous process (every `npm run dev:demo` restart — see lib/secrets.ts).
# proxy.ts bounces anyone carrying a session cookie off /login and the app shell
# bounces / back to /login when that cookie does not validate, so the two used to
# hand the browser back and forth until ERR_TOO_MANY_REDIRECTS — the login form
# being the one page nobody could reach. One redirect must now be the whole
# story, and the page must say what happened.
DEAD="matchat.session_token=deadbeef.deadsignature"
DEAD_PAGE=$(curl -s -L --max-redirs 5 -w '\n%{http_code}' -b "$DEAD" "$BASE/")
DEAD_CODE="${DEAD_PAGE##*$'\n'}"
ck "a dead session cookie still reaches the login page (got $DEAD_CODE)" "$([ "$DEAD_CODE" = "200" ] && echo 0 || echo 1)"
ck "…and the page explains that the session ended" "$(printf '%s' "$DEAD_PAGE" | grep -q 'Your session has ended' && echo 0 || echo 1)"
DEAD_DEST=$(curl -s -o /dev/null -w '%{url_effective}' -L --max-redirs 5 -b "$DEAD" "$BASE/invite/abc123")
ck "…and a deep link keeps its destination ($DEAD_DEST)" \
  "$(printf '%s' "$DEAD_DEST" | grep -q 'redirect=%2Finvite%2Fabc123' && echo 0 || echo 1)"

# A visitor with NO cookie has no session that could have ended. The app shell
# sends everyone it does not recognise through the expiry route, which cannot
# tell "never signed in" from "signed out a moment ago" by the session alone —
# so every first visit to "/" used to open on "Your session has ended — sign in
# again". The notice is for a cookie that died, and only for that.
FRESH=$(curl -s -L --max-redirs 5 -w '\n%{url_effective}' "$BASE/")
FRESH_URL="${FRESH##*$'\n'}"
ck "a first-time visitor lands on the plain login form ($FRESH_URL)" \
  "$(printf '%s' "$FRESH_URL" | grep -Eq '/login$' && echo 0 || echo 1)"
ck "…and is not told that a session ended" \
  "$(printf '%s' "$FRESH" | grep -q 'Your session has ended' && echo 1 || echo 0)"

# Behind a reverse proxy, a container or a tunnelled preview, the origin a Route
# Handler sees is the address the server is LISTENING on. The expiry route used
# to build an absolute Location from it, so "your session ended" sent the
# browser to https://0.0.0.0:3000/login — a connection error with no way back,
# on exactly the deployments that sit behind a proxy. A relative Location is
# resolved by the browser against the address it actually used.
PROXIED_LOC=$(curl -s -o /dev/null -D - -H 'Host: chat.product.example' -H 'X-Forwarded-Proto: https' \
  -b "$DEAD" "$BASE/api/session/expire?redirect=%2Finvite%2Fabc123" | tr -d '\r' \
  | awk 'tolower($1) == "location:" { print $2 }')
ck "the expiry redirect is relative, so it survives a reverse proxy ($PROXIED_LOC)" \
  "$([ "$PROXIED_LOC" = "/login?stale=1&redirect=%2Finvite%2Fabc123" ] && echo 0 || echo 1)"

# The same dead cookie arriving at the SIGN-UP page — the bug report this section
# grew a second half for. proxy.ts can only see that a cookie exists, so it sent
# the visitor to "/"; the app shell rejected the session there and sent them to
# /login?stale=1; and the login page's own "Create one" link went back to
# /register, where the whole round trip started again. Nobody could open the
# sign-up form for as long as the dead cookie lived in the jar, so the message
# "Your session has ended — sign in again" was the last thing a person saw while
# trying to create their FIRST account. Two hops must now be the whole story and
# the second one must be the form.
DEAD_REG=$(curl -s -L --max-redirs 5 -w '\n%{http_code}' -b "$DEAD" "$BASE/register")
DEAD_REG_CODE="${DEAD_REG##*$'\n'}"
ck "/register opens with a dead session cookie (got $DEAD_REG_CODE)" "$([ "$DEAD_REG_CODE" = "200" ] && echo 0 || echo 1)"
ck "…and it is the sign-up form, not the login page" \
  "$(printf '%s' "$DEAD_REG" | grep -q 'Create your account' && echo 0 || echo 1)"

# …and the reason it stays open: the dead cookie is deleted, so the next request
# is an ordinary anonymous one. A real cookie jar is the only honest way to
# assert this — a literal `-b name=value` is resent on every hop no matter what
# the server says, which is how a deletion that never happened could look green.
JAR="$(mktemp)"
JAR_HOST=$(printf '%s' "$BASE" | sed -E 's#^[a-zA-Z]+://##; s#[:/].*$##')
printf '# Netscape HTTP Cookie File\n%s\tFALSE\t/\tFALSE\t0\tmatchat.session_token\tdeadbeef.deadsignature\n' "$JAR_HOST" > "$JAR"
curl -s -o /dev/null -b "$JAR" -c "$JAR" "$BASE/api/session/expire?redirect=%2Fregister"
# `grep -c` exits 1 when it counts zero, so the count is captured once and on its
# own line — `|| echo 1` inline would append a second line and the comparison
# would fail on a jar that was in fact emptied.
JAR_LEFT=$(grep -vc '^#\|^$' "$JAR" || true)
ck "…and the dead cookie is cleared from the browser ($JAR_LEFT left)" \
  "$([ "$JAR_LEFT" = "0" ] && echo 0 || echo 1)"
rm -f "$JAR"

# Production names the cookie differently (lib/auth.ts sets useSecureCookies
# from NODE_ENV), and a browser REJECTS a Set-Cookie for a `__Secure-` name that
# omits the Secure attribute — so a deletion that works in development and
# silently fails in production is the exact shape of bug this route exists to
# avoid. The attribute is asserted, not assumed.
SEC_DEL=$(curl -s -o /dev/null -D - -b "__Secure-matchat.session_token=deadbeef.dead" \
  "$BASE/api/session/expire?redirect=%2Fregister" | tr -d '\r')
ck "a production __Secure- cookie is deleted with the Secure attribute" \
  "$(printf '%s' "$SEC_DEL" | grep -i '^set-cookie:' | grep -Eqi '__Secure-matchat\.session_token=;.*Secure' && echo 0 || echo 1)"

# The other half of the contract: this route is NOT a logout endpoint. A session
# that still validates must survive the trip untouched — otherwise a database
# blip, or anyone who can send a victim a link, becomes a forced sign-out.
EXPIRE_HDR=$(curl -s -o /dev/null -D - -b "$C" "$BASE/api/session/expire?redirect=/settings" | tr -d '\r')
ck "a live session survives the expiry route (no cookie rewritten)" \
  "$(printf '%s' "$EXPIRE_HDR" | grep -qi '^set-cookie:' && echo 1 || echo 0)"
ck "…and is sent on to the page it asked for" \
  "$(printf '%s' "$EXPIRE_HDR" | grep -Eqi '^location: .*/settings' && echo 0 || echo 1)"
ck "…while an attacker's destination is refused" \
  "$(curl -s -o /dev/null -w '%{redirect_url}' "$BASE/api/session/expire?redirect=https://evil.example/x" \
     | grep -q 'evil.example' && echo 1 || echo 0)"

section "Profile / me"
ME=$(curl -s -b "$C" "$BASE/api/me")
ck "/api/me returns demo user" "$(echo "$ME" | grep -q '"username":"demo"' && echo 0 || echo 1)"
ck "bio present on /api/me" "$(echo "$ME" | grep -q 'bio' && echo 0 || echo 1)"

PATCHED=$(curl -s -X PATCH -b "$C" -H 'Content-Type: application/json' \
  -d '{"displayName":"Demo User ✨","bio":"Polished demo bio"}' "$BASE/api/me")
ck "PATCH /api/me updates displayName" "$(echo "$PATCHED" | grep -q 'Demo User ✨' && echo 0 || echo 1)"
ck "PATCH /api/me updates bio" "$(echo "$PATCHED" | grep -q 'Polished demo bio' && echo 0 || echo 1)"

section "Chats + messages"
CHATS=$(curl -s -b "$C" "$BASE/api/chats")
N=$(echo "$CHATS" | node -e 'let s="";process.stdin.on("data",d=>s+=d).on("end",()=>{try{console.log(JSON.parse(s).length)}catch{console.log("err")}})')
ck "/api/chats returns seeded chats (got $N)" "$([ "${N:-0}" -ge 4 ] && echo 0 || echo 1)"

# Grab the most recently-active chat (mira) and its peer id
MIRA=$(echo "$CHATS" | node -e 'let s="";process.stdin.on("data",d=>s+=d).on("end",()=>{const a=JSON.parse(s);const m=a.find(x=>x.peer&&x.peer.username==="mira");console.log((m&&m.peer)?m.peer.id:"")})')
CHAT=$(echo "$CHATS" | node -e 'let s="";process.stdin.on("data",d=>s+=d).on("end",()=>{const a=JSON.parse(s);const m=a.find(x=>x.peer&&x.peer.username==="mira");console.log(m?m.id:"")})')
ck "chat has a mira peer" "$([ -n "$MIRA" ] && echo 0 || echo 1)"
ck "chat list resolves peer bios" "$(echo "$CHATS" | grep -q 'Product designer' && echo 0 || echo 1)"

PROF=$(curl -s -b "$C" "$BASE/api/users/$MIRA")
ck "/api/users/[id] returns public profile" "$(echo "$PROF" | grep -q '"username":"mira"' && echo 0 || echo 1)"
ck "profile not flagged as self" "$(echo "$PROF" | grep -q '"isSelf":false' && echo 0 || echo 1)"

MSG=$(curl -s -b "$C" "$BASE/api/messages?chatId=$CHAT")
ck "thread loads messages" "$(echo "$MSG" | grep -q 'new app design' && echo 0 || echo 1)"

section "Send + receive round-trip"
MSG_TXT="e2e round trip $RANDOM"
SENT=$(curl -s -b "$C" -H 'Content-Type: application/json' \
  -d "{\"chatId\":\"$CHAT\",\"content\":\"$MSG_TXT\"}" "$BASE/api/messages")
SID=$(echo "$SENT" | node -e 'let s="";process.stdin.on("data",d=>s+=d).on("end",()=>{try{console.log(JSON.parse(s).id)}catch{console.log("")}})')
ck "message POST returns an id" "$([ -n "$SID" ] && echo 0 || echo 1)"

# poll for it via cursor
AFTER=$(echo "$MSG" | node -e 'let s="";process.stdin.on("data",d=>s+=d).on("end",()=>{const a=JSON.parse(s);const l=a[a.length-1];console.log(l?l.createdAt:"")})')
AID=$(echo "$MSG" | node -e 'let s="";process.stdin.on("data",d=>s+=d).on("end",()=>{const a=JSON.parse(s);const l=a[a.length-1];console.log(l?l.id:"")})')
ENCAFTER=$(node -e "console.log(encodeURIComponent('$AFTER'))")
POLL=$(curl -s -b "$C" "$BASE/api/messages?chatId=$CHAT&after=$ENCAFTER&afterId=$AID")
ck "cursor poll returns the new message" "$(echo "$POLL" | grep -q "$MSG_TXT" && echo 0 || echo 1)"

section "Idempotent send (a retry must not become two messages)"
# "the POST failed" is not evidence that the message was not sent: on a flaky
# connection the request usually lands and the RESPONSE dies. The composer's retry
# therefore carries a key, and the server returns the message that already exists
# instead of inserting a copy that everyone else in the chat would have to read.
IDEM_KEY=$(node -e 'console.log(crypto.randomUUID())')
IDEM_TXT="e2e idempotent $RANDOM"
D1=$(curl -s -b "$C" -H 'Content-Type: application/json' -o /dev/null -w '%{http_code}' \
  -d "{\"chatId\":\"$CHAT\",\"content\":\"$IDEM_TXT\",\"clientKey\":\"$IDEM_KEY\"}" "$BASE/api/messages")
ck "the first send CREATES (201), got $D1" "$([ "$D1" = "201" ] && echo 0 || echo 1)"

HDRF="${TMPDIR:-/tmp}/matchat-e2e-headers.$$"
REPLAY=$(curl -s -D "$HDRF" -b "$C" -H 'Content-Type: application/json' \
  -d "{\"chatId\":\"$CHAT\",\"content\":\"$IDEM_TXT\",\"clientKey\":\"$IDEM_KEY\"}" "$BASE/api/messages")
RID=$(echo "$REPLAY" | node -e 'let s="";process.stdin.on("data",d=>s+=d).on("end",()=>{try{console.log(JSON.parse(s).id)}catch{console.log("")}})')
ck "the retry is answered with the SAME message id" "$([ -n "$RID" ] && echo 0 || echo 1)"
# Exact text match, not a prefix: an earlier run against the same server inserted
# its own "e2e idempotent …" row, and a prefix match would answer with THAT id and
# make this check fail for a reason that has nothing to do with the product.
FIRST_ID=$(curl -s -b "$C" "$BASE/api/messages?chatId=$CHAT" | node -e '
let s="";process.stdin.on("data",d=>s+=d).on("end",()=>{
  try { const a=JSON.parse(s); const hit=a.filter((m)=>m.content==="'"$IDEM_TXT"'"); console.log(hit.length?hit[0].id:""); }
  catch { console.log(""); }
})')
ck "…which is the id the first send created" "$([ "$RID" = "$FIRST_ID" ] && echo 0 || echo 1)"
ck "…and it is labelled as a replay, so a client can tell" "$(grep -qi 'x-matchat-replay: *1' "$HDRF" && echo 0 || echo 1)"
# 200 vs 201 is the whole story of the difference: nothing was created here.
ck "…and answers 200, not another 201" "$(head -1 "$HDRF" | grep -q ' 200' && echo 0 || echo 1)"
rm -f "$HDRF"

AFTER_TXT=$IDEM_TXT
THREAD=$(curl -s -b "$C" "$BASE/api/messages?chatId=$CHAT")
COUNT=$(echo "$THREAD" | node -e '
let s="";process.stdin.on("data",d=>s+=d).on("end",()=>{
  try { const a=JSON.parse(s); console.log(a.filter((m)=>m.content==="'"$AFTER_TXT"'").length); }
  catch { console.log("err"); }
})')
ck "the thread holds exactly one copy of it (got $COUNT)" "$([ "$COUNT" = "1" ] && echo 0 || echo 1)"

# Same text, different attempt = a different message. Dedupe is by key, never by
# content, or "thanks" sent twice would vanish.
REKEY=$(node -e 'console.log(crypto.randomUUID())')
curl -s -b "$C" -H 'Content-Type: application/json' -o /dev/null \
  -d "{\"chatId\":\"$CHAT\",\"content\":\"$IDEM_TXT\",\"clientKey\":\"$REKEY\"}" "$BASE/api/messages"
COUNT2=$(curl -s -b "$C" "$BASE/api/messages?chatId=$CHAT" | node -e '
let s="";process.stdin.on("data",d=>s+=d).on("end",()=>{
  try { const a=JSON.parse(s); console.log(a.filter((m)=>m.content==="'"$AFTER_TXT"'" && m.clientKey==="'"$REKEY"'").length); }
  catch { console.log("err"); }
})')
ck "…while the same text under a new key IS a second message (got $COUNT2)" "$([ "$COUNT2" = "1" ] && echo 0 || echo 1)"

BAD=$(curl -s -o /dev/null -w '%{http_code}' -b "$C" -H 'Content-Type: application/json' \
  -d "{\"chatId\":\"$CHAT\",\"content\":\"x\",\"clientKey\":\"not-a-uuid\"}" "$BASE/api/messages")
ck "a malformed idempotency key is a 400, not a 500 (got $BAD)" "$([ "$BAD" = "400" ] && echo 0 || echo 1)"

section "Search"
SRCH=$(curl -s -b "$C" "$BASE/api/users/search?q=lina")
ck "search finds lina with bio" "$(echo "$SRCH" | grep -q 'Music lover' && echo 0 || echo 1)"
self=$(curl -s -b "$C" "$BASE/api/users/search?q=demo")
ck "self excluded from search" "$(echo "$self" | grep -q '"username":"demo"' && echo 1 || echo 0)"

section "Authorization"
A1=$(curl -s -o /dev/null -w '%{http_code}' "$BASE/api/chats")
ck "anonymous /api/chats is 401 (got $A1)" "$([ "$A1" = "401" ] && echo 0 || echo 1)"
A2=$(curl -s -o /dev/null -w '%{http_code}' "$BASE/")
ck "anonymous app / is redirected (got $A2)" "$(echo "$A2" | grep -qE '307|302' && echo 0 || echo 1)"

section "Links"
# Link previews are the one place the server fetches a user-supplied URL, so the
# HTTP layer is where "the guard is actually attached to the route" gets proven.
ANON=$(curl -s -o /dev/null -w '%{http_code}' -X POST -H 'Content-Type: application/json' \
  -d '{"urls":["http://127.0.0.1:9/x"]}' "$BASE/api/links/preview")
ck "an anonymous preview request is 401 (got $ANON)" "$([ "$ANON" = "401" ] && echo 0 || echo 1)"

BLOCKED=$(curl -s -b "$C" -H 'Content-Type: application/json' \
  -d '{"urls":["http://127.0.0.1:9/latest/meta-data/","javascript:alert(1)"]}' "$BASE/api/links/preview")
ck "an internal target is refused by outcome code, not by an error" \
  "$(echo "$BLOCKED" | grep -q '"outcome":"blocked"' && echo 0 || echo 1)"
# Strip the caller's own URL before grepping. Echoing it back is required (the
# client matches a preview to the link it asked about) and discloses nothing; what
# must never appear is any vocabulary ABOUT the failure — the difference between
# "refused by policy" and "connection refused" is a map of the inside network.
LEAN=$(echo "$BLOCKED" | node -e 'let s="";process.stdin.on("data",d=>s+=d).on("end",()=>{const j=JSON.parse(s);for(const p of j.previews||[]){delete p.requested;delete p.url;}process.stdout.write(JSON.stringify(j))})')
ck "…and the refusal says nothing about why" \
  "$(echo "$LEAN" | grep -Eqi 'refus|private|metadata|resolver|ECONN|denied|reason|detail' && echo 1 || echo 0)"
ck "…a blocked entry is the outcome code and nothing else" \
  "$(echo "$LEAN" | node -e 'let s="";process.stdin.on("data",d=>s+=d).on("end",()=>{const j=JSON.parse(s);process.stdout.write(j.previews.every(p=>Object.keys(p).join()==="outcome")?"0":"1")})')"
ck "…and no preview content is returned for it" \
  "$(echo "$BLOCKED" | grep -q '"title"' && echo 1 || echo 0)"

IMG=$(curl -s -o /dev/null -w '%{http_code}' -b "$C" "$BASE/api/links/image?url=file%3A%2F%2F%2Fetc%2Fpasswd")
ck "the image proxy will not read the filesystem (got $IMG)" "$([ "$IMG" = "404" ] && echo 0 || echo 1)"
IMG2=$(curl -s -o /dev/null -w '%{http_code}' -b "$C" "$BASE/api/links/image?url=http%3A%2F%2F169.254.169.254%2Flatest%2Fmeta-data%2F")
ck "…nor the metadata endpoint (got $IMG2)" "$([ "$IMG2" = "404" ] && echo 0 || echo 1)"
IMG3=$(curl -s -o /dev/null -w '%{http_code}' "$BASE/api/links/image?url=https%3A%2F%2Fexample.com%2Fa.png")
ck "…and it needs a session before it proxies anything (got $IMG3)" "$([ "$IMG3" = "401" ] && echo 0 || echo 1)"

# The proxied-image path must be our own, so a preview cannot be a tracking pixel.
ck "the app never hands a third-party image URL to the browser" \
  "$(curl -s -b "$C" -H 'Content-Type: application/json' -d '{"urls":["https://example.com/"]}' "$BASE/api/links/preview" | grep -Eq '"imageUrl":"https?://' && echo 1 || echo 0)"

section "Scheduled maintenance"
# The cron endpoint is a machine endpoint: no session, a shared bearer secret.
NOKEY=$(curl -s -o /dev/null -w '%{http_code}' "$BASE/api/cron/cleanup")
ck "the cleanup endpoint refuses an unauthenticated call (got $NOKEY)" "$([ "$NOKEY" = "401" ] || [ "$NOKEY" = "503" ] && echo 0 || echo 1)"
if [ -n "${CRON_SECRET:-}" ]; then
  OKRES=$(curl -s -H "Authorization: Bearer $CRON_SECRET" "$BASE/api/cron/cleanup")
  ck "…and runs with the bearer secret" "$(echo "$OKRES" | grep -q '"outcome"' && echo 0 || echo 1)"
  ck "…reporting sweep counters, not rows" "$(echo "$OKRES" | grep -Eq '"(attachments|messages|users)\":' && echo 1 || echo 0)"
  BAD=$(curl -s -o /dev/null -w '%{http_code}' -H "Authorization: Bearer wrong-secret" "$BASE/api/cron/cleanup")
  ck "a wrong secret is 401 (got $BAD)" "$([ "$BAD" = "401" ] && echo 0 || echo 1)"
  # A second immediate call must not be blocked by the lease of the first (it
  # finished), which is what makes the job safe to re-run by hand.
  AGAIN=$(curl -s -H "Authorization: Bearer $CRON_SECRET" "$BASE/api/cron/cleanup")
  ck "re-running it is safe (idempotent)" "$(echo "$AGAIN" | grep -q '"outcome":"ran"' && echo 0 || echo 1)"
else
  echo "  (CRON_SECRET not set — skipping the authenticated half)"
fi

e2e_summary
