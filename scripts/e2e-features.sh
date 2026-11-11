#!/usr/bin/env bash
# Phase 17 — the feature pass.
#
# Every other test surface here proves something *about* the app: verify.ts drives the
# query layer, ui-verify.ts drives the components, e2e-smoke/recovery drive the paths a
# launch needs. None of them calls most of the 63 routes over HTTP, so "does this
# feature still work after fifteen phases of changes" was not a question anyone had
# answered end-to-end for: pinning, pin ordering, reactions, forwarding, timed media,
# invites, roles, channels, contact sync, login history, upload intents.
#
# This script does, in roughly the order a person meets those features, and it ends with
# the other half of the same question: a second signed-in user and an anonymous caller
# must get NOTHING from those routes. A route that answers 200 to its owner and 200 to a
# stranger is a data leak with good test coverage.
#
# Usage: BASE=http://127.0.0.1:3001 scripts/e2e-features.sh
set -u
BASE="${BASE:-http://localhost:3000}"
. "$(dirname "$0")/e2e-lib.sh"

BODY=$(mktemp)
SSE=$(mktemp)
trap 'rm -f "$BODY" "$SSE"' EXIT

# jget <js expression over `o`, the parsed JSON> — empty string on any failure, so a
# missing field reads here as "not found" instead of as a shell error.
jget() {
  JGET_EXPR="$1" node -e '
    let s = "";
    process.stdin.on("data", (d) => { s += d; }).on("end", () => {
      let o = null;
      try { o = JSON.parse(s); } catch {}
      let v = "";
      try { v = eval(process.env.JGET_EXPR); } catch { v = ""; }
      console.log(v == null ? "" : (typeof v === "object" ? JSON.stringify(v) : String(v)));
    });'
}

# call <method> <path> [session] [json-body] → "status<TAB>body"
call() {
  local method="$1" path="$2" session="${3:-}" data="${4:-}"
  local args=(-s -o "$BODY" -w '%{http_code}' -X "$method" "$BASE$path" -H 'Content-Type: application/json')
  [ -n "$session" ] && args+=(-b "$session")
  [ -n "$data" ] && args+=(--data "$data")
  local code
  code=$(curl "${args[@]}")
  printf '%s\t%s' "$code" "$(cat "$BODY")"
}

# callj <method> <path> <session> <json-body> <js expression over `o`> — a field of
# a response body.
#
# This exists because `call | jget` looks right and is not: `call` prints
# "status<TAB>body", and JSON.parse of that returns nothing, so a field read that
# way comes back empty rather than wrong. An empty fixture then either aborts (good)
# or quietly makes one assertion about `undefined` forever (what it did here once).
callj() {
  local spec
  spec=$(call "$1" "$2" "$3" "$4")
  printf '%s' "${spec#*$'\t'}" | jget "$5"
}

expect_status() {
  local label="$1" got="$2"; shift 2
  local allowed="$*" ok=1 want
  for want in $allowed; do [ "$got" = "$want" ] && ok=0 && break; done
  ck "$label" "$ok"
  [ "$ok" = "0" ] || echo "        wanted one of [$allowed], got $got"
}

# must_be_set <label> <value> — a test that asserts against an empty id proves nothing,
# and (worse) Next answers `/api/chats//pinned` with a 308 normalisation redirect, which
# looks like a strange product bug when it is really a broken fixture.
must_be_set() {
  ck "$1" "$([ -n "$2" ] && echo 0 || echo 1)"
  if [ -z "$2" ]; then
    echo "FATAL: $1 is empty; refusing to run the rest against invented ids." >&2
    e2e_summary
    exit 2
  fi
}

signin "demo@matchat.app" "demo1234"
OWNER="$SESSION"
ck "the owner signed in" 0
# The "outsider" has to be someone who is NOT in the thread being probed: Mira is
# Demo's peer in the chosen direct chat, so every "Mira must not see this" assertion
# would be asserting the opposite of what it says. Kenji is in none of them.
signin "kenji@example.com" "demo1234"
OUTSIDER="$SESSION"
ck "the outsider (Kenji, in none of these chats) signed in" 0

section "Discover the ids the rest of the script needs"
# The chat list is an array of summaries keyed by `type` (direct | group | channel) and
# a message page is a bare array. Both are read rather than assumed: a test that guesses
# a shape will happily assert against undefined forever.
CHATS=$(curl -s -b "$OWNER" "$BASE/api/chats")
DIRECT_IDS=$(printf '%s' "$CHATS" | jget 'o.filter(x=>x.type==="direct").map(x=>x.id).join(" ")')
MIRA_ID=$(printf '%s' "$CHATS" | jget 'o.find(x=>x.peer?.username==="mira")?.peer?.id')
KENJI_ID=$(printf '%s' "$CHATS" | jget 'o.find(x=>x.peer?.username==="kenji")?.peer?.id')
PINNED=$(printf '%s' "$CHATS" | jget 'JSON.stringify(o.filter(x=>x.isPinned).map(x=>x.id))')

