#!/usr/bin/env bash
# End-to-end attachment + message-mutation test against a running demo instance.
#
# Unlike e2e-smoke.sh (which covers auth/chats/messages), this drives the paths
# that broke in the field:
#   • upload a file → send it as a message → fetch the bytes back and compare
#   • upload with the Postgres fallback backend (what a read-only serverless
#     host uses) instead of local disk
#   • delete a message and undo it
#
# Usage: BASE=http://localhost:3001 scripts/e2e-uploads.sh
set -u
BASE="${BASE:-http://localhost:3001}"
PASS=0; FAIL=0
ck() { if [ "$2" = "0" ]; then PASS=$((PASS+1)); else FAIL=$((FAIL+1)); echo "  ✗ $1"; fi }
section() { echo; echo "── $1 ──"; }

TOK=$(curl -s -i -H 'Content-Type: application/json' \
  -d '{"email":"demo@matchat.app","password":"demo1234"}' \
  "$BASE/api/auth/sign-in/email" | grep -i '^set-cookie: matchat.session_token' | sed -E 's/^[^=]*=([^;]*).*/\1/')
C="matchat.session_token=$TOK"
ck "sign-in sets a session cookie" "$([ -n "$TOK" ] && echo 0 || echo 1)"

section "Active storage backend"
LIMITS=$(curl -s -b "$C" "$BASE/api/uploads")
echo "  $LIMITS" | head -c 300; echo
BACKEND=$(echo "$LIMITS" | node -e 'let s="";process.stdin.on("data",d=>s+=d).on("end",()=>{try{console.log(JSON.parse(s).backend)}catch{console.log("?")}})')
ck "GET /api/uploads reports the backend ($BACKEND)" "$([ -n "$BACKEND" ] && [ "$BACKEND" != "?" ] && echo 0 || echo 1)"

section "Upload → message → fetch the bytes back"
# A deterministic REAL 800×600 PNG: the round trip must be byte-compared AND
# served back as image/png (the server sniffs magic bytes, so a random payload
# named .png would correctly be stored/returned as application/octet-stream and
# this check would fail for the wrong reason).
node -e '
const zlib=require("zlib"),fs=require("fs");
const w=800,h=600;
const crcTable=(()=>{const t=[];for(let n=0;n<256;n++){let c=n;for(let k=0;k<8;k++)c=c&1?0xEDB88320^(c>>>1):c>>>1;t[n]=c>>>0}return t})();
const crc32=(buf)=>{let crc=0xFFFFFFFF;for(const b of buf)crc=crcTable[(crc^b)&0xFF]^(crc>>>8);return (crc^0xFFFFFFFF)>>>0};
const chunk=(type,data)=>{const len=Buffer.alloc(4);len.writeUInt32BE(data.length);const td=Buffer.concat([Buffer.from(type),data]);const crc=Buffer.alloc(4);crc.writeUInt32BE(crc32(td));return Buffer.concat([len,td,crc])};
const ihdr=Buffer.alloc(13);ihdr.writeUInt32BE(w,0);ihdr.writeUInt32BE(h,4);ihdr[8]=8;ihdr[9]=2;
const raw=Buffer.alloc(h*(1+w*3));
for(let y=0;y<h;y++){const off=y*(1+w*3);raw[off]=0;for(let x=0;x<w;x++){const p=off+1+x*3;raw[p]=(x*5+y*3)%256;raw[p+1]=(x*3+y*5)%256;raw[p+2]=(x*7+y*11)%256}}
const png=Buffer.concat([Buffer.from([0x89,0x50,0x4e,0x47,0x0d,0x0a,0x1a,0x0a]),chunk("IHDR",ihdr),chunk("IDAT",zlib.deflateSync(raw)),chunk("IEND",Buffer.alloc(0))]);
fs.writeFileSync("/tmp/mc-test.png",png);'
SUM_BEFORE=$(sha256sum /tmp/mc-test.png | cut -d' ' -f1)

UP=$(curl -s -b "$C" -F "file=@/tmp/mc-test.png;type=image/png" -F "kind=photo" -F "width=800" -F "height=600" "$BASE/api/uploads")
echo "  upload → $UP" | head -c 400; echo
KEY=$(echo "$UP" | node -e 'let s="";process.stdin.on("data",d=>s+=d).on("end",()=>{try{console.log(JSON.parse(s).key)}catch{console.log("")}})')
URL=$(echo "$UP" | node -e 'let s="";process.stdin.on("data",d=>s+=d).on("end",()=>{try{console.log(JSON.parse(s).url)}catch{console.log("")}})')
ck "upload returns an object key" "$([ -n "$KEY" ] && echo 0 || echo 1)"
ck "upload returns a loadable url" "$([ -n "$URL" ] && echo 0 || echo 1)"

curl -s -b "$C" "$BASE$URL" -o /tmp/mc-back.png
SUM_AFTER=$(sha256sum /tmp/mc-back.png | cut -d' ' -f1)
ck "bytes come back byte-identical ($BACKEND backend)" "$([ "$SUM_BEFORE" = "$SUM_AFTER" ] && echo 0 || echo 1)"
CT=$(curl -s -o /dev/null -w '%{content_type}' -b "$C" "$BASE$URL")
ck "served with the right content-type ($CT)" "$([ "$CT" = "image/png" ] && echo 0 || echo 1)"

