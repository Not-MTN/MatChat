/**
 * Parsing of the inline entities MatChat recognises inside message text:
 * @mentions, #hashtags, links and formatting spans.
 *
 * This module is deliberately dependency-free and shared by both sides:
 *   • the server parses mentions when a message is sent, to decide who gets
 *     notified even in a muted chat;
 *   • the client parses the same text to render the highlights.
 *
 * If the two used different rules a message could highlight a mention that
 * never notified anyone (or worse, notify someone with nothing highlighted), so
 * there is exactly one implementation and both import it.
 *
 * Precedence is formatting spans → links → mentions/hashtags, and each step
 * exists for a reason:
 *
 *   • FORMATTING FIRST, because a span's closing marker sits directly against
 *     whatever precedes it — very often a URL. `*`, `~` and `_` are legal URL
 *     code points, so a URL pass that ran first would swallow the `**` of
 *     `**bold https://x.io**` into the href (a dead link) and split the span
 *     into literal marker text. For a spoiler that split is a privacy leak:
 *     `||secret https://x.io/a||` would hand its sealed content to
 *     `plainTextOf`, i.e. to the chat-list preview, the lock screen, search
 *     results and export. Parsing spans first means the URL is tokenized
 *     INSIDE the span, where its trailing marker has already been consumed.
 *   • LINKS BEFORE MENTIONS, because a URL like `https://example.com/@bob`
 *     contains an `@` that the mention rule would happily turn into a ping.
 *     Looking for entities only in the text between links means a link is
 *     never also a mention, on the server and in the client at once.
 */

/** Usernames are the same shape the registration validator allows. */
const USERNAME_CHARS = "a-zA-Z0-9_";

/**
 * A mention/hashtag only counts at a word boundary, so an email address
 * (`a@b.com`) and a CSS colour (`#fff` inside `x#fff`) do not become entities.
 * The leading group is checked and then given back to the caller as text.
 */
const ENTITY_RE = new RegExp(
  `(^|[^${USERNAME_CHARS}@#])([@#])([${USERNAME_CHARS}]{1,64})`,
  "g"
);

/**
 * Inline formatting spans: an opener, some non-empty single-line content, and
 * the SAME delimiter closing it (the backreference is what stops `**a__` from
 * being read as bold). Lazy so the closest closer wins, and newline-free so a
 * stray `**` on one line cannot swallow the rest of the message.
 *
 * `**`, `__`, `~~` and `||` are unambiguous delimiters; `` ` `` is a single
 * backtick, which is the Telegram-style inline-code marker.
 */
const FORMAT_RE = /(\*\*|__|~~|\|\||`)([^\n]+?)\1/g;

const FORMAT_KIND: Record<string, "bold" | "italic" | "strike" | "code" | "spoiler"> = {
  "**": "bold",
  __: "italic",
  "~~": "strike",
  "`": "code",
  "||": "spoiler",
};

/**
 * Schemes MatChat will ever turn into a clickable element.
 *
 * Everything else — `javascript:`, `data:`, `vbscript:`, `file:`, custom app
 * schemes — stays as plain text, which is the only safe handling for text that
 * was typed by another user. A message renderer that "just" sets href from
 * whatever follows a colon is an XSS sink with a nicer name.
 */
const CLICKABLE_PROTOCOLS = new Set(["http:", "https:"]);

/**
 * URL-ish runs: an explicit http(s) scheme, a `www.` host, or a bare hostname
 * with a dot in it. Trailing punctuation is trimmed afterwards, not here, so
 * "check https://x.io/a." does not swallow the full stop into the link.
 *
 * The lead class is the set of characters a URL may legally *start* after:
 * whitespace, the usual bracket shapes, the colon of "here: https://…", and an
 * opening quote. Nothing that can appear inside the target is allowed to begin a
 * match, which is what stops `bob@x.io` (a lead of `@`) from being read as a
 * link to `x.io`.
 */
