"use client";
import { Trans as PersianText, useT } from "@/lib/i18n";
import React, {
  forwardRef,
  useEffect,
  useImperativeHandle,
  useRef,
  useState,
} from "react";
import { usePrefs } from "@/components/providers";
import type { MicDevice } from "@/lib/app-prefs";

export type RecordingMode = "voice" | "video_message";

/**
 * Hard cap per clip, mirroring Telegram: voice notes are short and video
 * messages are capped at a minute so a forgotten hold cannot produce a
 * gigabyte WebM or hammer the upload limits.
 */
export const MAX_VOICE_SECONDS = 60;
export const MAX_VIDEO_MESSAGE_SECONDS = 60;

/**
 * The getUserMedia constraints for a capture mode. Exported so the composer can
 * acquire the stream inside the user's gesture (iOS requires the permission
 * prompt to originate from a user gesture) and hand it to the bar rather than
 * forcing the prompt on mount after React re-renders.
 */
export function recordingConstraints(
  mode: RecordingMode,
  microphone: MicDevice,
  facing: "user" | "environment" = "user"
): MediaStreamConstraints {
  const audio: MediaTrackConstraints | boolean =
    microphone === "communications"
      ? { echoCancellation: true, noiseSuppression: true, autoGainControl: true }
      : true;
  return mode === "video_message"
    ? { video: { facingMode: facing, width: { ideal: 640 } }, audio }
    : { audio };
}

/**
 * Friendly explanation for a failed getUserMedia, keyed off the DOM error name
 * so the composer can show the user *why* — a permanently denied permission is
 * not the same as "no camera exists".
 */
export function describeMediaError(err: unknown, mode: RecordingMode): string {
  const name =
    (err as { name?: string })?.name ??
    (err as { error?: { name?: string } })?.error?.name ??
    "";
  const thing = mode === "video_message" ? "camera" : "microphone";
  switch (name) {
    case "NotAllowedError":
    case "PermissionDeniedError":
      return `${thing} access was denied. Allow it in your browser's site settings, then try again.`;
    case "NotFoundError":
    case "DevicesNotFoundError":
      return `No ${thing} was found on this device.`;
    case "NotReadableError":
    case "TrackStartError":
      return `Your ${thing} is busy in another app. Close it and try again.`;
    case "OverconstrainedError":
      return `The ${thing} could not match the requested settings.`;
    default:
      return `Couldn't start your ${thing}. Check permissions and try again.`;
  }
}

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

export type RecorderBarHandle = {
  /**
   * The user lifted the pointer: finalize whatever exists. If the engine is
   * still starting, wait for it and send immediately once live.
   */
  release: () => void;
  /** The user cancelled (gesture, button, pointercancel, tab hidden). */
  cancel: () => void;
  /** Whether a recorder exists and is live (used to ignore stray releases). */
  isLive: () => boolean;
};

/** play() that tolerates engines returning undefined (jsdom) or throwing. */
function safePlay(el: HTMLVideoElement | null): void {
  if (!el) return;
  try {
    const p = el.play() as unknown as Promise<void> | undefined;
    if (p && typeof p.catch === "function") p.catch(() => {});
  } catch {
    /* autoplay refused — the user can tap play */
  }
}

/**
 * Hold-to-record bar for voice and video messages.
 *
 * Unlike the old tap-to-start recorder this bar never owns the gesture: the
 * composer starts it (stream acquired inside the user's pointer-down), the user
 * keeps the pointer held, and a lift of that pointer calls `release()` while a
 * drag-left arm or an explicit cancel calls `cancel()`. Video mode shows the
 * live camera in a perfect circle so the framing is honest, with a flip button
 * to swap front/back mid-recording.
 *
 * Locking: while the pointer is held, dragging UP (or tapping the lock button)
 * hands the recording to hands-free mode — `onLock` tells the composer to
 * detach the gesture, and the bar grows a bigger live preview with explicit
 * Send/Trash controls so a long video message doesn't need a finger pinned to
 * the mic button for its entire length.
 *
 * The live preview previously stayed black: the <video> element only mounted
 * once state flipped to "recording", but the stream was attached to it BEFORE
 * that (the ref was still null), so the element that finally rendered never
 * received a srcObject. The element now always exists and a layout effect
 * re-attaches the stream whenever it mounts or the mode changes.
 */
