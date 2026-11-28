/**
 * Offline checks for lib/music/audio-tags.ts — the tag auto-detection behind
 * the music catalog upload form ("add a song" only asks for what the file does
 * not already say).
 *
 *   npm run verify:audio-tags
 *
 * Builds synthetic tagged audio files byte-by-byte (ID3v2.2/2.3/2.4, ID3v1,
 * MP4 ilst, FLAC blocks, OGG pages incl. cross-page packets) and asserts the
 * parser extracts exactly what was embedded — including cover art — and never
 * throws on garbage.
 */
import assert from "node:assert/strict";
import { normalizeGenre, parseAudioTags, readAudioTags } from "../lib/music/audio-tags";

/* ── byte helpers ───────────────────────────────────────────────────────── */

function cat(...parts: (Uint8Array | number[] | string)[]): Uint8Array {
  const chunks = parts.map((p) => (typeof p === "string" ? latin1(p) : p instanceof Uint8Array ? p : Uint8Array.from(p)));
  const total = chunks.reduce((n, c) => n + c.length, 0);
  const out = new Uint8Array(total);
  let off = 0;
  for (const c of chunks) {
    out.set(c, off);
    off += c.length;
  }
  return out;
}
function latin1(s: string): Uint8Array {
  const out = new Uint8Array(s.length);
  for (let i = 0; i < s.length; i++) out[i] = s.charCodeAt(i) & 0xff;
  return out;
}
function utf8Bytes(s: string): Uint8Array {
  return new TextEncoder().encode(s);
}
function utf16leRaw(s: string): Uint8Array {
  const out = new Uint8Array(s.length * 2);
  for (let i = 0; i < s.length; i++) {
    const c = s.charCodeAt(i);
    out[i * 2] = c & 0xff;
    out[i * 2 + 1] = c >> 8;
  }
  return out;
}
function utf16leBom(s: string): Uint8Array {
  return cat([0xff, 0xfe], utf16leRaw(s));
}
function u16be(n: number): Uint8Array {
  return Uint8Array.from([(n >> 8) & 0xff, n & 0xff]);
}
function u32be(n: number): Uint8Array {
  return Uint8Array.from([(n >>> 24) & 0xff, (n >>> 16) & 0xff, (n >>> 8) & 0xff, n & 0xff]);
}
function u32le(n: number): Uint8Array {
  return Uint8Array.from([n & 0xff, (n >>> 8) & 0xff, (n >>> 16) & 0xff, (n >>> 24) & 0xff]);
}
function synchsafe(n: number): Uint8Array {
  return Uint8Array.from([(n >> 21) & 0x7f, (n >> 14) & 0x7f, (n >> 7) & 0x7f, n & 0x7f]);
}

const JPEG = cat([0xff, 0xd8, 0xff, 0xe0], latin1("fakejpegdata!!"));
const PNG = cat([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a], latin1("fakepngdata!!!"));

/* ── ID3 builders ───────────────────────────────────────────────────────── */

function id3Frame(major: number, id: string, data: Uint8Array): Uint8Array {
  if (major === 2) {
    return cat(id.slice(0, 3), [(data.length >> 16) & 0xff, (data.length >> 8) & 0xff, data.length & 0xff], data);
  }
  const size = major === 4 ? synchsafe(data.length) : u32be(data.length);
  return cat(id, size, [0, 0], data);
}
function textFrame(major: number, id: string, enc: number, text: Uint8Array): Uint8Array {
  return id3Frame(major, id, cat([enc], text));
}
function apicFrame(major: number, mime: string, pictype: number, image: Uint8Array): Uint8Array {
  if (major === 2) {
    const fmt = mime.includes("png") ? "PNG" : "JPG";
    return id3Frame(major, "PIC", cat([0], fmt, [pictype], [0], image));
  }
  return id3Frame(major, "APIC", cat([0], `${mime}\0`, [pictype], [0], image));
}
function id3v2(major: number, frames: Uint8Array[], flags = 0): Uint8Array {
  const body = cat(...frames);
  return cat("ID3", [major, 0, flags], synchsafe(body.length), body);
}
function id3v1Tail(fields: { title?: string; artist?: string; album?: string; year?: string; genre?: number; track?: number }): Uint8Array {
  const pad = (s: string, n: number) => cat(latin1(s), new Uint8Array(Math.max(0, n - s.length))).subarray(0, n);
  const comment = fields.track != null ? cat(pad("", 28), [0, fields.track]) : pad("", 30);
  return cat("TAG", pad(fields.title ?? "", 30), pad(fields.artist ?? "", 30), pad(fields.album ?? "", 30), pad(fields.year ?? "", 4), comment, [fields.genre ?? 255]);
}

