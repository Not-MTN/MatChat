import { expect, test } from "@playwright/test";
import { STATE } from "./helpers";

test.use({ storageState: STATE.demo });

test("first play starts the actual demo audio without a pause-resume", async ({ page }) => {
  await page.addInitScript(() => {
    const Original = window.Audio;
    const captured: HTMLAudioElement[] = [];
    (window as unknown as { capturedMusicAudio: HTMLAudioElement[] }).capturedMusicAudio = captured;
    window.Audio = function (src?: string) { const audio = new Original(src); captured.push(audio); return audio; } as unknown as typeof Audio;
  });
  await page.goto("/");
  await page.getByRole("button", { name: "Main menu" }).click();
  await page.getByRole("button", { name: /Music Browse, play, share/ }).click();
  await page.getByRole("button", { name: "Play featured" }).click();
  await expect.poll(() => page.evaluate(() => {
    const audio = (window as unknown as { capturedMusicAudio: HTMLAudioElement[] }).capturedMusicAudio[0];
    return audio && !audio.paused && !audio.muted && audio.currentTime > 0.15;
  }), { timeout: 15000 }).toBe(true);
  await expect(page.locator("[data-mini-player]").getByRole("button", { name: "Pause", exact: true })).toBeVisible();
  await page.locator("[data-mini-player]").getByRole("button", { name: "Close player" }).click();
  await expect(page.locator("[data-mini-player]")).toHaveCount(0);
});

test("catalog edits require curator capability and preserve media", async ({ page, browser }) => {
  await page.goto("/");
  const song = await page.evaluate(async () => (await (await fetch("/api/music/songs?limit=5")).json()).items[0]);
  expect(song).toBeTruthy();
  const body = { title: `${song.title} edited`, artist: song.artist, album: song.album, genre: song.genre, year: song.year };
  const peer = await browser.newContext({ storageState: STATE.peer });
  try {
    const other = await peer.newPage(); await other.goto("/");
    const status = await other.evaluate(async ({ id, body }) => (await fetch(`/api/music/songs/${id}`, { method: "PATCH", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) })).status, { id: song.id, body });
    expect(status).toBe(403);
    const result = await page.evaluate(async ({ id, body }) => {
      const r = await fetch(`/api/music/songs/${id}`, { method: "PATCH", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });
      return { status: r.status, json: await r.json() };
    }, { id: song.id, body });
    expect(result.status).toBe(200);
    expect(result.json.song.title).toBe(body.title);
    expect(result.json.song.audioUrl).toBe(song.audioUrl);
    const invalid = await page.evaluate(async ({ id, body }) => (await fetch(`/api/music/songs/${id}`, { method: "PATCH", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ ...body, audioUrl: "https://evil.invalid" }) })).status, { id: song.id, body });
    expect(invalid).toBe(400);
  } finally { await peer.close(); }
});

test.describe("phone", () => {
  test.use({ viewport: { width: 320, height: 800 }, isMobile: true, hasTouch: true });
  test("music search and compact controls fit the screen", async ({ page }) => {
  await page.goto("/");
  await page.getByRole("button", { name: "Main menu" }).click();
  await page.getByRole("button", { name: /Music Browse, play, share/ }).click();
  await page.getByRole("button", { name: /^Play / }).first().click();
  await page.getByRole("tab", { name: "Search" }).click();
  await expect(page.getByLabel("Sort songs")).toBeVisible();
  await page.getByLabel("Sort songs").selectOption("artist");
  await expect(page.getByLabel("Filter by genre")).toBeVisible();
  await expect(page.locator("[data-mini-player]").getByRole("button", { name: "Close player" })).toBeVisible();
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1)).toBe(true);
});
});

