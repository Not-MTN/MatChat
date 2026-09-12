/**
 * Client-safe mapping from a catalog song row to the player's MusicTrack.
 *
 * Lives in its own module so browser components can import it without pulling
 * the catalog data layer (and its drizzle dependency) into the client bundle.
 */
import type { MusicTrack } from "@/lib/player";

export type CatalogSong = {
  id: string;
  title: string;
  artist: string;
  album: string;
  genre: string | null;
  year: number | null;
  artworkUrl: string;
  audioUrl: string;
  durationMs: number | null;
  plays: number;
  uploadedBy: string;
  /**
   * The PUBLIC credit for this song — the uploader's staff nickname (or their
   * display name while they are staff). Resolved server-side by the catalog
   * layer so no client ever needs the uploader's account data to render
   * "Added by …". Never null once it has been through the catalog read path;
   * null only on a row-shaped object that has not been attributed yet.
   */
  addedBy: string | null;
  createdAt: string;
};

/** The one mapping every player-facing surface goes through. */
export function songToTrack(s: CatalogSong): MusicTrack {
  return {
    provider: "matchat",
    trackId: s.id,
    title: s.title,
    artist: s.artist,
    album: s.album,
    artworkUrl: s.artworkUrl,
    sourceUrl: s.audioUrl,
    durationMs: s.durationMs ?? undefined,
    attribution: s.genre ? `${s.album} · ${s.genre}` : s.album,
  };
}
