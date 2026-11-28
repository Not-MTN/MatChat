/**
 * Is this name real, or file residue?
 *
 * The catalog upload form feeds detected names through here before trusting
 * them: `ekxoo91.mp3`, `track01`, `Untitled`, `IMG_20240101_123456` and
 * friends are treated as *not found* — the form then searches for the real
 * name online and, failing that, asks the uploader. A name that passes this
 * check is never second-guessed.
 *
 * Precision over recall, deliberately: real artist and track names are weird
 * ("blink-182", "M83", "U2", "3 Doors Down", "!!!", "Untitled (How Does It
 * Feel)"), so every rule below is anchored to a shape that real names don't
 * use — pure numbers, explicit placeholders, file artifacts, hex hashes, and
 * random letter-digit stems with unpronounceable clusters. `npm run
 * verify:track-lookup` pins both the positives and the near-miss negatives.
 */

/** Placeholders, optionally suffixed with counts: "untitled", "track 01", "demo-2". */
const PLACEHOLDER =
  /^(untitled|unknown|unnamed|none|null|n\/?a|tbd|undefined|placeholder|no name|no title|no artist|track|song|music|audio|file|recording|record|call|voice\s*memo|voice\s*message|voice\s*note|voice\s*recording|new\s*recording|memo|clip|sample|test|demo|temp|tmp|temp\s*file|final|mix|master|copy|download|stream|input|output|data|blob|hello|world|foo|bar|asdf|qwer|qwerty|xyz|lorem|ipsum|xxx|yyy|zzz|shit|fuck|junk|garbage|random|misc|stuff)([\s._-]*\d+|\s*\(\d+\))*$/;

/** "Unknown Artist" and friends. */
const PLACEHOLDER_PHRASE = /^unknown\s+(artist|title|album|track|song|band|album\s*artist)$/;

/** Camera/phone file residue: "IMG_20240101_123456", "rec 0001", "audio03". */
const FILE_ARTIFACT =
  /^(img|vid|vids|dsc|dcim|mvi|pxl|rec|audio|track|clip|mov|mp4|mp3|m4a|wav|aac|m4b|flac|ogg|wma|webm|jpeg|jpg|png|screenshot|screen\s*shot|photo|video)([\s._-]*\d+)+$/;

/** "download (1)", "Copy", "voice" — named but content-free. */
const NAMED_FILE = /^(download|audio|video|song|track|music|file|voice|call|screen\s*recording|recording|voice\s*recording|copy)(\s*\(\d+\)|[\s._-]*\d+)*$/;

/** Pure numbers: "01", "(3)", "20240115". Years and counts are not names. */
const PURE_NUMBER = /^\(?\d{1,8}\)?$/;

/** Hex hashes: "deadbeef", "5f3a2b1c". (>= 8 so real words made of a-f letters survive.) */
const HEX_HASH = /^[a-f0-9]{8,}$/;

/** Punctuation and symbol spam: "----", "!!!", "????". */
const SYMBOL_SPAM = /^[\W_]+$/;

/** Repeated-character spam: "aaaa", "1111". */
const REPEATED_CHAR = /^(.)\1{3,}$/;

/** URL / e-mail / extension remnants. */
const CONTACT_INFO = /^(https?:\/\/|www\.|mailto:|\S+@\S+\.\S+$)/;
const EXTENSION_REMNANT = /\.(mp3|m4a|aac|ogg|flac|wav|wma|mp4|webm|mov|m4b|jpg|jpeg|png|gif|webp)\s*$/;

/**
 * Random stems welded to digits: "ekxoo91", "xqztr77" — letters followed by a
 * digit run, where the letters contain a cluster no language puts next to each
 * other. Real names with digits ("blink182", "M83", "Zero7") stay: "blink"
 * has no rare cluster and M83/Zero7 are too short for the shape.
 */
const RANDOM_STEM = /^[a-z]{5,}\d{2,}$/;
const RARE_CLUSTER = /[jqvxzkwx]{2}/;

/** Digits woven through the letters with no structure: "a1b2c3", "x9y8z7w6".
 * Three separate digit *runs* interleaved with letters — "blink182" (one run)
 * is a real name, "a1b2c3" is noise. Counted in code; a regex lookahead counts
 * single digits and would eat "blink182". */
function digitWeave(t: string): boolean {
  if (!/^[a-z0-9]{6,}$/.test(t)) return false;
  return (t.match(/\d+/g)?.length ?? 0) >= 3;
}

/**
 * Trailing qualifiers that make a placeholder look like a real title:
 * "Track 01 (Intro)", "Untitled (Demo 2)". NOT generic parentheses —
 * "(How Does It Feel)" and "(I Can't Get No)" are part of real titles.
 */
const GENERIC_QUALIFIER =
  /\s*\((intro|outro|interlude|edit|mix|version|demo|live|explicit|clean|censored|remaster(ed)?(\s*version)?|bonus(\s*track)?|pt\.?\s*\d+|part\s*\d+|mono|stereo|radio|extended|acoustic|instrumental|karaoke|unplugged|reprise|feat\.?[^)]*|\d+)\)\s*$/;

function junkShape(t: string): boolean {
  return (
    PLACEHOLDER.test(t) ||
    PLACEHOLDER_PHRASE.test(t) ||
    FILE_ARTIFACT.test(t) ||
    NAMED_FILE.test(t) ||
    PURE_NUMBER.test(t) ||
    HEX_HASH.test(t) ||
    SYMBOL_SPAM.test(t) ||
    REPEATED_CHAR.test(t) ||
    CONTACT_INFO.test(t) ||
    EXTENSION_REMNANT.test(t) ||
    digitWeave(t) ||
    (RANDOM_STEM.test(t) && RARE_CLUSTER.test(t.slice(0, t.search(/\d/))))
  );
}

/**
 * True when the name is empty or obviously not a real song/artist/album name.
 * Never throws; treats any doubt in the name's favour.
 */
export function looksLikeJunkName(raw: string): boolean {
  const s = raw.replace(/\s+/g, " ").trim();
  if (s.length < 2) return true;
  const t = s.toLowerCase();
  if (junkShape(t)) return true;
  // Try once more with generic "(Intro)"-style qualifiers stripped — but only
  // if stripping changed anything, so "Untitled (How Does It Feel)" (whose
  // parenthetical is NOT generic) keeps its real title.
  let stripped = t;
  for (let i = 0; i < 2; i++) {
    const next = stripped.replace(GENERIC_QUALIFIER, "").trim();
    if (next === stripped) break;
    stripped = next;
  }
  return stripped !== t && junkShape(stripped);
}

/** Usable as a catalog name / a lookup anchor: non-empty and not file residue. */
export function isUsableName(raw: string | undefined | null): boolean {
  const s = (raw ?? "").trim();
  return s.length >= 2 && !looksLikeJunkName(s);
}
