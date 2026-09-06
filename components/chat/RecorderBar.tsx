"use client";
import React, { useEffect, useRef, useState } from "react";
import { usePrefs } from "@/components/providers";
import type { MicDevice } from "@/lib/app-prefs";

export type RecordingMode = "voice" | "video_message";

/**
 * The getUserMedia constraints for a capture mode. Exported so the composer can
 * acquire the stream inside the user's click handler (iOS requires the
 * permission prompt to originate from a user gesture) and hand it to the bar
 * rather than forcing the prompt on mount after React re-renders.
 */
export function recordingConstraints(
  mode: RecordingMode,
  microphone: MicDevice
): MediaStreamConstraints {
  const audio: MediaTrackConstraints | boolean =
    microphone === "communications"
      ? { echoCancellation: true, noiseSuppression: true, autoGainControl: true }
      : true;
  return mode === "video_message"
    ? { video: { facingMode: "user", width: { ideal: 640 } }, audio }
    : { audio };
}

/**
 * In-browser recorder for voice and video messages using MediaRecorder.
 * Captures the mic (voice) or camera+mic (video message), shows a live preview
 * and an elapsed timer, and hands the finished clip + duration to the parent,
 * which uploads it to object storage (never the DB).
 */

const pickMime = (wanted: string[]): string => {
  if (typeof MediaRecorder === "undefined") return "";
  for (const m of wanted) {
    try {
      if (MediaRecorder.isTypeSupported(m)) return m;
    } catch {
      /* ignore */
    }
  }
  // No candidate is supported: leave the browser's default rather than forcing
  // an unsupported MIME (which throws in MediaRecorder and breaks iOS Safari).
  return "";
};