/* ── MP4 builder ────────────────────────────────────────────────────────── */

function atom(type: string, body: Uint8Array): Uint8Array {
  return cat(u32be(8 + body.length), type, body);
}
function dataAtom(type: number, body: Uint8Array): Uint8Array {
  return atom("data", cat(u32be(type), u32be(0), body));
}

/* ── FLAC / Vorbis builders ─────────────────────────────────────────────── */

function flacBlock(type: number, body: Uint8Array, last = false): Uint8Array {
  return cat([(last ? 0x80 : 0) | type, (body.length >> 16) & 0xff, (body.length >> 8) & 0xff, body.length & 0xff], body);
}
function pictureBlock(pictype: number, mime: string, image: Uint8Array): Uint8Array {
  return cat(
    u32be(pictype),
    u32be(mime.length),
    mime,
    u32be(0), // empty description
    u32be(300), u32be(300), u32be(24), u32be(0), // w h depth colors
    u32be(image.length),
    image,
  );
}
function vorbisCommentBody(entries: [string, string][], vendor = "verify"): Uint8Array {
  const parts: (Uint8Array | number[] | string)[] = [u32le(vendor.length), vendor, u32le(entries.length)];
  for (const [k, v] of entries) {
    const e = `${k}=${v}`;
    parts.push(u32le(e.length), e);
  }
  return cat(...parts);
}

/* ── OGG builder ────────────────────────────────────────────────────────── */

/** One segment per 255 bytes; a trailing 0 segment closes an exact multiple. */
function lacingFor(payload: Uint8Array): number[] {
  const l: number[] = [];
  let pos = 0;
  while (pos < payload.length) {
    const take = Math.min(255, payload.length - pos);
    l.push(take);
    pos += take;
    if (take < 255) break;
  }
  if (l.length && l[l.length - 1] === 255) l.push(0);
  return l;
}
function oggPageLaced(lacings: number[], payload: Uint8Array, seq: number, headerType = 0): Uint8Array {
  return cat(
    "OggS",
    [0, headerType],
    new Uint8Array(8), // granule
    u32le(0xdeadbeef), // serial
    u32le(seq),
    u32le(0), // crc (the parser does not check it)
    [lacings.length],
    lacings,
    payload,
  );
}
function oggPage(payload: Uint8Array, seq: number, headerType = 0): Uint8Array {
  return oggPageLaced(lacingFor(payload), payload, seq, headerType);
}

/* ── the checks ─────────────────────────────────────────────────────────── */

// 1. ID3v2.3 — UTF-16 title, latin1 fields, genre "(17)", APIC front cover.
{
  const tag = id3v2(3, [
    textFrame(3, "TIT2", 1, utf16leBom("Héllo Wörld")),
    textFrame(3, "TPE1", 0, latin1("The Testers")),
    textFrame(3, "TALB", 0, latin1("Suite One")),
    textFrame(3, "TYER", 0, latin1("2021")),
    textFrame(3, "TCON", 0, latin1("(17)")),
    textFrame(3, "TBPM", 0, latin1("128")),
    textFrame(3, "TKEY", 0, latin1("Am")),
    textFrame(3, "TRCK", 0, latin1("4/12")),
    apicFrame(3, "image/jpeg", 3, JPEG),
  ]);
  const tags = parseAudioTags(cat(tag, latin1("not-audio-padding")));
  assert.equal(tags.title, "Héllo Wörld");
  assert.equal(tags.artist, "The Testers");
  assert.equal(tags.album, "Suite One");
  assert.equal(tags.year, "2021");
  assert.equal(tags.genre, "Rock");
  assert.equal(tags.bpm, 128);
  assert.equal(tags.musicalKey, "Am");
  assert.equal(tags.track, 4);
  assert.equal(tags.cover?.mime, "image/jpeg");
  assert.deepEqual(Array.from(tags.cover!.data), Array.from(JPEG));
  console.log("ID3v2.3 text, numeric fields and APIC art check passed.");
}

