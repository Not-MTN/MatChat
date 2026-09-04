#!/usr/bin/env bash
# End-to-end smoke test against a running demo instance (npm run dev:demo).
# Usage: scripts/e2e-smoke.sh
set -u
BASE="${BASE:-http://localhost:3000}"
PASS=0; FAIL=0
ck() { # ck <label> <cond>
  if [ "$2" = "0" ]; then PASS=$((PASS+1)); else FAIL=$((FAIL+1)); echo "  ✗ $1"; fi
}
section() { echo; echo "── $1 ──"; }

# Fresh auth each run
TOK=$(curl -s -i -H 'Content-Type: application/json' \
  -d '{"email":"demo@matchat.app","password":"demo1234"}' \
  "$BASE/api/auth/sign-in/email" | grep -i '^set-cookie: matchat.session_token' | sed -E 's/^[^=]*=([^;]*).*/\1/')
ck "sign-in sets a session cookie" "$([ -n "$TOK" ] && echo 0 || echo 1)"
C="matchat.session_token=$TOK"

section "Public pages"
for p in login register; do
  code=$(curl -s -o /dev/null -w '%{http_code}' "$BASE/$p")
  ck "/$p returns 200" "$([ "$code" = "200" ] && echo 0 || echo 1)"
done
stale_login=$(curl -s -o /dev/null -w '%{http_code}' \
  -b 'matchat.session_token=stale-preview-cookie' "$BASE/login")
ck "/login does not redirect-loop with a stale cookie" "$([ "$stale_login" = "200" ] && echo 0 || echo 1)"
preview_origin_login=$(curl -s -o /dev/null -w '%{http_code}' -X POST \
  -H 'Content-Type: application/json' \
  -H 'Origin: https://3000-test.e2b.app' \
  -d '{"email":"demo@matchat.app","password":"demo1234"}' \
  "$BASE/api/auth/sign-in/email")
ck "preview origin sign-in is accepted" "$([ "$preview_origin_login" = "200" ] && echo 0 || echo 1)"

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

echo
echo "PASS=$PASS FAIL=$FAIL"
[ "$FAIL" = "0" ]
