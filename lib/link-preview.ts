/**
 * Server-side link previews, and the guard that makes fetching them survivable.
 *
 * ── WHY THIS IS NOT JUST `fetch(url)` ────────────────────────────────────────
 * A preview fetcher is a URL the *user* supplies, fetched by a server that sits
 * inside the network. Left alone, it is an SSRF oracle: `GET /api/links/preview
 * ?url=http://169.254.169.254/latest/meta-data/` is how cloud credentials walk
 * out of a box, and `http://localhost:9200/` is how an internal service becomes
 * reachable from the public internet with your IP as the source. So every target
 * is validated three times: by shape, by resolved address, and again on each
 * redirect hop.
 *
 * ── THE RESIDUAL RACE, STATED OUT LOUD ───────────────────────────────────────
 * "Resolve, check, then fetch by name" has a window: an attacker with control of
 * DNS can answer publicly on the first lookup and privately on the second
 * (rebinding). Two things close it here:
 *
 *   • For plain http, the request is sent to the *address we validated* — the
 *     URL's host is replaced by the resolved IP, so a later DNS change cannot
 *     move the connection.
 *   • For https we cannot pin by IP without breaking certificate verification
 *     (SNI and hostname checks both need the real name). What pins it instead is
 *     the certificate itself: to reach an internal host over https, the attacker
 *     needs a publicly-trusted certificate for that name, which is not issued
 *     for `localhost`, for an internal DNS name, or for a private address. A
 *     rebinding attacker therefore gets a TLS failure rather than your metadata.
 *
 * That is a real, documented bound rather than a claim of perfection.
 *
 * ── WHAT GETS RETURNED ───────────────────────────────────────────────────────
 * Title, description, site name and an image URL — all length-capped, entity
 * decoded, stripped of control characters, and never re-hosted as markup. The
 * fetcher's own error text (which can name an internal host, a port, or a
 * resolver) never reaches a client: the response carries an outcome code.
 */
import { createHash } from "node:crypto";
import { promises as dns } from "node:dns";
import { isIP } from "node:net";
import { and, eq, gt, sql } from "drizzle-orm";
import { linkPreviews } from "@/db/schema";
import type { Db } from "@/lib/db";
import { LINK_PREVIEW_TTL_MS } from "@/lib/constants";
import { logger } from "@/lib/log";

/** Only the two schemes a web preview has any business with, and only the default ports. */
const ALLOWED_PORTS: Record<string, 80 | 443> = { "80": 80, "443": 443 };

/** Hop budget. Redirect chains longer than this are someone else's problem. */
const MAX_HOPS = 3;
/** Per-request and total time budget, in ms. */
const FETCH_TIMEOUT_MS = 5_000;
const TOTAL_BUDGET_MS = 8_000;
/** An HTML page's head is < 64 KB for the metadata we read; reading more is pointless. */
const MAX_HTML_BYTES = 192 * 1024;
/** Body ceiling for anything we might parse, so a 4 GB "text/html" cannot OOM us. */
const MAX_READ_BYTES = 512 * 1024;

const TITLE_MAX = 200;
const DESCRIPTION_MAX = 320;
const SITE_MAX = 80;

export type PreviewOutcome = "ok" | "dead" | "blocked";

export interface LinkPreview {
  url: string;
  outcome: PreviewOutcome;
  title?: string;
  description?: string;
  siteName?: string;
  /**
   * Our own proxy path, never the third-party URL: rendering a remote <img>
   * straight from the message would hand the reader's IP and user agent to the
   * site that posted the link, which is a tracking pixel with extra steps.
   */
  imageUrl?: string;
}

/** A user-supplied target we refused for policy reasons (not a network failure). */
export class UnsafeLinkError extends Error {
  constructor(reason: string) {
    super(reason);
    this.name = "UnsafeLinkError";
  }
}

/** Canonical form used for the cache key: lower-cased host, default port dropped. */
export function normalizePreviewUrl(raw: string): string {
  const url = new URL(raw);
  url.hash = ""; // a fragment is a client-side scroll target, not a different page
  url.protocol = url.protocol.toLowerCase();
  url.hostname = url.hostname.toLowerCase().replace(/\.$/, "");
  if (
    (url.protocol === "https:" && url.port === "443") ||
    (url.protocol === "http:" && url.port === "80")
  ) {
    url.port = "";
  }
  return url.toString();
}

