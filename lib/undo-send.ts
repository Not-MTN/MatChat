"use client";
/**
 * Undo send: hold a composer send for a moment before it leaves the device.
 *
 * The whole feature is a delay, and the delay is deliberately the only thing it
 * touches. There is no "unsend" endpoint and there must not be one: a message
 * that other members have already been told about cannot be taken back by a
 * client-side wish, so the honest version of "undo" is "it has not gone yet".
 *
 * Three rules make that defensible rather than cute:
 *
 *   • Nothing is written to the shared caches while a send is held. The normal
 *     optimistic row is created by `useSendMessage` when the send actually
 *     dispatches, so a cancelled send leaves no row for someone else's poll,
 *     export, search or notification to find. The composer bar is local state.
 *   • A held send is never dropped. Pressing send twice dispatches the first one
 *     immediately instead of replacing it; the tab closing flushes it over a
 *     `keepalive` request; the chat unmounting dispatches it normally. A feature
 *     whose failure mode is "your message quietly vanished" is worse than no
 *     feature, which is why the flush paths outrank the countdown.
 *   • The idempotency key was already on the send, so the awkward race — a
 *     `pagehide` flush in flight while the timer also fired — is answered by the
 *     server returning the message that exists rather than storing a second one.
 *
 * Retries are excluded (see `noUndo`): a failed bubble being sent again is not a
 * new thought to reconsider, it is the same thought that has already failed once.
 */
import { useCallback, useEffect, useRef, useState } from "react";

/** The only windows the settings UI offers, in seconds. */
export const UNDO_WINDOW_SECONDS = [0, 3, 5, 10] as const;
export type UndoWindowSeconds = (typeof UNDO_WINDOW_SECONDS)[number];

/**
 * Prefs are user-editable JSON on the way back from the server, so a value that
 * is not one of the offered windows is treated as "off". A typo must not become
 * a send that waits an hour, and it must not become an error the composer shows.
 */
export function clampUndoWindow(value: unknown): UndoWindowSeconds {
  const n = typeof value === "string" ? Number(value) : value;
  return (UNDO_WINDOW_SECONDS as readonly number[]).includes(n as number) ? (n as UndoWindowSeconds) : 0;
}

/** Milliseconds to hold a send for, from a stored preference. */
export function undoWindowMs(value: unknown): number {
  return clampUndoWindow(value) * 1000;
}

/** Whole seconds remaining, never negative, never a fractional flicker. */
export function secondsLeft(deadline: number, now: number): number {
  return Math.max(0, Math.ceil((deadline - now) / 1000));
}

/**
 * What the bar says about the send it is holding.
 *
 * A held photo must not be described as "Photo.jpg" — the filename is the least
 * useful thing about it — so media are named by kind, and text is the first line
 * because that is what the sender is checking they got right.
 */
const UNDO_LABEL_BY_TYPE: Record<string, string> = {
  photo: "Photo",
  video: "Video",
  voice: "Voice message",
  audio: "Audio",
  document: "File",
  sticker: "Sticker",
  gif: "GIF",
  animation: "GIF",
  location: "Location",
  poll: "Poll",
  music: "Music",
};

export const UNDO_LABEL_MAX = 64;

/** Fields worth describing; `SendMessageInput` narrowed to its object form fits. */
export function undoLabelFor(body: {
  content?: string | null;
  type?: string | null;
  attachments?: { type?: string | null }[] | null;
}): string {
  const text = (body.content ?? "").trim();
  if (text) {
    const line = text.split("\n", 1)[0].trim();
    return line.length > UNDO_LABEL_MAX ? `${line.slice(0, UNDO_LABEL_MAX - 1)}…` : line;
  }
  const kind = body.type ?? body.attachments?.[0]?.type ?? null;
  return (kind && UNDO_LABEL_BY_TYPE[kind]) || "Message";
}

/** A held send, as the bar and the flush paths need to see it. */
export interface HeldSend<T> {
  body: T;
  label: string;
  /** `Date.now()` at which the send is dispatched. */
  deadline: number;
}

/** What the undo window may be asked to hold: anything the caller can describe. */
export interface UndoGateOptions<T> {
  /** Milliseconds to hold for, read at the moment of the send (0 disables it). */
  windowMs: () => number;
  /** Do the real send. */
  dispatch: (body: T) => void;
  /** Do the real send in a way that survives the page unloading. */
  flush?: (body: T) => void;
  /** Give the text back to whoever was typing it. */
  onUndo?: (body: T) => void;
  /** One-line description for the bar. */
  label?: (body: T) => string;
  /** Opt a path out (a retry of a failed send is not a new thought). */
  skip?: (body: T) => boolean;
}