const URL_RE =
  /(^|[\s(<[:>"'])(https?:\/\/[^\s<>"'`]+|www\.[^\s<>"'`]+|[a-z0-9\u00a1-\uffff][a-z0-9\u00a1-\uffff.-]*\.[a-z\u00a1-\uffff]{2,}(?::\d{2,5})?(?:\/[^\s<>"'`]*)?)/gi;

/**
 * Dots that are far more likely to end a filename than a domain.
 *
 * Without this list, `report.pdf`, `notes.md` and `archive.tar` become links to
 * hosts that do not exist — and a link the user cannot unsee is worse than no
 * link. Deliberately short: it only needs to cover the extensions people
 * actually type in a chat.
 */
const LOOKS_LIKE_A_FILENAME = new Set([
  "md", "txt", "pdf", "png", "jpg", "jpeg", "gif", "webp", "avif", "svg", "ico",
  "mp3", "mp4", "m4a", "mov", "webm", "wav", "ogg", "opus",
  "zip", "tar", "gz", "bz2", "7z", "rar",
  "js", "jsx", "ts", "tsx", "py", "rb", "go", "rs", "java", "php", "swift", "kt",
  "json", "yaml", "yml", "toml", "xml", "html", "htm", "css", "scss", "csv", "tsv",
  "sql", "sh", "zsh", "bash", "ps1", "bat", "lock", "log", "ini", "conf", "env",
  "ttf", "otf", "woff", "woff2", "eot", "dmg", "exe", "msi", "apk", "iso", "img",
]);

export type EntityToken =
  | { kind: "text"; value: string }
  | { kind: "mention"; value: string; username: string }
  | { kind: "hashtag"; value: string; tag: string }
  /**
   * A detected URL. `href` is present only when the target is safe to click —
   * a link with `safe: false` must be rendered as text, and there is
   * deliberately no href to hang markup off.
   */
  | {
      kind: "link";
      value: string;
      url: string;
      /** Host as the browser will resolve it (punycode for IDN, lower-cased). */
      host: string;
    }
  /**
   * Inline formatting, written in the Telegram-style markers the app's users
   * expect: `**bold**`, `__italic__`, `~~strike~~`, `` `code` `` and
   * `||spoiler||`.
   *
   * `value` is the whole span INCLUDING its markers, so joining every token's
   * `value` still reproduces the input exactly (the lossless invariant the rest
   * of this module — and scripts/verify.ts — depends on). `inner` is the span's
   * content tokenized again, so a mention or a link INSIDE a bold span still
   * resolves: `**ping @bob**` is bold AND notifies bob.
   */
  | { kind: "bold"; value: string; inner: EntityToken[] }
  | { kind: "italic"; value: string; inner: EntityToken[] }
  | { kind: "strike"; value: string; inner: EntityToken[] }
  | { kind: "code"; value: string; inner: EntityToken[] }
  /**
   * A tap-to-reveal span. The inner text is withheld from the chat-list preview,
   * push previews, search-result text and (when it exists) chat export — every
   * surface that shows the message without the reveal interaction — via
   * `plainTextOf`.
   */
  | { kind: "spoiler"; value: string; inner: EntityToken[] };

/**
 * Characters that end a sentence more often than they appear inside a URL.
 *
 * `)` is NOT in here on purpose: a balanced pair is part of the target
 * (Wikipedia's `Rocket_(crab)` is the classic case), so a trailing close paren
 * is removed only by the balance rule below, which can see both halves.
 */
const TRAILING_JUNK = /[,;:!?.'"`\]]+$/;

/**
 * Trailing runs of the app's own two-character formatting delimiters.
 *
 * `*`, `~` and `_` are legal URL code points, so a stray or unmatched closer
 * directly after a link (`see https://x.io/a**`) is swallowed by the URL regex
 * and ends up inside the href — a link to a host or path that does not exist.
 * A URL is essentially never *meant* to end in `**`, `~~`, `__` or `||`, so
 * those pairs are trimmed like sentence punctuation. Single characters are NOT
 * trimmed: `/~user` and `/file_` are real URL shapes. Span delimiters that DID
 * pair up never reach here — the formatting pass consumes them before the URL
 * pass runs (see the module header).
 */
const TRAILING_MARKERS = /(?:\*\*|~~|__|\|\|)+$/;

/**
 * Trim sentence punctuation and stray formatting closers off the end of a
 * candidate, and balance parentheses (so "(see https://x.io/a_(b))" keeps its
 * closing paren in the URL only if the URL itself opened one).
 */
function trimTail(candidate: string): string {
  let out = candidate;
  for (;;) {
    const next = out.replace(TRAILING_JUNK, "").replace(TRAILING_MARKERS, "");
    // A URL may legitimately end in "." for a FQDN, but never in ",!" — those
    // are sentence marks. Only strip when something was actually removed; the
    // loop also handles interleavings like `https://x.io/a**.` (junk, marker,
    // then junk again once the marker is gone).
    if (next === out) break;
    out = next;
  }
  // An unbalanced trailing ")" is prose, not part of the link. Markdown image
  // and link syntax both wrap targets in parentheses, which is how this shape
  // shows up in chat: ![x](https://a.io/b) → the last ")" belongs to us.
  while (out.endsWith(")") && countChar(out, "(") < countChar(out, ")")) {
    out = out.slice(0, -1);
  }
  // A bare domain at the end of a sentence keeps a FQDN-style dot only if the
  // text really wrote two of them; one dot is the full stop.
  if (!/:\/\//.test(out) && out.endsWith(".") && !out.endsWith("..")) out = out.slice(0, -1);
  return out;
}

function countChar(s: string, ch: string): number {
  let n = 0;
  for (let i = 0; i < s.length; i++) if (s[i] === ch) n++;
  return n;
}

/**
 * Whether a match's left context actually permits a link there.
 *
 * Two shapes need this, and both are false positives that a lead-character class
 * alone cannot express:
 *
 *   • `blob:https://x.io/abc`, `filesystem:https://…`, `view-source:https://…` —
 *     the *outer* scheme is the one the browser would use, and it is not one we
 *     allow. A regex sees the inner `https://` and happily links it. Rejected by
 *     looking at what precedes the colon: a word character there means the colon
 *     is terminating a scheme, not a sentence.
 *   • `alert(document.cookie)` inside prose — a bracket is a legal lead for a
 *     *scheme-ful* URL ("(see https://x.io/a)") but a bare host after an opening
 *     bracket is far more likely to be `f(x.y)` or `list[a.b]` than a domain, so
 *     bare hosts require a word-ish boundary instead.
 */
/** What may sit immediately before a schemeless host for it to count as a link. */
const BARE_HOST_LEADS = new Set(["", " ", "\t", "\n", "\r", ":", ")", "]", ">", '"', "'", "\u201d", "\u00bb"]);

function leadAllows(candidate: string, lead: string, text: string, at: number): boolean {
  const hasScheme = /^[a-z][a-z0-9+.-]*:/i.test(candidate);
  if (lead === ":") {
    const before = at > 0 ? text[at - 1]! : "";
    if (/[a-z0-9+.-]/i.test(before)) return false; // `blob:https://…`
    return true;
  }
  // A bare host (no scheme) is only believed after prose has ended. A space, a
  // sentence colon or a CLOSING bracket are all such boundaries; an opening one
  // means the text is `f(x.y)` or `list[a.b]`, not a link.
  if (!hasScheme && !BARE_HOST_LEADS.has(lead)) return false;
  return true;
}

/**
 * Turn a trimmed candidate into an absolute URL, or null when it is not
 * clickable.
 *
 * `new URL` is the parser — not a regex — because the security-relevant parts
 * (protocol, host, embedded credentials) are exactly the parts hand-rolled URL
 * matching gets wrong.
 */
export function safeLinkUrl(
  candidate: string
): { url: string; host: string; mailto?: boolean } | null {
  const value = candidate.trim();
  if (!value) return null;

  const hasScheme = /^[a-z][a-z0-9+.-]*:/i.test(value);
  if (hasScheme) {
    let parsed: URL;
    try {
      parsed = new URL(value);
    } catch {
      return null; // A made-up scheme with an unparseable remainder: plain text.
    }
    if (!CLICKABLE_PROTOCOLS.has(parsed.protocol)) return null;
    // `http://apple.com@evil.io/` renders as "apple.com" in a status bar and
    // navigates to evil.io. The credentials syntax is legal, so this is not a
    // parse failure to ignore — it is a spoof.
    if (parsed.username || parsed.password) return null;
    if (!parsed.hostname || parsed.hostname === "") return null;
    return { url: parsed.href, host: parsed.hostname };
  }

  // No scheme: only a host-shaped string, and only one that does not look like
  // a filename. `www.` and dotted hosts get https:// prepended, which is what
  // the user means and what a browser would do.
  const hostEnd = value.search(/[\/]/);
  const hostPart = hostEnd === -1 ? value : value.slice(0, hostEnd);
  const portless = hostPart.replace(/:\d{2,5}$/, "");
  const tld = portless.includes(".") ? portless.slice(portless.lastIndexOf(".") + 1) : "";
  if (!tld || tld.length < 2 || tld.length > 24 || /[^a-z\u00a1-\uffff]/i.test(tld)) return null;
  if (LOOKS_LIKE_A_FILENAME.has(tld.toLowerCase())) return null;
  if (portless.startsWith(".") || portless.endsWith(".")) return null;

  let parsed: URL;
  try {
    parsed = new URL(`https://${value}`);
  } catch {
    return null;
  }
  if (parsed.protocol !== "https:") return null;
  if (parsed.username || parsed.password) return null;
  return { url: parsed.href, host: parsed.hostname };
}

/**
 * Mentions and hashtags inside a run of plain text, appended to `tokens`.
 *
 * Hoisted out of `tokenizeMessage` because formatting spans recurse into their
 * inner text, and a mention inside `**@bob**` must resolve exactly like a bare
 * `@bob` — one implementation, called from every depth.
 */
function pushEntities(segment: string, tokens: EntityToken[]): void {
  let pos = 0;
  for (const match of segment.matchAll(ENTITY_RE)) {
    const [, lead, sigil, word] = match;
    const start = (match.index ?? 0) + lead.length;
    if (start > pos) tokens.push({ kind: "text", value: segment.slice(pos, start) });
    const value = `${sigil}${word}`;
    tokens.push(
      sigil === "@"
        ? { kind: "mention", value, username: word.toLowerCase() }
        : { kind: "hashtag", value, tag: word.toLowerCase() }
    );
    pos = start + value.length;
  }
  if (pos < segment.length) tokens.push({ kind: "text", value: segment.slice(pos) });
}

/**
 * Split message text into plain runs and entity tokens, in order.
 *
 * Returns tokens rather than markup so the renderer stays in the component
 * layer and this module can be used on the server too.
 *
 * Order of work: formatting spans first, then links, then mentions/hashtags in
 * the leftovers — the precedence and its two reasons are on the module header.
 * A span wraps its inner text and re-tokenizes it (bounded: `depth` stops
 * nesting after one level), so `**@bob**` is both bold and a mention and
 * `**see https://x.io**` is both bold and a clean, clickable link. A link
 * candidate that turns out not to be clickable is emitted as text and its
 * contents are still scanned for mentions — so `https://x.io/@bob` never pings
 * bob, but a bare "@bob" in the same message still does.
 */
export function tokenizeMessage(text: string, depth = 0): EntityToken[] {
  const tokens: EntityToken[] = [];

  // A run with no formatting in it: links first, mentions/hashtags only in the
  // text between them. Span closers were consumed by the formatting pass below
  // before this ever runs, so a URL cannot swallow the `**` it ends against
  // (and trimTail drops a stray, unpaired closer rather than put it in the href).
  const pushPlain = (segment: string) => {
    let cursor = 0;
    for (const match of segment.matchAll(URL_RE)) {
      const lead = match[1] ?? "";
      const candidate = match[2] ?? "";
      const at = match.index ?? 0;
      if (!leadAllows(candidate, lead, segment, at)) continue;
      const trimmed = trimTail(candidate);
      if (!trimmed) continue;
      const parsed = safeLinkUrl(trimmed);
      if (!parsed) continue; // not clickable: the entity pass will render it as text

      const start = at + lead.length;
      if (start > cursor) pushEntities(segment.slice(cursor, start), tokens);
      tokens.push({ kind: "link", value: trimmed, url: parsed.url, host: parsed.host });
      cursor = start + trimmed.length;
    }
    if (cursor < segment.length) pushEntities(segment.slice(cursor), tokens);
  };

  if (depth >= 2) {
    // One level of nesting is enough; deeper stacks of markers are rendered
    // as their inner tokens without honouring another layer of delimiters.
    // Links still resolve at every depth.
    pushPlain(text);
    return mergeAdjacentText(tokens);
  }

  // The formatting pass sees the WHOLE text before any URL is looked for:
  // `**bold https://x.io**` is one span with a clean link inside it, not a
  // dead href of `https://x.io**` between two runs of literal marker text —
  // and, the part that matters, a spoiler whose content ends in a URL stays
  // sealed for plainTextOf instead of leaking into previews and push.
  let pos = 0;
  for (const match of text.matchAll(FORMAT_RE)) {
    const before = text.slice(pos, match.index ?? 0);
    if (before) pushPlain(before);
    const full = match[0];
    const inner = match[2] ?? "";
    const kind = FORMAT_KIND[match[1]!];
    tokens.push({ kind, value: full, inner: tokenizeMessage(inner, depth + 1) });
    pos = (match.index ?? 0) + full.length;
  }
  if (pos < text.length) pushPlain(text.slice(pos));
  return mergeAdjacentText(tokens);
}

/** Every token in `tokens`, recursing into formatting spans' inner text. */
function* walkTokens(tokens: EntityToken[]): Iterable<EntityToken> {
  for (const token of tokens) {
    yield token;
    if ("inner" in token) yield* walkTokens(token.inner);
  }
}

/**
 * The text with formatting markers removed and spoiler content replaced by the
 * literal word "Spoiler".
 *
 * This is the one function every surface that shows a message WITHOUT the
 * reveal interaction must go through — chat-list previews, push previews,
 * search-result text and chat export — so `||guess what I know||` can never
 * appear on a lock screen or in a file someone forwards.
 */
export function plainTextOf(text: string | null | undefined): string {
  if (!text) return "";
  let out = "";
  // Deliberately NOT the walkTokens helper: a spoiler's inner text must not be
  // reached here (that is the whole point), while mentions/hashtags/links inside
  // a spoiler DO have to resolve for notifications and rendering. Two different
  // walks, one rule each.
  const walk = (tokens: EntityToken[]): void => {
    for (const token of tokens) {
      if (token.kind === "spoiler") {
        out += "Spoiler";
        continue;
      }
      if ("inner" in token) {
        walk(token.inner);
        continue;
      }
      out += token.value;
    }
  };
  walk(tokenizeMessage(text));
  return out;
}

/**
 * Two neighbouring text runs are one run.
 *
 * A rejected candidate can leave `text` on both sides of where a link token was
 * going to be; merging them keeps the renderer's keys stable and stops an empty
 * span from appearing in the DOM between two halves of a word.
 */
function mergeAdjacentText(tokens: EntityToken[]): EntityToken[] {
  const out: EntityToken[] = [];
  for (const token of tokens) {
    const prev = out[out.length - 1];
    if (prev && prev.kind === "text" && token.kind === "text") {
      out[out.length - 1] = { kind: "text", value: prev.value + token.value };
    } else {
      out.push(token);
    }
  }
  return out;
}

/** The distinct clickable URLs in `text`, in first-seen order. */
export function linksIn(text: string | null | undefined): string[] {
  if (!text) return [];
  const found = new Set<string>();
  for (const token of walkTokens(tokenizeMessage(text))) {
    if (token.kind === "link") found.add(token.url);
  }
  return [...found];
}

/**
 * The distinct usernames mentioned in `text`, lower-cased.
 *
 * Callers must still resolve these against the chat's actual membership — a
 * mention of someone who is not in the room is just text, and treating it as a
 * notification target would let anyone ping any user by name. A mention inside
 * a formatting span (`**@bob**`) counts too, so bold text cannot be used to
 * dodge a notification.
 */
export function mentionedUsernames(text: string | null | undefined): string[] {
  if (!text) return [];
  const found = new Set<string>();
  for (const token of walkTokens(tokenizeMessage(text))) {
    if (token.kind === "mention") found.add(token.username);
  }
  return [...found];
}

/** The distinct hashtags in `text`, lower-cased and without the leading `#`. */
export function hashtagsIn(text: string | null | undefined): string[] {
  if (!text) return [];
  const found = new Set<string>();
  for (const token of walkTokens(tokenizeMessage(text))) {
    if (token.kind === "hashtag") found.add(token.tag);
  }
  return [...found];
}
