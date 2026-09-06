/**
 * Parsing of the inline entities MatChat recognises inside message text:
 * @mentions and #hashtags.
 *
 * This module is deliberately dependency-free and shared by both sides:
 *   • the server parses mentions when a message is sent, to decide who gets
 *     notified even in a muted chat;
 *   • the client parses the same text to render the highlights.
 *
 * If the two used different rules a message could highlight a mention that
 * never notified anyone (or worse, notify someone with nothing highlighted), so
 * there is exactly one implementation and both import it.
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

export type EntityToken =
  | { kind: "text"; value: string }
  | { kind: "mention"; value: string; username: string }
  | { kind: "hashtag"; value: string; tag: string };

/**
 * Split message text into plain runs and entity tokens, in order.
 *
 * Returns tokens rather than markup so the renderer stays in the component
 * layer and this module can be used on the server too.
 */
export function tokenizeMessage(text: string): EntityToken[] {
  const tokens: EntityToken[] = [];
  let cursor = 0;

  for (const match of text.matchAll(ENTITY_RE)) {
    const [, lead, sigil, word] = match;
    const start = (match.index ?? 0) + lead.length;

    if (start > cursor) tokens.push({ kind: "text", value: text.slice(cursor, start) });

    const value = `${sigil}${word}`;
    tokens.push(
      sigil === "@"
        ? { kind: "mention", value, username: word.toLowerCase() }
        : { kind: "hashtag", value, tag: word.toLowerCase() }
    );
    cursor = start + value.length;
  }

  if (cursor < text.length) tokens.push({ kind: "text", value: text.slice(cursor) });
  return tokens;
}

/**
 * The distinct usernames mentioned in `text`, lower-cased.
 *
 * Callers must still resolve these against the chat's actual membership — a
 * mention of someone who is not in the room is just text, and treating it as a
 * notification target would let anyone ping any user by name.
 */
export function mentionedUsernames(text: string | null | undefined): string[] {
  if (!text) return [];
  const found = new Set<string>();
  for (const token of tokenizeMessage(text)) {
    if (token.kind === "mention") found.add(token.username);
  }
  return [...found];
}

/** The distinct hashtags in `text`, lower-cased and without the leading `#`. */
export function hashtagsIn(text: string | null | undefined): string[] {
  if (!text) return [];
  const found = new Set<string>();
  for (const token of tokenizeMessage(text)) {
    if (token.kind === "hashtag") found.add(token.tag);
  }
  return [...found];
}