export interface UndoGate<T> {
  /** `mutate`-shaped entry point: holds the send, or dispatches it when there is no window. */
  arm: (body: T) => void;
  held: HeldSend<T> | null;
  secondsLeft: number;
  /** Cancel: the send never happens. */
  undo: () => void;
  /** Send it now, skipping the rest of the window. */
  sendNow: () => void;
}

/**
 * The timer, the countdown, and the paths that refuse to lose a message.
 *
 * `dispatch` is what a real send looks like (the mutation); `flush` is the same
 * send over a transport that survives an unload, which the caller owns because
 * only it knows the endpoint and the payload. `windowMs` is a getter rather than
 * a number so a settings change applies to the next send without any of this
 * hook subscribing to prefs, and so a server-rendered pass never reads storage.
 */
export function useUndoGate<T>(opts: UndoGateOptions<T>): UndoGate<T> {
  const { windowMs, dispatch, flush, onUndo, label, skip } = opts;
  const [held, setHeld] = useState<HeldSend<T> | null>(null);
  const [now, setNow] = useState(0);

  // Handlers read the held send through a ref: the timer callback and the unload
  // listener must see what is in state without being re-subscribed on every tick.
  const heldRef = useRef<HeldSend<T> | null>(null);
  const dispatchRef = useRef(dispatch);
  const flushRef = useRef(flush);
  const onUndoRef = useRef(onUndo);
  const labelRef = useRef(label);
  const skipRef = useRef(skip);
  const timerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const tickRef = useRef<ReturnType<typeof setInterval> | null>(null);
  useEffect(() => {
    dispatchRef.current = dispatch;
    flushRef.current = flush;
    onUndoRef.current = onUndo;
    labelRef.current = label;
    skipRef.current = skip;
  });

  const stop = useCallback(() => {
    if (timerRef.current !== null) clearTimeout(timerRef.current);
    if (tickRef.current !== null) clearInterval(tickRef.current);
    timerRef.current = null;
    tickRef.current = null;
  }, []);

  const arm = useCallback(
    (body: T) => {
      const previous = heldRef.current;
      stop();
      heldRef.current = null;
      // Second Enter press within the window: the first message goes now. Silently
      // replacing it would drop a send the user is already convinced they made.
      if (previous) dispatchRef.current(previous.body);

      const ms = windowMs();
      if (ms <= 0 || skipRef.current?.(body)) {
        setHeld(null);
        dispatchRef.current(body);
        return;
      }
      const next: HeldSend<T> = {
        body,
        label: labelRef.current ? labelRef.current(body) : "Message",
        deadline: Date.now() + ms,
      };
      heldRef.current = next;
      setHeld(next);
      setNow(Date.now());
      timerRef.current = setTimeout(() => {
        const due = heldRef.current;
        heldRef.current = null;
        setHeld(null);
        if (due) dispatchRef.current(due.body);
      }, ms);
      // The countdown is display-only: the send fires from its own timeout, so a
      // slow tick can never change WHEN a message goes out, only what the bar says.
      tickRef.current = setInterval(() => setNow(Date.now()), 200);
    },
    [stop, windowMs]
  );

  const undo = useCallback(() => {
    const current = heldRef.current;
    stop();
    heldRef.current = null;
    setHeld(null);
    if (current) onUndoRef.current?.(current.body);
  }, [stop]);

  const sendNow = useCallback(() => {
    const current = heldRef.current;
    if (!current) return;
    stop();
    heldRef.current = null;
    setHeld(null);
    dispatchRef.current(current.body);
  }, [stop]);

  // Closing the tab is not an undo. `pagehide` is the last event whose request can
  // still leave, and only `keepalive` lets it finish after the document is gone —
  // so the held send goes out over that path instead of the mutation.
  useEffect(() => {
    if (!held || typeof window === "undefined") return;
    const onHide = () => {
      const current = heldRef.current;
      if (!current) return;
      stop();
      heldRef.current = null;
      setHeld(null);
      if (flushRef.current) flushRef.current(current.body);
      else dispatchRef.current(current.body);
    };
    window.addEventListener("pagehide", onHide);
    return () => window.removeEventListener("pagehide", onHide);
  }, [held, stop]);

  // Leaving the chat (a different conversation, a route change) also sends rather
  // than discards: the bar is gone, so there is nothing left to undo.
  useEffect(
    () => () => {
      stop();
      const current = heldRef.current;
      heldRef.current = null;
      if (current) dispatchRef.current(current.body);
    },
    [stop]
  );

  // `now` is state, updated on arm and by the tick, because reading the clock
  // during render is exactly the kind of impurity the compiler flags: two renders
  // of one held send must agree on what the bar says.
  return { arm, held, secondsLeft: held ? secondsLeft(held.deadline, now) : 0, undo, sendNow };
}