test("queue shows its current and upcoming songs and can reorder them", async ({ page }) => {
  await page.goto("/");
  await page.getByRole("button", { name: "Main menu" }).click();
  await page.getByRole("button", { name: /Music Browse, play, share/ }).click();
  await page.getByRole("tab", { name: "Library" }).click();
  await page.locator("[data-music-surface] [data-play-all]").first().click();
  await page.locator("[data-mini-player]").getByRole("button", { name: "Player options" }).click();
  await page.getByRole("menuitem", { name: /^Queue/ }).click();
  const queue = page.getByRole("dialog", { name: "Play queue" });
  await expect(queue.getByText("Current track", { exact: true })).toBeVisible();
  const move = queue.locator("[data-queue-move-down]").first();
  await expect(move).toBeEnabled();
  await move.click();
  await expect(queue.getByText("Earlier in queue", { exact: true })).toBeVisible();
});

test("playlist order controls persist an edit", async ({ page }) => {
  await page.goto("/");
  const fixture = await page.evaluate(async () => {
    const songs = (await (await fetch("/api/music/songs?limit=3")).json()).items;
    const response = await fetch("/api/music/playlists", { method: "POST", headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ title: `Music QA ${Date.now()}`, origin: "user", visibility: "private", songIds: songs.map((song: { id: string }) => song.id) }) });
    return { songs, status: response.status, data: await response.json() };
  });
  expect(fixture.status).toBe(201);
  await page.getByRole("button", { name: "Main menu" }).click();
  await page.getByRole("button", { name: /Music Browse, play, share/ }).click();
  await page.getByRole("tab", { name: "Library" }).click();
  await page.getByRole("button", { name: new RegExp(fixture.data.playlist.title) }).first().click();
  const playlist = page.locator("[data-playlist-sheet]");
  const firstTitle = fixture.songs[0].title;
  const [result] = await Promise.all([
    page.waitForResponse((response) => response.request().method() === "PUT" && new URL(response.url()).pathname.endsWith(`/playlists/${fixture.data.playlist.id}`)),
    playlist.getByRole("button", { name: `Move ${firstTitle} down in playlist` }).click(),
  ]);
  expect(result.ok()).toBeTruthy();
  const order = await page.evaluate(async (id) => (await (await fetch(`/api/music/playlists/${id}`)).json()).playlist.songs.map((song: { id: string }) => song.id), fixture.data.playlist.id);
  expect(order.slice(0, 2)).toEqual([fixture.songs[1].id, fixture.songs[0].id]);
  const stale = await page.evaluate(async ({ id, songId, neighborId }) => (await fetch(`/api/music/playlists/${id}`, { method: "PUT", headers: { "content-type": "application/json" }, body: JSON.stringify({ op: "move", songId, neighborId, direction: "down" }) })).status,
    { id: fixture.data.playlist.id, songId: fixture.songs[0].id, neighborId: fixture.songs[1].id });
  expect(stale).toBe(409);
});


test("offline downloads show size and can be removed", async ({ page }) => {
  await page.goto("/");
  await page.getByRole("button", { name: "Main menu" }).click();
  await page.getByRole("button", { name: /Music Browse, play, share/ }).click();
  await page.getByRole("button", { name: "Play featured" }).click();
  await page.getByRole("button", { name: "Open full player" }).click();
  const full = page.locator("[data-full-player]");
  await full.getByRole("button", { name: "More options" }).click();
  await full.getByRole("button", { name: "Offline Cache" }).click();
  await expect(full.getByRole("button", { name: "Cached Offline" })).toBeVisible({ timeout: 15000 });
  await full.getByRole("button", { name: "Close", exact: true }).click();
  await page.getByRole("tab", { name: "Library" }).click();
  await expect(page.getByRole("heading", { name: /Offline Downloads/ })).toBeVisible();
  const remove = page.getByRole("button", { name: /Remove .* from offline downloads/ });
  await remove.click();
  await expect(page.getByRole("heading", { name: /Offline Downloads/ })).toHaveCount(0);
});