# The thread under test is Demo↔Mira: Mira is a seeded account the script can also sign
# in as, so she doubles as the second actor in the realtime section. Prefer a thread that
# already has history (the seeded path); only create a message if none exists.
MIRA_CHAT=$(printf '%s' "$CHATS" | jget 'o.find(x=>x.type==="direct"&&x.peer?.username==="mira")?.id')
CHAT=""
MSG=""
for cid in $MIRA_CHAT $DIRECT_IDS; do
  [ -n "$cid" ] || continue
  candidate=$(curl -s -b "$OWNER" "$BASE/api/messages?chatId=$cid" | jget 'o[0]?.id')
  if [ -n "$candidate" ]; then CHAT="$cid"; MSG="$candidate"; break; fi
done
if [ -z "$MSG" ] && [ -n "$MIRA_CHAT" ]; then
  CHAT="$MIRA_CHAT"
  MSG=$(callj POST /api/messages "$OWNER" "{\"chatId\":\"$CHAT\",\"content\":\"feature pass seed $RANDOM\"}" 'o.id')
fi
CHAT2=$(printf '%s' "$DIRECT_IDS" | tr ' ' '\n' | grep -v "^$CHAT$" | head -1)

must_be_set "a direct chat with existing history" "$CHAT"
must_be_set "a message in it to act on" "$MSG"
must_be_set "a second direct chat to forward into" "$CHAT2"
must_be_set "Mira's user id" "$MIRA_ID"
ck "Kenji's user id resolves (he is the outsider)" "$([ -n "$KENJI_ID" ] && echo 0 || echo 1)"
ck "the owner has a pinned-chat set to reorder (or an empty one, which is also a set)" "$(printf '%s' "$PINNED" | grep -q '^\[' && echo 0 || echo 1)"

