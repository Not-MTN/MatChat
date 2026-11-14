"use client";

/**
 * Sound design — the smallest possible voice for the four moments that have one.
 *
 * ── WHY SYNTHESISED, NOT FILES ──────────────────────────────────────────────
 * Every shipped chat app's notification sound is a licensed asset, and every one
 * of them is a network request on first play. Four short tones through a Web
 * Audio oscillator cost nothing, ship in the bundle that already exists, and can
 * be tuned by editing a frequency instead of replacing a WAV. The alternative —
 * a folder of MP3s — also means four more things to cache-bust, four more
 * licensing notes, and a decode step before the first sound anyone hears.
 *
 * ── WHY IT IS OFF, AND WHY IT IS ONE SWITCH ─────────────────────────────────
 * A chat that makes noise unprompted is the fastest way to be muted forever. The
 * preference defaults to off, one toggle turns all of it on, and nothing here
 * plays on a keystroke — only on send, receive, open and error, which is the
 * whole vocabulary.
 *
 * ── WHY IT CANNOT THROW, AND WHY IT CANNOT BLOCK ────────────────────────────
 * An AudioContext is created lazily on the first play, which means it is created
 * inside a user gesture (browsers suspend contexts created outside one) — and if
 * it is still suspended, `resume()` is fire-and-forget. A missing sound is never
 * worth failing a send over, so every path swallows its own errors.
 */

type SoundName = "send" | "receive" | "open" | "error";

/**
 * One tone per event, in Hertz and milliseconds. The shapes are deliberately
 * two-note: a single sine is a beep, and a beep is a smoke alarm.
 */
const VOICES: Record<SoundName, { notes: [number, number][]; gain: number }> = {
  // Outgoing: rising, quiet, ends high — "it left".
  send: { notes: [[660, 55], [880, 70]], gain: 0.05 },
  // Incoming: falling, softer still — it should be noticeable, not startling.
  receive: { notes: [[740, 60], [560, 80]], gain: 0.045 },
  // Opening a chat: one short tick, barely there.
  open: { notes: [[520, 40]], gain: 0.03 },
  // Failure: a short downward pair, the only one allowed to be obviously sad.
  error: { notes: [[420, 70], [300, 110]], gain: 0.06 },
};

let enabled = false;
let ctx: AudioContext | null = null;

/** Called by the prefs provider whenever the preference changes. */
export function setSoundsEnabled(next: boolean): void {
  enabled = next;
  // Turning it off also closes the context: an idle AudioContext keeps a
  // hardware output stream open, which is visible to the OS as "this tab is
  // playing audio" and drains a phone battery for nothing.
  if (!next) {
    void ctx?.close().catch(() => {});
    ctx = null;
  }
}

function context(): AudioContext | null {
  if (ctx) return ctx;
  if (typeof window === "undefined") return null;
  const Ctor =
    window.AudioContext ||
    (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
  if (!Ctor) return null;
  try {
    ctx = new Ctor();
  } catch {
    return null;
  }
  return ctx;
}

/** Play one named sound. Silent, and harmless, when it is not wanted. */
export function playSound(name: SoundName): void {
  if (!enabled) return;
  const audio = context();
  if (!audio) return;
  if (audio.state === "suspended") void audio.resume().catch(() => {});
  const voice = VOICES[name];
  const now = audio.currentTime;
  let at = now;
  for (const [frequency, ms] of voice.notes) {
    const osc = audio.createOscillator();
    const gain = audio.createGain();
    const seconds = ms / 1000;
    osc.type = "sine";
    osc.frequency.setValueAtTime(frequency, at);
    // A short attack avoids the click a hard start makes, and the release is
    // most of the note — a tone that stops dead sounds like a glitch.
    gain.gain.setValueAtTime(0.0001, at);
    gain.gain.exponentialRampToValueAtTime(voice.gain, at + 0.01);
    gain.gain.exponentialRampToValueAtTime(0.0001, at + seconds);
    osc.connect(gain).connect(audio.destination);
    osc.start(at);
    osc.stop(at + seconds + 0.02);
    at += seconds;
  }
}

export const sounds = {
  send: () => playSound("send"),
  receive: () => playSound("receive"),
  open: () => playSound("open"),
  error: () => playSound("error"),
} as const;
