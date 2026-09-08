"use client";

import { linksIn } from "@/lib/message-entities";
import { useLinkPreviews, type LinkPreviewResult } from "@/lib/chat-queries";

/**
 * The unfurled card under a message that contains a link.
 *
 * ── WHAT THIS COMPONENT IS NOT ───────────────────────────────────────────────
 * It is decoration, and it is treated as untrusted output end to end:
 *   • the title/description come from an arbitrary web page and are rendered as
 *     React text, never as markup — so a page titled `<img onerror=…>` shows up
 *     as those literal characters;
 *   • the thumbnail is loaded from our own proxy (`/api/links/image`), not from
 *     the third-party host, which is what stops every preview from being a
 *     tracking pixel that tells the linked site who looked at it;
 *   • `referrerpolicy="no-referrer"` and `rel="noopener noreferrer nofollow ugc"`
 *     so neither the URL of the chat nor a `window.opener` handle is handed over;
 *   • nothing here is clickable when the target was refused (a blocked link stays
 *     plain text in the message body).
 *
 * A failed or empty preview renders as *nothing*: a card that says "could not
 * load this link" for every expired article would be noise, and the link itself
 * is already visible and clickable.
 */

/** Two is the useful maximum: a message with six links is not a conversation. */
const MAX_CARDS = 2;

export function LinkPreviewCards({ text, className }: { text: string; className?: string }) {
  const urls = linksIn(text);
  const { data } = useLinkPreviews(urls);
  if (urls.length === 0) return null;

  const cards: LinkPreviewResult[] = [];
  for (const url of urls) {
    const found = data?.get(url);
    if (found && found.outcome === "ok") cards.push(found);
    if (cards.length >= MAX_CARDS) break;
  }
  if (cards.length === 0) return null;

  return (
    <div className={`mt-1.5 flex flex-col gap-1.5 ${className ?? ""}`}>
      {cards.map((card) => (
        <PreviewCard key={card.requested} card={card} />
      ))}
    </div>
  );
}

function PreviewCard({ card }: { card: LinkPreviewResult }) {
  const host = safeDisplayHost(card.url);
  const label = card.siteName || host;
  return (
    <a
      // A stable hook for the UI harness (and for CSS): the message body contains
      // the same href as an inline link, so "is there a preview" cannot be
      // answered by an href selector.
      data-link-preview=""
      href={card.url}
      target="_blank"
      rel="noopener noreferrer nofollow ugc"
      referrerPolicy="no-referrer"
      className="group flex max-w-[420px] overflow-hidden rounded-xl border border-line bg-hover-1 transition-colors hover:bg-hover-2"
    >
      {card.imageUrl ? (
        // next/image needs a remote-pattern allowlist, and there is no allowlist
        // for "whatever site somebody linked to" — see the file header for why the
        // src is our proxy rather than the third-party host.
        // eslint-disable-next-line @next/next/no-img-element
        <img
          src={card.imageUrl}
          alt=""
          loading="lazy"
          decoding="async"
          referrerPolicy="no-referrer"
          className="h-[74px] w-[110px] shrink-0 bg-hover-2 object-cover"
        />
      ) : null}
      <span className="flex min-w-0 flex-col gap-0.5 px-2.5 py-2">
        <span className="text-[11px] font-semibold uppercase tracking-wide text-accent">
          {label}
        </span>
        {card.title ? (
          <span className="line-clamp-2 text-[13px] font-medium leading-snug text-ink">
            {card.title}
          </span>
        ) : (
          <span className="truncate text-[13px] text-ink">{host}</span>
        )}
        {card.description ? (
          <span className="line-clamp-2 text-[12px] leading-snug text-mist">
            {card.description}
          </span>
        ) : null}
      </span>
    </a>
  );
}

/**
 * The host as the browser will actually resolve it.
 *
 * Shown so a look-alike domain is visible rather than hidden behind a friendly
 * title: `apple.com.verify-now.io` renders as `apple.com.verify-now.io`, which is
 * the whole point. `URL` punycodes international names, which also defeats the
 * Cyrillic-`а` trick — the mismatch is then at least visible in the status bar.
 */
export function safeDisplayHost(raw: string): string {
  try {
    return new URL(raw).hostname;
  } catch {
    return raw.slice(0, 60);
  }
}
