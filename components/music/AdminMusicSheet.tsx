"use client";
import { useT as useUiText } from "@/lib/i18n";
import { Trans as PersianText, useT as usePersianText } from "@/lib/i18n";
import React, { useCallback, useEffect, useRef, useState } from "react";
import {
  useCatalogBrowse,
  useCreateSong,
  useDeleteSong,
  useUpdateSongMetadata,
  useMusicAccess,
  type CatalogSong,
} from "@/lib/music/client";
import {
  uploadFile,
  probeFile,
  compressImage,
  formatBytes,
  formatDuration,
  type UploadMeta,
} from "@/components/chat/uploads";
import { toast } from "sonner";
import { Artwork } from "./MiniPlayerBar";
import { BulkAddForm } from "./BulkAddForm";
import { AudioPreviewPlayer } from "./StagedPreview";

/**
 * Admin tooling for the music catalog: add songs (file + required metadata)
 * and remove them.
 *
 * v2 performance:
 * - Audio + cover upload in PARALLEL, probe in parallel too (no sequential waits)
 * - Instant local preview via blob URL before upload finishes
 * - Cover compressed in parallel
 * - Preview player so admin/uploader can listen before adding to catalog
 * - Even faster: optimistic UI, instant title/artist fill
 */

const LAST_META_KEY = "mc_last_music_meta";
type LastMeta = { artist: string; album: string; genre: string; year: string };
function loadLastMeta(): LastMeta {
  try {
    const raw = localStorage.getItem(LAST_META_KEY);
    if (raw) return JSON.parse(raw) as LastMeta;
  } catch {}
  return { artist: "", album: "", genre: "", year: "" };
}
function saveLastMeta(m: LastMeta) {
  try { localStorage.setItem(LAST_META_KEY, JSON.stringify(m)); } catch {}
}
function titleFromFilename(name: string): string {
  const base = name.replace(/\.[^.]+$/, "");
  const parts = base.split(/\s*-\s*/);
  let raw = parts.length >= 2 ? parts[parts.length - 1]! : base;
  raw = raw.replace(/[_\\.]+/g, " ").replace(/\s+/g, " ").trim();
  if (!raw) return "";
  if (raw.toLowerCase() === raw) return raw.replace(/\b\w/g, (c) => c.toUpperCase());
  return raw;
}
function tryParseArtistTitle(name: string): { artist?: string; title?: string } {
  const base = name.replace(/\.[^.]+$/, "");
  const parts = base.split(/\s*-\s*/).map((s) => s.trim()).filter(Boolean);
  if (parts.length === 2) return { artist: parts[0], title: parts[1] };
  if (parts.length >= 3) return { artist: parts[0], title: parts[parts.length - 1] };
  return {};
}

