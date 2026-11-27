/**
 * Read song metadata that travels INSIDE an audio file: title, artist, album,
 * genre, year, track, BPM, musical key and the embedded cover art.
 *
 * The catalog upload form uses this so an admin only has to type what the file
 * does not already know. Supported containers:
 *
 * - MP3  — ID3v2.2 / v2.3 / v2.4 (incl. UTF-16 text, APIC/PIC art) with an
 *          ID3v1 tail as a fallback for ancient files
 * - M4A  — the MP4 `ilst` metadata atom (©nam/©ART/©alb/©gen/gnre/©day/
 *          tmpo/trkn/covr)
 * - FLAC — Vorbis comments + PICTURE metadata blocks
 * - OGG  — Vorbis / Opus comment headers, incl. METADATA_BLOCK_PICTURE art
 *
 * Hand-rolled on purpose (docs/DEPENDENCIES.md): the whole thing is a few
 * hundred lines of byte reading with no runtime dependencies, isomorphic
 * between browser and node, and fully checkable offline — `npm run
 * verify:audio-tags` parses synthetic tagged files built byte-by-byte.
 *
 * The contract: `parseAudioTags` NEVER throws and never returns partial junk —
 * a corrupt or untagged file simply yields `{}`, and the caller falls back to
 * filename guessing. Unknown/unsupported formats (WAV, raw ADTS…) also yield
 * `{}`.
 */

export type AudioTagCover = { data: Uint8Array; mime: string };

export type AudioTags = {
  title?: string;
  artist?: string;
  album?: string;
  genre?: string;
  /** Four-digit year as a string, as written in the tag ("2024"). */
  year?: string;
  track?: number;
  bpm?: number;
  musicalKey?: string;
  cover?: AudioTagCover;
};

/** Fields whose values are plain strings the upload form can copy straight in. */
export const TAG_TEXT_FIELDS = ["title", "artist", "album", "genre", "year", "bpm", "musicalKey"] as const;
export type TagTextField = (typeof TAG_TEXT_FIELDS)[number];

/** Embedded cover art → an uploadable image File for the upload pipeline. */
export function coverTagToFile(cover: AudioTagCover): File {
  const ext = cover.mime === "image/png" ? "png" : cover.mime === "image/webp" ? "webp" : cover.mime === "image/gif" ? "gif" : "jpg";
  // fresh copy so the BlobPart is backed by a plain ArrayBuffer
  return new File([new Uint8Array(cover.data)], `cover.${ext}`, { type: cover.mime || "image/jpeg" });
}

/** Absurd ceiling: tag parsing only ever needs the head of a file (plus the
 * MP4 atom tree). Files bigger than this are left to the filename fallback. */
const MAX_PARSE_BYTES = 96 * 1024 * 1024;

export async function readAudioTags(input: Blob | ArrayBuffer | Uint8Array): Promise<AudioTags> {
  try {
    if (input instanceof Uint8Array) return parseAudioTags(input);
    if (input instanceof ArrayBuffer) return parseAudioTags(new Uint8Array(input));
    if (typeof Blob !== "undefined" && input instanceof Blob) {
      if (input.size === 0 || input.size > MAX_PARSE_BYTES) return {};
      return parseAudioTags(new Uint8Array(await input.arrayBuffer()));
    }
    return {};
  } catch {
    return {};
  }
}

/* ── primitive readers ──────────────────────────────────────────────────── */

function u16be(b: Uint8Array, off: number): number {
  return (b[off] << 8) | b[off + 1];
}
function u32be(b: Uint8Array, off: number): number {
  return ((b[off] << 24) | (b[off + 1] << 16) | (b[off + 2] << 8) | b[off + 3]) >>> 0;
}
function u32le(b: Uint8Array, off: number): number {
  return (b[off] | (b[off + 1] << 8) | (b[off + 2] << 16) | (b[off + 3] << 24)) >>> 0;
}
function synchsafe(b: Uint8Array, off: number): number {
  return ((b[off] & 0x7f) << 21) | ((b[off + 1] & 0x7f) << 14) | ((b[off + 2] & 0x7f) << 7) | (b[off + 3] & 0x7f);
}

