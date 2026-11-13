/**
 * The platform role ladder and what each rung can do — the pure half.
 *
 * WHY THIS IS ITS OWN FILE: it is read by the server (lib/permissions.ts, to
 * authorize a request) *and* by the browser (to decide which buttons to draw).
 * Those two must not have separate lists, or the UI starts offering things the
 * server refuses and — much worse — hiding things the server allows, which is how
 * a capability quietly becomes "only the one person who knows the URL can use it".
 * Keeping it import-light (no drizzle, no `db`) is what makes sharing it safe.
 *
 * The rules the ladder encodes:
 *   • a capability is the question a route asks ("may this account write the music
 *     catalog?"), never a role name. Adding a rung therefore cannot re-point an
 *     existing check at something it was never meant to allow.
 *   • authority is re-read per request on the server (see getPlatformRole). This
 *     module is a *display* map for the client: hiding a button is not a
 *     permission, and nothing here is a security check.
 *   • `member` is the floor. Anything unrecognised normalizes to it, so a typo or
 *     a role from a branch that no longer exists grants nothing rather than
 *     granting everything.
 */

/** Ascending order: the index is the rank, so comparisons are `>=` on rank. */
export const PLATFORM_ROLES = ["member", "curator", "admin", "owner"] as const;

export type PlatformRole = (typeof PLATFORM_ROLES)[number];

/** Labels for humans. The role id stays the machine value everywhere else. */
export const ROLE_LABELS: Record<PlatformRole, string> = {
  member: "Member",
  curator: "Music curator",
  admin: "Admin",
  owner: "Owner",
} as const;

/** One line per rung, for the panel that explains the system to the operator. */
export const ROLE_HINTS: Record<PlatformRole, string> = {
  member: "No platform powers.",
  curator: "The music library: songs, playlists and AI mixes. Nothing else.",
  admin: "Staff roster and audit log, without handing out roles.",
  owner: "Everything, including granting and revoking roles. Carries the official tick.",
} as const;

/**
 * Anything unrecognised is a member — the fail-closed direction, and the reason
 * this is a function rather than a cast.
 */
export function normalizeRole(raw: string | null | undefined): PlatformRole {
  return (PLATFORM_ROLES as readonly string[]).includes(raw ?? "")
    ? (raw as PlatformRole)
    : "member";
}

/**
 * How long a staff nickname may be. Lives here (not in lib/permissions.ts)
 * because the browser needs it for the input's maxLength and the server needs
 * it for the rule — two copies of a limit is how a 40-character field ends up
 * accepting 64 characters and then failing on save.
 */
export const STAFF_NICKNAME_MAX = 40;

/**
 * The neutral credit for catalog work whose author is no longer staff and set
 * no nickname. A demotion must not publish a private person's display name on
 * every song they ever added, and their nickname (a public alias by design) is
 * allowed to outlive the role — this label is only for the case that has neither.
 */
export const FORMER_STAFF_LABEL = "MatChat staff";

/**
 * What a caller is actually allowed to do. Names are `<area>.<verb>` so a new area
 * (moderation, exports, billing) is a new prefix, not a new meaning for a word an
 * existing capability already uses.
 *
 * Moderation routes currently check admin-or-owner directly against a fresh
 * database role read; moderation is not a capability in this table.
 */
export const CAPABILITIES = [
  /** Upload and delete songs in the curated catalog. */
  "music.catalog",
  /** Create, edit and delete curated playlists. */
  "music.playlists",
  /** Invoke the AI playlist builder against the catalog. */
  "music.ai",
  /** See which accounts hold staff roles, and the grant log. */
  "staff.read",
  /** Grant and revoke staff roles. Owner only. */
  "platform.grant",
  /**
   * Flip a feature flag (backlog 5.13).
   *
   * Held by admins, not just owners. Turning a feature OFF is the emergency
   * valve a flag exists for, and the whole reason it is DB-backed is that the
   * person who notices at 3am can act. Granting roles stays owner-only for the
   * opposite reason: it hands out power, where this only takes a feature away.
   */
  "flags.write",
] as const;

export type Capability = (typeof CAPABILITIES)[number];

const MUSIC: readonly Capability[] = ["music.catalog", "music.playlists", "music.ai"];

/** The one mapping of role → power. Every decision in the app reads this table. */
export const ROLE_CAPS: Record<PlatformRole, ReadonlySet<Capability>> = {
  member: new Set<Capability>([]),
  curator: new Set<Capability>(MUSIC),
  admin: new Set<Capability>([...MUSIC, "staff.read", "flags.write"]),
  owner: new Set<Capability>([...MUSIC, "staff.read", "flags.write", "platform.grant"]),
};

export function can(role: PlatformRole, capability: Capability): boolean {
  return ROLE_CAPS[role].has(capability);
}

export function roleRank(role: PlatformRole): number {
  return PLATFORM_ROLES.indexOf(role);
}

export function roleAtLeast(role: PlatformRole, minimum: PlatformRole): boolean {
  return roleRank(role) >= roleRank(minimum);
}

/** In ladder order, for `GET /api/music/access` and anything that renders it. */
export function capabilitiesFor(role: PlatformRole): Capability[] {
  return CAPABILITIES.filter((c) => ROLE_CAPS[role].has(c));
}

/**
 * The roles a grant can name. `member` is absent on purpose: that is what
 * *revoking* produces, and keeping it out of the grant vocabulary means a
 * dropdown cannot typo an upgrade into a demotion (or vice versa) in one widget.
 */
export const GRANTABLE_ROLES = ["curator", "admin", "owner"] as const;

export function isGrantableRole(role: PlatformRole): boolean {
  return (GRANTABLE_ROLES as readonly string[]).includes(role);
}

/**
 * Which accounts carry the public "official" tick, in one sentence: owners only.
 *
 * A tick is a claim the deployment makes about itself, so it is tied to the one
 * rung that *is* the deployment — not to every account with power, which would
 * publish a staff roster and hand an impersonator a target list. The full roster
 * is still available, behind `staff.read`, to the people who need it.
 */
export const VERIFIED_ROLE: PlatformRole = "owner";
