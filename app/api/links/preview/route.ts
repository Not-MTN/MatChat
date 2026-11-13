import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import { db } from "@/lib/db";
import { requireUser, unauthorized, readBody } from "@/lib/api";
import { enforceLimit } from "@/lib/rate-limit";
import { isFeatureEnabled } from "@/lib/feature-flags";
import { getLinkPreview, type LinkPreview } from "@/lib/link-preview";

/**
 * POST /api/links/preview — link previews for the URLs in a message.
 *
 * ── POST, NOT GET ────────────────────────────────────────────────────────────
 * The request carries a URL you want the *server* to visit. As a GET that makes
 * it a target for link unfurling by anyone who can get a crawler, a browser
 * prefetch, or a chat client to request the page — `?url=` in a URL is how an
 * SSRF endpoint gets exercised on you by accident. A same-site JSON POST with
 * the session cookie is deliberate action by a client that already has an
 * account.
 *
 * ── WHY THE CLIENT SENDS URLS RATHER THAN THE MESSAGE ID ─────────────────────
 * Taking a `messageId` here would mean this route has to know who may read that
 * message, and it would invite a probe loop over ids. The renderer already has
 * the text and has already run the shared tokenizer (`linksIn`), so the server
 * only ever fetches what the caller can see anyway. What is *not* trusted is the
 * shape of what it fetches: every URL goes through the guard in
 * lib/link-preview.ts (scheme, port, resolved address, every redirect hop).
 *
 * ── SMALL BATCH, GENERIC OUTCOMES ───────────────────────────────────────────
 * At most MAX_LINKS_PER_REQUEST per call so one request cannot open a hundred
 * sockets, and the response never explains *why* something was refused — a
 * blocked internal target and a blocked non-http target look identical from the
 * outside, which is the point of having an outcome code instead of an error.
 */

export const dynamic = "force-dynamic";

/** Matches the renderer's own limit; anything past it is not worth unfurling. */
const MAX_LINKS_PER_REQUEST = 4;

const bodySchema = z.object({
  urls: z
    .array(z.string().min(8).max(2048))
    .min(1)
    .max(MAX_LINKS_PER_REQUEST),
});

export async function POST(req: NextRequest) {
  const user = await requireUser(req);
  if (!user) return unauthorized();

  // One account can otherwise keep the server dialling arbitrary hosts all day.
  // 30/hour sounds small until you notice a preview is fetched once per URL per
  // seven days (lib/link-preview's cache) and that a busy chat page rarely
  // contains more than a handful of unseen links.
  const limited = await enforceLimit(db, "linkPreview", `user:${user.id}`);
  if (limited) return limited;

  // 5.13 — a flag, not a deploy. Turning previews off has to stop the outbound
  // fetch itself, not just hide the cards: the fetch is the part with a cost and
  // a risk. An empty list is a truthful answer here (the client renders nothing
  // for URLs it got no preview for), so this is a normal 200 and not an error.
  if (!(await isFeatureEnabled(db, "chat.link-previews"))) {
    return NextResponse.json({ previews: [] });
  }

  const parsed = await readBody(req, bodySchema);
  if (!parsed.ok) return parsed.response;

  // `requested` is echoed back because the cache stores a normalized URL
  // ("example.com/a" becomes "https://example.com/a" once a scheme is added and a
  // trailing slash is inserted). The client keyed its request on the string it
  // found in the text, so without this it could not match a response to a link.
  const previews: (LinkPreview & { requested: string })[] = [];
  const seen = new Set<string>();
  for (const raw of parsed.data.urls) {
    if (seen.has(raw)) continue;
    seen.add(raw);
    try {
      previews.push({ requested: raw, ...(await getLinkPreview(db, raw)) });
    } catch {
      // A preview is decoration: never fail the message over it.
      previews.push({ requested: raw, url: raw, outcome: "dead" });
    }
  }

  return NextResponse.json(
    { previews },
    { headers: { "Cache-Control": "private, no-cache, no-store, max-age=0, must-revalidate" } }
  );
}
