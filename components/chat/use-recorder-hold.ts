"use client";
import { useCallback, useRef, useState } from "react";
import { toastInfo } from "@/lib/ui-toast";
import type { MicDevice } from "@/lib/app-prefs";
import {
  type RecorderBarHandle,
  type RecordingMode,
  describeMediaError,
  recordingConstraints,
} from "./RecorderBar";

/**
 * The composer's press-and-hold recording gesture (voice ⇄ video messages).
 *
 * Extracted from ChatWindow so the window file stays a thin composition layer:
 * this hook owns every ref and state the gesture needs and exposes the handler
 * trio (holdStart/holdMove/holdEnd) plus the bar's wiring.
 *
 * The gesture vocabulary:
 *   • static hold ≥320ms  → the engine engages (permission prompt included)
 *   • quick tap           → toggles voice ⇄ video mode (never touches the mic)
 *   • slide LEFT          → arms cancel; release discards
 *   • slide UP            → arms lock;  release detaches the gesture and the
 *                          recording continues hands-free (Send/Trash move to
 *                          the bar; the lock can also be engaged from the
 *                          bar's own button with a second finger)
 *   • release (no arm)    → send; <600ms counts as an accidental blip → discard
 *
 * `deps.disabled` blocks new holds (an upload or staged files own the
 * composer); `deps.prepare()` runs the moment a real capture starts (blur the
 * keyboard, clear the draft); `deps.closeAll` closes popovers. `onFinalize`
 * receives the finished clip (mode + blob + duration) once the bar hands it
 * over — with the gesture state already reset, so the composer's handler is
 * purely the upload/send logic.
 */
