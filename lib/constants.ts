/**
 * Limits shared by the server query layer, request validation, and client code.
 *
 * This module must stay dependency-free: lib/queries.ts imports Drizzle and the
 * database schema, so client components cannot import it. Anything both sides
 * need to agree on belongs here instead of being duplicated.
 */

/** Messages returned per thread load / poll. */
export const MAX_MESSAGES_PER_PAGE = 100;
export const DEFAULT_MESSAGES_PER_PAGE = 50;

/** User search. */
export const MIN_SEARCH_QUERY = 2;
export const MAX_SEARCH_RESULTS = 20;
export const DEFAULT_SEARCH_RESULTS = 10;

/** Hard cap on a single message body. Stored in a `text` column, so this is a
 *  product/abuse limit rather than a database one. */
export const MAX_MESSAGE_LENGTH = 4000;

/**
 * Polling intervals. These are what make conversations feel live: there is no
 * push transport yet, so an open thread asks for anything new every couple of
 * seconds and the chat list refreshes more lazily.
 *
 * Polling pauses automatically when the tab is backgrounded
 * (refetchIntervalInBackground: false), so idle clients cost nothing.
 */
export const MESSAGES_POLL_MS = 2000;
export const CHATS_POLL_MS = 5000;
export const SEARCH_DEBOUNCE_MS = 250;
