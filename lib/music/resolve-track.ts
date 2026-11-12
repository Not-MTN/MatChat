import type { Db } from "@/lib/db";
import type { MusicProvider, MusicTrack } from "@/lib/player";
import { songById, songToTrack } from "@/lib/music/catalog";
import { authoritativeTrack } from "@/lib/music/providers";

/**
 * Re-resolve a `{ provider, trackId }` reference server-side so no client can
 * ever inject an arbitrary stream/preview URL into a shared listening session,
 * party queue, or profile anthem.
 */
export async function resolveVerifiedTrack(
  db: Db,
  ref: { provider: MusicProvider; trackId: string }
): Promise<MusicTrack | null> {
  if (ref.provider === "matchat") {
    const found = await songById(db, ref.trackId);
    return found ? songToTrack(found) : null;
  }
  return authoritativeTrack(ref.provider, ref.trackId);
}