export function previewCacheKey(url: string): string {
  return createHash("sha256").update(`matchat/link-preview:${url}`).digest("hex");
}

/**
 * Reject private, loopback, link-local (the metadata endpoint lives here),
 * unique-local, multicast and reserved addresses.
 *
 * Written out rather than pulled from a package because the ranges are the
 * security boundary and a 20-line predicate is auditable in a way that
 * `npm i ssrf-filter` is not.
 */
export function isPublicAddress(address: string): boolean {
  const ip = address.replace(/^\[|\]$/g, "");
  const version = isIP(ip);
  if (version === 4) {
    const parts = ip.split(".").map((n) => Number(n));
    if (parts.length !== 4 || parts.some((n) => !Number.isInteger(n) || n < 0 || n > 255)) {
      return false;
    }
    const [a = 0, b = 0] = parts;
    if (a === 0) return false; // 0.0.0.0/8 "this host"
    if (a === 10) return false; // RFC1918
    if (a === 127) return false; // loopback
    if (a === 100 && b >= 64 && b <= 127) return false; // CGNAT 100.64.0.0/10
    if (a === 169 && b === 254) return false; // link-local + cloud metadata
    if (a === 172 && b >= 16 && b <= 31) return false; // RFC1918
    if (a === 192 && b === 168) return false; // RFC1918
    if (a === 192 && b === 0) return false; // 192.0.0.0/24 IETF reserved (+ 192.0.2 TEST-NET)
    if (a === 198 && (b === 18 || b === 19)) return false; // benchmarking
    if (a === 198 && b === 51) return false; // TEST-NET-2
    if (a === 203 && b === 0) return false; // 203.0.113 TEST-NET-3
    if (a >= 224) return false; // multicast + reserved (240/4, 255.255.255.255)
    return true;
  }
  if (version === 6) {
    const lower = ip.toLowerCase();
    // IPv4-mapped (::ffff:127.0.0.1) is the bypass people reach for first: it is
    // a valid route to the loopback interface on a dual-stack host.
    const mapped = /^::ffff:(\d+\.\d+\.\d+\.\d+)$/.exec(lower);
    if (mapped) return isPublicAddress(mapped[1]!);

    // The ranges that matter are all decided by the first one or two groups, and
    // `::` compression means a prefix test on the *string* gets them wrong
    // ("2001:0::1" is Teredo and does not start with "2001:0000:"). So the groups
    // are parsed as numbers, with an absent group counting as zero — which is
    // exactly what a leading `::` means.
    const groups = lower.split(":");
    const first = groups[0] ? Number.parseInt(groups[0], 16) : 0;
    const second = groups[1] ? Number.parseInt(groups[1], 16) : 0;
    if (!Number.isFinite(first)) return false; // not a well-formed address
    if (first === 0) return false; // ::  unspecified, ::1 loopback, ::ffff:x (handled above)
    if (first >= 0xfc00 && first <= 0xfdff) return false; // unique-local fc00::/7
    if ((first & 0xffc0) === 0xfe80) return false; // link-local fe80::/10
    if (first >= 0xfe00 && first <= 0xfebf) return false; // the rest of fe00::/10 is reserved
    if (first >= 0xff00) return false; // multicast ff00::/8 and beyond
    if (first === 0x2001 && second === 0x0000) return false; // Teredo 2001:0000::/32
    if (first === 0x2001 && second === 0x0db8) return false; // documentation 2001:db8::/32
    if (first === 0x2002) return false; // 6to4: embeds an IPv4 in the next 32 bits
    if (first === 0x0064 && second === 0xff9b) return false; // NAT64 well-known prefix
    return true;
  }
  return false; // not an IP literal at all: never trusted
}

/**
 * Is this hostname fetchable? Returns the addresses to connect to.
 *
 * An IP *literal* is checked as written (a decimal "2130706433" is 127.0.0.1 and
 * `new URL` does not care — so it is parsed, not pattern-matched). A name has to
 * resolve publicly, and `*.localhost`/`.local`/`.internal` are refused before
 * any resolver sees them, because a search domain on the box can make those
 * resolve to a real internal address.
 */
