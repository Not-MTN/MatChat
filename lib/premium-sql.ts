/**
 * The read-side gate for MatChat Premium, written as SQL.
 *
 * WHY IT IS IN THE QUERY AND NOT IN THE CALLER: a premium-only field has about ten
 * read sites (the profile, the chat list, contacts, groups, stories, voice rooms,
 * mutuals). If each one had to remember to hide a lapsed banner, the first one that
 * forgot would leak it. So every read selects the GATED expression below instead of
 * the raw column, and "is this live" is decided once, here, against the database
 * clock. A stored boolean could be stale; `premium_expires_at > now()` cannot.
 *
 * Use `premiumAppearanceSelect()` to spread the gated appearance fields into a
 * select, and `premiumIsLive` for the boolean. Never select `users.bannerImage`,
 * `users.themePrimary`, `users.themeAccent` or `users.avatarDecoration` directly
 * on a path a viewer can reach — verify.ts §premium scans for it.
 */
import { sql } from "drizzle-orm";
import { users } from "@/db/schema";

/** True when the account has a premium grant that has not yet run out. */
export const premiumIsLive = sql<boolean>`(${users.premiumGrantedAt} IS NOT NULL AND (${users.premiumExpiresAt} IS NULL OR ${users.premiumExpiresAt} > now()))`;

/** Premium-gated avatar decoration: the stored value while premium is live, else null. */
export const premiumAvatarDecoration = sql<string | null>`CASE WHEN ${premiumIsLive} THEN ${users.avatarDecoration} END`;

/**
 * The four premium-gated appearance columns, each as its gated expression, under the
 * same keys the row type uses. Spread into a select; the result reads as if the
 * columns were plain, except that a lapsed account reads as null.
 */
export function premiumAppearanceSelect() {
  return {
    bannerImage: sql<string | null>`CASE WHEN ${premiumIsLive} THEN ${users.bannerImage} END`,
    themePrimary: sql<string | null>`CASE WHEN ${premiumIsLive} THEN ${users.themePrimary} END`,
    themeAccent: sql<string | null>`CASE WHEN ${premiumIsLive} THEN ${users.themeAccent} END`,
    avatarDecoration: premiumAvatarDecoration,
  };
}
