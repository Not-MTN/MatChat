import { z } from "zod";
import { mapFor } from "./maps";
import type { EstatesMap, EstatesRules } from "./types";

/**
 * Estates modes — the host's one-word answer to "what kind of game", and the
 * engine's ruleset resolution.
 *
 * THE MODE RULE (from docs/MONOPOLY_AUDIT.md): no superficial mode buttons.
 * Every preset below differs from classic in named, checkable ways, and the
 * phase-1 harness pins each difference so a future edit cannot quietly turn a
 * mode into a costume. What a mode may NOT do is decided too: modes adjust
 * rules and seating constraints, never maps, decks or artwork.
 *
 * Seat constraints (duel needs exactly two players, ffa at least three,
 * teams2v2 an even four-or-more) are NOT enforced here — the config schema
 * cannot see the guest list. They are the engine's answer at initialState
 * time, where `InitialStateOptions.seats` arrives with the challenge.
 */

export const ESTATES_MODES = [
  "classic",
  "quick",
  "speed",
  "duel",
  "ffa",
  "teams2v2",
  "custom",
] as const;
export type EstatesMode = (typeof ESTATES_MODES)[number];

export const ESTATES_MODE_LABEL: Record<EstatesMode, string> = {
  classic: "Classic",
  quick: "Quick",
  speed: "Speed",
  duel: "1v1 Duel",
  ffa: "Free For All",
  teams2v2: "Teams 2v2",
  custom: "Custom",
};

export const ESTATES_MODE_BLURB: Record<EstatesMode, string> = {
  classic: "The founding marathon. Full rules, last owner standing wins.",
  quick: "A midweek-length game — deeper pockets, double salary on Departure, first elimination ends it.",
  speed: "The three-dice brawl. Speed rolls, a jackpot on Fountain Rest, everything faster.",
  duel: "A tight two-player match — leaner purses, shorter stays in the Lockup.",
  ffa: "The big-table elimination race. Jackpots build, first bankruptcy settles the score.",
  teams2v2: "Partnerships at the classic table. Win together, or not at all.",
  custom: "The host decides every house rule, one by one.",
};

/**
 * One mode's preset row. `startingMoney` may be left undefined to mean "the
 * map's own purse" — a mode is an accent, not a repricing of every board.
 */
type Preset = Omit<EstatesRules, "startingMoney"> & { startingMoney?: number };

const BASE: Preset = {
  auctions: true,
  mortgages: true,
  evenBuild: true,
  jailTurns: 3,
  jailFine: 50,
  freeParkingJackpot: false,
  goLandingMultiplier: 1,
  speedDie: false,
  endOnFirstBankruptcy: false,
  roundLimit: 0,
  teams: "none",
};

/**
 * The presets. `roundLimit` is set only where the mode's own blurb promises a
 * shorter evening — Classic, Duel and Custom keep the founding marathon (0),
 * and a host may put a bound on any table from the start sheet. A table whose
 * limit is 0 behaves exactly as it did before the field existed, which is what
 * keeps this a new lever rather than a new game.
 */
export const ESTATES_MODE_PRESET: Record<EstatesMode, Preset> = {
  classic: { ...BASE },
  quick: {
    ...BASE,
    goLandingMultiplier: 2,
    jailTurns: 2,
    startingMoney: 2000,
    endOnFirstBankruptcy: true,
    roundLimit: 20,
  },
  speed: {
    ...BASE,
    speedDie: true,
    goLandingMultiplier: 2,
    jailTurns: 2,
    startingMoney: 2500,
    freeParkingJackpot: true,
    endOnFirstBankruptcy: true,
    roundLimit: 15,
  },
  duel: {
    ...BASE,
    jailTurns: 2,
    startingMoney: 1200,
  },
  ffa: {
    ...BASE,
    freeParkingJackpot: true,
    endOnFirstBankruptcy: true,
    roundLimit: 30,
  },
  teams2v2: {
    ...BASE,
    teams: "duos",
    roundLimit: 30,
  },
  custom: { ...BASE },
};

