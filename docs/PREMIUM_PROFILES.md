# MatChat Premium profiles

MatChat Premium unlocks the richer profile look: a **banner image**, a **two-colour
profile theme** (with presets), and **avatar decorations**. A premium profile also
shows the **MatChat Premium badge**.

For now there is no payment provider. Staff grant Premium from the **Staff panel**
(admins and owners). A grant is a staff decision, not a purchase.

## What stays free

- The solid banner colour.
- Bio, status, pronouns, location, website, and every other profile field.
- Keeping and clearing a look you already have. A free account can always clear
  its banner, theme, or decoration.

## Who can grant

Only accounts with the `premium.grant` capability can change Premium: the
**admin** and **owner** platform roles (see `lib/platform-roles.ts`). Grants are:

- **Audited.** Every change writes a row to `premium_grants` (who, whom, the action,
  the duration, the optional reason, and when).
- **Rate-limited** under the `platformGrant` bucket.
- **Refused for self-grants.** Nobody can give themselves Premium.

## Durations

| Choice    | Ends                          |
|-----------|-------------------------------|
| 30 days   | 30 days after the grant       |
| 1 year    | 365 days after the grant      |
| Lifetime  | never (`premium_expires_at` is null) |

Only these three are offered. There is no free-form expiry.

## What happens when Premium ends

Nothing is deleted. The stored banner, theme, and decoration are kept, but they
are **hidden on read** and **not writable** until Premium is restored. The public
profile never shows an expiry date. Only the account owner sees
`premiumExpiresAt`.

Taking Premium away on an account that has none writes nothing and logs nothing.

## Existing customisations are grandfathered

Migration `0049_premium_profiles` marks any account that already had a
premium-gated customisation as **lifetime Premium** (`premium_granted_at` set,
`premium_expires_at` null). These accounts did not receive a staff grant, so they
have no `premium_grants` row. Their look is kept as it was.

## Where the rules live

| Concern | File |
|---|---|
| Gated fields, perks, durations, write decision (pure, shared) | `lib/premium-policy.ts` |
| Read gate, evaluated against the database clock | `lib/premium-sql.ts` |
| The only writer, `setPremiumEntitlement` | `lib/premium.ts` |
| Profile write (`PATCH /api/me`) returns 403 `PREMIUM_REQUIRED` | `app/api/me/route.ts` |
| Grant and revoke API | `app/api/admin/premium/route.ts` |
| Staff panel form and log | `components/admin/PremiumGrantSection.tsx` |
| Editor locks the premium controls | `components/profile/EditProfileModal.tsx` |

## Verifying

- `npm run verify` has a "MatChat Premium" section. It checks the gate, the write
  refusal, self-grant refusal, the audit log, the grandfather backfill (which runs
  the real SQL from migration 0049), and that nothing outside `lib/premium.ts` and
  the demo seed writes the premium columns.
- `npm run verify:ui` checks the premium badge and the free-viewer locked state.