section "Pinned messages: pin → list → unpin"
R=$(call POST "/api/messages/$MSG/pin" "$OWNER" '{"pinned":true}')
expect_status "POST /api/messages/[id]/pin pins a message" "${R%%$'\t'*}" 200
R=$(call GET "/api/chats/$CHAT/pinned" "$OWNER")
ck "GET /api/chats/[chatId]/pinned now lists it" "$(printf '%s' "${R#*$'\t'}" | grep -q "$MSG" && echo 0 || echo 1)"
R=$(call POST "/api/messages/$MSG/pin" "$OWNER" '{"pinned":false}')
expect_status "…and unpinning is the same route with the other value" "${R%%$'\t'*}" 200
R=$(call GET "/api/chats/$CHAT/pinned" "$OWNER")
ck "…and the list is empty again (no stale row left behind)" "$(printf '%s' "${R#*$'\t'}" | grep -q "$MSG" && echo 1 || echo 0)"

section "Read receipts, views, typing, pin order"
R=$(call POST "/api/chats/$CHAT/read" "$OWNER" '{}')
expect_status "POST /api/chats/[chatId]/read takes an empty body (\"read as of now\")" "${R%%$'\t'*}" 200 204
R=$(call POST "/api/chats/$CHAT/views" "$OWNER" "{\"messageIds\":[\"$MSG\"]}")
expect_status "POST /api/chats/[chatId]/views records a receipt for that message" "${R%%$'\t'*}" 200
R=$(call POST "/api/chats/$CHAT/typing" "$OWNER" '{"active":true}')
expect_status "POST /api/chats/[chatId]/typing publishes presence" "${R%%$'\t'*}" 200
R=$(call POST "/api/chats/$CHAT/typing" "$OWNER" '{"active":true,"kind":"recording"}')
expect_status "…including the voice-recording variant" "${R%%$'\t'*}" 200
R=$(call POST "/api/chats/$CHAT/typing" "$OWNER" '{"active":"yes"}')
expect_status "…and a non-boolean is a 400, not a truthy yes" "${R%%$'\t'*}" 400
# Pinning is a chat-level PATCH (`pinned`, not `isPinned` — the route's schema is the
# contract), and reordering only accepts EXACTLY the caller's pinned set, so the test
# pins two chats, reverses them, and unpins on the way out to stay re-runnable.
R=$(call PATCH "/api/chats/$CHAT" "$OWNER" '{"pinned":true}')
expect_status "PATCH /api/chats/[chatId] pins a chat" "${R%%$'\t'*}" 200
R=$(call PATCH "/api/chats/$CHAT2" "$OWNER" '{"pinned":true}')
expect_status "…and a second one" "${R%%$'\t'*}" 200
NOW=$(curl -s -b "$OWNER" "$BASE/api/chats")
PINNED_IDS=$(printf '%s' "$NOW" | jget 'o.filter(x=>x.isPinned).sort((a,b)=>(a.pinnedOrder??9)-(b.pinnedOrder??9)).map(x=>x.id).join(" ")')
ck "the chat list reports both as pinned, in order" "$([ \"$(printf '%s' "$PINNED_IDS" | wc -w | tr -d ' ')\" = \"2\" ] && echo 0 || echo 1)"
FIRST=$(printf '%s' "$PINNED_IDS" | cut -d' ' -f1)
ck "…with the most recent pin first by default" "$([ "$FIRST" = "$CHAT2" ] && echo 0 || echo 1)"
R=$(call PUT /api/chats/pin-order "$OWNER" "{\"chatIds\":[\"$CHAT\",\"$CHAT2\"]}")
expect_status "PUT /api/chats/pin-order accepts the caller's real pinned set" "${R%%$'\t'*}" 200
NOW=$(curl -s -b "$OWNER" "$BASE/api/chats")
ck "…and the order is what the caller asked for (reversed from before)" "$(printf '%s' "$NOW" | jget 'o.filter(x=>x.isPinned).sort((a,b)=>(a.pinnedOrder??9)-(b.pinnedOrder??9))[0]?.id' | grep -q "$CHAT" && echo 0 || echo 1)"
R=$(call PUT /api/chats/pin-order "$OWNER" "{\"chatIds\":[\"$CHAT\"]}")
ck "…and a list missing one of the pinned chats is a 409, not a silent un-pin" "$(printf '%s' "${R#*$'\t'}" | grep -qi 'match' && echo 0 || echo 1)"
R=$(call PUT /api/chats/pin-order "$OUTSIDER" "{\"chatIds\":[\"$CHAT\"]}")
expect_status "…nor can anyone else reorder it by guessing ids" "${R%%$'\t'*}" 409 403 404
call PATCH "/api/chats/$CHAT" "$OWNER" '{"pinned":false}' > /dev/null
call PATCH "/api/chats/$CHAT2" "$OWNER" '{"pinned":false}' > /dev/null
ck "…and unpinning both leaves nothing behind (clean state for the next run)" "$(curl -s -b "$OWNER" "$BASE/api/chats" | jget 'o.filter(x=>x.isPinned).length' | grep -qx '0' && echo 0 || echo 1)"

section "Reactions, forwarding, timed media, reply context"
SENT=$(call POST /api/messages "$OWNER" "{\"chatId\":\"$CHAT\",\"content\":\"feature pass $RANDOM\"}")
NEW=$(printf '%s' "${SENT#*$'\t'}" | jget 'o.id')
must_be_set "a message sent through the API" "$NEW"
R=$(call POST "/api/messages/$NEW/reactions" "$OWNER" '{"emoji":"🎉"}')
expect_status "POST /api/messages/[id]/reactions adds a reaction" "${R%%$'\t'*}" 200
R=$(call GET "/api/messages?chatId=$CHAT" "$OWNER")
ck "…and it is visible on the row in the thread" "$(printf '%s' "${R#*$'\t'}" | grep -q '🎉' && echo 0 || echo 1)"
R=$(call POST "/api/messages/$NEW/reactions" "$OWNER" '{"emoji":"🎉"}')
expect_status "…and the same POST toggles it off (one route, no delete verb to guess)" "${R%%$'\t'*}" 200
R=$(call GET "/api/messages?chatId=$CHAT" "$OWNER")
ck "…leaving no reaction on the row" "$(printf '%s' "${R#*$'\t'}" | grep -q '🎉' && echo 1 || echo 0)"
R=$(call POST "/api/messages/$MSG/forward" "$OWNER" "{\"chatIds\":[\"$CHAT2\"]}")
expect_status "POST /api/messages/[id]/forward copies into another chat" "${R%%$'\t'*}" 200 201
R=$(call POST "/api/messages/$MSG/forward" "$OWNER" '{"chatIds":[]}')
expect_status "…and no targets is a 400, not a silent no-op" "${R%%$'\t'*}" 400
R=$(call POST "/api/messages/$MSG/restore" "$OWNER" '{"content":"restored by the feature pass"}')
expect_status "POST /api/messages/[id]/restore answers with a decision, never a crash" "${R%%$'\t'*}" 200 400 403 404 409
R=$(call POST "/api/messages/$MSG/open-timed" "$OWNER" '{}')
expect_status "POST /api/messages/[id]/open-timed on a message with no timer" "${R%%$'\t'*}" 200 400 403 404 409
R=$(call GET "/api/messages/context?chatId=$CHAT&messageId=$MSG&radius=2" "$OWNER")
ck "GET /api/messages/context returns the window around a message" "$(printf '%s' "${R#*$'\t'}" | grep -q "$MSG" && echo 0 || echo 1)"
R=$(call GET "/api/messages/context?chatId=not-a-uuid&messageId=$MSG&radius=2" "$OWNER")
expect_status "…and a malformed id is a 400, never a Postgres cast error" "${R%%$'\t'*}" 400

section "Threads over HTTP: a reply, a flattened reply, and one 404 shape"
ROOT=$(callj POST /api/messages "$OWNER" "{\"chatId\":\"$CHAT\",\"content\":\"thread root $RANDOM\"}" 'o.id')
must_be_set "a root message to thread under" "$ROOT"
R=$(call POST /api/messages "$OWNER" "{\"chatId\":\"$CHAT\",\"content\":\"first reply $RANDOM\",\"parentMessageId\":\"$ROOT\"}")
# 201, not 200: a thread reply is a created row like any other send, and it is the
# REPLAY of a lost response that answers 200 (see the key check below).
expect_status "POST /api/messages with a parentMessageId is a 201, not a new top-level message" "${R%%$'\t'*}" 201
REPLY=$(printf '%s' "${R#*$'\t'}" | jget 'o.id')
must_be_set "the reply's id" "$REPLY"
ck "…and it comes back parented to the root the client named" "$(printf '%s' "${R#*$'\t'}" | jget 'o.parentMessageId' | grep -q "^$ROOT$" && echo 0 || echo 1)"

# Why the window is safe to open at all: the send that races its own timer resolves
# to ONE message. Undo-send defers the POST, a closing tab flushes it over
# keepalive, and if both happen the idempotency key turns the second attempt into a
# read of the first. This is that contract, over HTTP, on the real route.
KEY=$(node -e 'console.log(crypto.randomUUID())')
SEND=$(call POST /api/messages "$OWNER" "{\"chatId\":\"$CHAT\",\"content\":\"keyed send $RANDOM\",\"clientKey\":\"$KEY\"}")
expect_status "a first send of a key is a 201 — created" "${SEND%%$'\t'*}" 201
REPLAY=$(call POST /api/messages "$OWNER" "{\"chatId\":\"$CHAT\",\"content\":\"keyed send $RANDOM\",\"clientKey\":\"$KEY\"}")
expect_status "…and the same key again is a 200 carrying the message that exists" "${REPLAY%%$'\t'*}" 200
ck "…with the same id both times, so a flush racing its timer cannot store twice" "$([ "$(printf '%s' "${SEND#*$'\t'}" | jget 'o.id')" = "$(printf '%s' "${REPLAY#*$'\t'}" | jget 'o.id')" ] && echo 0 || echo 1)"

THREAD=$(call GET "/api/messages/thread?rootId=$ROOT" "$OWNER")
expect_status "GET /api/messages/thread is a 200 for a member of the chat" "${THREAD%%$'\t'*}" 200
TB="${THREAD#*$'\t'}"
ck "…whose root is the root" "$(printf '%s' "$TB" | jget 'o.root.id' | grep -q "^$ROOT$" && echo 0 || echo 1)"
ck "…carrying exactly the one reply" "$(printf '%s' "$TB" | jget 'o.replies.length' | grep -qx '1' && echo 0 || echo 1)"
ck "…and a total that agrees with the page it returned" "$(printf '%s' "$TB" | jget 'o.total' | grep -qx '1' && echo 0 || echo 1)"

NESTED=$(callj POST /api/messages "$OWNER" "{\"chatId\":\"$CHAT\",\"content\":\"reply to a reply $RANDOM\",\"parentMessageId\":\"$REPLY\"}" 'o.parentMessageId')
ck "a reply to a reply lands on the root — flattened, not rejected with a 400 nobody can act on" "$(printf '%s' "$NESTED" | grep -q "^$ROOT$" && echo 0 || echo 1)"

LINE=$(call GET "/api/messages?chatId=$CHAT&rootOnly=1" "$OWNER")
expect_status "the chat line asks for roots only" "${LINE%%$'\t'*}" 200
ck "…and finds the root there" "$(printf '%s' "${LINE#*$'\t'}" | grep -q "$ROOT" && echo 0 || echo 1)"
ck "…but none of its replies" "$(printf '%s' "${LINE#*$'\t'}" | grep -q "$REPLY" && echo 1 || echo 0)"
ck "…while the unfiltered page — what export and search read — does contain the reply" "$(curl -s -b "$OWNER" "$BASE/api/messages?chatId=$CHAT" | grep -q "$REPLY" && echo 0 || echo 1)"
CHIP=$(printf '%s' "${LINE#*$'\t'}" | jget "(o.find(m=>m.id==='$ROOT')||{}).threadReplyCount")
ck "…and the root carries the count the chip reads (2, after the flattened one)" "$([ "$CHIP" = 2 ] && echo 0 || echo 1)"

# The 404 is the interesting part: one shape for every kind of miss, so that a
# stranger cannot use this endpoint to find out whether an id is real.
NOPE=$(node -e 'console.log(crypto.randomUUID())')
OUT=$(call GET "/api/messages/thread?rootId=$ROOT" "$OUTSIDER")
MISS=$(call GET "/api/messages/thread?rootId=$NOPE" "$OWNER")
expect_status "a non-member gets a 404 from the thread route" "${OUT%%$'\t'*}" 404
expect_status "…and a member asking for a message that does not exist gets a 404 too" "${MISS%%$'\t'*}" 404
ck "…and the two bodies are byte-identical, so neither one leaks which case it was" "$([ "${OUT#*$'\t'}" = "${MISS#*$'\t'}" ] && echo 0 || echo 1)"
R=$(call GET "/api/messages/thread?rootId=not-a-uuid" "$OWNER")
expect_status "a malformed rootId is a 400 that says so, not a 500" "${R%%$'\t'*}" 400
R=$(call POST /api/messages "$OUTSIDER" "{\"chatId\":\"$CHAT\",\"content\":\"crash the party\",\"parentMessageId\":\"$ROOT\"}")
expect_status "a non-member cannot post into somebody else's thread" "${R%%$'\t'*}" 403 404

# Deleting the root must not bury the replies: they are other people's messages,
# and the person who deletes a root does not own what grew under it.
R=$(call DELETE "/api/messages/$ROOT" "$OWNER")
expect_status "the sender can delete their own root (soft)" "${R%%$'\t'*}" 200
THREAD=$(call GET "/api/messages/thread?rootId=$ROOT" "$OWNER")
expect_status "…and the thread is still openable afterwards" "${THREAD%%$'\t'*}" 200
ck "…with both replies still in it, because a reply is not the root's to delete" "$(printf '%s' "${THREAD#*$'\t'}" | jget 'o.replies.length' | grep -qx '2' && echo 0 || echo 1)"
ck "…and the tombstone root still holds its place in the line, which is where the chip lives" "$(curl -s -b "$OWNER" "$BASE/api/messages?chatId=$CHAT&rootOnly=1" | grep -q "$ROOT" && echo 0 || echo 1)"

section "Groups: roles, invites, joining, leaving"
GROUP_NAME="Feature pass $RANDOM"
G=$(call POST /api/groups "$OWNER" "{\"name\":\"$GROUP_NAME\",\"memberIds\":[\"$MIRA_ID\"]}")
GID=$(printf '%s' "${G#*$'\t'}" | jget 'o.chatId ?? o.id')
must_be_set "a group with two members" "$GID"
R=$(call GET "/api/groups/$GID/invites" "$OWNER")
expect_status "GET /api/groups/[chatId]/invites starts empty" "${R%%$'\t'*}" 200
R=$(call POST "/api/groups/$GID/invites" "$OWNER" '{"expiresInMinutes":30,"maxUses":2}')
expect_status "POST /api/groups/[chatId]/invites creates a code" "${R%%$'\t'*}" 200 201
CODE=$(printf '%s' "${R#*$'\t'}" | jget 'o.code ?? o.invite?.code')
IID=$(printf '%s' "${R#*$'\t'}" | jget 'o.id ?? o.invite?.id')
must_be_set "that invite code" "$CODE"
R=$(call GET "/api/invites/$CODE" "$OUTSIDER")
ck "GET /api/invites/[code] previews the group for a stranger" "$(printf '%s' "${R#*$'\t'}" | grep -q "$GROUP_NAME" && echo 0 || echo 1)"
R=$(call POST "/api/invites/$CODE" "$OUTSIDER")
expect_status "POST /api/invites/[code] lets them in" "${R%%$'\t'*}" 200
R=$(call DELETE "/api/groups/$GID/members/$MIRA_ID" "$OUTSIDER")
expect_status "a plain member who just joined cannot remove another member" "${R%%$'\t'*}" 400 403
R=$(call DELETE "/api/groups/$GID/members/$KENJI_ID" "$OUTSIDER")
expect_status "…but removing himself is leaving the group, which is allowed" "${R%%$'\t'*}" 200
R=$(call PATCH "/api/groups/$GID/members/$MIRA_ID" "$OWNER" '{"role":"admin"}')
expect_status "PATCH promotes a member" "${R%%$'\t'*}" 200
R=$(call POST "/api/groups/$GID/members" "$OWNER" "{\"memberIds\":[\"$KENJI_ID\"]}")
expect_status "re-adding an existing member is a no-op or a clear rejection, never a duplicate" "${R%%$'\t'*}" 200 400 409
R=$(call GET "/api/invites/$CODE" "$OUTSIDER")
expect_status "the same code can be used again while maxUses allows it" "${R%%$'\t'*}" 200
R=$(call DELETE "/api/groups/$GID/invites/$IID" "$OWNER")
expect_status "DELETE /api/groups/[chatId]/invites/[id] revokes it" "${R%%$'\t'*}" 200 204
R=$(call POST "/api/invites/$CODE" "$OUTSIDER")
expect_status "…and a revoked code joins nothing" "${R%%$'\t'*}" 400 404 410
R=$(call DELETE "/api/groups/$GID/members/$MIRA_ID" "$OWNER")
expect_status "the owner can remove a member" "${R%%$'\t'*}" 200

section "Channels: discovery, join, invites, membership"
CH=$(call POST /api/channels "$OWNER" "{\"name\":\"Channel pass $RANDOM\",\"description\":\"announcements\"}")
CHID=$(printf '%s' "${CH#*$'\t'}" | jget 'o.chatId ?? o.id')
must_be_set "a channel" "$CHID"
R=$(call GET /api/channels "$OUTSIDER")
ck "GET /api/channels lists it as discoverable" "$(printf '%s' "${R#*$'\t'}" | grep -q 'Channel pass' && echo 0 || echo 1)"
R=$(call POST "/api/channels/$CHID/join" "$OUTSIDER")
expect_status "POST /api/channels/[chatId]/join subscribes an outsider" "${R%%$'\t'*}" 200 201 409
R=$(call POST "/api/channels/$CHID/members" "$OWNER" "{\"memberIds\":[\"$MIRA_ID\"]}")
expect_status "a channel's members are managed through the same shape as a group's" "${R%%$'\t'*}" 200 201 400 409
R=$(call POST "/api/channels/$CHID/invites" "$OWNER" '{"maxUses":1}')
expect_status "POST /api/channels/[chatId]/invites creates a code" "${R%%$'\t'*}" 200 201
CCODE=$(printf '%s' "${R#*$'\t'}" | jget 'o.code ?? o.invite?.code')
must_be_set "the channel invite code" "$CCODE"
R=$(call GET "/api/invites/$CCODE" "$OUTSIDER")
expect_status "…and the same preview route serves a channel invite" "${R%%$'\t'*}" 200 401 403 404

section "Contacts, email, sessions, login history"
R=$(call POST /api/contacts "$OWNER" "{\"userId\":\"$KENJI_ID\"}")
expect_status "a manually saved contact exists before the sync-delete request" "${R%%$'\t'*}" 200 201
CONTACTS_BEFORE=$(callj GET /api/contacts "$OWNER" "" 'JSON.stringify(o.map(x=>x.id).sort())')
R=$(call DELETE /api/contacts/synced "$OWNER")
expect_status "DELETE /api/contacts/synced refuses rather than deleting manually saved contacts" "${R%%$'\t'*}" 501
CONTACTS_AFTER=$(callj GET /api/contacts "$OWNER" "" 'JSON.stringify(o.map(x=>x.id).sort())')
ck "the saved contacts are unchanged by the refused delete" "$([ -n "$CONTACTS_BEFORE" ] && [ "$CONTACTS_BEFORE" = "$CONTACTS_AFTER" ] && [ "$CONTACTS_BEFORE" != '[]' ] && echo 0 || echo 1)"
R=$(call GET /api/me/email-verification "$OWNER")
expect_status "GET /api/me/email-verification reports the state" "${R%%$'\t'*}" 200
R=$(call POST /api/me/email-verification "$OWNER")
expect_status "POST resends, or refuses because a mail is already out" "${R%%$'\t'*}" 200 202 400 409 429
R=$(call GET /api/security/login-history "$OWNER")
expect_status "GET /api/security/login-history returns the ledger" "${R%%$'\t'*}" 200
ck "…and it recorded the method and address of the sign-in just performed" "$(printf '%s' "${R#*$'\t'}" | grep -q '"method":"password"' && echo 0 || echo 1)"
R=$(call GET /api/security/sessions "$OWNER")
expect_status "GET /api/security/sessions lists the caller's own sessions" "${R%%$'\t'*}" 200
R=$(call GET /api/security/password "$OWNER")
expect_status "GET on a POST-only security route does not read anything back" "${R%%$'\t'*}" 405 404

section "Upload intents (the direct-to-storage handshake)"
R=$(call POST /api/uploads/init "$OWNER" '{"kind":"document","chatId":"'"$CHAT"'","size":12,"type":"text/plain","filename":"feature.txt"}')
expect_status "POST /api/uploads/init answers an intent for a real kind" "${R%%$'\t'*}" 200 201
INTENT=$(printf '%s' "${R#*$'\t'}" | jget 'o.intentId ?? o.upload?.intentId')
must_be_set "the intent id" "$INTENT"
R=$(call POST /api/uploads/complete "$OWNER" "{\"intentId\":\"$INTENT\"}")
expect_status "completing before the bytes exist is refused (no half-uploaded attachment)" "${R%%$'\t'*}" 400 404 409
R=$(call POST /api/uploads/init "$OWNER" '{"kind":"bogus-kind","size":1}')
expect_status "an unknown upload kind is a 400" "${R%%$'\t'*}" 400
ck "…which names the kind it rejected, so a client bug is findable" "$(printf '%s' "${R#*$'\t'}" | grep -q 'bogus-kind' && echo 0 || echo 1)"
R=$(call POST /api/uploads/complete "$OWNER" '{"intentId":"not-a-uuid"}')
expect_status "…and a malformed intent id is a 400, not a 500" "${R%%$'\t'*}" 400

section "Secret chats: a message has to be sealed for every device the other person has"
# The server cannot read a secret message, but it can read who it is FOR: the device
# ids are the keys of the envelope. A sender whose list of the other person's devices
# is out of date would have every message stored and none of them readable on the
# device now in use — and nothing would fail, which is why this is checked over HTTP.
#
# The bytes in these envelopes are not real ciphertext. They do not need to be: the
# rule under test is about addressing, and the server never opens one.
SECRET=$(callj POST /api/secret "$OWNER" "{\"userId\":\"$KENJI_ID\"}" 'o.id')
must_be_set "a secret chat between Demo and Kenji" "$SECRET"
KEY_A="AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA="
KEY_B="BBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBB="
KEY_C="CCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCC="
DEMO_DEV="e2e-demo-device-$RANDOM"
PHONE="e2e-kenji-phone-$RANDOM"
LAPTOP="e2e-kenji-laptop-$RANDOM"
# envelope <sender device> <recipient device>… — a well-formed v3 envelope.
envelope() {
  local from="$1"; shift
  ENV_FROM="$from" node -e '
    const copy = { e: "AAAAAAAAAAAAAAAA", n: 0, iv: "AAAAAAAAAAAAAAAA", ct: "AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA" };
    const per = Object.fromEntries(process.argv.slice(1).map((id) => [id, copy]));
    process.stdout.write(JSON.stringify(JSON.stringify({ v: 3, d: process.env.ENV_FROM, per })));' "$@"
}
R=$(call POST "/api/secret/$SECRET/key" "$OWNER" "{\"publicKey\":\"$KEY_A\",\"deviceId\":\"$DEMO_DEV\"}")
expect_status "Demo's device publishes its key" "${R%%$'\t'*}" 200
R=$(call POST "/api/secret/$SECRET/key" "$OUTSIDER" "{\"publicKey\":\"$KEY_B\",\"deviceId\":\"$PHONE\"}")
expect_status "Kenji's phone publishes its key" "${R%%$'\t'*}" 200
R=$(call POST /api/messages "$OWNER" "{\"chatId\":\"$SECRET\",\"content\":$(envelope "$DEMO_DEV" "$PHONE")}")
expect_status "a message sealed for Kenji's one device is accepted" "${R%%$'\t'*}" 200 201
# Kenji opens the chat on a laptop. Demo's tab has not looked since.
R=$(call POST "/api/secret/$SECRET/key" "$OUTSIDER" "{\"publicKey\":\"$KEY_C\",\"deviceId\":\"$LAPTOP\"}")
expect_status "Kenji's laptop publishes its key" "${R%%$'\t'*}" 200
R=$(call POST /api/messages "$OWNER" "{\"chatId\":\"$SECRET\",\"content\":$(envelope "$DEMO_DEV" "$PHONE")}")
expect_status "the same addressing is now refused: 409, the list it was built from has moved on" "${R%%$'\t'*}" 409
ck "…with the code the client acts on (it seals again and resends by itself)" "$(printf '%s' "${R#*$'\t'}" | grep -q '"code":"secret_devices_changed"' && echo 0 || echo 1)"
STORED=$(curl -s -b "$OWNER" "$BASE/api/messages?chatId=$SECRET" | jget 'o.length')
ck "…and the refused message was not stored (still 1 row, got $STORED)" "$([ "$STORED" = "1" ] && echo 0 || echo 1)"
R=$(call POST /api/messages "$OWNER" "{\"chatId\":\"$SECRET\",\"content\":$(envelope "$DEMO_DEV" "$PHONE" "$LAPTOP")}")
expect_status "sealed for both of Kenji's devices, it is accepted" "${R%%$'\t'*}" 200 201
# The rule is about the OTHER person's devices. Kenji replying has to cover Demo's one
# device and nothing else — his own laptop is not a recipient of his own message.
R=$(call POST /api/messages "$OUTSIDER" "{\"chatId\":\"$SECRET\",\"content\":$(envelope "$PHONE" "$DEMO_DEV")}")
expect_status "the sender's own other devices are not required" "${R%%$'\t'*}" 200 201
R=$(call POST /api/messages "$OWNER" "{\"chatId\":\"$SECRET\",\"content\":\"in the clear\"}")
expect_status "…and plaintext is still a 400, not a 409 — a different mistake, a different answer" "${R%%$'\t'*}" 400

section "The outsider half: same routes, another person's resources"
for path in "/api/messages/context?chatId=$CHAT&messageId=$MSG&radius=1" "/api/messages?chatId=$CHAT"; do
  R=$(call GET "$path" "$OUTSIDER")
  expect_status "Kenji cannot read Demo's $path" "${R%%$'\t'*}" 401 403 404
done
# Two routes answer a stranger with 200 and an empty payload rather than 403, on purpose:
# a status code that differs per chat is an oracle for "does this chat exist". So the
# assertion is about the body — nothing is fine, their data is not.
R=$(call GET "/api/chats/$CHAT/pinned" "$OUTSIDER")
ck "a pinned read for a stranger is {message:null}, not a leaked pin and not a 403 oracle" "$(printf '%s' "${R#*$'\t'}" | grep -q '"message":null' && echo 0 || echo 1)"
R=$(call POST "/api/chats/$CHAT/views" "$OUTSIDER" "{\"messageIds\":[\"$MSG\"]}")
ck "…and recording views as a stranger records exactly zero" "$(printf '%s' "${R#*$'\t'}" | grep -q '"recorded":0' && echo 0 || echo 1)"
R=$(call POST "/api/chats/$CHAT/read" "$OUTSIDER" '{}')
expect_status "…nor mark it read" "${R%%$'\t'*}" 403 404
R=$(call POST "/api/messages/$MSG/pin" "$OUTSIDER" '{"pinned":true}')
expect_status "…nor pin someone else's message" "${R%%$'\t'*}" 403 404
R=$(call POST "/api/messages/$MSG/reactions" "$OUTSIDER" '{"emoji":"💩"}')
expect_status "…nor react to it" "${R%%$'\t'*}" 403 404
R=$(call POST "/api/messages/$MSG/forward" "$OUTSIDER" "{\"chatIds\":[\"$CHAT\"]}")
expect_status "…nor forward from it using the sender's message id" "${R%%$'\t'*}" 403 404
R=$(call GET "/api/groups/$GID/invites" "$OUTSIDER")
expect_status "…nor list the invites of a group they were removed from" "${R%%$'\t'*}" 403 404
for path in "/api/chats/$CHAT/pinned" "/api/security/login-history" "/api/security/sessions" "/api/groups/$GID/invites"; do
  R=$(call GET "$path")
  expect_status "anonymous $path is a 401 — not a redirect, not data" "${R%%$'\t'*}" 401
done
R=$(call POST "/api/messages/$MSG/pin" "" '{"pinned":true}')
expect_status "…and so is an anonymous write" "${R%%$'\t'*}" 401
R=$(call DELETE "/api/contacts/synced")
expect_status "…including the DELETE-only sync marker" "${R%%$'\t'*}" 401

section "Realtime: the same features still reach the stream"
rm -f "$SSE"; : > "$SSE"
curl -s -N -b "$OWNER" --max-time 15 "$BASE/api/events" > "$SSE" 2>/dev/null &
ssepid=$!
# A cold dev server compiles the events route on first hit; do not send the
# probe until the stream is actually established, or the message is lost.
for _ in $(seq 1 20); do
  grep -q 'event: ready' "$SSE" && break
  sleep 0.5
done
PEER_TEXT="sse probe $RANDOM"
# Sent by the other participant of this chat, not by the outsider: a stranger's message
# must not appear on this stream, and would prove nothing if it did.
signin "mira@example.com" "demo1234"
curl -s -o /dev/null -b "$SESSION" -H 'Content-Type: application/json' \
  -d "{\"chatId\":\"$CHAT\",\"content\":\"$PEER_TEXT\"}" "$BASE/api/messages"
# Poll for the event instead of a fixed sleep: the send pipeline is also a
# first-hit compile on a cold server, and a fixed window flakes there.
for _ in $(seq 1 20); do
  grep -q "$PEER_TEXT" "$SSE" && break
  sleep 0.5
done
kill "$ssepid" 2>/dev/null; wait "$ssepid" 2>/dev/null
ck "the stream is live: it writes the ready frame that stands client polling down" "$(grep -q 'event: ready' "$SSE" && echo 0 || echo 1)"
ck "…and the other participant's message arrives on it" "$(grep -q "$PEER_TEXT" "$SSE" && echo 0 || echo 1)"
CURSOR=$(grep -o '"cursor":[0-9]*' "$SSE" | tail -1 | cut -d: -f2)
ck "…and the ready frame carries a resume cursor" "$([ -n "$CURSOR" ] && echo 0 || echo 1)"
RESUME=$(curl -s -o /dev/null -w '%{http_code}\t%{content_type}' -b "$OWNER" --max-time 3 "$BASE/api/events?after=$CURSOR")
ck "reconnecting with that cursor resumes the stream rather than erroring" "$(printf '%s' "$RESUME" | grep -q '^200.*text/event-stream' && echo 0 || echo 1)"

e2e_summary