export function RecorderBar({
  mode,
  initialStream,
  onCancel,
  onSend,
}: {
  mode: RecordingMode;
  /** Acquired in the click handler (see recordingConstraints). Optional. */
  initialStream?: MediaStream | null;
  onCancel: () => void;
  onSend: (blob: Blob, durationMs: number) => void;
}) {
  const isVideo = mode === "video_message";
  const { prefs } = usePrefs();

  const videoRef = useRef<HTMLVideoElement>(null);
  const mediaRef = useRef<MediaStream | null>(null);
  const recorderRef = useRef<MediaRecorder | null>(null);
  const chunksRef = useRef<BlobPart[]>([]);
  const startedAtRef = useRef<number>(0);
  const finishedRef = useRef(false);

  const [state, setState] = useState<"starting" | "recording" | "error">("starting");
  const [elapsed, setElapsed] = useState(0);
  const [error, setError] = useState<string | null>(null);

  // Start capture on mount.
  useEffect(() => {
    let disposed = false;

    const audio: MediaTrackConstraints | boolean =
      prefs.microphone === "communications"
        ? { echoCancellation: true, noiseSuppression: true, autoGainControl: true }
        : true;
    const constraints: MediaStreamConstraints = isVideo
      ? { video: { facingMode: "user", width: { ideal: 640 } }, audio }
      : { audio };

    (async () => {
      if (typeof MediaRecorder === "undefined" || !navigator.mediaDevices?.getUserMedia) {
        if (!disposed) {
          setState("error");
          setError("Recording isn't supported in this browser");
        }
        return;
      }
      try {
        if (document.documentElement.dataset.pauseMusicRecording === "1") {
          document.querySelectorAll("audio,video").forEach((el) => {
            try {
              (el as HTMLMediaElement).pause();
            } catch {
              /* ignore */
            }
          });
        }
        // On iOS the permission prompt must originate in the user's tap, so the
        // composer acquires the stream first and hands it to us. Fall back to
        // acquiring it here when no stream was passed (or tests mount us alone).
        const stream = initialStream
          ? initialStream
          : await navigator.mediaDevices.getUserMedia(constraints);
        if (disposed) {
          stream.getTracks().forEach((t) => t.stop());
          return;
        }
        mediaRef.current = stream;
        if (videoRef.current) {
          videoRef.current.srcObject = stream;
          videoRef.current.play().catch(() => {});
        }

        const mimeType = isVideo
          ? pickMime([
              "video/mp4;codecs=avc1.42E01E,mp4a.40.2",
              "video/mp4",
              "video/webm;codecs=vp9,opus",
              "video/webm;codecs=vp8,opus",
              "video/webm",
            ])
          : pickMime([
              "audio/mp4;codecs=mp4a.40.2",
              "audio/mp4",
              "audio/webm;codecs=opus",
              "audio/webm",
            ]);

        const recorder = new MediaRecorder(stream, mimeType ? { mimeType } : undefined);
        recorderRef.current = recorder;
        chunksRef.current = [];
        recorder.ondataavailable = (e) => {
          if (e.data && e.data.size > 0) chunksRef.current.push(e.data);
        };
        recorder.onstop = () => {
          if (finishedRef.current) return;
          finishedRef.current = true;
          const blob = new Blob(chunksRef.current, { type: mimeType || recorder.mimeType });
          const durationMs = Date.now() - startedAtRef.current;
          stream.getTracks().forEach((t) => t.stop());
          if (!disposed) onSend(blob, durationMs);
        };
        recorder.start();
        startedAtRef.current = Date.now();
        if (!disposed) setState("recording");
      } catch {
        if (!disposed) {
          setState("error");
          setError("Couldn't access your mic/camera. Check permissions.");
        }
      }
    })();

    return () => {
      disposed = true;
      mediaRef.current?.getTracks().forEach((t) => t.stop());
      mediaRef.current = null;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [mode, initialStream]);

  // Elapsed timer while recording.
  useEffect(() => {
    if (state !== "recording") return;
    const id = window.setInterval(() => setElapsed(Date.now() - startedAtRef.current), 200);
    return () => window.clearInterval(id);
  }, [state]);

  const stopAndSend = () => {
    const recorder = recorderRef.current;
    if (recorder && recorder.state !== "inactive") {
      finishedRef.current = false; // let onstop fire onSend
      try {
        recorder.stop();
      } catch {
        onCancel();
      }
    } else {
      onCancel();
    }
  };

  const sec = Math.floor(elapsed / 1000);
  const mm = String(Math.floor(sec / 60)).padStart(2, "0");
  const ss = String(sec % 60).padStart(2, "0");

  return (
    <div className="modal-in flex items-center gap-3 rounded-2xl border border-danger/30 bg-panel-2/95 px-3 py-2 shadow-lg">
      {isVideo && state === "recording" ? (
        <video
          ref={videoRef}
          playsInline
          muted
          className="h-16 w-12 shrink-0 rounded-lg bg-black object-cover"
        />
      ) : (
        <span
          className={`flex h-9 w-9 shrink-0 items-center justify-center rounded-full ${
            state === "error" ? "bg-white/[0.08] text-mist" : "bg-danger/20 text-danger"
          }`}
        >
          {isVideo ? <VideoGlyph /> : <MicGlyph />}
        </span>
      )}

      <div className="min-w-0 flex-1">
        {state === "error" ? (
          <p className="text-sm text-danger">{error || "Couldn't start recording"}</p>
        ) : (
          <>
            <div className="flex items-center gap-2 text-sm font-semibold text-ink">
              {state === "recording" && (
                <span className="relative flex h-2.5 w-2.5">
                  <span className="absolute inline-flex h-full w-full animate-ping rounded-full bg-danger opacity-75" />
                  <span className="relative inline-flex h-2.5 w-2.5 rounded-full bg-danger" />
                </span>
              )}
              {isVideo ? "Recording video message" : "Recording voice message"}
              {state === "recording" && (
                <span className="tabular-nums text-mist">
                  {mm}:{ss}
                </span>
              )}
            </div>
            <div className="mt-0.5 text-xs text-fog">
              {state === "starting" ? "Getting ready…" : "Tap send when you're done"}
            </div>
          </>
        )}
      </div>

      <button
        onClick={onCancel}
        aria-label="Cancel recording"
        className="flex h-9 w-9 shrink-0 items-center justify-center rounded-full text-mist transition-colors hover:bg-white/[0.08] hover:text-ink"
      >
        <CloseGlyph />
      </button>
      {state === "recording" && (
        <button
          onClick={stopAndSend}
          aria-label="Send recording"
          className="flex h-9 items-center gap-1 rounded-full bg-accent px-3 text-sm font-semibold text-white shadow-[0_4px_14px_rgba(16,185,129,0.4)] transition-transform hover:scale-105 active:scale-95"
        >
          <SendGlyph />
          <span className="hidden sm:inline">Send</span>
        </button>
      )}
    </div>
  );
}

function MicGlyph() {
  return (
    <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round">
      <path d="M12 2a3 3 0 0 0-3 3v7a3 3 0 0 0 6 0V5a3 3 0 0 0-3-3Z" />
      <path d="M19 10v2a7 7 0 0 1-14 0v-2" />
      <line x1="12" y1="19" x2="12" y2="22" />
    </svg>
  );
}
function VideoGlyph() {
  return (
    <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round">
      <path d="m22 8-6 4 6 4V8Z" />
      <rect x="2" y="6" width="14" height="12" rx="2" />
    </svg>
  );
}
function SendGlyph() {
  return (
    <svg width="16" height="16" viewBox="0 0 24 24" fill="currentColor"><path d="M2.01 21 23 12 2.01 3 2 10l15 2-15 2z" /></svg>
  );
}
function CloseGlyph() {
  return (
    <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round"><path d="M18 6 6 18M6 6l12 12" /></svg>
  );
}
