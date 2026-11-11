import assert from "node:assert/strict";
import { cleanLyricTitle, lyricMatchKey, parseLrc } from "../lib/music/lyrics";

assert.equal(cleanLyricTitle("My Song (Official Music Video).mp3"), "My Song");
assert.equal(cleanLyricTitle("My Song - Lyrics"), "My Song");
assert.equal(cleanLyricTitle("My Song (Live)"), "My Song (Live)");
assert.equal(lyricMatchKey("A—B!"), lyricMatchKey("a b"));
const lines = parseLrc("[offset:250]\n[00:01.00]Hello, world!\n[00:04.00]سلام دنیا\n[00:08.00]<00:08.10>Hello <00:08.80>again<00:09.30>\n[00:12.00][00:15.00]repeat\n[ar:Artist]");
assert.equal(lines.length, 5);
assert.equal(lines[0].startMs, 1250);
assert.equal(lines[0].words.map((w) => w.text).join(""), "Hello, world!");
assert.equal(lines[0].words[0].startMs, 1250);
assert.ok(Math.abs(lines[0].words.at(-1)!.endMs - (1250 + 3000 * 0.88)) < 0.01);
assert.equal(lines[1].rtl, true);
assert.equal(lines[2].rtl, false);
assert.equal(lines[2].words[0].startMs, 8350);
assert.equal(lines[2].words[0].endMs, 9050);
assert.equal(lines[2].words[1].endMs, 9550);
assert.deepEqual(lines.slice(3).map((line) => line.startMs), [12250, 15250]);
assert.deepEqual(parseLrc("not lyrics\n[00:99.00]invalid\n[00:01.00]"), []);
assert.equal(parseLrc("[00:00]x\n[00:30]y")[0].words[0].endMs, 5280);
console.log("Lyrics parser and matching checks passed.");

async function providerTests() {
  const { lookupLyrics } = await import("../lib/music/lyrics-provider");
  const calls: string[] = [];
  const fakeFetch: typeof fetch = async (input) => {
    const url = new URL(String(input)); calls.push(url.pathname);
    if (url.pathname.endsWith("/get")) return new Response(null, { status: 404 });
    return Response.json([
      { trackName: "Unrelated", artistName: "Band", syncedLyrics: "wrong" },
      { trackName: "Song", artistName: "Impostor", syncedLyrics: "wrong" },
      { trackName: "Song", artistName: "Band", albumName: "Other", syncedLyrics: "wrong version" },
      { trackName: "Song", artistName: "Band", albumName: "Album", duration: 180, plainLyrics: "correct" },
      { nonsense: true },
    ]);
  };
  const result = await lookupLyrics({ title: "Song (Official Audio)", artist: "Band", album: "Album", duration: 180 }, fakeFetch);
  assert.deepEqual(calls, ["/api/get", "/api/search"]);
  assert.equal(result.plainLyrics, "correct");
  assert.equal(result.syncedLyrics, null);
  const exact = await lookupLyrics({ title: "Song", artist: "Band", album: "Album", duration: 180 }, async () => Response.json({ trackName: "Song", artistName: "Band", syncedLyrics: "[00:01]yes" }));
  assert.equal(exact.syncedLyrics, "[00:01]yes");
  await assert.rejects(() => lookupLyrics({ title: "Song", artist: "Band" }, async () => new Response(null, { status: 503 })));
  await assert.rejects(() => lookupLyrics({ title: "Song", artist: "Band" }, async () => new Response("x".repeat(1_000_001))));
  console.log("Lyrics provider fallback, matching, size and failure checks passed.");
}
void providerTests();