// 2. ID3v2.4 — UTF-8 text, TDRC date, multi-value artist, described APIC.
{
  const tag = id3v2(4, [
    textFrame(4, "TIT2", 3, utf8Bytes("عنوان آهنگ")),
    textFrame(4, "TPE1", 3, utf8Bytes("Artist One\0Artist Two")),
    textFrame(4, "TALB", 3, utf8Bytes("Album Ø")),
    textFrame(4, "TDRC", 3, utf8Bytes("2024-05-01T12:00:00")),
    textFrame(4, "TCON", 3, utf8Bytes("17")),
    id3Frame(4, "APIC", cat([3], "image/png\0", [3], utf8Bytes("cover"), [0], PNG)),
  ]);
  const tags = parseAudioTags(tag);
  assert.equal(tags.title, "عنوان آهنگ");
  assert.equal(tags.artist, "Artist One");
  assert.equal(tags.album, "Album Ø");
  assert.equal(tags.year, "2024");
  assert.equal(tags.genre, "Rock");
  assert.equal(tags.cover?.mime, "image/png");
  assert.deepEqual(Array.from(tags.cover!.data), Array.from(PNG));
  console.log("ID3v2.4 UTF-8, TDRC, multi-value and described APIC check passed.");
}

// 3. ID3v2.2 — three-letter frames + PIC art.
{
  const tag = id3v2(2, [
    textFrame(2, "TT2", 0, latin1("Old School")),
    textFrame(2, "TP1", 0, latin1("Vintage Band")),
    textFrame(2, "TAL", 0, latin1("Tape Era")),
    textFrame(2, "TCO", 0, latin1("(121)")), // Punk Rock
    apicFrame(2, "image/png", 3, PNG),
  ]);
  const tags = parseAudioTags(tag);
  assert.equal(tags.title, "Old School");
  assert.equal(tags.artist, "Vintage Band");
  assert.equal(tags.album, "Tape Era");
  assert.equal(tags.genre, "Punk Rock");
  assert.equal(tags.cover?.mime, "image/png");
  console.log("ID3v2.2 three-letter frames and PIC art check passed.");
}

// 4. ID3v1-only tail (an ancient MP3 with no v2 tag).
{
  const tags = parseAudioTags(cat(latin1("MP3audioframes"), id3v1Tail({ title: "Tape Song", artist: "Old Band", album: "Reel", year: "1999", genre: 17, track: 7 })));
  assert.equal(tags.title, "Tape Song");
  assert.equal(tags.artist, "Old Band");
  assert.equal(tags.album, "Reel");
  assert.equal(tags.year, "1999");
  assert.equal(tags.genre, "Rock");
  assert.equal(tags.track, 7);
  assert.equal(tags.cover, undefined);
  console.log("ID3v1 tail fallback check passed.");
}

// 5. v2 wins over v1; v1 fills the gaps v2 left.
{
  const tag = id3v2(3, [textFrame(3, "TIT2", 0, latin1("New Title"))]);
  const tags = parseAudioTags(cat(tag, id3v1Tail({ title: "Old Title", artist: "Gap Artist", album: "Gap Album", year: "1994", genre: 8 })));
  assert.equal(tags.title, "New Title"); // v2 beats v1
  assert.equal(tags.artist, "Gap Artist"); // v1 fills in
  assert.equal(tags.album, "Gap Album");
  assert.equal(tags.year, "1994");
  assert.equal(tags.genre, "Jazz");
  console.log("ID3v2-over-ID3v1 precedence check passed.");
}

// 6. Tag-level unsynchronisation (FF 00 → FF).
{
  const frame = id3Frame(3, "TIT2", cat([0], latin1("A"), [0xff, 0x00, 0xe0], latin1("B")));
  const tag = id3v2(3, [frame], 0x80);
  const tags = parseAudioTags(cat(tag, new Uint8Array(64)));
  assert.equal(tags.title, "AÿàB");
  console.log("ID3 unsynchronisation check passed.");
}