/** Raw 4-byte atom/frame type as a JS string (0xA9 → "©"), for exact compares. */
function raw4(b: Uint8Array, off: number): string {
  return String.fromCharCode(b[off], b[off + 1], b[off + 2], b[off + 3]);
}

const decoderCache: Record<string, TextDecoder> = {};
function decoder(label: string): TextDecoder {
  let d = decoderCache[label];
  if (!d) {
    try {
      d = new TextDecoder(label);
    } catch {
      d = new TextDecoder(); // utf-8 — better than nothing
    }
    decoderCache[label] = d;
  }
  return d;
}

function latin1(b: Uint8Array): string {
  return decoder("windows-1252").decode(b);
}

function utf8(b: Uint8Array): string {
  return decoder("utf-8").decode(b);
}

/** ID3 text encodings: 0 = latin1, 1 = UTF-16 with BOM, 2 = UTF-16BE, 3 = UTF-8. */
function decodeId3Text(enc: number, b: Uint8Array): string {
  if (enc === 1) {
    if (b.length >= 2 && b[0] === 0xfe && b[1] === 0xff) return decoder("utf-16be").decode(b.subarray(2));
    if (b.length >= 2 && b[0] === 0xff && b[1] === 0xfe) return decoder("utf-16le").decode(b.subarray(2));
    return decoder("utf-16le").decode(b);
  }
  if (enc === 2) return decoder("utf-16be").decode(b);
  if (enc === 3) return utf8(b);
  return latin1(b);
}

/** Trim NUL padding and whitespace; keep the first of multi-value (\0-split) fields. */
function cleanText(s: string): string {
  const first = s.split("\0")[0] ?? "";
  return first.replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f]/g, "").trim();
}

function yearFrom(text: string | undefined): string | undefined {
  if (!text) return undefined;
  const m = /(\d{4})/.exec(text);
  if (!m) return undefined;
  const y = Number(m[1]);
  return y >= 1900 && y <= 2100 ? m[1] : undefined;
}

function bpmFrom(text: string | undefined): number | undefined {
  if (!text) return undefined;
  const n = Number(/(\d+(?:\.\d+)?)/.exec(text)?.[1]);
  return Number.isFinite(n) && n >= 30 && n <= 300 ? Math.round(n) : undefined;
}

function trackFrom(text: string | undefined): number | undefined {
  if (!text) return undefined;
  const n = Number(/(\d+)/.exec(text)?.[1]);
  return Number.isFinite(n) && n >= 0 && n <= 999 ? Math.round(n) : undefined;
}

/* ── genre normalisation ────────────────────────────────────────────────── */

/** The ID3v1 genre list (incl. the Winamp extensions) — "(17)" → "Rock". */
const ID3_GENRES = [
  "Blues", "Classic Rock", "Country", "Dance", "Disco", "Funk", "Grunge", "Hip-Hop", "Jazz", "Metal",
  "New Age", "Oldies", "Other", "Pop", "R&B", "Rap", "Reggae", "Rock", "Techno", "Industrial",
  "Alternative", "Ska", "Death Metal", "Pranks", "Soundtrack", "Euro-Techno", "Ambient", "Trip-Hop", "Vocal", "Jazz+Funk",
  "Fusion", "Trance", "Classical", "Instrumental", "Acid", "House", "Game", "Sound Clip", "Gospel", "Noise",
  "AlternRock", "Bass", "Soul", "Punk", "Space", "Meditative", "Instrumental Pop", "Instrumental Rock", "Ethnic", "Gothic",
  "Darkwave", "Techno-Industrial", "Electronic", "Pop-Folk", "Eurodance", "Dream", "Southern Rock", "Comedy", "Cult", "Gangsta",
  "Top 40", "Christian Rap", "Pop/Funk", "Jungle", "Native American", "Cabaret", "New Wave", "Psychadelic", "Rave", "Showtunes",
  "Trailer", "Lo-Fi", "Tribal", "Acid Punk", "Acid Jazz", "Polka", "Retro", "Musical", "Rock & Roll", "Hard Rock",
  "Folk", "Folk-Rock", "National Folk", "Swing", "Fast Fusion", "Bebob", "Latin", "Revival", "Celtic", "Bluegrass",
  "Avantgarde", "Gothic Rock", "Progressive Rock", "Psychedelic Rock", "Symphonic Rock", "Slow Rock", "Big Band", "Chorus", "Easy Listening", "Acoustic",
  "Humour", "Speech", "Chanson", "Opera", "Chamber Music", "Sonata", "Symphony", "Booty Bass", "Primus", "Porn Groove",
  "Satire", "Slow Jam", "Club", "Tango", "Samba", "Folklore", "Ballad", "Power Ballad", "Rhythmic Soul", "Freestyle",
  "Duet", "Punk Rock", "Drum Solo", "A capella", "Euro-House", "Dance Hall", "Goa", "Drum & Bass", "Club-House", "Hardcore",
  "Terror", "Indie", "BritPop", "Negerpunk", "Polsk Punk", "Beat", "Christian Gangsta Rap", "Heavy Metal", "Black Metal", "Crossover",
  "Contemporary Christian", "Christian Rock", "Merengue", "Salsa", "Thrash Metal", "Anime", "Jpop", "Synthpop",
];

