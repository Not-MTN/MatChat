"use client";
import React, { useEffect, useRef, useState } from "react";
import {
  useCatalogBrowse,
  useCreateSong,
  useDeleteSong,
  useMusicAccess,
  type CatalogSong,
} from "@/lib/music/client";
import { uploadFile, probeFile, formatBytes, formatDuration } from "@/components/chat/uploads";
import { toast } from "sonner";
import { Artwork } from "./MiniPlayerBar";

/**
 * Admin tooling for the music catalog: add songs (file + required metadata)
 * and remove them.
 *
 * REQUIRED fields — title, artist, album, cover art, audio file — are enforced
 * in the form AND again server-side; the "more" fields (genre, year) are
 * optional. Uploads go through the standard pipeline first, so bytes are
 * sniffed and size is measured before a catalog row can reference them.
 */
export function AdminMusicSheet({
  open,
  onClose,
}: {
  open: boolean;
  onClose: () => void;
}) {
  const [tab, setTab] = useState<"add" | "manage">("add");
  const access = useMusicAccess();

  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") onClose();
    };
    window.addEventListener("keydown", onKey);
    const prev = document.body.style.overflow;
    document.body.style.overflow = "hidden";
    return () => {
      window.removeEventListener("keydown", onKey);
      document.body.style.overflow = prev;
    };
  }, [open, onClose]);

  if (!open) return null;

  return (
    <div className="fixed inset-0 z-[60]" data-admin-music="">
      <div className="mc-backdrop fade-in absolute inset-0 backdrop-blur-[2px]" onClick={onClose} />
      <div
        role="dialog"
        aria-modal="true"
        aria-label="Manage music"
        className="absolute inset-x-0 bottom-0 mx-auto flex max-h-[92vh] w-full max-w-lg flex-col rounded-t-3xl border border-line/50 bg-pop/95 shadow-modal backdrop-blur-xl sm:bottom-auto sm:top-1/2 sm:max-h-[min(720px,90vh)] sm:-translate-y-1/2 sm:rounded-3xl"
      >
        <div className="flex items-center gap-2 border-b border-line/60 px-4 py-3">
          <h2 className="min-w-0 flex-1 text-[15px] font-bold text-ink">Manage music</h2>
          <button
            type="button"
            onClick={onClose}
            className="rounded-full px-2.5 py-1 text-[12px] font-semibold text-mist transition-colors hover:bg-hover hover:text-ink"
          >
            Close
          </button>
        </div>

        <div className="flex gap-1 border-b border-line/60 px-4 py-2">
          {(
            [
              ["add", "Add song"],
              ["manage", `Catalog${access.data ? ` · ${access.data.counts.songs}` : ""}`],
            ] as const
          ).map(([id, label]) => (
            <button
              key={id}
              type="button"
              onClick={() => setTab(id)}
              className={`rounded-full px-3 py-1.5 text-[12px] font-semibold transition-colors ${
                tab === id ? "bg-accent text-white" : "bg-inset text-mist hover:bg-hover hover:text-ink"
              }`}
            >
              {label}
            </button>
          ))}
        </div>

        <div className="min-h-0 flex-1 overflow-y-auto p-4">
          {tab === "add" ? <AddSongForm onAdded={() => setTab("manage")} /> : <ManageSongs />}
        </div>
      </div>
    </div>
  );
}

/* ── add song ─────────────────────────────────────────────────────────────── */

type Staged = { file: File; key: string; url: string; mime: string } | null;

