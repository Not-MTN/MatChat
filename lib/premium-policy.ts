/**
 * MatChat Premium: what it unlocks, how long a grant lasts, and the rule for
 * writing the premium-gated profile fields. The pure half.
 *
 * WHY THIS IS ITS OWN FILE: the browser draws the lock and the server enforces it,
 * and those two must not keep separate lists. A banner the UI offers but the PATCH
 * refuses (or the reverse) is how a paywall quietly becomes a bug report. So the
 * perks, the durations and the write decision live here, import-light (no drizzle,
 * no db), and both sides read this one table.
 *
 * ── WHAT PREMIUM GATES, AND WHAT IT DOES NOT ──────────────────────────────────
 * Premium gates the *appearance* a profile can wear, not the profile itself. A free
 * account keeps its name, photo, bio, pronouns, status, presence and a solid banner
 * colour. Premium adds: a banner image, a two-colour theme (the Nitro-style frame
 * and card tint), and avatar decorations. Those are the fields listed in
 * PREMIUM_APPEARANCE_FIELDS, and nothing else is gated — adding a perk means adding
 * a field here AND to the read-side gate in lib/premium-sql.ts, or it will not be
 * hidden from people who lapsed.
 *
 * ── LAPSING IS NOT DELETING ───────────────────────────────────────────────────
 * When premium ends (revoked, or the grant expires) the stored banner and theme are
 * kept, just not shown or writable. Re-granting restores them exactly. That is why
 * `decidePremiumAppearanceWrite` treats a lapsed user's null as "leave it alone"
 * rather than "clear it": the client cannot see the hidden value, so it sends null,
 * and a clear would destroy data the person paid to keep.
 */

export const PREMIUM_APPEARANCE_FIELDS = [
  "bannerImage",
  "themePrimary",
  "themeAccent",
  "avatarDecoration",
] as const;

export type PremiumAppearanceField = (typeof PREMIUM_APPEARANCE_FIELDS)[number];

/** The human list shown on the locked panel and in the docs. */
export const PREMIUM_PERKS: readonly { id: string; label: string }[] = [
  { id: "banner", label: "Profile banner image" },
  { id: "theme", label: "Two-colour profile theme and presets" },
  { id: "decoration", label: "Avatar decorations" },
  { id: "badge", label: "MatChat Premium badge on your profile" },
] as const;

/**
 * How long a grant runs. `days: null` is lifetime. Staff choose one of these; there
 * is no free-form expiry, so the audit log's "until" column always means one of
 * three things.
 */
export const PREMIUM_DURATIONS = [
  { id: "30d", label: "30 days", days: 30 },
  { id: "1y", label: "1 year", days: 365 },
  { id: "lifetime", label: "Lifetime", days: null },
] as const;

export type PremiumDurationId = (typeof PREMIUM_DURATIONS)[number]["id"];

export function isPremiumDurationId(value: unknown): value is PremiumDurationId {
  return PREMIUM_DURATIONS.some((d) => d.id === value);
}

/** The expiry a grant of this duration ends at, or null for lifetime. */
export function premiumExpiryFor(duration: PremiumDurationId, now = new Date()): Date | null {
  const spec = PREMIUM_DURATIONS.find((d) => d.id === duration);
  if (!spec || spec.days === null) return null;
  return new Date(now.getTime() + spec.days * 24 * 60 * 60 * 1000);
}

/**
 * The verdict for one PATCH /api/me.
 *
 *   • entitled, a value        → write it (a banner, a theme, a decoration)
 *   • entitled, null           → clear it (the person removed their own)
 *   • not entitled, null       → leave what is stored alone (lapsed, or never had)
 *   • not entitled, same value → no-op, allowed (the client re-sent what it held)
 *   • not entitled, new value  → refused, naming the fields, so the editor can say so
 */
/** One row of the premium change log, as the staff panel reads it. */
export type PremiumGrantLogRow = {
  id: string;
  action: string;
  targetUsername: string;
  actorUsername: string | null;
  /** When a grant ends; null on a grant means lifetime. */
  expiresAt: string | null;
  note: string | null;
  createdAt: string;
};

export type PremiumWriteDecision =
  | { ok: true; apply: Partial<Record<PremiumAppearanceField, string | null>> }
  | { ok: false; code: "PREMIUM_REQUIRED"; fields: PremiumAppearanceField[] };

export function decidePremiumAppearanceWrite(input: {
  entitled: boolean;
  /** The raw stored values — the database's truth, not the gated view. */
  stored: Partial<Record<PremiumAppearanceField, string | null | undefined>>;
  /** What the request carried. `undefined` means the field was not sent at all. */
  requested: Partial<Record<PremiumAppearanceField, string | null | undefined>>;
}): PremiumWriteDecision {
  const apply: Partial<Record<PremiumAppearanceField, string | null>> = {};
  const refused: PremiumAppearanceField[] = [];

  for (const field of PREMIUM_APPEARANCE_FIELDS) {
    const requested = input.requested[field];
    if (requested === undefined) continue;

    if (input.entitled) {
      apply[field] = requested ?? null;
      continue;
    }

    if (requested === null) continue;
    if (requested === (input.stored[field] ?? null)) continue;
    refused.push(field);
  }

  if (refused.length > 0) return { ok: false, code: "PREMIUM_REQUIRED", fields: refused };
  return { ok: true, apply };
}