/** "(17)Rock", "(17)", "17" or "Rock" → "Rock". Anything else is kept as typed. */
export function normalizeGenre(raw: string): string {
  const s = raw.trim();
  if (!s) return "";
  const paren = /^\((\d{1,3})\)/.exec(s);
  if (paren) {
    const name = ID3_GENRES[Number(paren[1])];
    const rest = s.slice(paren[0].length).trim();
    return rest || name || s;
  }
  if (/^\d{1,3}$/.test(s)) return ID3_GENRES[Number(s)] ?? s;
  return s;
}

/* ── shared mutators (first writer wins — the earliest, most specific tag) ─ */

function setIfEmpty(out: AudioTags, key: TagTextField, value: string | undefined): void {
  if (!value || out[key]) return;
  (out as Record<string, unknown>)[key] = value;
}
function setCoverIfEmpty(out: AudioTags, cover: AudioTagCover | undefined, front: boolean, rank: { value: number }): void {
  if (!cover) return;
  const score = front ? 2 : 1;
  if (!out.cover || score > rank.value) {
    out.cover = cover;
    rank.value = score;
  }
}

function sniffImageMime(b: Uint8Array): string | undefined {
  if (b.length >= 3 && b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff) return "image/jpeg";
  if (b.length >= 8 && b[0] === 0x89 && b[1] === 0x50 && b[2] === 0x4e && b[3] === 0x47) return "image/png";
  if (b.length >= 6 && b[0] === 0x47 && b[1] === 0x49 && b[2] === 0x46) return "image/gif";
  if (b.length >= 12 && raw4(b, 0) === "RIFF" && raw4(b, 8) === "WEBP") return "image/webp";
  return undefined;
}

/* ── entry point ────────────────────────────────────────────────────────── */

export function parseAudioTags(input: Uint8Array): AudioTags {
  const out: AudioTags = {};
  try {
    const a = input;
    if (a.length < 4) return out;
    if (a[0] === 0x49 && a[1] === 0x44 && a[2] === 0x33) {
      parseId3v2(a, out);
      mergeId3v1(a, out); // ancient files can carry both
    } else if (a[0] === 0x66 && a[1] === 0x4c && a[2] === 0x61 && a[3] === 0x43) {
      parseFlac(a, out);
    } else if (a[0] === 0x4f && a[1] === 0x67 && a[2] === 0x67 && a[3] === 0x53) {
      parseOgg(a, out);
    } else if (a.length >= 12 && raw4(a, 4) === "ftyp") {
      parseMp4(a, out);
    } else {
      mergeId3v1(a, out); // raw MPEG frames with only a v1 tail
    }
  } catch {
    // Tag parsing must never break the upload flow — keep whatever was read.
  }
  return out;
}

/* ── ID3v2 ─────────────────────────────────────────────────────────────── */