test("catalog search requests server pages and resets the cursor on filters", async ({ page }) => {
  await page.goto("/");
  const sample = await page.evaluate(async () => (await (await fetch("/api/music/songs?limit=3")).json()).items);
  expect(sample.length).toBeGreaterThan(1);
  const requests: string[] = [];
  await page.route("**/api/music/songs?*", async (route) => {
    const url = new URL(route.request().url());
    if (url.searchParams.get("paged") !== "1") return route.continue();
    requests.push(url.search);
    const cursor = url.searchParams.get("cursor");
    await route.fulfill({ json: { items: [cursor ? sample[1] : sample[0]], nextCursor: cursor ? null : "next-page" } });
  });
  await page.getByRole("button", { name: "Main menu" }).click();
  await page.getByRole("button", { name: /Music Browse, play, share/ }).click();
  await page.getByRole("tab", { name: "Search" }).click();
  await page.getByRole("button", { name: "Load more" }).click();
  await expect.poll(() => requests.some((s) => new URLSearchParams(s).get("cursor") === "next-page")).toBe(true);
  await page.getByLabel("Sort songs").selectOption("artist");
  await page.getByLabel("Filter by genre").fill("rare genre");
  await expect.poll(() => requests.some((s) => {
    const p = new URLSearchParams(s);
    return p.get("sort") === "artist" && p.get("genre") === "rare genre" && !p.has("cursor");
  })).toBe(true);
});

test("an evicted download is removed when playback falls back to the network", async ({ page }) => {
  await page.goto("/");
  await page.getByRole("button", { name: "Main menu" }).click();
  await page.getByRole("button", { name: /Music Browse, play, share/ }).click();
  await page.getByRole("button", { name: "Play featured" }).click();
  await page.getByRole("button", { name: "Open full player" }).click();
  const full = page.locator("[data-full-player]");
  await full.getByRole("button", { name: "More options" }).click();
  await full.getByRole("button", { name: "Offline Cache" }).click();
  await expect(full.getByRole("button", { name: "Cached Offline" })).toBeVisible({ timeout: 15000 });
  await full.getByRole("button", { name: "Close", exact: true }).click();
  await page.locator("[data-mini-player]").getByRole("button", { name: "Close player" }).click();
  await page.getByRole("tab", { name: "Library" }).click();
  const heading = page.getByRole("heading", { name: /Offline Downloads/ });
  await expect(heading).toBeVisible();
  await page.evaluate(() => caches.delete("matchat-music-offline-v1"));
  await heading.locator("../..").locator("li button").first().click();
  await expect(heading).toHaveCount(0);
  await expect(page.locator("div[data-mini-player]").getByRole("button", { name: "Pause", exact: true })).toBeVisible();
});

test("library loads additional server-sorted pages", async ({ page }) => {
  await page.goto("/");
  const sample = await page.evaluate(async () => (await (await fetch("/api/music/songs?limit=3")).json()).items);
  expect(sample.length).toBeGreaterThan(1);
  const requests: string[] = [];
  await page.route("**/api/music/songs?*", async (route) => {
    const url = new URL(route.request().url());
    if (url.searchParams.get("paged") !== "1") return route.continue();
    requests.push(url.search);
    const cursor = url.searchParams.get("cursor");
    await route.fulfill({ json: { items: [cursor ? sample[1] : sample[0]], nextCursor: cursor ? null : "library-next" } });
  });
  await page.getByRole("button", { name: "Main menu" }).click();
  await page.getByRole("button", { name: /Music Browse, play, share/ }).click();
  await page.getByRole("tab", { name: "Library" }).click();
  await expect(page.getByRole("button", { name: "Load more songs" })).toBeVisible();
  await expect(page.getByText("Albums and play queues include loaded songs only.")).toBeVisible();
  await page.getByRole("button", { name: "Load more songs" }).click();
  await expect.poll(() => requests.some((s) => new URLSearchParams(s).get("cursor") === "library-next")).toBe(true);
  await expect(page.getByRole("button", { name: "Load more songs" })).toHaveCount(0);
  await expect(page.getByRole("button", { name: `Play ${sample[1].title}` }).first()).toBeVisible();
});
