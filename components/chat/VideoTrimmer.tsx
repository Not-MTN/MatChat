"use client";
import { useT as useUiText } from "@/lib/i18n";
import { Trans as PersianText, useT as usePersianText } from "@/lib/i18n";
import React, { useEffect, useMemo, useRef, useState } from "react";
import { formatDuration } from "./uploads";

/**
 * Staged-video preview + trimmer.
 *
 * The user watches the clip (it doubles as the staged-send preview) and drags
 * start/end handles to keep only the good part. Trimming is done in the
 * browser by re-encoding the chosen segment: the video plays muted onto a
 * canvas whose frames are captured by a MediaRecorder, while the audio is piped
 * through an AudioContext into the same recording stream. The result is a real,
 * playable file that uploads exactly like any other staged video.
 *
 * Cancel never touches the original file — the trim only "sticks" on Save.
 */

type TrimRange = { start: number; end: number };

function pickMimeType(): string | null {
  const candidates = [
    "video/mp4;codecs=avc1.42E01E,mp4a.40.2",
    "video/mp4",
    "video/webm;codecs=vp9,opus",
    "video/webm;codecs=vp8,opus",
    "video/webm",
  ];
  if (typeof MediaRecorder === "undefined") return null;
  for (const m of candidates) {
    try {
      if (MediaRecorder.isTypeSupported(m)) return m;
    } catch {
      /* ignore */
    }
  }
  return null;
}

