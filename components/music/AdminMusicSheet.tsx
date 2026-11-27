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
import { coverTagToFile, readAudioTags, type TagTextField } from "@/lib/music/audio-tags";
import { isUsableName } from "@/lib/music/name-quality";
import { identifyTrack } from "@/lib/music/identify-client";
import { Artwork } from "./MiniPlayerBar";
import { BulkAddForm } from "./BulkAddForm";
import { AudioPreviewPlayer } from "./StagedPreview";

/**
 * Admin tooling for the music catalog: add songs (file + required metadata)
 * and remove them.
 *
 * The add form auto-detects everything it can from the audio file itself —
 * title/artist/album/genre/year/BPM/key and embedded cover art are read from
 * the file's tags (lib/music/audio-tags.ts) and only fields the file does not
 * answer are left for the uploader to type.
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
  // seeds the empty fields — but tags found inside the picked audio file
  // always win over the guess below, and only user-typed values win over tags.
  // This form only mounts once the sheet is open — never during SSR — so
  // reading localStorage in the initializer cannot cause a hydration mismatch.
  const [remembered] = useState(loadLastMeta);
  const [meta, setMeta] = useState({
    title: "", artist: remembered.artist, album: remembered.album,
    genre: remembered.genre, year: remembered.year,
    bpm: "", musicalKey: "", mood: "", chorusSec: "", canvasVideoUrl: "",
  });
  // Which fields the audio file's own tags supplied (for the badges), and
  // which the online lookup filled in after junk detection.
  const [tagProvided, setTagProvided] = useState<Set<TagTextField>>(new Set());
  const [onlineProvided, setOnlineProvided] = useState<Set<TagTextField>>(new Set());
  const [lookupState, setLookupState] = useState<"idle" | "searching" | "done" | "unavailable">("idle");
  const [detectionDone, setDetectionDone] = useState(false);
  const [coverFromTag, setCoverFromTag] = useState(false);
  const artSource = useRef<"none" | "picked" | "auto">("none");
  // Fields the uploader typed into — tag auto-fill never overwrites these.
  // (A ref, because async detection must see the latest truth; the render-time
  // badge is driven by `tagProvided` state instead.)
  const touched = useRef(new Set<TagTextField>());
  const setField = useCallback(<K extends keyof typeof meta>(key: K, value: string) => {
    if (key !== "mood" && key !== "chorusSec" && key !== "canvasVideoUrl") {
      touched.current.add(key as TagTextField);
      // a typed-over value is no longer detected — drop its badge
      const typed = key as TagTextField;
      setTagProvided((prev) => {
        if (!prev.has(typed)) return prev;
        const next = new Set(prev);
        next.delete(typed);
        return next;
      });
      setOnlineProvided((prev) => {
        if (!prev.has(typed)) return prev;
        const next = new Set(prev);
        next.delete(typed);
        return next;
      });
    }
    setMeta((m) => ({ ...m, [key]: value }));
  }, []);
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

  const pickArt = useCallback(async (file: File | null, source: "picked" | "auto" = "picked") => {
    if (!file) return;
    // A cover the uploader picked always wins over one lifted from the audio.
    if (source === "picked") artSource.current = "picked";
    else if (artSource.current === "picked") return;
    else artSource.current = "auto";
    setCoverFromTag(source === "auto");
    setArtProg(0);
    const seq = ++artSeq.current;
    try {
      // compress in parallel with upload intent creation
      let toUpload: File = file;
      const compressPromise = compressImage(file, { maxEdge: 1024, quality: 0.85 }).catch(() => file);
      const compressed = await compressPromise;
      if (compressed.size < file.size && compressed.size > 0) toUpload = compressed;
      // Cover art travels with the song to the songs store.
      const up = await uploadFile(toUpload, { kind: "photo", store: "songs", onProgress: (f) => { if (seq === artSeq.current) setArtProg(f); } });
      if (seq !== artSeq.current) return;
      setArt({ file: toUpload, key: up.key, url: up.url, mime: up.mimeType, meta: up });
      setArtProg(null);
    } catch (err) {
      if (seq !== artSeq.current) return;
      setArtProg(null);
      toast.error((err as Error)?.message || "Cover upload failed");
    }
  }, []);

  /** Tags first (what the file really says), filename guesses second — every
   * value lands only in fields the uploader has not typed into. Junk names
   * ("ekxoo91", "Untitled", "track01") are treated as *not found* rather than
   * copied in; when something real is missing we search for it online and,
   * failing that, ask the uploader. */
  const autoDetect = useCallback(async (file: File, seq: number) => {
    const tags = await readAudioTags(file).catch(() => ({} as Awaited<ReturnType<typeof readAudioTags>>));
    if (seq !== audioSeq.current) return;
    const provided = new Set<TagTextField>();
    const take = (key: TagTextField, value: string | number | undefined, realName: boolean): string | undefined => {
      if (value == null || value === "" || touched.current.has(key)) return undefined;
      const s = String(value).trim();
      if (realName && !isUsableName(s)) return undefined; // the file is lying — don't copy the lie
      provided.add(key);
      return s;
    };
    const tagTitle = take("title", tags.title, true);
    const tagArtist = take("artist", tags.artist, true);
    const tagAlbum = take("album", tags.album, true);
    const tagGenre = take("genre", tags.genre, false);
    const tagYear = take("year", tags.year, false);
    const tagBpm = take("bpm", tags.bpm, false);
    const tagKey = take("musicalKey", tags.musicalKey, false);
    const nameGuess = tryParseArtistTitle(file.name);
    const rawGuessTitle = nameGuess.title || titleFromFilename(file.name);
    const guessTitle = isUsableName(rawGuessTitle) ? rawGuessTitle : "";
    const rawGuessArtist = nameGuess.artist ?? "";
    const guessArtist = isUsableName(rawGuessArtist) ? rawGuessArtist : "";
    setMeta((prev) => {
      const next = { ...prev };
      if (tagTitle) next.title = tagTitle;
      if (tagArtist) next.artist = tagArtist;
      if (tagAlbum) next.album = tagAlbum;
      if (tagGenre) next.genre = tagGenre;
      if (tagYear) next.year = tagYear;
      if (tagBpm) next.bpm = tagBpm;
      if (tagKey) next.musicalKey = tagKey;
      // filename heuristics only fill what the tags did not know
      if (!touched.current.has("title") && !next.title && guessTitle) next.title = guessTitle;
      if (!touched.current.has("artist") && !next.artist && guessArtist) next.artist = guessArtist;
      return next;
    });
    setTagProvided(provided);
    setDetectionDone(true);
    const probed = await probeFile(file).catch(() => null);
    if (seq !== audioSeq.current) return;
    const durationMs = probed?.duration ? Math.round(probed.duration) : null;
    if (durationMs) setDurationMs(durationMs);
    // Cover art rides inside the file too — stage it exactly like a picked cover.
    if (tags.cover && artSource.current !== "picked") void pickArt(coverTagToFile(tags.cover), "auto");

    // What the fields will hold once this pass lands (typed values always win).
    const settled = (key: "title" | "artist" | "album", tagValue: string | undefined, fallback: string): string =>
      touched.current.has(key) ? meta[key] : (tagValue ?? (meta[key].trim() || fallback));
    const settledTitle = settled("title", tagTitle, guessTitle);
    const settledArtist = settled("artist", tagArtist, guessArtist);
    const settledAlbum = settled("album", tagAlbum, "");
    const needsLookup =
      (!touched.current.has("title") && !settledTitle.trim()) ||
      (!touched.current.has("artist") && !settledArtist.trim()) ||
      (!touched.current.has("album") && !settledAlbum.trim());
    const anchors = {
      title: isUsableName(settledTitle) ? settledTitle.trim() : undefined,
      artist: isUsableName(settledArtist) ? settledArtist.trim() : undefined,
      album: isUsableName(settledAlbum) ? settledAlbum.trim() : undefined,
    };
    if (needsLookup && (anchors.title || anchors.artist || anchors.album)) {
      setLookupState("searching");
      try {
        const match = await identifyTrack({ ...anchors, durationMs: durationMs ?? undefined });
        if (seq !== audioSeq.current) return;
        const settledNow = { title: settledTitle, artist: settledArtist, album: settledAlbum };
        const online = new Set<TagTextField>();
        const plan: Partial<Record<"title" | "artist" | "album", string>> = {};
        const fill = (key: "title" | "artist" | "album", value: string) => {
          if (touched.current.has(key) || plan[key] || !isUsableName(value)) return;
          if (settledNow[key].trim()) return; // already answered
          plan[key] = value.trim();
          online.add(key);
        };
        if (match) {
          fill("title", match.title);
          fill("artist", match.artist);
          fill("album", match.album);
        }
        if (online.size) {
          setMeta((prev) => ({ ...prev, ...plan }));
          setOnlineProvided((prev) => new Set([...prev, ...online]));
        }
        setLookupState("done");
      } catch {
        if (seq !== audioSeq.current) return;
        setLookupState("unavailable");
      }
    } else {
      setLookupState("idle"); // nothing was missing, or nothing real to search by
    }
  }, [pickArt, meta]);

  const pickAudio = useCallback(async (file: File | null) => {
    if (!file) return;
    // Instant preview: show local file immediately, even before upload
    setLocalAudioFile(file);
    const seq = ++audioSeq.current;
    void autoDetect(file, seq);
    setAudioProg(0);
    try {
      // store: "songs" — new catalog audio lands in the second Blob store;
      // the server verifies this account may do that before minting a key.
      const up = await uploadFile(file, { kind: "audio", store: "songs", onProgress: (f) => { if (seq === audioSeq.current) setAudioProg(f); } });
      if (seq !== audioSeq.current) return;
      setAudio({ file, key: up.key, url: up.url, mime: up.mimeType, meta: up });
      setAudioProg(null);
    } catch (err) {
      if (seq !== audioSeq.current) return;
      setAudioProg(null);
      toast.error((err as Error)?.message || "Audio upload failed");
    }
  }, [autoDetect]);

  const pickBoth = useCallback(async (audioFile: File | null, artFile: File | null) => {
    // Even faster: start both uploads in parallel immediately
    const tasks: Promise<void>[] = [];
    if (audioFile) tasks.push(pickAudio(audioFile));
    if (artFile) tasks.push(pickArt(artFile));
    await Promise.all(tasks);
  }, [pickAudio, pickArt]);

  const canSubmit = meta.title.trim() && meta.artist.trim() && meta.album.trim() && !!audio && !!art && !busy && audioProg == null && artProg == null;

  const submit = async () => {
    if (!canSubmit || !audio || !art) return;
    setBusy(true);
    try {
      await createSong.mutateAsync({
        title: meta.title.trim(), artist: meta.artist.trim(), album: meta.album.trim(),
        ...(meta.genre.trim() ? { genre: meta.genre.trim() } : {}),
        ...(meta.year.trim() && /^\d{4}$/.test(meta.year.trim()) ? { year: Number(meta.year.trim()) } : {}),
        audioUrl: `/api/music/files/${audio.key.split("/").map(encodeURIComponent).join("/")}`,
        audioKey: audio.key,
        artworkUrl: `/api/music/files/${art.key.split("/").map(encodeURIComponent).join("/")}`,
        artworkKey: art.key,
        ...(durationMs ? { durationMs } : {}),
        ...(meta.bpm.trim() && Number(meta.bpm) >= 40 ? { bpm: Math.round(Number(meta.bpm)) } : {}),
        ...(meta.musicalKey.trim() ? { musicalKey: meta.musicalKey.trim() } : {}),
        ...(meta.mood.trim() ? { mood: meta.mood.trim() } : {}),
        ...(meta.chorusSec.trim() && Number(meta.chorusSec) >= 0 ? { chorusStartMs: Math.round(Number(meta.chorusSec) * 1000) } : {}),
        ...(meta.canvasVideoUrl.trim() ? { canvasUrl: meta.canvasVideoUrl.trim() } : {}),
      });
      toast.success(`“${meta.title.trim()}” added`);
      saveLastMeta({ artist: meta.artist.trim(), album: meta.album.trim(), genre: meta.genre.trim(), year: meta.year.trim() });
      setMeta((m) => ({ ...m, title: "" }));
      setAudio(null); setLocalAudioFile(null); setDurationMs(null); audioSeq.current++; setAudioProg(null);
      onAdded();
    } catch (err) {
      toast.error((err as Error)?.message || "Couldn't add the song");
    } finally { setBusy(false); }
  };

  const clearAudio = () => {
    audioSeq.current++; setAudio(null); setLocalAudioFile(null); setAudioProg(null); setDurationMs(null);
    // Values detected or typed stay — only the file is gone.
    setDetectionDone(false); setTagProvided(new Set()); setOnlineProvided(new Set()); setLookupState("idle");
  };
  const clearArt = () => { artSeq.current++; setArt(null); setArtProg(null); setCoverFromTag(false); artSource.current = "none"; };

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
  // "from file" badge / "not found in file" hint — the form only asks for what
  // the audio file's own tags could not answer.
  const badge = (key: TagTextField) =>
    onlineProvided.has(key) && meta[key].trim() ? (
      <span className="ms-1 rounded-full bg-accent/10 px-1.5 py-0.5 align-middle text-[9px] font-semibold text-accent"><PersianText text="found online" /></span>
    ) : tagProvided.has(key) && meta[key].trim() ? (
      <span className="ms-1 rounded-full bg-accent/10 px-1.5 py-0.5 align-middle text-[9px] font-semibold text-accent"><PersianText text="from file" /></span>
    ) : null;
  const requiredNote = (key: TagTextField, legacy: string) =>
    meta[key].trim() ? badge(key) : detectionDone ? (
      <span className="font-normal"><PersianText text="(not found in file)" /></span>
    ) : (
      <span className="font-normal"><PersianText text={legacy} /></span>
    );
  const missing: string[] = [];
  if (!meta.title.trim()) missing.push("Song name");
  if (!meta.artist.trim()) missing.push("Artist");
  if (!meta.album.trim()) missing.push("Album");
  if (!art && artProg == null) missing.push("Cover art");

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
          ) : <><span className="text-lg" aria-hidden="true">🖼️</span><span className="text-[12px] font-semibold text-ink"><PersianText text={"Cover art *"} /></span><span className="text-[10px] text-fog">{detectionDone ? <PersianText text="Not found in file — pick one" /> : <PersianText text={"JPG / PNG (auto-compressed)"} />}</span></>}
          {art && coverFromTag ? <span className="rounded-full bg-accent/10 px-1.5 py-0.5 text-[9px] font-semibold text-accent"><PersianText text="from file" /></span> : null}
          {art && <span role="button" tabIndex={0} onClick={(e) => { e.stopPropagation(); clearArt(); }} className="absolute end-1 top-1 rounded-full bg-panel/90 px-1.5 py-0.5 text-[10px] text-mist hover:text-danger">✕</span>}
        </button>
      </div>
      <input ref={audioInput} type="file" accept="audio/*" hidden onChange={(e) => { const f = e.target.files?.[0] ?? null; e.target.value = ""; if (f) void pickAudio(f); }} />
      <input ref={artInput} type="file" accept="image/*" hidden onChange={(e) => { const f = e.target.files?.[0] ?? null; e.target.value = ""; if (f) void pickArt(f); }} />
      <p className="text-[10px] text-fog text-center -mt-1"><PersianText text={"Drop audio here — name, artist, album and cover come from its tags when present"} /></p>
      {detectionDone ? (
        lookupState === "searching" ? (
          <p className="text-center text-[11px] leading-snug text-mist"><PersianText text="Looking up the real name online…" /></p>
        ) : missing.length === 0 ? (
          <p className="text-center text-[11px] leading-snug text-accent"><PersianText text="Everything was found in the audio file — just press Add. You can still edit anything that looks wrong." /></p>
        ) : (
          <p className="text-center text-[11px] leading-snug text-mist">
            <PersianText text="Not found in the file:" />{" "}
            {missing.map((name) => translateStaticLabel(name)).join(", ")} · <PersianText text="fill those in above." />
            {lookupState === "unavailable" ? <>{" "}<PersianText text="(Couldn't check online)" /></> : null}
          </p>
        )
      ) : null}

      {(localAudioFile || audio) && (
        <div className="space-y-2">
          <p className="text-[11px] font-semibold text-mist"><PersianText text={"Preview — listen before adding to catalog"} /></p>
          <AudioPreviewPlayer file={localAudioFile} url={audio?.url} title={meta.title || localAudioFile?.name || audio?.file.name} />
          <p className="text-[10px] text-fog">
            {audio ? localizedUi("✓ Uploaded — preview from server (what listeners will hear)") : localizedUi("⏳ Uploading… preview from local file")}
            {audio?.url ? ` · ${formatBytes(audio.file.size)}` : ""}
          </p>
        </div>
      )}

      <div><label className={label} htmlFor="song-title"><PersianText text={"Song name *"} /> {requiredNote("title", "(auto from file)")}</label><input id="song-title" className={field} value={meta.title} onChange={(e) => setField("title", e.target.value)} placeholder={translateStaticLabel("Real name — auto-filled from file")} maxLength={200} /></div>
      <div><label className={label} htmlFor="song-artist"><PersianText text={"Artist *"} /> {requiredNote("artist", "(auto / remembered)")}</label><input id="song-artist" className={field} value={meta.artist} onChange={(e) => setField("artist", e.target.value)} placeholder={translateStaticLabel("Who performs it")} maxLength={200} /></div>
      <div><label className={label} htmlFor="song-album"><PersianText text={"Album *"} /> {requiredNote("album", "(remembered)")}</label><input id="song-album" className={field} value={meta.album} onChange={(e) => setField("album", e.target.value)} placeholder={translateStaticLabel("Album / single it belongs to")} maxLength={200} /></div>
      <div className="grid grid-cols-2 gap-2.5">
        <div><label className={label} htmlFor="song-genre"><PersianText text={"Genre"} /> {badge("genre") || <span className="font-normal text-fog"><PersianText text={"(optional)"} /></span>}</label><input id="song-genre" className={field} value={meta.genre} onChange={(e) => setField("genre", e.target.value)} placeholder="pop, rock…" maxLength={60} /></div>
        <div><label className={label} htmlFor="song-year"><PersianText text={"Year"} /> {badge("year") || <span className="font-normal text-fog"><PersianText text={"(optional)"} /></span>}</label><input id="song-year" className={field} value={meta.year} onChange={(e) => setField("year", e.target.value)} placeholder="2024" inputMode="numeric" maxLength={4} /></div>
      </div>
      <div className="grid grid-cols-4 gap-2">
        <div><label className={label}>BPM {badge("bpm")}</label><input className={field} value={meta.bpm} onChange={(e) => setField("bpm", e.target.value)} placeholder="124" inputMode="numeric" maxLength={3} /></div>
        <div><label className={label}>Key {badge("musicalKey")}</label><input className={field} value={meta.musicalKey} onChange={(e) => setField("musicalKey", e.target.value)} placeholder="Am" maxLength={12} /></div>
        <div><label className={label}>Mood</label><input className={field} value={meta.mood} onChange={(e) => setField("mood", e.target.value)} placeholder="Chill" maxLength={24} /></div>
        <div><label className={label}>Drop (s)</label><input className={field} value={meta.chorusSec} onChange={(e) => setField("chorusSec", e.target.value)} placeholder="42" inputMode="numeric" maxLength={4} /></div>
      </div>
      <div><label className={label}>Canvas Motion Loop Video URL <span className="font-normal text-fog">(optional MP4/WebM)</span></label><input className={field} value={meta.canvasVideoUrl} onChange={(e) => setField("canvasVideoUrl", e.target.value)} placeholder="https://…/canvas.mp4" /></div>
      {durationMs ? <p className="text-[11px] text-fog"><PersianText text={"Length:"} /> {formatDuration(durationMs)} {audio ? "· ready to add" : ""}</p> : null}
      <button type="button" onClick={() => void submit()} disabled={!canSubmit} className="min-h-11 w-full rounded-full bg-gradient-to-r from-accent to-accent-strong text-[13px] font-bold text-white shadow-md transition-colors hover:scale-[1.01] hover:shadow-lg active:scale-[0.99] disabled:opacity-50 sm:min-h-0 sm:py-2.5">{busy ? localizedUi("Adding…") : localizedUi("Add to catalog")}</button>
      <p className="text-center text-[11px] leading-snug text-fog"><PersianText text="Details come from the file's own tags · uploads parallel · cover auto-compresses" /></p>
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