// 7. MP4 / M4A ilst — ©nam/©ART/©alb/©day/gnre/tmpo/trkn/covr.
{
  const m4a = cat(
    atom("ftyp", cat("M4A ", u32be(0), "M4A mp42")),
    atom(
      "moov",
      atom(
        "udta",
        atom("meta", cat([0, 0, 0, 0],
          atom("ilst", cat(
            atom("\u00a9nam", dataAtom(1, utf8Bytes("Atom Song"))),
            atom("\u00a9ART", dataAtom(1, utf8Bytes("Atom Artist"))),
            atom("\u00a9alb", dataAtom(1, utf8Bytes("Atom Album"))),
            atom("\u00a9day", dataAtom(1, utf8Bytes("2020-02-02"))),
            atom("gnre", dataAtom(0, u16be(18))), // genre index + 1 → Rock
            atom("tmpo", dataAtom(21, u32be(120))),
            atom("trkn", dataAtom(0, cat([0, 0], u16be(3), u16be(10), [0, 0]))),
            atom("covr", dataAtom(14, PNG)),
          )),
        )),
      ),
    ),
    latin1("mdatpadding"),
  );
  const tags = parseAudioTags(m4a);
  assert.equal(tags.title, "Atom Song");
  assert.equal(tags.artist, "Atom Artist");
  assert.equal(tags.album, "Atom Album");
  assert.equal(tags.year, "2020");
  assert.equal(tags.genre, "Rock");
  assert.equal(tags.bpm, 120);
  assert.equal(tags.track, 3);
  assert.equal(tags.cover?.mime, "image/png");
  assert.deepEqual(Array.from(tags.cover!.data), Array.from(PNG));
  console.log("MP4 ilst metadata and covr art check passed.");
}

// 8. FLAC — vorbis comments + PICTURE block.
{
  const flac = cat(
    "fLaC",
    flacBlock(0, new Uint8Array(34)), // STREAMINFO
    flacBlock(4, vorbisCommentBody([
      ["TITLE", "Flac Song"],
      ["ARTIST", "Flac Artist"],
      ["ALBUM", "Flac Album"],
      ["GENRE", "Electronic"],
      ["DATE", "2018-11-30"],
      ["BPM", "99"],
      ["INITIALKEY", "Fm"],
      ["TRACKNUMBER", "8"],
    ])),
    flacBlock(6, pictureBlock(3, "image/png", PNG), true),
  );
  const tags = parseAudioTags(flac);
  assert.equal(tags.title, "Flac Song");
  assert.equal(tags.artist, "Flac Artist");
  assert.equal(tags.album, "Flac Album");
  assert.equal(tags.genre, "Electronic");
  assert.equal(tags.year, "2018");
  assert.equal(tags.bpm, 99);
  assert.equal(tags.musicalKey, "Fm");
  assert.equal(tags.track, 8);
  assert.equal(tags.cover?.mime, "image/png");
  console.log("FLAC vorbis comments and PICTURE block check passed.");
}

// 9. OGG — comment packet split across pages + base64 cover art.
{
  const picture = pictureBlock(3, "image/png", PNG);
  const b64 = Buffer.from(picture).toString("base64");
  const comments = vorbisCommentBody([
    ["TITLE", "Ogg Song"],
    ["ARTIST", "Ogg Artist"],
    ["ALBUM", "Ogg Album"],
    ["METADATA_BLOCK_PICTURE", b64],
  ], "x".repeat(400)); // long vendor → the packet must span pages
  const commentPacket = cat([0x03], "vorbis", comments);
  assert.ok(commentPacket.length > 510, "fixture must actually span pages");
  const splitAt = 255;
  const rest = commentPacket.subarray(splitAt);
  const pages = cat(
    oggPage(cat([0x01], "vorbis", new Uint8Array(30)), 0, 2), // BOS: identification packet
    oggPageLaced([255], commentPacket.subarray(0, splitAt), 1), // packet continues…
    oggPage(rest, 2, 4), // …and completes on this page
  );
  const tags = parseAudioTags(pages);
  assert.equal(tags.title, "Ogg Song");
  assert.equal(tags.artist, "Ogg Artist");
  assert.equal(tags.album, "Ogg Album");
  assert.equal(tags.cover?.mime, "image/png");
  assert.deepEqual(Array.from(tags.cover!.data), Array.from(PNG));
  console.log("OGG cross-page comments and METADATA_BLOCK_PICTURE check passed.");
}

