/**
 * One place that turns user text into a LIKE/ILIKE pattern.
 *
 * Postgres reads `%`, `_` and the escape character itself as syntax inside a
 * pattern. Interpolating a username or a search term raw therefore turns a
 * literal `_` into "any single character" and a literal `%` into "anything at
 * all" — a wrong result at best (an activity feed that "mentions" someone whose
 * name merely matches a wildcard) and a scan of every row at worst.
 *
 * The backslash is Postgres's default LIKE escape character, so `\%` matches a
 * percent sign literally without needing an `ESCAPE` clause. Keep the order of
 * the character class: `\\` must be escaped too, or a term ending in a backslash
 * would leave the pattern's own escape dangling.
 */
export function escapeLikePattern(value: string): string {
  return value.replace(/[\\%_]/g, (match) => `\\${match}`);
}

/** `contains` pattern for `ilike`: escaped, and wrapped in wildcards. */
export function containsPattern(value: string): string {
  return `%${escapeLikePattern(value)}%`;
}
