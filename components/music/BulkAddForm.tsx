"use client";
import { useT as useUiText } from "@/lib/i18n";
import { Trans as PersianText, useT as usePersianText } from "@/lib/i18n";
import React, { useCallback, useRef, useState } from "react";
import { useCreateSongsBatch } from "@/lib/music/client";
import { uploadFile, probeFile, compressImage, formatBytes, formatDuration, type UploadMeta } from "@/components/chat/uploads";
import { coverTagToFile, readAudioTags, type AudioTags } from "@/lib/music/audio-tags";
import { isUsableName } from "@/lib/music/name-quality";
import { lyricMatchKey } from "@/lib/music/lyrics";
import { identifyTrack } from "@/lib/music/identify-client";
import { sha256Hex } from "@/lib/music/analyze-client";
import { toastBad, toastInfo, toastOk } from "@/lib/ui-toast";
import { AudioPreviewPlayer } from "./StagedPreview";

const LAST_META_KEY = "mc_last_music_meta";
type LastMeta = { artist: string; album: string; genre: string; year: string };
function loadLastMeta(): LastMeta { try { const raw = localStorage.getItem(LAST_META_KEY); if (raw) return JSON.parse(raw); } catch {} return { artist: "", album: "", genre: "", year: "" }; }
function saveLastMeta(m: LastMeta) { try { localStorage.setItem(LAST_META_KEY, JSON.stringify(m)); } catch {} }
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
type Staged = { file: File; key: string; url: string; mime: string; meta: UploadMeta } | null;
type BulkItem = {
  id: string;
  file: File;
  title: string;
  artist: string;
  /** Album found in this file's tags — falls back to the shared album field. */
  album?: string;
  /** Embedded cover art from this file's tags — falls back to the shared cover. */
  coverFile?: File;
  titleSource?: "file" | "online";
  artistSource?: "file" | "online";
  /** The uploader typed over the detected/filename value — tags must not clobber it. */
  titleEdited?: boolean;
  artistEdited?: boolean;
  /** Tag detection for this file has finished (or failed) — the row may warn. */
  tagsRead?: boolean;
  status: "idle" | "uploading" | "uploaded" | "creating" | "done" | "error" | "uncertain";
  progress: number | null;
  key?: string;
  url?: string;
  mime?: string;
  coverKey?: string;
  coverUrl?: string;
  durationMs?: number | null;
  /** From the file's tags — bulk keeps tag values for BPM/key/track number. */
  trackNumber?: number;
  bpm?: number;
  musicalKey?: string;
  /** Tag year — the Album pass lets the dominant one answer the shared field. */
  year?: string;
  /** SHA-256 of the audio bytes — the server refuses identical re-uploads. */
  audioSha256?: string;
  /** Synced lyrics of the row's verified online match (never a guess). */
  syncedLyrics?: string;
  error?: string;
  playing?: boolean;
};

