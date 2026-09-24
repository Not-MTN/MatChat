import { z } from "zod";

/**
 * MatChat Estates — the shared vocabulary of maps, decks, rules and config.
 *
 * Phase 1 of the property-trading game (docs/MONOPOLY_AUDIT.md): the FORMATS
 * the engine and the UI both compile against, plus the validators that keep
 * hand-authored content honest. The engine (phase 2) adds its state and move
 * types beside these; nothing here knows what a turn is.
 *
 * Dependency rule, same as lib/games/types.ts: no drizzle, no schema, no
 * React — this file is imported by both the server and the board, and zod is
 * the one allowed dependency because the wire schemas live beside the shapes
 * they validate.
 *
 * ── ORIGINALITY ─────────────────────────────────────────────────────────────
 * Every name, card text, color and number in the shipped maps is ORIGINAL
 * work. "Monopoly" is a Hasbro trademark, and its board's names, card texts
 * and artwork are Hasbro copyrights; they appear nowhere in this module. The
 * map system is deliberately the licensing seam: should official content ever
 * be licensed, it arrives as a map definition, and the engine learns nothing
 * new.
 */

/* ── Colors and money ──────────────────────────────────────────────────────── */

/** A group's chip color, expressed once per property but validated as one per group. */
export const estatesColor = z.string().regex(/^#[0-9a-fA-F]{6}$/, "color must be #rrggbb");

/* ── Spaces ────────────────────────────────────────────────────────────────── */

/**
 * One space on one board. A map is a LOOP of these, index 0 the departure
 * space; movement arithmetic is modulo the loop's length, so boards other
 * than the classic forty work by construction.
 *
 * Rent is stored as a LADDER, never computed from price: the six rungs are
 * empty, one, two, three and four houses, then a hotel. Railroads carry their
 * own four-rung ladder (owned one through four). Keeping numbers in the data
 * — instead of formulas in the engine — is what lets a future map price its
 * board however it likes without touching a rule.
 */
export const estatesSpaceSchema = z.discriminatedUnion("kind", [
  /** The departure space. Passing it pays salary (the map's economy decides how much). */
  z.strictObject({ kind: z.literal("go"), name: z.string().min(1) }),
  z.strictObject({
    kind: z.literal("property"),
    name: z.string().min(1),
    /** Which color group this deed belongs to ("ember", "jade", …). */
    group: z.string().min(1),
    color: estatesColor,
    price: z.number().int().positive(),
    /** [empty, 1 house, 2, 3, 4, hotel] — exactly six rungs. */
    rent: z.tuple([
      z.number().int().nonnegative(),
      z.number().int().nonnegative(),
      z.number().int().nonnegative(),
      z.number().int().nonnegative(),
      z.number().int().nonnegative(),
      z.number().int().nonnegative(),
    ]),
    houseCost: z.number().int().positive(),
  }),
  z.strictObject({
    kind: z.literal("rail"),
    name: z.string().min(1),
    price: z.number().int().positive(),
    /** Rent by rails the owner holds: [1, 2, 3, 4]. */
    rent: z.tuple([
      z.number().int().nonnegative(),
      z.number().int().nonnegative(),
      z.number().int().nonnegative(),
      z.number().int().nonnegative(),
    ]),
  }),
  z.strictObject({
    kind: z.literal("utility"),
    name: z.string().min(1),
    price: z.number().int().positive(),
  }),
  /** A flat levy paid to the bank (or the Free Parking pot, when the rules say so). */
  z.strictObject({ kind: z.literal("tax"), name: z.string().min(1), amount: z.number().int().positive() }),
  /** Draw from the named deck. The deck's own name is the space's label. */
  z.strictObject({ kind: z.literal("draw"), deck: z.string().min(1) }),
  /** The lockup corner — "just visiting" when passed through peaceably. */
  z.strictObject({ kind: z.literal("jail"), name: z.string().min(1) }),
  /** The rest corner — inert by default, the pot's home when a jackpot rule is on. */
  z.strictObject({ kind: z.literal("free"), name: z.string().min(1) }),
  /** The officer corner — sends the landing player to the lockup. */
  z.strictObject({ kind: z.literal("goto-jail"), name: z.string().min(1) }),
]);
export type EstatesSpace = z.infer<typeof estatesSpaceSchema>;

/* ── Cards ─────────────────────────────────────────────────────────────────── */

/**
 * What one card CAN do, as a small closed vocabulary the engine interprets.
 * DELIBERATELY a union of concrete effects rather than a scripting language:
 * cards are data, the engine is the only interpreter, and a future map ships
 * new TEXTS — never new verbs. A map that genuinely needs a new verb is a
 * new engine feature, decided in code, not smuggled in content.
 */
export const estatesCardEffectSchema = z.discriminatedUnion("type", [
  /** Money to or from the bank: positive collects, negative pays. */
  z.strictObject({ type: z.literal("money"), amount: z.number().int() }),
  /**
   * Money with the whole table: positive collects the amount FROM every other
   * player, negative PAYS every other player the absolute amount.
   */
  z.strictObject({ type: z.literal("money-each-player"), amount: z.number().int() }),
  /**
   * Move to a named space ("go" resolves to the departure space). `collectGo`
   * says whether passing the departure space on the way pays salary — the
   * classic "advance" wording, kept explicit so a text can never lie.
   */
  z.strictObject({
    type: z.literal("move-to"),
    space: z.string().min(1),
    collectGo: z.boolean().optional(),
  }),
  /** Move backwards a fixed number of spaces. */
  z.strictObject({ type: z.literal("move-back"), spaces: z.number().int().positive() }),
  /**
   * Move forward to the NEAREST space of a kind (a rail or a utility). When
   * that space is owned, `rentMultiplier` scales the rent normally due — the
   * classic "pay twice" / "ten times the dice" wording, generalized.
   */
  z.strictObject({
    type: z.literal("move-nearest"),
    spaceKind: z.enum(["rail", "utility"]),
    rentMultiplier: z.number().int().positive().optional(),
  }),
  /** Straight to the lockup; never collects salary on the way. */
  z.strictObject({ type: z.literal("go-to-jail") }),
  /** A keepable card that leaves the lockup for free when used later. */
  z.strictObject({ type: z.literal("jail-free") }),
  /** Repairs: pay per house and per hotel held on the whole portfolio. */
  z.strictObject({
    type: z.literal("repair"),
    perHouse: z.number().int().nonnegative(),
    perHotel: z.number().int().nonnegative(),
  }),
]);
export type EstatesCardEffect = z.infer<typeof estatesCardEffectSchema>;

export const estatesCardSchema = z.strictObject({
  id: z.string().min(1),
  /** The face text — ORIGINAL, written for this map. */
  text: z.string().min(1),
  effects: z.array(estatesCardEffectSchema).min(1),
});
export type EstatesCard = z.infer<typeof estatesCardSchema>;

export const estatesDeckSchema = z.strictObject({
  id: z.string().min(1),
  /** Display name ("Fortune", "Townsfolk") — shown on draw spaces and reveals. */
  name: z.string().min(1),
  cards: z.array(estatesCardSchema).min(1),
});
export type EstatesDeck = z.infer<typeof estatesDeckSchema>;

/* ── The map ───────────────────────────────────────────────────────────────── */

/**
 * One whole board: the loop of spaces, the decks it draws from, and the
 * economy that prices survival on it. `version` is the same insurance the
 * state envelope's `v` is: a format change bumps it and old content is
 * rejected rather than misread.
 */
export const estatesMapSchema = z.strictObject({
  id: z.string().min(1),
  name: z.string().min(1),
  /** One line of lobby poetry ("The founding city, block by block."). */
  tagline: z.string().min(1),
  version: z.literal(1),
  economy: z.strictObject({
    /** Paid each time a player passes the departure space. */
    salary: z.number().int().positive(),
    /** The map's default purse; a rules override may change it. */
    startingMoney: z.number().int().positive(),
    /** One utility owned: die × first; two owned: die × second. */
    utilityMultipliers: z.tuple([z.number().int().positive(), z.number().int().positive()]),
  }),
  decks: z.array(estatesDeckSchema).min(1),
  spaces: z.array(estatesSpaceSchema).min(12),
  /**
   * Per-group face art: group id → public asset path (the deed postcard the
   * inspector shows for any deed of the group). Map CONTENT, drawn by the
   * board: a map without art falls back to its group color and glyph. Paths
   * must stay inside /games/ — map content is never a URL to the internet.
   */
  art: z
    .record(z.string().min(1), z.string().regex(/^\/games\/[a-z0-9-]+\.(png|jpe?g|webp)$/))
    .optional(),
  /** Per-group tile glyph: group id → the one picture a tile face shows. */
  glyphs: z.record(z.string().min(1), z.string().min(1)).optional(),
});
export type EstatesMap = z.infer<typeof estatesMapSchema>;

/**
 * The checks a schema cannot express: the map as a GAME, not the map as JSON.
 * The registry runs this at module load and refuses to build on a failure —
 * the demo-seed philosophy: content that could never have been played should
 * never reach a player. Returns every problem it finds; empty means playable.
 */
export function validateEstatesMap(map: EstatesMap): string[] {
  const problems: string[] = [];
  const seen = <T>(items: T[], what: string, key: (item: T) => string) => {
    const have = new Set<string>();
    for (const item of items) {
      const k = key(item);
      if (have.has(k)) problems.push(`duplicate ${what} "${k}"`);
      have.add(k);
    }
  };
  // Only NAMED spaces can collide by name — anonymous draw wells are a kind,
  // not an identity, and the board intentionally repeats them.
  seen(
    map.spaces.filter((s): s is EstatesSpace & { name: string } => "name" in s),
    "space name",
    (s) => s.name
  );
  seen(map.decks, "deck id", (d) => d.id);
  seen(
    map.decks.flatMap((d) => d.cards),
    "card id",
    (c) => c.id
  );

  // The four corners exist exactly once each, and the loop departs from index 0.
  for (const kind of ["go", "jail", "free", "goto-jail"] as const) {
    const count = map.spaces.filter((s) => s.kind === kind).length;
    if (count !== 1) problems.push(`expected exactly one "${kind}" space, found ${count}`);
  }
  if (map.spaces[0]?.kind !== "go") problems.push("the loop must depart from the \"go\" space at index 0");

  const spaceByName = new Map(map.spaces.filter((s) => "name" in s).map((s) => [(s as { name: string }).name, s]));
  const deckIds = new Set(map.decks.map((d) => d.id));

  for (const [index, space] of map.spaces.entries()) {
    if (space.kind === "draw" && !deckIds.has(space.deck)) {
      problems.push(`draw space ${index} references deck "${space.deck}", which the map does not define`);
    }
  }

  // Groups: consistent color per group, at least two deeds each (a group of
  // one can never be completed, so it is not a group — it is a bug).
  const groups = new Map<string, { color: string; count: number }>();
  for (const space of map.spaces) {
    if (space.kind !== "property") continue;
    const g = groups.get(space.group) ?? { color: space.color, count: 0 };
    if (g.color !== space.color) problems.push(`group "${space.group}" mixes colors ${g.color} and ${space.color}`);
    g.count++;
    groups.set(space.group, g);
  }
  for (const [name, g] of groups) {
    if (g.count < 2) problems.push(`group "${name}" has a single deed — a group needs at least two`);
  }

  // Card targets resolve: every named destination is a space that exists
  // (or the reserved "go"), and every nearest-kind exists on this board.
  for (const deck of map.decks) {
    for (const card of deck.cards) {
      const movement = new Set(["move-to", "move-back", "move-nearest", "go-to-jail"]);
      const firstMove = card.effects.findIndex((e) => movement.has(e.type));
      if (firstMove !== -1 && firstMove !== card.effects.length - 1) {
        problems.push(`card "${card.id}" has effects after its movement — movement must close a card (the engine resolves the landing last)`);
      }
      for (const effect of card.effects) {
        if (effect.type === "move-to" && effect.space !== "go" && !spaceByName.has(effect.space)) {
          problems.push(`card "${card.id}" moves to "${effect.space}", which is not a space on the map`);
        }
        if (effect.type === "move-nearest" && !map.spaces.some((s) => s.kind === effect.spaceKind)) {
          problems.push(`card "${card.id}" seeks the nearest ${effect.spaceKind}, which the map has none of`);
        }
      }
    }
  }
  return problems;
}

/* ── Rules ─────────────────────────────────────────────────────────────────── */

/**
 * A resolved ruleset: the full, flat list of household decisions the engine
 * consults — the ANSWER, after the mode preset and the host's overrides have
 * been folded together. Modes are vocabulary (rules.ts); this is law.
 *
 * Every field is a real lever: a mode that changed nothing would be a fake
 * button, and the phase-1 pins assert each preset differs from classic in
 * specific, named ways.
 */
export interface EstatesRules {
  /** A declined purchase goes to auction (true) or the deed stays with the bank (false). */
  auctions: boolean;
  /** Owners may mortgage deeds for cash and lift mortgages for cost + 10%. */
  mortgages: boolean;
  /** Buildings must rise evenly across a group: no second house anywhere before a first everywhere. */
  evenBuild: boolean;
  /** Failed doubles attempts allowed before the fine is mandatory (1–5). */
  jailTurns: number;
  /** The price of leaving the lockup early (0 makes jailing purely positional play). */
  jailFine: number;
  /** Taxes and card fines accumulate on the rest corner for the next landing player. */
  freeParkingJackpot: boolean;
  /** Salary multiplier for landing EXACTLY on the departure space (1 = classic, 2 = the house rule). */
  goLandingMultiplier: 1 | 2;
  /**
   * MatChat's speed variant: roll three dice for movement, and a triplet
   * (all three equal) grants the extra turn a double would — faster laps, more
   * collisions, quicker pressure. Original to MatChat Estates; not claimed as
   * any published rule.
   */
  speedDie: boolean;
  /** Cash in hand at the departure space. */
  startingMoney: number;
  /**
   * The short-game lever: the first elimination ends the session with
   * rankings by remaining wealth, instead of the marathon to one survivor.
   */
  endOnFirstBankruptcy: boolean;
  /**
   * The OTHER short-game lever, and the one that bounds a table no elimination
   * ever reaches: after this many FULL rounds (a round is one turn each), the
   * gavel falls on the clock the rules set and the table is ranked by net
   * worth — the richest purse takes the city. `0` is the founding marathon,
   * and the reason the default is still zero: Classic's whole promise is
   * "until somebody owns it all". Quick and Speed — the modes that advertise a
   * midweek length — are where an honest bound belongs, and a host may set one
   * on any table.
   *
   * This is a RULE, not a clock: nothing in the engine reads the wall time,
   * the counter is stored in the state, and a table that never reaches the
   * limit behaves exactly as it did before the field existed.
   */
  roundLimit: number;
  /**
   * Team structure — "none" for every classic table, "duos" for the
   * partnership game (explicit team economy: shared victory, individual
   * purses, free transfers between partners, group completion counting the
   * PARTNERSHIP's deeds). A union, not a boolean: future sizes grow the type,
   * not the checks.
   */
  teams: "none" | "duos";
}