export async function resolvePublicTargets(host: string): Promise<{ family: 4 | 6; address: string }[]> {
  const literal = host.replace(/^\[|\]$/g, "");
  if (isIP(literal)) {
    if (!isPublicAddress(literal)) throw new UnsafeLinkError("address not public");
    return [{ family: isIP(literal) === 6 ? 6 : 4, address: literal }];
  }

  const labels = literal.split(".").filter(Boolean);
  const tld = labels[labels.length - 1]?.toLowerCase() ?? "";
  if (!tld || tld === "localhost" || tld === "local" || tld === "internal" || tld === "home" || tld === "lan" || tld === "test" || tld === "invalid") {
    throw new UnsafeLinkError("non-public hostname");
  }
  if (labels.length < 2) throw new UnsafeLinkError("single-label hostname");

  let answers: { address: string; family: number }[];
  try {
    answers = await dns.lookup(literal, { all: true, verbatim: true });
  } catch {
    throw new UnsafeLinkError("hostname does not resolve");
  }
  const usable = answers
    .filter((a) => a.family === 4 || a.family === 6)
    .map((a) => ({ family: a.family as 4 | 6, address: a.address }));
  if (!usable.length) throw new UnsafeLinkError("hostname does not resolve");
  // Every answer must be public: one private record in the set is enough to
  // reach the inside, and round-robin would eventually pick it.
  for (const candidate of usable) {
    if (!isPublicAddress(candidate.address)) throw new UnsafeLinkError("hostname resolves to a private address");
  }
  return usable;
}

/** Shape checks that do not need the network. */
export function assertPubliclyFetchable(raw: string): URL {
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    throw new UnsafeLinkError("not a URL");
  }
  if (url.protocol !== "http:" && url.protocol !== "https:") {
    throw new UnsafeLinkError("not an http(s) URL");
  }
  if (url.username || url.password) throw new UnsafeLinkError("credentials in URL");
  if (!url.hostname) throw new UnsafeLinkError("no host");
  // An explicit port other than 80/443 is refused outright: no public page needs
  // another one, and it is the shape of "scan the internal network".
  if (url.port && !(url.port in ALLOWED_PORTS)) throw new UnsafeLinkError("port not allowed");
  if (url.port === "80" && url.protocol === "https:") throw new UnsafeLinkError("port/protocol mismatch");
  if (url.port === "443" && url.protocol === "http:") throw new UnsafeLinkError("port/protocol mismatch");
  // Checked on the *input*, not on url.href: a URL parser percent-encodes the
  // space away, so testing the parsed form tests nothing. What matters is that a
  // target with embedded whitespace or control characters is not a URL somebody
  // meant, and is the shape of a split-attempt or a copy-paste accident.
  if (/[\s\u0000-\u0020\u007f]/.test(raw)) throw new UnsafeLinkError("whitespace in URL");
  return url;
}

/**
 * The one function callers should use: shape, then resolution.
 *
 * Splitting these was a mistake worth naming: `assertPubliclyFetchable` alone will
 * happily pass `https://localhost/` because "is that address public?" is a question
 * about DNS, not about syntax. The preview fetcher resolves before connecting
 * anyway, but the image proxy and every future caller get the combined check so
 * that "remembered to do both" is not a requirement.
 */
export async function assertFetchableTarget(raw: string): Promise<URL> {
  const url = assertPubliclyFetchable(raw);
  await resolvePublicTargets(url.hostname);
  return url;
}

/**
 * One hop: validate, pin, fetch. Never follows redirects itself — the caller
 * loops so every hop gets its own validation.
 */
async function fetchOneHop(
  url: URL,
  signal: AbortSignal
): Promise<{ response: Response; finalUrl: URL }> {
  const targets = await resolvePublicTargets(url.hostname);
  let lastError: unknown = null;

  for (const target of targets) {
    const request = new URL(url.toString());
    if (url.protocol === "http:") {
      // Pin the connection to the address we just validated (see header note).
      request.hostname = target.family === 6 ? `[${target.address}]` : target.address;
      if (url.port) request.port = url.port;
      // Some virtual hosts 404 without the name they are configured for.
    }
    let response: Response;
    try {
      response = await fetch(request.toString(), {
        method: "GET",
        redirect: "manual",
        signal,
        credentials: "omit",
        cache: "no-store",
        headers: {
          accept: "text/html,application/xhtml+xml;q=0.9,*/*;q=0.1",
          "accept-language": "en",
          // Identified, not disguised: sites that block bots should see who is
          // asking, and an unmarked fetch from a data centre looks like an attack.
          "user-agent": "MatChatBot/1.0 (+link preview; short-lived, cached)",
          range: "bytes=0-524287",
        },
      });
    } catch (err) {
      lastError = err;
      continue; // another address for the same name may work
    }
    return { response, finalUrl: url };
  }
  throw lastError ?? new Error("link target unreachable");
}