export const RecorderBar = forwardRef<RecorderBarHandle, RecorderBarProps>(
  function RecorderBar(
    {
      mode,
      initialStream,
      onCancel,
      onSend,
      onLock,
      locked = false,
      cancelArmed = false,
    }: RecorderBarProps,
    ref
  ) {
    const isVideo = mode === "video_message";
    const { prefs } = usePrefs();
    const t = useT();

    const videoRef = useRef<HTMLVideoElement>(null);
    const mediaRef = useRef<MediaStream | null>(null);
    const recorderRef = useRef<MediaRecorder | null>(null);
    const chunksRef = useRef<BlobPart[]>([]);
    const startedAtRef = useRef<number>(0);
    const sentRef = useRef(false);
    const disposedRef = useRef(false);
    const pendingRelease = useRef(false);
    const pendingCancel = useRef(false);
    const maxMs = useRef((isVideo ? MAX_VIDEO_MESSAGE_SECONDS : MAX_VOICE_SECONDS) * 1000);
    const facingRef = useRef<"user" | "environment">("user");

    const [state, setState] = useState<"starting" | "recording" | "error">("starting");
    const [elapsed, setElapsed] = useState(0);
    const [error, setError] = useState<string | null>(null);
    const [flipping, setFlipping] = useState(false);
    const stateRef = useRef(state);
    stateRef.current = state;

    // THE LIVE-PREVIEW FIX: the <video> used to mount only after state became
    // "recording", while srcObject was assigned earlier against a null ref —
    // so the element that finally rendered showed nothing. The element now
    // always exists in video mode and this effect (re)attaches the stream any
    // time it appears, the state changes, or a flip swapped the tracks.
    useEffect(() => {
      if (!isVideo) return;
      const el = videoRef.current;
      const stream = mediaRef.current;
      if (el && stream && el.srcObject !== stream) {
        el.srcObject = stream;
        safePlay(el);
      }
    }, [isVideo, state, locked, flipping]);

    const finalize = (blob: Blob, durationMs: number) => {
      if (sentRef.current || disposedRef.current) return;
      sentRef.current = true;
      if (mediaRef.current) {
        mediaRef.current.getTracks().forEach((t) => t.stop());
        mediaRef.current = null;
      }
      if (!disposedRef.current) onSend(blob, durationMs);
    };

    // Start capture on mount.
    useEffect(() => {
      let disposed = false;
      let heldExclusive = false;
      disposedRef.current = false;
      sentRef.current = false;
      pendingRelease.current = false;
      pendingCancel.current = false;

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
          // Yield the global music player while the mic is live. Honours the
          // pauseMusicRecording pref inside the engine; videos keep their own
          // native controls and are left alone (they are not the music layer).
          const { requestExclusive, releaseExclusive } = await import("@/lib/player");
          if (disposed) {
            // Unmounted while the module was loading — nothing to hold.
          } else {
            requestExclusive("recording");
            heldExclusive = true;
            // If cleanup already ran (race with the await above), undo immediately.
            if (disposed) {
              releaseExclusive("recording");
              heldExclusive = false;
            }
          }
          // On iOS the permission prompt must originate in the user's gesture,
          // so the composer acquires the stream first and hands it to us. Fall
          // back to acquiring it here when no stream was passed.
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
            safePlay(videoRef.current);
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
            if (sentRef.current) return;
            const blob = new Blob(chunksRef.current, { type: mimeType || recorder.mimeType });
            const durationMs = Math.max(0, Date.now() - startedAtRef.current);
            finalize(blob, durationMs);
          };
          recorder.onerror = () => {
            if (!disposed && !sentRef.current) {
              setState("error");
              setError("Recording failed unexpectedly.");
            }
          };
          recorder.start();
          startedAtRef.current = Date.now();
          if (!disposed) {
            setState("recording");
            // The gesture ended while the engine was starting. Decide now what
            // that lift meant, before a single frame of content accrues.
            if (pendingCancel.current) {
              sentRef.current = true;
              onCancel();
            } else if (pendingRelease.current) {
              requestStopForSend();
            }
          }
        } catch (err) {
          if (!disposed) {
            setState("error");
            setError(describeMediaError(err, mode));
          }
        }
      })();

      return () => {
        disposed = true;
        disposedRef.current = true;
        try {
          if (recorderRef.current && recorderRef.current.state !== "inactive") {
            recorderRef.current.stop();
          }
        } catch {
          /* ignore */
        }
        mediaRef.current?.getTracks().forEach((t) => t.stop());
        mediaRef.current = null;
        if (heldExclusive) {
          void import("@/lib/player").then(({ releaseExclusive }) =>
            releaseExclusive("recording")
          );
        }
      };
      // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [mode, initialStream]);

    function stopAndSendInternal() {
      if (sentRef.current || disposedRef.current) return;
      const recorder = recorderRef.current;
      if (!recorder) return;
      if (recorder.state === "inactive") return;
      try {
        // onstop -> finalize -> onSend (the recorder may be mid-"starting",
        // in which case a stop before start throws and is caught below).
        recorder.stop();
      } catch {
        // Recorder never started (stopped too early): nothing was recorded.
        if (!sentRef.current && !disposedRef.current) onCancel();
      }
    }

    // The engine resolves stop asynchronously (onstop), but a release that
    // lands before the recorder is live must still send once it starts — so the
    // release intent is stashed in pendingRelease and honoured the moment the
    // recorder flips to "recording" (see the start effect).
    function requestStopForSend() {
      if (sentRef.current || disposedRef.current) return;
      const recorder = recorderRef.current;
      if (!recorder || recorder.state === "inactive") {
        // Not live yet: remember the release so the start effect sends as soon
        // as the recorder is running.
        pendingRelease.current = true;
        return;
      }
      try {
        recorder.stop();
      } catch {
        if (!sentRef.current && !disposedRef.current) onCancel();
      }
    }

    function requestStopForCancel() {
      if (sentRef.current || disposedRef.current) return;
      pendingCancel.current = true;
      sentRef.current = true; // suppress onstop -> onSend
      const recorder = recorderRef.current;
      if (recorder && recorder.state !== "inactive") {
        try {
          recorder.stop();
        } catch {
          /* ignore */
        }
      }
    }

    useImperativeHandle(ref, () => ({
      release: () => {
        if (stateRef.current === "error") {
          onCancel();
          return;
        }
        if (stateRef.current === "recording") {
          requestStopForSend();
        } else {
          pendingRelease.current = true;
        }
      },
      cancel: () => {
        if (stateRef.current === "starting") {
          // Wait for the engine: an immediate recorder.stop() on a recorder
          // that never started throws. Cancel intent is honoured right after
          // start instead (see the start effect).
          pendingCancel.current = true;
          return;
        }
        requestStopForCancel();
        if (!disposedRef.current) onCancel();
      },
      isLive: () => stateRef.current === "recording" || stateRef.current === "starting",
    }));

    // Elapsed timer while recording, and the hard cap.
    useEffect(() => {
      if (state !== "recording") return;
      const id = window.setInterval(() => {
        const now = Date.now();
        const at = now - startedAtRef.current;
        setElapsed(at);
        if (at >= maxMs.current) {
          stopAndSendInternal();
        }
      }, 200);
      return () => window.clearInterval(id);
      // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [state]);

    // A hidden tab keeps capturing (and running the mic) forever otherwise —
    // but a LOCKED (hands-free) recording is supposed to survive the user
    // switching away; its 60s cap and the bar's Trash button bound it instead.
    const lockedRef = useRef(locked);
    lockedRef.current = locked;
    useEffect(() => {
      const onHide = () => {
        if (document.hidden && stateRef.current !== "error" && !lockedRef.current) {
          sentRef.current = true;
          const recorder = recorderRef.current;
          if (recorder && recorder.state !== "inactive") {
            try {
              recorder.stop();
            } catch {
              /* ignore */
            }
          }
          onCancel();
        }
      };
      document.addEventListener("visibilitychange", onHide);
      return () => document.removeEventListener("visibilitychange", onHide);
    }, [onCancel]);

    const flipCamera = async () => {
      if (!isVideo || flipping || !mediaRef.current) return;
      const next = facingRef.current === "user" ? "environment" : "user";
      setFlipping(true);
      try {
        const swapped = await navigator.mediaDevices.getUserMedia({
          video: { facingMode: next, width: { ideal: 640 } },
        });
        const old = mediaRef.current;
        const oldVideo = old?.getVideoTracks()[0];
        const newVideo = swapped.getVideoTracks()[0];
        if (!old || !oldVideo || !newVideo) {
          swapped.getTracks().forEach((t) => t.stop());
          return;
        }
        // Swap the video track in the SAME stream the MediaRecorder is bound
        // to: recording continues without a gap. Browsers that cannot change a
        // live recorder's track set keep the current camera — never a crash.
        old.removeTrack(oldVideo);
        oldVideo.stop();
        old.addTrack(newVideo);
        facingRef.current = next;
        if (videoRef.current) {
          videoRef.current.srcObject = old;
          safePlay(videoRef.current);
        }
      } catch {
        /* camera flip failed: keep recording on the current camera */
      } finally {
        setFlipping(false);
      }
    };

    const sec = Math.floor(elapsed / 1000);
    const mm = String(Math.floor(sec / 60)).padStart(2, "0");
    const ss = String(sec % 60).padStart(2, "0");

    const live = state === "recording";
    const armed = cancelArmed && !locked;

    return (
      <div
        data-recorder-mode={mode}
        data-cancel-armed={armed ? "true" : "false"}
        data-locked={locked ? "true" : "false"}
        className={`modal-in relative flex items-center gap-3 rounded-3xl border bg-pop/90 px-3 py-2 shadow-lg backdrop-blur-xl transition-colors ${
          armed ? "border-danger/60 bg-danger/10" : "border-line/60"
        }`}
      >
        {isVideo ? (
          <div
            className="relative shrink-0 overflow-hidden rounded-full bg-black ring-1 ring-white/10"
            style={locked ? { width: 128, height: 128 } : { width: 56, height: 56 }}
          >
            {/* ALWAYS mounted — see the srcObject effect above. While locked
                the preview grows so a hands-free video message is framed
                properly instead of a 56px peephole. */}
            <video
              ref={videoRef}
              playsInline
              muted
              // Front camera is mirrored so the user's hand follows the
              // preview; the SENT clip is not mirrored (rendered normally).
              className="h-full w-full object-cover"
              style={{ transform: facingRef.current === "user" ? "scaleX(-1)" : undefined }}
            />
            {state === "starting" && (
              <span className="absolute inset-0 flex items-center justify-center bg-black/45 text-mist">
                <VideoGlyph />
              </span>
            )}
            {state === "error" && (
              <span className="absolute inset-0 flex items-center justify-center text-mist">
                <VideoGlyph />
              </span>
            )}
            {live && (
              <span className="absolute end-0 top-0 m-1 flex h-2.5 w-2.5">
                <span className="absolute inline-flex h-full w-full animate-ping rounded-full bg-danger opacity-75" />
                <span className="relative inline-flex h-2.5 w-2.5 rounded-full bg-danger" />
              </span>
            )}
          </div>
        ) : (
          <span
            className={`flex h-11 w-11 shrink-0 items-center justify-center rounded-full transition-colors ${
              state === "error"
                ? "bg-hover-2 text-mist"
                : armed
                  ? "bg-danger text-white"
                  : live
                    ? "bg-danger/15 text-danger"
                    : "bg-pressed text-danger"
            }`}
          >
            <MicGlyph />
          </span>
        )}

        <div className="min-w-0 flex-1">
          {state === "error" ? (
            <>
              <p className="text-sm font-medium text-danger">{error || "Couldn't start recording"}</p>
              <p className="mt-0.5 text-xs text-fog"><PersianText text={"The recording was cancelled."} /></p>
            </>
          ) : (
            <>
              <div className="flex items-center gap-2 text-sm font-semibold text-ink">
                {live && (
                  <span className="relative flex h-2 w-2">
                    <span className="absolute inline-flex h-full w-full animate-ping rounded-full bg-danger opacity-75" />
                    <span className="relative inline-flex h-2 w-2 rounded-full bg-danger" />
                  </span>
                )}
                <span className="truncate">
                  {isVideo ? "Video message" : "Voice message"}
                  {state === "starting" ? " — getting ready…" : locked ? " — hands free" : ""}
                </span>
                {live && (
                  <span className="shrink-0 tabular-nums text-mist">
                    {mm}:{ss}
                  </span>
                )}
              </div>
              <div className={`mt-0.5 text-xs ${armed ? "font-semibold text-danger" : "text-fog"}`}>
                {armed
                  ? "Release to cancel"
                  : locked
                    ? "Recording locked — review the preview, then send or discard"
                    : live
                      ? "Release to send · slide up to lock, left to cancel"
                      : state === "starting"
                        ? "Hold on…"
                        : ""}
              </div>
            </>
          )}
        </div>

        {/* Lock: hands-free recording. Reachable with a second finger while
            the first holds the mic, or via the composer's slide-up gesture. */}
        {live && !locked && (
          <button
            onClick={() => onLock?.()}
            aria-label={t("Lock recording (hands free)")}
            title={t("Lock recording")}
            className="flex h-9 w-9 shrink-0 items-center justify-center rounded-full text-mist mc-press hover:bg-hover-2 hover:text-ink"
          >
            <LockGlyph />
          </button>
        )}

        {live && isVideo && (
          <button
            onClick={flipCamera}
            disabled={flipping}
            aria-label={t("Switch camera")}
            className="flex h-9 w-9 shrink-0 items-center justify-center rounded-full text-mist mc-press hover:bg-hover-2 hover:text-ink disabled:opacity-50"
          >
            {flipping ? <FlipSpinner /> : <FlipGlyph />}
          </button>
        )}

        {state === "error" ? (
          <button
            onClick={onCancel}
            aria-label={t("Dismiss recording error")}
            className="flex h-9 items-center rounded-full bg-accent px-3 text-sm font-semibold text-white transition-transform hover:scale-105 active:scale-95"
          >
            OK
          </button>
        ) : locked ? (
          <>
            {/* Hands-free controls replace the gesture: a big send and a
                discard, like Telegram's locked recorder. */}
            <button
              onClick={() => {
                if (sentRef.current || disposedRef.current) return;
                const recorder = recorderRef.current;
                if (!recorder || recorder.state === "inactive") return;
                try {
                  recorder.stop(); // onstop → finalize → onSend
                } catch {
                  onCancel();
                }
              }}
              aria-label={t("Send recording")}
              className="flex h-11 w-11 shrink-0 items-center justify-center rounded-full bg-accent text-white mc-press hover:scale-105 glow-accent"
            >
              <SendGlyph />
            </button>
            <button
              onClick={() => {
                if (recorderRef.current?.state === "recording") {
                  // Button press is an explicit cancel: it must never race with
                  // a lingering pointer-lift handler (which would send).
                  sentRef.current = true;
                  try {
                    recorderRef.current.stop();
                  } catch {
                    /* ignore */
                  }
                }
                onCancel();
              }}
              aria-label={t("Discard recording")}
              className="flex h-11 w-11 shrink-0 items-center justify-center rounded-full bg-danger/15 text-danger mc-press hover:bg-danger/25"
            >
              <TrashGlyph />
            </button>
          </>
        ) : (
          <button
            onClick={() => {
              if (recorderRef.current?.state === "recording") {
                // Button press is an explicit cancel: it must never race with
                // the pointer-lift handler in the composer (which would send).
                sentRef.current = true;
                try {
                  recorderRef.current.stop();
                } catch {
                  /* ignore */
                }
              }
              onCancel();
            }}
            aria-label={t("Cancel recording")}
            className={`flex h-9 w-9 shrink-0 items-center justify-center rounded-full mc-press ${
              armed ? "bg-danger text-white" : "text-mist hover:bg-hover-2 hover:text-ink"
            }`}
          >
            <CloseGlyph />
          </button>
        )}
      </div>
    );
  }
);