export function useRecorderHold(
  deps: {
    /** Block new holds while the composer is otherwise busy. */
    disabled: boolean;
    /** Mic preference used for the capture constraints. */
    microphone: MicDevice;
    /** Runs right before capture actually starts (blur inputs, clear draft). */
    prepare: () => void;
    /** Close any open popovers when a hold starts. */
    closeAll: () => void;
  },
  onFinalize: (mode: RecordingMode, blob: Blob, durationMs: number) => void
) {
  /** Mic/camera stream acquired inside the user's gesture, handed to RecorderBar. */
  const initialMediaRef = useRef<MediaStream | null>(null);
  /** Imperative handle of the mounted RecorderBar (release/cancel on gesture end). */
  const recorderBarRef = useRef<RecorderBarHandle | null>(null);
  /** Pointer id of the hold that started the recording (only it may send). */
  const holdPointerRef = useRef<number | null>(null);
  /** Where the hold started, to measure the drag-to-cancel distance. */
  const holdStartRef = useRef<{ x: number; y: number; at: number } | null>(null);
  /** Timer that turns a static hold into an actual recording. */
  const holdTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  /** The 320ms hold elapsed and the engine is acquiring the stream. */
  const engageRef = useRef(false);
  /** Mirrors of the arm states for gesture handlers (state reads can be stale). */
  const cancelArmedRef = useRef(false);
  const lockArmedRef = useRef(false);

  const [cancelArmed, setCancelArmed] = useState(false);
  const [lockArmed, setLockArmed] = useState(false);
  /** Recording is locked: no pointer is held, but capture continues. */
  const [recorderLocked, setRecorderLocked] = useState(false);
  /** Which mode the composer's hold button records (voice ⇄ video message). */
  const [recordMode, setRecordMode] = useState<RecordingMode>("voice");
  const [recording, setRecording] = useState<RecordingMode | null>(null);
  /** Stream acquired in the gesture, handed to RecorderBar and kept for cleanup. */
  const [initialStream, setInitialStream] = useState<MediaStream | null>(null);
  /** Capture is in flight but the recorder bar has not mounted yet. */
  const [pendingMode, setPendingMode] = useState<RecordingMode | null>(null);

  /** Stop and release the stream captured in the gesture (if still held). */
  const releaseInitialMedia = useCallback(() => {
    const stream = initialMediaRef.current;
    if (stream) {
      stream.getTracks().forEach((t) => t.stop());
      initialMediaRef.current = null;
    }
    setInitialStream(null);
  }, []);

  const clearHold = useCallback(() => {
    if (holdTimerRef.current) {
      clearTimeout(holdTimerRef.current);
      holdTimerRef.current = null;
    }
    holdPointerRef.current = null;
    holdStartRef.current = null;
    cancelArmedRef.current = false;
    setCancelArmed(false);
    lockArmedRef.current = false;
    setLockArmed(false);
    engageRef.current = false;
    setPendingMode(null);
  }, []);

  /** The hold timer fired: actually start capture (permission prompt here). */
  const engageRecording = useCallback(
    async (pointerId: number, mode: RecordingMode) => {
      // A real capture is starting: drop the compose keyboard so the
      // mic/permission UI isn't squeezed by it.
      deps.prepare();
      setPendingMode(mode);
      try {
        if (typeof MediaRecorder === "undefined" || !navigator.mediaDevices?.getUserMedia) {
          toastInfo("Recording isn't supported in this browser");
          clearHold();
          return;
        }
        const stream = await navigator.mediaDevices.getUserMedia(
          recordingConstraints(mode, deps.microphone)
        );
        // Released or cancelled while the permission prompt was showing: the
        // gesture already decided, so never mount a recorder with nobody
        // holding it.
        if (holdPointerRef.current !== pointerId) {
          stream.getTracks().forEach((t) => t.stop());
          return;
        }
        if (initialMediaRef.current) releaseInitialMedia();
        initialMediaRef.current = stream;
        setInitialStream(stream);
        setRecording(mode);
        setPendingMode(null);
      } catch (err) {
        clearHold();
        setRecording(null);
        toastInfo("Can't start recording", { description: describeMediaError(err, mode) });
      }
    },
    // deps is a fresh object each render; the values it carries are the live
    // ones the gesture should see, and a stale closure here would keep an old
    // microphone preference forever.
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [deps.disabled, deps.microphone, deps.prepare, deps.closeAll, clearHold, releaseInitialMedia]
  );

  /**
   * pointerdown on the composer's record button: remember the pointer, then
   * arm a short hold timer. Only a STATIC hold (~320ms) becomes a recording —
   * a quick tap instead toggles voice ⇄ video mode, so a toggle never triggers
   * the permission prompt. The stream is acquired inside the gesture, which is
   * what iOS Safari requires for the mic/camera prompt.
   */
  const holdStart = useCallback(
    (e: React.PointerEvent<HTMLElement>) => {
      if (e.pointerType === "mouse" && e.button !== 0) return;
      if (recording || pendingMode || deps.disabled) return;
      deps.closeAll();
      const mode = recordMode;
      holdPointerRef.current = e.pointerId;
      holdStartRef.current = { x: e.clientX, y: e.clientY, at: Date.now() };
      cancelArmedRef.current = false;
      setCancelArmed(false);
      lockArmedRef.current = false;
      setLockArmed(false);
      engageRef.current = false;
      try {
        e.currentTarget.setPointerCapture(e.pointerId);
      } catch {
        /* pointer already gone */
      }
      if (holdTimerRef.current) clearTimeout(holdTimerRef.current);
      holdTimerRef.current = setTimeout(() => {
        if (holdPointerRef.current !== e.pointerId) return;
        engageRef.current = true;
        void engageRecording(e.pointerId, mode);
      }, 320);
    },
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [recording, pendingMode, deps.disabled, deps.closeAll, recordMode, engageRecording]
  );

  /** The held pointer moved: an upward drag arms LOCK, a leftward drag CANCEL. */
  const holdMove = useCallback((e: React.PointerEvent<HTMLElement>) => {
    if (holdPointerRef.current !== e.pointerId) return;
    const start = holdStartRef.current;
    if (!start) return;
    // Before the hold engages, movement means the user meant to scroll or
    // drag elsewhere: abandon the hold entirely.
    if (!engageRef.current) {
      const dx = e.clientX - start.x;
      const dy = e.clientY - start.y;
      if (Math.abs(dx) > 12 || Math.abs(dy) > 12) {
        if (holdTimerRef.current) clearTimeout(holdTimerRef.current);
        holdTimerRef.current = null;
        holdPointerRef.current = null;
        holdStartRef.current = null;
        // Hand the gesture back to the browser: with capture still held and
        // touch-action:none on the button, a scroll that starts here would be
        // frozen until the finger lifts.
        try {
          if (e.currentTarget.hasPointerCapture(e.pointerId)) {
            e.currentTarget.releasePointerCapture(e.pointerId);
          }
        } catch {
          /* pointer already gone */
        }
      }
      return;
    }
    // Engaged: sliding UP arms the lock (release → hands-free recording),
    // sliding LEFT arms the cancel. Up wins a diagonal drag, matching the
    // gesture hierarchy people already know from Telegram's composer.
    const dy = start.y - e.clientY; // upward = positive
    const dx = start.x - e.clientX; // leftward = positive
    const wantsLock = dy > 56;
    const wantsCancel = !wantsLock && dx > 56;
    if (wantsLock !== lockArmedRef.current) {
      lockArmedRef.current = wantsLock;
      setLockArmed(wantsLock);
    }
    if (wantsCancel !== cancelArmedRef.current) {
      cancelArmedRef.current = wantsCancel;
      setCancelArmed(wantsCancel);
    }
  }, []);

  /**
   * The held pointer lifted (or was stolen by the system). One decision:
   *   - never engaged            → it was a tap → toggle voice ⇄ video mode
   *   - lock-armed               → hands-free: recording continues, pointer detached
   *   - cancelled / armed        → discard everything
   *   - engaged but <600ms       → too short to be a real recording → discard
   *   - engaged and held longer  → send
   * Whichever path runs, the in-flight engine (if any) sees the nulled pointer
   * and stops its stream, so a decision made here can never be overruled by a
   * recorder that mounts a moment later — except LOCK, which deliberately
   * keeps the recorder alive without a gesture.
   */
  const holdEnd = useCallback(
    (e: React.PointerEvent<HTMLElement>) => {
      if (holdPointerRef.current !== e.pointerId) return;
      if (holdTimerRef.current) {
        clearTimeout(holdTimerRef.current);
        holdTimerRef.current = null;
      }
      const started = engageRef.current;
      const start = holdStartRef.current;
      const systemCancel = e.type === "pointercancel" || e.type === "lostpointercapture";
      const armed = cancelArmedRef.current;
      const lock = lockArmedRef.current;
      holdPointerRef.current = null;
      holdStartRef.current = null;
      cancelArmedRef.current = false;
      setCancelArmed(false);
      lockArmedRef.current = false;
      setLockArmed(false);
      engageRef.current = false;

      // A locked recording owns itself: a stale release (the lock was engaged
      // from the bar's button while this pointer was still down) must not send
      // or cancel anything.
      if (recorderLocked) return;

      if (lock) {
        // Slide-up (or the bar's lock button) → hands-free. The recording
        // keeps running with no pointer held; the recorder bar shows
        // Send/Trash and a bigger live preview. If the engine is still
        // starting, the flag simply mounts it straight into locked mode.
        setRecorderLocked(true);
        return;
      }
      if (systemCancel || armed) {
        // System stole the pointer (notification, browser gesture) or the
        // user dragged into the cancel zone: discard everything.
        if (recorderBarRef.current) recorderBarRef.current.cancel();
        else setPendingMode(null);
        return;
      }
      if (!started) {
        // A plain tap: toggle which mode the button records. Never touches
        // the microphone.
        setRecordMode((m) => (m === "voice" ? "video_message" : "voice"));
        return;
      }
      const heldMs = Date.now() - (start?.at ?? Date.now());
      if (heldMs < 600) {
        // Too short to be a deliberate recording (or the engine is still
        // starting): cancel rather than send a sub-second clip.
        if (recorderBarRef.current) recorderBarRef.current.cancel();
        else setPendingMode(null);
        return;
      }
      // A real hold: send whatever the recorder captured. If the bar has not
      // mounted yet (stream still being acquired) the engine remembers the
      // release and sends the instant it is live.
      if (recorderBarRef.current) recorderBarRef.current.release();
      else setPendingMode(null);
    },
    [recorderLocked]
  );

  /** Cancel from the bar (its × / Trash button, or a failed start). */
  const cancelRecording = useCallback(() => {
    clearHold();
    recorderBarRef.current = null;
    setRecorderLocked(false);
    setRecording(null);
    releaseInitialMedia();
  }, [clearHold, releaseInitialMedia]);

  /**
   * The bar finalized a clip: reset the gesture state (lock included) and hand
   * control back for the upload. `mode` comes from the bar's own props — the
   * caller has the live `recording` value in its render closure.
   */
  const finishRecording = useCallback(
    (mode: RecordingMode, blob: Blob, durationMs: number) => {
      clearHold();
      recorderBarRef.current = null;
      releaseInitialMedia();
      setRecorderLocked(false);
      setRecording(null);
      onFinalize(mode, blob, durationMs);
    },
    [clearHold, releaseInitialMedia, onFinalize]
  );

  /** The bar's lock button: detach any still-held gesture and go hands-free. */
  const lockFromBar = useCallback(() => {
    if (holdPointerRef.current !== null) {
      if (holdTimerRef.current) {
        clearTimeout(holdTimerRef.current);
        holdTimerRef.current = null;
      }
      holdPointerRef.current = null;
      holdStartRef.current = null;
      cancelArmedRef.current = false;
      setCancelArmed(false);
      lockArmedRef.current = false;
      setLockArmed(false);
      engageRef.current = false;
    }
    setRecorderLocked(true);
  }, []);

  return {
    /** Wire into <RecorderBar ref={…}>. */
    recorderBarRef,
    recordMode,
    setRecordMode,
    recording,
    pendingMode,
    initialStream,
    cancelArmed,
    lockArmed,
    recorderLocked,
    /** Gesture handlers for the mic button. */
    holdStart,
    holdMove,
    holdEnd,
    /** Lifecycle the composer calls. */
    cancelRecording,
    finishRecording,
    lockFromBar,
    releaseInitialMedia,
    clearHold,
  };
}