export function AdminMusicSheet({ open, onClose }: { open: boolean; onClose: () => void }) {
  const translateStaticLabel = usePersianText();
  const [tab, setTab] = useState<"add" | "bulk" | "manage">("add");
  const access = useMusicAccess();

  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => { if (e.key === "Escape") onClose(); };
    window.addEventListener("keydown", onKey);
    const prev = document.body.style.overflow;
    document.body.style.overflow = "hidden";
    return () => { window.removeEventListener("keydown", onKey); document.body.style.overflow = prev; };
  }, [open, onClose]);

  if (!open) return null;

  return (
    <div className="music-root fixed inset-0 z-[60]" data-admin-music="">
      <div className="mc-backdrop fade-in absolute inset-0" onClick={onClose} />
      <div
        role="dialog"
        aria-modal="true"
        aria-label={translateStaticLabel("Manage music")}
        className="absolute inset-x-0 bottom-0 mx-auto flex max-h-[92vh] w-full max-w-lg flex-col rounded-t-3xl border border-line/50 bg-pop shadow-modal sm:bottom-auto sm:top-1/2 sm:max-h-[min(860px,92vh)] sm:-translate-y-1/2 sm:rounded-3xl"
      >
        <div className="flex items-center gap-2 border-b border-line/60 px-4 py-3">
          <h2 className="min-w-0 flex-1 text-[15px] font-bold text-ink"><PersianText text={"Manage music"} /></h2>
          <button type="button" onClick={onClose} className="rounded-full px-2.5 py-1 text-[12px] font-semibold text-mist transition-colors hover:bg-hover hover:text-ink"><PersianText text={"Close"} /></button>
        </div>
        <div className="flex gap-1 border-b border-line/60 px-4 py-2">
          {(
            [
              ["add", "Add song"],
              ["bulk", "Bulk"],
              ["manage", `Catalog${access.data ? ` · ${access.data.counts.songs}` : ""}`],
            ] as const
          ).map(([id, label]) => (
            <button
              key={id}
              type="button"
              onClick={() => setTab(id)}
              className={`rounded-full px-3 py-1.5 text-[12px] font-semibold transition-colors ${tab === id ? "bg-accent text-white" : "bg-inset text-mist hover:bg-hover hover:text-ink"}`}
            >
              {label}
            </button>
          ))}
        </div>
        <div className="min-h-0 flex-1 overflow-y-auto p-4">
          {tab === "add" ? <AddSongForm onAdded={() => setTab("manage")} /> : null}
          {tab === "bulk" ? <BulkAddForm onAdded={() => setTab("manage")} /> : null}
          {tab === "manage" ? <ManageSongs /> : null}
        </div>
      </div>
    </div>
  );
}

/* ── add song (single) ─────────────────────────────────────────────────── */

type Staged = { file: File; key: string; url: string; mime: string; meta: UploadMeta } | null;

