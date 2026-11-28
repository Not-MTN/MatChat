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
import { fetchArtworkData, resizeItunesArt, searchArtwork, searchTrackInfo } from "../lib/music/track-lookup";

type Row = { trackName: string; artistName: string; albumName?: string | null; duration?: number; syncedLyrics?: string | null };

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

  // 8b. Synced lyrics ride the WINNING row only — never another take's words.
  {
    const match = await searchTrackInfo(
      { artist: "The Testers", durationMs: 180_000 },
      fakeProvider([
        { trackName: "Wrong Long One", artistName: "The Testers", duration: 240, syncedLyrics: "[00:01.00] wrong words" },
        { trackName: "Right Song", artistName: "The Testers", albumName: "Right Album", duration: 181, syncedLyrics: "[00:01.00] right words" },
      ], []),
    );
    assert.equal(match?.syncedLyrics, "[00:01.00] right words");
    const none = await searchTrackInfo(
      { artist: "The Testers", durationMs: 180_000 },
      fakeProvider([
        { trackName: "Right Song", artistName: "The Testers", duration: 181 },
      ], []),
    );
    assert.equal(none?.syncedLyrics ?? null, null, "no lyrics in the row means no lyrics, not a guess");
    console.log("Lyrics-from-verified-match check passed.");
  }
}

/* ── cover art ─────────────────────────────────────────────────────────── */

function itunesProvider(results: unknown[] | "error", log: string[] = []): typeof fetch {
  return async (input) => {
    const url = new URL(String(input));
    log.push(url.toString());
    if (results === "error") return new Response("boom", { status: 500 });
    return Response.json({ results });
  };
}

async function artworkChecks() {
  // 9. Confident name/duration → the matching row's art, resized to 600.
  {
    const art = await searchArtwork(
      { title: "Right Song", artist: "The Testers", durationMs: 180_000 },
      itunesProvider([
        { trackName: "Wrong One", artistName: "The Testers", collectionName: "Old", trackTimeMillis: 240_000, artworkUrl100: "https://a.mzstatic.com/100x100bb.jpg" },
        { trackName: "Right Song", artistName: "The Testers", collectionName: "Right Album", trackTimeMillis: 180_500, artworkUrl100: "https://a.mzstatic.com/100x100bb.png" },
      ]),
    );
    assert.equal(art, "https://a.mzstatic.com/600x600bb.png");
    console.log("Artwork: confident match check passed.");
  }

  // 10. Unconfirmed durations → no art (never a wrong cover).
  {
    const art = await searchArtwork(
      { artist: "The Testers", durationMs: 180_000 },
      itunesProvider([
        { trackName: "Some Song", artistName: "The Testers", trackTimeMillis: 60_000, artworkUrl100: "https://a.mzstatic.com/100x100bb.jpg" },
      ]),
    );
    assert.equal(art, null);
    console.log("Artwork: no-guess check passed.");
  }

  // 11. Rows without a 100px art URL are ignored; art URLs must be https.
  {
    const art = await searchArtwork(
      { title: "Right Song" },
      itunesProvider([
        { trackName: "Right Song", artistName: "X" },
        { trackName: "Right Song", artistName: "X", artworkUrl100: "http://insecure.example/100x100bb.jpg" },
      ]),
    );
    assert.equal(art, null);
    console.log("Artwork: URL hygiene check passed.");
  }

  // 12. resizeItunesArt asks Apple for the 600px variant.
  {
    assert.equal(resizeItunesArt("https://a.mzstatic.com/100x100bb.jpg"), "https://a.mzstatic.com/600x600bb.jpg");
    assert.equal(resizeItunesArt("https://a.mzstatic.com/us/foo/60x60bb.png"), "https://a.mzstatic.com/us/foo/600x600bb.png");
    console.log("Artwork: resize check passed.");
  }

  // 13. fetchArtworkData: fixed CDN host only, sniffed type, size cap.
  {
    const jpegBytes = new Uint8Array([0xff, 0xd8, 0xff, 0xe0, 1, 2, 3, 4]);
    const pngBytes = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 9]);
    const okFetch: typeof fetch = async () => new Response(jpegBytes, { status: 200 });
    const got = await fetchArtworkData("https://is1-ssl.mzstatic.com/image/thumb/x/100x100bb.jpg", okFetch);
    assert.equal(got?.mime, "image/jpeg");
    assert.equal(got?.dataBase64, Buffer.from(jpegBytes).toString("base64"));

    let called = 0;
    const spy: typeof fetch = async () => { called += 1; return new Response(pngBytes); };
    assert.equal(await fetchArtworkData("https://evil.example/cover.png", spy), null);
    assert.equal(called, 0, "non-mzstatic hosts are never fetched");
    assert.equal(await fetchArtworkData("not a url", spy), null);

    const pngFetch: typeof fetch = async () => new Response(pngBytes);
    assert.equal((await fetchArtworkData("https://a.mzstatic.com/x.png", pngFetch))?.mime, "image/png");

    const junkFetch: typeof fetch = async () => new Response(new TextEncoder().encode("html, not an image"));
    assert.equal(await fetchArtworkData("https://a.mzstatic.com/x.jpg", junkFetch), null, "sniffed type, not claimed type");

    const bigFetch: typeof fetch = async () =>
      new Response(new Uint8Array(10), { status: 200, headers: { "content-length": "3000000" } });
    assert.equal(await fetchArtworkData("https://a.mzstatic.com/big.jpg", bigFetch), null, "oversized responses are refused");
    console.log("Artwork: byte-fetch hardening check passed.");
  }
}

void (async () => {
  await lookupChecks();
  await artworkChecks();
})();