// 10. Opus in OGG — OpusTags header.
{
  const packet = cat("OpusTags", vorbisCommentBody([["TITLE", "Opus Song"], ["ARTIST", "Opus Artist"]]));
  const tags = parseAudioTags(oggPage(packet, 0, 2));
  assert.equal(tags.title, "Opus Song");
  assert.equal(tags.artist, "Opus Artist");
  console.log("OpusTags check passed.");
}

// 11. Robustness: garbage and truncation never throw and never invent data.
{
  assert.deepEqual(parseAudioTags(new Uint8Array(0)), {});
  assert.deepEqual(parseAudioTags(Uint8Array.from([1, 2, 3])), {});
  assert.deepEqual(parseAudioTags(latin1("ID3")), {});
  assert.deepEqual(parseAudioTags(latin1("ID3").slice(0, 2)), {});
  assert.deepEqual(parseAudioTags(cat("ID3", [3, 0, 0], synchsafe(999999), latin1("partial"))), {});
  assert.deepEqual(parseAudioTags(cat("OggS", latin1("junk"))), {});
  assert.deepEqual(parseAudioTags(cat("fLaC", latin1("junk"))), {});
  assert.deepEqual(parseAudioTags(latin1("RIFF........WAVEfmt ")), {});
  const rnd = new Uint8Array(4096);
  for (let i = 0; i < rnd.length; i++) rnd[i] = (i * 7919) & 0xff;
  rnd.set(latin1("ID3"), 0);
  assert.equal(parseAudioTags(rnd).cover, undefined); // must not throw or fabricate art
  console.log("Garbage and truncation robustness check passed.");
}

// 12. Genre normalisation.
{
  assert.equal(normalizeGenre("(17)Rock"), "Rock");
  assert.equal(normalizeGenre("(17)"), "Rock");
  assert.equal(normalizeGenre("17"), "Rock");
  assert.equal(normalizeGenre("Rock"), "Rock");
  assert.equal(normalizeGenre("(12)"), "Other");
  assert.equal(normalizeGenre("(190)"), "(190)"); // unknown index kept as typed
  assert.equal(normalizeGenre("Hyperpop"), "Hyperpop");
  assert.equal(normalizeGenre(""), "");
  console.log("Genre normalisation check passed.");
}

// 13. readAudioTags — the async Blob path the upload form uses.
async function blobChecks() {
  const tag = id3v2(3, [
    textFrame(3, "TIT2", 1, utf16leBom("Blob Song")),
    textFrame(3, "TPE1", 0, latin1("Blob Artist")),
    apicFrame(3, "image/jpeg", 3, JPEG),
  ]);
  const fromBlob = await readAudioTags(new Blob([new Uint8Array(cat(tag, new Uint8Array(256)))]));
  assert.equal(fromBlob.title, "Blob Song");
  assert.equal(fromBlob.artist, "Blob Artist");
  assert.equal(fromBlob.cover?.mime, "image/jpeg");
  assert.deepEqual(Array.from(fromBlob.cover!.data), Array.from(JPEG));
  assert.deepEqual(await readAudioTags(new Blob([])), {});
  assert.deepEqual(await readAudioTags(new Uint8Array(8)), {});
  console.log("readAudioTags Blob path check passed.");

  // 14. First-writer-wins and front-cover precedence.
  const doubled = id3v2(3, [
    textFrame(3, "TIT2", 0, latin1("First")),
    textFrame(3, "TIT2", 0, latin1("Second")),
    apicFrame(3, "image/jpeg", 3, JPEG), // front cover — the winner
    apicFrame(3, "image/png", 4, PNG), // booklet art — never replaces the front
    apicFrame(3, "image/png", 3, PNG), // a second front — first one stands
  ]);
  const t = parseAudioTags(doubled);
  assert.equal(t.title, "First");
  assert.deepEqual(Array.from(t.cover!.data), Array.from(JPEG));
  console.log("First-writer-wins and cover precedence check passed.");
}

void blobChecks();