function AddSongForm({ onAdded }: { onAdded: () => void }) {
  const localizedUi = useUiText();
  const translateStaticLabel = usePersianText();
  // Remembered metadata (artist/album/genre/year from the previous upload)
  // seeds the empty fields. This form only mounts once the sheet is open —
  // never during SSR — so reading localStorage in the initializers cannot
  // cause a hydration mismatch, and there is no effect to cascade renders.
  const [remembered] = useState(loadLastMeta);
  const [title, setTitle] = useState("");
  const [artist, setArtist] = useState(remembered.artist);
  const [album, setAlbum] = useState(remembered.album);
  const [genre, setGenre] = useState(remembered.genre);
  const [year, setYear] = useState(remembered.year);
  const [bpm, setBpm] = useState("");
  const [musicalKey, setMusicalKey] = useState("");
  const [mood, setMood] = useState("");
  const [chorusSec, setChorusSec] = useState("");
  const [canvasVideoUrl, setCanvasVideoUrl] = useState("");
  const [audio, setAudio] = useState<Staged>(null);
  const [localAudioFile, setLocalAudioFile] = useState<File | null>(null);
  const [art, setArt] = useState<Staged>(null);
  const [durationMs, setDurationMs] = useState<number | null>(null);
  const [busy, setBusy] = useState(false);
  const [audioProg, setAudioProg] = useState<number | null>(null);
  const [artProg, setArtProg] = useState<number | null>(null);
  const [isDragging, setIsDragging] = useState(false);

  const audioInput = useRef<HTMLInputElement>(null);
  const artInput = useRef<HTMLInputElement>(null);
  const audioSeq = useRef(0);
  const artSeq = useRef(0);
  const createSong = useCreateSong();

  const doProbeAndAutoFill = useCallback((file: File) => {
    if (!title.trim()) {
      const parsed = titleFromFilename(file.name);
      if (parsed) setTitle(parsed);
    }
    if (!artist.trim()) {
      const p = tryParseArtistTitle(file.name);
      if (p.artist) setArtist(p.artist);
      if (p.title && !title.trim()) setTitle(p.title);
    }
    const seq = ++audioSeq.current;
    // probe in parallel, don't block upload
    probeFile(file).catch(() => null).then((probed) => {
      if (seq === audioSeq.current && probed?.duration) setDurationMs(Math.round(probed.duration));
    });
  }, [title, artist]);

  const pickAudio = useCallback(async (file: File | null) => {
    if (!file) return;
    // Instant preview: show local file immediately, even before upload
    setLocalAudioFile(file);
    doProbeAndAutoFill(file);
    setAudioProg(0);
    const seq = audioSeq.current;
    try {
      // store: "songs" — new catalog audio lands in the second Blob store;
      // the server verifies this account may do that before minting a key.
      const meta = await uploadFile(file, { kind: "audio", store: "songs", onProgress: (f) => { if (seq === audioSeq.current) setAudioProg(f); } });
      if (seq !== audioSeq.current) return;
      setAudio({ file, key: meta.key, url: meta.url, mime: meta.mimeType, meta });
      setAudioProg(null);
    } catch (err) {
      if (seq !== audioSeq.current) return;
      setAudioProg(null);
      toast.error((err as Error)?.message || "Audio upload failed");
    }
  }, [doProbeAndAutoFill]);

  const pickArt = useCallback(async (file: File | null) => {
    if (!file) return;
    setArtProg(0);
    const seq = ++artSeq.current;
    try {
      // compress in parallel with upload intent creation
      let toUpload: File = file;
      const compressPromise = compressImage(file, { maxEdge: 1024, quality: 0.85 }).catch(() => file);
      const compressed = await compressPromise;
      if (compressed.size < file.size && compressed.size > 0) toUpload = compressed;
      // Cover art travels with the song to the songs store.
      const meta = await uploadFile(toUpload, { kind: "photo", store: "songs", onProgress: (f) => { if (seq === artSeq.current) setArtProg(f); } });
      if (seq !== artSeq.current) return;
      setArt({ file: toUpload, key: meta.key, url: meta.url, mime: meta.mimeType, meta });
      setArtProg(null);
    } catch (err) {
      if (seq !== artSeq.current) return;
      setArtProg(null);
      toast.error((err as Error)?.message || "Cover upload failed");
    }
  }, []);

  const pickBoth = useCallback(async (audioFile: File | null, artFile: File | null) => {
    // Even faster: start both uploads in parallel immediately
    const tasks: Promise<void>[] = [];
    if (audioFile) tasks.push(pickAudio(audioFile));
    if (artFile) tasks.push(pickArt(artFile));
    await Promise.all(tasks);
  }, [pickAudio, pickArt]);

  const canSubmit = title.trim() && artist.trim() && album.trim() && !!audio && !!art && !busy && audioProg == null && artProg == null;

  const submit = async () => {
    if (!canSubmit || !audio || !art) return;
    setBusy(true);
    try {
      await createSong.mutateAsync({
        title: title.trim(), artist: artist.trim(), album: album.trim(),
        ...(genre.trim() ? { genre: genre.trim() } : {}),
        ...(year.trim() && /^\d{4}$/.test(year.trim()) ? { year: Number(year.trim()) } : {}),
        audioUrl: `/api/music/files/${audio.key.split("/").map(encodeURIComponent).join("/")}`,
        audioKey: audio.key,
        artworkUrl: `/api/music/files/${art.key.split("/").map(encodeURIComponent).join("/")}`,
        artworkKey: art.key,
        ...(durationMs ? { durationMs } : {}),
        ...(bpm.trim() && Number(bpm) >= 40 ? { bpm: Math.round(Number(bpm)) } : {}),
        ...(musicalKey.trim() ? { musicalKey: musicalKey.trim() } : {}),
        ...(mood.trim() ? { mood: mood.trim() } : {}),
        ...(chorusSec.trim() && Number(chorusSec) >= 0 ? { chorusStartMs: Math.round(Number(chorusSec) * 1000) } : {}),
        ...(canvasVideoUrl.trim() ? { canvasVideoUrl: canvasVideoUrl.trim() } : {}),
      });
      toast.success(`“${title.trim()}” added`);
      saveLastMeta({ artist: artist.trim(), album: album.trim(), genre: genre.trim(), year: year.trim() });
      setTitle(""); setAudio(null); setLocalAudioFile(null); setDurationMs(null); audioSeq.current++; setAudioProg(null);
      onAdded();
    } catch (err) {
      toast.error((err as Error)?.message || "Couldn't add the song");
    } finally { setBusy(false); }
  };

  const clearAudio = () => { audioSeq.current++; setAudio(null); setLocalAudioFile(null); setAudioProg(null); setDurationMs(null); };
  const clearArt = () => { artSeq.current++; setArt(null); setArtProg(null); };

  const onDrop = useCallback((e: React.DragEvent) => {
    e.preventDefault(); setIsDragging(false);
    const files = Array.from(e.dataTransfer.files);
    const audios = files.filter((f) => f.type.startsWith("audio/"));
    const images = files.filter((f) => f.type.startsWith("image/"));
    if (!audios.length && !images.length) { toast.error("Drop audio and/or cover image"); return; }
    if (audios.length > 1) toast("Dropped multiple audio files — use Bulk tab for faster album upload");
    void pickBoth(audios[0] ?? null, images[0] ?? null);
  }, [pickBoth]);

  const field = "mc-input w-full";
  const label = "mb-1 block text-[12px] font-semibold text-mist";

  return (
    <div className={`space-y-3.5 ${isDragging ? "ring-2 ring-accent rounded-2xl" : ""}`} data-add-song-form="" onDragOver={(e) => { e.preventDefault(); setIsDragging(true); }} onDragLeave={() => setIsDragging(false)} onDrop={onDrop}>
      {(audioProg != null || artProg != null) && (
        <div className="space-y-1.5">
          {audioProg != null && <div><p className="text-[11px] font-semibold text-accent"><PersianText text={"Audio ·"} /> {Math.round(audioProg * 100)}% {audioProg > 0.95 ? "— finalizing" : ""}</p><div className="mt-0.5 h-1 overflow-hidden rounded-full bg-inset"><div className="h-full rounded-full bg-accent transition-[width] duration-200" style={{ width: `${Math.round(audioProg * 100)}%` }} /></div></div>}
          {artProg != null && <div><p className="text-[11px] font-semibold text-accent"><PersianText text={"Cover ·"} /> {Math.round(artProg * 100)}%</p><div className="mt-0.5 h-1 overflow-hidden rounded-full bg-inset"><div className="h-full rounded-full bg-accent transition-[width] duration-200" style={{ width: `${Math.round(artProg * 100)}%` }} /></div></div>}
        </div>
      )}
      <div className="grid grid-cols-2 gap-2.5">
        <button type="button" onClick={() => audioInput.current?.click()} className={`group relative flex min-h-24 flex-col items-center justify-center gap-1 rounded-xl border border-dashed p-3 text-center transition-colors ${audio || localAudioFile ? "border-accent/50 bg-accent/5" : "border-line hover:bg-hover"}`}>
          <span className="text-lg" aria-hidden="true">🎵</span>
          <span className="text-[12px] font-semibold text-ink truncate max-w-[110px]">{audio ? audio.file.name.slice(0, 22) : localAudioFile ? localAudioFile.name.slice(0, 22) : localizedUi("Audio file *")}</span>
          <span className="text-[10px] text-fog">{audio ? formatBytes(audio.file.size) : localAudioFile ? formatBytes(localAudioFile.size) + " · uploading…" : "MP3, M4A, OGG…"}</span>
          {(audio || localAudioFile) && <span role="button" tabIndex={0} onClick={(e) => { e.stopPropagation(); clearAudio(); }} className="absolute end-1 top-1 rounded-full bg-panel px-1.5 py-0.5 text-[10px] text-mist hover:text-danger">✕</span>}
        </button>
        <button type="button" onClick={() => artInput.current?.click()} className={`group relative flex min-h-24 flex-col items-center justify-center gap-1 overflow-hidden rounded-xl border border-dashed p-3 text-center transition-colors ${art ? "border-accent/50 bg-accent/5" : "border-line hover:bg-hover"}`}>
          {art ? (
            // eslint-disable-next-line @next/next/no-img-element
            <img src={art.url} alt="" className="h-16 w-16 rounded-lg object-cover" loading="lazy" decoding="async" />
          ) : <><span className="text-lg" aria-hidden="true">🖼️</span><span className="text-[12px] font-semibold text-ink"><PersianText text={"Cover art *"} /></span><span className="text-[10px] text-fog"><PersianText text={"JPG / PNG (auto-compressed)"} /></span></>}
          {art && <span role="button" tabIndex={0} onClick={(e) => { e.stopPropagation(); clearArt(); }} className="absolute end-1 top-1 rounded-full bg-panel/90 px-1.5 py-0.5 text-[10px] text-mist hover:text-danger">✕</span>}
        </button>
      </div>
      <input ref={audioInput} type="file" accept="audio/*" hidden onChange={(e) => { const f = e.target.files?.[0] ?? null; e.target.value = ""; if (f) void pickAudio(f); }} />
      <input ref={artInput} type="file" accept="image/*" hidden onChange={(e) => { const f = e.target.files?.[0] ?? null; e.target.value = ""; if (f) void pickArt(f); }} />
      <p className="text-[10px] text-fog text-center -mt-1"><PersianText text={"Drop audio + cover here — uploads in parallel, instant preview"} /></p>

      {(localAudioFile || audio) && (
        <div className="space-y-2">
          <p className="text-[11px] font-semibold text-mist"><PersianText text={"Preview — listen before adding to catalog"} /></p>
          <AudioPreviewPlayer file={localAudioFile} url={audio?.url} title={title || localAudioFile?.name || audio?.file.name} />
          <p className="text-[10px] text-fog">
            {audio ? localizedUi("✓ Uploaded — preview from server (what listeners will hear)") : localizedUi("⏳ Uploading… preview from local file")}
            {audio?.url ? ` · ${formatBytes(audio.file.size)}` : ""}
          </p>
        </div>
      )}

      <div><label className={label} htmlFor="song-title"><PersianText text={"Song name *"} /> {title ? "" : <span className="font-normal"><PersianText text={"(auto from file)"} /></span>}</label><input id="song-title" className={field} value={title} onChange={(e) => setTitle(e.target.value)} placeholder={translateStaticLabel("Real name — auto-filled from file")} maxLength={200} /></div>
      <div><label className={label} htmlFor="song-artist"><PersianText text={"Artist *"} /> {artist ? "" : <span className="font-normal"><PersianText text={"(auto / remembered)"} /></span>}</label><input id="song-artist" className={field} value={artist} onChange={(e) => setArtist(e.target.value)} placeholder={translateStaticLabel("Who performs it")} maxLength={200} /></div>
      <div><label className={label} htmlFor="song-album"><PersianText text={"Album *"} /> {album ? "" : <span className="font-normal"><PersianText text={"(remembered)"} /></span>}</label><input id="song-album" className={field} value={album} onChange={(e) => setAlbum(e.target.value)} placeholder={translateStaticLabel("Album / single it belongs to")} maxLength={200} /></div>
      <div className="grid grid-cols-2 gap-2.5">
        <div><label className={label} htmlFor="song-genre"><PersianText text={"Genre"} /> <span className="font-normal text-fog"><PersianText text={"(optional)"} /></span></label><input id="song-genre" className={field} value={genre} onChange={(e) => setGenre(e.target.value)} placeholder="pop, rock…" maxLength={60} /></div>
        <div><label className={label} htmlFor="song-year"><PersianText text={"Year"} /> <span className="font-normal text-fog"><PersianText text={"(optional)"} /></span></label><input id="song-year" className={field} value={year} onChange={(e) => setYear(e.target.value)} placeholder="2024" inputMode="numeric" maxLength={4} /></div>
      </div>
      <div className="grid grid-cols-4 gap-2">
        <div><label className={label}>BPM</label><input className={field} value={bpm} onChange={(e) => setBpm(e.target.value)} placeholder="124" inputMode="numeric" maxLength={3} /></div>
        <div><label className={label}>Key</label><input className={field} value={musicalKey} onChange={(e) => setMusicalKey(e.target.value)} placeholder="Am" maxLength={12} /></div>
        <div><label className={label}>Mood</label><input className={field} value={mood} onChange={(e) => setMood(e.target.value)} placeholder="Chill" maxLength={24} /></div>
        <div><label className={label}>Drop (s)</label><input className={field} value={chorusSec} onChange={(e) => setChorusSec(e.target.value)} placeholder="42" inputMode="numeric" maxLength={4} /></div>
      </div>
      <div><label className={label}>Canvas Motion Loop Video URL <span className="font-normal text-fog">(optional MP4/WebM)</span></label><input className={field} value={canvasVideoUrl} onChange={(e) => setCanvasVideoUrl(e.target.value)} placeholder="https://…/canvas.mp4" /></div>
      {durationMs ? <p className="text-[11px] text-fog"><PersianText text={"Length:"} /> {formatDuration(durationMs)} {audio ? "· ready to add" : ""}</p> : null}
      <button type="button" onClick={() => void submit()} disabled={!canSubmit} className="min-h-11 w-full rounded-full bg-gradient-to-r from-accent to-accent-strong text-[13px] font-bold text-white shadow-md transition-colors hover:scale-[1.01] hover:shadow-lg active:scale-[0.99] disabled:opacity-50 sm:min-h-0 sm:py-2.5">{busy ? localizedUi("Adding…") : localizedUi("Add to catalog")}</button>
      <p className="text-center text-[11px] leading-snug text-fog">Preview before adding · uploads parallel · cover auto-compresses</p>
    </div>
  );
}

