import type { MusicTrack } from "@/lib/player";

/**
 * One card per album on a shelf.
 *
 * A shelf is a row of covers, and five songs off one record are the same cover
 * five times — the row reads as a rendering glitch rather than as five things
 * to play. The first song from each album stays where it was; later ones from
 * an album already on the row are held back, and only return (at the end) when
 * the row would otherwise be too short to be worth scrolling.
 *
 * This only decides what is *shown*. Callers keep passing the full list as the
 * queue, so pressing play still runs through every song.
 */
export const SHELF_MIN = 6;

export function albumKey(t: MusicTrack): string {
  const album = t.album?.trim().toLowerCase();
  if (album) return `a:${album}\0${t.artist.trim().toLowerCase()}`;
  if (t.artworkUrl) return `c:${t.artworkUrl}`;
  return `t:${t.provider}:${t.trackId}`;
}

export function oneFromEachAlbum<T>(items: T[], trackOf: (item: T) => MusicTrack): T[] {
  const seen = new Set<string>();
  const first: T[] = [];
  const repeats: T[] = [];
  for (const item of items) {
    const k = albumKey(trackOf(item));
    if (seen.has(k)) repeats.push(item);
    else {
      seen.add(k);
      first.push(item);
    }
  }
  return first.length >= SHELF_MIN
    ? first
    : first.concat(repeats.slice(0, SHELF_MIN - first.length));
}
