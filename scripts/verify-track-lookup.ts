/**
 * Offline checks for the "is this name real, or file residue?" pipeline:
 *
 *   npm run verify:track-lookup
 *
 * - lib/music/name-quality.ts — junk detection must catch file residue
 *   ("ekxoo91", "track01", "IMG_20240101_123456") while never flagging real
 *   names ("blink-182", "M83", "Untitled (How Does It Feel)").
 * - lib/music/track-lookup.ts — the online search only replaces missing/junk
 *   names with confident matches (duration within 3s, or an exact title when
 *   there is no duration), mirrors the lyrics provider's hardening (fixed
 *   host, size caps, 404-tolerant), and never guesses.
 */
import assert from "node:assert/strict";
import { isUsableName, looksLikeJunkName } from "../lib/music/name-quality";
import { searchTrackInfo } from "../lib/music/track-lookup";

// 1. File residue is junk.
{
  const junk = [
    "ekxoo91", "Ekxoo91", "track01", "Track 01", "01", "2024", "(3)", "x",
    "untitled", "Untitled", "Unknown Artist", "unknown",
    "IMG_20240101_123456", "rec 0001", "download (1)", "Copy", "recording",
    "deadbeef", "Track 01 (Intro)", "New Recording 2", "Voice Memo", "voice memo 3",
    "qwer", "xyz123", "a1b2c3", "xqztr77", "song.mp3",
    "https://x.com", "foo@bar.com", "----", "aaaa", "",
  ];
  for (const s of junk) {
    assert.equal(looksLikeJunkName(s), true, `should be junk: ${JSON.stringify(s)}`);
    assert.equal(isUsableName(s), false, `should not be usable: ${JSON.stringify(s)}`);
  }
  console.log("Junk-name detection positives check passed.");
}

// 2. Real names are never second-guessed — including the weird ones.
{
  const real = [
    "blink-182", "blink182", "M83", "U2", "3 Doors Down", "The 1975",
    "Untitled (How Does It Feel)", "(I Can't Get No) Satisfaction",
    "Decade", "Zero7", "Sigur Rós", "Bohemian Rhapsody",
    "Random Access Memories", "Intro", "Bohemian Rhapsody - Remastered 2011",
  ];
  for (const s of real) {
    assert.equal(looksLikeJunkName(s), false, `should be a real name: ${JSON.stringify(s)}`);
    assert.equal(isUsableName(s), true, `should be usable: ${JSON.stringify(s)}`);
  }
  assert.equal(isUsableName(undefined), false);
  assert.equal(isUsableName(null), false);
  console.log("Real-name false-positive check passed.");
}

type Row = { trackName: string; artistName: string; albumName?: string | null; duration?: number };
function fakeProvider(rows: Row[] | "error", log: string[]): typeof fetch {
  return async (input) => {
    const url = new URL(String(input));
    log.push(url.search);
    if (rows === "error") return new Response("boom", { status: 500 });
    return Response.json(rows);
  };
}

async function lookupChecks() {
  // 3. Artist + duration → the duration-matching track's real name and album.
  {
    const log: string[] = [];
    const match = await searchTrackInfo(
      { artist: "The Testers", durationMs: 180_000 },
      fakeProvider([
        { trackName: "Wrong Long One", artistName: "The Testers", albumName: "Old", duration: 240 },
        { trackName: "Right Song", artistName: "The Testers", albumName: "Right Album", duration: 181 },
        { trackName: "Another Close", artistName: "The Testers", albumName: "Nope", duration: 178 },
      ], log),
    );
    assert.deepEqual(match, { title: "Right Song", artist: "The Testers", album: "Right Album" });
    assert.ok(log[0].includes("artist_name=The+Testers") && !log[0].includes("track_name"), "searches by the trusted anchor only");
    console.log("Duration-matched identification check passed.");
  }

  // 4. Wrong durations everywhere → no confident match (never guess).
  {
    const match = await searchTrackInfo(
      { artist: "The Testers", durationMs: 180_000 },
      fakeProvider([
        { trackName: "Some Song", artistName: "The Testers", duration: 60 },
        { trackName: "Other Song", artistName: "The Testers", duration: 300 },
      ], []),
    );
    assert.equal(match, null);
    console.log("No-guess on unconfirmed duration check passed.");
  }

  // 5. Title without duration → artist/album fill from the exact-title match.
  {
    const match = await searchTrackInfo(
      { title: "My Song" },
      fakeProvider([
        { trackName: "My Song", artistName: "Real Artist", albumName: "Real Album" },
      ], []),
    );
    assert.deepEqual(match, { title: "My Song", artist: "Real Artist", album: "Real Album" });
    const none = await searchTrackInfo(
      { title: "My Song" },
      fakeProvider([{ trackName: "A Different Track", artistName: "X", albumName: "Y" }], []),
    );
    assert.equal(none, null);
    console.log("Title-anchored identification check passed.");
  }

  // 6. No trustworthy anchor → nothing to search by; the uploader is asked.
  {
    const log: string[] = [];
    assert.equal(await searchTrackInfo({ durationMs: 100_000 }, fakeProvider([], log)), null);
    assert.equal(log.length, 0, "no anchor means no outbound call");
    console.log("Anchor-required check passed.");
  }

  // 7. Fielded search empty → one free-text retry; empty results stay null.
  {
    const log: string[] = [];
    const fetcher: typeof fetch = async (input) => {
      const url = new URL(String(input));
      log.push(url.search);
      if (url.search.includes("q=")) return Response.json([{ trackName: "Found At Last", artistName: "Someone", duration: 90 }]);
      return Response.json([]);
    };
    const match = await searchTrackInfo({ title: "weird fragment", durationMs: 90_000 }, fetcher);
    assert.deepEqual(match, { title: "Found At Last", artist: "Someone", album: "" });
    assert.equal(log.length, 2, "fielded search, then free-text fallback");
    assert.ok(log[1].includes("q="));
    assert.equal(await searchTrackInfo({ title: "nothing" }, fakeProvider([], [])), null);
    console.log("Free-text fallback check passed.");
  }

  // 8. Provider failure throws (the route maps it to 503); 404 is just "none".
  {
    await assert.rejects(() => searchTrackInfo({ title: "x y" }, fakeProvider("error", [])));
    const fetcher404: typeof fetch = async () => new Response(null, { status: 404 });
    assert.equal(await searchTrackInfo({ title: "x y" }, fetcher404), null);
    console.log("Provider failure handling check passed.");
  }
}

void lookupChecks();