CHAT=$(curl -s -b "$C" "$BASE/api/chats" | node -e 'let s="";process.stdin.on("data",d=>s+=d).on("end",()=>{const a=JSON.parse(s);console.log(a[0].id)})')
SENT=$(curl -s -b "$C" -H 'Content-Type: application/json' \
  -d "{\"chatId\":\"$CHAT\",\"content\":\"photo caption\",\"type\":\"photo\",\"attachments\":[{\"type\":\"photo\",\"key\":\"$KEY\",\"url\":\"$URL\",\"filename\":\"mc-test.png\",\"size\":65536,\"mimeType\":\"image/png\",\"width\":800,\"height\":600}]}" \
  "$BASE/api/messages")
MID=$(echo "$SENT" | node -e 'let s="";process.stdin.on("data",d=>s+=d).on("end",()=>{try{console.log(JSON.parse(s).id)}catch{console.log("")}})')
ck "a message with an attachment is accepted" "$([ -n "$MID" ] && echo 0 || echo 1)"
ck "attachment metadata round-trips with the message" "$(echo "$SENT" | grep -q '"filename":"mc-test.png"' && echo 0 || echo 1)"

section "Oversize + rejection paths"
node -e 'require("fs").writeFileSync("/tmp/mc-big.bin",Buffer.alloc(6*1024*1024,7))'
CODE=$(curl -s -o /tmp/mc-big-resp.json -w '%{http_code}' -b "$C" -F "file=@/tmp/mc-big.bin;type=application/octet-stream" -F "kind=document" "$BASE/api/uploads")
if [ "$BACKEND" = "db" ]; then
  ck "6 MB document is rejected on the db backend (got $CODE)" "$([ "$CODE" = "413" ] && echo 0 || echo 1)"
  ck "the rejection explains the limit" "$(grep -qi 'too large' /tmp/mc-big-resp.json && echo 0 || echo 1)"
else
  ck "6 MB document is accepted on the $BACKEND backend (got $CODE)" "$([ "$CODE" = "200" ] && echo 0 || echo 1)"
fi
CODE_NOAUTH=$(curl -s -o /dev/null -w '%{http_code}' -F "file=@/tmp/mc-test.png;type=image/png" "$BASE/api/uploads")
ck "anonymous upload is 401 (got $CODE_NOAUTH)" "$([ "$CODE_NOAUTH" = "401" ] && echo 0 || echo 1)"
CODE_MISSING=$(curl -s -o /dev/null -w '%{http_code}' -b "$C" -X POST "$BASE/api/uploads")
ck "upload without a file is 400 (got $CODE_MISSING)" "$([ "$CODE_MISSING" = "400" ] && echo 0 || echo 1)"

section "Delete + undo"
TXT="undo me $RANDOM"
DM=$(curl -s -b "$C" -H 'Content-Type: application/json' -d "{\"chatId\":\"$CHAT\",\"content\":\"$TXT\"}" "$BASE/api/messages")
DID=$(echo "$DM" | node -e 'let s="";process.stdin.on("data",d=>s+=d).on("end",()=>{try{console.log(JSON.parse(s).id)}catch{console.log("")}})')
DEL=$(curl -s -X DELETE -b "$C" "$BASE/api/messages/$DID")
ck "delete returns a tombstone" "$(echo "$DEL" | grep -q '"deletedAt"' && echo 0 || echo 1)"
REST=$(curl -s -X POST -b "$C" -H 'Content-Type: application/json' -d "{\"content\":\"$TXT\"}" "$BASE/api/messages/$DID/restore")
ck "undo brings the message back" "$(echo "$REST" | grep -q "$TXT" && echo 0 || echo 1)"
ck "undo clears deletedAt" "$(echo "$REST" | grep -q '"deletedAt":null' && echo 0 || echo 1)"
AGAIN=$(curl -s -o /dev/null -w '%{http_code}' -X POST -b "$C" -H 'Content-Type: application/json' -d "{\"content\":\"$TXT\"}" "$BASE/api/messages/$DID/restore")
ck "restoring a live message is 409 (got $AGAIN)" "$([ "$AGAIN" = "409" ] && echo 0 || echo 1)"
BAD=$(curl -s -o /dev/null -w '%{http_code}' -X POST -b "$C" -H 'Content-Type: application/json' -d '{"content":""}' "$BASE/api/messages/$DID/restore")
ck "an empty undo body is 400 (got $BAD)" "$([ "$BAD" = "400" ] && echo 0 || echo 1)"

section "Profile photo"
AV=$(curl -s -b "$C" -F "file=@/tmp/mc-test.png;type=image/png" -F "kind=avatar" "$BASE/api/uploads")
AVURL=$(echo "$AV" | node -e 'let s="";process.stdin.on("data",d=>s+=d).on("end",()=>{try{console.log(JSON.parse(s).url)}catch{console.log("")}})')
ck "an avatar upload is accepted" "$([ -n "$AVURL" ] && echo 0 || echo 1)"
P1=$(curl -s -X PATCH -b "$C" -H 'Content-Type: application/json' -d "{\"image\":\"$AVURL\"}" "$BASE/api/me")
ck "PATCH /api/me stores the uploaded photo" "$(echo "$P1" | grep -q "$AVURL" && echo 0 || echo 1)"
P2=$(curl -s -o /dev/null -w '%{http_code}' -X PATCH -b "$C" -H 'Content-Type: application/json' -d '{"image":"javascript:alert(1)"}' "$BASE/api/me")
ck "a javascript: photo URL is rejected (got $P2)" "$([ "$P2" = "400" ] && echo 0 || echo 1)"
P3=$(curl -s -X PATCH -b "$C" -H 'Content-Type: application/json' -d '{"image":null}' "$BASE/api/me")
ck "image:null clears the photo" "$(echo "$P3" | grep -q '"image":null' && echo 0 || echo 1)"

echo
echo "PASS=$PASS FAIL=$FAIL"
[ "$FAIL" = "0" ]