/** Follow up to MAX_HOPS redirects, validating every hop. */
async function fetchFollowed(
  start: URL,
  signal: AbortSignal
): Promise<{ response: Response; finalUrl: URL }> {
  let current = start;
  for (let hop = 0; hop <= MAX_HOPS; hop++) {
    await assertFetchableTarget(current.toString());
    const { response } = await fetchOneHop(current, signal);
    const location = response.status >= 300 && response.status < 400 ? response.headers.get("location") : null;
    if (!location) return { response, finalUrl: current };
    let next: URL;
    try {
      next = new URL(location, current);
    } catch {
      throw new UnsafeLinkError("unparseable redirect");
    }
    // The hop we are about to make is checked before the request, not after.
    await assertFetchableTarget(next.toString());
    current = next;
    if (hop === MAX_HOPS) throw new UnsafeLinkError("too many redirects");
  }
  throw new UnsafeLinkError("unreachable");
}

/** Read at most MAX_READ_BYTES, aborting the body past that point. */
async function readCapped(response: Response): Promise<string> {
  const declared = Number(response.headers.get("content-length") ?? "0");
  if (declared > MAX_READ_BYTES) {
    response.body?.cancel().catch(() => {});
    return "";
  }
  if (!response.body) return "";
  const reader = response.body.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    if (!value) continue;
    total += value.byteLength;
    if (total > MAX_READ_BYTES) {
      await reader.cancel().catch(() => {});
      break;
    }
    chunks.push(value);
  }
  const merged = new Uint8Array(Math.min(total, MAX_READ_BYTES));
  let offset = 0;
  for (const chunk of chunks) {
    if (offset >= merged.length) break;
    merged.set(chunk.subarray(0, merged.length - offset), offset);
    offset += chunk.byteLength;
  }
  return new TextDecoder("utf-8", { fatal: false }).decode(merged);
}

const NAMED_ENTITIES: Record<string, string> = {
  amp: "&",
  lt: "<",
  gt: ">",
  quot: '"',
  apos: "'",
  nbsp: " ",
  ndash: "–",
  mdash: "—",
  hellip: "…",
  rsquo: "’",
  lsquo: "‘",
  rdquo: "”",
  ldquo: "“",
};

/**
 * Decode the entities that show up in real metadata, then drop everything else.
 *
 * There is no HTML parser here, so the output must never be treated as markup by
 * anything downstream; stripping `<`/`>` after decoding means a title of
 * "&lt;script&gt;" ends up as inert text rather than reviving into a tag.
 */