/* ── manage songs ─────────────────────────────────────────────────────────── */

function ManageSongs() {
  const localizedUi = useUiText();
  const translateStaticLabel = usePersianText();
  const browse = useCatalogBrowse(true);
  const deleteSong = useDeleteSong();
  const [confirmId, setConfirmId] = useState<string | null>(null);
  const [editing, setEditing] = useState<{ id: string; title: string; artist: string; album: string; genre: string; year: string } | null>(null);
  const updateSong = useUpdateSongMetadata();
  const [query, setQuery] = useState("");
  // Stable reference while the browse query loads, so the filter below does
  // not recompute on every render.
  const items: CatalogSong[] = React.useMemo(() => browse.data?.items ?? [], [browse.data]);

  const filtered = React.useMemo(() => {
    const q = query.trim().toLowerCase();
    if (!q) return items;
    return items.filter((s) => {
      return (
        s.title.toLowerCase().includes(q) ||
        s.artist.toLowerCase().includes(q) ||
        s.album.toLowerCase().includes(q) ||
        (s.genre ?? "").toLowerCase().includes(q) ||
        (s.addedBy ?? "").toLowerCase().includes(q)
      );
    });
  }, [items, query]);

  return (
    <div data-manage-songs="" className="flex flex-col gap-3">
      <div className="flex items-center gap-2">
        <div className="flex flex-1 items-center gap-2 rounded-xl border border-line/60 bg-panel-2 px-3 py-2 focus-within:border-accent/50 focus-within:ring-2 focus-within:ring-accent/20">
          <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" className="shrink-0 text-fog"><circle cx="11" cy="11" r="7"/><path d="m21 21-4.3-4.3"/></svg>
          <input
            dir="auto"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder={translateStaticLabel("Search songs to manage…")}
            aria-label={translateStaticLabel("Search catalog")}
            className="w-full bg-transparent text-[13px] text-ink placeholder:text-fog"
          />
          {query && (
            <button onClick={() => setQuery("")} className="rounded-full p-1 text-fog hover:text-ink" aria-label="Clear"><span className="text-[14px]">×</span></button>
          )}
        </div>
      </div>
      {filtered.length !== items.length && (
        <p className="px-1 text-[11px] text-fog">{filtered.length} of {items.length} matched “{query}”</p>
      )}
      {browse.isError ? <p role="alert" className="py-6 text-center text-mist">Could not load the catalog. <button type="button" className="text-accent" onClick={() => void browse.refetch()}>Retry</button></p> : browse.isLoading ? <p className="py-8 text-center text-[13px] text-mist"><PersianText text={"Loading catalog…"} /></p> : filtered.length === 0 ? <p className="py-8 text-center text-[13px] text-mist">{items.length === 0 ? localizedUi("The catalog is empty — add the first song.") : `No songs match “${query}”.`}</p> : (
        <ul className="overflow-hidden rounded-2xl border border-line/60 bg-panel/80">
          {filtered.map((s, i) => (
            <li key={s.id} className={i > 0 ? "border-t border-line" : ""}>
              <div className="flex items-center gap-3 px-2.5 py-2">
                <Artwork track={{ provider: "matchat", trackId: s.id, title: s.title, artist: s.artist, artworkUrl: s.artworkUrl }} size={40} />
                <div className="min-w-0 flex-1">
                  <p className="truncate text-[13px] font-semibold text-ink">{s.title}</p>
                  <p className="truncate text-[11px] text-mist">{s.artist} · {s.album}{s.plays > 0 ? ` · ${s.plays} plays` : ""}{s.addedBy ? ` · added by ${s.addedBy}` : ""}</p>
                </div>
                <button type="button" onClick={() => setEditing({ id: s.id, title: s.title, artist: s.artist, album: s.album, genre: s.genre ?? "", year: s.year?.toString() ?? "" })} className="rounded-lg px-2 py-1 text-xs font-semibold text-accent" aria-label={`Edit ${s.title}`}>Edit</button>
                {confirmId === s.id ? (
                  <span className="flex gap-1.5">
                    <button type="button" onClick={() => { deleteSong.mutate(s.id, { onSuccess: () => toast("Removed from catalog"), onError: (err) => toast.error((err as Error).message) }); setConfirmId(null); }} className="rounded-full bg-danger/15 px-2.5 py-1 text-[11px] font-bold text-danger"><PersianText text={"Delete"} /></button>
                    <button type="button" onClick={() => setConfirmId(null)} className="rounded-full px-2 py-1 text-[11px] font-semibold text-mist"><PersianText text={"Keep"} /></button>
                  </span>
                ) : (
                  <button type="button" onClick={() => setConfirmId(s.id)} className="flex h-9 w-9 items-center justify-center rounded-full text-fog transition-colors hover:bg-hover hover:text-danger" aria-label={`Delete ${s.title}`}><TrashGlyph /></button>
                )}
              </div>
              {editing?.id === s.id ? (
                <form className="grid gap-2 border-t border-line px-3 py-3" onSubmit={(event) => {
                  event.preventDefault();
                  const year = editing.year.trim();
                  if (year && (!/^\d{4}$/.test(year) || Number(year) < 1900 || Number(year) > 2100)) { toast.error("Enter a year from 1900 to 2100"); return; }
                  updateSong.mutate({ id: editing.id, title: editing.title.trim(), artist: editing.artist.trim(), album: editing.album.trim(), genre: editing.genre.trim() || null, year: year ? Number(year) : null },
                    { onSuccess: () => { toast.success("Song updated"); setEditing(null); }, onError: (err) => toast.error((err as Error).message) });
                }}>
                  {(["title", "artist", "album", "genre", "year"] as const).map((field) => <label key={field} className="text-xs capitalize text-mist">{field}
                    <input className="mc-input mt-1 w-full" value={editing[field]} required={field === "title" || field === "artist" || field === "album"}
                      maxLength={field === "year" ? 4 : field === "genre" ? 60 : 200} onChange={(event) => setEditing({ ...editing, [field]: event.target.value })} />
                  </label>)}
                  <div className="flex gap-2"><button type="submit" disabled={updateSong.isPending} className="rounded-lg bg-accent px-3 py-2 text-xs font-bold text-white">{updateSong.isPending ? "Saving…" : "Save"}</button><button type="button" onClick={() => setEditing(null)} className="rounded-lg px-3 py-2 text-xs text-mist">Cancel</button></div>
                </form>
              ) : null}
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
