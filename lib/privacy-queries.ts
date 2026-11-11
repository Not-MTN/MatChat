/** Privacy, presence, blocking and shared-contact queries. All database access
 * stays injectable so the same functions run against Neon and the test database. */
import { and, eq, inArray, or } from "drizzle-orm";
import type { Db } from "@/lib/db";
import { blockedUsers, chats, chatParticipants, users } from "@/db/schema";
import { DEFAULT_PRIVACY, type UserPrivacy } from "@/lib/chat-format";
import { PRESENCE_ONLINE_THRESHOLD_MS } from "@/lib/constants";

// ── Privacy ──────────────────────────────────────────────────────────────────
// Privacy preferences live in the users.privacy_settings JSON column. The value
// that ships to the DB is a small, stable object, parsed defensively here.

/** Parse the stored JSON privacy object, tolerating missing/corrupt values. */
export function parsePrivacySettings(raw: string | null): UserPrivacy {
  if (!raw) return { ...DEFAULT_PRIVACY };
  try {
    const p: unknown = JSON.parse(raw);
    const obj = p as Record<string, unknown>;
    const lastSeen =
      obj.lastSeen === "contacts" || obj.lastSeen === "nobody" ? obj.lastSeen : "everyone";
    const readReceipts = typeof obj.readReceipts === "boolean" ? obj.readReceipts : DEFAULT_PRIVACY.readReceipts;
    return { lastSeen, readReceipts, ...obj } as UserPrivacy;
  } catch {
    return { ...DEFAULT_PRIVACY };
  }
}

/**
 * Record that a user is active right now. Called by a light presence heartbeat
 * from the client so that last-seen stays current — which is what the last-seen
 * privacy settings actually gate.
 *
 * Only the timestamp matters. See isPresenceOnline: "online" is DERIVED from
 * how recent this value is, never read from the boolean column, because a
 * closed tab / crashed browser / dropped connection never sends a goodbye and
 * would otherwise leave the flag stuck at true forever. `is_online` is still
 * written so the column does not drift into nonsense for anything reading the
 * table directly, but no application read path depends on it.
 */
export async function updatePresence(db: Db, userId: string): Promise<void> {
  await db
    .update(users)
    .set({ isOnline: true, lastSeen: new Date() })
    .where(eq(users.id, userId));
}

/**
 * Whether a user counts as online, derived purely from their last heartbeat.
 *
 * This is the single definition used by every read path (chat list, profiles,
 * contacts), so all of them agree and none of them can go stale. It needs no
 * background sweep and gives the same answer on every server instance.
 */
export function isPresenceOnline(
  lastSeen: Date | string | null | undefined,
  now: number = Date.now()
): boolean {
  if (!lastSeen) return false;
  const then = lastSeen instanceof Date ? lastSeen.getTime() : new Date(lastSeen).getTime();
  if (Number.isNaN(then)) return false;
  return now - then < PRESENCE_ONLINE_THRESHOLD_MS;
}

// ── Blocking ─────────────────────────────────────────────────────────────────

/**
 * The blocking relationship between two users, resolved in ONE query.
 *
 * `blocked`   — the actor has blocked the target (the actor's own choice).
 * `blockedBy` — the target has blocked the actor (the actor must be stopped).
 *
 * Everything that needs a blocking decision goes through this or the
 * canInteractWithUser wrapper below, rather than re-implementing the lookup, so
 * there is exactly one place where the rule lives.
 */
export type BlockRelation = { blocked: boolean; blockedBy: boolean };

export async function getBlockRelation(
  db: Db,
  actorId: string,
  targetId: string
): Promise<BlockRelation> {
  if (actorId === targetId) return { blocked: false, blockedBy: false };
  const rows = await db
    .select({ owner: blockedUsers.ownerUserId, blocked: blockedUsers.blockedUserId })
    .from(blockedUsers)
    .where(
      or(
        and(eq(blockedUsers.ownerUserId, actorId), eq(blockedUsers.blockedUserId, targetId)),
        and(eq(blockedUsers.ownerUserId, targetId), eq(blockedUsers.blockedUserId, actorId))
      )
    );
  return {
    blocked: rows.some((r) => r.owner === actorId),
    blockedBy: rows.some((r) => r.owner === targetId),
  };
}

/** Outcome of an interaction authorization check. */
export type InteractOutcome = "ok" | "blocked" | "blocked-by";

