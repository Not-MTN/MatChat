/** Playback-start races with controlled media promises (not an acoustic test). */
import assert from "node:assert/strict";
import { JSDOM } from "jsdom";

async function main() {
  const dom = new JSDOM("<!doctype html>", { url: "http://localhost/" });
  Object.assign(globalThis, { window: dom.window, document: dom.window.document, localStorage: dom.window.localStorage });
  Object.defineProperty(globalThis, "navigator", { value: dom.window.navigator, configurable: true });
  let resolveProbe!: () => void;
  let resolveResume!: () => void;
  class TestAudio extends EventTarget {
    static all: TestAudio[] = [];
    src = ""; preload = ""; volume = 1; muted = false; currentTime = 0; duration = 10;
    paused = true; ended = false; readyState = 4; buffered = { length: 0 }; error = null;
    calls = 0; delayNext = false;
    constructor() { super(); TestAudio.all.push(this); }
    setAttribute() {} removeAttribute() { this.src = ""; } load() {}
    play() {
      this.calls++;
      if (!this.src) return new Promise<void>((resolve) => { resolveProbe = resolve; });
      this.paused = false;
      if (this.delayNext) { this.delayNext = false; return new Promise<void>((resolve) => { resolveResume = resolve; }); }
      this.dispatchEvent(new Event("playing"));
      return Promise.resolve();
    }
    pause() { this.paused = true; this.dispatchEvent(new Event("pause")); }
  }
  Object.assign(globalThis, { Audio: TestAudio });
  const player = await import("../lib/player");
  const track = { provider: "matchat" as const, trackId: "one", title: "One", artist: "Artist", sourceUrl: "/one.mp3" };
  player.unlockAudio();
  const el = TestAudio.all[0];
  assert(el.muted);
  const started = player.play(track, 0, "library");
  assert.equal(el.calls, 2, "uncached audio starts in the same gesture, before awaiting cache IO");
  assert.equal(el.muted, false, "real playback must not inherit the muted probe");
  await started;
  resolveProbe(); await Promise.resolve();
  assert.equal(el.paused, false, "a late unlock completion must not pause the real song");
  assert.equal(player.getPlayerState().status, "playing");
  player.pause();
  const beforeProbe = el.calls;
  player.unlockAudio();
  assert.equal(el.calls, beforeProbe, "unlock must not secretly play a paused track");
  el.delayNext = true;
  const resuming = player.resume();
  player.pause();
  resolveResume(); await resuming;
  assert.equal(player.getPlayerState().status, "paused", "a late resume promise cannot undo pause");
  await player.play({ ...track, trackId: "two", sourceUrl: "/api/music/files/test.mp3" });
  const beforeSwitch = el.calls;
  el.dispatchEvent(new Event("waiting"));
  el.dispatchEvent(new Event("stalled"));
  await Promise.resolve();
  assert(el.calls > beforeSwitch && !el.paused, "an adaptive switch during buffering must continue playback");
  player.stop(); dom.window.close();
  console.log("Player immediate start, unlock race and late resume cancellation checks passed.");
}
main().catch((error) => { console.error(error); process.exitCode = 1; });
