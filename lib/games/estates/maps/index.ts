import {
  estatesMapSchema,
  validateEstatesMap,
  type EstatesMap,
} from "../types";
import { classic } from "./classic";

/**
 * The map registry — the Estates half of what ENGINES is, and its licensing
 * seam (docs/MONOPOLY_AUDIT.md §G9). A map is CONTENT: an id, a loop of
 * spaces, two or more decks and an economy — the engine reads whatever this
 * registry holds and never names a map of its own. Adding World, Fantasy,
 * Future, Seasonal (or one day licensed official content, or a community map
 * graduated from the editor) is exactly one module here plus one line below.
 *
 * Every map is validated AT MODULE LOAD, twice: parsed by the zod schema
 * (the format) and walked by validateEstatesMap (the game — targets that
 * resolve, groups that complete, corners that exist). The demo-seed
 * philosophy applies to content: a map that could never have been played
 * must never reach a player, so an invalid one throws at boot rather than at
 * somebody's game night.
 */
export const ESTATES_MAPS: Record<string, EstatesMap> = {
  classic,
};

export const MAP_IDS = Object.keys(ESTATES_MAPS);

/** Resolve a map id as stored in a config, or claimed by a request. */
export function mapFor(id: string | null | undefined): EstatesMap | null {
  if (!id) return null;
  return Object.prototype.hasOwnProperty.call(ESTATES_MAPS, id) ? ESTATES_MAPS[id]! : null;
}

for (const map of Object.values(ESTATES_MAPS)) {
  const parsed = estatesMapSchema.safeParse(map);
  if (!parsed.success) {
    throw new Error(
      `estates map "${map.id}" fails its schema: ${parsed.error.issues
        .map((i) => `${i.path.join(".")}: ${i.message}`)
        .join("; ")}`
    );
  }
  const problems = validateEstatesMap(map);
  if (problems.length > 0) {
    throw new Error(`estates map "${map.id}" is not a playable board:\n  ${problems.join("\n  ")}`);
  }
}