/**
 * Central authorization gate for one user acting on another: starting a DM,
 * sending into a DM, saving a contact, adding someone to a group, subscribing
 * to their channel.
 *
 * Blocking is symmetric for *interaction* even though it is one-directional as
 * a setting: if either side has blocked the other, neither may open a new line
 * of contact. A blocker who could still be messaged by the person they blocked
 * would make the feature pointless, and a blocker who could still message their
 * target would make it a harassment vector.
 */
export async function canInteractWithUser(
  db: Db,
  actorId: string,
  targetId: string
): Promise<InteractOutcome> {
  if (actorId === targetId) return "ok";
  const rel = await getBlockRelation(db, actorId, targetId);
  if (rel.blockedBy) return "blocked-by";
  if (rel.blocked) return "blocked";
  return "ok";
}

/**
 * Every user id that `viewerId` has blocked or been blocked by, in one query.
 *
 * Used where a *set* of people has to be filtered at once (user search, adding
 * group members, listing DM peers) so those paths stay at one round trip
 * instead of one per candidate.
 */
export async function blockedUserIds(db: Db, viewerId: string): Promise<Set<string>> {
  const rows = await db
    .select({ owner: blockedUsers.ownerUserId, blocked: blockedUsers.blockedUserId })
    .from(blockedUsers)
    .where(or(eq(blockedUsers.ownerUserId, viewerId), eq(blockedUsers.blockedUserId, viewerId)));
  const out = new Set<string>();
  for (const r of rows) out.add(r.owner === viewerId ? r.blocked : r.owner);
  return out;
}

/** Whether a scope is revealed to someone who is (or isn't) a contact. */
export function revealActivity(scope: string, isContact: boolean): boolean {
  if (scope === "nobody") return false;
  if (scope === "contacts") return isContact;
  return true; // everyone, or anything unrecognised → safest public default is true
}

/**
 * The scope a user has chosen for one privacy-controlled field.
 *
 * `getProfile` grew its own inline copy of this lookup, which meant every other
 * surface that returns the same columns (search results, the contact list, the
 * forward attribution) silently ignored the setting. Setting "Photo → Nobody"
 * hid your picture on your profile page while search results still showed it,
 * so the control was only half true. This is the single definition those
 * surfaces now share.
 *
 * Defaults matter: a field nobody has configured falls back to `fallback`,
 * which is "everyone" for things that were always public (photo, bio) and
 * "contacts" for personal details (phone, birthday).
 */
export type PrivacyWhoScope = "everyone" | "contacts" | "nobody";

export function privacyScope(
  privacy: UserPrivacy,
  key: string,
  fallback: PrivacyWhoScope = "everyone"
): PrivacyWhoScope {
  const raw = (privacy as unknown as Record<string, unknown>)[key];
  if (raw === "everyone" || raw === "contacts" || raw === "nobody") return raw;
  return fallback;
}

/**
 * Resolve one field's visibility for a specific viewer.
 *
 * `blockedBy` overrides everything: someone whose target has blocked them sees
 * no more than a "nobody" scope would allow.
 */
export function fieldVisible(
  privacy: UserPrivacy,
  key: string,
  opts: { isSelf: boolean; isContact: boolean; blockedBy?: boolean },
  fallback: PrivacyWhoScope = "everyone"
): boolean {
  if (opts.isSelf) return true;
  if (opts.blockedBy) return false;
  return revealActivity(privacyScope(privacy, key, fallback), opts.isContact);
}

/** Whether two users share at least one chat (i.e. they are contacts). */
export async function areContacts(db: Db, userA: string, userB: string): Promise<boolean> {
  if (userA === userB) return true;
  const chatsOf = (u: string) =>
    db.select({ chatId: chatParticipants.chatId }).from(chatParticipants).where(eq(chatParticipants.userId, u));
  const [row] = await db
    .select({ id: chats.id })
    .from(chats)
    .where(and(inArray(chats.id, chatsOf(userA)), inArray(chats.id, chatsOf(userB))))
    .limit(1);
  return !!row;
}

/**
 * How many chats two users are both participants in. Used for the "N chats in
 * common" stat on a profile. An intersection count via subselects is portable
 * on both the Neon HTTP and PGlite drivers.
 */
export async function countSharedChats(db: Db, userA: string, userB: string): Promise<number> {
  if (userA === userB) return 0;
  const chatsOf = (u: string) =>
    db.select({ chatId: chatParticipants.chatId }).from(chatParticipants).where(eq(chatParticipants.userId, u));
  const rows = await db
    .select({ id: chats.id })
    .from(chats)
    .where(and(inArray(chats.id, chatsOf(userA)), inArray(chats.id, chatsOf(userB))));
  return rows.length;
}