type RecorderBarProps = {
  mode: RecordingMode;
  /** Acquired in the click handler (see recordingConstraints). Optional. */
  initialStream?: MediaStream | null;
  onCancel: () => void;
  onSend: (blob: Blob, durationMs: number) => void;
  /** Hands-free mode engaged: the composer's gesture is detached. */
  onLock?: () => void;
  /** Whether recording is currently locked (hands free). */
  locked?: boolean;
  /** The composer's drag-left arm state: release will cancel, not send. */
  cancelArmed?: boolean;
};

function MicGlyph() {
  return (
    <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round">
      <path d="M12 2a3 3 0 0 0-3 3v7a3 3 0 0 0 6 0V5a3 3 0 0 0-3-3Z" />
      <path d="M19 10v2a7 7 0 0 1-14 0v-2" />
      <line x1="12" y1="19" x2="12" y2="22" />
    </svg>
  );
}
function LockGlyph() {
  return (
    <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.9" strokeLinecap="round" strokeLinejoin="round">
      <rect x="5" y="11" width="14" height="10" rx="2" />
      <path d="M8 11V7a4 4 0 0 1 8 0v4" />
    </svg>
  );
}
function SendGlyph() {
  return (
    <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
      <path d="m22 2-11 11" />
      <path d="M22 2 15 22l-4-9-9-4 20-7Z" />
    </svg>
  );
}
function TrashGlyph() {
  return (
    <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.9" strokeLinecap="round" strokeLinejoin="round">
      <path d="M3 6h18" />
      <path d="M19 6v14a2 2 0 0 1-2 2H7a2 2 0 0 1-2-2V6" />
      <path d="M8 6V4a2 2 0 0 1 2-2h4a2 2 0 0 1 2 2v2" />
    </svg>
  );
}
function VideoGlyph() {
  return (
    <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round">
      <path d="m22 8-6 4 6 4V8Z" />
      <rect x="2" y="6" width="14" height="12" rx="2" />
    </svg>
  );
}
function FlipGlyph() {
  return (
    <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.9" strokeLinecap="round" strokeLinejoin="round">
      <path d="M20 7h-9a5 5 0 0 0 0 10h1" />
      <path d="M17 4l3 3-3 3" />
      <path d="M4 17h9a5 5 0 0 0 0-10h-1" />
      <path d="M7 20l-3-3 3-3" />
    </svg>
  );
}
function FlipSpinner() {
  return (
    <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" className="animate-spin">
      <path d="M21 12a9 9 0 1 1-6.2-8.56" />
    </svg>
  );
}
function CloseGlyph() {
  return (
    <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round"><path d="M18 6 6 18M6 6l12 12" /></svg>
  );
}
