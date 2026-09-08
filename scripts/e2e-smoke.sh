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