export function decodeEntities(input: string): string {
  let out = input
    .replace(/&#x([0-9a-f]{1,6});/gi, (_m, hex: string) => codePointToString(Number.parseInt(hex, 16)))
    .replace(/&#(\d{1,7});/g, (_m, dec: string) => codePointToString(Number.parseInt(dec, 10)))
    .replace(/&([a-z][a-z0-9]{1,10});/gi, (m, name: string) => NAMED_ENTITIES[name.toLowerCase()] ?? m);
  out = out.replace(/<[^>]*>/g, " ");
  // C0 controls (except tab/newline, already folded away by the \s+ collapse
  // below) are invisible, survive into a copy-paste, and are a favourite way to
  // smuggle text past a length or keyword check.
  out = out.replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/g, "");
  return out.replace(/\s+/g, " ").trim();
}

function codePointToString(code: number): string {
  if (!Number.isFinite(code) || code <= 0 || code > 0x10ffff) return " ";
  if (code >= 0xd800 && code <= 0xdfff) return " "; // lone surrogate
  try {
    return String.fromCodePoint(code);
  } catch {
    return " ";
  }
}

function cap(value: string, max: number): string {
  const trimmed = value.trim();
  if (trimmed.length <= max) return trimmed;
  return `${trimmed.slice(0, max - 1).trimEnd()}…`;
}

/** `<meta property|name="x" content="y">` in either attribute order, plus og:/twitter:. */
function metaContent(html: string, names: string[]): string | null {
  for (const name of names) {
    const escaped = name.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
    const patterns = [
      new RegExp(`<meta[^>]+(?:property|name)\\s*=\\s*["']${escaped}["'][^>]*?content\\s*=\\s*["']([^"']*)["']`, "i"),
      new RegExp(`<meta[^>]+content\\s*=\\s*["']([^"']*)["'][^>]*?(?:property|name)\\s*=\\s*["']${escaped}["']`, "i"),
    ];
    for (const pattern of patterns) {
      const found = pattern.exec(html);
      const value = found?.[1];
      if (value && value.trim()) return value;
    }
  }
  return null;
}

/**
 * Pull the preview fields out of an HTML document.
 *
 * Open Graph first (it exists for exactly this), then Twitter cards, then the
 * plain `<title>`/description/link-tag fallbacks. Exported for the test suite:
 * the parser is pure, so it is checked with strings instead of a mock server.
 */
export function parseLinkMetadata(html: string, baseUrl: URL): Omit<LinkPreview, "url" | "outcome"> {
  const head = html.slice(0, MAX_HTML_BYTES);
  const title =
    metaContent(head, ["og:title", "twitter:title"]) ??
    /<title[^>]*>([\s\S]{0,600}?)<\/title>/i.exec(head)?.[1] ??
    null;
  const description =
    metaContent(head, ["og:description", "twitter:description", "description"]) ?? null;
  const siteName = metaContent(head, ["og:site_name", "twitter:site"]) ?? baseUrl.hostname;
  const image = metaContent(head, ["og:image", "twitter:image", "og:image:url"]);

  const out: Omit<LinkPreview, "url" | "outcome"> = {};
  if (title) out.title = cap(decodeEntities(title), TITLE_MAX);
  if (description) out.description = cap(decodeEntities(description), DESCRIPTION_MAX);
  if (siteName) out.siteName = cap(decodeEntities(siteName), SITE_MAX);
  if (image) {
    // The image URL is resolved here and re-validated again by the proxy route;
    // it is only ever handed to the client as a path to our own endpoint.
    try {
      const resolved = new URL(image.trim(), baseUrl);
      if (resolved.protocol === "http:" || resolved.protocol === "https:") {
        out.imageUrl = `/api/links/image?url=${encodeURIComponent(resolved.toString())}`;
      }
    } catch {
      /* ignore a malformed og:image */
    }
  }
  return out;
}

/**
 * Fetch and parse one link, with the database as the cache.
 *
 * `status` is stored so a host that timed out an hour ago is not retried on
 * every page view: a dead domain used to be re-fetched by every reader of the
 * message, which is a slow response for the user and free amplification against
 * the target.
 */
export async function getLinkPreview(db: Db, rawUrl: string): Promise<LinkPreview> {
  let normalized: string;
  try {
    normalized = normalizePreviewUrl(rawUrl);
  } catch {
    return { url: rawUrl, outcome: "blocked" };
  }
  const key = previewCacheKey(normalized);

  const cached = await db
    .select()
    .from(linkPreviews)
    .where(and(eq(linkPreviews.urlHash, key), gt(linkPreviews.updatedAt, new Date(Date.now() - LINK_PREVIEW_TTL_MS))))
    .limit(1);
  const hit = cached[0];
  if (hit) {
    // A counter, not a cache miss: the hit rate is how anyone learns whether
    // this feature is worth its fetch budget. Best-effort and unawaited-by-design
    // — a lost increment is not worth a failed preview.
    void db
      .update(linkPreviews)
      .set({ hitCount: sql`${linkPreviews.hitCount} + 1` })
      .where(eq(linkPreviews.urlHash, key))
      .catch(() => {});
    return {
      url: normalized,
      outcome: hit.status === "ok" ? "ok" : hit.status === "blocked" ? "blocked" : "dead",
      ...(hit.title ? { title: hit.title } : {}),
      ...(hit.description ? { description: hit.description } : {}),
      ...(hit.siteName ? { siteName: hit.siteName } : {}),
      ...(hit.imageUrl ? { imageUrl: proxyPathFor(hit.imageUrl) } : {}),
    };
  }

  const fetched = await fetchPreview(normalized);
  await storePreview(db, key, normalized, fetched);
  return { url: normalized, ...fetched };
}

function proxyPathFor(stored: string): string {
  return stored.startsWith("/api/links/image")
    ? stored
    : `/api/links/image?url=${encodeURIComponent(stored)}`;
}

/**
 * The guarded fetch, separated from the cache so it can be exercised directly.
 *
 * Nothing thrown out of here carries an internal host or a resolver message:
 * every failure becomes an outcome code, because this response body is readable
 * by any signed-in user and is a good way to learn what your network looks like.
 */
export async function fetchPreview(normalized: string): Promise<Omit<LinkPreview, "url">> {
  let start: URL;
  try {
    start = await assertFetchableTarget(normalized);
  } catch (err) {
    if (err instanceof UnsafeLinkError) return { outcome: "blocked" };
    return { outcome: "dead" };
  }

  const budget = AbortSignal.timeout(TOTAL_BUDGET_MS);
  const perHop = AbortSignal.any([budget, AbortSignal.timeout(FETCH_TIMEOUT_MS)]);
  let response: Response;
  let finalUrl: URL;
  try {
    ({ response, finalUrl } = await fetchFollowed(start, perHop));
  } catch (err) {
    if (err instanceof UnsafeLinkError) return { outcome: "blocked" };
    return { outcome: "dead" };
  }

  if (!response.ok) {
    // 404 is "this page is gone", which is worth caching; a 403/429 from a site
    // that dislikes bots is not, or we would remember the refusal for a week.
    return { outcome: response.status === 404 || response.status === 410 ? "dead" : "blocked" };
  }
  const contentType = response.headers.get("content-type") ?? "";
  if (!/text\/html|application\/xhtml\+xml/i.test(contentType)) {
    // A PDF or a JPEG is not a page to parse. (The image route has its own path.)
    return { outcome: "blocked" };
  }

  let html = "";
  try {
    html = await readCapped(response);
  } catch {
    return { outcome: "dead" };
  }
  if (!html.trim()) return { outcome: "dead" };

  const metadata = parseLinkMetadata(html, finalUrl);
  if (!metadata.title && !metadata.description) {
    // Nothing to show. Stored as dead so the next reader does not pay for it.
    return { outcome: "dead" };
  }
  return { outcome: "ok", ...metadata };
}

async function storePreview(
  db: Db,
  key: string,
  url: string,
  preview: Omit<LinkPreview, "url">
): Promise<void> {
  const values = {
    url,
    title: preview.title ?? null,
    description: preview.description ?? null,
    siteName: preview.siteName ?? null,
    // The proxied path is what we store, so a cache hit cannot hand out a
    // third-party URL that was safe at fetch time and is not now.
    imageUrl: preview.imageUrl ?? null,
    label: null,
    status: preview.outcome,
    updatedAt: new Date(),
  };
  try {
    await db
      .insert(linkPreviews)
      .values({ urlHash: key, hitCount: 1, createdAt: new Date(), ...values })
      .onConflictDoUpdate({ target: linkPreviews.urlHash, set: values });
  } catch (err) {
    // The preview is still returned; a cache-write failure is not the user's
    // problem. Logged without the URL, which can contain a token in its query.
    logger.error("could not store a link preview", undefined, { code: "link_preview_unstored", reason: String((err as Error)?.message ?? err) });
  }
}

/**
 * Validate a target the client is asking to *render* (the image proxy).
 *
 * Same rules, different caller: an image URL that was public when the page was
 * fetched may not be public now, and the proxy is a separate route that a
 * hand-crafted request can hit directly, so it checks again rather than assuming
 * the preview fetcher ran first.
 */
export async function assertRenderableImageUrl(raw: string): Promise<URL> {
  return assertFetchableTarget(raw);
}

/** Only for tests: is a cached row still fresh? (kept here so the rule is one place) */
export function isPreviewFresh(updatedAt: Date, now = Date.now()): boolean {
  return now - updatedAt.getTime() <= LINK_PREVIEW_TTL_MS;
}