function deunsync(data: Uint8Array): Uint8Array {
  let hits = 0;
  for (let i = 0; i + 1 < data.length; i++) if (data[i] === 0xff && data[i + 1] === 0x00) hits++;
  if (!hits) return data;
  const out = new Uint8Array(data.length - hits);
  let j = 0;
  for (let i = 0; i < data.length; i++) {
    out[j++] = data[i];
    if (data[i] === 0xff && i + 1 < data.length && data[i + 1] === 0x00) i++;
  }
  return out;
}

function parseId3v2(a: Uint8Array, out: AudioTags): void {
  const major = a[3];
  if (major < 2 || major > 4) return;
  const flags = a[5];
  const tagSize = synchsafe(a, 6);
  const end = Math.min(a.length, 10 + tagSize);
  let off = 10;
  if (flags & 0x40) {
    // extended header: v2.3 counts itself out, v2.4 counts itself in
    if (off + 4 > end) return;
    if (major === 4) off += synchsafe(a, off);
    else off += u32be(a, off) + 4;
  }
  const globalUnsync = (flags & 0x80) !== 0;
  const idLen = major === 2 ? 3 : 4;
  const headLen = major === 2 ? 6 : 10;
  const rank = { value: 0 };

  while (off + headLen <= end) {
    const id = raw4(a, off).slice(0, idLen);
    if (!/^[A-Z][A-Z0-9]{2,3}$/.test(id)) break; // padding (or garbage) — the tag is over
    const size =
      major === 2
        ? (a[off + 3] << 16) | (a[off + 4] << 8) | a[off + 5]
        : major === 4
          ? synchsafe(a, off + 4)
          : u32be(a, off + 4);
    if (size <= 0 || off + headLen + size > end) break;
    // v2.2 frames carry no flags; v2.3 keeps compression/encryption in the
    // first flag byte, v2.4 moved them (plus unsync + DLI) to the second.
    const f1 = major === 2 ? 0 : a[off + idLen + 4];
    const f2 = major === 2 ? 0 : a[off + idLen + 5];
    let data = a.subarray(off + headLen, off + headLen + size);

    const compressed = major === 4 ? (f2 & 0x08) !== 0 : major === 3 ? (f1 & 0x80) !== 0 : false;
    const encrypted = major === 4 ? (f2 & 0x04) !== 0 : major === 3 ? (f1 & 0x40) !== 0 : false;
    if (!compressed && !encrypted) {
      if (globalUnsync || (major === 4 && (f2 & 0x02) !== 0)) data = deunsync(data);
      if (major === 4 && (f2 & 0x01) !== 0 && data.length > 4) data = data.subarray(4); // data-length indicator
      if (id === "APIC" || id === "PIC") {
        setCoverIfEmpty(out, parseApic(id, data), parseApicIsFront(id, data), rank);
      } else if (id[0] === "T" && id !== "TXXX" && id !== "TXX") {
        const text = cleanText(decodeId3Text(data[0] & 0x03, data.subarray(1)));
        applyId3Text(id, text, out);
      }
    }
    off += headLen + size;
  }
}

function applyId3Text(id: string, text: string, out: AudioTags): void {
  if (!text) return;
  switch (id) {
    case "TIT2":
    case "TT2":
      setIfEmpty(out, "title", text);
      break;
    case "TPE1":
    case "TP1":
      setIfEmpty(out, "artist", text);
      break;
    case "TALB":
    case "TAL":
      setIfEmpty(out, "album", text);
      break;
    case "TCON":
    case "TCO":
      setIfEmpty(out, "genre", normalizeGenre(text));
      break;
    case "TYER":
    case "TDRC":
    case "TDRL":
    case "TDOR":
    case "TORY":
    case "TYE":
      setIfEmpty(out, "year", yearFrom(text));
      break;
    case "TBPM":
    case "TBP": {
      const n = bpmFrom(text);
      if (n != null && out.bpm == null) out.bpm = n;
      break;
    }
    case "TKEY":
    case "TKE":
      setIfEmpty(out, "musicalKey", text.replace(/\0.*$/, "").trim());
      break;
    case "TRCK":
    case "TRK": {
      const n = trackFrom(text);
      if (n != null && out.track == null) out.track = n;
      break;
    }
  }
}