/* ── The config schema ───────────────────────────────────────────────────── */

/**
 * The house-rule knobs a host may touch at creation time. Every field is
 * optional: the mode preset fills what is not named, and bounds here are
 * GAME bounds (a jail term of ninety turns is not a house rule, it is a
 * denial of service against seven friends). Unknown keys are REJECTED — the
 * strict-object rule from moveSchema, applied to the only other game input.
 */
const estatesRulesOverrides = z.strictObject({
  auctions: z.boolean().optional(),
  mortgages: z.boolean().optional(),
  evenBuild: z.boolean().optional(),
  jailTurns: z.number().int().min(1).max(5).optional(),
  jailFine: z.number().int().min(0).max(500).optional(),
  freeParkingJackpot: z.boolean().optional(),
  goLandingMultiplier: z.union([z.literal(1), z.literal(2)]).optional(),
  speedDie: z.boolean().optional(),
  startingMoney: z.number().int().min(500).max(5000).optional(),
  endOnFirstBankruptcy: z.boolean().optional(),
  roundLimit: z.number().int().min(0).max(99).optional(),
});

/**
 * What a host may send when creating an Estates game. This becomes the
 * ENGINE's `configSchema` when the kind registers (phase 2 — the challenge
 * path refuses config for config-less kinds until then), and it is validated
 * exactly once, server-side, before the row exists.
 *
 * `mapId` is checked against the LIVE registry here so the refusal names the
 * problem ("unknown map") instead of a parser shrug; the registry failing to
 * hold a map the engine was told to load is a boot error, not a user error.
 */
export const estatesConfigSchema = z
  .strictObject({
    // The settings sheet sends ONLY the knobs the host touched, so a config
    // with one rule and no map is the NORMAL one-knob send — the founding map
    // answers, exactly as `mode` already answers with its default. A host who
    // names a map still overrides (the superRefine below still refuses an
    // unknown one by name).
    mapId: z.string().min(1).default("classic"),
    mode: z.enum(ESTATES_MODES).default("classic"),
    rules: estatesRulesOverrides.optional(),
  })
  .superRefine((config, ctx) => {
    if (!mapFor(config.mapId)) {
      ctx.addIssue({ code: "custom", path: ["mapId"], message: `unknown map "${config.mapId}"` });
    }
  });
export type EstatesConfig = z.infer<typeof estatesConfigSchema>;

/* ── Resolution ──────────────────────────────────────────────────────────── */

/**
 * Fold mode preset and host overrides into the law the engine plays by:
 * preset first, overrides second, the map's purse as the fallback
 * `startingMoney`. Pure and total — given the same config and map it answers
 * identically, which is what the engine's replay property needs from
 * everything it touches.
 */
export function resolveEstatesRules(config: EstatesConfig, map: EstatesMap): EstatesRules {
  const preset = ESTATES_MODE_PRESET[config.mode];
  const over = config.rules ?? {};
  return {
    auctions: over.auctions ?? preset.auctions,
    mortgages: over.mortgages ?? preset.mortgages,
    evenBuild: over.evenBuild ?? preset.evenBuild,
    jailTurns: over.jailTurns ?? preset.jailTurns,
    jailFine: over.jailFine ?? preset.jailFine,
    freeParkingJackpot: over.freeParkingJackpot ?? preset.freeParkingJackpot,
    goLandingMultiplier: over.goLandingMultiplier ?? preset.goLandingMultiplier,
    speedDie: over.speedDie ?? preset.speedDie,
    startingMoney: over.startingMoney ?? preset.startingMoney ?? map.economy.startingMoney,
    endOnFirstBankruptcy: over.endOnFirstBankruptcy ?? preset.endOnFirstBankruptcy,
    roundLimit: over.roundLimit ?? preset.roundLimit,
    teams: preset.teams,
  };
}
