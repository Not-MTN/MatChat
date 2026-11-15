"use client";
import { useT as useUiText } from "@/lib/i18n";
import { Trans as PersianText, useT as usePersianText } from "@/lib/i18n";
import React, { useCallback, useRef, useState } from "react";
import { useCreateSongsBatch } from "@/lib/music/client";
import { uploadFile, probeFile, compressImage, formatBytes, formatDuration, type UploadMeta } from "@/components/chat/uploads";
import { toast } from "sonner";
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
  status: "idle" | "uploading" | "uploaded" | "creating" | "done" | "error" | "uncertain";
  progress: number | null;
  key?: string;
  url?: string;
  mime?: string;
  durationMs?: number | null;
  error?: string;
  playing?: boolean;
};

export function BulkAddForm({ onAdded }: { onAdded: () => void }) {
  const localizedUi = useUiText();
  const translateStaticLabel = usePersianText();
  // Remembered metadata seeds the empty fields. The form only mounts when the
  // sheet's bulk tab is open — never during SSR — so reading localStorage in
  // the initializers cannot cause a hydration mismatch.
  const [remembered] = useState(loadLastMeta);
  const [artist, setArtist] = useState(remembered.artist);
  const [album, setAlbum] = useState(remembered.album);
  const [genre, setGenre] = useState(remembered.genre);
  const [year, setYear] = useState(remembered.year);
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
    if (!audios.length) { toast.error("No audio files found"); return; }
    const newItems: BulkItem[] = audios.map((file) => {
      const parsed = titleFromFilename(file.name);
      const at = tryParseArtistTitle(file.name);
      return { id: `${file.name}-${file.size}-${Math.random().toString(36).slice(2)}`, file, title: at.title || parsed, artist: at.artist || "", status: "idle", progress: null };
    });
    setItems((prev) => [...prev, ...newItems]);
    newItems.forEach((it) => {
      probeFile(it.file).catch(() => null).then((p) => {
        if (p?.duration) setItems((prev) => prev.map((x) => (x.id === it.id ? { ...x, durationMs: Math.round(p.duration!) } : x)));
      });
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
      toast.error((e as Error).message || "Cover upload failed");
    }
  }, []);

  const removeItem = (id: string) => setItems((prev) => prev.filter((x) => x.id !== id));
  const updateItem = (id: string, patch: Partial<BulkItem>) => setItems((prev) => prev.map((x) => (x.id === id ? { ...x, ...patch } : x)));
  const canUpload = cover && items.some((item) => item.status !== "done" && item.status !== "uncertain") && artist.trim() && album.trim() && !busy;

  const runUpload = async () => {
    if (!cover || !canUpload) return;
    setBusy(true);
    const uploadedMap = new Map<string, { key: string; url: string; mime: string }>();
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
            const meta = await uploadFile(it.file, { kind: "audio", store: "songs", onProgress: (f) => updateItem(it.id, { progress: f }) });
            uploadedMap.set(it.id, { key: meta.key, url: meta.url, mime: meta.mimeType });
            updateItem(it.id, { status: "uploaded", progress: 1, key: meta.key, url: meta.url, mime: meta.mimeType });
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
          ready.push({ ...it, key: u.key, url: u.url, mime: u.mime, status: "uploaded", progress: 1 });
        } else if (it.key && !failedMap.has(it.id) && (it.status === "uploaded" || it.status === "idle" || it.status === "error")) {
          ready.push(it);
        }
      }
      for (const it of toUpload) {
        if (uploadedMap.has(it.id) && !ready.find((r) => r.id === it.id)) {
          const u = uploadedMap.get(it.id)!;
          ready.push({ ...it, key: u.key, url: u.url, mime: u.mime, status: "uploaded", progress: 1, title: it.title, artist: it.artist, durationMs: it.durationMs });
        }
      }
      if (ready.length === 0) { toast.error("No files uploaded"); return; }

      const payload = ready.map((it) => ({
        title: it.title.trim() || titleFromFilename(it.file.name) || "Untitled",
        artist: (it.artist.trim() || artist.trim()) || "Unknown",
        album: album.trim(),
        ...(genre.trim() ? { genre: genre.trim() } : {}),
        ...(year.trim() && /^\d{4}$/.test(year.trim()) ? { year: Number(year.trim()) } : {}),
        audioUrl: `/api/music/files/${it.key!.split("/").map(encodeURIComponent).join("/")}`,
        audioKey: it.key!,
        artworkUrl: `/api/music/files/${cover.key.split("/").map(encodeURIComponent).join("/")}`,
        artworkKey: cover.key,
        ...(it.durationMs ? { durationMs: it.durationMs } : {}),
      }));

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
          if (okCount > 0) toast.success(`Added ${okCount} songs${errCount ? `, ${errCount} failed` : ""}`);
          if (errCount === 0) {
            saveLastMeta({ artist: artist.trim(), album: album.trim(), genre: genre.trim(), year: year.trim() });
            setTimeout(() => { setItems((prev) => prev.filter((x) => x.status !== "done")); onAdded(); }, 800);
          }
        } catch {
          // A response can be lost after the server committed the batch.
          // Retrying creates duplicate catalog rows, so require a catalog check.
          setItems((prev) => prev.map((x) => ready.some((r) => r.id === x.id)
            ? { ...x, status: "uncertain", error: "Result unknown. Check the catalog before adding this song again." } : x));
          toast.error("Batch result unknown. Check the catalog before retrying.");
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
        if (totalOk) toast.success(`Added ${totalOk} songs. Check any failed or unknown items below.`);
        else toast.error("No songs were confirmed added. Check the items below.");
        saveLastMeta({ artist: artist.trim(), album: album.trim(), genre: genre.trim(), year: year.trim() });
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

  return (
    <div className={`space-y-3.5 ${isDragging ? "ring-2 ring-accent rounded-2xl" : ""}`} onDragOver={(e) => { e.preventDefault(); setIsDragging(true); }} onDragLeave={() => setIsDragging(false)} onDrop={onDrop}>
      <p className="text-[11px] text-fog"><PersianText text={"Bulk add: use one cover for several tracks. Preview each file before adding it."} /></p>
      <div className="grid grid-cols-2 gap-2.5">
        <div><label className={label}><PersianText text={"Artist * (shared)"} /></label><input className={field} value={artist} onChange={(e) => setArtist(e.target.value)} placeholder={translateStaticLabel("Artist for all")} maxLength={200} /></div>
        <div><label className={label}><PersianText text={"Album * (shared)"} /></label><input className={field} value={album} onChange={(e) => setAlbum(e.target.value)} placeholder={translateStaticLabel("Album for all")} maxLength={200} /></div>
        <div><label className={label}><PersianText text={"Genre (optional)"} /></label><input className={field} value={genre} onChange={(e) => setGenre(e.target.value)} placeholder="pop…" maxLength={60} /></div>
        <div><label className={label}><PersianText text={"Year (optional)"} /></label><input className={field} value={year} onChange={(e) => setYear(e.target.value)} placeholder="2024" maxLength={4} inputMode="numeric" /></div>
      </div>
      <div className="flex gap-2.5">
        <button type="button" onClick={() => coverInput.current?.click()} className={`flex flex-1 min-h-20 flex-col items-center justify-center gap-1 rounded-xl border border-dashed p-3 text-center ${cover ? "border-accent/50 bg-accent/5" : "border-line hover:bg-hover"}`}>
          {cover ? (
            // eslint-disable-next-line @next/next/no-img-element
            <img src={cover.url} alt="" className="h-14 w-14 rounded-lg object-cover" loading="lazy" decoding="async" />
          ) : <><span className="text-lg">🖼️</span><span className="text-[12px] font-semibold"><PersianText text={"Shared cover *"} /></span><span className="text-[10px] text-fog"><PersianText text={"Auto-compressed"} /></span></>}
          {coverProg != null && <span className="text-[10px] text-accent">{Math.round(coverProg * 100)}%</span>}
        </button>
        <button type="button" onClick={() => bulkInput.current?.click()} className="flex flex-1 min-h-20 flex-col items-center justify-center gap-1 rounded-xl border border-dashed border-line p-3 text-center hover:bg-hover">
          <span className="text-lg">🎵</span><span className="text-[12px] font-semibold">{items.length ? `${items.length} tracks` : localizedUi("Add audio files *")}</span><span className="text-[10px] text-fog"><PersianText text={"Select many, or drop folder"} /></span>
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
                  <input aria-label={`Title for ${it.file.name}`} disabled={busy} className="w-full bg-transparent text-[12px] font-medium text-ink outline-none" value={it.title} onChange={(e) => updateItem(it.id, { title: e.target.value })} placeholder={translateStaticLabel("Title")} />
                  <div className="flex gap-1 text-[10px] text-mist"><span className="truncate">{it.file.name} · {formatBytes(it.file.size)}</span>{it.durationMs ? <span>· {formatDuration(it.durationMs)}</span> : null}</div>
                  {it.status === "uploading" && it.progress != null && <div className="mt-1 h-1 overflow-hidden rounded-full bg-inset"><div className="h-full bg-accent" style={{ width: `${Math.round(it.progress * 100)}%` }} /></div>}
                  {(it.status === "error" || it.status === "uncertain") && <p role="alert" className="text-[10px] text-danger">{it.error}</p>}
                  {it.status === "done" && <p className="text-[10px] text-accent"><PersianText text={"✓ Added"} /></p>}
                  {it.status === "creating" && <p className="text-[10px] text-mist"><PersianText text={"Creating…"} /></p>}
                  {it.status === "uploaded" && <p className="text-[10px] text-accent"><PersianText text={"✓ Uploaded — ready to preview & add"} /></p>}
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
        {busy ? localizedUi("Uploading…") : `Upload ${items.filter((item) => item.status !== "done" && item.status !== "uncertain").length} songs`}
      </button>
      <p className="text-center text-[11px] text-fog">Preview tracks before adding. Unknown results need a catalog check before retrying.</p>
    </div>
  );
}