function parseApicIsFront(id: string, data: Uint8Array): boolean {
  // picture type byte: APIC = enc(1) mime(cstr) type(1); PIC = enc(1) fmt(3) type(1)
  try {
    if (id === "PIC") return data[4] === 3;
    let p = 1;
    while (p < data.length && data[p] !== 0) p++;
    return data[p + 1] === 3;
  } catch {
    return false;
  }
}

function parseApic(id: string, data: Uint8Array): AudioTagCover | undefined {
  if (data.length < 6) return undefined;
  const enc = data[0] & 0x03;
  let p = 1;
  let mime = "";
  if (id === "PIC") {
    const fmt = latin1(data.subarray(p, p + 3)).toLowerCase();
    p += 3;
    mime = fmt.includes("png") ? "image/png" : fmt.includes("gif") ? "image/gif" : "image/jpeg";
  } else {
    let q = p;
    while (q < data.length && data[q] !== 0) q++;
    mime = latin1(data.subarray(p, q)).trim();
    p = q + 1;
    if (mime === "-->") return undefined; // a link, not image bytes
  }
  if (p >= data.length) return undefined;
  p++; // picture type byte
  // Description: encoded, NUL-terminated. UTF-16 ends on two zero bytes —
  // a byte-wise scan for the NUL run is alignment-safe and, because U+0000
  // terminates text anyway, cannot cut inside real content.
  if (enc === 1 || enc === 2) {
    while (p + 1 < data.length && !(data[p] === 0 && data[p + 1] === 0)) p++;
    p += 2;
  } else {
    while (p < data.length && data[p] !== 0) p++;
    p += 1;
  }
  const image = data.subarray(Math.min(p, data.length));
  if (image.length < 8) return undefined;
  const resolved = sniffImageMime(image) ?? (mime.startsWith("image/") ? mime : undefined);
  if (!resolved) return undefined;
  return { data: image.slice(), mime: resolved };
}

/* ── ID3v1 (file tail) ──────────────────────────────────────────────────── */

function mergeId3v1(a: Uint8Array, out: AudioTags): void {
  if (a.length < 128) return;
  const p = a.length - 128;
  if (a[p] !== 0x54 || a[p + 1] !== 0x41 || a[p + 2] !== 0x47) return; // "TAG"
  const field = (from: number, to: number) => cleanText(latin1(a.subarray(p + from, p + to)));
  setIfEmpty(out, "title", field(3, 33));
  setIfEmpty(out, "artist", field(33, 63));
  setIfEmpty(out, "album", field(63, 93));
  setIfEmpty(out, "year", yearFrom(field(93, 97)));
  const genre = a[p + 127];
  if (genre < ID3_GENRES.length) setIfEmpty(out, "genre", ID3_GENRES[genre]);
  // v1.1: track number in the comment field's last byte
  if (a[p + 125] === 0 && a[p + 126] !== 0 && out.track == null) out.track = a[p + 126];
}

/* ── MP4 / M4A ─────────────────────────────────────────────────────────── */

function forEachAtom(a: Uint8Array, start: number, end: number, cb: (type: string, bodyStart: number, bodyEnd: number) => void): void {
  let pos = start;
  while (pos + 8 <= end) {
    let size = u32be(a, pos);
    const type = raw4(a, pos + 4);
    let header = 8;
    if (size === 1) {
      if (pos + 16 > end) return;
      const hi = u32be(a, pos + 8);
      const lo = u32be(a, pos + 12);
      size = hi * 4294967296 + lo;
      header = 16;
    } else if (size === 0) {
      size = end - pos;
    }
    if (size < header) return;
    if (pos + size > end) size = end - pos; // tolerate a sloppy tail
    cb(type, pos + header, pos + size);
    pos += size;
  }
}