function AddSongForm({ onAdded }: { onAdded: () => void }) {
  const [title, setTitle] = useState("");
  const [artist, setArtist] = useState("");
  const [album, setAlbum] = useState("");
  const [genre, setGenre] = useState("");
  const [year, setYear] = useState("");
  const [audio, setAudio] = useState<Staged>(null);
  const [art, setArt] = useState<Staged>(null);
  const [durationMs, setDurationMs] = useState<number | null>(null);
  const [busy, setBusy] = useState(false);
  /**
   * What is uploading right now, and how far it is. The percentage is the
   * difference between "slow" and "broken": a stalled transfer shows the same
   * bar frozen at its last fraction until the stall guard errors it out.
   */
  const [progress, setProgress] = useState<{ label: string; fraction: number | null } | null>(null);
  const audioInput = useRef<HTMLInputElement>(null);
  const artInput = useRef<HTMLInputElement>(null);
  const audioPickSeq = useRef(0);
  const createSong = useCreateSong();

  const pickAudio = async (file: File | null) => {
    setAudio(null);
    setDurationMs(null);
    if (!file) return;
    setProgress({ label: "Uploading audio…", fraction: null });
    try {
      const meta = await uploadFile(file, {
        kind: "audio",
        onProgress: (f) => setProgress({ label: "Uploading audio…", fraction: f }),
      });
      // The bytes are stored: unblock the form immediately. The duration probe
      // (up to a few seconds for a format the browser must decode) finishes in
      // the background — letting it hold the "Uploading…" state made the form
      // look stuck long after the file had already landed.
      setProgress(null);
      setAudio({ file, key: meta.key, url: meta.url, mime: meta.mimeType });
      const seq = ++audioPickSeq.current;
      probeFile(file)
        .catch(() => null)
        .then((probed) => {
          if (seq === audioPickSeq.current && probed?.duration) {
            setDurationMs(Math.round(probed.duration));
          }
        });
    } catch (err) {
      audioPickSeq.current++;
      setProgress(null);
      toast.error((err as Error)?.message || "Audio upload failed");
    }
  };

  const pickArt = async (file: File | null) => {
    setArt(null);
    if (!file) return;
    setProgress({ label: "Uploading cover…", fraction: null });
    try {
      const meta = await uploadFile(file, {
        kind: "photo",
        onProgress: (f) => setProgress({ label: "Uploading cover…", fraction: f }),
      });
      setArt({ file, key: meta.key, url: meta.url, mime: meta.mimeType });
      setProgress(null);
    } catch (err) {
      setProgress(null);
      toast.error((err as Error)?.message || "Cover upload failed");
    }
  };

  const canSubmit =
    title.trim().length > 0 &&
    artist.trim().length > 0 &&
    album.trim().length > 0 &&
    !!audio &&
    !!art &&
    !busy;

  const submit = async () => {
    if (!canSubmit || !audio || !art) return;
    setBusy(true);
    try {
      await createSong.mutateAsync({
        title: title.trim(),
        artist: artist.trim(),
        album: album.trim(),
        ...(genre.trim() ? { genre: genre.trim() } : {}),
        ...(year.trim() && /^\d{4}$/.test(year.trim()) ? { year: Number(year.trim()) } : {}),
        // Catalog playback goes through /api/music/files/<key> — the
        // catalog-aware ACL route — never the uploader-private /api/files URL.
        audioUrl: `/api/music/files/${audio.key.split("/").map(encodeURIComponent).join("/")}`,
        audioKey: audio.key,
        artworkUrl: `/api/music/files/${art.key.split("/").map(encodeURIComponent).join("/")}`,
        artworkKey: art.key,
        ...(durationMs ? { durationMs } : {}),
      });
      toast.success(`“${title.trim()}” added to the catalog`);
      setTitle("");
      setArtist("");
      setAlbum("");
      setGenre("");
      setYear("");
      setAudio(null);
      setArt(null);
      setDurationMs(null);
      onAdded();
    } catch (err) {
      toast.error((err as Error)?.message || "Couldn't add the song");
    } finally {
      setBusy(false);
    }
  };

  const field = "mc-input w-full";
  const label = "mb-1 block text-[12px] font-semibold text-mist";

  return (
    <div className="space-y-3.5" data-add-song-form="">
      {progress ? (
        <div>
          <p className="text-[12px] font-semibold text-accent">
            {progress.label}
            {progress.fraction != null ? ` · ${Math.round(progress.fraction * 100)}%` : ""}
          </p>
          <div className="mt-1 h-1 overflow-hidden rounded-full bg-inset">
            <div
              className="h-full rounded-full bg-accent transition-[width] duration-200"
              style={{ width: `${Math.round((progress.fraction ?? 0) * 100)}%` }}
            />
          </div>
        </div>
      ) : null}

      <div className="grid grid-cols-2 gap-2.5">
        <button
          type="button"
          onClick={() => audioInput.current?.click()}
          className={`flex min-h-24 flex-col items-center justify-center gap-1 rounded-xl border border-dashed p-3 text-center transition-colors ${
            audio ? "border-accent/50 bg-accent/5" : "border-line hover:bg-hover"
          }`}
        >
          <span className="text-lg" aria-hidden="true">🎵</span>
          <span className="text-[12px] font-semibold text-ink">{audio ? audio.file.name.slice(0, 22) : "Audio file *"}</span>
          <span className="text-[10px] text-fog">
            {audio ? formatBytes(audio.file.size) : "MP3, M4A, OGG…"}
          </span>
        </button>
        <button
          type="button"
          onClick={() => artInput.current?.click()}
          className={`flex min-h-24 flex-col items-center justify-center gap-1 overflow-hidden rounded-xl border border-dashed p-3 text-center transition-colors ${
            art ? "border-accent/50 bg-accent/5" : "border-line hover:bg-hover"
          }`}
        >
          {art ? (
            // eslint-disable-next-line @next/next/no-img-element
            <img src={art.url} alt="" className="h-16 w-16 rounded-lg object-cover" />
          ) : (
            <>
              <span className="text-lg" aria-hidden="true">🖼️</span>
              <span className="text-[12px] font-semibold text-ink">Cover art *</span>
              <span className="text-[10px] text-fog">JPG / PNG</span>
            </>
          )}
        </button>
      </div>
      {/*
        Clear the input after every pick, like the rest of the app's file
        inputs: otherwise the picker reopens pre-loaded with the previous file
        and picking the SAME file again fires no change event at all.
      */}
      <input
        ref={audioInput}
        type="file"
        accept="audio/*"
        hidden
        onChange={(e) => {
          const f = e.target.files?.[0] ?? null;
          e.target.value = "";
          void pickAudio(f);
        }}
      />
      <input
        ref={artInput}
        type="file"
        accept="image/*"
        hidden
        onChange={(e) => {
          const f = e.target.files?.[0] ?? null;
          e.target.value = "";
          void pickArt(f);
        }}
      />

      <div>
        <label className={label} htmlFor="song-title">Song name *</label>
        <input id="song-title" className={field} value={title} onChange={(e) => setTitle(e.target.value)} placeholder="Real name — no file names" maxLength={200} />
      </div>
      <div>
        <label className={label} htmlFor="song-artist">Artist *</label>
        <input id="song-artist" className={field} value={artist} onChange={(e) => setArtist(e.target.value)} placeholder="Who performs it" maxLength={200} />
      </div>
      <div>
        <label className={label} htmlFor="song-album">Album *</label>
        <input id="song-album" className={field} value={album} onChange={(e) => setAlbum(e.target.value)} placeholder="Album / single it belongs to" maxLength={200} />
      </div>
      <div className="grid grid-cols-2 gap-2.5">
        <div>
          <label className={label} htmlFor="song-genre">Genre <span className="font-normal text-fog">(optional)</span></label>
          <input id="song-genre" className={field} value={genre} onChange={(e) => setGenre(e.target.value)} placeholder="pop, rock…" maxLength={60} />
        </div>
        <div>
          <label className={label} htmlFor="song-year">Year <span className="font-normal text-fog">(optional)</span></label>
          <input id="song-year" className={field} value={year} onChange={(e) => setYear(e.target.value)} placeholder="2024" inputMode="numeric" maxLength={4} />
        </div>
      </div>
      {durationMs ? (
        <p className="text-[11px] text-fog">Length: {formatDuration(durationMs)}</p>
      ) : null}

      <button
        type="button"
        onClick={() => void submit()}
        disabled={!canSubmit}
        className="min-h-11 w-full rounded-full bg-gradient-to-r from-accent to-accent-strong text-[13px] font-bold text-white shadow-md transition-all hover:scale-[1.01] hover:shadow-lg active:scale-[0.99] disabled:opacity-50 sm:min-h-0 sm:py-2.5"
      >
        {busy ? "Adding…" : "Add to catalog"}
      </button>
      <p className="text-center text-[11px] leading-snug text-fog">
        * required — name, artist, album, cover and audio. Everything else is optional.
      </p>
    </div>
  );
}

