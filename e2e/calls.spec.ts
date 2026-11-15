import { expect, test } from "@playwright/test";
import { STATE, listChats } from "./helpers";

test.use({ storageState: STATE.demo });

// Signalling is driven through the same authenticated endpoints as a real call;
// no microphone or WebRTC media is claimed by this test.
test("an incoming call rings without SSE and stops when the caller cancels", async ({ page, browser }) => {
  const peerContext = await browser.newContext({ storageState: STATE.peer });
  const receiver = await peerContext.newPage();
  let chatId: string | undefined;
  try {
    await receiver.route("**/api/events*", (route) => route.abort());
    await page.goto("/");
    await receiver.goto("/");
    await expect(receiver.getByRole("button", { name: "Main menu" })).toBeVisible();
    const chat = (await listChats(page)).find((item) => item.type === "direct" && item.peer?.username === "mira");
    expect(chat).toBeTruthy();
    chatId = chat!.id;
    const peerId = chat!.peer!.id;
    const ring = async () => page.evaluate(async ({ id, peer }) => {
      const joined = await fetch(`/api/groups/${id}/voice`, { method: "POST", headers: { "Content-Type": "application/json" }, body: "{}" });
      if (!joined.ok) return joined.status;
      const response = await fetch(`/api/groups/${id}/voice/signals`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ recipientId: peer, kind: "ring", payload: { callerName: "Forged caller", withVideo: true } }) });
      return response.status;
    }, { id: chat!.id, peer: peerId });
    expect(await ring()).toBe(201);
    const incoming = receiver.locator("[data-incoming-call]");
    await expect(incoming).toBeVisible({ timeout: 15_000 });
    await expect(incoming).toContainText("Demo User");
    await expect(incoming).not.toContainText("Forged caller");
    await expect(incoming.getByRole("button", { name: "Accept audio" })).toBeVisible();
    await expect(incoming.getByRole("button", { name: "Accept with video" })).toBeVisible();
    await page.evaluate(async (id) => { await fetch(`/api/groups/${id}/voice`, { method: "DELETE" }); }, chat!.id);
    await expect(incoming).toBeHidden({ timeout: 15_000 });
  } finally {
    if (chatId) await page.evaluate(async (id) => { await fetch(`/api/groups/${id}/voice`, { method: "DELETE" }); }, chatId).catch(() => {});
    await peerContext.close();
  }
});

test("two browser sessions can place and answer an audio call", async ({ page, browser }) => {
  const peerContext = await browser.newContext({ storageState: STATE.peer });
  const receiver = await peerContext.newPage();
  // A synthetic oscillator stands in for a microphone. The receiving browser
  // analyses decoded remote audio; physical speaker output is not tested.
  const fakeMicrophone = () => {
    Object.defineProperty(navigator.mediaDevices, "getUserMedia", { configurable: true, value: async () => {
      const audio = new AudioContext();
      const source = audio.createOscillator();
      const destination = audio.createMediaStreamDestination();
      source.connect(destination);
      source.start();
      return destination.stream;
    } });
  };
  const captureRemote = () => {
    const descriptor = Object.getOwnPropertyDescriptor(HTMLMediaElement.prototype, "srcObject")!;
    Object.defineProperty(HTMLMediaElement.prototype, "srcObject", { ...descriptor,
      set(value) {
        if (this instanceof HTMLAudioElement && value instanceof MediaStream && value.getAudioTracks().length) {
          (window as Window & { receivedCallAudio?: MediaStream }).receivedCallAudio = value;
        }
        descriptor.set!.call(this, value);
      },
    });
  };
  await page.addInitScript(fakeMicrophone);
  await receiver.addInitScript(fakeMicrophone);
  await receiver.addInitScript(captureRemote);
  try {
    await page.goto("/");
    await receiver.goto("/");
    await expect(receiver.getByRole("button", { name: "Main menu" })).toBeVisible();
    const chat = (await listChats(page)).find((item) => item.type === "direct" && item.peer?.username === "mira");
    expect(chat).toBeTruthy();
    await page.goto(`/?chat=${chat!.id}`);
    const call = page.getByRole("button", { name: "Voice call" });
    await expect(call).toBeVisible({ timeout: 30_000 });
    await call.click();
    await page.getByRole("button", { name: "Join call" }).click();
    await expect(page.locator("[data-outgoing-call]")).toBeVisible({ timeout: 15_000 });
    const incoming = receiver.locator("[data-incoming-call]");
    await expect(incoming).toBeVisible({ timeout: 15_000 });
    await incoming.getByRole("button", { name: "Accept audio" }).click();
    await receiver.getByRole("button", { name: "Join call" }).click();
    await expect(incoming).toBeHidden({ timeout: 15_000 });
    await expect(page.locator("[data-outgoing-call]")).toBeHidden({ timeout: 15_000 });
    await expect(page.locator('[data-call-quality="good"]')).toBeVisible({ timeout: 25_000 });
    await expect.poll(() => receiver.evaluate(async () => {
      const stream = (window as Window & { receivedCallAudio?: MediaStream }).receivedCallAudio;
      if (!stream?.getAudioTracks().some((track) => track.readyState === "live")) return 0;
      const context = new AudioContext();
      try {
        await context.resume();
        const source = context.createMediaStreamSource(stream);
        const analyser = context.createAnalyser();
        source.connect(analyser);
        await new Promise((resolve) => setTimeout(resolve, 250));
        const samples = new Float32Array(analyser.fftSize);
        analyser.getFloatTimeDomainData(samples);
        return Math.max(...samples.map((n) => Math.abs(n)));
      } finally { await context.close(); }
    }), { timeout: 20_000 }).toBeGreaterThan(0.01);
  } finally {
    await peerContext.close();
  }
});

test("call preflight stops a device stream even when permission resolves after cancel", async ({ page }) => {
  await page.addInitScript(() => {
    const state = window as Window & { releaseMic?: () => void; preflightTrack?: MediaStreamTrack };
    Object.defineProperty(navigator.mediaDevices, "getUserMedia", { configurable: true, value: () => new Promise<MediaStream>((resolve) => {
      state.releaseMic = () => {
        const audio = new AudioContext();
        const source = audio.createOscillator(); const destination = audio.createMediaStreamDestination();
        source.connect(destination); source.start();
        state.preflightTrack = destination.stream.getAudioTracks()[0];
        resolve(destination.stream);
      };
    }) });
  });
  await page.goto("/");
  const chat = (await listChats(page)).find((item) => item.type === "direct" && item.peer?.username === "mira");
  expect(chat).toBeTruthy();
  await page.goto(`/?chat=${chat!.id}`);
  await page.getByRole("button", { name: "Voice call" }).click();
  const sheet = page.getByRole("dialog", { name: "Prepare for call" });
  await expect(sheet).toBeVisible();
  await sheet.getByRole("button", { name: "Check microphone and camera" }).click();
  await expect.poll(() => page.evaluate(() => typeof (window as Window & { releaseMic?: () => void }).releaseMic)).toBe("function");
  await sheet.getByRole("button", { name: "Cancel" }).click();
  await page.evaluate(() => (window as Window & { releaseMic?: () => void }).releaseMic?.());
  await expect.poll(() => page.evaluate(() => (window as Window & { preflightTrack?: MediaStreamTrack }).preflightTrack?.readyState)).toBe("ended");
});