function parseMp4(a: Uint8Array, out: AudioTags): void {
  const rank = { value: 0 };
  forEachAtom(a, 0, a.length, (t0, s0, e0) => {
    if (t0 !== "moov") return;
    forEachAtom(a, s0, e0, (t1, s1, e1) => {
      if (t1 !== "udta") return;
      forEachAtom(a, s1, e1, (t2, s2, e2) => {
        if (t2 !== "meta") return;
        forEachAtom(a, s2 + 4, e2, (t3, s3, e3) => {
          // `meta` carries 4 version/flags bytes before its child atoms
          if (t3 !== "ilst") return;
          forEachAtom(a, s3, e3, (item, iStart, iEnd) => {
            forEachAtom(a, iStart, iEnd, (t4, s4, e4) => {
              if (t4 !== "data" || e4 - s4 < 8) return;
              const dataType = u32be(a, s4) & 0xffffff;
              const value = a.subarray(s4 + 8, e4);
              applyMp4Item(item, dataType, value, out, rank);
            });
          });
        });
      });
    });
  });
}

function applyMp4Item(item: string, dataType: number, value: Uint8Array, out: AudioTags, rank: { value: number }): void {
  switch (item) {
    case "\u00a9nam":
      setIfEmpty(out, "title", cleanText(utf8(value)));
      break;
    case "\u00a9ART":
      setIfEmpty(out, "artist", cleanText(utf8(value)));
      break;
    case "aART":
      setIfEmpty(out, "artist", cleanText(utf8(value))); // album-artist fallback
      break;
    case "\u00a9alb":
      setIfEmpty(out, "album", cleanText(utf8(value)));
      break;
    case "\u00a9gen":
      setIfEmpty(out, "genre", normalizeGenre(cleanText(utf8(value))));
      break;
    case "gnre": {
      const idx = u16be(value, 0); // genre index + 1
      setIfEmpty(out, "genre", ID3_GENRES[idx - 1]);
      break;
    }
    case "\u00a9day":
      setIfEmpty(out, "year", yearFrom(cleanText(utf8(value))));
      break;
    case "tmpo": {
      const n = value.length >= 4 ? u32be(value, 0) : u16be(value, 0);
      if (out.bpm == null && n >= 30 && n <= 300) out.bpm = n;
      break;
    }
    case "trkn": {
      if (out.track == null && value.length >= 4) out.track = u16be(value, 2);
      break;
    }
    case "covr": {
      const mime = dataType === 14 ? "image/png" : dataType === 13 ? "image/jpeg" : sniffImageMime(value);
      if (mime) setCoverIfEmpty(out, { data: value.slice(), mime }, true, rank);
      break;
    }
  }
}

/* ── FLAC ──────────────────────────────────────────────────────────────── */

function parseFlac(a: Uint8Array, out: AudioTags): void {
  const rank = { value: 0 };
  let off = 4;
  for (let guard = 0; guard < 64 && off + 4 <= a.length; guard++) {
    const last = (a[off] & 0x80) !== 0;
    const type = a[off] & 0x7f;
    const len = (a[off + 1] << 16) | (a[off + 2] << 8) | a[off + 3];
    const body = a.subarray(off + 4, Math.min(a.length, off + 4 + len));
    if (type === 4) parseVorbisComments(body, out, rank);
    else if (type === 6) setCoverIfEmpty(out, parsePictureBlock(body), pictureIsFront(body), rank);
    off += 4 + len;
    if (last) break;
  }
}

function pictureIsFront(body: Uint8Array): boolean {
  return body.length >= 4 && u32be(body, 0) === 3;
}

/** FLAC PICTURE block — also the payload of OGG's METADATA_BLOCK_PICTURE. */
function parsePictureBlock(body: Uint8Array): AudioTagCover | undefined {
  try {
    if (body.length < 32) return undefined;
    let off = 4; // picture type
    const mimeLen = u32be(body, off);
    off += 4;
    const mime = latin1(body.subarray(off, off + mimeLen));
    off += mimeLen;
    const descLen = u32be(body, off);
    off += 4 + descLen;
    off += 16; // width, height, depth, colors
    const dataLen = u32be(body, off);
    off += 4;
    const data = body.subarray(off, off + dataLen);
    if (data.length < 8) return undefined;
    const resolved = sniffImageMime(data) ?? (mime.startsWith("image/") ? mime : undefined);
    if (!resolved) return undefined;
    return { data: data.slice(), mime: resolved };
  } catch {
    return undefined;
  }
}

