import { expect, test } from "@playwright/test";
import { STATE, listChats, openChat } from "./helpers";

test.use({ storageState: STATE.demo });

test("one chat can opt into host-led listening and leave", async ({ page, browser }) => {
  const peer = await browser.newContext({ storageState: STATE.peer });
  const listener = await peer.newPage();
  try {
    // Exercise the recent-history fallback when recommendations are unavailable.
    await page.route("**/api/music/recommend*", (route) => route.fulfill({ status: 503, json: { error: "Unavailable" } }));
    await page.goto("/"); await listener.goto("/");
    const chats = await listChats(page);
    const direct = chats.find((chat) => chat.type === "direct" && chat.peer?.username === "mira");
    expect(direct).toBeTruthy();
    await openChat(listener, direct!.id);
    const peerChats = await listChats(listener);
    const privateChat = chats.find((chat) => !peerChats.some((peerChat) => peerChat.id === chat.id));
    expect(privateChat).toBeTruthy();
    const forbidden = await listener.evaluate(async ({ chatId, hostId }) => (await fetch(`/api/music/listening?chatId=${chatId}&hostId=${hostId}`)).status, { chatId: privateChat!.id, hostId: direct!.peer!.id });
    expect(forbidden).toBe(403);
    const forged = await listener.evaluate(async (chatId) => (await fetch("/api/music/listening", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ chatId, track: { provider: "matchat", trackId: "00000000-0000-4000-8000-000000000001", sourceUrl: "https://evil.invalid/audio" }, positionMs: 0, playing: true }) })).status, direct!.id);
    expect(forged).toBe(400);
    await page.getByRole("button", { name: "Main menu" }).click();
    await page.getByRole("button", { name: /Music Browse, play, share/ }).click();
    await page.getByRole("button", { name: "Play featured" }).click();
    await page.getByRole("button", { name: "Open full player" }).click();
    await page.getByRole("button", { name: "Invite to listen" }).click();
    const picker = page.locator("[data-share-track-to-chat]");
    await picker.getByRole("button", { name: /Mira Patel/ }).click();
    const [sent] = await Promise.all([page.waitForResponse((r) => new URL(r.url()).pathname === "/api/messages" && r.request().method() === "POST"), picker.getByRole("button", { name: "Invite", exact: true }).click()]);
    expect(sent.status(), await sent.text()).toBe(201);
    await expect(page.getByText("Sharing live playback with a chat")).toBeVisible();
    const invitation = listener.getByRole("button", { name: "Join live listening" }).last();
    await expect(invitation).toBeVisible({ timeout: 15000 });
    await invitation.click();
    await expect(listener.getByText("Listening together", { exact: true })).toBeVisible({ timeout: 15000 });
    await expect(listener.getByRole("button", { name: "Open full player" })).toBeVisible();
    await listener.getByRole("button", { name: "Open full player" }).click();
    // Prove the real EventSource delivers the pause, not merely a heartbeat or
    // the follower's 15-second reconciliation poll.
    const hostId = await page.evaluate(async () => (await (await fetch("/api/me")).json()).id);
    await listener.evaluate(({ chatId, hostId }) => {
      const state = { ready: false, pauseEvent: false, eventId: "" };
      (window as unknown as { realtimeProbe: typeof state }).realtimeProbe = state;
      const source = new EventSource("/api/events");
      source.addEventListener("ready", () => { state.ready = true; });
      source.addEventListener("music", (event) => {
        const frame = JSON.parse(event.data);
        if (frame.chatId !== chatId) return;
        void fetch(`/api/music/listening?chatId=${chatId}&hostId=${hostId}`, { cache: "no-store" })
          .then((r) => r.json()).then((data) => {
            if (data.session?.playing === false) {
              state.pauseEvent = true;
              // Fast hints have no durable cursor and can inherit an older
              // EventSource lastEventId. Wait for the DB-backed frame below.
              if (!frame.transient && event.lastEventId) state.eventId = event.lastEventId;
            }
          });
      });
    }, { chatId: direct!.id, hostId });
    await listener.waitForFunction(() => (window as unknown as { realtimeProbe: { ready: boolean } }).realtimeProbe.ready, null, { timeout: 10000 });
    await page.locator("[data-full-player]").getByRole("button", { name: "Pause", exact: true }).click();
    await expect.poll(async () => listener.evaluate(async ({ chatId, hostId }) => {
      const r = await fetch(`/api/music/listening?chatId=${chatId}&hostId=${hostId}`);
      return (await r.json()).session?.playing;
    }, { chatId: direct!.id, hostId }), { timeout: 15000 }).toBe(false);
    await listener.waitForFunction(() => (window as unknown as { realtimeProbe: { pauseEvent: boolean } }).realtimeProbe.pauseEvent, null, { timeout: 6000 });
    await expect(listener.locator("[data-full-player]").getByRole("button", { name: "Play", exact: true })).toBeVisible({ timeout: 8000 });
    await listener.waitForFunction(() => Number((window as unknown as { realtimeProbe: { eventId: string } }).realtimeProbe.eventId) > 0, null, { timeout: 10000 });
    const resumeCursor = await listener.evaluate(() => (window as unknown as { realtimeProbe: { eventId: string } }).realtimeProbe.eventId);
    expect(Number(resumeCursor)).toBeGreaterThan(0);
    await page.locator("[data-full-player]").getByRole("button", { name: "Play", exact: true }).click();
    await expect.poll(async () => listener.evaluate(async ({ chatId, hostId }) => {
      const r = await fetch(`/api/music/listening?chatId=${chatId}&hostId=${hostId}`);
      return (await r.json()).session?.playing;
    }, { chatId: direct!.id, hostId }), { timeout: 10000 }).toBe(true);
    // Connect after the update and demand the missed music frame immediately;
    // the stream's ordinary DB poll does not run until 1.5 seconds later.
    const replay = await listener.evaluate(async (cursor) => new Promise<boolean>((resolve) => {
      const stream = new EventSource(`/api/events?after=${cursor}`);
      let timeout: ReturnType<typeof setTimeout>;
      stream.addEventListener("ready", () => { timeout = setTimeout(() => { stream.close(); resolve(false); }, 1200); });
      stream.addEventListener("music", () => { clearTimeout(timeout); stream.close(); resolve(true); });
      setTimeout(() => { stream.close(); resolve(false); }, 10000);
    }), resumeCursor);
    expect(replay).toBe(true);
    await listener.getByRole("button", { name: "Leave", exact: true }).click();
    await expect(listener.getByText("Listening together", { exact: true })).not.toBeVisible();
    await page.getByRole("button", { name: "Stop sharing" }).click();
    await expect(page.getByText("Sharing live playback with a chat")).not.toBeVisible();
    // Missing catalog IDs must not turn a forged history URL into playable media.
    const forgedHistory = await listener.evaluate(async () => {
      const trackId = "00000000-0000-4000-8000-000000000001";
      const saved = await fetch("/api/music/history", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ provider: "matchat", trackId, title: "Forged", artist: "Unknown", sourceUrl: "https://evil.invalid/audio" }) });
      const history = await (await fetch("/api/music/history")).json();
      return { status: saved.status, track: history.items.find((item: { trackId: string }) => item.trackId === trackId)?.track };
    });
    expect(forgedHistory.status).toBe(201);
    expect(forgedHistory.track).toBeTruthy();
    expect(forgedHistory.track.sourceUrl).toBeUndefined();
    expect(forgedHistory.track.previewUrl).toBeUndefined();
  } finally { await peer.close(); }
});

