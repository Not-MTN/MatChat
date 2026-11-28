/**
 * Browser-side caller for GET /api/music/identify. The route is read-only and
 * staff-gated; this wrapper just packages the file's metadata for it and
 * normalizes the two failure modes: `match: null` = "nothing confident found —
 * ask the uploader", thrown = "couldn't check online" (route 503), both of
 * which the forms render honestly. With `wantArt`, the result can also carry
 * `artwork` (cover bytes found online) when the file had none.
 */

export type IdentifyQuery = {
  /** Only the fields worth searching by (junk names are excluded by callers). */
  title?: string;
  artist?: string;
  album?: string;
  durationMs?: number;
};

export type TrackIdentity = {
  title: string;
  artist: string;
  album: string;
};

export type IdentifyArtwork = {
  mime: string;
  /** base64 of the image bytes — stage through the normal verified upload. */
  dataBase64: string;
};

export type IdentifyResult = {
  match: TrackIdentity | null;
  artwork?: IdentifyArtwork | null;
  /** Synced (LRC) lyrics of the verified match, when the provider has any. */
  lyrics?: string | null;
};

export class IdentifyServiceError extends Error {
  constructor(message = "Lookup service is temporarily unavailable") {
    super(message);
    this.name = "IdentifyServiceError";
  }
}

export async function identifyTrack(
  query: IdentifyQuery,
  opts: { wantArt?: boolean; signal?: AbortSignal } = {}
): Promise<IdentifyResult> {
  const params = new URLSearchParams();
  if (query.title) params.set("title", query.title);
  if (query.artist) params.set("artist", query.artist);
  if (query.album) params.set("album", query.album);
  if (query.durationMs != null && query.durationMs > 0) params.set("durationMs", String(Math.round(query.durationMs)));
  if (opts.wantArt) params.set("art", "1");
  const res = await fetch(`/api/music/identify?${params.toString()}`, {
    cache: "no-store",
    ...(opts.signal ? { signal: opts.signal } : {}),
  });
  if (res.status === 503 || res.status === 429) {
    let message = "Lookup service is temporarily unavailable";
    try {
      const body = (await res.json()) as { error?: string };
      if (body?.error) message = body.error;
    } catch {
      /* body is gone; keep the default message */
    }
    throw new IdentifyServiceError(message);
  }
  if (!res.ok) throw new IdentifyServiceError();
  const body = (await res.json()) as { match: TrackIdentity | null; artwork?: IdentifyArtwork | null; lyrics?: string | null };
  return { match: body.match ?? null, artwork: body.artwork ?? null, lyrics: body.lyrics ?? null };
}