/* ── Vorbis comments (FLAC blocks + OGG audio headers) ──────────────────── */

function parseVorbisComments(body: Uint8Array, out: AudioTags, rank: { value: number }): void {
  let off = 0;
  const vendorLen = u32le(body, off);
  off += 4 + vendorLen;
  if (off + 4 > body.length) return;
  const count = u32le(body, off);
  off += 4;
  for (let i = 0; i < count && off + 4 <= body.length; i++) {
    const len = u32le(body, off);
    off += 4;
    const entry = utf8(body.subarray(off, off + len));
    off += len;
    const eq = entry.indexOf("=");
    if (eq <= 0) continue;
    const key = entry.slice(0, eq).trim().toLowerCase().replace(/-/g, "_");
    const value = cleanText(entry.slice(eq + 1));
    if (!value) continue;
    switch (key) {
      case "title":
        setIfEmpty(out, "title", value);
        break;
      case "artist":
        setIfEmpty(out, "artist", value);
        break;
      case "album":
        setIfEmpty(out, "album", value);
        break;
      case "genre":
        setIfEmpty(out, "genre", normalizeGenre(value));
        break;
      case "date":
      case "year":
        setIfEmpty(out, "year", yearFrom(value));
        break;
      case "bpm":
      case "tempo": {
        const n = bpmFrom(value);
        if (n != null && out.bpm == null) out.bpm = n;
        break;
      }
      case "initialkey":
      case "musical_key":
      case "key":
        setIfEmpty(out, "musicalKey", value);
        break;
      case "tracknumber":
      case "track": {
        const n = trackFrom(value);
        if (n != null && out.track == null) out.track = n;
        break;
      }
      case "metadata_block_picture": {
        const block = decodeBase64(value);
        setCoverIfEmpty(out, parsePictureBlock(block), pictureIsFront(block), rank);
        break;
      }
    }
  }
}

function decodeBase64(b64: string): Uint8Array {
  const clean = b64.replace(/[^A-Za-z0-9+/=]/g, "");
  const bin = atob(clean);
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out;
}

/* ── OGG (Vorbis / Opus) ───────────────────────────────────────────────── */

function parseOgg(a: Uint8Array, out: AudioTags): void {
  const rank = { value: 0 };
  let off = 0;
  let packet: Uint8Array = new Uint8Array(0);
  let packetLen = 0;
  for (let page = 0; page < 256 && off + 27 <= a.length; page++) {
    if (raw4(a, off) !== "OggS") break;
    const segCount = a[off + 26];
    const segTable = off + 27;
    if (segTable + segCount > a.length) break;
    let pos = segTable + segCount;
    for (let s = 0; s < segCount; s++) {
      const segLen = a[segTable + s];
      if (pos + segLen > a.length) return;
      if (packetLen + segLen > packet.length) {
        const grown = new Uint8Array(Math.max(packetLen + segLen, packet.length * 2 || 4096));
        grown.set(packet.subarray(0, packetLen));
        packet = grown;
      }
      packet.set(a.subarray(pos, pos + segLen), packetLen);
      packetLen += segLen;
      pos += segLen;
      if (segLen < 255) {
        const done = handleOggPacket(packet.subarray(0, packetLen), out, rank);
        packetLen = 0;
        if (done) return; // comment header parsed — nothing else to find
      }
    }
    off = pos;
  }
}

/** Returns true once the comment packet has been parsed (parsing can stop). */
function handleOggPacket(packet: Uint8Array, out: AudioTags, rank: { value: number }): boolean {
  if (packet.length < 8) return false;
  const head6 = String.fromCharCode(packet[1], packet[2], packet[3], packet[4], packet[5], packet[6]);
  if (packet[0] === 0x03 && head6 === "vorbis") {
    parseVorbisComments(packet.subarray(7), out, rank);
    return true;
  }
  const head8 = String.fromCharCode(packet[0], packet[1], packet[2], packet[3], packet[4], packet[5], packet[6], packet[7]);
  if (head8 === "OpusTags") {
    parseVorbisComments(packet.subarray(8), out, rank);
    return true;
  }
  return false;
}