export function VideoTrimmer({
  file,
  onCancel,
  onSave,
  onError,
}: {
  file: File;
  onCancel: () => void;
  /** The re-encoded (trimmed) clip as a new file. */
  onSave: (blob: Blob, mime: string) => void;
  onError?: (message: string) => void;
}) {
  const localizedUi = useUiText();
  const translateStaticLabel = usePersianText();
  const videoRef = useRef<HTMLVideoElement>(null);
  const [duration, setDuration] = useState(0);
  const [metaError, setMetaError] = useState(false);
  const [trim, setTrim] = useState<TrimRange>({ start: 0, end: 0 });
  const [playing, setPlaying] = useState(false);
  /** True while the re-encode of the segment runs. */
  const [working, setWorking] = useState(false);
  const [previewing, setPreviewing] = useState(false);

  const mimeType = useMemo(() => pickMimeType(), []);
  /** Trim re-encodes frames via canvas.captureStream — absent on iOS Safari. */
  const canReencode = useMemo(
    () =>
      typeof MediaRecorder !== "undefined" &&
      typeof HTMLCanvasElement !== "undefined" &&
      typeof HTMLCanvasElement.prototype.captureStream === "function",
    []
  );

  const loadUrl = useMemo(() => URL.createObjectURL(file), [file]);

  // One <video> element may only ever have createMediaElementSource called once,
  // so the audio source node + context are created lazily and reused for any
  // retry within this modal; they are released on unmount.
  const audioRef = useRef<{ ctx: AudioContext; node: MediaElementAudioSourceNode } | null>(null);
  useEffect(() => {
    return () => {
      audioRef.current?.ctx.close().catch(() => undefined);
      audioRef.current = null;
    };
  }, []);

  useEffect(() => {
    const v = videoRef.current;
    if (!v) return;
    const onMeta = () => {
      if (Number.isFinite(v.duration) && v.duration > 0) {
        const d = v.duration;
        setDuration(d);
        setTrim({ start: 0, end: d });
        setMetaError(false);
      }
    };
    const onErr = () => setMetaError(true);
    v.addEventListener("loadedmetadata", onMeta);
    v.addEventListener("durationchange", onMeta);
    v.addEventListener("error", onErr);
    return () => {
      v.removeEventListener("loadedmetadata", onMeta);
      v.removeEventListener("durationchange", onMeta);
      v.removeEventListener("error", onErr);
      URL.revokeObjectURL(loadUrl);
    };
  }, [loadUrl]);

  useEffect(() => {
    const v = videoRef.current;
    if (!v) return;
    const onPlay = () => setPlaying(true);
    const onPause = () => setPlaying(false);
    const onEnd = () => {
      setPlaying(false);
      v.currentTime = trim.start;
    };
    v.addEventListener("play", onPlay);
    v.addEventListener("pause", onPause);
    v.addEventListener("ended", onEnd);
    return () => {
      v.removeEventListener("play", onPlay);
      v.removeEventListener("pause", onPause);
      v.removeEventListener("ended", onEnd);
    };
  }, [trim.start]);

  // Segment preview stops exactly at the chosen end (the element itself would
  // otherwise keep playing to the end of the file).
  useEffect(() => {
    const v = videoRef.current;
    if (!v || !previewing) return;
    const onTime = () => {
      if (v.currentTime >= trim.end - 0.03) {
        v.pause();
        setPreviewing(false);
      }
    };
    v.addEventListener("timeupdate", onTime);
    return () => v.removeEventListener("timeupdate", onTime);
  }, [previewing, trim.end]);

  /** Play the whole file (used to sanity-check the source clip). */
  const playWhole = () => {
    const v = videoRef.current;
    if (!v) return;
    if (!v.paused) {
      v.pause();
      setPreviewing(false);
      return;
    }
    setPreviewing(false);
    if (v.currentTime >= v.duration - 0.05) v.currentTime = 0;
    void v.play().catch(() => undefined);
  };

  const setStart = (s: number) => {
    setTrim((t) => {
      const next = { start: Math.min(s, Math.max(0, t.end - 0.2)), end: t.end };
      return next;
    });
    setPreviewing(false);
  };
  const setEnd = (e: number) => {
    setTrim((t) => {
      const next = { start: t.start, end: Math.max(e, Math.min(duration, t.start + 0.2)) };
      return next;
    });
    setPreviewing(false);
  };

  /** Start playback from the trimmed start point (or pause an active preview). */
  const previewSegment = () => {
    const v = videoRef.current;
    if (!v) return;
    if (!v.paused && previewing) {
      v.pause();
      setPreviewing(false);
      return;
    }
    v.currentTime = trim.start;
    setPreviewing(true);
    void v.play().catch(() => undefined);
  };

  /** Re-encode the [start, end) segment into a new file. */
  const saveTrim = async () => {
    const v = videoRef.current;
    if (!v || !mimeType || !canReencode || duration <= 0) return;
    const start = trim.start;
    const end = Math.min(trim.end, duration);
    if (end - start < 0.15) {
      onError?.("The trimmed clip is too short (min ~0.15s).");
      return;
    }
    setWorking(true);
    let rec: MediaRecorder | null = null;
    let raf = 0;
    const chunks: BlobPart[] = [];
    try {
      const w = Math.min(1280, v.videoWidth || 640);
      const h = Math.min(1280, v.videoHeight || 480);
      const canvas = document.createElement("canvas");
      canvas.width = w;
      canvas.height = h;
      const ctx = canvas.getContext("2d");
      if (!ctx) throw new Error("Canvas unavailable");
      const draw = () => ctx.drawImage(v, 0, 0, w, h);

      const stream = canvas.captureStream(30);
      // Pipe the source audio into the recording without echoing it. The node
      // is created once per element (browser rule) and reused on retries.
      try {
        if (!audioRef.current) {
          const Ctor =
            window.AudioContext ||
            (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
          if (Ctor) {
            const ctx2 = new Ctor();
            const node = ctx2.createMediaElementSource(v);
            // A media-element source routes the element's audio through the
            // graph — without this the preview would go silent. Volume stays at
            // the element's own control.
            node.connect(ctx2.destination);
            audioRef.current = { ctx: ctx2, node };
          }
        }
        if (audioRef.current) {
          const dest = audioRef.current.ctx.createMediaStreamDestination();
          audioRef.current.node.connect(dest);
          stream.addTrack(dest.stream.getAudioTracks()[0]);
        }
      } catch {
        // Audio piping is best-effort; the video track alone still works.
      }

      const mime = mimeType;
      rec = new MediaRecorder(stream, {
        mimeType: mime,
        videoBitsPerSecond: 4_000_000,
        audioBitsPerSecond: 128_000,
      });
      rec.ondataavailable = (ev) => {
        if (ev.data && ev.data.size > 0) chunks.push(ev.data);
      };
      let stopResolve: () => void = () => undefined;
      const stopped = new Promise<void>((resolve) => {
        stopResolve = resolve;
      });
      rec.onstop = () => stopResolve();
      rec.onerror = () => stopResolve();
      if (audioRef.current && audioRef.current.ctx.state === "suspended") {
        await audioRef.current.ctx.resume();
      }
      rec.start(250);

      // Seek to the start, then play and draw frames until the end point.
      await new Promise<void>((resolve, reject) => {
        if (Math.abs(v.currentTime - start) < 0.01) {
          resolve();
          return;
        }
        const timer = window.setTimeout(() => reject(new Error("Seek timed out")), 4000);
        const onSeeked = () => {
          window.clearTimeout(timer);
          resolve();
        };
        v.addEventListener("seeked", onSeeked, { once: true });
        v.currentTime = start;
      });
      const playPromise = v.play();
      if (playPromise) await playPromise.catch(() => undefined);

      const frameLoop = () => {
        if (!rec || rec.state === "inactive" || v.currentTime >= end) return;
        draw();
        raf = requestAnimationFrame(frameLoop);
      };
      frameLoop();
      await new Promise<void>((resolve) => {
        const tick = () => {
          if (rec && rec.state !== "inactive" && !v.paused && v.currentTime < end) {
            requestAnimationFrame(tick);
            return;
          }
          resolve();
        };
        tick();
      });
      if (rec.state !== "inactive") rec.stop();
      await stopped;

      const blob = new Blob(chunks, { type: mime.split(";")[0] });
      if (blob.size < 100) throw new Error("Nothing was recorded");
      onSave(blob, mime.split(";")[0]);
    } catch (err) {
      onError?.((err as Error)?.message ?? "Trimming failed");
      if (rec && rec.state !== "inactive") {
        try {
          rec.stop();
        } catch {
          /* ignore */
        }
      }
    } finally {
      cancelAnimationFrame(raf);
      try {
        v.pause();
      } catch {
        /* ignore */
      }
      setWorking(false);
      setPlaying(false);
      setPreviewing(false);
    }
  };

  const usable = duration > 0 && !metaError;

  return (
    <div className="fixed inset-0 z-[95] flex flex-col bg-black/95 text-white backdrop-blur-sm">
      <div className="flex items-center gap-2 px-3 py-2">
        <button
          type="button"
          onClick={onCancel}
          disabled={working}
          className="rounded-full px-3 py-1.5 text-sm font-semibold text-white/85 transition-colors hover:bg-white/10 disabled:opacity-40"
        >
          <PersianText text={"Cancel"} />
        </button>
        <span className="flex-1 truncate text-center text-sm font-semibold text-white/90">
          <PersianText text={"Preview & trim video"} />
        </span>
        <button
          type="button"
          onClick={saveTrim}
          disabled={!usable || !canReencode || working}
          className="rounded-full bg-accent px-4 py-1.5 text-sm font-bold transition-transform hover:scale-105 active:scale-95 disabled:opacity-40"
        >
          {working ? localizedUi("Trimming…") : localizedUi("Save trim")}
        </button>
      </div>

      <div className="flex min-h-0 flex-1 flex-col items-center justify-center gap-4 p-4">
        <div className="relative max-h-[46vh] w-full max-w-3xl overflow-hidden rounded-2xl bg-black shadow-2xl ring-1 ring-white/15">
          <video
            ref={videoRef}
            src={loadUrl}
            playsInline
            controls
            preload="metadata"
            className="max-h-[46vh] w-full bg-black"
          />
        </div>

        {!usable ? (
          <p className="max-w-sm text-center text-sm text-danger">
            {metaError
              ? localizedUi("This video couldn't be read, so it can't be previewed or trimmed.")
              : localizedUi("Reading video…")}
          </p>
        ) : (
          <>
            <div className="w-full max-w-3xl rounded-2xl border border-white/10 bg-white/5 p-4">
              <div className="mb-1 flex items-center justify-between text-xs text-white/60">
                <span><PersianText text={"Trim to the good part"} /></span>
                <span className="tabular-nums">
                  {formatDuration((trim.end - trim.start) * 1000)} kept ·{" "}
                  {formatDuration(duration * 1000)} <PersianText text={"total"} />
                </span>
              </div>

              {/* Selected band over the whole timeline. */}
              <div className="relative mb-3 h-2 rounded-full bg-white/12">
                <div
                  className="absolute inset-y-0 rounded-full bg-accent/45"
                  style={{
                    left: `${(trim.start / duration) * 100}%`,
                    width: `${((trim.end - trim.start) / duration) * 100}%`,
                  }}
                />
              </div>

              <div className="grid gap-2 sm:grid-cols-2">
                <label className="block">
                  <span className="mb-0.5 flex items-center justify-between text-[11px] text-white/60">
                    <span><PersianText text={"Start"} /></span>
                    <span className="tabular-nums">{formatDuration(trim.start * 1000)}</span>
                  </span>
                  <input
                    type="range"
                    min={0}
                    max={Math.max(0.2, duration - 0.2)}
                    step={0.05}
                    value={trim.start}
                    onChange={(e) => setStart(Number(e.target.value))}
                    aria-label={translateStaticLabel("Trim start")}
                    className="w-full"
                  />
                </label>
                <label className="block">
                  <span className="mb-0.5 flex items-center justify-between text-[11px] text-white/60">
                    <span><PersianText text={"End"} /></span>
                    <span className="tabular-nums">{formatDuration(trim.end * 1000)}</span>
                  </span>
                  <input
                    type="range"
                    min={0.2}
                    max={duration}
                    step={0.05}
                    value={trim.end}
                    onChange={(e) => setEnd(Number(e.target.value))}
                    aria-label={translateStaticLabel("Trim end")}
                    className="w-full"
                  />
                </label>
              </div>

              <div className="flex flex-wrap items-center gap-2">
                <button
                  type="button"
                  onClick={previewSegment}
                  className="rounded-full bg-white/15 px-4 py-1.5 text-sm font-semibold transition-colors hover:bg-white/25"
                >
                  {playing && previewing ? localizedUi("Pause segment") : localizedUi("▶ Play segment")}
                </button>
                <button
                  type="button"
                  onClick={playWhole}
                  className="rounded-full bg-white/15 px-4 py-1.5 text-sm font-semibold transition-colors hover:bg-white/25"
                >
                  {playing && !previewing ? "Pause" : localizedUi("Play whole clip")}
                </button>
                <button
                  type="button"
                  onClick={() => {
                    setTrim({ start: 0, end: duration });
                    const v = videoRef.current;
                    if (v) v.currentTime = 0;
                  }}
                  className="rounded-full bg-white/10 px-4 py-1.5 text-sm font-semibold text-white/70 transition-colors hover:bg-white/20"
                >
                  <PersianText text={"Reset"} />
                </button>
                {!canReencode && (
                  <span className="text-xs text-danger">
                    <PersianText text={"Your browser can't re-encode video, so trimming is disabled here (preview still works)."} />
                  </span>
                )}
                {previewing && (
                  <span className="ms-auto text-xs text-white/50">
                    <PersianText text={"Watching your trimmed segment — Save trim when it looks right."} />
                  </span>
                )}
              </div>
            </div>

            <p className="max-w-xl text-center text-xs text-white/45">
              <PersianText text={"The original file is untouched until you save. The trimmed clip is re-encoded in your browser and sent like any other video."} />
            </p>
          </>
        )}
      </div>
    </div>
  );
}