/* ── manage songs ─────────────────────────────────────────────────────────── */

function ManageSongs() {
  const browse = useCatalogBrowse(true);
  const deleteSong = useDeleteSong();
  const [confirmId, setConfirmId] = useState<string | null>(null);

  const items: CatalogSong[] = browse.data?.items ?? [];

  return (
    <div data-manage-songs="">
      {browse.isLoading ? (
        <p className="py-8 text-center text-[13px] text-mist">Loading catalog…</p>
      ) : items.length === 0 ? (
        <p className="py-8 text-center text-[13px] text-mist">
          The catalog is empty — add the first song.
        </p>
      ) : (
        <ul className="overflow-hidden rounded-2xl border border-line/60 bg-panel/80">
          {items.map((s, i) => (
            <li key={s.id} className={i > 0 ? "border-t border-line" : ""}>
              <div className="flex items-center gap-3 px-2.5 py-2">
                <Artwork track={{ provider: "matchat", trackId: s.id, title: s.title, artist: s.artist, artworkUrl: s.artworkUrl }} size={40} />
                <div className="min-w-0 flex-1">
                  <p className="truncate text-[13px] font-semibold text-ink">{s.title}</p>
                  <p className="truncate text-[11px] text-mist">
                    {s.artist} · {s.album}
                    {s.plays > 0 ? ` · ${s.plays} plays` : ""}
                    {s.addedBy ? ` · added by ${s.addedBy}` : ""}
                  </p>
                </div>
                {confirmId === s.id ? (
                  <span className="flex gap-1.5">
                    <button
                      type="button"
                      onClick={() => {
                        deleteSong.mutate(s.id, {
                          onSuccess: () => toast("Removed from catalog"),
                          onError: (err) => toast.error((err as Error).message),
                        });
                        setConfirmId(null);
                      }}
                      className="rounded-full bg-danger/15 px-2.5 py-1 text-[11px] font-bold text-danger"
                    >
                      Delete
                    </button>
                    <button
                      type="button"
                      onClick={() => setConfirmId(null)}
                      className="rounded-full px-2 py-1 text-[11px] font-semibold text-mist"
                    >
                      Keep
                    </button>
                  </span>
                ) : (
                  <button
                    type="button"
                    onClick={() => setConfirmId(s.id)}
                    className="flex h-9 w-9 items-center justify-center rounded-full text-fog transition-colors hover:bg-hover hover:text-danger"
                    aria-label={`Delete ${s.title}`}
                  >
                    <TrashGlyph />
                  </button>
                )}
              </div>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}

function TrashGlyph() {
  return (
    <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <path d="M3 6h18M8 6V4h8v2M6 6l1 14h10l1-14M10 11v6M14 11v6" />
    </svg>
  );
}