test("concurrent party actions preserve listeners, votes and reactions", async ({ page, browser }) => {
  const peer = await browser.newContext({ storageState: STATE.peer });
  const listener = await peer.newPage();
  try {
    await page.goto("/"); await listener.goto("/");
    const direct = (await listChats(page)).find((chat) => chat.type === "direct" && chat.peer?.username === "mira");
    expect(direct).toBeTruthy();
    const chatId = direct!.id;
    const hostId = await page.evaluate(async () => (await (await fetch("/api/me")).json()).id);
    const songs = await page.evaluate(async () => (await (await fetch("/api/music/songs?limit=5")).json()).items as { id: string }[]);
    expect(songs.length).toBeGreaterThanOrEqual(2);
    const start = await page.evaluate(async ({ chatId, songId }) => (await fetch("/api/music/listening", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ chatId, track: { provider: "matchat", trackId: songId }, positionMs: 0, playing: true }) })).status, { chatId, songId: songs[0].id });
    expect(start).toBe(200);
    const action = (p: typeof page, data: Record<string, unknown>) => p.evaluate(async (payload) => {
      const response = await fetch("/api/music/listening/party", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(payload) });
      return { status: response.status, body: await response.json() };
    }, { chatId, hostId, ...data });
    const first = await Promise.all([
      action(page, { action: "join" }), action(listener, { action: "join" }),
      action(page, { action: "enqueue", track: { provider: "matchat", trackId: songs[0].id } }),
      action(listener, { action: "enqueue", track: { provider: "matchat", trackId: songs[1].id } }),
      action(page, { action: "react", emoji: "🔥" }), action(listener, { action: "react", emoji: "💜" }),
    ]);
    expect(first.map((r) => r.status)).toEqual(Array(6).fill(200));
    const state = () => page.evaluate(async ({ chatId, hostId }) => (await (await fetch(`/api/music/listening?chatId=${chatId}&hostId=${hostId}`)).json()).session, { chatId, hostId });
    const initial = await state();
    expect(initial.listeners).toHaveLength(2);
    expect(initial.partyQueue).toHaveLength(2);
    expect(initial.reactions.map((r: { emoji: string }) => r.emoji).sort()).toEqual(["🔥", "💜"].sort());
    const item = initial.partyQueue.find((entry: { track: { trackId: string } }) => entry.track.trackId === songs[0].id);
    const votes = await Promise.all([action(listener, { action: "vote", itemId: item.id }), action(page, { action: "react", emoji: "⚡" })]);
    expect(votes.map((r) => r.status)).toEqual([200, 200]);
    const afterVotes = await state();
    expect(afterVotes.partyQueue.find((entry: { id: string }) => entry.id === item.id).votes).toHaveLength(2);
    expect(afterVotes.reactions).toHaveLength(3);
    expect((await action(listener, { action: "popNext" })).status).toBe(403);
    const pop = await action(page, { action: "popNext" });
    expect(pop.status).toBe(200);
    expect(pop.body.poppedTrack.trackId).toBe(songs[0].id);
    await page.evaluate(async (chatId) => { await fetch("/api/music/listening", { method: "DELETE", headers: { "content-type": "application/json" }, body: JSON.stringify({ chatId }) }); }, chatId);
    expect((await action(page, { action: "join" })).status).toBe(404);
  } finally { await peer.close(); }
});
