/** Deterministic two-element playback transition regression (not an acoustic/device test). */
import { JSDOM } from "jsdom";
import assert from "node:assert/strict";

async function main() {
  const dom = new JSDOM("<!doctype html><html><head></head><body></body></html>", { url: "http://localhost/" });
  Object.assign(globalThis, { window: dom.window, document: dom.window.document, localStorage: dom.window.localStorage });
  Object.defineProperty(globalThis, "navigator", { value: dom.window.navigator, configurable: true });
  class TestAudio extends EventTarget {
    static all: TestAudio[] = [];
    src = ""; preload = ""; volume = 1; muted = false; currentTime = 0; duration = 10;
    paused = true; ended = false; readyState = 4; buffered = { length: 0 }; error = null;
    constructor() { super(); TestAudio.all.push(this); }
    setAttribute() {} removeAttribute() { this.src = ""; } load() {}
    async play() { this.paused = false; this.dispatchEvent(new Event("playing")); }
    pause() { this.paused = true; this.dispatchEvent(new Event("pause")); }
  }
  Object.assign(globalThis, { Audio: TestAudio });
  const dsp = await import("../lib/audio-dsp");
  const player = await import("../lib/player");
  dsp.setCrossfadeSec(1);
  const track = (trackId: string) => ({ provider: "matchat" as const, trackId, title: trackId, artist: "Test", sourceUrl: `/tracks/${trackId}.mp3`, durationMs: 10000 });
  await player.playQueue([track("one"), track("two")], 0);
  const first = TestAudio.all[0];
  assert(first && !first.paused);
  first.currentTime = 9.4;
  first.dispatchEvent(new Event("timeupdate"));
  await new Promise((resolve) => setTimeout(resolve, 120));
  const second = TestAudio.all.find((el) => el !== first && !el.paused);
  assert(second, "incoming track starts while outgoing track is still playing");
  assert(!first.paused && first.volume < 1 && second.volume > 0, "both gain levels overlap");
  player.pause();
  assert(first.paused && second.paused, "pause stops both elements during a transition");
  player.stop();
  dsp.setCrossfadeSec(0);
  await player.playQueue([track("three"), track("four")], 0);
  const third = TestAudio.all.find((el) => !el.paused)!;
  await new Promise((resolve) => setTimeout(resolve, 2100));
  third.currentTime = 9.9;
  third.dispatchEvent(new Event("timeupdate"));
  await new Promise((resolve) => setTimeout(resolve, 80));
  assert(TestAudio.all.some((el) => el !== third && !el.paused), "a ready prefetched track begins at the gapless handoff");
  player.stop();
  dom.window.close();
  console.log("Player crossfade, cancellation and buffered handoff checks passed");
}
main().catch((error) => { console.error(error); process.exitCode = 1; });