export function BulkAddForm({ onAdded }: { onAdded: () => void }) {
  const localizedUi = useUiText();
  const translateStaticLabel = usePersianText();
  // Remembered metadata seeds the empty fields — but tags found inside the
  // dropped files win over the seed, and only user-typed values win over tags.
  // The form only mounts when the sheet's bulk tab is open — never during SSR —
  // so reading localStorage in the initializers cannot cause a hydration mismatch.
  const [remembered] = useState(loadLastMeta);
  const [shared, setShared] = useState({ artist: remembered.artist, album: remembered.album, genre: remembered.genre, year: remembered.year });
  const sharedTouched = useRef(new Set<keyof LastMeta>());
  const sharedDetected = useRef(new Map<keyof LastMeta, "file" | "online">());
  const [sharedDetectedView, setSharedDetectedView] = useState<Map<keyof LastMeta, "file" | "online">>(new Map());
  const setSharedField = useCallback((key: keyof LastMeta, value: string) => {
    sharedTouched.current.add(key);
    sharedDetected.current.delete(key);
    setSharedDetectedView(new Map(sharedDetected.current));
    setShared((s) => ({ ...s, [key]: value }));
  }, []);
  const [cover, setCover] = useState<Staged>(null);
  const [coverProg, setCoverProg] = useState<number | null>(null);
  const [items, setItems] = useState<BulkItem[]>([]);
  const [busy, setBusy] = useState(false);
  const [isDragging, setIsDragging] = useState(false);
  const [previewId, setPreviewId] = useState<string | null>(null);
  const coverInput = useRef<HTMLInputElement>(null);
  const bulkInput = useRef<HTMLInputElement>(null);
  const coverSeq = useRef(0);
  const createBatch = useCreateSongsBatch();

  const addFiles = useCallback((files: File[]) => {
    const audios = files.filter((f) => f.type.startsWith("audio/") || /\.(mp3|m4a|ogg|flac|wav|aac|wma)$/i.test(f.name));
    if (!audios.length) { toastBad("No audio files found"); return; }
    const newItems: BulkItem[] = audios.map((file) => {
      const parsed = titleFromFilename(file.name);
      const at = tryParseArtistTitle(file.name);
      // File residue ("ekxoo91.mp3") is treated as no name at all — the tag
      // reader or the online lookup fills the truth, or the row asks for it.
      const title = isUsableName(at.title ?? "") ? at.title! : isUsableName(parsed) ? parsed : "";
      const artist = isUsableName(at.artist ?? "") ? at.artist! : "";
      return { id: `${file.name}-${file.size}-${Math.random().toString(36).slice(2)}`, file, title, artist, status: "idle", progress: null };
    });
    setItems((prev) => [...prev, ...newItems]);
    newItems.forEach((it) => {
      void (async () => {
        const [tags, probed, sha] = await Promise.all([
          readAudioTags(it.file).catch(() => ({} as AudioTags)),
          probeFile(it.file).catch(() => null),
          sha256Hex(it.file),
        ]);
        const durationMs = probed?.duration ? Math.round(probed.duration) : null;
        // What the file itself says beats the filename guess — junk names are
        // skipped rather than copied, and the first file's tags can answer the
        // shared album/genre/year fields too, so those only need typing when no
        // file knows them.
        const tTitle = tags.title && isUsableName(tags.title) ? tags.title.trim() : undefined;
        const tArtist = tags.artist && isUsableName(tags.artist) ? tags.artist.trim() : undefined;
        const tAlbum = tags.album && isUsableName(tags.album) ? tags.album.trim() : undefined;
        setItems((prev) => prev.map((x) => {
          if (x.id !== it.id) return x;
          return {
            ...x,
            title: tTitle && !x.titleEdited ? tTitle : x.title,
            titleSource: tTitle && !x.titleEdited ? ("file" as const) : x.titleSource,
            artist: tArtist && !x.artistEdited ? tArtist : x.artist,
            artistSource: tArtist && !x.artistEdited ? ("file" as const) : x.artistSource,
            album: tAlbum ?? x.album,
            coverFile: tags.cover ? coverTagToFile(tags.cover) : x.coverFile,
            durationMs: durationMs ?? x.durationMs,
            // Bulk keeps tag values for BPM/key/track number (no analysis pass).
            trackNumber: tags.track != null && Number.isInteger(tags.track) && tags.track > 0 ? tags.track : x.trackNumber,
            bpm: tags.bpm != null ? tags.bpm : x.bpm,
            musicalKey: tags.musicalKey || x.musicalKey,
            year: tags.year ?? x.year,
            audioSha256: sha ?? x.audioSha256,
            tagsRead: true,
          };
        }));
        const takeShared = (key: keyof LastMeta, value: string | undefined, source: "file" | "online", realName: boolean): string | undefined => {
          if (!value || sharedTouched.current.has(key) || sharedDetected.current.has(key)) return undefined;
          const s = value.trim();
          if (!s || (realName && !isUsableName(s))) return undefined;
          sharedDetected.current.set(key, source);
          return s;
        };
        const sArtist = takeShared("artist", tArtist, "file", true);
        const sAlbum = takeShared("album", tAlbum, "file", true);
        const sGenre = takeShared("genre", tags.genre, "file", false);
        const sYear = takeShared("year", tags.year, "file", false);
        const applyShared = (extra?: { artist?: string; album?: string }) => {
          const a = extra?.artist ?? sArtist;
          const b = extra?.album ?? sAlbum;
          if (a || b || sGenre || sYear) {
            setShared((prev) => ({ artist: a ?? prev.artist, album: b ?? prev.album, genre: sGenre ?? prev.genre, year: sYear ?? prev.year }));
            setSharedDetectedView(new Map(sharedDetected.current));
          }
        };
        applyShared();

        // Junk or missing names → search for the real ones, per track (the same
        // confidence rules as the single-song form; failures just leave the row
        // asking the uploader). A file with no cover of its own also gets an art
        // lookup on the same call.
        const effTitle = it.titleEdited ? it.title : (tTitle ?? it.title);
        const effArtist = it.artistEdited ? it.artist : (tArtist ?? it.artist);
        const effAlbum = tAlbum ?? it.album ?? "";
        const needs =
          (!it.titleEdited && !effTitle.trim()) ||
          (!it.artistEdited && !effArtist.trim()) ||
          !effAlbum.trim();
        const anchors = {
          title: isUsableName(effTitle) ? effTitle.trim() : undefined,
          artist: isUsableName(effArtist) ? effArtist.trim() : undefined,
          album: isUsableName(effAlbum) ? effAlbum.trim() : undefined,
        };
        const wantArt = !tags.cover && !it.coverFile;
        if ((needs || wantArt) && (anchors.title || anchors.artist || anchors.album)) {
          try {
            const result = await identifyTrack({ ...anchors, durationMs: durationMs ?? undefined }, { wantArt });
            const match = result.match;
            if (!match && !result.artwork) return;
            setItems((prev) => prev.map((x) => {
              if (x.id !== it.id) return x;
              const next = { ...x };
              if (match) {
                if (!x.titleEdited && !next.title.trim() && isUsableName(match.title)) { next.title = match.title.trim(); next.titleSource = "online"; }
                if (!x.artistEdited && !next.artist.trim() && isUsableName(match.artist)) { next.artist = match.artist.trim(); next.artistSource = "online"; }
                if (!(x.album ?? "").trim() && isUsableName(match.album)) next.album = match.album.trim();
              }
              // Cover found online becomes this row's own cover — it rides the
              // same verified upload pipeline at save time.
              if (result.artwork && !next.coverFile) {
                try {
                  const bytes = Uint8Array.from(atob(result.artwork.dataBase64), (c) => c.charCodeAt(0));
                  const ext = result.artwork.mime === "image/png" ? "png" : "jpg";
                  next.coverFile = new File([bytes], `cover-online.${ext}`, { type: result.artwork.mime });
                } catch { /* unparseable bytes — the row keeps asking for a cover */ }
              }
              return next;
            }));
            // Online answers can fill shared gaps too (first file to know wins).
            if (match) {
              const a2 = takeShared("artist", match.artist, "online", true);
              const b2 = takeShared("album", match.album, "online", true);
              if (a2 || b2) applyShared({ artist: a2, album: b2 });
            }
            // Lyrics ride the same verified match.
            if (result.lyrics) {
              setItems((prev) => prev.map((x) => (x.id === it.id && !x.syncedLyrics ? { ...x, syncedLyrics: result.lyrics! } : x)));
            }
          } catch {
            // Provider unavailable — the row simply asks the uploader.
          }
        }
      })();
    });
  }, []);

  const pickCover = useCallback(async (file: File | null) => {
    if (!file) return;
    setCoverProg(0);
    const seq = ++coverSeq.current;
    try {
      let toUpload: File = file;
      try { const c = await compressImage(file, { maxEdge: 1024, quality: 0.85 }); if (c.size < file.size) toUpload = c; } catch {}
      const meta = await uploadFile(toUpload, { kind: "photo", store: "songs", onProgress: (f) => { if (seq === coverSeq.current) setCoverProg(f); } });
      if (seq !== coverSeq.current) return;
      setCover({ file: toUpload, key: meta.key, url: meta.url, mime: meta.mimeType, meta });
      setCoverProg(null);
    } catch (e) {
      if (seq !== coverSeq.current) return;
      setCoverProg(null);
      toastBad((e as Error).message || "Cover upload failed");
    }
  }, []);

  const removeItem = (id: string) => setItems((prev) => prev.filter((x) => x.id !== id));
  const updateItem = (id: string, patch: Partial<BulkItem>) => setItems((prev) => prev.map((x) => (x.id === id ? { ...x, ...patch } : x)));

  /** Album pass: one click for the whole batch —
   *  · unify slightly-off album/artist spellings to the dominant variant of
   *    each name-group ("abbey road" / "Abbey Road (Remastered)" → "Abbey Road"),
   *  · let the dominant tag year answer the shared year field,
   *  · spread the first file's cover over rows that have none,
   *  · number tracks from their filename leading digits (else list order)
   *    where the tags were silent.
   * Only pending rows are touched — finished rows stay as they shipped. */
  const runAlbumPass = useCallback(() => {
    const eligible = items.filter((it) => it.status !== "done" && it.status !== "uncertain");
    if (eligible.length < 2) return;
    let albumFixed = 0, artistFixed = 0, coversFilled = 0, numbered = 0;
    // Dominant exact spelling per name-group (case/punctuation-insensitive key).
    const winnersFor = (get: (it: BulkItem) => string): Map<string, string> => {
      const groups = new Map<string, Map<string, number>>();
      for (const it of eligible) {
        const v = get(it).trim();
        if (!v) continue;
        const key = lyricMatchKey(v);
        const exact = groups.get(key) ?? new Map<string, number>();
        exact.set(v, (exact.get(v) ?? 0) + 1);
        groups.set(key, exact);
      }
      const winners = new Map<string, string>();
      for (const [key, exact] of groups) {
        let best = "", n = 0;
        for (const [v, c] of exact) if (c > n) { best = v; n = c; }
        winners.set(key, best);
      }
      return winners;
    };
    const albumWin = winnersFor((it) => it.album ?? "");
    const artistWin = winnersFor((it) => it.artist);
    // Dominant tag year → shared field (only when the uploader hasn't typed one).
    const yearTally = new Map<string, number>();
    for (const it of eligible) {
      const y = (it.year ?? "").trim();
      if (/^\d{4}$/.test(y)) yearTally.set(y, (yearTally.get(y) ?? 0) + 1);
    }
    let bestYear = "", yearN = 0;
    for (const [y, c] of yearTally) if (c > yearN) { bestYear = y; yearN = c; }
    if (bestYear && !sharedTouched.current.has("year")) {
      sharedDetected.current.set("year", "file");
      setShared((s) => ({ ...s, year: bestYear }));
      setSharedDetectedView(new Map(sharedDetected.current));
    }
    const donor = eligible.find((it) => it.coverFile)?.coverFile ?? null;
    const withChanges = items.map((it) => {
      if (it.status === "done" || it.status === "uncertain") return it;
      const next = { ...it };
      const a = (next.album ?? "").trim();
      const winA = a ? albumWin.get(lyricMatchKey(a)) : undefined;
      if (winA && winA !== a) { next.album = winA; albumFixed += 1; }
      const ar = next.artist.trim();
      const winR = ar ? artistWin.get(lyricMatchKey(ar)) : undefined;
      if (winR && winR !== ar) { next.artist = winR; artistFixed += 1; }
      if (!next.coverFile && donor) { next.coverFile = donor; coversFilled += 1; }
      if (next.trackNumber == null) {
        const m = /^\s*(\d{1,3})[\s._-]+/.exec(next.file.name);
        const fromName = m ? Number(m[1]) : NaN;
        next.trackNumber = Number.isInteger(fromName) && fromName >= 1 && fromName <= 9999 ? fromName : numbered + 1;
        numbered += 1;
      }
      return next;
    });
    setItems(withChanges);
    const parts = [
      albumFixed ? `${albumFixed} album name(s) unified` : "",
      artistFixed ? `${artistFixed} artist name(s) unified` : "",
      coversFilled ? `${coversFilled} cover(s) filled` : "",
      numbered ? `${numbered} track(s) numbered` : "",
      bestYear ? `year set to ${bestYear}` : "",
    ].filter(Boolean);
    toastInfo(parts.length ? `Album pass: ${parts.join(" · ")}` : "Album pass: nothing to fix");
  }, [items]);
  // The uploader only has to answer for gaps: a track without an artist takes
  // the shared one, a track without an album takes the shared one, and a track
  // without embedded art needs the shared cover. If the files' tags answer
  // everything, the shared fields never need typing.
  const pending = items.filter((item) => item.status !== "done" && item.status !== "uncertain");
  const canUpload = pending.length > 0 && !busy
    && pending.every((i) => i.title.trim())
    && pending.every((i) => i.artist.trim() || shared.artist.trim())
    && pending.every((i) => (i.album ?? "").trim() || shared.album.trim())
    && pending.every((i) => cover || i.coverFile);

  const runUpload = async () => {
    if (!canUpload) return;
    setBusy(true);
    const uploadedMap = new Map<string, { key: string; url: string; mime: string; cover?: { key: string; url: string } }>();
    const failedMap = new Map<string, string>();
    try {
      // Even faster: concurrency 6 instead of 3
      const CONC = 6;
      const toUpload = items.filter((i) => (i.status === "idle" || i.status === "error") && !i.key);
      setItems((prev) => prev.map((x) => (toUpload.find((t) => t.id === x.id) ? { ...x, status: "uploading" as const, progress: 0 } : x)));
      for (let i = 0; i < toUpload.length; i += CONC) {
        const chunk = toUpload.slice(i, i + CONC);
        await Promise.all(chunk.map(async (it) => {
          try {
            // A track's own embedded cover rides with it — unless the uploader
            // picked one shared cover, which then stands in for the whole batch.
            const artPromise = (!cover && it.coverFile)
              ? compressImage(it.coverFile, { maxEdge: 1024, quality: 0.85 }).catch(() => it.coverFile!)
                .then((c) => uploadFile(c.size > 0 && c.size < it.coverFile!.size ? c : it.coverFile!, { kind: "photo", store: "songs" }))
              : Promise.resolve(null);
            const [meta, art] = await Promise.all([
              uploadFile(it.file, { kind: "audio", store: "songs", onProgress: (f) => updateItem(it.id, { progress: f }) }),
              artPromise,
            ]);
            uploadedMap.set(it.id, { key: meta.key, url: meta.url, mime: meta.mimeType, cover: art ? { key: art.key, url: art.url } : undefined });
            updateItem(it.id, { status: "uploaded", progress: 1, key: meta.key, url: meta.url, mime: meta.mimeType, coverKey: art?.key, coverUrl: art?.url });
          } catch (e) {
            const msg = (e as Error).message;
            failedMap.set(it.id, msg);
            updateItem(it.id, { status: "error", error: msg });
          }
        }));
      }
      const ready: BulkItem[] = [];
      for (const it of items) {
        if (uploadedMap.has(it.id)) {
          const u = uploadedMap.get(it.id)!;
          ready.push({ ...it, key: u.key, url: u.url, mime: u.mime, coverKey: u.cover?.key, coverUrl: u.cover?.url, status: "uploaded", progress: 1 });
        } else if (it.key && !failedMap.has(it.id) && (it.status === "uploaded" || it.status === "idle" || it.status === "error")) {
          ready.push(it);
        }
      }
      for (const it of toUpload) {
        if (uploadedMap.has(it.id) && !ready.find((r) => r.id === it.id)) {
          const u = uploadedMap.get(it.id)!;
          ready.push({ ...it, key: u.key, url: u.url, mime: u.mime, coverKey: u.cover?.key, coverUrl: u.cover?.url, status: "uploaded", progress: 1, title: it.title, artist: it.artist, durationMs: it.durationMs });
        }
      }
      if (ready.length === 0) { toastBad("No files uploaded"); return; }

      const payload = ready.map((it) => {
        // Per-file values win; the shared fields fill only what the file didn't say.
        const artKey = !cover && it.coverKey ? it.coverKey : cover!.key;
        return {
          title: it.title.trim(),
          artist: (it.artist.trim() || shared.artist.trim()) || "Unknown",
          album: (it.album ?? "").trim() || shared.album.trim(),
          ...(shared.genre.trim() ? { genre: shared.genre.trim() } : {}),
          ...(shared.year.trim() && /^\d{4}$/.test(shared.year.trim()) ? { year: Number(shared.year.trim()) } : {}),
          audioUrl: `/api/music/files/${it.key!.split("/").map(encodeURIComponent).join("/")}`,
          audioKey: it.key!,
          ...(it.audioSha256 ? { audioSha256: it.audioSha256 } : {}),
          artworkUrl: `/api/music/files/${artKey.split("/").map(encodeURIComponent).join("/")}`,
          artworkKey: artKey,
          ...(it.durationMs ? { durationMs: it.durationMs } : {}),
          ...(it.trackNumber ? { trackNumber: it.trackNumber } : {}),
          ...(it.bpm ? { bpm: it.bpm } : {}),
          ...(it.musicalKey ? { musicalKey: it.musicalKey } : {}),
          ...(it.syncedLyrics ? { syncedLyrics: it.syncedLyrics } : {}),
        };
      });

      setItems((prev) => prev.map((x) => (ready.find((r) => r.id === x.id) ? { ...x, status: "creating" as const } : x)));

      if (payload.length <= 20) {
        try {
          const res = await createBatch.mutateAsync(payload);
          const okCount = res.songs.length;
          const errCount = res.errors.length;
          setItems((prev) => prev.map((x) => {
            if (!ready.find((r) => r.id === x.id)) return x;
            const idx = ready.findIndex((r) => r.id === x.id);
            const err = res.errors.find((e) => e.index === idx);
            if (err) return { ...x, status: "error" as const, error: err.error };
            return { ...x, status: "done" as const };
          }));
          if (okCount > 0) toastOk(`Added ${okCount} songs${errCount ? `, ${errCount} failed` : ""}`);
          if (errCount === 0) {
            saveLastMeta({ artist: shared.artist.trim(), album: shared.album.trim(), genre: shared.genre.trim(), year: shared.year.trim() });
            setTimeout(() => { setItems((prev) => prev.filter((x) => x.status !== "done")); onAdded(); }, 800);
          }
        } catch {
          // A response can be lost after the server committed the batch.
          // Retrying creates duplicate catalog rows, so require a catalog check.
          setItems((prev) => prev.map((x) => ready.some((r) => r.id === x.id)
            ? { ...x, status: "uncertain", error: "Result unknown. Check the catalog before adding this song again." } : x));
          toastBad("Batch result unknown. Check the catalog before retrying.");
        }
      } else {
        let totalOk = 0;
        for (let i = 0; i < payload.length; i += 20) {
          const batch = payload.slice(i, i + 20);
          const batchItems = ready.slice(i, i + 20);
          try {
            const res = await createBatch.mutateAsync(batch);
            totalOk += res.songs.length;
            setItems((prev) => prev.map((x) => {
              const inBatch = batchItems.find((b) => b.id === x.id);
              if (!inBatch) return x;
              const idxInBatch = batchItems.findIndex((b) => b.id === x.id);
              const err = res.errors.find((e) => e.index === idxInBatch);
              if (err) return { ...x, status: "error" as const, error: err.error };
              return { ...x, status: "done" as const };
            }));
          } catch (e) {
            void e;
            setItems((prev) => prev.map((x) => (batchItems.find((b) => b.id === x.id) ? { ...x, status: "uncertain" as const, error: "Result unknown. Check the catalog before adding this song again." } : x)));
          }
        }
        if (totalOk) toastOk(`Added ${totalOk} songs. Check any failed or unknown items below.`);
        else toastBad("No songs were confirmed added. Check the items below.");
        saveLastMeta({ artist: shared.artist.trim(), album: shared.album.trim(), genre: shared.genre.trim(), year: shared.year.trim() });
      }
    } finally { setBusy(false); }
  };

  const onDrop = useCallback((e: React.DragEvent) => {
    e.preventDefault(); setIsDragging(false);
    const files = Array.from(e.dataTransfer.files);
    const images = files.filter((f) => f.type.startsWith("image/"));
    const audios = files.filter((f) => !f.type.startsWith("image/"));
    if (images[0]) void pickCover(images[0]);
    if (audios.length) addFiles(audios);
  }, [addFiles, pickCover]);

  const field = "mc-input w-full";
  const label = "mb-1 block text-[12px] font-semibold text-mist";
  const sharedBadge = (key: keyof LastMeta) => {
    const source = sharedDetectedView.get(key);
    if (!source) return null;
    return (
      <span className="ms-1 rounded-full bg-accent/10 px-1.5 py-0.5 align-middle text-[9px] font-semibold text-accent">
        {source === "online" ? <PersianText text="found online" /> : <PersianText text="from file" />}
      </span>
    );
  };
  const itemBadgeFor = (source: "file" | "online") => (
    <span className="shrink-0 rounded-full bg-accent/10 px-1.5 py-0.5 text-[9px] font-semibold text-accent">
      {source === "online" ? <PersianText text="found online" /> : <PersianText text="from file" />}
    </span>
  );
  const artGaps = pending.filter((i) => !cover && !i.coverFile && i.tagsRead).length;

  return (
    <div className={`space-y-3.5 ${isDragging ? "ring-2 ring-accent rounded-2xl" : ""}`} role="presentation" onDragOver={(e) => { e.preventDefault(); setIsDragging(true); }} onDragLeave={() => setIsDragging(false)} onDrop={onDrop}>
      <p className="text-[11px] text-fog"><PersianText text="Bulk add: each file's own tags fill title, artist, album and cover — junk names are searched online. The shared fields only need typing when no file knows them." /></p>
      <div className="grid grid-cols-2 gap-2.5">
        <div><label className={label}><PersianText text={"Artist * (shared)"} /> {sharedBadge("artist")}</label><input className={field} value={shared.artist} onChange={(e) => setSharedField("artist", e.target.value)} placeholder={translateStaticLabel("Artist for all")} maxLength={200} /></div>
        <div><label className={label}><PersianText text={"Album * (shared)"} /> {sharedBadge("album")}</label><input className={field} value={shared.album} onChange={(e) => setSharedField("album", e.target.value)} placeholder={translateStaticLabel("Album for all")} maxLength={200} /></div>
        <div><label className={label}><PersianText text={"Genre (optional)"} /> {sharedBadge("genre")}</label><input className={field} value={shared.genre} onChange={(e) => setSharedField("genre", e.target.value)} placeholder="pop…" maxLength={60} /></div>
        <div><label className={label}><PersianText text={"Year (optional)"} /> {sharedBadge("year")}</label><input className={field} value={shared.year} onChange={(e) => setSharedField("year", e.target.value)} placeholder="2024" maxLength={4} inputMode="numeric" /></div>
      </div>
      {items.length >= 2 ? (
        <button
          type="button"
          onClick={runAlbumPass}
          className="w-full rounded-full bg-inset px-3 py-2 text-[11px] font-semibold text-mist transition-colors hover:bg-hover hover:text-ink"
        >
          <PersianText text="Album pass — unify names, fill covers, number tracks" />
        </button>
      ) : null}
      <div className="flex gap-2.5">
        <button type="button" onClick={() => coverInput.current?.click()} className={`flex flex-1 min-h-20 flex-col items-center justify-center gap-1 rounded-xl border border-dashed p-3 text-center ${cover ? "border-accent/50 bg-accent/5" : "border-line hover:bg-hover"}`}>
          {cover ? (
            // eslint-disable-next-line @next/next/no-img-element
            <img src={cover.url} alt="" className="h-14 w-14 rounded-lg object-cover" loading="lazy" decoding="async" />
          ) : <><span className="text-lg">🖼️</span><span className="text-[12px] font-semibold"><PersianText text={"Shared cover"} /></span><span className="text-[10px] text-fog">{artGaps > 0 ? <PersianText text="Pick one — some files have no cover of their own" /> : <PersianText text="Only if the files carry no cover" />}</span></>}
          {coverProg != null && <span className="text-[10px] text-accent">{Math.round(coverProg * 100)}%</span>}
        </button>
        <button type="button" onClick={() => bulkInput.current?.click()} className="flex flex-1 min-h-20 flex-col items-center justify-center gap-1 rounded-xl border border-dashed border-line p-3 text-center hover:bg-hover">
          <span className="text-lg">🎵</span>
          <span className="text-[12px] font-semibold">{items.length ? `${items.length} tracks` : localizedUi("Add audio files *")}</span>
          <span className="text-[10px] text-fog"><PersianText text={"Select many, or drop folder"} /></span>
        </button>
      </div>
      <input ref={coverInput} type="file" accept="image/*" hidden onChange={(e) => { const f = e.target.files?.[0] ?? null; e.target.value = ""; if (f) void pickCover(f); }} />
      <input ref={bulkInput} type="file" accept="audio/*,.mp3,.m4a,.ogg,.flac,.wav,.aac" multiple hidden onChange={(e) => { const files = Array.from(e.target.files ?? []); e.target.value = ""; if (files.length) addFiles(files); }} />
      {items.length > 0 && (
        <div className="max-h-80 overflow-y-auto rounded-xl border border-line/60 bg-panel/60">
          {items.map((it, idx) => (
            <div key={it.id} className={`px-2.5 py-2 ${idx > 0 ? "border-t border-line/60" : ""}`}>
              <div className="flex items-center gap-2">
                <div className="min-w-0 flex-1">
                  <div className="flex items-center gap-1">
                    <input aria-label={`Title for ${it.file.name}`} disabled={busy} className="w-full bg-transparent text-[12px] font-medium text-ink outline-none" value={it.title} onChange={(e) => updateItem(it.id, { title: e.target.value, titleEdited: true, titleSource: undefined })} placeholder={translateStaticLabel(it.tagsRead && !it.title ? "Title — not found, type it" : "Title")} />
                    {it.titleSource && it.title ? itemBadgeFor(it.titleSource) : null}
                  </div>
                  <div className="flex items-center gap-1">
                    <input aria-label={`Artist for ${it.file.name}`} disabled={busy} className="w-full bg-transparent text-[11px] text-mist outline-none" value={it.artist} onChange={(e) => updateItem(it.id, { artist: e.target.value, artistEdited: true, artistSource: undefined })} placeholder={translateStaticLabel("Artist — not found, type it")} />
                    {it.artistSource && it.artist ? itemBadgeFor(it.artistSource) : null}
                  </div>
                  <div className="flex gap-1 text-[10px] text-mist"><span className="truncate">{it.file.name} · {formatBytes(it.file.size)}</span>{it.durationMs ? <span>· {formatDuration(it.durationMs)}</span> : null}{it.trackNumber ? <span>· #{it.trackNumber}</span> : null}{it.bpm ? <span>· {it.bpm} BPM</span> : null}{it.musicalKey ? <span>· {it.musicalKey}</span> : null}</div>
                  {it.status === "uploading" && it.progress != null && <div className="mt-1 h-1 overflow-hidden rounded-full bg-inset"><div className="h-full bg-accent" style={{ width: `${Math.round(it.progress * 100)}%` }} /></div>}
                  {(it.status === "error" || it.status === "uncertain") && <p role="alert" className="text-[10px] text-danger">{it.error}</p>}
                  {it.status === "done" && <p className="text-[10px] text-accent"><PersianText text={"✓ Added"} /></p>}
                  {it.status === "creating" && <p className="text-[10px] text-mist"><PersianText text={"Creating…"} /></p>}
                  {it.status === "uploaded" && <p className="text-[10px] text-accent"><PersianText text={"✓ Uploaded — ready to preview & add"} /></p>}
                  {it.tagsRead && !cover && !it.coverFile ? <p className="text-[10px] text-mist"><PersianText text="No cover in this file — pick a shared cover" /></p> : null}
                </div>
                <div className="flex items-center gap-1">
                  <button
                    type="button"
                    onClick={() => setPreviewId(previewId === it.id ? null : it.id)}
                    className={`rounded-full px-2 py-1 text-[10px] font-semibold ${previewId === it.id ? "bg-accent text-white" : "bg-inset text-mist hover:text-ink"}`}
                  >
                    {previewId === it.id ? "Hide" : "Play"}
                  </button>
                  <button type="button" disabled={busy} aria-label={`Remove ${it.file.name}`} onClick={() => removeItem(it.id)} className="rounded-full p-1 text-fog hover:text-danger disabled:opacity-40">✕</button>
                </div>
              </div>
              {previewId === it.id && (
                <div className="mt-2">
                  <AudioPreviewPlayer file={it.file} url={it.url} title={it.title} />
                  <p className="mt-1 text-[10px] text-fog">
                    {it.url ? localizedUi("Preview from uploaded file — what listeners will hear") : localizedUi("Preview from local file — uploading…")}
                  </p>
                </div>
              )}
            </div>
          ))}
        </div>
      )}
      <button type="button" disabled={!canUpload} onClick={() => void runUpload()} className="min-h-11 w-full rounded-full bg-gradient-to-r from-accent to-accent-strong text-[13px] font-bold text-white shadow-md disabled:opacity-50">
        {busy ? localizedUi("Uploading…") : `Upload ${pending.length} songs`}
      </button>
      <p className="text-center text-[11px] text-fog">Preview tracks before adding. Unknown results need a catalog check before retrying.</p>
    </div>
  );
}
