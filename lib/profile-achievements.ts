/**
 * Achievements: things a profile earns by using MatChat.
 *
 * Nothing here is tracked separately. Every achievement is read from rows the
 * app already keeps (finished matches, the play history, playlists, the
 * account's age), so there is no new table, no counter to drift out of step
 * with the truth, and nothing a client can claim for itself.
 *
 * Each achievement has three tiers. A viewer other than the owner sees only
 * the tiers that have been earned, and never the exact count behind them.
 */

export const ACHIEVEMENT_IDS = [
  "player",
  "winner",
  "all_rounder",
  "listener",
  "curator",
  "regular",
] as const;
export type AchievementId = (typeof ACHIEVEMENT_IDS)[number];

export const ACHIEVEMENT_TIERS = ["bronze", "silver", "gold"] as const;
export type AchievementTier = (typeof ACHIEVEMENT_TIERS)[number];

export interface AchievementSpec {
  id: AchievementId;
  label: string;
  /** What is being counted, phrased to follow a number: "12 matches won". */
  unit: string;
  /** The same phrase for a count of exactly one: "1 match won". */
  unitOne: string;
  /** The count that earns bronze, silver and gold, in that order. */
  goals: readonly [number, number, number];
  color: string;
}

export const ACHIEVEMENTS: Record<AchievementId, AchievementSpec> = {
  player: { id: "player", label: "Player", unit: "matches played", unitOne: "match played", goals: [1, 10, 50], color: "#f59e0b" },
  winner: { id: "winner", label: "Winner", unit: "matches won", unitOne: "match won", goals: [1, 5, 25], color: "#eab308" },
  all_rounder: {
    id: "all_rounder",
    label: "All-Rounder",
    unit: "different games played",
    unitOne: "different game played",
    goals: [2, 4, 6],
    color: "#a78bfa",
  },
  // The play history keeps a person's newest 500 plays, so the top tier sits
  // below that: a goal above the cap could never be reached.
  listener: { id: "listener", label: "Listener", unit: "songs played", unitOne: "song played", goals: [10, 100, 400], color: "#1db954" },
  curator: { id: "curator", label: "Curator", unit: "playlists made", unitOne: "playlist made", goals: [1, 3, 10], color: "#38bdf8" },
  regular: { id: "regular", label: "Regular", unit: "days on MatChat", unitOne: "day on MatChat", goals: [7, 30, 365], color: "#f472b6" },
};

export const ACHIEVEMENT_TIER_META: Record<AchievementTier, { label: string; color: string }> = {
  bronze: { label: "Bronze", color: "#d08a4e" },
  silver: { label: "Silver", color: "#cbd5e1" },
  gold: { label: "Gold", color: "#facc15" },
};

/** The raw counts achievements are worked out from. */
export interface AchievementCounts {
  gamesPlayed: number;
  gamesWon: number;
  gameKinds: number;
  /** `null` when the viewer may not see this person's listening. */
  songsPlayed: number | null;
  playlistsMade: number;
  daysOnMatChat: number;
}

export interface ProfileAchievement {
  id: AchievementId;
  /** Highest tier earned, or `null` when none is yet (owner's view only). */
  tier: AchievementTier | null;
  /** The owner sees their real count; everyone else sees the tier's goal. */
  value: number;
  /** The next goal to reach; `null` at gold, and always `null` for other viewers. */
  nextGoal: number | null;
}

function countFor(id: AchievementId, c: AchievementCounts): number | null {
  switch (id) {
    case "player":
      return c.gamesPlayed;
    case "winner":
      return c.gamesWon;
    case "all_rounder":
      return c.gameKinds;
    case "listener":
      return c.songsPlayed;
    case "curator":
      return c.playlistsMade;
    case "regular":
      return c.daysOnMatChat;
  }
}

/**
 * Work out every achievement from the counts.
 *
 * `forOwner` decides how much is said: the owner gets all six with their real
 * progress, so they can see what is next; anyone else gets only what has been
 * earned, with the count rounded down to the tier's goal.
 */
export function computeAchievements(
  counts: AchievementCounts,
  options: { forOwner: boolean }
): ProfileAchievement[] {
  const out: ProfileAchievement[] = [];
  for (const id of ACHIEVEMENT_IDS) {
    const raw = countFor(id, counts);
    if (raw === null) continue;
    const value = Math.max(0, Math.floor(Number.isFinite(raw) ? raw : 0));
    const goals = ACHIEVEMENTS[id].goals;
    let earned = -1;
    for (let i = 0; i < goals.length; i += 1) {
      if (value >= goals[i]!) earned = i;
    }
    const tier = earned >= 0 ? ACHIEVEMENT_TIERS[earned]! : null;
    if (options.forOwner) {
      out.push({ id, tier, value, nextGoal: earned + 1 < goals.length ? goals[earned + 1]! : null });
    } else if (tier) {
      out.push({ id, tier, value: goals[earned]!, nextGoal: null });
    }
  }
  return out;
}

/** Whole days between two instants, never negative. */
export function daysBetween(fromMs: number, toMs: number): number {
  if (!Number.isFinite(fromMs) || !Number.isFinite(toMs)) return 0;
  return Math.max(0, Math.floor((toMs - fromMs) / 86_400_000));
}

/** How many tiers a list of achievements has earned in total (gold counts three). */
export function achievementScore(list: readonly ProfileAchievement[] | null | undefined): number {
  let score = 0;
  for (const a of list ?? []) {
    if (a.tier) score += ACHIEVEMENT_TIERS.indexOf(a.tier) + 1;
  }
  return score;
}
