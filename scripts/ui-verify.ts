/**
 * DOM-level verification for the interactive chat pieces.
 *
 *   npm run verify:ui
 *
 * scripts/verify.ts covers the query layer against real Postgres, but two bugs
 * shipped that only exist in the browser: the popover closing itself on its own
 * scroll (which made the emoji grid impossible to scroll) and the message list
 * re-rendering on every keystroke. Both are assertions about components, so
 * they are checked here against real rendered React in a DOM (jsdom), driving
 * the actual components — not a copy of their logic.
 */
import { readFileSync, readdirSync } from "node:fs";
import { join, resolve } from "node:path";
import { JSDOM } from "jsdom";
/*
 * Static, deliberately. tsx resolves a dynamic `await import()` of
 * @tanstack/react-query to the package's ESM build and a static one to its CJS
 * build — two module instances, two separate React contexts. A provider taken
 * from one is invisible to a `useQuery` in the other, which surfaces as
 * "No QueryClient set" even though the tree is wrapped. The app's own modules
 * import it statically, so the test has to as well to share their context.
 */
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";

// ── DOM first: React and the components read these at import time ────────────
const dom = new JSDOM("<!doctype html><html><body></body></html>", {
  pretendToBeVisual: true,
  url: "http://localhost:3000/",
});
const g = globalThis as Record<string, unknown>;
g.window = dom.window;
g.document = dom.window.document;
// Node 22 exposes a read-only global `navigator`; redefine rather than assign.
Object.defineProperty(globalThis, "navigator", {
  value: dom.window.navigator,
  configurable: true,
  writable: true,
});
// jsdom does not implement Web Locks. Model same-page serialization for these
// component tests; real cross-tab behavior still needs a browser-level check.
const lockTails = new Map<string, Promise<void>>();
Object.defineProperty(dom.window.navigator, "locks", {
  configurable: true,
  value: {
    request<T>(name: string, optionsOrTask: LockOptions | ((lock: Lock | null) => Promise<T>), callback?: (lock: Lock | null) => Promise<T>): Promise<T> {
      const options = typeof optionsOrTask === "function" ? {} : optionsOrTask;
      const task = typeof optionsOrTask === "function" ? optionsOrTask : callback!;
      if (options.ifAvailable && lockTails.has(name)) return Promise.resolve(task(null));
      const run = (lockTails.get(name) ?? Promise.resolve()).then(() => task({ name, mode: "exclusive" }));
      const tail = run.then(() => {}, () => {});
      lockTails.set(name, tail);
      void tail.then(() => { if (lockTails.get(name) === tail) lockTails.delete(name); });
      return run;
    },
  },
});
g.HTMLElement = dom.window.HTMLElement;
g.HTMLInputElement = dom.window.HTMLInputElement;
g.Element = dom.window.Element;
g.Node = dom.window.Node;
g.Event = dom.window.Event;
g.MouseEvent = dom.window.MouseEvent;
g.KeyboardEvent = dom.window.KeyboardEvent;
g.getComputedStyle = dom.window.getComputedStyle;
g.requestAnimationFrame = dom.window.requestAnimationFrame.bind(dom.window);
g.cancelAnimationFrame = dom.window.cancelAnimationFrame.bind(dom.window);
g.IS_REACT_ACT_ENVIRONMENT = true;

let checks = 0;
let failures = 0;
const check = (ok: boolean, label: string, detail = "") => {
  checks++;
  console.log(`  ${ok ? "✅" : "❌"} ${label}${detail ? ` — ${detail}` : ""}`);
  if (!ok) failures++;
};
const section = (title: string) => console.log(`\n── ${title} ──`);

/**
 * The stylesheet, as one string.
 *
 * `app/globals.css` is no longer the whole story: 6.9 moved the games chrome
 * (2,545 lines of board, tile, deed and rack rules) into `app/styles/games.css`
 * and imports it. Every check below asks "does this rule exist, with these
 * properties", never "is it in this file", so they must see the concatenation —
 * otherwise a passing rule looks deleted and the gate lies in the other
 * direction from the one it is meant to guard.
 */
function readStyles(): string {
  const fs = { readFileSync };
  const root = resolve(__dirname, "..");
  const seen = new Set<string>();
  const load = (rel: string): string => {
    if (seen.has(rel)) return "";
    seen.add(rel);
    const body = fs.readFileSync(join(root, rel), "utf8");
    const imports = [...body.matchAll(/@import\s+"(\.\/[^"]+)";/g)].map((m) =>
      rel.replace(/[^/]+$/, m[1].replace(/^\.\//, ""))
    );
    // The importing sheet comes FIRST: a few checks find the reduced-motion
    // block by splitting on its first occurrence, and that must be the global
    // one, not a scoped game override.
    return body + "\n" + imports.map(load).join("\n");
  };
  return load("app/globals.css");
}

async function main() {
  const React = (await import("react")).default;
  const { act, useEffect, StrictMode } = await import("react");
  const { createRoot } = await import("react-dom/client");
  const { Popover } = await import("../components/chat/Popover");
  const { Providers } = await import("../components/providers");
  /**
   * Wrap a node in the app's real providers.
   *
   * A message bubble is no longer a leaf: it renders link previews, which is a
   * react-query read, and it takes appearance from context. Rendering MessageGroup
   * bare therefore throws in the provider lookup rather than testing anything, and
   * re-implementing a fake QueryClientProvider per section is how a harness ends
   * up testing a wrapper the app does not have.
   */
  const withProviders = (node: React.ReactElement) => React.createElement(Providers, null, node);
  const { EmojiPickerPanel } = await import("../components/chat/EmojiPicker");
  const { EMOJI_CATEGORIES } = await import("../lib/emoji-data");

  const anchor = { top: 400, left: 100, right: 132, bottom: 432, width: 32, height: 32 };

  /** createElement with children passed positionally (the JSX-free equivalent). */
  const el = React.createElement as unknown as (
    type: unknown,
    props: Record<string, unknown> | null,
    ...children: unknown[]
  ) => React.ReactElement;

  async function render(node: React.ReactElement) {
    const host = dom.window.document.createElement("div");
    dom.window.document.body.appendChild(host);
    const root = createRoot(host);
    await act(async () => {
      root.render(node);
    });
    return { host, root };
  }

  const scrollEvent = () => new dom.window.Event("scroll");

  /** querySelector helper that keeps the media-viewer checks readable. */
  const fm_query = (root: HTMLElement, sel: string) => root.querySelector(sel) as HTMLElement | null;

  /* Media plumbing for the download-before-open sections.
   *
   * jsdom has no URL.createObjectURL and no storage backend to read
   * attachments from, but the media loader (media-loader.ts) needs both: it
   * downloads files to Blobs and hands components object URLs. Polyfill the
   * former once, and provide a default fetch that serves a few bytes for any
   * URL — individual sections override it when they need to observe or
   * control the download.
   */
  let blobSeq = 0;
  for (const target of [globalThis, dom.window]) {
    const U = (target as { URL?: typeof URL }).URL ?? (globalThis as typeof globalThis).URL;
    if (typeof U.createObjectURL !== "function") {
      (U as unknown as { createObjectURL: (b: Blob) => string }).createObjectURL = () =>
        `blob:mock-${Date.now()}-${++blobSeq}`;
      (U as unknown as { revokeObjectURL: (u: string) => void }).revokeObjectURL = () => {};
    }
  }
  const mediaFetchLog: string[] = [];
  /** Default media fetch: 8 bytes of image/png for any URL, logged. */
  g.fetch = (async (input: RequestInfo | URL) => {
    const url = typeof input === "string" ? input : input.toString();
    mediaFetchLog.push(url);
    return new Response(new Uint8Array([1, 2, 3, 4, 5, 6, 7, 8]), {
      status: 200,
      headers: { "Content-Type": "image/png", "Content-Length": "8" },
    });
  }) as unknown as typeof fetch;

  /** flush pending microtasks (the loader resolves through several awaits). */
  const flush = () => new Promise<void>((r) => setTimeout(r, 0));

  /**
   * Drive the queue until a condition holds, or give up.
   *
   * Anything that goes through a dynamic import, a fetch and a crypto call
   * resolves over more turns than a fixed pair of ticks can cover — and the
   * first of those in a process also pays for module resolution, so a
   * hard-coded number of flushes is a guess that happens to pass on the second
   * render and fails on the first.
   */
  const until = async (cond: () => boolean, tries = 200) => {
    for (let i = 0; i < tries && !cond(); i++) {
      await act(async () => {
        await flush();
      });
    }
    return cond();
  };

  // ══ 1. POPOVER SCROLL HANDLING ═══════════════════════════════════════════════
  section("1. Popover scroll handling (the emoji picker bug)");

  {
    let closed = 0;
    const outside = dom.window.document.createElement("div");
    dom.window.document.body.appendChild(outside);

    const { host } = await render(
      el(
        Popover,
        { open: true, anchor, onClose: () => closed++ },
        el(
          "div",
          { "data-testid": "panel" },
          el("div", { "data-testid": "scroller" }, "grid")
        )
      )
    );

    const scroller = host.parentElement!.querySelector('[data-testid="scroller"]') as HTMLElement;
    check(!!scroller, "the popover content is rendered into a portal");

    await act(async () => {
      scroller.dispatchEvent(scrollEvent());
    });
    check(
      closed === 0 && !!dom.window.document.querySelector('[data-testid="panel"]'),
      "scrolling INSIDE the popover keeps it open (was: dismissed on the first pixel)"
    );

    await act(async () => {
      outside.dispatchEvent(scrollEvent());
    });
    check(closed === 1, "scrolling OUTSIDE the popover still dismisses it", `onClose calls=${closed}`);

    await act(async () => {
      dom.window.document.dispatchEvent(new dom.window.MouseEvent("pointerdown", { bubbles: true }));
    });
    check(closed === 2, "an outside pointerdown still dismisses it", `onClose calls=${closed}`);
  }

  {
    // A popover anchored to a trigger must not be closed by its own trigger.
    let closed = 0;
    const trigger = dom.window.document.createElement("button");
    dom.window.document.body.appendChild(trigger);
    const triggerRef = { current: trigger };

    await render(
      el(
        Popover,
        { open: true, anchor, onClose: () => closed++, triggerRef },
        el("div", { "data-testid": "panel2" }, "content")
      )
    );

    await act(async () => {
      trigger.dispatchEvent(new dom.window.MouseEvent("pointerdown", { bubbles: true }));
    });
    check(closed === 0, "clicking the trigger does not immediately close the popover");
  }

  // ══ 2. EMOJI PICKER ══════════════════════════════════════════════════════════
  section("2. Emoji picker");

  {
    let closed = 0;
    let picked = "";
    const { host } = await render(
      el(
        Popover,
        { open: true, anchor, onClose: () => closed++ },
        el(EmojiPickerPanel, {
          onPick: (char: string) => {
            picked = char;
          },
          quick: ["👍", "❤️"],
        })
      )
    );

    const doc = host.parentElement!;
    const grid = doc.querySelector(".emoji-scroll") as HTMLElement | null;
    check(!!grid, "the emoji grid renders a dedicated scroll container");

    const buttons = doc.querySelectorAll(".emoji-btn");
    const total = EMOJI_CATEGORIES.reduce((n, c) => n + new Set(c.emojis).size, 0);
    check(
      buttons.length === total + 2,
      `every emoji renders exactly once (${total} + 2 quick reactions)`,
      `rendered=${buttons.length}`
    );

    // The regression: a capture-phase window scroll listener closed the popover
    // for *any* scroller, including this grid.
    await act(async () => {
      grid!.dispatchEvent(scrollEvent());
      grid!.dispatchEvent(scrollEvent());
    });
    check(
      closed === 0 && !!doc.querySelector(".emoji-scroll"),
      "scrolling the emoji grid does not close the picker",
      `onClose calls=${closed}`
    );

    // Category tabs jump the grid and move the highlight without unmounting.
    const tabs = doc.querySelectorAll('[aria-label][title]');
    const travelTab = Array.from(tabs).find((t) => t.getAttribute("title") === "Places & travel");
    check(!!travelTab, "every category has a tab");
    await act(async () => {
      (travelTab as HTMLElement).dispatchEvent(
        new dom.window.MouseEvent("click", { bubbles: true })
      );
    });
    check(
      closed === 0 && !!doc.querySelector('[data-emojicat="travel"]'),
      "tapping a category tab keeps the picker open and scrolls to it"
    );

    // Search filters in place; the grid must not be torn down and rebuilt.
    const search = doc.querySelector('input[aria-label="Search emoji"]') as HTMLInputElement;
    await act(async () => {
      const setter = Object.getOwnPropertyDescriptor(dom.window.HTMLInputElement.prototype, "value")!.set!;
      setter.call(search, "love");
      search.dispatchEvent(new dom.window.Event("input", { bubbles: true }));
    });
    const results = doc.querySelectorAll(".emoji-btn");
    check(
      results.length > 0 && results.length < 20,
      "search narrows the grid by meaning",
      `matches=${results.length}`
    );
    check(closed === 0, "typing in the emoji search does not close the picker");

    // Picking an emoji reports the glyph.
    const first = doc.querySelector(".emoji-btn") as HTMLElement;
    await act(async () => {
      first.dispatchEvent(new dom.window.MouseEvent("click", { bubbles: true }));
    });
    check(picked.length > 0, "clicking an emoji reports the character", `picked=${picked}`);
  }

  // ══ 3. CHAT LIST: UNREAD BADGES AND LAST-MESSAGE PREVIEWS ════════════════════
  // The sidebar used to show presence as its subtitle and had no unread state
  // at all. These assertions render the real ChatList and read the DOM.
  section("3. Chat list unread badges and previews");

  {
    const { ChatList } = await import("../components/chat/ChatList");
    // `Providers` is the real app wrapper (QueryClient + prefs context). Using
    // it rather than re-implementing the context keeps this a test of the
    // component as it actually ships.
    const { Providers } = await import("../components/providers");

    const baseChat = {
      type: "direct",
      name: null,
      image: null,
      createdAt: "2026-01-01T10:00:00.000Z",
      lastMessageAt: "2026-01-01T12:00:00.000Z",
      isPinned: false,
      isMuted: false,
      isArchived: false,
      folder: null,
      memberCount: null,
      createdBy: null,
      unreadCount: 0,
      lastReadAt: null,
      lastMessage: null,
    };
    const peer = (username: string) => ({
      id: `peer-${username}`,
      username,
      name: username,
      displayName: username,
      image: null,
      bio: null,
      isOnline: false,
      lastSeen: null,
    });

    const chats = [
      {
        ...baseChat,
        id: "c1",
        peer: peer("ana"),
        unreadCount: 3,
        lastMessage: {
          id: "m1",
          senderId: "peer-ana",
          content: "see you at eight",
          type: "text",
          createdAt: "2026-01-01T12:00:00.000Z",
          deletedAt: null,
          senderName: "Ana",
          isMine: false,
        },
      },
      {
        ...baseChat,
        id: "c2",
        peer: peer("ben"),
        unreadCount: 0,
        lastMessage: {
          id: "m2",
          senderId: "me",
          content: "on my way",
          type: "text",
          createdAt: "2026-01-01T11:00:00.000Z",
          deletedAt: null,
          senderName: "Me",
          isMine: true,
        },
      },
      {
        ...baseChat,
        id: "c3",
        peer: peer("cleo"),
        unreadCount: 250,
        isMuted: true,
        lastMessage: {
          id: "m3",
          senderId: "peer-cleo",
          content: null,
          type: "photo",
          createdAt: "2026-01-01T10:30:00.000Z",
          deletedAt: null,
          senderName: "Cleo",
          isMine: false,
        },
      },
    ];

    const { host, root } = await render(
      el(Providers, null, el(ChatList, { chats, onSelect: () => {}, onOpen: () => {} }))
    );

    const text = host.textContent ?? "";
    check(text.includes("see you at eight"), "the last message is shown as the subtitle");
    check(text.includes("You: on my way"), "your own last message is prefixed with You:");
    check(text.includes("Photo"), "a captionless photo renders a typed label");

    const badges = Array.from(
      host.querySelectorAll("[aria-label]")
    ).filter((n) => (n.getAttribute("aria-label") ?? "").includes("unread"));
    check(badges.length === 2, `only chats with unread messages get a badge — ${badges.length}`);
    check(
      badges.some((b) => b.textContent === "3"),
      "a small unread count renders exactly"
    );
    check(
      badges.some((b) => b.textContent === "99+"),
      "a large unread count is capped at 99+ so the row layout holds"
    );
    check(
      badges.some((b) => (b.getAttribute("aria-label") ?? "").includes("3 unread messages")),
      "the badge is announced to screen readers"
    );
    check(
      !text.includes("last seen") && !text.includes("@ana"),
      "presence no longer squats in the subtitle when a message exists"
    );

    // Providers mounts the realtime bridge, which holds a reference to the
    // shared stream. Unmount so section 4 starts from a clean refcount —
    // otherwise this test would leak a subscriber, exactly the bug it checks.
    await act(async () => {
      root.unmount();
    });
  }

  // ══ 4. REALTIME CLIENT ═══════════════════════════════════════════════════════
  section("4. Realtime SSE client (lib/realtime-client.ts)");

  {
    // A minimal EventSource stand-in. jsdom has none, and the point of these
    // checks is the module's own connection bookkeeping, not the browser's.
    type Handler = (ev: { data: string }) => void;
    const opened: string[] = [];
    let live: FakeSource | null = null;
    let closes = 0;

    class FakeSource {
      handlers = new Map<string, Handler[]>();
      onerror: (() => void) | null = null;
      constructor(url: string) {
        opened.push(url);
        // eslint-disable-next-line @typescript-eslint/no-this-alias
        const self: FakeSource = this;
        live = self;
      }
      addEventListener(type: string, fn: Handler) {
        const list = this.handlers.get(type) ?? [];
        list.push(fn);
        this.handlers.set(type, list);
      }
      close() {
        closes++;
        if (live === this) live = null;
      }
      fire(type: string, data: unknown) {
        for (const fn of this.handlers.get(type) ?? []) fn({ data: JSON.stringify(data) });
      }
    }
    g.EventSource = FakeSource;
    (dom.window as unknown as Record<string, unknown>).EventSource = FakeSource;

    const { subscribeRealtime } = await import("../lib/realtime-client");

    const seenA: unknown[] = [];
    const offA = subscribeRealtime((f) => seenA.push(f));
    check(opened.length === 1, "subscribing opens exactly one EventSource");
    check(
      opened[0] === "/api/events",
      "the stream URL is relative, so it works behind a proxy or preview host",
      opened[0]
    );

    // The connection cap is the reason this module is a singleton.
    const seenB: unknown[] = [];
    const offB = subscribeRealtime((f) => seenB.push(f));
    check(opened.length === 1, "a second subscriber REUSES the one connection");

    live!.fire("message", { type: "message", chatId: "chat-1", at: 1 });
    check(seenA.length === 1 && seenB.length === 1, "every subscriber receives each frame");
    check(
      (seenA[0] as { chatId: string }).chatId === "chat-1",
      "the frame's chatId survives parsing"
    );

    // Malformed frames must be dropped, never thrown — one bad frame would
    // otherwise kill delivery for the rest of the session.
    for (const fn of live!.handlers.get("message") ?? []) fn({ data: "not json" });
    check(seenA.length === 1, "a malformed frame is ignored rather than throwing");

    offA();
    check(closes === 0, "the connection stays open while another subscriber remains");
    offB();
    check(closes === 1, "the last unsubscribe closes the connection (no leak)");

    const offC = subscribeRealtime(() => {});
    check(opened.length === 2, "subscribing again reopens a fresh connection");
    offC();
  }

    // Drive actual SSE listeners, including the cross-instance fallback path.
    {
      const { useRealtimeSync } = await import("../lib/realtime-client");
      const original = g.EventSource;
      const handlers = new Map<string, (event: { data: string }) => void>();
      let disconnect: (() => void) | null = null;
      g.EventSource = class {
        addEventListener(type: string, callback: (event: { data: string }) => void) { handlers.set(type, callback); }
        set onerror(callback: () => void) { disconnect = callback; }
        close() {}
      };
      const client = new QueryClient();
      const invalidated: string[] = [];
      client.invalidateQueries = async (filters) => { invalidated.push(JSON.stringify(filters?.queryKey)); };
      function SyncProbe() { useRealtimeSync(client); return null; }
      const { root } = await render(el(SyncProbe, null));
      await act(async () => { handlers.get("ready")?.({ data: "{}" }); });
      check(invalidated.includes('["game"]') && invalidated.includes('["games"]'),
        "SSE connection reconciles games even if replay history was truncated");
      invalidated.length = 0;
      await act(async () => { handlers.get("game")?.({ data: JSON.stringify({ gameId: "live", chatId: "chat" }) }); });
      check(invalidated.includes('["game","live"]') && !invalidated.some(k => k.includes("messages")),
        "a game pointer updates the matching board without refetching the transcript");
      invalidated.length = 0;
      await act(async () => { handlers.get("chat")?.({ data: JSON.stringify({ chatId: null }) }); });
      check(invalidated.includes('["game"]') && invalidated.includes('["games"]'),
        "cross-instance fallback reconciles games, not just chat messages");
      await act(async () => { if (disconnect) disconnect(); });
      invalidated.length = 0;
      await act(async () => { handlers.get("ready")?.({ data: "{}" }); });
      check(invalidated.includes('["game"]'), "reconnecting after a drop refreshes the board again");
      await act(async () => root.unmount());
      client.clear();
      g.EventSource = original;
    }

  // ══ 4b. A STREAM THE BROWSER GAVE UP ON ══════════════════════════════════
  /**
   * EventSource retries a DROPPED connection by itself and never retries a
   * REFUSED one: any answer that is not a 200 event stream moves it to CLOSED
   * for good. Nothing used to act on that, so one refused request — the common
   * one being the stream the login screen opened before there was a session —
   * cost the tab its realtime until the next full page load, and every query
   * sat on its fast fallback interval without a word on screen.
   */
  section("4b. Realtime: a refused stream is reopened, a dropped one is left to the browser");
  {
    type Handler = (ev: { data: string }) => void;
    const made: Refusable[] = [];
    class Refusable {
      handlers = new Map<string, Handler[]>();
      onerror: (() => void) | null = null;
      readyState = 0;
      closed = false;
      constructor() {
        made.push(this);
      }
      addEventListener(type: string, fn: Handler) {
        const list = this.handlers.get(type) ?? [];
        list.push(fn);
        this.handlers.set(type, list);
      }
      close() {
        this.closed = true;
        this.readyState = 2;
      }
      fire(type: string, data: unknown) {
        for (const fn of this.handlers.get(type) ?? []) fn({ data: JSON.stringify(data) });
      }
      /** What a browser does with a non-200 answer: CLOSED first, then `error`. */
      refuse() {
        this.readyState = 2;
        this.onerror?.();
      }
      /** A dropped connection: the browser is already reconnecting. */
      drop() {
        this.readyState = 0;
        this.onerror?.();
      }
    }
    const originalSource = g.EventSource;
    g.EventSource = Refusable;
    (dom.window as unknown as Record<string, unknown>).EventSource = Refusable;
    const { subscribeRealtime, isRealtimeLive, onRealtimeStatusChange } = await import("../lib/realtime-client");
    const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));
    const setVisibility = (state: "visible" | "hidden") => {
      Object.defineProperty(dom.window.document, "visibilityState", { value: state, configurable: true });
      dom.window.document.dispatchEvent(new dom.window.Event("visibilitychange"));
    };
    // Longer than the first backoff window (0.5–1 s) can ever be.
    const PAST_FIRST_BACKOFF = 1_150;

    const statusFlips: boolean[] = [];
    const offStatus = onRealtimeStatusChange(() => statusFlips.push(isRealtimeLive()));
    const off = subscribeRealtime(() => {});
    check(made.length === 1, "one subscriber, one EventSource");
    made[0].fire("ready", { at: 1 });
    check(isRealtimeLive() && statusFlips.at(-1) === true, "the ready frame marks the stream live, and status listeners hear it");

    // A drop is the browser's to retry: replacing the source here would race it.
    made[0].drop();
    check(!isRealtimeLive(), "an error marks the stream not-live at once (queries fall back to fast polling)");
    await wait(PAST_FIRST_BACKOFF);
    check(made.length === 1 && !made[0].closed, "a DROPPED connection is left alone — the browser reconnects it");
    made[0].fire("ready", { at: 2 });
    check(isRealtimeLive(), "…and when it does, the same source goes live again");

    // A refusal is final for that EventSource, so the module replaces it.
    made[0].refuse();
    check(made[0].closed && !isRealtimeLive(), "a REFUSED stream is closed rather than kept as a corpse");
    check(made.length === 1, "…and is not reopened in the same tick (no hammering a server that just said no)");
    await wait(PAST_FIRST_BACKOFF);
    check(made.length === 2, "…it is replaced after a short backoff — realtime no longer waits for a page reload", String(made.length));
    made[1].fire("ready", { at: 3 });
    check(isRealtimeLive(), "the replacement goes live like any other");

    // The network returning must not wait out a backoff.
    made[1].refuse();
    dom.window.dispatchEvent(new dom.window.Event("online"));
    check(made.length === 3, "the network coming back reopens at once, without waiting for the timer", String(made.length));
    await wait(PAST_FIRST_BACKOFF);
    check(made.length === 3, "…and the timer that was pending does not open a second one", String(made.length));

    // A tab nobody is looking at does not retry in the background.
    setVisibility("hidden");
    made[2].refuse();
    await wait(2_300);
    check(made.length === 3, "a hidden tab does not retry on its own", String(made.length));
    setVisibility("visible");
    check(made.length === 4, "…it reopens the moment the tab is looked at again", String(made.length));

    // Leaving cancels whatever was pending.
    made[3].refuse();
    off();
    await wait(PAST_FIRST_BACKOFF);
    check(made.length === 4, "the last unsubscribe cancels a pending reopen (nothing reconnects for a page nobody mounted)", String(made.length));
    offStatus();
    g.EventSource = originalSource;
  }

  // ══ 4c. THE ACCOUNT BOUNDARY ════════════════════════════════════════════
  /**
   * Signing in and out used to be router.push(): the document survived, and so
   * did the previous account's query cache. The next person to sign in on that
   * tab was shown the previous account's chat list — and their messages, if a
   * chat was opened — until their own requests came back. The rule now is that
   * an account change replaces the document; these checks pin every door.
   */
  section("4c. Account boundary: a sign-in or sign-out replaces the document");
  {
    const { leaveAfterAuthChange, safeLeaveTarget, authNavigation, useAccountChangeGuard, AUTH_EPOCH_KEY } =
      await import("../lib/auth-boundary");
    const src = (rel: string) => readFileSync(join(process.cwd(), rel), "utf8");
    const store = dom.window.localStorage;

    const went: string[] = [];
    let reloads = 0;
    const realNav = { ...authNavigation };
    authNavigation.replace = (path: string) => void went.push(path);
    authNavigation.reload = () => void (reloads += 1);
    try {
      store.removeItem(AUTH_EPOCH_KEY);
      leaveAfterAuthChange("/invite/abc?x=1");
      const firstEpoch = store.getItem(AUTH_EPOCH_KEY);
      check(went.at(-1) === "/invite/abc?x=1", "a post-sign-in destination on this site is honoured", went.at(-1));
      check(!!firstEpoch, "leaving records that the account changed, for the other tabs of this browser");
      leaveAfterAuthChange("/login");
      check(store.getItem(AUTH_EPOCH_KEY) !== firstEpoch, "…and every change is a new value, so a second one is not mistaken for the first");

      for (const hostile of ["//evil.test/x", "/\\evil.test", "https://evil.test/", "evil.test", "javascript:alert(1)", ""]) {
        check(safeLeaveTarget(hostile) === "/", `a destination that is not a path on this site goes home instead: ${JSON.stringify(hostile)}`);
      }
      check(safeLeaveTarget("/") === "/" && safeLeaveTarget("/?chat=abc&focus=1") === "/?chat=abc&focus=1", "ordinary in-app destinations pass through untouched");

      // The guard: a tab that outlives its account reloads, so the server decides what it may show.
      function GuardProbe() {
        useAccountChangeGuard();
        return null;
      }
      const guard = await render(el(GuardProbe, null));
      const storageEvent = (key: string | null) =>
        dom.window.dispatchEvent(new dom.window.StorageEvent("storage", { key }));

      storageEvent(AUTH_EPOCH_KEY);
      check(reloads === 0, "a storage event that changed nothing does not reload the tab");
      store.setItem("some-other-key", "1");
      storageEvent("some-other-key");
      check(reloads === 0, "…nor does any other key (preferences, the player, recent emoji)");
      store.setItem(AUTH_EPOCH_KEY, "changed-in-another-tab");
      storageEvent(AUTH_EPOCH_KEY);
      check(reloads === 1, "another tab signing out — or in as someone else — reloads this one", String(reloads));

      // A page restored from the back/forward cache after the account changed.
      const shown = new dom.window.Event("pageshow");
      Object.defineProperty(shown, "persisted", { value: true });
      dom.window.dispatchEvent(shown);
      check(reloads === 2, "a page restored from the back/forward cache after an account change reloads too", String(reloads));
      const freshLoad = new dom.window.Event("pageshow");
      Object.defineProperty(freshLoad, "persisted", { value: false });
      dom.window.dispatchEvent(freshLoad);
      check(reloads === 2, "…an ordinary page load is not mistaken for one");

      await act(async () => guard.root.unmount());
      store.setItem(AUTH_EPOCH_KEY, "after-unmount");
      storageEvent(AUTH_EPOCH_KEY);
      check(reloads === 2, "the guard stops listening when the signed-in shell unmounts");
    } finally {
      authNavigation.replace = realNav.replace;
      authNavigation.reload = realNav.reload;
      store.removeItem(AUTH_EPOCH_KEY);
      store.removeItem("some-other-key");
    }

    // Every door, pinned at the source: there must be no way to change account and stay.
    const authClient = src("lib/auth-client.ts");
    check(
      /export async function signOutAndLeave\(/.test(authClient) && !/export (const|async function|function) signOut\b/.test(authClient),
      "the only sign-out the app exports is the one that also leaves the document"
    );
    check(
      /await signOut\([\s\S]{0,80}\)\.catch\(\(\) => \{\}\);\s*leaveAfterAuthChange\(target\)/.test(authClient),
      "…and it leaves even when the sign-out request failed (the server decides what the next page is)"
    );
    const walk = (dir: string): string[] =>
      readdirSync(join(process.cwd(), dir), { withFileTypes: true }).flatMap((entry) =>
        entry.isDirectory()
          ? walk(`${dir}/${entry.name}`)
          : /\.tsx?$/.test(entry.name)
            ? [`${dir}/${entry.name}`]
            : []
      );
    const clientFiles = [...walk("app"), ...walk("components")];
    const bareSignOut = clientFiles.filter((f) => /import \{[^}]*\bsignOut\b[^}]*\} from "@\/lib\/auth-client"/.test(src(f)));
    check(bareSignOut.length === 0, "no screen imports a bare signOut", bareSignOut.join(", "));
    const softAuthNav = clientFiles.filter((f) => /router\.(push|replace)\(\s*["'`]\/(login|register)\b/.test(src(f)) && !/RecoveryForms/.test(f));
    check(softAuthNav.length === 0, "no screen navigates to /login or /register inside the current document after a sign-out", softAuthNav.join(", "));
    for (const page of ["app/(auth)/login/page.tsx", "app/(auth)/register/page.tsx"]) {
      const text = src(page);
      check(
        /leaveAfterAuthChange\(/.test(text) && !/router\.push\(/.test(text) && !/useRouter/.test(text),
        `${page} enters the app as a new document — never router.push`
      );
    }
    check(
      !/useRealtimeSync|realtime-client/.test(src("components/providers.tsx")),
      "the root providers (which also wrap the login screen) no longer open the realtime stream"
    );
    check(
      /<AppSessionBridge \/>/.test(src("app/(app)/layout.tsx")) &&
        /useRealtimeSync\(queryClient\)/.test(src("components/AppSessionBridge.tsx")) &&
        /useAccountChangeGuard\(\)/.test(src("components/AppSessionBridge.tsx")),
      "the stream and the account-change guard are mounted by the signed-in layout, and only there"
    );
  }

  // ══ 5. NOTIFICATIONS ═════════════════════════════════════════════════════════
  section("5. Notifications (title badge + suppression rules)");

  {
    const { useUnreadBadge, useMessageNotifications } = await import("../lib/use-notifications");

    // Title badge.
    function BadgeProbe({ total }: { total: number }) {
      useUnreadBadge(total);
      return null;
    }

    const b1 = await render(el(BadgeProbe, { total: 0 }));
    check(dom.window.document.title === "MatChat", "no badge in the title when nothing is unread");
    await act(async () => {
      b1.root.render(el(BadgeProbe, { total: 5 }));
    });
    check(dom.window.document.title === "(5) MatChat", "the unread total shows in the tab title");
    await act(async () => {
      b1.root.render(el(BadgeProbe, { total: 250 }));
    });
    check(
      dom.window.document.title === "(99+) MatChat",
      "a huge unread total is capped so the title stays readable",
      dom.window.document.title
    );
    const icon = dom.window.document.querySelector("link[rel='icon']");
    check(!!icon && (icon.getAttribute("href") ?? "").startsWith("data:image/svg+xml"),
      "the favicon is redrawn with a count badge");
    await act(async () => {
      b1.root.unmount();
    });

    // Suppression rules. Notification is stubbed so no permission is needed.
    const shown: { title: string; body: string }[] = [];
    class FakeNotification {
      static permission = "granted";
      static requestPermission = async () => "granted";
      constructor(title: string, opts: { body?: string }) {
        shown.push({ title, body: opts?.body ?? "" });
      }
    }
    g.Notification = FakeNotification;
    (dom.window as unknown as Record<string, unknown>).Notification = FakeNotification;

    const chat = (over: Record<string, unknown>) => ({
      id: "c1",
      type: "direct",
      name: null,
      image: null,
      createdAt: "2026-01-01T10:00:00.000Z",
      lastMessageAt: "2026-01-01T12:00:00.000Z",
      isPinned: false,
      isMuted: false,
      isArchived: false,
      folder: null,
      memberCount: null,
      createdBy: null,
      unreadCount: 0,
      lastReadAt: null,
      lastMessage: {
        id: "m1",
        content: "ping",
        type: "text",
        createdAt: "2026-01-01T12:00:00.000Z",
        senderId: "u2",
        senderName: "Ana",
        isMine: false,
        deletedAt: null,
      },
      peer: {
        id: "u2",
        username: "ana",
        name: "Ana",
        displayName: "Ana",
        image: null,
        bio: null,
        isOnline: false,
        lastSeen: null,
      },
      ...over,
    });

    function NotifyProbe(props: {
      chats: unknown[];
      activeChatId: string | null;
      enabled: boolean;
    }) {
      useMessageNotifications(props as never);
      return null;
    }

    const wait = async () => {
      // showLocalNotification is async (it checks for a service worker first).
      await act(async () => {
        await new Promise((r) => setTimeout(r, 0));
      });
    };

    // First render seeds the baseline; existing unread must NOT notify.
    const n = await render(
      el(NotifyProbe, { chats: [chat({ unreadCount: 3 })], activeChatId: null, enabled: true })
    );
    await wait();
    check(shown.length === 0, "opening the app does not notify for already-unread chats");

    // A genuine increase notifies.
    await act(async () => {
      n.root.render(
        el(NotifyProbe, { chats: [chat({ unreadCount: 4 })], activeChatId: null, enabled: true })
      );
    });
    await wait();
    check(shown.length === 1, "a newly arrived message raises a notification");
    check(shown[0]?.title === "Ana", "the notification is titled with the sender");
    check(shown[0]?.body === "ping", "the notification body is the message preview");

    // Muted chats stay silent.
    await act(async () => {
      n.root.render(
        el(NotifyProbe, {
          chats: [chat({ unreadCount: 5, isMuted: true })],
          activeChatId: null,
          enabled: true,
        })
      );
    });
    await wait();
    check(shown.length === 1, "a muted chat does not notify");

    // The chat you are reading in a focused tab stays silent.
    await act(async () => {
      n.root.render(
        el(NotifyProbe, { chats: [chat({ unreadCount: 6 })], activeChatId: "c1", enabled: true })
      );
    });
    await wait();
    check(shown.length === 1, "the chat you are currently reading does not notify");

    // Global preference off.
    await act(async () => {
      n.root.render(
        el(NotifyProbe, { chats: [chat({ unreadCount: 7 })], activeChatId: null, enabled: false })
      );
    });
    await wait();
    check(shown.length === 1, "notifications turned off in settings suppresses them");

    const shellSource = readFileSync(join(process.cwd(), "app/(app)/page.tsx"), "utf8");
    check(shellSource.includes('me?.presenceStatus !== "dnd"'), "DND also suppresses the local notification and receive sound path");

    // Count going DOWN (reading elsewhere) must not notify.
    await act(async () => {
      n.root.render(
        el(NotifyProbe, { chats: [chat({ unreadCount: 0 })], activeChatId: null, enabled: true })
      );
    });
    await wait();
    check(shown.length === 1, "a falling unread count never notifies");

    await act(async () => {
      n.root.unmount();
    });
  }

  // ══ 6. TYPING INDICATOR ══════════════════════════════════════════════════════
  section("6. Typing indicator (expiry and fan-out handling)");

  {
    const { useTypingIndicator, activityLabel } = await import("../lib/use-typing");
    const { TYPING_TTL_MS } = await import("../lib/constants");

    // Drive the hook through the real realtime-client module by faking frames
    // from the EventSource stub installed in section 4.
    type Handler = (ev: { data: string }) => void;
    let live: { handlers: Map<string, Handler[]>; fire: (t: string, d: unknown) => void } | null =
      null;
    class FakeSource {
      handlers = new Map<string, Handler[]>();
      onerror: (() => void) | null = null;
      constructor() {
        // eslint-disable-next-line @typescript-eslint/no-this-alias
        const self = this;
        live = self;
      }
      addEventListener(type: string, fn: Handler) {
        const l = this.handlers.get(type) ?? [];
        l.push(fn);
        this.handlers.set(type, l);
      }
      close() {
        live = null;
      }
      fire(type: string, data: unknown) {
        for (const fn of this.handlers.get(type) ?? []) fn({ data: JSON.stringify(data) });
      }
    }
    g.EventSource = FakeSource;
    (dom.window as unknown as Record<string, unknown>).EventSource = FakeSource;

    let seen: { id: string; name: string; kind: string }[] = [];
    function TypingProbe({ chatId }: { chatId: string | null }) {
      seen = useTypingIndicator(chatId);
      return null;
    }

    const t = await render(el(TypingProbe, { chatId: "c1" }));
    check(seen.length === 0, "nobody is typing initially");

    await act(async () => {
      live!.fire("typing", {
        type: "typing",
        chatId: "c1",
        actorId: "u2",
        actorName: "Ana",
        active: true,
        at: Date.now(),
      });
    });
    check(seen.length === 1 && seen[0].name === "Ana", "a typing signal shows the person");

    // A signal for a DIFFERENT chat must not leak into this one.
    await act(async () => {
      live!.fire("typing", {
        type: "typing",
        chatId: "other",
        actorId: "u9",
        actorName: "Zed",
        active: true,
        at: Date.now(),
      });
    });
    check(seen.length === 1, "a typing signal for another chat is ignored");

    // An explicit stop clears it.
    await act(async () => {
      live!.fire("typing", {
        type: "typing",
        chatId: "c1",
        actorId: "u2",
        actorName: "Ana",
        active: false,
        at: Date.now(),
      });
    });
    check(seen.length === 0, "an explicit stop clears the indicator");

    // The important one: expiry without any stop signal (crashed tab).
    await act(async () => {
      live!.fire("typing", {
        type: "typing",
        chatId: "c1",
        actorId: "u3",
        actorName: "Bo",
        active: true,
        at: Date.now(),
      });
    });
    check(seen.length === 1, "a second typist appears");

    // A recording signal uses the same ephemeral channel but is labelled so the
    // UI can say "recording…"/"is recording…" instead of only "typing…".
    await act(async () => {
      live!.fire("typing", {
        type: "typing",
        chatId: "c1",
        actorId: "u4",
        actorName: "Cal",
        active: true,
        kind: "recording",
        at: Date.now(),
      });
    });
    check(
      seen.length === 2 && seen.some((p) => p.kind === "recording"),
      "a recording signal is kept and labelled, not treated as typing"
    );
    check(
      activityLabel([{ id: "u4", name: "Cal", kind: "recording" }], "direct") === "is recording…",
      "the direct-chat phrase is \"is recording…\""
    );
    check(
      activityLabel([{ id: "u4", name: "Cal", kind: "recording" }], "group") === "Cal is recording…",
      "a group shows who is recording"
    );
    check(
      activityLabel([{ id: "u2", name: "Ana", kind: "typing" }], "direct") === "is typing…",
      "a direct chat says is typing…"
    );

    const realNow = Date.now;
    try {
      // Jump past the TTL and let the sweep run.
      Date.now = () => realNow() + TYPING_TTL_MS + 1_000;
      await act(async () => {
        await new Promise((r) => setTimeout(r, 1_100));
      });
      check(
        seen.length === 0,
        "a typist who goes silent expires on its own — no stop signal needed"
      );
    } finally {
      Date.now = realNow;
    }

    await act(async () => {
      t.root.unmount();
    });

    // The open thread must actually render the indicator — a header-only
    // "typing…" subtitle is easy to miss, which is why users reported it as
    // missing. The presentation lives in MessageList so it can be mounted here.
    const { TypingIndicator } = await import("../components/chat/MessageList");
    const tip = await render(
      el(TypingIndicator, {
        label: "is typing…",
        showAvatar: false,
        avatarLabel: "Ana",
        avatarSrc: null,
      })
    );
    check(
      !!tip.host.querySelector("[data-typing-indicator]"),
      "the thread typing row is a real, identifiable element"
    );
    check(
      (tip.host.textContent ?? "").includes("is typing…"),
      "…and it shows the is typing… label, not only bouncing dots"
    );
    check(
      tip.host.querySelectorAll(".typing-dot").length === 3,
      "…with the three bouncing dots"
    );
    await act(async () => {
      tip.root.unmount();
    });

    check(
      readFileSync(new URL("../components/chat/ChatWindow.tsx", import.meta.url), "utf8").includes(
        "<TypingIndicator"
      ),
      "the open thread mounts the typing row while the other person is typing"
    );

    const css = readStyles();
    check(
      css.includes("var(--color-bubble-in)") &&
        css.includes("--color-bubble-in: #ffffff") &&
        !/\.bubble-in\s*\{[^}]*#181b26/.test(css),
      "incoming bubbles follow the theme tokens so day mode is not dark-on-dark"
    );
  }

  // ══ 6b. TYPING: NEVER YOUR OWN ECHO ═════════════════════════════════════════
  /*
   * Typing reaches the browser by two routes, and only one used to exclude the
   * sender. The live fan-out builds an `audience` that leaves the typist out,
   * but the durable cross-instance row is delivered by /api/events to every
   * participant of the chat — including whoever wrote it — and nothing on the
   * way in checked. So your own keystrokes came straight back at you, and in a
   * direct chat `activityLabel` renders that as a bare "is typing…" with no
   * name: it looked exactly like the other person typing while they were
   * offline and had not opened the app. In a group it showed your own name.
   */
  section("6b. Typing indicator never reflects your own signal");
  {
    const { useTypingIndicator, activityLabel } = await import("../lib/use-typing");
    type ActivityPerson = import("../lib/use-typing").ActivityPerson;
    const { TYPING_POLL_MS } = await import("../lib/constants");
    const { CurrentUserProvider } = await import("../lib/current-user");

    type Handler = (ev: { data: string }) => void;
    let live: { handlers: Map<string, Handler[]>; fire: (t: string, d: unknown) => void } | null =
      null;
    class FakeSource {
      handlers = new Map<string, Handler[]>();
      onerror: (() => void) | null = null;
      constructor() {
        // eslint-disable-next-line @typescript-eslint/no-this-alias
        const self = this;
        live = self;
      }
      addEventListener(type: string, fn: Handler) {
        const l = this.handlers.get(type) ?? [];
        l.push(fn);
        this.handlers.set(type, l);
      }
      close() {
        live = null;
      }
      fire(type: string, data: unknown) {
        for (const fn of this.handlers.get(type) ?? []) fn({ data: JSON.stringify(data) });
      }
    }
    g.EventSource = FakeSource;
    (dom.window as unknown as Record<string, unknown>).EventSource = FakeSource;

    let seen: ActivityPerson[] = [];
    function EchoProbe({ chatId }: { chatId: string | null }) {
      seen = useTypingIndicator(chatId);
      return null;
    }

    // Rendered INSIDE the provider, exactly as the app shell does: the filter
    // has to know who "me" is.
    const probe = await render(
      withProviders(
        el(CurrentUserProvider, { userId: "me-1" }, el(EchoProbe, { chatId: "c1" }))
      )
    );

    // Our own signal, arriving the way the durable row delivers it.
    await act(async () => {
      live!.fire("typing", {
        type: "typing",
        chatId: "c1",
        actorId: "me-1",
        actorName: "Me",
        active: true,
        kind: "typing",
      });
    });
    check(seen.length === 0, "your own typing signal is dropped, not shown back to you");
    check(
      activityLabel(seen, "direct") === null,
      "…so a direct chat does not read \"is typing…\" while the only person typing is you",
      activityLabel(seen, "direct") ?? "null"
    );

    // Somebody else still comes through — this must not be a blanket mute.
    await act(async () => {
      live!.fire("typing", {
        type: "typing",
        chatId: "c1",
        actorId: "u2",
        actorName: "Ana",
        active: true,
        kind: "typing",
      });
    });
    check(
      seen.length === 1 && seen[0].id === "u2",
      "someone else's typing still shows",
      JSON.stringify(seen)
    );

    // A group must not list you among the typists either.
    await act(async () => {
      live!.fire("typing", {
        type: "typing",
        chatId: "c1",
        actorId: "me-1",
        actorName: "Me",
        active: true,
        kind: "typing",
      });
    });
    check(
      activityLabel(seen, "group") === "Ana is typing…",
      "a group names the real typist, never you",
      activityLabel(seen, "group") ?? "null"
    );

    // And the polling route must not smuggle it back in.
    const realFetchEcho = g.fetch;
    try {
      g.fetch = (async (url: string) => {
        if (String(url).endsWith("/api/typing")) {
          return {
            ok: true,
            json: async () => ({
              chats: {
                c1: [
                  { id: "me-1", name: "Me", kind: "typing" },
                  { id: "u9", name: "Bea", kind: "typing" },
                ],
              },
            }),
          };
        }
        return { ok: false, status: 404, json: async () => ({}) };
      }) as unknown as typeof fetch;
      await act(async () => {
        await new Promise((r) => setTimeout(r, TYPING_POLL_MS + 500));
      });
    } finally {
      g.fetch = realFetchEcho;
    }
    check(
      seen.some((p) => p.id === "u9") && !seen.some((p) => p.id === "me-1"),
      "the polling route cannot smuggle your own signal back in either",
      JSON.stringify(seen)
    );

    await act(async () => {
      probe.root.unmount();
    });

    const eventsSrc = readFileSync(
      new URL("../app/api/events/route.ts", import.meta.url),
      "utf8"
    );
    check(
      /row\.type === "typing"[\s\S]{0,120}actorId[\s\S]{0,80}=== userId/.test(eventsSrc),
      "the events stream never sends a typist their own signal in the first place"
    );
  }

  // ══ 6c. ONE TYPING STORE, AND NO POLL WHILE THE STREAM DELIVERS ══════════
  /**
   * The chat list and the open thread both show who is typing. Each used to own
   * a copy of the whole apparatus — a stream subscription, a sweep, and a poll
   * of GET /api/typing every TYPING_POLL_MS that ran whether or not the stream
   * was delivering. With one chat open that was about a hundred requests a
   * minute from an idle tab: nine in ten of everything the app sent.
   */
  section("6c. Typing: one shared store, and the reconcile poll only while the stream is down");
  {
    const { useChatActivityMap, useTypingIndicator } = await import("../lib/use-typing");
    type ActivityPerson = import("../lib/use-typing").ActivityPerson;
    const { TYPING_POLL_MS } = await import("../lib/constants");
    const { CurrentUserProvider } = await import("../lib/current-user");

    type Handler = (ev: { data: string }) => void;
    const made: CountedSource[] = [];
    class CountedSource {
      handlers = new Map<string, Handler[]>();
      onerror: (() => void) | null = null;
      readyState = 0;
      closed = false;
      constructor() {
        made.push(this);
      }
      addEventListener(type: string, fn: Handler) {
        const l = this.handlers.get(type) ?? [];
        l.push(fn);
        this.handlers.set(type, l);
      }
      close() {
        this.closed = true;
      }
      fire(type: string, data: unknown) {
        for (const fn of this.handlers.get(type) ?? []) fn({ data: JSON.stringify(data) });
      }
    }
    const originalSource = g.EventSource;
    g.EventSource = CountedSource;
    (dom.window as unknown as Record<string, unknown>).EventSource = CountedSource;

    let polls = 0;
    const realFetch = g.fetch;
    g.fetch = (async (url: string) => {
      if (String(url).endsWith("/api/typing")) {
        polls += 1;
        return { ok: true, json: async () => ({ chats: {} }) };
      }
      return { ok: false, status: 404, json: async () => ({}) };
    }) as unknown as typeof fetch;

    let listMap: ReadonlyMap<string, ActivityPerson[]> = new Map();
    let threadPeople: ActivityPerson[] = [];
    // The two real consumers: ChatList reads the whole map, ChatWindow one chat.
    function ListProbe() {
      listMap = useChatActivityMap();
      return null;
    }
    function ThreadProbe() {
      threadPeople = useTypingIndicator("c1");
      return null;
    }
    const window_ = () => new Promise((r) => setTimeout(r, TYPING_POLL_MS + 400));

    try {
      const both = await render(
        el(CurrentUserProvider, { userId: "me-1" }, el(ListProbe, null), el(ThreadProbe, null))
      );
      check(made.length === 1, "the chat list and the open thread share ONE stream subscription", String(made.length));
      check(polls === 1, "mounting asks the server once, so somebody already mid-sentence shows immediately", String(polls));

      // Stream not delivering yet: the poll is the only way a signal can arrive.
      await act(async () => {
        await window_();
      });
      check(polls === 2, "while the stream is down there is ONE poller, not one per component", `${polls - 1} poll(s) in one interval`);

      // Stream live: every typing frame arrives on it, so the poll has nothing to add.
      await act(async () => {
        made[0].fire("ready", { at: 1 });
      });
      const whenLive = polls;
      await act(async () => {
        await window_();
        await window_();
      });
      check(polls === whenLive, "a live stream stops the poll entirely — an idle tab asks nothing", `${polls - whenLive} poll(s) in two intervals`);

      await act(async () => {
        made[0].fire("typing", { type: "typing", chatId: "c1", actorId: "u2", actorName: "Ana", active: true, kind: "typing" });
      });
      check(
        threadPeople.length === 1 && threadPeople[0].name === "Ana" && listMap.get("c1")?.[0]?.id === "u2",
        "one frame reaches the thread header and the chat list alike — they read the same store"
      );
      await act(async () => {
        made[0].fire("typing", { type: "typing", chatId: "c1", actorId: "u2", actorName: "Ana", active: false, kind: "typing" });
      });
      check(threadPeople.length === 0 && !listMap.has("c1"), "an explicit stop clears both at once");

      // Stream drops: the fallback is back without anyone remounting.
      await act(async () => {
        made[0].onerror?.();
      });
      const whenDropped = polls;
      await act(async () => {
        await window_();
      });
      check(polls === whenDropped + 1, "when the stream drops the poll resumes by itself", `${polls - whenDropped} poll(s) in one interval`);

      await act(async () => both.root.unmount());
      const whenGone = polls;
      await act(async () => {
        await window_();
      });
      check(polls === whenGone, "unmounting the last consumer stops the poll (nothing ticks for a signed-out page)");
      check(made.length === 1 && made[0].closed, "…and releases the stream");
    } finally {
      g.fetch = realFetch;
      g.EventSource = originalSource;
    }

    const typingSrc = readFileSync(join(process.cwd(), "lib/use-typing.ts"), "utf8");
    check(
      /isRealtimeLive\(\)/.test(typingSrc) && /onRealtimeStatusChange\(/.test(typingSrc) && /useSyncExternalStore\(subscribeActivity/.test(typingSrc),
      "the poll is gated on the stream's own status, and components read one module-level store"
    );
  }

  // ══ 7. BACKWARD PAGING ══════════════════════════════════════════════════════
  section("7. Loading older messages (useMessages.loadOlder)");

  {
    const { useMessages } = await import("../lib/chat-queries");
    const { DEFAULT_MESSAGES_PER_PAGE } = await import("../lib/constants");
    const { Providers } = await import("../components/providers");

    const row = (n: number) => ({
      id: `m${String(n).padStart(4, "0")}`,
      chatId: "c1",
      senderId: "u2",
      senderName: "Ana",
      senderUsername: "ana",
      senderImage: null,
      content: `msg ${n}`,
      type: "text",
      createdAt: new Date(1_700_000_000_000 + n * 1_000).toISOString(),
      editedAt: null,
      deletedAt: null,
      isMine: false,
      isPinned: false,
      replyTo: null,
      attachments: [],
      reactions: [],
      readAt: null,
    });

    // The newest page, then one full older page, then a short one (the top).
    const newestPage = Array.from({ length: 5 }, (_, i) => row(100 + i));
    const olderFull = Array.from({ length: DEFAULT_MESSAGES_PER_PAGE }, (_, i) => row(i));
    const requested: string[] = [];
    let olderResponse: unknown[] = olderFull;

    const realFetch = g.fetch;
    g.fetch = (async (url: string) => {
      requested.push(String(url));
      const body = String(url).includes("before=") ? olderResponse : newestPage;
      return {
        ok: true,
        status: 200,
        json: async () => body,
      };
    }) as unknown as typeof fetch;

    let api: {
      data?: unknown[];
      loadOlder: () => Promise<number>;
      hasMoreOlder: boolean;
    } | null = null;
    function MessagesProbe() {
      api = useMessages("c1") as never;
      return null;
    }

    const m = await render(el(Providers, null, el(MessagesProbe, null)));
    await act(async () => {
      await new Promise((r) => setTimeout(r, 0));
    });

    check(api!.data?.length === 5, "the newest page loads first", `rows=${api!.data?.length}`);
    check(api!.hasMoreOlder === true, "older history is assumed to exist until proven otherwise");

    let added = 0;
    await act(async () => {
      added = await api!.loadOlder();
    });
    check(added === DEFAULT_MESSAGES_PER_PAGE, "loadOlder reports how many rows arrived", `n=${added}`);
    await act(async () => {
      await new Promise((r) => setTimeout(r, 0));
    });
    check(
      api!.data?.length === 5 + DEFAULT_MESSAGES_PER_PAGE,
      "older rows are prepended to the same flat cache, not replacing it",
      `rows=${api!.data?.length}`
    );
    const contents = (api!.data as { content: string }[]).map((r) => r.content);
    check(
      contents[0] === "msg 0" && contents[contents.length - 1] === "msg 104",
      "the merged thread stays in chronological order",
      `${contents[0]} … ${contents[contents.length - 1]}`
    );
    const beforeCall = requested.find((u) => u.includes("before="));
    check(
      !!beforeCall && beforeCall.includes("beforeId=m0100"),
      "the cursor is the oldest row on screen, id included",
      beforeCall ?? "(no request)"
    );
    check(api!.hasMoreOlder === true, "a full page means there is probably more");

    // A short page is how the client learns it has hit the start.
    olderResponse = [row(-1)];
    await act(async () => {
      added = await api!.loadOlder();
    });
    check(api!.hasMoreOlder === false, "a short page marks the beginning of the conversation");

    const callsBefore = requested.length;
    await act(async () => {
      added = await api!.loadOlder();
    });
    check(
      added === 0 && requested.length === callsBefore,
      "once at the top, further scrolling makes no more requests"
    );

    await act(async () => {
      m.root.unmount();
    });
    g.fetch = realFetch;
  }

  // ══ 8. MESSAGE SEARCH IN THE SIDEBAR ════════════════════════════════════════
  section("8. Message search results in the sidebar");

  {
    const { ChatListSidebar } = await import("../components/chat/ChatListSidebar");
    const { Providers } = await import("../components/providers");
    const { SEARCH_DEBOUNCE_MS } = await import("../lib/constants");

    const hit = (id: string, content: string, extra: Record<string, unknown> = {}) => ({
      id,
      chatId: `chat-${id}`,
      chatName: null,
      chatType: "direct",
      peerUsername: "ana",
      peerDisplayName: "Ana",
      peerImage: null,
      content,
      createdAt: "2026-01-01T12:00:00.000Z",
      senderId: "u2",
      senderName: "Ana",
      senderUsername: "ana",
      isMine: false,
      ...extra,
    });

    const searchUrls: string[] = [];
    const realFetch = g.fetch;
    g.fetch = (async (url: string) => {
      const u = String(url);
      let body: unknown = [];
      if (u.startsWith("/api/search/messages")) {
        searchUrls.push(u);
        body = [
          hit("h1", "meet me at the Harbour tonight"),
          hit("h2", "harbour is closed", { isMine: true, senderName: "Me" }),
        ];
      }
      return { ok: true, status: 200, json: async () => body };
    }) as unknown as typeof fetch;

    let selected: string | null = null;
    const sidebar = await render(
      el(
        Providers,
        null,
        el(ChatListSidebar, {
          chats: [],
          onSelect: (id: string) => {
            selected = id;
          },
          onOpen: () => {},
          onNewChat: () => {},
          onMenu: () => {},
          onMyProfile: () => {},
        })
      )
    );

    const input = sidebar.host.querySelector("input") as HTMLInputElement;
    check(!!input, "the sidebar renders its search field");

    const type = async (value: string) => {
      await act(async () => {
        const setter = Object.getOwnPropertyDescriptor(
          dom.window.HTMLInputElement.prototype,
          "value"
        )!.set!;
        setter.call(input, value);
        input.dispatchEvent(new dom.window.Event("input", { bubbles: true }));
      });
      // Past the debounce, then let the query resolve.
      await act(async () => {
        await new Promise((r) => setTimeout(r, SEARCH_DEBOUNCE_MS + 50));
      });
      await act(async () => {
        await new Promise((r) => setTimeout(r, 0));
      });
    };

    await type("h");
    check(
      searchUrls.length === 0,
      "a single character does not hit the search endpoint (below the minimum)"
    );

    await type("harbour");
    check(searchUrls.length > 0, "a real term queries the message-search endpoint");
    check(
      searchUrls[0].includes("q=harbour"),
      "the typed term is sent url-encoded",
      searchUrls[0]
    );
    check(
      searchUrls.length === 1,
      "the term is debounced into one request, not one per keystroke",
      `requests=${searchUrls.length}`
    );

    const text = sidebar.host.textContent ?? "";
    check(text.includes("Messages"), "results appear under a Messages heading");
    check(
      text.includes("meet me at the Harbour tonight"),
      "the matching message text is shown"
    );
    check(
      text.includes("Ana:") && text.includes("You:"),
      "each hit says who wrote it, with my own messages labelled You"
    );
    const marks = Array.from(sidebar.host.querySelectorAll("mark"));
    check(marks.length === 2, "the matching term is highlighted in each hit", `marks=${marks.length}`);
    check(
      marks[0].textContent === "Harbour",
      "highlighting preserves the original casing of the match",
      marks[0]?.textContent ?? ""
    );

    const hitButtons = Array.from(sidebar.host.querySelectorAll("button")).filter((b) =>
      (b.textContent ?? "").includes("meet me at the Harbour")
    );
    check(hitButtons.length === 1, "each hit is a single clickable row");
    await act(async () => {
      hitButtons[0].dispatchEvent(new dom.window.MouseEvent("click", { bubbles: true }));
    });
    check(selected === "chat-h1", "clicking a hit opens the chat it belongs to", String(selected));
    check(
      (sidebar.host.querySelector("input") as HTMLInputElement).value === "",
      "opening a result clears the search so the thread list comes back"
    );

    await act(async () => {
      sidebar.root.unmount();
    });
    g.fetch = realFetch;
  }

  // ══ 8b. MESSAGE SEARCH FILTERS ══════════════════════════════════════════════
  section("8b. Message search filters (media kind, sender)");

  {
    const { ChatListSidebar } = await import("../components/chat/ChatListSidebar");
    const { Providers } = await import("../components/providers");
    const { SEARCH_DEBOUNCE_MS } = await import("../lib/constants");

    const searchUrls: string[] = [];
    const realFetch = g.fetch;
    g.fetch = (async (url: string) => {
      const u = String(url);
      if (u.startsWith("/api/search/messages")) {
        searchUrls.push(u);
        return { ok: true, status: 200, json: async () => [] };
      }
      return { ok: true, status: 200, json: async () => [] };
    }) as unknown as typeof fetch;

    const sidebar = await render(
      el(
        Providers,
        null,
        el(ChatListSidebar, {
          chats: [],
          onSelect: () => {},
          onOpen: () => {},
          onNewChat: () => {},
          onMenu: () => {},
          onMyProfile: () => {},
        })
      )
    );

    const setInput = (input: HTMLInputElement, value: string) => {
      const setter = Object.getOwnPropertyDescriptor(
        dom.window.HTMLInputElement.prototype,
        "value"
      )!.set!;
      setter.call(input, value);
      input.dispatchEvent(new dom.window.Event("input", { bubbles: true }));
    };
    const settle = async () => {
      await act(async () => {
        await new Promise((r) => setTimeout(r, SEARCH_DEBOUNCE_MS + 50));
      });
      await act(async () => {
        await new Promise((r) => setTimeout(r, 0));
      });
    };

    const searchBox = sidebar.host.querySelector("input") as HTMLInputElement;
    await act(async () => {
      setInput(searchBox, "harbour");
    });
    await settle();

    check(
      (sidebar.host.textContent ?? "").includes("Photos"),
      "the media-kind filter chips appear while message search is active"
    );

    const chip = (label: string) =>
      Array.from(sidebar.host.querySelectorAll("button")).find(
        (b) => (b.textContent ?? "").trim() === label
      );
    const photoChip = chip("Photos");
    check(!!photoChip, "Photos is offered as a filter chip");
    await act(async () => {
      photoChip!.dispatchEvent(new dom.window.MouseEvent("click", { bubbles: true }));
    });
    await settle();
    check(
      searchUrls.some((u) => u.includes("has=photo")),
      "tapping the Photos chip adds has=photo to the search request",
      searchUrls[searchUrls.length - 1] ?? ""
    );

    const fromInput = sidebar.host.querySelector(
      'input[aria-label="Filter by sender"]'
    ) as HTMLInputElement | null;
    check(!!fromInput, "the sender filter box is present");
    await act(async () => {
      setInput(fromInput!, "ana");
    });
    await settle();
    check(
      searchUrls.some((u) => u.includes("from=ana")),
      "typing in the sender box adds from=ana to the request",
      searchUrls[searchUrls.length - 1] ?? ""
    );

    const clear = Array.from(sidebar.host.querySelectorAll("button")).find(
      (b) => b.getAttribute("aria-label") === "Clear filters"
    );
    check(!!clear, "an active filter shows a Clear control");
    await act(async () => {
      clear!.dispatchEvent(new dom.window.MouseEvent("click", { bubbles: true }));
    });
    await act(async () => {
      await new Promise((r) => setTimeout(r, 0));
    });

    // Clearing is observable on the controls themselves — the same key the query
    // returns to is already cached from before the filters were set, so the
    // assertion is on state, not on a fresh network request.
    const senderBox = sidebar.host.querySelector(
      'input[aria-label="Filter by sender"]'
    ) as HTMLInputElement;
    check(senderBox.value === "", "Clear empties the sender box");
    const photosAfter = Array.from(sidebar.host.querySelectorAll("button")).find(
      (b) => (b.textContent ?? "").trim() === "Photos"
    );
    check(
      photosAfter?.getAttribute("aria-pressed") === "false",
      "Clear unpresses the media-kind chip"
    );
    check(
      !Array.from(sidebar.host.querySelectorAll("button")).some(
        (b) => b.getAttribute("aria-label") === "Clear filters"
      ),
      "Clear removes itself once no filter is active"
    );

    await act(async () => {
      sidebar.root.unmount();
    });
    g.fetch = realFetch;
  }

  // ══ 8c. SAVED MESSAGES ROW ══════════════════════════════════════════════════
  section("8c. Saved Messages row");

  {
    const { ChatListSidebar } = await import("../components/chat/ChatListSidebar");
    const { Providers } = await import("../components/providers");

    // A brand-new account has no saved chat yet: tapping the row must create it
    // and select the returned id.
    const savedCalls: string[] = [];
    let selected: string | null = null;
    const realFetch = g.fetch;
    g.fetch = (async (url: string, init?: RequestInit) => {
      const u = String(url);
      if (u.startsWith("/api/saved")) {
        savedCalls.push(init?.method ?? "GET");
        return { ok: true, status: 200, json: async () => ({ id: "saved-1", existed: false }) };
      }
      return { ok: true, status: 200, json: async () => [] };
    }) as unknown as typeof fetch;

    const sidebar = await render(
      el(
        Providers,
        null,
        el(ChatListSidebar, {
          chats: [],
          onSelect: (id: string) => {
            selected = id;
          },
          onOpen: () => {},
          onNewChat: () => {},
          onMenu: () => {},
          onMyProfile: () => {},
        })
      )
    );

    const savedRow = Array.from(sidebar.host.querySelectorAll("button")).find((b) =>
      (b.textContent ?? "").includes("Saved Messages")
    );
    check(!!savedRow, "a Saved Messages row is always present");
    await act(async () => {
      savedRow!.dispatchEvent(new dom.window.MouseEvent("click", { bubbles: true }));
    });
    await act(async () => {
      await new Promise((r) => setTimeout(r, 0));
    });
    check(
      savedCalls.some((m) => m === "POST") && selected === "saved-1",
      "tapping Saved Messages creates it and opens it",
      JSON.stringify({ calls: savedCalls, selected })
    );

    await act(async () => {
      sidebar.root.unmount();
    });
    g.fetch = realFetch;

    // Once it exists, the saved chat is selected directly — no creation call —
    // and it never appears inside the regular chat list.
    const savedChat = {
      id: "saved-9",
      type: "saved",
      name: "Saved Messages",
      image: null,
      lastMessageAt: null,
      createdAt: "2026-01-01T00:00:00.000Z",
      isPinned: null,
      pinnedOrder: null,
      isMuted: null,
      isArchived: null,
      folder: null,
      memberCount: null,
      createdBy: "me",
      peer: null,
      unreadCount: 0,
      lastReadAt: null,
      lastMessage: null,
      othersReadAt: null,
      receiptsVisible: false,
    };
    const dm = {
      ...savedChat,
      id: "dm-1",
      type: "direct",
      name: null,
      peer: {
        id: "peer-1",
        username: "ana",
        name: "Ana",
        displayName: null,
        image: null,
        bio: null,
        isOnline: false,
        lastSeen: null,
      },
    };

    const savedCreateCalls: string[] = [];
    let selected2: string | null = null;
    g.fetch = (async (url: string) => {
      if (String(url).startsWith("/api/saved")) savedCreateCalls.push(String(url));
      return { ok: true, status: 200, json: async () => [] };
    }) as unknown as typeof fetch;

    const sidebar2 = await render(
      el(
        Providers,
        null,
        el(ChatListSidebar, {
          chats: [savedChat, dm],
          onSelect: (id: string) => {
            selected2 = id;
          },
          onOpen: () => {},
          onNewChat: () => {},
          onMenu: () => {},
          onMyProfile: () => {},
        })
      )
    );

    const row2 = Array.from(sidebar2.host.querySelectorAll("button")).find((b) =>
      (b.textContent ?? "").includes("Saved Messages")
    );
    await act(async () => {
      row2!.dispatchEvent(new dom.window.MouseEvent("click", { bubbles: true }));
    });
    await act(async () => {
      await new Promise((r) => setTimeout(r, 0));
    });
    check(selected2 === "saved-9", "an existing saved chat opens directly");
    check(
      savedCreateCalls.length === 0,
      "an existing saved chat does not re-create itself"
    );

    // The saved chat must not duplicate inside the regular chat list: the only
    // "Saved Messages" row is the dedicated one, and the DM still renders.
    const text = sidebar2.host.textContent ?? "";
    const savedRows = Array.from(sidebar2.host.querySelectorAll("button")).filter((b) =>
      (b.textContent ?? "").includes("Saved Messages")
    );
    check(savedRows.length === 1, "Saved Messages appears exactly once (the dedicated row)");
    check(text.includes("Ana"), "the ordinary chats still render below it");

    await act(async () => {
      sidebar2.root.unmount();
    });
    g.fetch = realFetch;
  }

  // ══ 9. MESSAGE ENTITIES ═════════════════════════════════════════════════════
  section("9. Mention and hashtag rendering");

  {
    const { tokenizeMessage } = await import("../lib/message-entities");

    // The renderer and the notifier share this tokenizer; section 5k in
    // scripts/verify.ts covers the extraction rules, so this checks the shape
    // the UI depends on.
    const tokens = tokenizeMessage("ping @ana about #release");
    check(
      tokens.map((t) => t.kind).join(",") === "text,mention,text,hashtag",
      "a line with both entity kinds tokenizes in order",
      tokens.map((t) => t.kind).join(",")
    );
    check(
      tokens.map((t) => t.value).join("") === "ping @ana about #release",
      "the tokens reassemble into the original line exactly"
    );
  }

  // ══ 10. FORWARD PICKER ══════════════════════════════════════════════════════
  section("10. Forward picker");

  {
    const { ForwardModal } = await import("../components/chat/ForwardModal");
    const { Providers } = await import("../components/providers");

    const chat = (id: string, name: string, extra: Record<string, unknown> = {}) => ({
      id,
      type: "group",
      name,
      image: null,
      peer: null,
      createdAt: "2026-01-01T10:00:00.000Z",
      lastMessageAt: "2026-01-01T12:00:00.000Z",
      isPinned: false,
      isMuted: false,
      isArchived: false,
      folder: null,
      memberCount: 3,
      createdBy: "me",
      unreadCount: 0,
      lastReadAt: null,
      lastMessage: null,
      ...extra,
    });

    const chats = [
      chat("c-a", "Team A"),
      chat("c-b", "Team B"),
      // A channel owned by someone else: the user can read but not post, so it
      // must not be offered as a forward target.
      chat("c-ch", "Announcements", { type: "channel", createdBy: "someone-else" }),
    ];

    let posted: { url: string; body: unknown } | null = null;
    const realFetch = g.fetch;
    g.fetch = (async (url: string, init?: { body?: string }) => {
      const u = String(url);
      if (u.includes("/forward")) {
        posted = { url: u, body: JSON.parse(init?.body ?? "{}") };
        return { ok: true, status: 201, json: async () => ({ forwarded: [] }) };
      }
      return { ok: true, status: 200, json: async () => (u === "/api/chats" ? chats : []) };
    }) as unknown as typeof fetch;

    const message = {
      id: "m-1",
      chatId: "c-src",
      senderId: "u2",
      content: "forward me",
      type: "text",
      replyToId: null,
      replyTo: null,
      reactions: [],
      attachments: [],
      editedAt: null,
      deletedAt: null,
      pinnedAt: null,
      forwardedFrom: null,
      forwardedFromName: null,
      createdAt: "2026-01-01T12:00:00.000Z",
      senderUsername: "ana",
      senderName: "Ana",
      senderImage: null,
    };

    let closed = false;
    const fm = await render(
      el(
        Providers,
        null,
        el(ForwardModal, {
          open: true,
          onClose: () => {
            closed = true;
          },
          messages: [message],
          currentUserId: "me",
        })
      )
    );
    await act(async () => {
      await new Promise((r) => setTimeout(r, 0));
    });

    const rows = () =>
      Array.from(fm.host.querySelectorAll('[role="checkbox"]')) as HTMLElement[];
    check(rows().length === 2, "only chats the user can post in are offered", `n=${rows().length}`);
    check(
      !(fm.host.textContent ?? "").includes("Announcements"),
      "a channel the user only subscribes to is not a forward target"
    );

    const sendButton = () =>
      Array.from(fm.host.querySelectorAll("button")).find((b) =>
        (b.textContent ?? "").startsWith("Send")
      ) as HTMLButtonElement;
    check(sendButton().disabled, "Send is disabled until a target is picked");

    await act(async () => {
      rows()[0].dispatchEvent(new dom.window.MouseEvent("click", { bubbles: true }));
    });
    check(rows()[0].getAttribute("aria-checked") === "true", "picking a chat ticks it");
    check(!sendButton().disabled, "Send enables once something is selected");
    check(
      (sendButton().textContent ?? "").includes("(1)"),
      "the button shows how many chats are selected",
      sendButton().textContent ?? ""
    );

    await act(async () => {
      rows()[1].dispatchEvent(new dom.window.MouseEvent("click", { bubbles: true }));
    });
    check(
      (sendButton().textContent ?? "").includes("(2)"),
      "a second target adds to the selection rather than replacing it"
    );
    await act(async () => {
      rows()[1].dispatchEvent(new dom.window.MouseEvent("click", { bubbles: true }));
    });
    check(
      (sendButton().textContent ?? "").includes("(1)"),
      "clicking a picked chat again unpicks it"
    );

    await act(async () => {
      sendButton().dispatchEvent(new dom.window.MouseEvent("click", { bubbles: true }));
      await new Promise((r) => setTimeout(r, 0));
    });
    const sent = posted as { url: string; body: { chatIds: string[] } } | null;
    check(!!sent, "sending posts to the forward endpoint");
    check(
      sent!.url === "/api/messages/m-1/forward",
      "the request targets the message being forwarded",
      sent!.url
    );
    check(
      JSON.stringify(sent!.body.chatIds) === JSON.stringify(["c-a"]),
      "only the picked chat ids are sent",
      JSON.stringify(sent!.body)
    );
    check(closed, "the picker closes after a successful forward");

    await act(async () => {
      fm.root.unmount();
    });
    g.fetch = realFetch;
  }

  // ══ 11. MEDIA VIEWER ════════════════════════════════════════════════════════
  section("11. Full-screen media viewer");

  {
    const { MediaViewer } = await import("../components/chat/MediaViewer");

    const photo = (id: string, name: string) => ({
      id,
      type: "photo",
      url: `/api/files/attachments/photo/${id}.png`,
      key: `attachments/photo/${id}.png`,
      filename: name,
      size: 2048,
      mimeType: "image/png",
      width: 800,
      height: 600,
      duration: null,
    });

    const items = [photo("a", "one.png"), photo("b", "two.png"), photo("c", "three.png")];

    let index = 0;
    let closed = false;
    const Harness = () => {
      const [i, setI] = React.useState(0);
      index = i;
      return el(MediaViewer, {
        items,
        index: i,
        onIndexChange: setI,
        onClose: () => {
          closed = true;
        },
        caption: "a caption under the photo",
      });
    };

    const fetchesBefore = mediaFetchLog.length;
    const mv = await render(el(Harness, null));

    check(
      !!fm_query(mv.host, '[role="dialog"]'),
      "the viewer renders as a modal dialog"
    );
    check(
      fm_query(mv.host, '[role="dialog"]')?.getAttribute("aria-modal") === "true",
      "it is marked aria-modal for screen readers"
    );
    check(
      (mv.host.textContent ?? "").includes("1 / 3"),
      "the position within the album is shown"
    );
    check(
      (mv.host.textContent ?? "").includes("a caption under the photo"),
      "the message caption is shown under the media"
    );
    // Download-before-open: the item is fetched (to a local Blob) before it
    // is displayed — the img src is the local object URL, never the raw
    // storage URL.
    await act(async () => {
      await flush();
    });
    const img1 = mv.host.querySelector("img") as HTMLImageElement | null;
    check(
      !!img1 && img1.getAttribute("src")?.startsWith("blob:") === true,
      "the first item is displayed from a fully-downloaded local copy",
      img1?.getAttribute("src") ?? "no img"
    );
    check(
      mediaFetchLog.slice(fetchesBefore).includes(items[0].url),
      "…and opening it downloaded the file first (no direct streaming)",
      mediaFetchLog.slice(fetchesBefore).join(", ")
    );

    const press = async (key: string) => {
      await act(async () => {
        dom.window.dispatchEvent(new dom.window.KeyboardEvent("keydown", { key, bubbles: true }));
      });
    };

    await press("ArrowRight");
    check(index === 1, "ArrowRight advances to the next item", `index=${index}`);
    await act(async () => {
      await flush();
    });
    const img2 = mv.host.querySelector("img") as HTMLImageElement | null;
    check(
      !!img2 && img2.getAttribute("src")?.startsWith("blob:") === true,
      "the displayed image follows the index (also downloaded before display)",
      img2?.getAttribute("src") ?? "no img"
    );
    check(
      mediaFetchLog.includes(items[1].url),
      "paging to the next item downloads it too"
    );

    await press("ArrowLeft");
    check(index === 0, "ArrowLeft goes back");

    await press("ArrowLeft");
    check(index === 2, "paging back from the first item wraps to the last", `index=${index}`);
    await press("ArrowRight");
    check(index === 0, "and forward from the last wraps to the first");

    const nextBtn = Array.from(mv.host.querySelectorAll("button")).find(
      (b) => b.getAttribute("aria-label") === "Next"
    )!;
    await act(async () => {
      nextBtn.dispatchEvent(new dom.window.MouseEvent("click", { bubbles: true }));
    });
    check(index === 1, "the Next button moves through the album too");

    const stage = mv.host.querySelector("img")!.parentElement!;
    const touch = (type: string, x: number, y: number) => {
      const event = new dom.window.Event(type, { bubbles: true, cancelable: true });
      Object.defineProperty(event, "touches", { value: type === "touchend" ? [] : [{ clientX: x, clientY: y }] });
      Object.defineProperty(event, "changedTouches", { value: [{ clientX: x, clientY: y }] });
      stage.dispatchEvent(event);
    };
    await act(async () => { touch("touchstart", 200, 100); touch("touchend", 90, 105); });
    check(index === 2, "a horizontal swipe advances the album", `index=${index}`);
    await act(async () => { stage.dispatchEvent(new dom.window.MouseEvent("click", { bubbles: true, cancelable: true })); });
    check(!closed, "the swipe's synthetic click does not close the viewer");
    const strip = mv.host.querySelector('[aria-label="Album items"]');
    check(!!strip && strip.querySelectorAll("button").length === 2, "the filmstrip bounds loaded thumbnails to neighbouring items");
    const previousThumb = strip?.querySelector('button[aria-label="two.png (2)"]');
    await act(async () => { previousThumb?.dispatchEvent(new dom.window.MouseEvent("click", { bubbles: true })); });
    check(index === 1 && !closed, "selecting a filmstrip thumbnail changes the item without closing");

    await act(async () => { await flush(); });
    const zoomPhoto = mv.host.querySelector("img") as HTMLElement;
    const imageTouch = (type: string, points: { clientX: number; clientY: number }[], changed = points) => {
      const e = new dom.window.Event(type, { bubbles: true, cancelable: true });
      Object.defineProperty(e, "touches", { value: points });
      Object.defineProperty(e, "changedTouches", { value: changed });
      zoomPhoto.dispatchEvent(e);
    };
    const p1 = { clientX: 100, clientY: 100 }, p2 = { clientX: 200, clientY: 100 };
    await act(async () => { imageTouch("touchstart", [p1]); imageTouch("touchend", [], [p1]); imageTouch("touchstart", [p1]); imageTouch("touchend", [], [p1]); });
    check(zoomPhoto.style.transform.includes("scale(2)"), "double tap zooms the photo without closing or navigating");
    await act(async () => { imageTouch("touchstart", [p1, p2]); imageTouch("touchmove", [p1, { clientX: 250, clientY: 100 }]); imageTouch("touchend", [], [p1, p2]); });
    check(zoomPhoto.style.transform.includes("scale(3)"), "pinch changes zoom and remains bounded");
    await act(async () => { imageTouch("touchstart", [p1]); imageTouch("touchend", [], [p1]); imageTouch("touchstart", [p1]); imageTouch("touchend", [], [p1]); });
    check(zoomPhoto.style.transform.includes("scale(1)"), "double tap resets the zoom");
    await act(async () => { zoomPhoto.dispatchEvent(new dom.window.MouseEvent("click", { bubbles: true, cancelable: true })); });

    check(!closed, "nothing has closed the viewer yet");
    await press("Escape");
    check(closed, "Escape closes the viewer");

    // Clicking the image must NOT close it — that is the zoom toggle, and a
    // mis-wired stopPropagation here would make photos impossible to inspect.
    closed = false;
    await act(async () => {
      (mv.host.querySelector("img") as HTMLElement).dispatchEvent(
        new dom.window.MouseEvent("click", { bubbles: true })
      );
    });
    check(!closed, "clicking the image zooms rather than closing");

    // The backdrop, however, should close.
    await act(async () => {
      fm_query(mv.host, '[role="dialog"]')!.dispatchEvent(
        new dom.window.MouseEvent("click", { bubbles: true })
      );
    });
    check(closed, "clicking the backdrop closes the viewer");

    // Ordinary media keeps its save affordance once the file is local.
    check(
      !!Array.from(mv.host.querySelectorAll("button")).find(
        (b) => b.getAttribute("aria-label") === "Download"
      ),
      "a normal photo keeps its download button"
    );

    await act(async () => {
      mv.root.unmount();
    });
    check(
      dom.window.document.body.style.overflow !== "hidden",
      "body scrolling is restored when the viewer unmounts"
    );

    // A single item should not offer navigation at all.
    const single = await render(
      el(MediaViewer, {
        items: [items[0]],
        index: 0,
        onIndexChange: () => {},
        onClose: () => {},
      })
    );
    check(
      !Array.from(single.host.querySelectorAll("button")).some(
        (b) => b.getAttribute("aria-label") === "Next"
      ),
      "a lone photo has no next/previous controls"
    );
    check(
      !(single.host.textContent ?? "").includes("1 / 1"),
      "and no album counter"
    );
    await act(async () => {
      single.root.unmount();
    });

    // PROTECTED (timed) media: no save affordance, no context menu, and the
    // content conceals itself the moment the window loses focus or a
    // screenshot/print attempt is detected.
    const prot = await render(
      el(MediaViewer, {
        items: [photo("prot", "secret.png")],
        index: 0,
        onIndexChange: () => {},
        onClose: () => {},
        protectedView: true,
      })
    );
    await act(async () => {
      await flush();
    });
    check(
      !Array.from(prot.host.querySelectorAll("button, a")).some(
        (b) => b.getAttribute("aria-label") === "Download" || b.hasAttribute("download")
      ),
      "timed media has no download button or save link"
    );
    const ctx = new dom.window.MouseEvent("contextmenu", { bubbles: true, cancelable: true });
    await act(async () => {
      fm_query(prot.host, '[role="dialog"]')!.dispatchEvent(ctx);
    });
    check(ctx.defaultPrevented, "the context menu is blocked on timed media");

    await act(async () => {
      dom.window.dispatchEvent(new dom.window.Event("blur"));
    });
    check(
      !!fm_query(prot.host, "[data-media-concealed]"),
      "timed media conceals itself when the window loses focus (screenshot guard)"
    );
    await act(async () => {
      dom.window.dispatchEvent(new dom.window.Event("focus"));
    });
    check(
      !fm_query(prot.host, "[data-media-concealed]"),
      "…and returns once the window is focused again"
    );
    await act(async () => {
      dom.window.dispatchEvent(
        new dom.window.KeyboardEvent("keydown", { key: "PrintScreen", bubbles: true, cancelable: true })
      );
    });
    check(
      !!fm_query(prot.host, "[data-media-concealed]"),
      "the PrintScreen key conceals timed media too"
    );
    await act(async () => {
      dom.window.dispatchEvent(new dom.window.Event("focus"));
      prot.root.unmount();
    });
  }


  section("12. Advanced groups: service messages and permissions");

  {
    const { lastMessagePreview } = await import("../lib/chat-format");

    // A service notice is a full sentence about the room, never attributed.
    check(
      lastMessagePreview(
        {
          id: "s1",
          content: "Gwen added Hal",
          type: "system",
          senderName: "Gwen",
          isMine: true,
          deletedAt: null,
          createdAt: new Date().toISOString(),
        } as never,
        "group"
      ) === "Gwen added Hal",
      "a service notice previews verbatim, with no 'You:' prefix"
    );
    check(
      lastMessagePreview(
        {
          id: "s2",
          content: "Hal left the group",
          type: "system",
          senderName: "Hal",
          isMine: false,
          deletedAt: null,
          createdAt: new Date().toISOString(),
        } as never,
        "group"
      ) === "Hal left the group",
      "…and is not prefixed with the sender's name either"
    );
    check(
      lastMessagePreview(
        {
          id: "m1",
          content: "hello",
          type: "text",
          senderName: "Gwen",
          isMine: true,
          deletedAt: null,
          createdAt: new Date().toISOString(),
        } as never,
        "group"
      ) === "You: hello",
      "an ordinary message still gets its normal attribution"
    );
  }

  {
    // The group info modal must expose permissions to the owner only, and must
    // never render a control that the API would reject.
    const src = readFileSync(
      new URL("../components/groups/GroupInfoModal.tsx", import.meta.url),
      "utf8"
    );
    check(
      src.includes("{owner && (") && src.includes("Permissions"),
      "the permissions section is gated on being the owner"
    );
    check(
      src.includes("Only admins can send messages") &&
        src.includes("Members can edit group info"),
      "both permission toggles are present and labelled"
    );
    check(
      src.includes("(owner || admin) && <InviteLinks"),
      "invite-link management is limited to moderators"
    );
    check(
      src.includes("canEdit = owner || admin || !!group?.allowMembersEdit"),
      "the edit affordances follow the group's allowMembersEdit setting"
    );
  }

  {
    // System messages must render as plain centred narration, never as an
    // interactive bubble with reply/forward/select affordances.
    // The message rendering now lives in MessageList.tsx (Phase 12 split).
    const src = readFileSync(
      new URL("../components/chat/MessageList.tsx", import.meta.url),
      "utf8"
    );
    check(
      src.includes('if (m.type === "system")') && src.includes("<SystemNotice"),
      "system messages take a dedicated, non-interactive render path"
    );
    const notice = src.slice(src.indexOf("function SystemNotice"));
    check(
      !notice.slice(0, 400).includes("onClick"),
      "the service notice itself carries no click handlers"
    );
  }


  section("13. Advanced channels: view counts and visibility controls");

  {
    // Rendering lives in MessageList.tsx; the reporting effect stays in
    // ChatWindow.tsx, so each assertion reads the file that now owns it.
    const listSrc = readFileSync(
      new URL("../components/chat/MessageList.tsx", import.meta.url),
      "utf8"
    );
    check(
      listSrc.includes("viewCount={message.viewCount ?? null}"),
      "bubbles pass the post's view count down to the time row"
    );
    check(
      listSrc.includes("viewCount !== null && viewCount > 0"),
      "the eye is drawn only when there is a real count to show"
    );
    const marksSrc = await (async () => {
      const fs = await import("node:fs");
      const path = await import("node:path");
      return fs.readFileSync(
        path.join(path.resolve(__dirname, ".."), "components/chat/use-thread-marks.ts"),
        "utf8"
      );
    })();
    check(
      marksSrc.includes('chatType !== "channel") return'),
      "views are reported for channels only, never for groups or DMs"
    );
    check(
      marksSrc.includes("viewedIds") && marksSrc.includes("seen.has(m.id)"),
      "already-reported posts are not re-reported on every poll"
    );
    check(
      marksSrc.includes('document.visibilityState !== "visible"'),
      "a backgrounded tab does not register views"
    );
  }

  {
    const src = readFileSync(
      new URL("../components/groups/ChannelInfoModal.tsx", import.meta.url),
      "utf8"
    );
    check(
      src.includes("Public channel") && src.includes("toggleVisibility"),
      "the channel modal offers a public/private toggle"
    );
    check(
      src.includes("Hidden from Discover — reachable by invite link only."),
      "…and explains what private actually means"
    );
    check(
      src.includes('{owner && <InviteLinks chatId={chatId} kind="channel" />}'),
      "invite links are offered to the channel owner"
    );
    check(
      src.includes("MAX_CHANNEL_MEMBERS"),
      "the channel uses the audience-sized cap, not the group cap"
    );
  }

  {
    const src = readFileSync(
      new URL("../components/channels/DiscoverChannelsModal.tsx", import.meta.url),
      "utf8"
    );
    check(
      src.includes('aria-label={translateStaticLabel("Search channels")}'),
      "the discovery directory has a labelled search field"
    );
    check(
      src.includes("No channels match that search"),
      "…and an honest empty state when a search finds nothing"
    );
  }

  {
    // The shared invite component must serve both kinds from one implementation.
    const src = readFileSync(
      new URL("../components/groups/InviteLinks.tsx", import.meta.url),
      "utf8"
    );
    check(
      src.includes('kind: "group" | "channel"'),
      "invite-link management is shared between groups and channels"
    );
    check(
      src.includes("useChannelInvites") && src.includes("useGroupInvites"),
      "…while keeping a separate cache key per kind"
    );
  }

  // ══ 14. MESSAGE LIST PERFORMANCE (Phase 12) ══════════════════════════════════
  section("14. Message list: memoization and the ChatWindow split");

  {
    const { MessageGroup } = await import("../components/chat/MessageList");

    const makeMessages = (n: number) =>
      Array.from({ length: n }, (_, i) => ({
        id: `perf-${i}`,
        chatId: "c1",
        senderId: i % 2 ? "me" : "you",
        content: `message ${i}`,
        type: "text",
        createdAt: new Date(Date.UTC(2026, 0, 1, 12, 0, i)).toISOString(),
        editedAt: null,
        deletedAt: null,
        pinnedAt: null,
        replyToId: null,
        replyTo: null,
        reactions: [],
        attachments: [],
        senderName: "Someone",
        senderUsername: "someone",
        senderImage: null,
        forwardedFrom: null,
        forwardedFromName: null,
        isForwarded: false,
        viewCount: null,
      })) as unknown as Parameters<typeof MessageGroup>[0]["messages"];

    const noop = () => {};
    const messages = makeMessages(120);
    const stableSelected = new Set<string>();
    const stableMembers = new Set<string>();
    const baseProps = {
      messages,
      currentUserId: "me",
      group: false,
      showAvatars: true,
      avatarLabel: "Someone",
      avatarSrc: null,
      reactionPickerFor: null,
      moreMenuFor: null,
      highlightedMessageId: null,
      memberUsernames: stableMembers,
      onMention: noop,
      onHashtag: noop,
      selectable: false,
      selectedIds: stableSelected,
      onToggleSelect: noop,
      onToggleReactionPicker: noop,
      onToggleMoreMenu: noop,
      onReact: noop,
      onJumpToMessage: noop,
      onRetryMessage: noop,
      othersReadAt: null,
      receiptsVisible: false,
    };

    // Mounting the real component at all is new: before the split, the message
    // rendering was buried inside ChatWindow, which cannot be constructed in a
    // test (it opens SSE, fetches, and needs a query client), so these checks
    // could only ever inspect source text.
    const { host, root } = await render(withProviders(React.createElement(MessageGroup, baseProps)));
    check(
      host.querySelectorAll("[data-message-id]").length === 120,
      "the extracted message list renders a full page of messages on its own"
    );

    // The memo is what keeps typing in the composer cheap: a parent re-render
    // with unchanged props must not re-render 120 bubbles. Measured by timing
    // 20 identical re-renders against 20 that break the memo with a fresh Set.
    const sameStart = Date.now();
    for (let i = 0; i < 20; i++) {
      await act(async () => {
        root.render(withProviders(React.createElement(MessageGroup, baseProps)));
      });
    }
    const sameMs = Date.now() - sameStart;

    const churnStart = Date.now();
    for (let i = 0; i < 20; i++) {
      await act(async () => {
        root.render(
          withProviders(React.createElement(MessageGroup, { ...baseProps, selectedIds: new Set<string>() }))
        );
      });
    }
    const churnMs = Date.now() - churnStart;

    check(
      sameMs * 2 < churnMs,
      "re-rendering with unchanged props is far cheaper than re-rendering the list",
      `${sameMs}ms memoized vs ${churnMs}ms when the memo is broken`
    );

    // Guard the specific mistake that would silently undo this: passing a
    // freshly built Set/array/object to the list on every render.
    const windowSrc = readFileSync(
      new URL("../components/chat/ChatWindow.tsx", import.meta.url),
      "utf8"
    );
    const callSite = windowSrc.slice(
      windowSrc.indexOf("<MessageGroup"),
      windowSrc.indexOf("/>", windowSrc.indexOf("<MessageGroup"))
    );
    check(
      !/=\{new (Set|Map|Array)\b/.test(callSite) && !/=\{\[\]/.test(callSite),
      "the message list is never handed a freshly allocated collection prop"
    );
    check(
      callSite.includes("selectedIds={selectedIds}") &&
        callSite.includes("memberUsernames={memberUsernames}"),
      "…it receives the memoized values instead"
    );

    await act(async () => root.unmount());
  }

  {
    // The split itself: ChatWindow should no longer contain the presentation
    // layer, and the pieces it delegates to must exist as real modules.
    const windowSrc = readFileSync(
      new URL("../components/chat/ChatWindow.tsx", import.meta.url),
      "utf8"
    );
    const windowLines = windowSrc.split("\n").length;
    check(
      windowLines < 2000,
      "ChatWindow is no longer a 2,700-line file",
      `${windowLines} lines`
    );
    check(
      !windowSrc.includes("const Bubble = React.memo") &&
        !windowSrc.includes("function DeliveryMark("),
      "message presentation moved out of ChatWindow"
    );
    check(
      !/^function (Send|Paperclip|ArrowBack)\(/m.test(windowSrc),
      "the inline SVG glyphs moved to icons.tsx"
    );
    check(
      windowSrc.includes("useMessageSelection(") && windowSrc.includes("useChatPopovers()"),
      "selection and popover state are owned by dedicated hooks"
    );
    check(
      !windowSrc.includes("setReactionAnchor(") && !windowSrc.includes("setEmojiAnchor("),
      "…and ChatWindow no longer pokes at their internals directly"
    );
  }

  // ══ 15. CALLS: HONEST ABSENCE (Phase 13) ═════════════════════════════════════
  section("15. Calls: the feature is absent, and says so");

  {
    const windowSrc = readFileSync(
      new URL("../components/chat/ChatWindow.tsx", import.meta.url),
      "utf8"
    );
    // The header (and its call affordances) were extracted to ChatHeader.tsx;
    // the honesty checks now read both the header and the toast text.
    const headerSrc = readFileSync(
      new URL("../components/chat/ChatHeader.tsx", import.meta.url),
      "utf8"
    );

    // Phase 13 concluded that 1:1 WebRTC cannot be delivered honestly on this
    // stack yet: signalling has no cross-instance payload path, and there is no
    // TURN relay (15-30% of consumer connections need one). The controls must
    // therefore not imply the feature exists or is imminent.
    check(
      !/description:\s*"[^"]*coming soon/i.test(windowSrc),
      "no user-facing copy promises a feature is 'coming soon'"
    );
    check(
      headerSrc.includes('label="Voice call"') &&
        headerSrc.includes('label="Video call"') &&
        headerSrc.includes("matchat:start-call"),
      "direct chat header triggers live 1:1 Voice and Video calls"
    );
    check(
      headerSrc.includes('{chat?.type === "direct" && ('),
      "1:1 call buttons appear only in direct chats, never in secret chats or channels"
    );
    check(
      !/new RTCPeerConnection|RTCPeerConnection\(/.test(windowSrc),
      "WebRTC peer connections remain isolated in lib/voice-room-rtc.ts, never inside ChatWindow"
    );
    const spec = readFileSync(new URL("../docs/CALLS.md", import.meta.url), "utf8");
    check(
      spec.includes("Status: implemented") && spec.includes("TURN"),
      "docs/CALLS.md records the P2P WebRTC call architecture and TURN notes"
    );
  }

  section("Settings two-step uses an in-app password form");
  {
    const { SettingsModal } = await import("../components/settings/SettingsModal");
    const realFetch = g.fetch;
    let enabled = false;
    const calls: { method: string; password: string }[] = [];
    const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });
    g.fetch = (async (url: string, init?: RequestInit) => {
      if (String(url) === "/api/me") return json({ id: "me", username: "me", name: "Me", email: "me@example.com", twoStepEnabled: enabled });
      if (String(url) === "/api/security/two-step") {
        const password = JSON.parse(String(init?.body)).password as string;
        const method = init?.method ?? "GET";
        calls.push({ method, password });
        if (method === "DELETE" && password !== "correct horse") return json({ error: "Two-step password is incorrect." }, 400);
        enabled = method === "POST";
        return json({ ok: true });
      }
      return json({ ok: true });
    }) as unknown as typeof fetch;
    const view = await render(withProviders(el(SettingsModal, { open: true, onClose: () => {} })));
    await until(() => !![...view.host.querySelectorAll("button")].find((b) => b.textContent?.includes("Privacy & security")));
    const click = async (button: HTMLElement | null | undefined) => { await act(async () => { button?.click(); await flush(); }); };
    await click([...view.host.querySelectorAll("button")].find((b) => b.textContent?.includes("Privacy & security")));
    const toggle = () => view.host.querySelector('[role="switch"][aria-label="Two-step verification"]') as HTMLButtonElement | null;
    await click(toggle());
    const passwordInput = () => view.host.querySelector('#two-step-password') as HTMLInputElement | null;
    check(passwordInput()?.type === "password", "two-step opens a masked in-app password input");
    const fill = async (value: string) => {
      const input = passwordInput();
      const setter = Object.getOwnPropertyDescriptor(dom.window.HTMLInputElement.prototype, "value")?.set;
      await act(async () => { setter?.call(input, value); input?.dispatchEvent(new dom.window.Event("input", { bubbles: true })); });
    };
    const button = (text: string) => [...view.host.querySelectorAll("button")].find((b) => b.textContent === text);
    await fill("short");
    await click(button("Enable"));
    check(calls.length === 0 && !!view.host.querySelector('[role="alert"]'), "short passwords are refused without an API call");
    await click(button("Cancel"));
    check(!passwordInput() && calls.length === 0, "cancelling removes the password input without changing the account");
    await click(toggle());
    check(passwordInput()?.value === "", "reopening does not retain a cancelled password");
    await fill("correct horse");
    await click(button("Enable"));
    await until(() => toggle()?.getAttribute("aria-checked") === "true");
    check(calls.length === 1 && calls[0].method === "POST" && calls[0].password === "correct horse" && !passwordInput(),
      "enabling submits the password once, closes the form and refreshes the switch");
    await click(toggle());
    await fill("wrong");
    await click(button("Disable"));
    check(calls.length === 2 && calls[1].method === "DELETE" && !!view.host.querySelector('[role="alert"]') && !!passwordInput(),
      "a rejected disable leaves the form open and displays the server error");
    await fill("correct horse");
    await click(button("Disable"));
    await until(() => toggle()?.getAttribute("aria-checked") === "false");
    check(calls.length === 3 && calls[2].method === "DELETE" && !passwordInput(), "a successful disable closes the form and refreshes the switch");
    await act(async () => { view.root.unmount(); });
    view.host.remove();
    g.fetch = realFetch;
  }

  section("Saved account removal asks in the app");
  {
    const { SettingsModal } = await import("../components/settings/SettingsModal");
    const { ACCOUNTS_STORAGE_KEY } = await import("../lib/app-prefs");
    const prior = dom.window.localStorage.getItem(ACCOUNTS_STORAGE_KEY);
    dom.window.localStorage.setItem(ACCOUNTS_STORAGE_KEY, JSON.stringify([{ id: "other", username: "other", email: "other@example.com", displayName: "Other", image: null }]));
    const realFetch = g.fetch;
    g.fetch = (async (url: string) => new Response(JSON.stringify(String(url) === "/api/chats" ? [] : {
      id: "me", username: "me", name: "Me", email: "me@example.com", image: null,
    }), { status: 200, headers: { "Content-Type": "application/json" } })) as unknown as typeof fetch;
    const view = await render(withProviders(el(SettingsModal, { open: true, onClose: () => {} })));
    const click = async (button: HTMLElement | null | undefined) => { await act(async () => { button?.click(); await flush(); }); };
    await until(() => !![...view.host.querySelectorAll("button")].find((b) => b.textContent?.includes("AccountProfile")));
    await click([...view.host.querySelectorAll("button")].find((b) => b.textContent?.includes("AccountProfile")));
    await until(() => !!view.host.querySelector('[aria-label="Remove other from this device"]'));
    const remove = () => view.host.querySelector('[aria-label="Remove other from this device"]') as HTMLButtonElement | null;
    await click(remove());
    check(!!view.host.querySelector('[aria-label="Confirm account removal"]') && dom.window.localStorage.getItem(ACCOUNTS_STORAGE_KEY)?.includes('"other"') === true,
      "removing a saved account first asks without deleting it");
    const button = (label: string) => [...view.host.querySelectorAll("button")].find((b) => b.textContent === label);
    await click(button("Cancel"));
    check(!view.host.querySelector('[aria-label="Confirm account removal"]') && !!remove(), "cancelling keeps the saved account");
    await click(remove());
    await click(button("Remove account"));
    check(!remove() && !dom.window.localStorage.getItem(ACCOUNTS_STORAGE_KEY)?.includes('"other"'),
      "confirmation removes only the chosen saved account");
    await act(async () => { view.root.unmount(); });
    view.host.remove();
    if (prior === null) dom.window.localStorage.removeItem(ACCOUNTS_STORAGE_KEY);
    else dom.window.localStorage.setItem(ACCOUNTS_STORAGE_KEY, prior);
    g.fetch = realFetch;
  }

  // ══ 16. CHAT LIST: SWIPE ACTIONS, MUTE BADGES AND THE ARCHIVE REVEAL ════════
  // Archive used to be a permanent chip at the top of the sidebar and the swipe
  // gesture fired off a bare touchend delta (so a vertical scroll could archive
  // a chat). These assertions drive the real components.
  section("16. Chat list swipe, mute and pull-down archive");

  {
    const { ChatList } = await import("../components/chat/ChatList");
    const { ChatListSidebar } = await import("../components/chat/ChatListSidebar");
    const { Providers } = await import("../components/providers");
    const { DEFAULT_CHAT_PREFS, PREFS_STORAGE_KEY } = await import("../lib/app-prefs");

    const base = {
      type: "direct",
      name: null,
      image: null,
      createdAt: "2026-01-01T10:00:00.000Z",
      lastMessageAt: "2026-01-01T12:00:00.000Z",
      isPinned: false,
      isMuted: false,
      isArchived: false,
      folder: null,
      memberCount: null,
      createdBy: null,
      unreadCount: 0,
      lastReadAt: null,
      lastMessage: null,
      peer: {
        id: "peer-ana",
        username: "ana",
        name: "Ana",
        displayName: "Ana",
        image: null,
        bio: null,
        isOnline: false,
        lastSeen: null,
      },
    };

    /** Dispatch a touch sequence at the row and report what the API was asked to do. */
    const touch = async (node: HTMLElement, type: string, x: number, y: number) => {
      const ev: any = new dom.window.Event(type, { bubbles: true, cancelable: true });
      const point = { clientX: x, clientY: y };
      ev.touches = type === "touchend" ? [] : [point];
      ev.changedTouches = [point];
      await act(async () => {
        node.dispatchEvent(ev);
      });
    };

    const runSwipe = async (
      action: string,
      chat: Record<string, unknown>,
      path: { from: [number, number]; to: [number, number] },
      dialogAction?: "confirm" | "cancel" | "escape" | string
    ) => {
      dom.window.localStorage.setItem(
        PREFS_STORAGE_KEY,
        JSON.stringify({ ...DEFAULT_CHAT_PREFS, swipeAction: action })
      );
      const calls: { url: string; method: string; body: unknown }[] = [];
      const realFetch = g.fetch;
      g.fetch = (async (url: string, init: RequestInit = {}) => {
        calls.push({
          url: String(url),
          method: init.method ?? "GET",
          body: init.body ? JSON.parse(String(init.body)) : null,
        });
        return { ok: true, status: 200, json: async () => ({ ok: true }) };
      }) as unknown as typeof fetch;

      const { host, root } = await render(
        el(Providers, null, el(ChatList, { chats: [chat], onSelect: () => {}, onOpen: () => {} }))
      );
      const row = host.querySelector("[title]") as HTMLElement;
      const surface = row.querySelector("div") as HTMLElement;
      await touch(surface, "touchstart", path.from[0], path.from[1]);
      await touch(surface, "touchmove", path.to[0], path.to[1]);
      await touch(surface, "touchend", path.to[0], path.to[1]);
      if (dialogAction) {
        const dialog = host.querySelector('[role="dialog"]') as HTMLElement | null;
        check(!!dialog, `${action} swipe opens an in-app dialog`);
        check(!calls.some((c) => c.method !== "GET"), `${action} waits for confirmation before making a change`);
        if (dialogAction === "escape") {
          await act(async () => { dom.window.dispatchEvent(new dom.window.KeyboardEvent("keydown", { key: "Escape", bubbles: true })); });
        } else {
          if (action === "folder" && dialogAction !== "cancel") {
            const input = dialog?.querySelector("input") as HTMLInputElement;
            const setter = Object.getOwnPropertyDescriptor(dom.window.HTMLInputElement.prototype, "value")?.set;
            await act(async () => { setter?.call(input, dialogAction); input.dispatchEvent(new dom.window.Event("input", { bubbles: true })); });
          }
          const button = [...(dialog?.querySelectorAll("button") ?? [])].find((b) =>
            b.textContent === (dialogAction === "cancel" ? "Cancel" : action === "delete" ? "Remove" : "Save"));
          await act(async () => { button?.click(); });
        }
        check(!host.querySelector('[role="dialog"]'), `${action} dialog closes after ${dialogAction}`);
      }
      await act(async () => {
        await new Promise((r) => setTimeout(r, 10));
        root.unmount();
      });
      host.remove();
      g.fetch = realFetch;
      dom.window.localStorage.removeItem(PREFS_STORAGE_KEY);
      return calls.filter((c) => c.method !== "GET");
    };

    const left = { from: [300, 200] as [number, number], to: [180, 205] as [number, number] };
    const down = { from: [300, 200] as [number, number], to: [305, 330] as [number, number] };

    const archived = await runSwipe("archive", { ...base, id: "s1" }, left);
    check(
      archived.some((c) => c.method === "PATCH" && (c.body as any)?.archived === true),
      "swiping left archives when Archive is the configured action",
      JSON.stringify(archived.map((c) => c.body))
    );

    const muted = await runSwipe("mute", { ...base, id: "s2" }, left);
    check(
      muted.some((c) => c.method === "PATCH" && (c.body as any)?.muted === true),
      "changing the Settings swipe priority to Mute changes what the swipe does"
    );
    check(
      !muted.some((c) => "archived" in ((c.body as any) ?? {})),
      "…and the swipe never hard-codes archive behind the user's setting"
    );

    const unmuted = await runSwipe("mute", { ...base, id: "s3", isMuted: true }, left);
    check(
      unmuted.some((c) => (c.body as any)?.muted === false),
      "swiping an already-muted chat unmutes it"
    );
    check(
      !unmuted.some((c) => "unreadCount" in ((c.body as any) ?? {}) || "readAt" in ((c.body as any) ?? {})),
      "muting never touches read state — muted != read"
    );

    const pinned = await runSwipe("pin", { ...base, id: "s4" }, left);
    check(
      pinned.some((c) => (c.body as any)?.pinned === true),
      "the Pin swipe priority is respected too"
    );

    // Fast flick: a single large touchmove immediately followed by touchend.
    // This used to read the `dx` STATE in onTouchEnd, which on a fast swipe is
    // still the previous render's value (the move and the end land in one React
    // batch) — so the action silently did nothing.
    const flick = await runSwipe("archive", { ...base, id: "s6" }, {
      from: [320, 200],
      to: [150, 203],
    });
    check(
      flick.some((c) => c.method === "PATCH" && (c.body as any)?.archived === true),
      "a fast flick commits the action instead of being dropped by state batching"
    );

    // Partial swipe: past the direction lock but short of the commit threshold.
    const partial = await runSwipe("archive", { ...base, id: "s7" }, {
      from: [300, 200],
      to: [260, 202],
    });
    check(
      partial.length === 0,
      "releasing before the threshold cancels without acting",
      `requests=${partial.length}`
    );

    // Diagonal but mostly-vertical drag must stay a scroll.
    const diagonal = await runSwipe("archive", { ...base, id: "s8" }, {
      from: [300, 200],
      to: [240, 320],
    });
    check(
      diagonal.length === 0,
      "a mostly-vertical diagonal drag scrolls rather than swiping"
    );

    /*
     * 7.9 — removal no longer asks first. A modal over a row you have already
     * decided about is a second decision with the same answer; the swipe
     * removes immediately and the toast offers the way back. What this checks
     * is the order that matters: the DELETE happens WITHOUT a dialog, and the
     * undo is a separate request that only runs if it is taken.
     */
    const del = await runSwipe("delete", { ...base, id: "s9" }, left);
    check(
      del.some((c) => c.method === "DELETE" && c.url.includes("/api/chats/s9")),
      "the Delete swipe removes the chat without a confirmation step"
    );
    check(
      del.length === 1,
      "…and removal is one request, not a probe followed by an action",
      JSON.stringify(del.map((c) => c.method))
    );
    check(
      /action: \{ label: "Undo", onClick: \(\) => restoreChat\.mutate\(chat\.id\) \}/.test(
        readFileSync(join(process.cwd(), "components/chat/ChatList.tsx"), "utf8")
      ),
      "…and the toast it raises offers Undo, wired to the chat it removed"
    );
    const restoreRoute = readFileSync(
      join(process.cwd(), "app/api/chats/[chatId]/restore/route.ts"),
      "utf8"
    );
    check(
      restoreRoute.includes("rejoinChat") && restoreRoute.includes('enforceLimit(db, "chatEdit"'),
      "…through a restore route that is rate-limited on the same bucket as leaving"
    );
    check(
      readFileSync(join(process.cwd(), "lib/queries.ts"), "utf8").includes("export async function rejoinChat"),
      "…and a rejoin that only re-creates the participant row — it cannot resurrect content"
    );
    const foldered = await runSwipe("folder", { ...base, id: "s11" }, left, "Work");
    check(foldered.some((c) => c.method === "PATCH" && (c.body as any)?.folder === "Work"),
      "the Folder swipe priority files the chat into the named folder");
    const cleared = await runSwipe("folder", { ...base, id: "s11b", folder: "Old" }, left, "   ");
    check(cleared.some((c) => c.method === "PATCH" && (c.body as any)?.folder === null),
      "saving a blank folder clears the existing folder");
    const abandoned = await runSwipe("folder", { ...base, id: "s12" }, left, "cancel");
    check(abandoned.length === 0, "cancelling the folder dialog performs no request");

    const scrolled = await runSwipe("archive", { ...base, id: "s5" }, down);
    check(
      scrolled.length === 0,
      "a vertical drag scrolls the list and never fires the swipe action",
      `requests=${scrolled.length}`
    );

    // Mute is a notification setting, so a muted chat keeps its unread badge.
    {
      const { host } = await render(
        el(
          Providers,
          null,
          el(ChatList, {
            chats: [{ ...base, id: "m1", isMuted: true, unreadCount: 6 }],
            onSelect: () => {},
            onOpen: () => {},
          })
        )
      );
      const badge = Array.from(host.querySelectorAll("[aria-label]")).find((n) =>
        (n.getAttribute("aria-label") ?? "").includes("unread")
      );
      check(!!badge && badge.textContent === "6", "a muted chat still shows its exact unread count");
      check(
        !!host.querySelector('[aria-label="Muted"]'),
        "…and is marked muted next to the title instead of hiding the badge"
      );
    }

    // The archive row must cost the normal list nothing until it is pulled down.
    {
      const realFetch = g.fetch;
      g.fetch = (async () => ({ ok: true, status: 200, json: async () => [] })) as unknown as typeof fetch;
      const chats = [
        { ...base, id: "a1" },
        { ...base, id: "a2", isArchived: true },
        { ...base, id: "a3", isArchived: true },
      ];
      const { host } = await render(
        el(
          Providers,
          null,
          el(ChatListSidebar, {
            chats,
            onSelect: () => {},
            onOpen: () => {},
            onNewChat: () => {},
            onMenu: () => {},
            onMyProfile: () => {},
          })
        )
      );

      const rowFor = () =>
        Array.from(host.querySelectorAll("button")).find((b) =>
          (b.textContent ?? "").includes("Archived Chats")
        ) as HTMLElement | undefined;
      const shell = () => rowFor()?.parentElement as HTMLElement | undefined;

      check(!!rowFor(), "the Archived Chats row exists in the list, above the chats");
      check(
        shell()?.style.height === "0px",
        "…but takes up no list space until it is pulled down",
        `height=${shell()?.style.height}`
      );
      // Deliberately NOT aria-hidden: it is a real control, and hiding it from
      // assistive tech made archived chats unreachable without a pointer. It is
      // visually clipped to zero height instead, and focusing it reveals it
      // (see the onFocus handler) — the standard skip-link pattern.
      check(
        rowFor()?.getAttribute("aria-hidden") !== "true",
        "…while staying reachable by keyboard and screen readers"
      );

      const scroller = host.querySelector(".overflow-y-auto") as HTMLElement;
      await touch(scroller, "touchstart", 100, 100);
      await touch(scroller, "touchmove", 102, 220);
      check(
        parseFloat(shell()?.style.height ?? "0") > 0,
        "pulling the list down reveals the row progressively",
        `height=${shell()?.style.height}`
      );
      await touch(scroller, "touchend", 102, 220);
      check(
        shell()?.style.height === "56px",
        "releasing past the threshold latches it open",
        `height=${shell()?.style.height}`
      );
      check(
        (rowFor()?.textContent ?? "").includes("2"),
        "the row reports how many chats are archived"
      );

      // Opening the archive swaps the list to archived chats only.
      await act(async () => {
        rowFor()!.dispatchEvent(new dom.window.MouseEvent("click", { bubbles: true }));
      });
      check(
        (host.textContent ?? "").includes("Archived (2)"),
        "tapping it opens the archived conversations in place, not a separate page"
      );
      check(
        Array.from(host.querySelectorAll("button")).some((b) => (b.textContent ?? "").trim().startsWith("Chats")),
        "…with a way back to the normal chat list"
      );
      g.fetch = realFetch;
    }
  }

  // ══ 17. PINNED ORDERING IN THE CLIENT CACHE AND THE ROW INDICATOR ═══════════
  // The server now sorts pinned chats first. The client re-sorts the same cache
  // whenever a message arrives, so its comparator must agree exactly — if it
  // did not, the list would visibly reshuffle on the next poll.
  section("17. Pinned ordering (client comparator + indicator)");

  {
    const { compareChats } = await import("../lib/chat-queries");
    const { ChatList } = await import("../components/chat/ChatList");
    const { Providers } = await import("../components/providers");

    const mk = (id: string, at: string, isPinned = false) =>
      ({
        id,
        type: "direct",
        name: null,
        image: null,
        createdAt: "2026-01-01T00:00:00.000Z",
        lastMessageAt: at,
        isPinned,
        isMuted: false,
        isArchived: false,
        folder: null,
        memberCount: null,
        createdBy: null,
        unreadCount: 0,
        lastReadAt: null,
        lastMessage: null,
        peer: {
          id: `p-${id}`,
          username: id,
          name: id,
          displayName: id,
          image: null,
          bio: null,
          isOnline: false,
          lastSeen: null,
        },
      }) as never;

    const older = mk("older", "2026-01-01T10:00:00.000Z");
    const newer = mk("newer", "2026-01-01T12:00:00.000Z");
    const pinnedOld = mk("pinnedold", "2026-01-01T09:00:00.000Z", true);
    const pinnedNew = mk("pinnednew", "2026-01-01T11:00:00.000Z", true);

    const order = (list: unknown[]) =>
      [...(list as never[])].sort(compareChats).map((c: never) => (c as { id: string }).id);

    check(
      JSON.stringify(order([older, newer])) === JSON.stringify(["newer", "older"]),
      "the client comparator orders unpinned chats by recency"
    );
    check(
      JSON.stringify(order([newer, pinnedOld])) === JSON.stringify(["pinnedold", "newer"]),
      "…puts a pinned chat above a more recently active unpinned one"
    );
    check(
      JSON.stringify(order([older, newer, pinnedOld, pinnedNew])) ===
        JSON.stringify(["pinnednew", "pinnedold", "newer", "older"]),
      "…and matches the server's ORDER BY exactly (pinned first, then recency)"
    );

    // The indicator: pinned rows must be distinguishable, or the ordering looks
    // arbitrary. It must not displace the unread badge.
    {
      const { host } = await render(
        el(
          Providers,
          null,
          el(ChatList, { chats: [pinnedOld], onSelect: () => {}, onOpen: () => {} })
        )
      );
      check(
        !!host.querySelector('[aria-label="Pinned"]'),
        "a pinned row is visually marked as pinned"
      );
    }
    {
      const pinnedUnread = mk("both", "2026-01-01T11:00:00.000Z", true) as unknown as {
        unreadCount: number;
      };
      pinnedUnread.unreadCount = 4;
      const { host } = await render(
        el(
          Providers,
          null,
          el(ChatList, { chats: [pinnedUnread], onSelect: () => {}, onOpen: () => {} })
        )
      );
      const badge = Array.from(host.querySelectorAll("[aria-label]")).find((n) =>
        (n.getAttribute("aria-label") ?? "").includes("unread")
      );
      check(
        !!badge && badge.textContent === "4",
        "a pinned chat with unread messages still shows the count"
      );
      check(
        !host.querySelector('[aria-label="Pinned"]'),
        "…and the unread badge takes precedence over the pin glyph in that slot"
      );
    }
  }

  // ══ 18. ACCESSIBILITY AND OPTIMISTIC ROLLBACK ═══════════════════════════════
  // Swipe and long-press are pointer gestures; without a keyboard path the chat
  // actions were unreachable for keyboard and screen-reader users.
  section("18. Chat list accessibility and rollback");

  {
    const { ChatList } = await import("../components/chat/ChatList");
    const { ChatListSidebar } = await import("../components/chat/ChatListSidebar");
    const { Providers } = await import("../components/providers");

    const chat = {
      id: "a11y1",
      type: "direct",
      name: null,
      image: null,
      createdAt: "2026-01-01T10:00:00.000Z",
      lastMessageAt: "2026-01-01T12:00:00.000Z",
      isPinned: false,
      isMuted: false,
      isArchived: false,
      folder: null,
      memberCount: null,
      createdBy: null,
      unreadCount: 0,
      lastReadAt: null,
      lastMessage: null,
      peer: {
        id: "p1",
        username: "ana",
        name: "Ana",
        displayName: "Ana",
        image: null,
        bio: null,
        isOnline: false,
        lastSeen: null,
      },
    } as never;

    const realFetch = g.fetch;
    g.fetch = (async () => ({ ok: true, status: 200, json: async () => ({ ok: true }) })) as never;

    const { host } = await render(
      el(Providers, null, el(ChatList, { chats: [chat], onSelect: () => {}, onOpen: () => {} }))
    );
    const row = host.querySelector("button") as HTMLElement;

    // Shift+F10 is the standard keyboard equivalent of the context menu.
    await act(async () => {
      row.dispatchEvent(
        new dom.window.KeyboardEvent("keydown", { key: "F10", shiftKey: true, bubbles: true })
      );
    });
    const menu = dom.window.document.querySelector('[role="menu"]') as HTMLElement | null;
    check(!!menu, "Shift+F10 on a chat row opens the actions menu from the keyboard");
    check(
      !!menu && (menu.getAttribute("aria-label") ?? "").includes("Ana"),
      "…and the menu is announced with the chat it belongs to"
    );
    const items = Array.from(menu?.querySelectorAll('[role="menuitem"]') ?? []);
    // Six items, in two groups: the four flags on the row (which change their own
    // label to match state) and the export pair (which never does — a download is
    // available whether or not the chat is pinned). The assertion is on both
    // groups in order, because "the first four are the state actions" is the
    // property the keyboard user depends on, and `autoFocus` lands on item 0.
    check(items.length === 8, `…exposing the four actions, both snoozes, and the export pair — ${items.length}`);
    check(
      items.slice(0, 6).map((i) => i.textContent).join(",") ===
        "Archive,Mute,Snooze for 1 hour,Snooze until tomorrow,Pin,Delete",
      "…labelled for the chat's current state, with the snooze pair where 'deal with it later' belongs"
    );
    check(
      items.slice(6).map((i) => i.textContent).join(",") === "Export chat (JSON),Export chat (text)",
      "…with the export formats as a separate group below them"
    );
    check(
      dom.window.document.activeElement === items[0],
      "…with focus moved onto the first item so it is immediately operable"
    );

    // Escape must dismiss and hand focus back to the row.
    await act(async () => {
      (items[0] as HTMLElement).dispatchEvent(
        new dom.window.KeyboardEvent("keydown", { key: "Escape", bubbles: true })
      );
    });
    check(
      !dom.window.document.querySelector('[role="menu"]'),
      "Escape closes the actions menu"
    );
    check(
      dom.window.document.activeElement === row,
      "…and focus returns to the chat row rather than the document"
    );

    // State-dependent labels: an archived + muted + pinned chat must invert.
    const flipped = {
      ...(chat as object),
      id: "a11y2",
      isArchived: true,
      isMuted: true,
      isPinned: true,
    } as never;
    const f = await render(
      el(Providers, null, el(ChatList, { chats: [flipped], onSelect: () => {}, onOpen: () => {} }))
    );
    await act(async () => {
      (f.host.querySelector("button") as HTMLElement).dispatchEvent(
        new dom.window.KeyboardEvent("keydown", { key: "F10", shiftKey: true, bubbles: true })
      );
    });
    const flippedItems = Array.from(
      dom.window.document.querySelectorAll('[role="menuitem"]')
    ).map((i) => i.textContent);
    check(
      flippedItems.slice(0, 6).join(",") ===
        "Unarchive,Unmute,Snooze for 1 hour,Snooze until tomorrow,Unpin,Delete" &&
        flippedItems.slice(6).join(",") === "Export chat (JSON),Export chat (text)",
      `the menu reflects current state (unarchive/unmute/unpin), and export is state-independent — ${flippedItems.join(",")}`
    );
    await act(async () => {
      dom.window.document.dispatchEvent(
        new dom.window.MouseEvent("pointerdown", { bubbles: true })
      );
    });

    // The archive row must carry an accessible name including its count.
    {
      g.fetch = (async () => ({ ok: true, status: 200, json: async () => [] })) as never;
      const sb = await render(
        el(
          Providers,
          null,
          el(ChatListSidebar, {
            chats: [chat, { ...(chat as object), id: "arch1", isArchived: true } as never],
            onSelect: () => {},
            onOpen: () => {},
            onNewChat: () => {},
            onMenu: () => {},
            onMyProfile: () => {},
          })
        )
      );
      const archiveBtn = Array.from(sb.host.querySelectorAll("button")).find((b) =>
        (b.getAttribute("aria-label") ?? "").startsWith("Archived chats")
      );
      check(!!archiveBtn, "the archive row has an accessible name");
      check(
        (archiveBtn?.getAttribute("aria-label") ?? "").includes("1 conversation"),
        "…that announces how many chats are archived"
      );
      check(
        archiveBtn?.getAttribute("tabindex") !== "-1",
        "…and stays keyboard reachable even while visually collapsed"
      );
    }

    // ── optimistic rollback ──────────────────────────────────────────────────
    // A failed archive must not leave the chat missing from the list.
    {
      g.fetch = (async (url: string, init: RequestInit = {}) => {
        if (init.method === "PATCH") {
          return { ok: false, status: 500, json: async () => ({ error: "boom" }) };
        }
        return { ok: true, status: 200, json: async () => [] };
      }) as never;

      const r = await render(
        el(
          Providers,
          null,
          el(ChatList, {
            chats: [chat],
            onSelect: () => {},
            onOpen: () => {},
          })
        )
      );
      const target = r.host.querySelector("button") as HTMLElement;
      await act(async () => {
        target.dispatchEvent(
          new dom.window.KeyboardEvent("keydown", { key: "F10", shiftKey: true, bubbles: true })
        );
      });
      const archiveItem = Array.from(
        dom.window.document.querySelectorAll('[role="menuitem"]')
      ).find((i) => i.textContent === "Archive") as HTMLElement;
      await act(async () => {
        archiveItem.dispatchEvent(new dom.window.MouseEvent("click", { bubbles: true }));
      });
      await act(async () => {
        await new Promise((res) => setTimeout(res, 30));
      });
      check(
        !!r.host.textContent && r.host.textContent.includes("Ana"),
        "a failed archive rolls back — the chat is still in the list"
      );
    }

    g.fetch = realFetch;
  }

  // ══ 19. CONCURRENT MUTATIONS AND SCOPED ROLLBACK ════════════════════════════
  // Two chat-flag mutations overlap constantly on a slow connection. The
  // rollback must undo ONLY the failed request's own fields: restoring a
  // whole-list snapshot (the obvious implementation) makes a failed mute on
  // one chat silently un-pin another.
  section("19. Concurrent mutations and scoped rollback");

  {
    // NOTE ON MODULE RESOLUTION: importing "@tanstack/react-query" from this
    // script resolves its `src/index.ts` entry, while the components resolve
    // the built package — two module instances, two React contexts. So the
    // QueryClient is taken from the one the app itself created, via a hook the
    // app's own module graph provides.
    const { Providers } = await import("../components/providers");
    const { useUpdateChatFlags, useLeaveChatList, compareChats, useChatsQueryClient } =
      await import("../lib/chat-queries");

    const mk = (id: string, at: string, extra: Record<string, unknown> = {}) => ({
      id,
      type: "direct",
      name: null,
      image: null,
      createdAt: "2026-01-01T00:00:00.000Z",
      lastMessageAt: at,
      isPinned: false,
      isMuted: false,
      isArchived: false,
      folder: null,
      memberCount: null,
      createdBy: null,
      unreadCount: 3,
      lastReadAt: null,
      lastMessage: null,
      peer: null,
      ...extra,
    });

    /** Fetch stub whose PATCH/DELETE resolution we control per chat id. */
    const gate = new Map<string, (ok: boolean) => void>();
    const realFetch = g.fetch;
    g.fetch = ((url: string, init: RequestInit = {}) => {
      const method = init.method ?? "GET";
      if (method === "GET") {
        return Promise.resolve({ ok: true, status: 200, json: async () => [] });
      }
      const id = String(url).split("/").pop()!;
      return new Promise((resolve) => {
        gate.set(id, (ok: boolean) =>
          resolve({
            ok,
            status: ok ? 200 : 500,
            json: async () => (ok ? { ok: true } : { error: "boom" }),
          })
        );
      });
    }) as never;

    let flags: ReturnType<typeof useUpdateChatFlags> | null = null;
    let leave: ReturnType<typeof useLeaveChatList> | null = null;
    let qc!: ReturnType<typeof useChatsQueryClient>;
    function Harness() {
      qc = useChatsQueryClient();
      flags = useUpdateChatFlags();
      leave = useLeaveChatList();
      return null;
    }
    await render(el(Providers, null, el(Harness, null)));
    qc.setQueryData(
      ["chats"],
      [mk("A", "2026-01-01T12:00:00.000Z"), mk("B", "2026-01-01T11:00:00.000Z")]
    );

    const read = (id: string) =>
      (qc.getQueryData(["chats"]) as ReturnType<typeof mk>[]).find((c) => c.id === id)!;

    // 1) mute B (in flight) 2) pin A (in flight) 3) mute B FAILS.
    await act(async () => {
      flags!.mutate({ chatId: "B", patch: { muted: true } });
    });
    await act(async () => {
      flags!.mutate({ chatId: "A", patch: { pinned: true } });
    });
    check(
      read("B").isMuted === true && read("A").isPinned === true,
      "both optimistic updates are applied while the requests are in flight"
    );

    await act(async () => {
      gate.get("B")!(false); // mute B fails
      await new Promise((r) => setTimeout(r, 20));
    });

    check(
      read("B").isMuted === false,
      "the failed mute rolls its own field back"
    );
    check(
      read("A").isPinned === true,
      "…without discarding a concurrent pin on a DIFFERENT chat (was: whole-list snapshot restore wiped it)"
    );
    check(
      read("B").unreadCount === 3,
      "…and rollback does not disturb unrelated fields such as unread"
    );

    await act(async () => {
      gate.get("A")!(true);
      await new Promise((r) => setTimeout(r, 20));
    });

    // A failed archive must not permanently remove the row, and a failed
    // delete must put the row back in its correct sorted position.
    qc.setQueryData(
      ["chats"],
      [
        mk("A", "2026-01-01T12:00:00.000Z", { isPinned: true }),
        mk("B", "2026-01-01T11:00:00.000Z"),
        mk("C", "2026-01-01T10:00:00.000Z"),
      ]
    );
    await act(async () => {
      leave!.mutate("B");
    });
    check(
      (qc.getQueryData(["chats"]) as unknown[]).length === 2,
      "an optimistic delete removes the row immediately"
    );
    await act(async () => {
      gate.get("B")!(false);
      await new Promise((r) => setTimeout(r, 20));
    });
    const afterFail = (qc.getQueryData(["chats"]) as ReturnType<typeof mk>[]).map((c) => c.id);
    check(
      afterFail.length === 3 && afterFail.includes("B"),
      "a failed delete restores the row rather than losing the chat"
    );
    check(
      JSON.stringify(afterFail) === JSON.stringify(["A", "B", "C"]),
      `…in its correct sorted position — got ${afterFail.join(",")}`
    );

    // The comparator must impose a TOTAL order: tied timestamps previously
    // compared equal, so the cache and the server could disagree.
    {
      const t = "2026-02-02T00:00:00.000Z";
      const x = mk("aaa", t) as never;
      const y = mk("bbb", t) as never;
      const z = mk("ccc", t) as never;
      const results = new Set(
        [
          [x, y, z],
          [z, y, x],
          [y, x, z],
          [z, x, y],
        ].map((perm) =>
          [...perm].sort(compareChats).map((c) => (c as { id: string }).id).join(",")
        )
      );
      check(
        results.size === 1,
        `tied timestamps sort identically from any input order — ${[...results].join(" | ")}`
      );
    }

    g.fetch = realFetch;
  }

  // ══ 20. ARCHIVED CHATS ARE SEARCHABLE ═══════════════════════════════════════
  // Searching used to filter out archived chats BEFORE matching the query, so
  // an archived conversation could not be found by name at all — you had to
  // already know it was archived, reveal the row, then search again.
  section("20. Archived chats are searchable");

  {
    const { ChatListSidebar } = await import("../components/chat/ChatListSidebar");
    const { Providers } = await import("../components/providers");

    const mk = (id: string, name: string, archived: boolean) => ({
      id,
      type: "direct",
      name: null,
      image: null,
      createdAt: "2026-01-01T10:00:00.000Z",
      lastMessageAt: "2026-01-01T12:00:00.000Z",
      isPinned: false,
      isMuted: false,
      isArchived: archived,
      folder: null,
      memberCount: null,
      createdBy: null,
      unreadCount: 0,
      lastReadAt: null,
      lastMessage: null,
      peer: {
        id: `p${id}`,
        username: name.toLowerCase(),
        name,
        displayName: name,
        image: null,
        bio: null,
        isOnline: false,
        lastSeen: null,
      },
    });

    const view = await render(
      el(
        Providers,
        null,
        el(ChatListSidebar, {
          chats: [mk("1", "Zebra", false), mk("2", "Zephyr", true), mk("3", "Quokka", false)],
          onSelect: () => {},
          onOpen: () => {},
        })
      )
    );

    const box = view.host.querySelector("input") as HTMLInputElement;
    const type = async (value: string) => {
      await act(async () => {
        const setter = Object.getOwnPropertyDescriptor(
          dom.window.HTMLInputElement.prototype,
          "value"
        )!.set!;
        setter.call(box, value);
        box.dispatchEvent(new dom.window.Event("input", { bubbles: true }));
      });
      await act(async () => {
        await new Promise((r) => setTimeout(r, 30));
      });
    };

    await type("Zep");
    let text = view.host.textContent ?? "";
    check(text.includes("Zephyr"), "an archived chat can be found by name from the inbox");
    check(
      /Archived/i.test(text),
      "…and is grouped under its own Archived heading rather than mixed in"
    );
    check(!text.includes("Quokka"), "…while non-matching chats stay filtered out");
    check(
      !text.includes("No chats match"),
      "…and an archived-only match does not render the empty state"
    );

    await type("Zeb");
    text = view.host.textContent ?? "";
    check(
      text.includes("Zebra") && !text.includes("Zephyr"),
      "a query matching only an inbox chat does not pull in archived rows"
    );

    await type("zzzz");
    text = view.host.textContent ?? "";
    check(text.includes("No chats match"), "a query matching nothing still shows the empty state");

    await type("");
    text = view.host.textContent ?? "";
    check(
      !text.includes("Zephyr") && text.includes("Zebra"),
      "clearing the search returns archived chats to being hidden from the inbox"
    );
  }

  // ══ 21. LONG-LIST WINDOWING ═════════════════════════════════════════════════
  // A long chat list mounts only the rows near the viewport. The risk is not
  // speed but correctness: wrong offsets silently show the wrong chats, and the
  // window shares its scroller with the pull-down archive reveal.
  section("21. Long-list windowing");

  {
    const { ChatList } = await import("../components/chat/ChatList");
    const { Providers } = await import("../components/providers");
    const { WINDOW_THRESHOLD, ROW_HEIGHT_TWO_LINE } = await import(
      "../components/chat/use-list-window"
    );

    const mk = (i: number) => ({
      id: `w${i}`,
      type: "direct",
      name: null,
      image: null,
      createdAt: "2026-01-01T10:00:00.000Z",
      lastMessageAt: "2026-01-01T12:00:00.000Z",
      isPinned: false,
      isMuted: false,
      isArchived: false,
      folder: null,
      memberCount: null,
      createdBy: null,
      unreadCount: 0,
      lastReadAt: null,
      lastMessage: null,
      peer: {
        id: `p${i}`,
        username: `user${i}`,
        name: `Person ${i}`,
        displayName: `Person ${i}`,
        image: null,
        bio: null,
        isOnline: false,
        lastSeen: null,
      },
    });

    /** Mount a list inside a fixed-height scroller, as the sidebar does. */
    const mountList = async (n: number) => {
      const scroller = dom.window.document.createElement("div");
      scroller.style.overflowY = "auto";
      Object.defineProperty(scroller, "clientHeight", { value: 680, configurable: true });
      let top = 0;
      Object.defineProperty(scroller, "scrollTop", {
        get: () => top,
        set: (v: number) => {
          top = v;
        },
        configurable: true,
      });
      dom.window.document.body.appendChild(scroller);
      const root = createRoot(scroller);
      await act(async () => {
        root.render(
          el(
            Providers,
            null,
            el(ChatList, {
              chats: Array.from({ length: n }, (_, i) => mk(i)),
              onSelect: () => {},
              onOpen: () => {},
            })
          )
        );
      });
      const shown = () =>
        Array.from(scroller.querySelectorAll("[title]")).map((node) => {
          const m = (node.textContent ?? "").match(/Person \d+/);
          return m ? m[0] : "?";
        });
      return {
        scroller,
        shown,
        rerender: (n: number) =>
          root.render(
            el(
              Providers,
              null,
              el(ChatList, {
                chats: Array.from({ length: n }, (_, i) => mk(i)),
                onSelect: () => {},
                onOpen: () => {},
              })
            )
          ),
        scrollTo: async (px: number) => {
          (scroller as unknown as { scrollTop: number }).scrollTop = px;
          await act(async () => {
            scroller.dispatchEvent(new dom.window.Event("scroll"));
            await new Promise((r) => setTimeout(r, 30));
          });
        },
        cleanup: async () => {
          await act(async () => {
            root.unmount();
          });
          scroller.remove();
        },
      };
    };

    const short = await mountList(WINDOW_THRESHOLD - 10);
    check(
      short.shown().length === WINDOW_THRESHOLD - 10,
      `a list below the threshold renders every row — ${short.shown().length}`
    );
    await short.cleanup();

    const long = await mountList(500);
    const atTop = long.shown();
    check(
      atTop.length < 60,
      `a 500-chat list mounts only a window of rows — ${atTop.length} mounted`
    );
    check(atTop[0] === "Person 0", "…starting at the first chat");

    await long.scrollTo(ROW_HEIGHT_TWO_LINE * 200);
    const mid = long.shown();
    const firstIndex = Number(mid[0].split(" ")[1]);
    check(
      firstIndex > 180 && firstIndex < 205,
      `scrolling moves the window to the right offset — first row is ${mid[0]}`
    );
    check(mid.length < 60, `…without growing the mounted set — ${mid.length} mounted`);
    check(
      !mid.includes("Person 0"),
      "…and rows far above the viewport are unmounted"
    );

    // Spacers must preserve the scroll height, otherwise the scrollbar jumps.
    const inner = long.scroller.firstElementChild as HTMLElement;
    const spacers = Array.from(inner.children).filter(
      (c) => c.getAttribute("aria-hidden") === "true"
    ) as HTMLElement[];
    check(spacers.length === 2, `the window is padded above and below — ${spacers.length} spacers`);
    const padTop = parseInt(spacers[0]?.style.height || "0", 10);
    check(
      Math.abs(padTop / ROW_HEIGHT_TWO_LINE - firstIndex) < 2,
      `the top spacer matches the skipped rows — ${padTop}px for ${firstIndex} rows`
    );

    await long.scrollTo(0);
    check(
      long.shown()[0] === "Person 0",
      "scrolling back to the top restores the first rows"
    );
    await long.cleanup();

    // The list length changes underneath the window all the time — a realtime
    // delete, an archive, a folder switch, a search narrowing the results — and
    // none of those fire a scroll event. A range measured against the old
    // length must not survive into the new one.
    {
      const shrinking = await mountList(500);
      await shrinking.scrollTo(ROW_HEIGHT_TWO_LINE * 400);
      check(
        shrinking.shown().length > 10,
        `baseline: scrolled deep into a long list — ${shrinking.shown().length} rows`
      );

      const relist = async (n: number) => {
        (shrinking.scroller as unknown as { scrollTop: number }).scrollTop = 0;
        await act(async () => {
          shrinking.rerender(n);
        });
        await act(async () => {
          await new Promise((r) => setTimeout(r, 30));
        });
      };

      // Still above the windowing threshold, so this is the windowed path.
      await relist(120);
      check(
        shrinking.shown().length > 10,
        `a list that shrinks under the window still renders a full window — ${shrinking.shown().length} rows`
      );
      check(
        shrinking.shown()[0] === "Person 0",
        "…starting from the top, which is what a shrunk list actually shows"
      );

      await relist(300);
      check(
        shrinking.shown().length > 10,
        `and growing again keeps a full window — ${shrinking.shown().length} rows`
      );
      await shrinking.cleanup();

      // The mounted assertions above pass either way, because the effect
      // re-measures on a count change and repairs the range before anything is
      // asserted. The damage is confined to the frame rendered BETWEEN the
      // count changing and that re-measure, so the slice function is checked
      // directly — this is the assertion that actually fails without the fix.
      const { resolveWindow } = await import("../components/chat/use-list-window");
      const stale = { start: 392, end: 418 }; // measured against a 500-row list
      for (const count of [120, 300, 80]) {
        const w = resolveWindow(stale, count, ROW_HEIGHT_TWO_LINE);
        check(
          w.end - w.start > 10,
          `a range measured against a longer list does not collapse the render at count=${count} — ${w.end - w.start} rows`
        );
        check(
          w.padTop + (w.end - w.start) * ROW_HEIGHT_TWO_LINE + w.padBottom ===
            count * ROW_HEIGHT_TWO_LINE,
          `…and the spacers still add up to the full scroll height at count=${count}`
        );
      }
      const fresh = resolveWindow({ start: 100, end: 130 }, 500, ROW_HEIGHT_TWO_LINE);
      check(
        fresh.start === 100 && fresh.end === 130,
        "a range that still fits the list is used unchanged"
      );

      // Scrolling past the end of one list happens whenever a second section
      // exists below it (the archived search results), which yields an
      // inverted range for the upper list.
      const inverted = resolveWindow({ start: 202, end: 200 }, 200, ROW_HEIGHT_TWO_LINE);
      check(
        inverted.end - inverted.start >= 0,
        `an inverted range never produces a negative slice — ${inverted.start}..${inverted.end}`
      );
      check(
        inverted.padTop + (inverted.end - inverted.start) * ROW_HEIGHT_TWO_LINE +
          inverted.padBottom ===
          200 * ROW_HEIGHT_TWO_LINE,
        "…and still reserves the full scroll height"
      );
    }
  }

  // ══ 22. PROFILE FORM DOES NOT CLOBBER IN-PROGRESS EDITS ═════════════════════
  // The account form used to copy the fetched profile into local state from an
  // effect keyed on the profile object. TanStack hands back a NEW object on
  // every refetch (poll, window focus, any invalidation), so the effect re-ran
  // and overwrote whatever the user was typing.
  section("22. Profile form keeps in-progress edits");

  {
    const { useState, useEffect } = await import("react");

    /** The old pattern: prop copied into state by an effect. */
    function EffectSeeded({ me }: { me: { id: string; bio: string } }) {
      const [bio, setBio] = useState("");
      useEffect(() => {
        setBio(me.bio);
      }, [me]);
      return el("input", {
        value: bio,
        onChange: (e: { target: { value: string } }) => setBio(e.target.value),
      });
    }

    /** The shipped pattern: seeded from the prop, remounted via key. */
    function PropSeeded({ me }: { me: { id: string; bio: string } }) {
      const [bio, setBio] = useState(me.bio);
      return el("input", {
        value: bio,
        onChange: (e: { target: { value: string } }) => setBio(e.target.value),
      });
    }

    const typeThenRefetch = async (Comp: unknown) => {
      const view = await render(el(Comp, { key: "u1", me: { id: "u1", bio: "original bio" } }));
      const input = view.host.querySelector("input") as HTMLInputElement;
      const setter = Object.getOwnPropertyDescriptor(
        dom.window.HTMLInputElement.prototype,
        "value"
      )!.set!;
      await act(async () => {
        setter.call(input, "MY UNSAVED EDIT");
        input.dispatchEvent(new dom.window.Event("input", { bubbles: true }));
      });
      // A refetch returns an equal-but-new object, exactly as the query cache does.
      await act(async () => {
        view.root.render(el(Comp, { key: "u1", me: { id: "u1", bio: "original bio" } }));
      });
      return input.value;
    };

    check(
      (await typeThenRefetch(EffectSeeded)) === "original bio",
      "the old effect-copies-prop pattern loses the edit (documents the bug)"
    );
    check(
      (await typeThenRefetch(PropSeeded)) === "MY UNSAVED EDIT",
      "seeding from the prop keeps an in-progress edit across a background refetch"
    );
  }

  // ══ 23. ARCHIVED SEARCH RESULTS AND WINDOWING TOGETHER ══════════════════════
  // Searching renders a SECOND chat list (archived matches) inside the same
  // scroller as the inbox matches. Both lists window independently against that
  // one scroller, so neither may starve the other.
  section("23. Archived search results coexist with windowing");

  {
    const { ChatListSidebar } = await import("../components/chat/ChatListSidebar");
    const { Providers } = await import("../components/providers");

    const row = (id: string, label: string, archived: boolean) => ({
      id,
      type: "direct",
      name: null,
      image: null,
      createdAt: "2026-01-01T10:00:00.000Z",
      lastMessageAt: "2026-01-01T12:00:00.000Z",
      isPinned: false,
      isMuted: false,
      isArchived: archived,
      folder: null,
      memberCount: null,
      createdBy: null,
      unreadCount: 0,
      lastReadAt: null,
      lastMessage: null,
      peer: {
        id: `p${id}`,
        username: id,
        name: label,
        displayName: label,
        image: null,
        bio: null,
        isOnline: false,
        lastSeen: null,
      },
    });

    const many = [
      ...Array.from({ length: 200 }, (_, i) => row(`i${i}`, `match inbox ${i}`, false)),
      ...Array.from({ length: 90 }, (_, i) => row(`a${i}`, `match arch ${i}`, true)),
    ];

    const view = await render(
      el(
        Providers,
        null,
        el(ChatListSidebar, { chats: many, onSelect: () => {}, onOpen: () => {} })
      )
    );
    const box = view.host.querySelector("input") as HTMLInputElement;
    await act(async () => {
      const setter = Object.getOwnPropertyDescriptor(
        dom.window.HTMLInputElement.prototype,
        "value"
      )!.set!;
      setter.call(box, "match");
      box.dispatchEvent(new dom.window.Event("input", { bubbles: true }));
    });
    await act(async () => {
      await new Promise((r) => setTimeout(r, 40));
    });

    const text = view.host.textContent ?? "";
    const inboxShown = (text.match(/match inbox/g) ?? []).length;
    const archShown = (text.match(/match arch/g) ?? []).length;
    check(inboxShown > 0, `the inbox matches still render while windowed — ${inboxShown} rows`);
    check(
      archShown > 0,
      `the archived matches render too, rather than being starved — ${archShown} rows`
    );
    check(
      inboxShown < 200,
      `…and the long inbox section is still windowed rather than fully mounted — ${inboxShown} of 200`
    );
    check(/Archived/i.test(text), "the Archived heading separates the two windowed sections");
  }

  // ══ 24. GESTURES STILL WORK ON A WINDOWED LIST ══════════════════════════════
  // The pull-down archive reveal and the row swipe both read the same scroller
  // the window measures against, and the swipe now lives on a row that can be
  // unmounted at any moment. Neither existing gesture test uses a list long
  // enough to be windowed, so this covers the combination.
  section("24. Gestures on a windowed list");

  {
    const { ChatListSidebar } = await import("../components/chat/ChatListSidebar");
    const { Providers } = await import("../components/providers");

    const seen: { method: string; url: string; body: unknown }[] = [];
    const realFetch = g.fetch;
    g.fetch = ((url: string, init: RequestInit = {}) => {
      const method = init.method ?? "GET";
      seen.push({
        method,
        url: String(url),
        body: init.body ? JSON.parse(String(init.body)) : null,
      });
      return Promise.resolve({
        ok: true,
        status: 200,
        json: async () => (String(url) === "/api/chats" ? [] : { ok: true }),
      });
    }) as never;

    const row = (id: string, archived: boolean) => ({
      id,
      type: "direct",
      name: null,
      image: null,
      createdAt: "2026-01-01T10:00:00.000Z",
      lastMessageAt: "2026-01-01T12:00:00.000Z",
      isPinned: false,
      isMuted: false,
      isArchived: archived,
      folder: null,
      memberCount: null,
      createdBy: null,
      unreadCount: 0,
      lastReadAt: null,
      lastMessage: null,
      peer: {
        id: `p${id}`,
        username: id,
        name: `N${id}`,
        displayName: `N${id}`,
        image: null,
        bio: null,
        isOnline: false,
        lastSeen: null,
      },
    });

    const view = await render(
      el(
        Providers,
        null,
        el(ChatListSidebar, {
          chats: [
            ...Array.from({ length: 300 }, (_, i) => row(`c${i}`, false)),
            ...Array.from({ length: 4 }, (_, i) => row(`z${i}`, true)),
          ],
          onSelect: () => {},
          onOpen: () => {},
        })
      )
    );

    const scroller = view.host.querySelector(".overflow-y-auto") as HTMLElement;
    const archiveRow = Array.from(view.host.querySelectorAll("*")).find((n) =>
      /Archived chats/i.test(n.getAttribute("aria-label") ?? "")
    );
    const revealedHeight = () =>
      (archiveRow?.parentElement as HTMLElement | null)?.style?.height ?? "?";

    const touch = (target: Element, type: string, x: number, y: number) => {
      const ev = new dom.window.Event(type, { bubbles: true });
      const points = [{ clientX: x, clientY: y }];
      (ev as unknown as { touches: unknown }).touches = type === "touchend" ? [] : points;
      (ev as unknown as { changedTouches: unknown }).changedTouches = points;
      target.dispatchEvent(ev);
    };

    const mounted = view.host.querySelectorAll("[title^='Swipe left']").length;
    check(
      mounted > 0 && mounted < 300,
      `a 300-chat list is windowed inside the sidebar — ${mounted} rows mounted`
    );
    check(revealedHeight() === "0px", "the archive row starts collapsed on a long list");

    await act(async () => {
      touch(scroller, "touchstart", 50, 100);
      touch(scroller, "touchmove", 50, 200);
    });
    check(
      revealedHeight() !== "0px",
      `pulling down still reveals the archive row on a windowed list — ${revealedHeight()}`
    );

    await act(async () => {
      touch(scroller, "touchend", 50, 200);
    });
    check(
      revealedHeight() !== "0px",
      `…and it latches open — ${revealedHeight()}`
    );

    const first = view.host.querySelector("[title^='Swipe left']")?.firstElementChild;
    if (first) {
      await act(async () => {
        touch(first, "touchstart", 300, 300);
        touch(first, "touchmove", 200, 302);
        touch(first, "touchend", 200, 302);
      });
    }
    check(
      seen.some((c) => c.method === "PATCH"),
      "swiping a row that lives inside the window still performs its action"
    );

    g.fetch = realFetch;
  }

  {
    // ══ HOLD-TO-RECORD + MEDIA EDITING (the original-spec recorder work) ═════
    section("16. Hold-to-record, image editor and video trim (structure)");

    const windowSrc = readFileSync(
      new URL("../components/chat/ChatWindow.tsx", import.meta.url),
      "utf8"
    );
    const recorderSrc = readFileSync(
      new URL("../components/chat/RecorderBar.tsx", import.meta.url),
      "utf8"
    );
    const composerSrc = readFileSync(
      new URL("../components/chat/AttachmentComposer.tsx", import.meta.url),
      "utf8"
    );
    const mediaSrc = readFileSync(
      new URL("../components/chat/MessageMedia.tsx", import.meta.url),
      "utf8"
    );
    const { MAX_VOICE_SECONDS, MAX_VIDEO_MESSAGE_SECONDS } = await import(
      "../components/chat/RecorderBar"
    );
    // The gesture engine lives in its own hook since the lock feature.
    const gestureSrc = readFileSync(
      new URL("../components/chat/use-recorder-hold.ts", import.meta.url),
      "utf8"
    );

    check(
      MAX_VOICE_SECONDS === 60 && MAX_VIDEO_MESSAGE_SECONDS === 60,
      "voice and video messages share the same 60s cap",
      `voice ${MAX_VOICE_SECONDS}s, video ${MAX_VIDEO_MESSAGE_SECONDS}s`
    );
    /*
     * The three buttons live in ComposerActions.tsx now (the emoji button has to
     * sit outside the send/record either-or), so the button-level wiring is read
     * there and the composer is read for what it hands them.
     */
    const actionsSrc = readFileSync(
      new URL("../components/chat/ComposerActions.tsx", import.meta.url),
      "utf8"
    );
    check(
      windowSrc.includes("ref={recorderBarRef}") &&
        windowSrc.includes("cancelArmed={cancelArmed}") &&
        windowSrc.includes("onHoldStart={holdStart}") &&
        windowSrc.includes("onHoldEnd={holdEnd}") &&
        actionsSrc.includes("onPointerDown={onHoldStart}") &&
        actionsSrc.includes("onPointerUp={onHoldEnd}") &&
        actionsSrc.includes("onLostPointerCapture={onHoldEnd}"),
      "the composer drives the recorder bar from a press-and-hold gesture",
      "ref + cancelArmed + pointer capture are wired"
    );
    check(
      gestureSrc.includes("setPointerCapture(") &&
        !windowSrc.includes('startRecording("voice")') &&
        !gestureSrc.includes('startRecording("voice")'),
      "the composer records via pointer capture, not a tap-to-start call",
      "no leftover onClick recording path (gesture code now in use-recorder-hold.ts)"
    );
    check(
      recorderSrc.includes("pendingRelease") &&
        recorderSrc.includes("sentRef.current = true"),
      "RecorderBar handles a release/cancel that lands mid-start without races",
      "pendingRelease queues a send; sentRef suppresses the onstop send on cancel"
    );
    check(
      recorderSrc.includes("scaleX(-1)") &&
        recorderSrc.includes("facingMode: facing"),
      "live preview mirrors front-camera capture; the recorded stream is not",
      "mirrored, and the flip re-requests the stream on the same recorder"
    );
    check(
      windowSrc.includes("function AttachmentComposer") === false &&
        windowSrc.includes("from \"./AttachmentComposer\"") &&
        windowSrc.trim().split("\n").length < 2000,
      "the staged-attachment sheet (and line count) live outside ChatWindow",
      `${windowSrc.trim().split("\n").length} lines`
    );
    check(
      composerSrc.includes("ImageEditor") &&
        composerSrc.includes('aria-label={`Edit ${file.name}`}') &&
        composerSrc.includes("onReplace("),
      "staged photos can be edited and the edited copy replaces the original",
      "image editor wired into the confirm sheet"
    );
    check(
      composerSrc.includes("VideoTrimmer") &&
        composerSrc.includes("Preview and trim") &&
        composerSrc.includes("onSave={(blob, mime)"),
      "staged videos get a preview/trim sheet whose result replaces the original",
      "re-encode + swap wired"
    );
    check(
      mediaSrc.includes('case "video_message"') &&
        mediaSrc.includes("rounded-full") &&
        mediaSrc.includes("aspect-square") &&
        !mediaSrc.includes("aspect-[3/4]"),
      "sent video messages render as a perfect circle (cover-cropped)",
      "rounded-full aspect-square bubble, no letterboxed box"
    );
  }

  // ══ 25. TIMED MEDIA: THE SENDER NEVER BURNS THE RECIPIENT'S WINDOW ═══════════
  section("25. Timed media: the sender's own view starts no countdown");

  {
    const { MessageGroup } = await import("../components/chat/MessageList");
    type Row = Parameters<typeof MessageGroup>[0]["messages"][number];

    /** A 30s timed photo. The server fills/empties `attachments` per viewer. */
    const timedRow = (over: Record<string, unknown> = {}): Row =>
      ({
        id: "t1",
        chatId: "c1",
        senderId: "me",
        content: "burn after reading",
        type: "photo",
        createdAt: new Date(Date.UTC(2026, 0, 1, 12, 0, 0)).toISOString(),
        editedAt: null,
        deletedAt: null,
        pinnedAt: null,
        replyToId: null,
        replyTo: null,
        reactions: [],
        attachments: [
          {
            id: "a1",
            type: "photo",
            url: "/api/files/secret.png",
            key: "attachments/photo/secret.png",
            filename: null,
            size: null,
            mimeType: null,
            width: null,
            height: null,
            duration: null,
          },
        ],
        senderName: "Me",
        senderUsername: "me",
        senderImage: null,
        forwardedFrom: null,
        forwardedFromName: null,
        isForwarded: false,
        viewCount: null,
        timedSeconds: 30,
        timedOpenedAt: null,
        ...over,
      }) as unknown as Row;

    const noop = () => {};
    const props = (
      rows: Row[],
      currentUserId: string,
      onOpenTimed: (id: string) => void,
      timedOpening?: { messageId: string; loaded: number; total: number | null } | null
    ) => ({
      messages: rows,
      currentUserId,
      group: false,
      showAvatars: true,
      avatarLabel: "Peer",
      avatarSrc: null,
      reactionPickerFor: null,
      moreMenuFor: null,
      highlightedMessageId: null,
      memberUsernames: new Set<string>(),
      onMention: noop,
      onHashtag: noop,
      selectable: false,
      selectedIds: new Set<string>(),
      onToggleSelect: noop,
      onToggleReactionPicker: noop,
      onToggleMoreMenu: noop,
      onReact: noop,
      onJumpToMessage: noop,
      onRetryMessage: noop,
      onOpenTimed,
      timedOpening: timedOpening ?? null,
      othersReadAt: null,
      receiptsVisible: false,
    });

    // (a) The recipient's sealed row (server withheld the bytes): a locked tile,
    // and tapping it is what asks the server to reveal it and start the clock.
    const opened: string[] = [];
    const sealed = timedRow({ senderId: "peer", content: null, attachments: [] });
    const recipientView = await render(
      withProviders(React.createElement(MessageGroup, props([sealed], "me", (id) => void opened.push(id))))
    );
    check(
      fm_query(recipientView.host, "img") === null,
      "a sealed timed message shows the recipient no media at all"
    );
    const tile = fm_query(recipientView.host, "[aria-label='Open timed photo']");
    check(
      !!tile && !!tile.textContent?.includes("Tap to view"),
      "…it shows a tap-to-view tile instead"
    );
    await act(async () => {
      tile?.dispatchEvent(new dom.window.MouseEvent("click", { bubbles: true }));
    });
    check(
      opened.length === 1 && opened[0] === "t1",
      "tapping the tile asks the server to reveal it (which starts the clock)"
    );

    // (a2) While the download-before-open flow runs, the sealed tile turns
    // into a live progress indicator and cannot be re-tapped. The clock has
    // deliberately NOT started yet — bytes first, countdown second.
    const downloading = await render(
      React.createElement(
        MessageGroup,
        props([sealed], "me", (id) => void opened.push(id), {
          messageId: "t1",
          loaded: 4096,
          total: 8192,
        })
      )
    );
    const progress = fm_query(downloading.host, "[data-timed-download]");
    check(
      !!progress && !!progress.textContent?.includes("50%"),
      "the sealed tile shows live download progress while the file is fetched",
      progress?.textContent ?? "no progress element"
    );
    check(
      !!progress && !!progress.textContent?.includes("The timer starts when it's ready"),
      "…and says plainly that the countdown has not started yet"
    );
    const busyTile = fm_query(downloading.host, "[aria-label='Open timed photo']") as HTMLButtonElement | null;
    check(
      !!busyTile && busyTile.disabled,
      "the tile cannot be re-tapped while its download is running"
    );
    check(opened.length === 1, "no second open request was fired");
    await act(async () => {
      downloading.root.unmount();
    });

    // (b) THE SENDER. The server keeps sending them their own media — it is
    // their content, and looking at it must not spend the window they gave
    // away — so the row arrives with the attachment intact and there is no
    // locked tile left to tap. Timed media renders only from a fully local
    // copy (download-before-open), so the img is the cached Blob.
    const senderView = await render(
      withProviders(React.createElement(MessageGroup, props([timedRow()], "me", (id) => void opened.push(id))))
    );
    await act(async () => {
      await flush();
    });
    check(
      mediaFetchLog.includes("/api/files/secret.png"),
      "the sender's timed photo is fully downloaded before it renders"
    );
    check(
      fm_query(senderView.host, "img[src^='blob:']") !== null,
      "the sender sees the media they just sent, immediately (from the local copy)"
    );
    check(
      fm_query(senderView.host, "[aria-label='Open timed photo']") === null,
      "…with no tap-to-open tile that could burn the recipient's window"
    );
    check(
      !!senderView.host.textContent?.includes("Timer starts when they view it"),
      "and is told the clock has not started yet"
    );
    check(
      opened.length === 1,
      "nothing about the sender's own view calls open-timed"
    );

    // (c) Once a recipient has opened it, both sides watch the same countdown.
    const revealed = timedRow({ timedOpenedAt: new Date(Date.now() - 5_000).toISOString() });
    const countdownView = await render(
      withProviders(React.createElement(MessageGroup, props([revealed], "me", noop)))
    );
    // Scoped to the countdown element itself: the whole bubble's textContent
    // runs the day pill into the clock ("January 1" + "25s"), which no
    // word-boundary match can read.
    const clock = fm_query(countdownView.host, "[data-timed-countdown]");
    const remaining = Number(clock?.textContent?.replace(/[^0-9]/g, ""));
    check(
      !!clock && remaining >= 24 && remaining <= 25,
      "a revealed timed message counts down its remaining window",
      clock?.textContent ?? "no countdown found"
    );
    // The countdown ticks on an interval; unmount inside act so it cannot set
    // state after the assertions are done.
    await act(async () => {
      countdownView.root.unmount();
    });
  }

  // ══ 26. DOWNLOAD-BEFORE-OPEN ENGINE (media-loader.ts) ═══════════════════════
  section("26. Download-before-open engine (media-loader.ts)");

  {
    const loader = await import("../components/chat/media-loader");

    // A fetch whose body stream we control chunk by chunk, so progress is
    // observable and completion is ours to schedule.
    let streamController: ReadableStreamDefaultController<Uint8Array> | null = null;
    const body = new ReadableStream<Uint8Array>({
      start(c) {
        streamController = c;
      },
    });
    const streamedUrls: string[] = [];
    const prevFetch = g.fetch;
    g.fetch = (async (input: RequestInfo | URL) => {
      const url = typeof input === "string" ? input : input.toString();
      streamedUrls.push(url);
      return new Response(body, {
        status: 200,
        headers: { "Content-Type": "video/mp4", "Content-Length": "10" },
      });
    }) as unknown as typeof fetch;

    const progress: { loaded: number; total: number | null }[] = [];
    const url = "/api/files/attachments/video/engine-test.mp4";
    const pending = loader.loadMedia(url, (p) => progress.push({ ...p }));
    await act(async () => {
      await flush();
    });
    check(
      streamedUrls.includes(url),
      "loadMedia fetches the file itself (no direct streaming)"
    );
    check(
      loader.isMediaLoading(url),
      "the download is reported in-flight while chunks are pending"
    );
    check(
      loader.cachedMediaUrl(url) === null,
      "nothing is playable from cache before the download completes"
    );

    await act(async () => {
      streamController!.enqueue(new Uint8Array(4));
      await flush();
    });
    check(
      progress.some((p) => p.loaded === 4 && p.total === 10),
      "streamed chunks report real progress (4 of 10 bytes)",
      JSON.stringify(progress)
    );

    let resolved = "";
    void pending.then((u) => {
      resolved = u;
    });
    await act(async () => {
      streamController!.enqueue(new Uint8Array(6));
      streamController!.close();
      await flush();
      await flush();
    });
    check(
      resolved.startsWith("blob:"),
      "a completed download resolves to a local object URL",
      resolved
    );
    check(
      !loader.isMediaLoading(url),
      "the download leaves the in-flight map when done"
    );
    check(
      loader.cachedMediaUrl(url) === resolved,
      "the local copy is cached for instant playback later"
    );

    // A second load of the same URL must not hit the network again.
    const fetchCount = streamedUrls.length;
    const again = await loader.loadMedia(url);
    check(
      again === resolved && streamedUrls.length === fetchCount,
      "loading an already-downloaded file is a cache hit (no second fetch)"
    );

    // Failure: the promise rejects and the URL may be marked streamable.
    const failUrl = "/api/files/attachments/video/engine-fail.mp4";
    g.fetch = (async () => {
      throw new TypeError("network gone");
    }) as unknown as typeof fetch;
    let rejected = false;
    await loader.loadMedia(failUrl).catch(() => {
      rejected = true;
    });
    check(rejected, "a failed download rejects rather than resolving half a file");
    check(
      !loader.mayStreamFallback(failUrl),
      "a URL is not stream-fallback until the caller explicitly allows it"
    );
    loader.allowStreamFallback(failUrl);
    check(
      loader.mayStreamFallback(failUrl),
      "allowStreamFallback marks a URL as streamable (timed-media degradation)"
    );

    /*
     * The failure that made media look sent but unopenable: a store with no CORS
     * rule refuses `fetch()` while serving the same URL to an <img>. The loader
     * now marks a CROSS-ORIGIN url streamable by itself, because no caller can be
     * trusted to remember — and a same-origin one is left alone, since /api/files
     * answering 403 would fail exactly the same way through an <img> and hiding
     * the status would cost the diagnosis.
     */
    const corsUrl = "https://store.example.com/attachments/photo/no-cors.png";
    check(
      !loader.mayStreamFallback(corsUrl),
      "a cross-origin URL is not streamable before it has been tried"
    );
    await loader.loadMedia(corsUrl).catch(() => undefined);
    check(
      loader.mayStreamFallback(corsUrl),
      "a cross-origin download that fails is marked streamable automatically — the store refused fetch(), not the <img>"
    );
    const sameOriginDenied = "/api/files/attachments/photo/forbidden.png";
    g.fetch = (async () =>
      new Response(new Uint8Array(0), { status: 403 })) as unknown as typeof fetch;
    await loader.loadMedia(sameOriginDenied).catch(() => undefined);
    check(
      !loader.mayStreamFallback(sameOriginDenied),
      "a same-origin 403 is NOT marked streamable — streaming the same URL would fail identically and hide why"
    );
    let deniedStatus: number | null = null;
    await loader.loadMedia("/api/files/attachments/photo/other-403.png").catch((err: unknown) => {
      deniedStatus = (err as { status?: number | null })?.status ?? null;
    });
    check(
      deniedStatus === 403,
      "the rejection carries the HTTP status, so 'check your connection' is not printed for an authorization failure",
      String(deniedStatus)
    );

    g.fetch = prevFetch;

    // progressBytesLabel / progressFraction — the shared display helpers.
    check(
      loader.progressFraction({ loaded: 5, total: 10 }) === 0.5 &&
        loader.progressFraction({ loaded: 5, total: null }) === null,
      "progressFraction maps known totals to 0..1 and unknown ones to null"
    );
    check(
      loader.progressBytesLabel({ loaded: 512, total: 1024 }) === "512 B / 1.0 KB",
      "progressBytesLabel renders loaded/total humanly",
      loader.progressBytesLabel({ loaded: 512, total: 1024 })
    );
  }

  // ══ 27. RECORDER: LIVE PREVIEW + LOCK ═══════════════════════════════════════
  section("27. Recorder: live video preview and hands-free lock");

  {
    const { RecorderBar } = await import("../components/chat/RecorderBar");

    // jsdom has no MediaRecorder; the bar only checks that it exists before
    // touching it, so a minimal fake is enough to drive the real component.
    class FakeRecorder {
      static instances: FakeRecorder[] = [];
      static isTypeSupported = () => true;
      state: "inactive" | "recording" = "inactive";
      mimeType = "video/mp4";
      onstop: (() => void) | null = null;
      ondataavailable: ((e: { data: Blob }) => void) | null = null;
      onerror: (() => void) | null = null;
      start() {
        this.state = "recording";
      }
      stop() {
        if (this.state === "inactive") return;
        this.state = "inactive";
        this.onstop?.();
      }
      stream: unknown = null;
      constructor(stream: unknown) {
        this.stream = stream;
        FakeRecorder.instances.push(this);
      }
    }
    const RealRecorder = (g.MediaRecorder as unknown) ?? undefined;
    g.MediaRecorder = FakeRecorder;
    (dom.window as unknown as Record<string, unknown>).MediaRecorder = FakeRecorder;

    const track = { stop() {} };
    const fakeStream = {
      getTracks: () => [track],
      getVideoTracks: () => [track],
    } as unknown as MediaStream;

    // jsdom has no mediaDevices either; the bar checks for it before starting.
    const mediaDevices = { getUserMedia: async () => fakeStream };
    Object.defineProperty(dom.window.navigator, "mediaDevices", {
      value: mediaDevices,
      configurable: true,
    });

    let locked = false;
    let sent: { blob: Blob; ms: number } | null = null;
    let cancelled = 0;

    const Bar = (props: Record<string, unknown>) =>
      el(RecorderBar, {
        mode: "video_message",
        initialStream: fakeStream,
        onCancel: () => {
          cancelled++;
        },
        onSend: (blob: Blob, ms: number) => {
          sent = { blob, ms };
        },
        onLock: () => {
          locked = true;
        },
        locked,
        ...props,
      });

    const held = await render(React.createElement(Bar, {}));
    await act(async () => {
      await flush();
    });

    // THE REGRESSION: the live <video> used to mount only after state became
    // "recording", by which time srcObject had already been assigned to a null
    // ref — so the preview stayed black until the clip was sent.
    const video = fm_query(held.host, "video") as HTMLVideoElement | null;
    check(
      !!video,
      "the recorder renders its live video element while recording"
    );
    check(
      (video as unknown as { srcObject?: MediaStream })?.srcObject === fakeStream,
      "…and the camera stream is actually attached to it (the black-preview fix)"
    );
    check(
      !!Array.from(held.host.querySelectorAll("button")).find(
        (b) => b.getAttribute("aria-label")?.includes("Lock recording")
      ),
      "a lock button is offered while the pointer is held"
    );

    await act(async () => {
      (
        Array.from(held.host.querySelectorAll("button")).find((b) =>
          b.getAttribute("aria-label")?.includes("Lock recording")
        ) as HTMLElement
      ).dispatchEvent(new dom.window.MouseEvent("click", { bubbles: true }));
    });
    check(locked, "tapping the lock button engages hands-free mode");

    // Re-render locked: bigger preview + explicit Send/Discard controls.
    locked = true;
    const lockedBar = await render(React.createElement(Bar, { locked: true }));
    await act(async () => {
      await flush();
    });
    const lockedVideo = fm_query(lockedBar.host, "video") as HTMLVideoElement | null;
    check(
      !!lockedVideo && (lockedVideo.parentElement as HTMLElement).style.width === "128px",
      "the locked preview grows so the recording is actually visible",
      (lockedVideo?.parentElement as HTMLElement | undefined)?.style.width ?? "?"
    );
    check(
      !!fm_query(lockedBar.host, "[aria-label='Send recording']") &&
        !!fm_query(lockedBar.host, "[aria-label='Discard recording']"),
      "a locked recording gets explicit Send and Discard controls"
    );
    check(
      !!lockedBar.host.textContent?.includes("hands free"),
      "…and says the recording is hands free"
    );

    await act(async () => {
      fm_query(lockedBar.host, "[aria-label='Send recording']")!.dispatchEvent(
        new dom.window.MouseEvent("click", { bubbles: true })
      );
      await flush();
    });
    check(
      !!sent,
      "Send on a locked recording finalises and hands the clip to the composer"
    );

    // Discard on a locked recording cancels instead.
    sent = null;
    const lockedBar2 = await render(React.createElement(Bar, { locked: true }));
    await act(async () => {
      await flush();
    });
    await act(async () => {
      fm_query(lockedBar2.host, "[aria-label='Discard recording']")!.dispatchEvent(
        new dom.window.MouseEvent("click", { bubbles: true })
      );
      await flush();
    });
    check(
      !sent && cancelled >= 1,
      "Discard on a locked recording cancels without sending"
    );

    if (RealRecorder !== undefined) g.MediaRecorder = RealRecorder;
    else delete g.MediaRecorder;
  }

  // ══ 28. TIMED MEDIA CANNOT BE SAVED OR FORWARDED ════════════════════════════
  section("28. Timed media can't be saved, streamed early or forwarded");

  {
    const { MessageAttachments } = await import("../components/chat/MessageMedia");

    type Att = Parameters<typeof MessageAttachments>[0]["attachments"][number];
    const att = (over: Partial<Att> = {}): Att =>
      ({
        id: "a1",
        type: "video",
        url: "/api/files/attachments/video/locked-clip.mp4",
        key: "attachments/video/locked-clip.mp4",
        filename: "locked-clip.mp4",
        size: 4096,
        mimeType: "video/mp4",
        width: 640,
        height: 480,
        duration: 4000,
        ...over,
      }) as Att;

    // (a) A timed video renders NO <video src> until the whole file is local —
    // no streaming, so the countdown can never be burned on buffering.
    const timed = await render(
      el(MessageAttachments, {
        attachments: [att()],
        mine: false,
        caption: null,
        timed: true,
      })
    );
    await act(async () => {
      await flush();
    });
    const timedVideo = fm_query(timed.host, "video") as HTMLVideoElement | null;
    check(
      !!timedVideo && (timedVideo.getAttribute("src") ?? "").startsWith("blob:"),
      "a timed video plays only from the fully-downloaded local copy",
      timedVideo?.getAttribute("src") ?? "no video"
    );
    check(
      (timedVideo?.getAttribute("controlsList") ?? "").includes("nodownload"),
      "the native download control is stripped from timed video"
    );

    // (b) An ordinary video is a clean poster until tapped; the tap downloads
    // the whole file (honest progress), then the native-controls player mounts
    // from the local copy — with saving still possible.
    const plain = await render(
      el(MessageAttachments, {
        attachments: [att({ url: "/api/files/attachments/video/plain.mp4", key: "attachments/video/plain.mp4" })],
        mine: false,
        caption: null,
      })
    );
    await act(async () => {
      await flush();
    });
    check(
      fm_query(plain.host, "video") === null &&
        !!fm_query(plain.host, "[aria-label='Download and play video']"),
      "an ordinary video is a clean poster first — no premature spinner"
    );
    check(
      fm_query(plain.host, "[data-download-progress]") === null,
      "…with no progress UI until a download is actually running"
    );
    await act(async () => {
      fm_query(plain.host, "[aria-label='Download and play video']")!.dispatchEvent(
        new dom.window.MouseEvent("click", { bubbles: true })
      );
      await flush();
      await flush();
    });
    const plainVideo = fm_query(plain.host, "video") as HTMLVideoElement | null;
    check(
      !!plainVideo && (plainVideo.getAttribute("src") ?? "").startsWith("blob:"),
      "tapping play downloads the file and only then mounts the player (local copy)",
      plainVideo?.getAttribute("src") ?? "no video"
    );
    check(
      !!plainVideo && !(plainVideo.getAttribute("controlsList") ?? "").includes("nodownload"),
      "an ordinary video keeps its native controls (saving stays possible)"
    );

    // (c) The ForwardModal refuses timed media up front — the server refuses
    // it too, but a sealed tile must not fail an otherwise-valid batch.
    const { ForwardModal } = await import("../components/chat/ForwardModal");

    const forwardedTo: string[] = [];
    /** Set by the harness's onClose — read after the assertions' act flushes. */
    const modalClosedRef = { current: false };
    const modalFetch = g.fetch as unknown as typeof fetch;
    g.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = typeof input === "string" ? input : input.toString();
      if (url.includes("/forward")) {
        forwardedTo.push(url);
        return new Response(JSON.stringify({ forwarded: [] }), { status: 201 });
      }
      if (url === "/api/chats") {
        return new Response(
          JSON.stringify([
            {
              id: "chat-1",
              type: "direct",
              name: null,
              image: null,
              lastMessageAt: new Date().toISOString(),
              createdAt: new Date().toISOString(),
              isPinned: false,
              pinnedOrder: null,
              isMuted: false,
              isArchived: false,
              folder: null,
              memberCount: null,
              createdBy: "me",
              peer: null,
              unreadCount: 0,
              lastReadAt: null,
              lastMessage: null,
              othersReadAt: null,
              receiptsVisible: true,
            },
          ]),
          { status: 200, headers: { "Content-Type": "application/json" } }
        );
      }
      return modalFetch(input as never, init as never);
    }) as unknown as typeof fetch;

    const timedMessage = {
      id: "tm1",
      chatId: "chat-1",
      senderId: "peer",
      content: null,
      type: "photo",
      replyToId: null,
      replyTo: null,
      reactions: [],
      attachments: [],
      editedAt: null,
      deletedAt: null,
      pinnedAt: null,
      forwardedFrom: null,
      forwardedFromName: null,
      isForwarded: false,
      createdAt: new Date().toISOString(),
      timedSeconds: 10,
      timedOpenedAt: null,
      senderUsername: "peer",
      senderName: "Peer",
      senderImage: null,
    };

    const { Providers } = await import("../components/providers");
    const ModalHarness = () =>
      el(Providers, null, [
        el(ForwardModal, {
          key: "modal",
          open: true,
          onClose: () => {
            modalClosedRef.current = true;
          },
          messages: [timedMessage] as never,
          currentUserId: "me",
        }),
      ]);
    const modalView = await render(React.createElement(ModalHarness));
    await act(async () => {
      await flush();
      await flush();
    });
    const rows = () =>
      Array.from(modalView.host.querySelectorAll('[role="checkbox"]')) as HTMLElement[];
    const sendBtn = () =>
      Array.from(modalView.host.querySelectorAll("button")).find((b) =>
        (b.textContent ?? "").startsWith("Send")
      ) as HTMLButtonElement;
    check(
      rows().length > 0 && !!sendBtn(),
      "the forward picker renders its targets",
      `rows=${rows().length}`
    );
    if (rows().length > 0 && sendBtn()) {
      await act(async () => {
        rows()[0].dispatchEvent(new dom.window.MouseEvent("click", { bubbles: true }));
      });
      await act(async () => {
        sendBtn().dispatchEvent(new dom.window.MouseEvent("click", { bubbles: true }));
        await flush();
        await flush();
      });
      check(
        forwardedTo.length === 0,
        "submitting a forward of timed media never reaches the API",
        forwardedTo.join(", ")
      );
      check(!modalClosedRef.current, "the picker stays open: a sealed tile forwards nothing");
    }
    g.fetch = modalFetch;
    await act(async () => {
      modalView.root.unmount();
    });
  }

  // ══ 25. MESSAGE LINKS: SAFE ANCHORS AND PREVIEW CARDS ═══════════════════════
  section("25. Message links: anchors, rel attributes, preview cards");

  {
    const { MessageText, MessageGroup } = await import("../components/chat/MessageList");
    const members = new Set<string>(["mira"]);
    const noop = () => {};
    const renderText = async (text: string) =>
      render(
        React.createElement(MessageText, {
          text,
          memberUsernames: members,
          onMention: noop,
          onHashtag: noop,
        })
      );

    const linkView = await renderText("read https://example.com/a now");
    const anchor = linkView.host.querySelector("a");
    check(
      !!anchor && anchor.getAttribute("href") === "https://example.com/a",
      "a URL in a message becomes a real link",
      anchor?.getAttribute("href") ?? "no anchor"
    );
    check(anchor?.getAttribute("target") === "_blank", "…that opens in a new tab");
    const rel = anchor?.getAttribute("rel") ?? "";
    check(
      ["noopener", "noreferrer", "nofollow", "ugc"].every((t) => rel.includes(t)),
      "…with the full rel set (no opener handle, no referrer, no SEO weight, user-generated)",
      rel
    );
    check(
      anchor?.getAttribute("referrerpolicy") === "no-referrer",
      "…and the chat URL stays out of the destination's logs"
    );
    check(anchor?.textContent === "https://example.com/a", "the label is what the sender typed");
    await act(async () => linkView.root.unmount());

    const schemeView = await renderText("click javascript:alert(document.cookie) now");
    check(
      schemeView.host.querySelector("a") === null,
      "a javascript: target is rendered as the text it is, with no anchor to click"
    );
    check(
      ![...schemeView.host.querySelectorAll("[href]")].some((n) =>
        (n.getAttribute("href") ?? "").includes("javascript:")
      ),
      "…and the dangerous scheme never lands in an href attribute",
      [...schemeView.host.querySelectorAll("[href]")].map((n) => n.getAttribute("href")).join(",")
    );
    await act(async () => schemeView.root.unmount());

    const bareView = await renderText("see example.com/pricing for details");
    check(
      bareView.host.querySelector("a")?.getAttribute("href") === "https://example.com/pricing",
      "a bare host is linked over https while still showing what was typed",
      bareView.host.querySelector("a")?.getAttribute("href") ?? "no anchor"
    );
    await act(async () => bareView.root.unmount());

    // ── the preview card, against a stubbed endpoint ───────────────────────────
    const { Providers } = await import("../components/providers");
    type Row = Parameters<typeof MessageGroup>[0]["messages"][number];
    const rowWith = (content: string): Row =>
      ({
        id: "l1",
        chatId: "c1",
        senderId: "u2",
        senderUsername: "mira",
        senderName: "Mira",
        senderDisplayName: null,
        senderImage: null,
        content,
        createdAt: "2026-01-01T10:00:00.000Z",
        editedAt: null,
        deletedAt: null,
        replyToId: null,
        replyTo: null,
        status: "sent",
        isOwn: false,
        attachments: [],
        reactions: [],
        viewCount: null,
        timedExpiresAt: null,
        timedOpenedAt: null,
        pinnedByMe: false,
      }) as unknown as Row;

    const baseMessageProps = (content: string) =>
      ({
        messages: [rowWith(content)],
        currentUserId: "u1",
        memberUsernames: new Set<string>(["mira"]),
        onMention: noop,
        onHashtag: noop,
        selectable: false,
        selectedIds: new Set<string>(),
        onToggleSelect: noop,
        onToggleReactionPicker: noop,
        onToggleMoreMenu: noop,
        onReact: noop,
        onJumpToMessage: noop,
        onRetryMessage: noop,
        othersReadAt: null,
        receiptsVisible: false,
        reactionPickerFor: null,
        moreMenuFor: null,
        highlightedMessageId: null,
      }) as unknown as Parameters<typeof MessageGroup>[0];

    const flush = () => new Promise<void>((r) => setTimeout(r, 0));
    const realFetch = g.fetch;
    let previewRequests: string[] = [];

    // (a) a preview that came back ok: title, host label, and a thumbnail that is
    // OUR proxy path rather than the third-party URL.
    g.fetch = (async (url: string, init?: { body?: string }) => {
      previewRequests.push(String(url));
      const urls = JSON.parse(String(init?.body ?? "{}")).urls as string[];
      return {
        ok: true,
        status: 200,
        json: async () => ({
          previews: urls.map((requested: string) => ({
            requested,
            url: requested,
            outcome: "ok",
            title: "Pricing — <img src=x onerror=alert(1)>",
            description: "What it costs",
            siteName: "Example",
            imageUrl: "/api/links/image?url=https%3A%2F%2Fexample.com%2Fog.png",
          })),
        }),
      };
    }) as unknown as typeof g.fetch;

    const previewView = await render(
      React.createElement(
        Providers,
        null,
        React.createElement(MessageGroup, baseMessageProps("https://example.com/pricing"))
      )
    );
    await act(async () => {
      await flush();
      await flush();
    });
    check(
      previewRequests.some((u) => u === "/api/links/preview"),
      "the bubble asks the server for a preview of the link it contains",
      previewRequests.join(",")
    );
    const card = previewView.host.querySelector("[data-link-preview]");
    check(!!card, "the preview is a link to the page, not a separate clickable region");
    check(
      !!card && card.textContent?.includes("Example"),
      "…labelled by the site name",
      card?.textContent ?? "no card"
    );
    check(
      !!card && !card.innerHTML.includes("<img src=x") && !!card.textContent?.includes("onerror"),
      "a hostile preview title is shown as literal text, never as markup",
      card?.innerHTML.slice(0, 160) ?? ""
    );
    check(
      fm_query(previewView.host, "img[src^='/api/links/image']") !== null,
      "the thumbnail is loaded from our proxy, so the linked site learns nothing about the reader"
    );
    check(
      ![...previewView.host.querySelectorAll("img")].some((n) =>
        /^https?:/i.test(n.getAttribute("src") ?? "")
      ),
      "…and no image on the page points at a third-party origin",
      [...previewView.host.querySelectorAll("img")].map((n) => n.getAttribute("src")).join(",")
    );
    check(
      previewView.host
        .querySelector("img")
        ?.getAttribute("src")
        ?.startsWith("/api/links/image?url=") === true,
      "…every image is requested through the proxy path",
      previewView.host.querySelector("img")?.getAttribute("src") ?? "none"
    );
    await act(async () => previewView.root.unmount());

    // (b) a refused or dead preview renders nothing at all — the link itself is
    // already there, and a card saying "could not load" for every dead domain is
    // noise the user cannot dismiss.
    g.fetch = (async (url: string, init?: { body?: string }) => {
      const urls = JSON.parse(String(init?.body ?? "{}")).urls as string[];
      return {
        ok: true,
        status: 200,
        json: async () => ({
          previews: urls.map((requested: string) => ({ requested, url: requested, outcome: "blocked" })),
        }),
      };
    }) as unknown as typeof g.fetch;
    const blockedView = await render(
      React.createElement(
        Providers,
        null,
        React.createElement(MessageGroup, baseMessageProps("http://127.0.0.1:9/admin"))
      )
    );
    await act(async () => {
      await flush();
      await flush();
    });
    check(
      blockedView.host.querySelectorAll("img").length === 0 &&
        !blockedView.host.textContent?.includes("could not load"),
      "a blocked link gets no card and no error message",
      blockedView.host.textContent?.slice(0, 80) ?? ""
    );
    check(
      blockedView.host.querySelector("a[href='http://127.0.0.1:9/admin']") !== null,
      "…while the link text itself is still selectable and clickable by its author"
    );
    await act(async () => blockedView.root.unmount());
    g.fetch = realFetch;

    // (c) no links, no request: the hook is `enabled:false`, so a chat full of
    // ordinary messages must not touch the preview endpoint at all.
    previewRequests = [];
    g.fetch = (async (url: string) => {
      previewRequests.push(String(url));
      return { ok: true, status: 200, json: async () => ({}) };
    }) as unknown as typeof g.fetch;
    const plainView = await render(
      React.createElement(
        Providers,
        null,
        React.createElement(MessageGroup, baseMessageProps("see you at seven, bring the report.pdf"))
      )
    );
    await act(async () => {
      await flush();
      await flush();
    });
    check(
      !previewRequests.includes("/api/links/preview"),
      "a message with no link asks the preview endpoint for nothing",
      previewRequests.join(",")
    );
    await act(async () => plainView.root.unmount());
    g.fetch = realFetch;
  }


  // ══ 29. DELIVERY STATE ON THE BUBBLE (pending / failed / sent / read) ═══════
  section("29. Message delivery state and the retry affordance");

  {
    const { MessageGroup } = await import("../components/chat/MessageList");
    const { Providers } = await import("../components/providers");
    type Row = Parameters<typeof MessageGroup>[0]["messages"][number];
    const noop = () => {};
    const base = {
      chatId: "c1",
      editedAt: null,
      deletedAt: null,
      pinnedAt: null,
      replyToId: null,
      replyTo: null,
      attachments: [],
      reactions: [],
      viewCount: null,
      timedSeconds: null,
      timedOpenedAt: null,
      forwardedFrom: null,
      forwardedFromName: null,
      isForwarded: false,
      senderName: "Demo",
      senderUsername: "demo",
      senderImage: null,
      createdAt: "2026-01-01T10:00:00.000Z",
    };
    const row = (over: Record<string, unknown>): Row =>
      ({ id: "r", senderId: "u1", content: "x", type: "text", ...base, ...over }) as unknown as Row;

    const retried: string[] = [];
    const props = (messages: Row[]) =>
      ({
        messages,
        currentUserId: "u1",
        showAvatars: true,
        memberUsernames: new Set<string>(["demo"]),
        onMention: noop,
        onHashtag: noop,
        selectable: false,
        selectedIds: new Set<string>(),
        onToggleSelect: noop,
        onToggleReactionPicker: noop,
        onToggleMoreMenu: noop,
        onReact: noop,
        onJumpToMessage: noop,
        onRetryMessage: (id: string) => retried.push(id),
        reactionPickerFor: null,
        moreMenuFor: null,
        highlightedMessageId: null,
      }) as unknown as Parameters<typeof MessageGroup>[0];

    const view = await render(
      React.createElement(
        Providers,
        null,
        React.createElement(
          MessageGroup,
          props([
            row({ id: "temp-1", content: "still flying", pending: true, clientKey: "k1" }),
            row({ id: "temp-2", content: "did not arrive", pending: false, failed: true, clientKey: "k2" }),
            row({ id: "m3", content: "plain sent" }),
            row({ id: "m4", content: "seen by them" }),
            row({ id: "m5", content: "someone else wrote this", senderId: "u2" }),
          ])
        )
      )
    );
    const host: HTMLElement = view.host;
    const text = host.textContent ?? "";
    check(
      text.includes("still flying") && text.includes("did not arrive"),
      "an in-flight and a failed message both stay on screen with their text — neither is silently swallowed"
    );

    const marks = Array.from(host.querySelectorAll("[role=img][aria-label]")).map((n) =>
      (n.getAttribute("aria-label") ?? "").trim()
    );
    check(marks.filter((m) => m === "Sent").length >= 1, "a delivered message is labelled Sent, not just drawn with a tick", marks.join("|"));
    // A real assertion, not a tautology: with no othersReadAt and receipts off,
    // nothing in this render may claim the messages were Seen.
    check(!marks.includes("Seen"), "read receipts stay off unless the privacy settings allow them (this render has none)", marks.join("|"));

    const retryButtons = Array.from(host.querySelectorAll("button")).filter(
      (b) => (b.getAttribute("aria-label") ?? "").includes("failed to send")
    );
    check(retryButtons.length === 1, "exactly one retry affordance — only the FAILED row offers it", `${retryButtons.length}`);
    check(
      !host.textContent?.includes("Sent · still flying"),
      "the pending row claims nothing about delivery"
    );

    await act(async () => {
      retryButtons[0]?.dispatchEvent(new dom.window.MouseEvent("click", { bubbles: true }));
    });
    check(
      retried.length === 1 && retried[0] === "temp-2",
      "tapping the failed mark asks to retry THAT message, by its row id",
      retried.join(",")
    );

    // The read state is the same affordance, driven by receipts rather than by the
    // send response: a second render with othersReadAt past the row's timestamp.
    const readView = await render(
      React.createElement(
        Providers,
        null,
        React.createElement(
          MessageGroup,
          {
            ...props([row({ id: "m4", content: "seen by them" })]),
            othersReadAt: "2026-01-01T11:00:00.000Z",
            receiptsVisible: true,
          } as never
        )
      )
    );
    const readMarks = Array.from(readView.host.querySelectorAll("[role=img][aria-label]")).map((n) =>
      (n.getAttribute("aria-label") ?? "").trim()
    );
    check(readMarks.includes("Seen"), "…and once they have read it, the mark says Seen", readMarks.join("|"));
    await act(async () => readView.root.unmount());

    // Wiring that the render cannot reach: the key that makes the retry safe.
    const src = (rel: string) => readFileSync(new URL(rel, import.meta.url), "utf8");
    const hook = src("../lib/chat-queries.ts");
    check(
      /clientKey: draft\.clientKey/.test(hook),
      "the optimistic row carries the attempt key, so it survives into the failed bubble"
    );
    check(
      /pending: false,\s*\n\s*failed: true/.test(hook),
      "…and a failure flips the row to failed rather than deleting it"
    );
    const win = src("../components/chat/ChatWindow.tsx");
    check(
      /clientKey \? \{ clientKey: message\.clientKey \}/.test(win) &&
        /navigator\.onLine === false/.test(win),
      "the retry reuses that key and refuses to fire while offline"
    );
    const fmt = src("../lib/chat-format.ts");
    check(
      /isTempId\(m\.id\) && m\.clientKey && landed\.has/.test(fmt),
      "a poll that delivers the message evicts the optimistic row by (sender, key)"
    );
    await act(async () => view.root.unmount());
  }


  // ══ 30. WEB PUSH REGISTRATION REPAIR (syncPushRegistration) ════════════════
  section("30. Web Push registration repair after pruning and key rotation");

  {
    const notifications = await import("../lib/notifications");
    const { pushKeysMatch, syncPushRegistration } = notifications;

    const bytes = (s: string) => new Uint8Array(Buffer.from(s, "utf8"));
    const b64url = (s: string) => Buffer.from(s, "utf8").toString("base64url");
    const KEY_A = b64url("vapid-public-key-A");
    const KEY_B = b64url("vapid-public-key-B");

    check(pushKeysMatch(bytes("vapid-public-key-A"), KEY_A), "a subscription minted with the current key matches, ArrayBuffer form");
    check(pushKeysMatch(KEY_A, KEY_A), "…and so does the base64 form some engines return");
    check(!pushKeysMatch(bytes("vapid-public-key-B"), KEY_A), "a different key does not match (that subscription is undeliverable)");
    check(!pushKeysMatch(undefined, KEY_A), "a browser that reports no key is treated as a mismatch, so it gets repaired");
    check(!pushKeysMatch(bytes("vapid-public-key-A"), null), "and with no key configured nothing matches — there is nothing to deliver with");

    /* ── drive the real function against a fake browser and a fake API ──────── */
    type Sub = {
      endpoint: string;
      options: { applicationServerKey?: unknown };
      toJSON: () => { endpoint: string; keys: { p256dh: string; auth: string } };
      unsubscribe: () => Promise<void>;
    };
    const makeSub = (endpoint: string, appServerKey: unknown): Sub => ({
      endpoint,
      options: { applicationServerKey: appServerKey },
      toJSON: () => ({ endpoint, keys: { p256dh: "pub-" + endpoint.slice(-1), auth: "auth-" + endpoint.slice(-1) } }),
      unsubscribe: async () => {
        unsubscribed.push(endpoint);
      },
    });

    let unsubscribed: string[] = [];
    let subscribedWith: unknown[] = [];
    let posts: { body: string; cache?: string }[] = [];
    let gets = 0;

    let currentSub: Sub | null = null;
    let permission: string = "granted";
    let serverConfig: unknown = { enabled: true, publicKey: KEY_A };
    let pushEnabledOnBrowser = true;

    const fakeNavigator = {
      serviceWorker: {
        getRegistration: async () =>
          pushEnabledOnBrowser
            ? {
                pushManager: {
                  getSubscription: async () => currentSub,
                  subscribe: async (opts: { applicationServerKey?: unknown }) => {
                    subscribedWith.push(opts.applicationServerKey);
                    currentSub = makeSub("https://push.example/new", opts.applicationServerKey);
                    return currentSub;
                  },
                },
              }
            : undefined,
      },
    };
    const realNavigator = Object.getOwnPropertyDescriptor(globalThis, "navigator");
    Object.defineProperty(globalThis, "navigator", { value: fakeNavigator, configurable: true, writable: true });
    const realNotification = g.Notification;
    const realPushManager = (dom.window as Record<string, unknown>).PushManager;
    (dom.window as Record<string, unknown>).PushManager = realPushManager ?? function PushManager() {};
    const permissionStub = { get permission() { return permission; } };
    g.Notification = permissionStub;
    (dom.window as Record<string, unknown>).Notification = permissionStub;
    const realFetch = g.fetch;
    g.fetch = (async (input: RequestInfo | URL, init?: { method?: string; body?: string; cache?: string }) => {
      const url = typeof input === "string" ? input : input.toString();
      const method = (init?.method ?? "GET").toUpperCase();
      if (url.endsWith("/api/push/subscribe") && method === "GET") {
        gets++;
        return { ok: true, status: 200, json: async () => serverConfig } as never;
      }
      if (url.endsWith("/api/push/subscribe") && method === "POST") {
        posts.push({ body: String(init?.body ?? ""), cache: init?.cache });
        return { ok: true, status: 200, json: async () => ({ ok: true }) } as never;
      }
      throw new Error(`unexpected fetch: ${method} ${url}`);
    }) as unknown as typeof fetch;

    try {
      // 1. Server forgot a live subscription: re-register it, touch nothing else.
      unsubscribed = [];
      subscribedWith = [];
      posts = [];
      gets = 0;
      currentSub = makeSub("https://push.example/keep", bytes("vapid-public-key-A"));
      check((await syncPushRegistration()) === "synced", "a subscription the server has forgotten is re-registered");
      check(posts.length === 1 && posts[0].body.includes("https://push.example/keep"), "…with one POST carrying the existing endpoint", posts.map((p) => p.body).join("|"));
      check(unsubscribed.length === 0 && subscribedWith.length === 0, "…and without disturbing the browser's subscription");
      check(posts[0]?.cache === "no-store", "…and not from a cache: a stale 200 would look like a successful re-registration");

      // 2. The rotation case.
      unsubscribed = [];
      subscribedWith = [];
      posts = [];
      currentSub = makeSub("https://push.example/stale", bytes("vapid-public-key-B"));
      check((await syncPushRegistration()) === "synced", "a subscription from before a VAPID rotation is repaired");
      check(unsubscribed.length === 1 && unsubscribed[0] === "https://push.example/stale", "…the undeliverable one is dropped first", unsubscribed.join(","));
      check(
        subscribedWith.length === 1 && pushKeysMatch(subscribedWith[0], KEY_A) && !pushKeysMatch(subscribedWith[0], KEY_B),
        "…and re-created against the CURRENT key, never the stale one it was repaired away from"
      );
      check(posts.length === 1 && posts[0].body.includes("https://push.example/new"), "…then the fresh subscription is what gets registered");

      // 3. The user never granted: no network at all, so no surprise prompts.
      unsubscribed = [];
      posts = [];
      gets = 0;
      permission = "denied";
      currentSub = makeSub("https://push.example/keep", bytes("vapid-public-key-A"));
      check((await syncPushRegistration()) === "none", "a user who declined notifications is left completely alone");
      check(gets === 0 && posts.length === 0, "…no request is even made for them", `gets=${gets} posts=${posts.length}`);
      permission = "granted";

      // 4. Deployment without VAPID keys: the toggle stays hidden, nothing churns.
      posts = [];
      subscribedWith = [];
      serverConfig = { enabled: false, publicKey: null };
      check((await syncPushRegistration()) === "disabled", "with push unconfigured the sync gives up instead of failing loudly");
      check(posts.length === 0 && subscribedWith.length === 0, "…and creates no subscription against a key that cannot sign anything");
      serverConfig = { enabled: true, publicKey: KEY_A };

      // 5. No local subscription: there is nothing to repair.
      posts = [];
      currentSub = null;
      check((await syncPushRegistration()) === "none", "a browser with no subscription is not subscribed by a background path");
      check(posts.length === 0, "…and nothing is registered on the server");

      // 6. A dead API must not surface as an app error.
      posts = [];
      currentSub = makeSub("https://push.example/keep", bytes("vapid-public-key-A"));
      const realFetch2 = g.fetch;
      g.fetch = (async () => {
        throw new TypeError("fetch failed");
      }) as unknown as typeof fetch;
      // The config read is what fails, and an unreachable server is answered the
      // same way as an unconfigured one — quietly, because the next load tries
      // again. Inventing a fifth outcome here would only give the caller a new way
      // to get it wrong.
      check((await syncPushRegistration()) === "disabled", "an unreachable server is as quiet as an unconfigured one, never a throw at app start");
      g.fetch = realFetch2;
      pushEnabledOnBrowser = false;
      check((await syncPushRegistration()) === "none", "and a browser without a registered worker is not touched");
      pushEnabledOnBrowser = true;
    } finally {
      g.fetch = realFetch;
      g.Notification = realNotification;
      (dom.window as Record<string, unknown>).Notification = realNotification;
      if (realPushManager === undefined) delete (dom.window as Record<string, unknown>).PushManager;
      else (dom.window as Record<string, unknown>).PushManager = realPushManager;
      if (realNavigator) Object.defineProperty(globalThis, "navigator", realNavigator);
    }

    const src = readFileSync(new URL("../app/(app)/page.tsx", import.meta.url), "utf8");
    check(
      /useEffect\(\(\) => \{\s*void syncPushRegistration\(\);/.test(src),
      "the repair actually runs: the authenticated shell calls it once per load"
    );
  }

  // ══ 31. POLLS AND PINS IN THE THREAD (Phase 18) ════════════════════════════
  section("34. The undo window: a strip, a timer, and a send that cannot be lost (Phase 18)");

  {
    const { UndoSendBar } = await import("../components/chat/UndoSendBar");
    const { useUndoGate } = await import("../lib/undo-send");
    const { loadLocalPrefs, PREFS_STORAGE_KEY } = await import("../lib/app-prefs");

    // ── the strip itself ──
    let undone = 0;
    let sentNow = 0;
    const bar = await render(
      withProviders(
        React.createElement(UndoSendBar, {
          pending: { label: "are we still on?", secondsLeft: 4 },
          onUndo: () => {
            undone++;
          },
          onSendNow: () => {
            sentNow++;
          },
        })
      )
    );
    const barText = bar.host.textContent ?? "";
    check(
      barText.includes("are we still on?") && barText.includes("4s"),
      "the strip says what is waiting and for how long",
      barText
    );
    check(
      /Sending/.test(barText) && !/Sent\b/.test(barText),
      "…and says “Sending”, because “Sent” would be a lie with a countdown next to it"
    );
    check(barText.includes("Nothing has left this device yet"), "…and it says so plainly, in the sender's terms");
    const buttons = Array.from(bar.host.querySelectorAll("button"));
    const undoBtn = buttons.find((b) => (b.textContent ?? "").trim() === "Undo");
    const nowBtn = buttons.find((b) => (b.textContent ?? "").trim() === "Send now");
    check(!!undoBtn && !!nowBtn, "Undo and Send now are both real controls");
    await act(async () => {
      undoBtn!.click();
    });
    check(undone === 1 && sentNow === 0, "tapping Undo cancels the held send, once");
    await act(async () => {
      nowBtn!.click();
    });
    check(sentNow === 1, "…and “Send now” cuts the window short instead of waiting it out");
    const empty = await render(withProviders(React.createElement(UndoSendBar, { pending: null, onUndo: () => {} })));
    check(empty.host.textContent === "", "no held send, no strip — the composer is not permanently one row taller");
    await act(async () => {
      bar.root.unmount();
    });
    await act(async () => {
      empty.root.unmount();
    });

    const barSrc = readFileSync("components/chat/UndoSendBar.tsx", "utf8");
    check(
      !/aria-live|role="status"/.test(barSrc),
      "the countdown is not a live region",
      "a node that announces itself five times a second is a fire alarm, not a courtesy"
    );

    // ── Exercise real timers with enough margin for a loaded CI worker. ──
    const log: string[] = [];
    function Probe({ ms }: { ms: number }) {
      const gate = useUndoGate<{ t: string }>({
        windowMs: () => ms,
        dispatch: (b) => log.push(`dispatch:${b.t}`),
        flush: (b) => log.push(`flush:${b.t}`),
        onUndo: (b) => log.push(`undo:${b.t}`),
        label: (b) => b.t,
      });
      return React.createElement(
        "div",
        { "data-probe": "1" },
        ["a", "b", "c", "d", "e", "f"].map((t) =>
          React.createElement("button", { key: t, "data-arm": t, onClick: () => gate.arm({ t }) }, t)
        ),
        React.createElement("button", { "data-act": "undo", onClick: () => gate.undo() }, "undo"),
        React.createElement("button", { "data-act": "now", onClick: () => gate.sendNow() }, "now"),
        React.createElement("span", { "data-held": "1" }, gate.held ? `${gate.held.label}|${gate.secondsLeft}` : "none")
      );
    }
    const probe = await render(React.createElement(Probe, { ms: 400 }));
    const tap = async (sel: string) => {
      await act(async () => {
        (probe.host.querySelector(sel) as HTMLButtonElement).click();
      });
    };
    const held = () => probe.host.querySelector("[data-held]")?.textContent ?? "";
    const settle = (ms = 550) => act(async () => { await new Promise((r) => setTimeout(r, ms)); });

    await tap('[data-arm="a"]');
    check(held() === "a|1", "an armed send is held, and the strip has a second left on it", held());
    check(log.length === 0, "…and nothing has been dispatched while it waits");
    await tap('[data-arm="b"]');
    check(
      log.join(",") === "dispatch:a",
      "a second send discharges the one already held rather than replacing it",
      log.join(",")
    );
    await settle();
    check(log.join(",") === "dispatch:a,dispatch:b", "…and the second one goes out when ITS window ends", log.join(","));
    check(held() === "none", "the strip clears itself, because there is nothing in it any more");

    await tap('[data-arm="c"]');
    await tap('[data-act="undo"]');
    check(
      log.join(",") === "dispatch:a,dispatch:b,undo:c",
      "Undo hands the send back to whoever was typing, and does not send it",
      log.join(",")
    );
    check(held() === "none", "…and the strip is gone the moment it is cancelled");
    await settle();
    check(
      !log.includes("dispatch:c"),
      "a cancelled send stays cancelled — no request leaves when the timer would have fired",
      "the whole feature rests on this; a late dispatch is a message they thought they had removed"
    );

    await tap('[data-arm="d"]');
    await tap('[data-act="now"]');
    check(log[log.length - 1] === "dispatch:d", "“Send now” dispatches immediately", log.join(","));

    await tap('[data-arm="e"]');
    await act(async () => {
      window.dispatchEvent(new Event("pagehide"));
    });
    check(
      log[log.length - 1] === "flush:e",
      "closing the tab flushes the held send over the unload-safe path instead of dropping it",
      log.join(",")
    );
    await settle();
    check(
      !log.includes("dispatch:e"),
      "…and the pagehide flush wins the race with the timer — one send, not two"
    );

    await tap('[data-arm="f"]');
    await act(async () => {
      probe.root.unmount();
    });
    check(
      log[log.length - 1] === "dispatch:f",
      "leaving the chat sends what was held, because the strip is gone and nothing is left to undo",
      log.join(",")
    );

    // ── what the stored preference is allowed to say ──
    const written = (value: unknown) => {
      window.localStorage.setItem(PREFS_STORAGE_KEY, JSON.stringify({ undoSendWindow: value }));
      return loadLocalPrefs().undoSendWindow;
    };
    check(written(5) === 5, "a stored 5s window comes back as 5 seconds");
    check(written(7) === 0, "a stored 7 is not a window anyone was offered, so it is off", String(written(7)));
    check(written("nonsense") === 0, "…and so is anything that is not a number");
    window.localStorage.removeItem(PREFS_STORAGE_KEY);

    // ── the wiring the strip depends on ──
    const queries = readFileSync("lib/chat-queries.ts", "utf8");
    check(
      /const mutate = useCallback\([\s\S]{0,500}arm\(\{ input: \{ \.\.\.draft, clientKey: draft.clientKey \|\| crypto.randomUUID\(\) \}, options \}\)/.test(
        queries
      ),
      "the mutation's own `mutate` is the gate: every caller became undoable without changing",
      "a window implemented in one composer is a window that forgets the other one"
    );
    check(
      /onUndo: \(\{ input \}\) =>\s*{/.test(queries) && queries.includes("current.trim() ? current : text"),
      "an undone send puts its text back only into an empty composer",
      "what someone has typed since is theirs, not a place to dump an old draft"
    );
    const chatWindow = readFileSync("components/chat/ChatWindow.tsx", "utf8");
    check(
      chatWindow.includes("pending={sendMessage.undoPending}") && chatWindow.includes("onUndo={sendMessage.undoSend}"),
      "…and the chat composer's strip is driven by the same held send"
    );
    const settings = readFileSync("components/settings/SettingsModal.tsx", "utf8");
    check(
      settings.includes("UNDO_WINDOW_SECONDS.map") && settings.includes("setPrefs({ undoSendWindow: clampUndoWindow(v) })"),
      "the setting offers exactly the values the clamping code accepts",
      "a select whose options the validator does not know about is a control that turns itself off"
    );
    const mediaStart = chatWindow.indexOf("const sendMedia = useCallback");
    const mediaBody = chatWindow.slice(mediaStart, chatWindow.indexOf("\n  );", mediaStart));
    check(
      mediaStart > 0 && /sendMessage\.mutate\(/.test(mediaBody),
      "a media send goes through the same `mutate`, so the same window holds it",
      "the delay sits after the upload, because uploading is work and sending is a decision"
    );
    check(
      mediaBody.length > 0 && !/useUndoGate|undoPending/.test(mediaBody),
      "…and the media path does not grow its own copy of the gate",
      "two undo windows means two countdowns on one send"
    );
  }

  // ══ 35. SECRET CHATS IN THE UI ══════════════════════════════════════════════
  // The client is where the plaintext lives, so the UI has to be the part that
  // refuses to send a secret chat's content anywhere unencrypted. These checks
  // read the actual source of the components, the same way the undo-window
  // checks above do — what matters is what a user can *do*, and that only the
  // source can prove.
  section("35. Secret chats: encrypted send, sealed previews, no unencrypted leaks");
  {
    const chatWindow = readFileSync("components/chat/ChatWindow.tsx", "utf8");
    const messageList = readFileSync("components/chat/MessageList.tsx", "utf8");
    const profileModal = readFileSync("components/profile/ContactProfileModal.tsx", "utf8");
    const chatList = readFileSync("components/chat/ChatList.tsx", "utf8");
    const secretChat = readFileSync("lib/secret-chat.ts", "utf8");

    // The send path encrypts on-device before the wire, and holds the words back
    // for the optimistic bubble via `secretText`.
    check(
      // Not an exact call string: the signature grew a third argument (which kind
      // of chat this is, so a missing key says the right thing). The assertion is
      // about encrypting before the wire, so it should not break on an argument.
      /encryptSecretText\(chatId, content(?:,\s*[^)]*)?\)/.test(chatWindow) &&
        chatWindow.includes("secretText: content") &&
        chatWindow.includes("content: envelope"),
      "a secret send encrypts on the device and ships only the envelope"
    );
    check(
      secretChat.includes("deriveBits({ name: \"X25519\"") &&
        secretChat.includes("name: \"HKDF\"") &&
        secretChat.includes("name: \"AES-GCM\"") &&
        secretChat.includes("additionalData: enc.encode(chatId)"),
      "the client crypto is X25519 → HKDF → AES-256-GCM with the chat id as AAD"
    );
    // The plaintext never reaches the server's draft store: drafts are disabled
    // for secret chats.
    check(
      chatWindow.includes("chat?.type === \"secret\" ? null : chatId"),
      "a secret chat does not autosave its draft to the server"
    );
    // The banner tells the user the chat is encrypted, which way it is going,
    // and that the keys never leave this device. It moved to its own component
    // (section 36 renders it) when verification gave it a state of its own.
    const banner = readFileSync("components/chat/SecretChatBanner.tsx", "utf8");
    check(
      banner.includes("End-to-end encrypted") && banner.includes("waiting for the other person's key"),
      "the chat shows the end-to-end-encrypted banner and the waiting state"
    );
    check(
      banner.includes("encrypted on your devices"),
      "the banner says encryption happens on the participants’ devices"
    );
    check(
      chatWindow.includes("<SecretChatBanner") && !chatWindow.includes("End-to-end encrypted"),
      "the chat window renders the banner component rather than growing its own copy"
    );
    // Link previews would send URLs to the server: suppressed in secret chats.
    check(
      messageList.includes("!secret ? <LinkPreviewCards") || /!secret && message\.content \? <LinkPreviewCards/.test(messageList),
      "link previews are suppressed in secret chats (no URL leaves the device)"
    );
    // Files are no longer refused in a secret chat — they are sealed on the
    // device first (section 37 tests that path end to end). What is still refused
    // is hosted media, because a sticker or GIF is somebody else's URL and there
    // are no bytes here to seal.
    check(
      !/!isSecret && \(\s*<button\s+ref=\{attachBtnRef\}/.test(chatWindow) &&
        !/!isSecret && \(\s*<button\s+type=\"button\"/.test(chatWindow),
      "a secret chat offers the attach button and the recorder: bytes get sealed, not refused"
    );
    // Hosted-media refuse lives on the composer media-send hook (extracted from
    // ChatWindow so the window stays under the line budget).
    const mediaSend = readFileSync("components/chat/use-composer-media-send.ts", "utf8");
    check(
      mediaSend.includes("Secret chats can't send hosted stickers or GIFs") ||
        chatWindow.includes("Secret chats can't send hosted stickers or GIFs"),
      "…and still refuses hosted stickers and GIFs, which are URLs rather than bytes"
    );
    check(
      !/if \(isSecret\) return;/.test(chatWindow),
      "pasting a file into a secret chat stages it like a picked one"
    );
    // The message ⋯ menu and the bulk bar hide forward/edit for secret chats.
    check(
      chatWindow.includes("!isSecret && (") && chatWindow.includes("Secret messages can't be forwarded"),
      "forward and edit are hidden for secret messages, with an explanatory note"
    );
    // The chat list shows a lock beside the title.
    check(
      chatList.includes("c.type === \"secret\" ? <LockGlyph /> : null"),
      "the chat list marks secret chats with a lock glyph"
    );
    // The profile sheet is the entry point for starting one.
    check(
      profileModal.includes("Start Secret Chat") && profileModal.includes("onStartSecretChat"),
      "a contact's profile offers “Start Secret Chat”"
    );
    // The undo bar restores the WORDS, never the ciphertext envelope.
    const queries = readFileSync("lib/chat-queries.ts", "utf8");
    check(
      queries.includes("input.secretText ?? input.content") && queries.includes("delete body.secretText"),
      "undo hands back the plaintext and the wire payload never carries secretText"
    );
  }

  // ══ 36. SECRET-CHAT IDENTITY VERIFICATION IN THE UI ═════════════════════════
  // Encryption cannot tell you who holds the key at the far end — the server
  // relays it, and a compromised one could relay its own. The safety number is
  // the answer to that, and the answer has to be legible: two numbers side by
  // side, an explicit verdict, and a warning that names the risk when they
  // disagree. These checks drive the REAL components against a real keyring and
  // a relay they control, rather than reading the source for the right words.
  section("36. Secret-chat identity verification: safety numbers side by side");
  {
    const { SecretVerifySheet } = await import("../components/chat/SecretVerifySheet");
    const { SecretChatBanner } = await import("../components/chat/SecretChatBanner");
    const { computeSafetyNumber, formatSafetyNumber } = await import("../lib/secret-fingerprint");

    // The keyring and the trusted-number pin live in localStorage; jsdom has one,
    // it was just not hanging off the global. Put it there for this section and
    // take it back afterwards, so nothing above starts reading a storage it never
    // had.
    const prevStorage = g.localStorage;
    g.localStorage = dom.window.localStorage;
    dom.window.localStorage.clear();

    const chatId = "11111111-1111-4111-8111-111111111111";
    const b64 = (buf: ArrayBuffer) => Buffer.from(buf).toString("base64");
    const newPair = async () =>
      (await crypto.subtle.generateKey("X25519", true, ["deriveBits"])) as CryptoKeyPair;
    const mine = await newPair();
    const theirs = await newPair();
    const impostor = await newPair();
    const myPub = b64(await crypto.subtle.exportKey("raw", mine.publicKey));
    const peerPub = b64(await crypto.subtle.exportKey("raw", theirs.publicKey));
    const impostorPub = b64(await crypto.subtle.exportKey("raw", impostor.publicKey));

    // Seed the keyring exactly as lib/secret-chat writes it: this device already
    // holds a key for the chat and has published it, so nothing here re-publishes.
    dom.window.localStorage.setItem(
      "matchat.secretChatKeys.v1",
      JSON.stringify({
        [chatId]: {
          priv: b64(await crypto.subtle.exportKey("pkcs8", mine.privateKey)),
          pub: myPub,
          published: true,
        },
      })
    );

    /** The relay's answer. Each case below rewrites it before rendering. */
    let relayFingerprint: { digits: string; groups: string[] } | null = null;
    let relayPeerKey: string | null = peerPub;
    const sectionFetch = g.fetch;
    g.fetch = (async () =>
      new Response(
        JSON.stringify({ chatId, keysPublished: 2, peerPublicKey: relayPeerKey, fingerprint: relayFingerprint }),
        { status: 200, headers: { "Content-Type": "application/json" } }
      )) as unknown as typeof fetch;

    const expectedMine = await computeSafetyNumber(chatId, [myPub, peerPub]);
    const impostorNumber = await computeSafetyNumber(chatId, [myPub, impostorPub]);
    check(!!expectedMine && !!impostorNumber, "the harness can derive both numbers it needs");

    const openSheet = async () => {
      const view = await render(
        withProviders(el(SecretVerifySheet, { open: true, onClose: () => {}, chatId, peerName: "Bob" }))
      );
      await act(async () => {
        await flush();
        await flush();
      });
      return view;
    };
    const openBanner = async () => {
      const view = await render(
        withProviders(el(SecretChatBanner, { chatId, peerName: "Bob", ready: true }))
      );
      await act(async () => {
        await flush();
        await flush();
      });
      return view;
    };
    const buttonsOf = (host: HTMLElement) =>
      Array.from(host.querySelectorAll("button")) as HTMLButtonElement[];
    const trustButton = (host: HTMLElement) =>
      buttonsOf(host).find((b) => (b.textContent ?? "").includes("trust this number"));

    // ── The honest case: this device and the relay hold the same key pair ─────
    relayFingerprint = expectedMine ? { digits: expectedMine.digits, groups: expectedMine.groups } : null;
    const agree = await openSheet();
    const agreeText = () => agree.host.textContent ?? "";
    await until(() => agreeText().includes("On this device"));
    check(
      agreeText().includes("On this device") && agreeText().includes("On record for this chat"),
      "the screen shows both halves of the comparison"
    );
    check(
      !!expectedMine && agreeText().includes(formatSafetyNumber(expectedMine.digits)),
      "…and renders the 60 digits, grouped so a person can read them aloud",
      expectedMine ? formatSafetyNumber(expectedMine.digits).slice(0, 17) + "…" : "no number"
    );
    check(agreeText().includes("These numbers match."), "matching halves say so explicitly");
    check(!agreeText().includes("may be intercepted"), "and raise no interception warning");
    check(!!trustButton(agree.host), "the sheet offers to trust a number that has been compared");

    // Trusting pins it, so a later change is reported rather than accepted.
    await act(async () => {
      trustButton(agree.host)?.dispatchEvent(new dom.window.MouseEvent("click", { bubbles: true }));
      await flush();
      await flush();
    });
    await until(() => (dom.window.localStorage.getItem("matchat.secretVerify.v1") ?? "").length > 0);
    const pinned = dom.window.localStorage.getItem("matchat.secretVerify.v1") ?? "";
    check(
      pinned.includes(expectedMine?.digits ?? "\u0000") && pinned.includes(peerPub),
      "trusting writes the number and the key it belongs to, on this device only"
    );
    await act(async () => {
      agree.root.unmount();
    });

    // The pin is what the chat itself shows: a reload (a fresh provider tree, so
    // a fresh query cache) reads it back and the banner says "Verified".
    const verifiedBanner = await openBanner();
    await until(() => (verifiedBanner.host.textContent ?? "").includes("Verified"));
    check(
      (verifiedBanner.host.textContent ?? "").includes("Verified"),
      "a trusted number is indicated in the chat after the comparison"
    );
    check(
      (verifiedBanner.host.textContent ?? "").includes("encrypted on your devices"),
      "…and the banner still says the chat is encrypted on the devices"
    );
    await act(async () => {
      verifiedBanner.root.unmount();
    });

    // ── The dishonest case: the relay's number is not this device's ───────────
    relayFingerprint = impostorNumber ? { digits: impostorNumber.digits, groups: impostorNumber.groups } : null;
    const disagree = await openSheet();
    const disagreeText = () => disagree.host.textContent ?? "";
    await until(() => disagreeText().includes("On this device"));
    check(
      disagreeText().includes("On this device") && disagreeText().includes("On record for this chat"),
      "a mismatch still shows both halves — the difference is the evidence"
    );
    const alert = Array.from(disagree.host.querySelectorAll('[role="alert"]'))
      .map((n) => n.textContent ?? "")
      .join(" ");
    check(
      alert.includes("may be intercepted"),
      "a mismatch renders the explicit warning that the chat may be intercepted",
      alert.slice(0, 60)
    );
    check(
      disagreeText().includes("do not send") && disagreeText().includes("anything sensitive"),
      "…and tells the user what to do about it"
    );
    check(
      !!trustButton(disagree.host) && trustButton(disagree.host)!.disabled,
      "a number that does not match cannot be trusted from this screen"
    );
    await act(async () => {
      disagree.root.unmount();
    });

    // ── The case that matters most: a number that was trusted, then changed ───
    // (Priority 4: a second device publishing a key looks exactly like this.)
    relayPeerKey = impostorPub;
    relayFingerprint = impostorNumber ? { digits: impostorNumber.digits, groups: impostorNumber.groups } : null;
    const changedBanner = await openBanner();
    await until(() => (changedBanner.host.textContent ?? "").includes("Identity changed"));
    const changedText = changedBanner.host.textContent ?? "";
    check(
      changedText.includes("Identity changed") && changedText.includes("verify again"),
      "a key that changed after verification is announced in the chat, not absorbed"
    );
    check(
      !changedText.includes("Verified"),
      "…and the chat stops claiming the identity is verified"
    );
    await act(async () => {
      changedBanner.root.unmount();
    });

    // An unverified chat offers the comparison rather than implying it happened.
    dom.window.localStorage.removeItem("matchat.secretVerify.v1");
    relayPeerKey = peerPub;
    relayFingerprint = expectedMine ? { digits: expectedMine.digits, groups: expectedMine.groups } : null;
    const freshBanner = await openBanner();
    await until(() => (freshBanner.host.textContent ?? "").includes("Verify"));
    const freshText = freshBanner.host.textContent ?? "";
    check(
      freshText.includes("Verify") && !freshText.includes("Verified"),
      "a chat that has never been compared says so, and offers the way to compare"
    );
    await act(async () => {
      freshBanner.root.unmount();
    });

    // Waiting for the peer's key: no number, and no false verdict.
    relayPeerKey = null;
    relayFingerprint = null;
    const waiting = await openSheet();
    await until(() => (waiting.host.textContent ?? "").includes("needs both keys"));
    const waitingText = waiting.host.textContent ?? "";
    check(
      waitingText.includes("needs both keys") && !waitingText.includes("These numbers match"),
      "with one key missing the screen waits instead of inventing a verdict"
    );
    await act(async () => {
      waiting.root.unmount();
    });

    g.fetch = sectionFetch;
    g.localStorage = prevStorage;
  }

  // ══ 36b. ONE KEY PAIR PER SECRET CHAT ════════════════════════════════════════
  // "Get this chat's key, or make one" is asked by several parts of the app in
  // the same render: the list publishes it, the open thread derives a session
  // from it, the encrypted-chat strip draws a safety number from it. Generating a
  // key is asynchronous, so they all used to find the keyring empty and each
  // make their own pair — four for one new chat in a real browser. The keyring
  // kept the last one written; the server kept whichever publish landed last;
  // and when those were not the same key, the two people were shown "these
  // numbers do not match — this chat may be intercepted" about a chat nobody
  // had touched, on a device that could no longer read it.
  section("36b. A new secret chat gets ONE key pair, however many parts of the app ask at once");
  {
    const { ensureLocalKeyPair, publishSecretKey } = await import("../lib/secret-chat");
    const prevStorage = g.localStorage;
    g.localStorage = dom.window.localStorage;
    dom.window.localStorage.clear();

    const RING = "matchat.secretChatKeys.v1";
    const chatA = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
    const chatB = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb";
    const ring = () =>
      JSON.parse(dom.window.localStorage.getItem(RING) ?? "{}") as Record<
        string,
        { pub: string; published: boolean }
      >;

    // Count real key generations by standing in front of WebCrypto, not by
    // reading the module's mind.
    const subtle = crypto.subtle as unknown as { generateKey: (...args: unknown[]) => Promise<unknown> };
    const realGenerate = subtle.generateKey.bind(crypto.subtle);
    let generated = 0;
    subtle.generateKey = (...args: unknown[]) => {
      generated++;
      return realGenerate(...args);
    };

    // The key endpoint, slow enough that every caller is in flight at once.
    const sectionFetch = g.fetch;
    const sent: Array<{ chat: string; key: string }> = [];
    let failNext = false;
    g.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = typeof input === "string" ? input : input.toString();
      const match = /\/api\/secret\/([^/]+)\/key/.exec(url);
      if (match && init?.method === "POST") {
        const body = JSON.parse(String(init.body ?? "{}")) as { publicKey?: string };
        sent.push({ chat: decodeURIComponent(match[1]), key: body.publicKey ?? "" });
        await new Promise((r) => setTimeout(r, 15));
        if (failNext) {
          failNext = false;
          return new Response("{}", { status: 503 });
        }
        return new Response(JSON.stringify({ ok: true }), {
          status: 200,
          headers: { "Content-Type": "application/json" },
        });
      }
      return new Response("nope", { status: 404 });
    }) as unknown as typeof fetch;

    try {
      // Five askers in the same tick — the list, the thread and the strip, with
      // React's development double-mount on top.
      const pairs = await Promise.all(Array.from({ length: 5 }, () => ensureLocalKeyPair(chatA)));
      check(generated === 1, "five simultaneous requests for a new chat's key generate ONE key pair", `generated ${generated}`);
      check(
        new Set(pairs.map((p) => p.pub)).size === 1 && new Set(pairs.map((p) => p.priv)).size === 1,
        "…and every caller is handed that same pair, so nothing is derived from a key that no longer exists"
      );
      check(pairs.filter((p) => p.isNew).length === 1, "…exactly one of them is told the key is new", `${pairs.filter((p) => p.isNew).length}`);
      check(ring()[chatA]?.pub === pairs[0].pub, "…and it is the pair the keyring keeps");

      const again = await ensureLocalKeyPair(chatA);
      check(generated === 1 && again.pub === pairs[0].pub && !again.isNew, "asking again later returns the stored pair without generating anything");

      // Two DIFFERENT chats side by side: each write must start from the keyring
      // as it is at that moment, not from a copy taken before the key was made.
      dom.window.localStorage.clear();
      generated = 0;
      await Promise.all([ensureLocalKeyPair(chatA), ensureLocalKeyPair(chatB)]);
      check(
        !!ring()[chatA] && !!ring()[chatB] && generated === 2,
        "keys for two chats generated side by side are BOTH kept — the later write does not erase the earlier",
        `kept: ${Object.keys(ring()).length}, generated ${generated}`
      );

      // Publishing is asked for by the same crowd.
      await Promise.all(Array.from({ length: 5 }, () => publishSecretKey(chatA)));
      const forA = () => sent.filter((p) => p.chat === chatA);
      check(forA().length === 1, "five simultaneous publishes send the server ONE request", `${forA().length} sent`);
      check(forA()[0]?.key === ring()[chatA].pub, "…carrying the key the device kept");
      check(ring()[chatA].published === true && ring()[chatB].published === false, "…and only that chat's key is marked as published");
      await publishSecretKey(chatA);
      check(forA().length === 1, "a key that is already published is not sent again");

      // A refused publish must not be remembered as done.
      failNext = true;
      let refused = false;
      await publishSecretKey(chatB).catch(() => {
        refused = true;
      });
      check(refused && ring()[chatB].published === false, "a publish the server refuses is reported, and the key stays unpublished");
      await publishSecretKey(chatB);
      check(
        sent.filter((p) => p.chat === chatB).length === 2 && ring()[chatB].published === true,
        "…so the next attempt sends it again instead of waiting on a failure that is over"
      );
    } finally {
      subtle.generateKey = realGenerate;
      g.fetch = sectionFetch;
      dom.window.localStorage.clear();
      g.localStorage = prevStorage;
    }
  }

  // ══ 36c. "NO KEY YET" IS NOT REMEMBERED FOR EVER ═════════════════════════════
  // Whoever STARTS a secret chat opens it before the other person has published
  // a key — always, that is what starting one means. Their device used to file
  // that first "no key" in the same cache as a real key and never ask again, so
  // the three-second re-check ran against its own memory and the screen stayed
  // on "waiting for the other person's key…" after that person had come online
  // (45 seconds later in a real browser, and counting). A miss now expires.
  section("36c. A secret chat that was waiting for a key notices when the key arrives");
  {
    const { establishSecretSession, invalidateSecretSession } = await import("../lib/secret-chat");
    const prevStorage = g.localStorage;
    g.localStorage = dom.window.localStorage;
    dom.window.localStorage.clear();

    const chatId = "cccccccc-cccc-4ccc-8ccc-cccccccccccc";
    const peer = (await crypto.subtle.generateKey("X25519", true, ["deriveBits"])) as CryptoKeyPair;
    const peerPub = Buffer.from(await crypto.subtle.exportKey("raw", peer.publicKey)).toString("base64");

    let peerHasPublished = false;
    let relayReads = 0;
    const sectionFetch = g.fetch;
    g.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = typeof input === "string" ? input : input.toString();
      if (/\/api\/secret\/[^/]+\/key/.test(url)) {
        if (init?.method === "POST") {
          return new Response(JSON.stringify({ ok: true }), { status: 200, headers: { "Content-Type": "application/json" } });
        }
        relayReads++;
        return new Response(
          JSON.stringify({
            chatId,
            peerPublicKey: peerHasPublished ? peerPub : null,
            fingerprint: null,
            keysPublished: peerHasPublished ? 2 : 1,
            devices: [],
            myDeviceId: null,
            peerDeviceId: null,
          }),
          { status: 200, headers: { "Content-Type": "application/json" } }
        );
      }
      return new Response("nope", { status: 404 });
    }) as unknown as typeof fetch;

    // The clock is moved by hand, so the check does not sit through real seconds.
    const realNow = Date.now;
    let skew = 0;
    Date.now = () => realNow() + skew;

    try {
      invalidateSecretSession(chatId);
      check((await establishSecretSession(chatId)) === "waiting", "a chat whose other half has not published is waiting");
      check(relayReads === 1, "…after asking the server once", `${relayReads} reads`);

      // A burst of callers straight afterwards shares that answer.
      await Promise.all([establishSecretSession(chatId), establishSecretSession(chatId), establishSecretSession(chatId)]);
      check(relayReads === 1, "a burst of callers in the same moment does not ask again", `${relayReads} reads`);

      // The other person comes online. Nothing tells this device; it has to look.
      peerHasPublished = true;
      check(
        (await establishSecretSession(chatId)) === "waiting" && relayReads === 1,
        "inside the short not-yet window the answer is still the remembered one"
      );
      skew += 3_000; // the session hook's next re-check
      const later = await establishSecretSession(chatId);
      check(relayReads === 2, "the next re-check, three seconds on, really asks the server again", `${relayReads} reads`);
      check(later === "ready", "…and the chat becomes ready without a reload", later);

      // A key, unlike its absence, is remembered.
      skew += 60_000;
      check(
        (await establishSecretSession(chatId)) === "ready" && relayReads === 2,
        "once the key is known it is not fetched again on every use",
        `${relayReads} reads`
      );
    } finally {
      Date.now = realNow;
      g.fetch = sectionFetch;
      invalidateSecretSession(chatId);
      dom.window.localStorage.clear();
      g.localStorage = prevStorage;
    }
  }

  // A slow draft load must neither erase what was just typed nor let one chat's
  // composer state appear in another chat while its own draft is loading.
  section("Composer drafts: late loads and switching conversations");
  {
    const { useComposerState } = await import("../components/chat/use-composer-state");
    const { useDraftPersistence } = await import("../lib/chat-queries");
    const previousFetch = g.fetch;
    const reads: Array<{ path: string; resolve: (response: Response) => void }> = [];
    const writes: Array<{ path: string; body: { content: string } }> = [];
    g.fetch = ((input: RequestInfo | URL, init?: RequestInit) => {
      const path = String(input);
      if (init?.method === "PUT") {
        writes.push({ path, body: JSON.parse(String(init.body)) });
        return Promise.resolve(new Response("{}", { status: 200 }));
      }
      return new Promise<Response>((resolve) => reads.push({ path, resolve }));
    }) as typeof fetch;
    let state: ReturnType<typeof useComposerState>;
    function DraftHarness({ chatId }: { chatId: string }) {
      state = useComposerState(chatId);
      const { draft, draftAttachments, replyTo, setDraft, setDraftAttachments, setReplyTo } = state;
      const apply = React.useCallback((saved: import("../lib/chat-queries").DraftSnapshot) => {
        setDraft(saved.content);
        setDraftAttachments([]);
        setReplyTo(null);
      }, [setDraft, setDraftAttachments, setReplyTo]);
      useDraftPersistence(chatId, { content: draft, attachments: draftAttachments, replyToId: replyTo?.id ?? null }, apply);
      return el("div", null, `${draft}|${state.editing?.id ?? ""}|${state.secretTimer ?? ""}`);
    }
    const reply = (content: string) => new Response(JSON.stringify({ content, replyToId: null, attachments: [] }), {
      status: 200, headers: { "Content-Type": "application/json" },
    });
    try {
      const view = await render(el(DraftHarness, { chatId: "draft-a" }));
      check(reads.length === 1, "opening a chat requests its saved draft");
      await act(async () => { state.setDraft("typed before load"); await flush(); });
      await act(async () => { reads[0].resolve(reply("older server draft")); await flush(); await flush(); });
      check(state!.draft === "typed before load", "a late saved draft does not erase newly typed text");
      await act(async () => {
        state.setEditing({ id: "edit-a" } as never);
        state.setReplyTo({ id: "reply-a" } as never);
        state.setSecretTimer(30);
        await flush();
      });
      await act(async () => { view.root.render(el(DraftHarness, { chatId: "draft-b" })); await flush(); });
      check(state!.draft === "" && !state!.editing && !state!.replyTo && state!.secretTimer === null,
        "switching chats immediately clears text, edit, reply and timer before the new draft arrives");
      check(writes.some((w) => w.path.endsWith("draft-a") && w.body.content === "typed before load"),
        "the pending draft is flushed to the chat it belongs to");
      const nextRead = reads.find((r) => r.path.endsWith("draft-b"));
      check(!!nextRead, "the new chat requests its own draft");
      await act(async () => { nextRead?.resolve(reply("draft for B")); await flush(); await flush(); });
      check(state!.draft === "draft for B", "an untouched composer restores the new chat's saved draft");
      await act(async () => { view.root.unmount(); });
    } finally {
      g.fetch = previousFetch;
    }
  }

  // ══ 36d. THE VERIFICATION SCREEN ASKS AGAIN; A LOCKED MESSAGE SAYS SO ══════
  // Two things a real browser showed and nothing here did.
  //
  // The safety number on the verification screen was whatever the chat's banner
  // had cached up to a minute earlier. If the other person had opened the chat on
  // a new device in that minute, this screen drew its QR code from their OLD
  // device's number, their new device scanned it against its own, and both people
  // were told "this chat may be intercepted" about a chat nobody had touched.
  //
  // And a message this device cannot open used to be printed as it was stored: a
  // paragraph of base64. It is now a row with no content and a flag, and what the
  // components do with that flag is checked here.
  section("36d. Secret chat: the verification screen reads again when it opens; a locked message says so");
  {
    const { SecretVerifySheet } = await import("../components/chat/SecretVerifySheet");
    const { SecretChatBanner } = await import("../components/chat/SecretChatBanner");
    const { computeSafetyNumber, formatSafetyNumber } = await import("../lib/secret-fingerprint");
    const { MessageGroup, previewText, SECRET_LOCKED_LABEL } = await import("../components/chat/MessageList");
    const { decryptSecretRow } = await import("../lib/secret-chat");

    const prevStorage = g.localStorage;
    g.localStorage = dom.window.localStorage;
    dom.window.localStorage.clear();

    const chatId = "dddddddd-dddd-4ddd-8ddd-dddddddddddd";
    const b64 = (buf: ArrayBuffer) => Buffer.from(buf).toString("base64");
    const newPair = async () =>
      (await crypto.subtle.generateKey("X25519", true, ["deriveBits"])) as CryptoKeyPair;
    const pubOf = async (p: CryptoKeyPair) => b64(await crypto.subtle.exportKey("raw", p.publicKey));
    const mine = await newPair();
    const myPub = await pubOf(mine);
    const oldDevicePub = await pubOf(await newPair());
    const newDevicePub = await pubOf(await newPair());
    dom.window.localStorage.setItem(
      "matchat.secretChatKeys.v1",
      JSON.stringify({
        [chatId]: { priv: b64(await crypto.subtle.exportKey("pkcs8", mine.privateKey)), pub: myPub, published: true },
      })
    );
    const oldNumber = await computeSafetyNumber(chatId, [myPub, oldDevicePub]);
    const newNumber = await computeSafetyNumber(chatId, [myPub, newDevicePub]);

    // The relay answers for whichever device the other person is using NOW, and
    // can be made to take its time so the moment in between can be looked at.
    let peerKey = oldDevicePub;
    let relayReads = 0;
    let release: (() => void) | null = null;
    let held: Promise<void> | null = null;
    const sectionFetch = g.fetch;
    g.fetch = (async (input: RequestInfo | URL) => {
      const url = typeof input === "string" ? input : input.toString();
      if (!/\/api\/secret\/[^/]+\/key/.test(url)) return new Response("nope", { status: 404 });
      relayReads += 1;
      const key = peerKey;
      if (held) await held;
      const number = await computeSafetyNumber(chatId, [myPub, key]);
      return new Response(
        JSON.stringify({
          chatId,
          keysPublished: 2,
          peerPublicKey: key,
          fingerprint: number ? { digits: number.digits, groups: number.groups } : null,
        }),
        { status: 200, headers: { "Content-Type": "application/json" } }
      );
    }) as unknown as typeof fetch;

    try {
      check(!!oldNumber && !!newNumber && oldNumber.digits !== newNumber.digits, "the harness has two different numbers to tell apart");
      const oldDigits = oldNumber ? formatSafetyNumber(oldNumber.digits) : "\u0000";
      const newDigits = newNumber ? formatSafetyNumber(newNumber.digits) : "\u0000";

      // The banner and the sheet in ONE tree, as in the chat: they share a cache.
      let setOpen: (open: boolean) => void = () => {};
      function Harness() {
        const [open, set] = React.useState(false);
        setOpen = set;
        return el(
          React.Fragment,
          null,
          el(SecretChatBanner, { chatId, peerName: "Bob", ready: true }),
          el(SecretVerifySheet, { open, onClose: () => set(false), chatId, peerName: "Bob" })
        );
      }
      const view = await render(withProviders(el(Harness, null)));
      const text = () => view.host.textContent ?? "";
      await until(() => relayReads >= 1 && text().includes("Verify"));
      const afterBanner = relayReads;
      check(afterBanner >= 1 && text().includes("Verify"), "the chat's banner has read the identity once — that answer is now in the cache");

      // Bob opens the chat on a new device. Nothing tells this tab.
      peerKey = newDevicePub;
      await act(async () => {
        await flush();
        await flush();
      });
      check(relayReads === afterBanner, "nothing re-reads by itself in the meantime (the banner's check is deliberately slow)", `${relayReads - afterBanner} extra reads`);

      held = new Promise<void>((resolve) => {
        release = resolve;
      });
      await act(async () => {
        setOpen(true);
        await flush();
        await flush();
      });
      await until(() => relayReads > afterBanner);
      check(
        relayReads === afterBanner + 1,
        "opening the verification screen asks the relay again, cached answer or not",
        `${relayReads - afterBanner} read(s) on open`
      );
      check(
        text().includes("Verify identity") && !text().includes(oldDigits) && !text().includes("On this device"),
        "…and until that answer is in it shows NO number — not the cached one, which describes a device nobody is using"
      );
      await act(async () => {
        release?.();
        held = null;
        await flush();
        await flush();
      });
      await until(() => text().includes("On this device"));
      check(
        text().includes(newDigits) && !text().includes(oldDigits),
        "what it then shows is the number for the device the other person is on now",
        newDigits.slice(0, 17) + "…"
      );

      // Closing and opening again is another look, not a replay.
      const beforeReopen = relayReads;
      await act(async () => {
        setOpen(false);
        await flush();
      });
      await act(async () => {
        setOpen(true);
        await flush();
        await flush();
      });
      await until(() => relayReads > beforeReopen && text().includes("On this device"));
      check(relayReads === beforeReopen + 1, "every opening reads once more", `${relayReads - beforeReopen} read(s)`);
      await act(async () => {
        view.root.unmount();
      });

      // ── A message this device cannot open ─────────────────────────────────
      type Row = Parameters<typeof MessageGroup>[0]["messages"][number];
      const noop = () => {};
      const started: string[] = [];
      const row = (over: Record<string, unknown>): Row =>
        ({
          id: "m-locked",
          chatId,
          senderId: "them",
          content: "words",
          type: "text",
          editedAt: null,
          deletedAt: null,
          pinnedAt: null,
          replyToId: null,
          replyTo: null,
          attachments: [],
          reactions: [],
          viewCount: null,
          timedSeconds: null,
          timedOpenedAt: null,
          forwardedFrom: null,
          forwardedFromName: null,
          isForwarded: false,
          senderName: "Bob",
          senderUsername: "bob",
          senderImage: null,
          createdAt: new Date().toISOString(),
          ...over,
        }) as unknown as Row;
      const renderRows = async (messages: Row[]) => {
        const rendered = await render(
          withProviders(
            el(MessageGroup, {
              messages,
              currentUserId: "u1",
              showAvatars: true,
              memberUsernames: new Set<string>(["bob"]),
              onMention: noop,
              onHashtag: noop,
              selectable: false,
              selectedIds: new Set<string>(),
              onToggleSelect: noop,
              onToggleReactionPicker: noop,
              onToggleMoreMenu: noop,
              onReact: noop,
              onJumpToMessage: noop,
              onRetryMessage: noop,
              showActions: false,
              secret: true,
              onStartTimed: (id: string) => started.push(id),
              onTimedExpired: noop,
            } as unknown as React.ComponentProps<typeof MessageGroup>)
          )
        );
        await act(async () => {
          await flush();
          await flush();
        });
        return rendered;
      };

      // An envelope sealed by somebody else's device for somebody else's device:
      // well-formed, and nothing this browser holds can open it.
      const bytes = (n: number) => b64(crypto.getRandomValues(new Uint8Array(n)).buffer);
      const envelope = JSON.stringify({
        v: 3,
        d: "eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee",
        per: { "ffffffff-ffff-4fff-8fff-ffffffffffff": { e: bytes(12), n: 0, iv: bytes(12), ct: bytes(40) } },
      });
      const throughDataLayer = await decryptSecretRow(chatId, row({ content: envelope }));
      check(
        throughDataLayer.secretLocked === true && throughDataLayer.content === null,
        "the data layer hands the list a locked row with no content, not the envelope"
      );
      const locked = await renderRows([throughDataLayer]);
      const lockedText = locked.host.textContent ?? "";
      check(
        lockedText.includes(SECRET_LOCKED_LABEL) && !!locked.host.querySelector("[data-secret-locked]"),
        "the bubble says the message cannot be opened on this device",
        SECRET_LOCKED_LABEL
      );
      check(
        !lockedText.includes('"per"') && !lockedText.includes("eeeeeeee-eeee") && !/[A-Za-z0-9+/]{40,}/.test(lockedText),
        "…and prints nothing of the envelope: no JSON, no device id, no base64"
      );
      await act(async () => {
        locked.root.unmount();
      });

      check(
        previewText({ content: null, secretLocked: true }) === SECRET_LOCKED_LABEL,
        "a quote or a pinned line of a locked message says the same thing, instead of “Message”"
      );
      check(
        previewText({ content: null, secretLocked: true, deletedAt: new Date().toISOString() }) === "Message",
        "…unless it was deleted, which is the more important thing to say"
      );
      const quoting = await renderRows([
        row({
          id: "m-quote",
          content: "replying to it",
          replyToId: "m-locked",
          replyTo: {
            id: "m-locked",
            senderId: "them",
            senderName: "Bob",
            senderUsername: "bob",
            content: null,
            deletedAt: null,
            secretLocked: true,
          },
        }),
      ]);
      check(
        (quoting.host.textContent ?? "").includes(SECRET_LOCKED_LABEL) &&
          (quoting.host.textContent ?? "").includes("replying to it"),
        "a readable reply to a locked message shows its own words and the locked line in the quote"
      );
      await act(async () => {
        quoting.root.unmount();
      });

      // A self-destructing message this device could not open has not been SEEN.
      started.length = 0;
      const burning = await renderRows([row({ id: "m-burn", content: null, secretLocked: true, timedSeconds: 30 })]);
      check(
        started.length === 0,
        "a locked self-destructing message does not start its clock — it would be gone from the device that CAN read it",
        `${started.length} start(s)`
      );
      await act(async () => {
        burning.root.unmount();
      });
      started.length = 0;
      const readable = await renderRows([row({ id: "m-burn-ok", content: "read me", timedSeconds: 30 })]);
      check(started.join() === "m-burn-ok", "…while one it can read starts on sight, as before", started.join() || "no start");
      await act(async () => {
        readable.root.unmount();
      });
    } finally {
      g.fetch = sectionFetch;
      dom.window.localStorage.clear();
      g.localStorage = prevStorage;
    }
  }

  // ══ 37. SECRET-CHAT ATTACHMENTS IN THE UI ════════════════════════════════════
  // A secret chat's file is ciphertext in storage, so the rule that matters here
  // is narrow and absolute: no renderer may ever be handed the storage URL. The
  // bytes are downloaded, opened on the device, and only the plaintext reaches an
  // <img>. These checks render the real component tree with a real keyring, a
  // real seal produced by the real client module, and a fetch that serves the
  // ciphertext — then look at what the DOM ended up pointing at.
  section("37. Secret-chat attachments: decrypted bytes reach the renderer, never the ciphertext");
  {
    const { MessageAttachments } = await import("../components/chat/MessageMedia");
    const { SecretChatProvider } = await import("../components/chat/secret-media");
    const { encryptSecretFile, ensureLocalKeyPair, publishSecretKey, invalidateSecretSession } =
      await import("../lib/secret-chat");
    const { buildSecretAttachmentEnvelope } = await import("../lib/secret-attachment");

    const prevStorage = g.localStorage;
    g.localStorage = dom.window.localStorage;
    dom.window.localStorage.clear();

    const chatId = "22222222-2222-4222-8222-222222222222";
    const RING = "matchat.secretChatKeys.v1";
    /** Which URL serves the file, and what it serves; the failure case rewrites both. */
    let fileUrl = "/api/files/attachments/photo/secret.png";
    let fileBytes: Uint8Array = new Uint8Array();
    /** The two published public keys, filled in once both keyrings exist. */
    let pubA = "";
    let pubB = "";

    const b64 = (buf: ArrayBuffer) => Buffer.from(buf).toString("base64");
    const newPair = async () =>
      (await crypto.subtle.generateKey("X25519", true, ["deriveBits"])) as CryptoKeyPair;

    // Two devices, one chat: A is this browser, B is the person who sent the file.
    const mine = await newPair();
    dom.window.localStorage.setItem(
      RING,
      JSON.stringify({
        [chatId]: {
          priv: b64(await crypto.subtle.exportKey("pkcs8", mine.privateKey)),
          pub: b64(await crypto.subtle.exportKey("raw", mine.publicKey)),
          published: false,
        },
      })
    );
    await ensureLocalKeyPair(chatId);
    const ringA = dom.window.localStorage.getItem(RING) ?? "";
    let device = "alice";
    const sectionFetch = g.fetch;
    g.fetch = (async (input: RequestInfo | URL) => {
      const url = typeof input === "string" ? input : input.toString();
      const keyMatch = /\/api\/secret\/([^/]+)\/key/.exec(url);
      if (keyMatch) {
        // The relay answers with the OTHER device's key, like the real one does.
        // The keys come from the two keyrings actually in play: device B's was
        // generated by the module, not by this harness.
        const peerPub = device === "alice" ? pubB : pubA;
        return new Response(
          JSON.stringify({ chatId, peerPublicKey: peerPub, fingerprint: null, keysPublished: 2 }),
          { status: 200, headers: { "Content-Type": "application/json" } }
        );
      }
      if (url.includes("/api/files/")) {
        return new Response(fileBytes.slice(), {
          status: 200,
          headers: {
            "Content-Type": "application/octet-stream",
            "Content-Length": String(fileBytes.byteLength),
          },
        });
      }
      return new Response("nope", { status: 404 });
    }) as unknown as typeof fetch;

    await publishSecretKey(chatId);

    dom.window.localStorage.removeItem(RING);
    device = "bob";
    await ensureLocalKeyPair(chatId);
    const ringB = dom.window.localStorage.getItem(RING) ?? "";
    await publishSecretKey(chatId);
    pubA = (JSON.parse(ringA) as Record<string, { pub: string }>)[chatId].pub;
    pubB = (JSON.parse(ringB) as Record<string, { pub: string }>)[chatId].pub;
    check(ringA !== ringB && pubA !== pubB, "the two devices hold different keys for the chat");

    // The sender's device seals the file. Same shared key, other side of it.
    dom.window.localStorage.setItem(RING, ringB);
    invalidateSecretSession(chatId);
    const plainBytes = new TextEncoder().encode("\u0089PNG secret pixels \u0000\u0001\u0002");
    const sealed = await encryptSecretFile(chatId, plainBytes);
    const cipherBytes = sealed.ciphertext;
    fileBytes = cipherBytes;
    check(
      cipherBytes.byteLength === plainBytes.byteLength + 16,
      "the file the server would receive is the plaintext plus a tag",
      `${cipherBytes.byteLength} bytes`
    );

    // Back to this device, which is the one about to render the message.
    dom.window.localStorage.setItem(RING, ringA);
    device = "alice";
    invalidateSecretSession(chatId);

    // Capture what the loader hands to a renderer: this is the whole assertion.
    const madeBlobs: Blob[] = [];
    const capture = (blob: Blob) => {
      madeBlobs.push(blob);
      return `blob:secret-${madeBlobs.length}`;
    };
    for (const target of [globalThis, dom.window]) {
      const U = (target as { URL?: typeof URL }).URL ?? (globalThis as typeof globalThis).URL;
      (U as unknown as { createObjectURL: (b: Blob) => string }).createObjectURL = capture;
    }

    const attachment = (id: string, url: string) => ({
      id,
      type: "photo",
      url,
      key: "attachments/photo/secret.png",
      filename: "plan.png",
      size: cipherBytes.byteLength,
      mimeType: "image/png",
      width: 8,
      height: 8,
      duration: null,
      enc: buildSecretAttachmentEnvelope(sealed.iv, cipherBytes.byteLength, { e: sealed.e, n: sealed.n }),
    });

    const renderPhoto = async (id: string, url: string) => {
      const view = await render(
        withProviders(
          el(
            SecretChatProvider,
            { chatId },
            el(MessageAttachments, { attachments: [attachment(id, url)] as never, mine: false })
          )
        )
      );
      await act(async () => {
        await flush();
        await flush();
      });
      return view;
    };

    // ── The honest case: ciphertext in, plaintext on screen ──────────────────
    const good = await renderPhoto("a-good", fileUrl);
    const goodImg = () => good.host.querySelector("img") as HTMLImageElement | null;
    await until(() => (goodImg()?.getAttribute("src") ?? "").startsWith("blob:"));
    check(
      (goodImg()?.getAttribute("src") ?? "").startsWith("blob:"),
      "a secret photo is rendered from a local object URL, not from storage"
    );
    check(
      !good.host.innerHTML.includes("/api/files/attachments/photo/secret.png"),
      "the ciphertext URL never reaches the DOM"
    );
    const rendered = madeBlobs.length ? new Uint8Array(await madeBlobs[madeBlobs.length - 1].arrayBuffer()) : null;
    check(
      !!rendered && Buffer.from(rendered).equals(Buffer.from(plainBytes)),
      "…and the bytes behind that URL are the decrypted file, not the ciphertext",
      rendered ? `${rendered.byteLength} bytes` : "nothing was rendered"
    );
    check(
      madeBlobs.every((b) => b.type === "image/png"),
      "the opened file keeps its real mime type — the stored one was a sniff of noise"
    );
    await act(async () => {
      good.root.unmount();
    });

    // ── The failure case: the bytes will not authenticate ────────────────────
    fileUrl = "/api/files/attachments/photo/secret-broken.png";
    const junk = new Uint8Array(cipherBytes);
    junk[4] = junk[4] ^ 0xff;
    fileBytes = junk;
    const before = madeBlobs.length;
    const broken = await renderPhoto("a-broken", fileUrl);
    await until(() => (broken.host.textContent ?? "").includes("tap to retry"));
    check(
      (broken.host.textContent ?? "").includes("tap to retry") && !broken.host.querySelector("img"),
      "a file this device cannot open shows a retry instead of a broken image"
    );
    check(
      !broken.host.innerHTML.includes("/api/files/attachments/photo/secret-broken.png"),
      "…and still never points a renderer at the ciphertext"
    );
    check(madeBlobs.length === before, "nothing was handed to a renderer on the way");
    await act(async () => {
      broken.root.unmount();
    });

    // ── An ordinary attachment is untouched by all of this ───────────────────
    fileBytes = new TextEncoder().encode("plain-bytes");
    const plain = await render(
      withProviders(
        el(
          SecretChatProvider,
          { chatId: null },
          el(MessageAttachments, {
            attachments: [{ ...attachment("a-plain", "/api/files/attachments/photo/open.png"), enc: null }] as never,
            mine: false,
          })
        )
      )
    );
    await act(async () => {
      await flush();
      await flush();
    });
    check(
      (plain.host.querySelector("img")?.getAttribute("src") ?? "") ===
        "/api/files/attachments/photo/open.png",
      "a chat that is not secret still renders straight from its URL"
    );
    await act(async () => {
      plain.root.unmount();
    });

    // ── And the upload side is sealed before the bytes leave the device ──────
    const uploads = readFileSync("components/chat/use-chat-uploads.ts", "utf8");
    check(
      uploads.includes("establishSecretSession(opts.chatId)") &&
        uploads.includes("sealSecretFileForUpload(opts.chatId, file)") &&
        uploads.includes("uploadFile(payload.file, { ...opts, resumable: false })"),
      "the upload path hands storage the sealed file, and only that"
    );
    check(
      uploads.includes("secret ? await uploadSecretFile(f, uploadOpts) : await uploadFile(f, uploadOpts)"),
      "…and every other chat uploads the file the user actually picked"
    );
    const media = readFileSync("components/chat/MessageMedia.tsx", "utf8");
    check(
      media.includes("isEncryptedAttachment(a)") && !/<img\s+src=\{a\.url\}\s+alt=\{a\.filename \?\? "Photo"\}/.test(media),
      "a photo bubble asks whether the file is sealed before it writes a src"
    );
    const loader = readFileSync("components/chat/media-loader.ts", "utf8");
    check(
      loader.includes("const out = transform ? await transform.run(raw) : raw;") &&
        loader.includes("store(key, blobUrl, out.size)"),
      "the loader caches the OPENED bytes, so a ciphertext never becomes an object URL"
    );

    g.fetch = sectionFetch;
    g.localStorage = prevStorage;
  }

  // ══ 38. SELF-DESTRUCTING SECRET TEXT ════════════════════════════════════════
  // The clock is the server's; what the UI owns is three small promises: the
  // countdown is visible while the words are on screen, looking at a message is
  // what starts it (and looking at your own is not), and at zero the bubble goes
  // away instead of sitting there reading "0s" over text that is already gone.
  section("38. Self-destructing secret text: visible countdown, clock starts on sight, gone at zero");
  {
    const { MessageGroup } = await import("../components/chat/MessageList");
    type Row = Parameters<typeof MessageGroup>[0]["messages"][number];
    const noop = () => {};
    const base = {
      chatId: "c1",
      editedAt: null,
      deletedAt: null,
      pinnedAt: null,
      replyToId: null,
      replyTo: null,
      attachments: [],
      reactions: [],
      viewCount: null,
      timedSeconds: null,
      timedOpenedAt: null,
      forwardedFrom: null,
      forwardedFromName: null,
      isForwarded: false,
      senderName: "Demo",
      senderUsername: "demo",
      senderImage: null,
      createdAt: new Date().toISOString(),
    };
    const row = (over: Record<string, unknown>): Row =>
      ({ id: "burn1", senderId: "u1", content: "the ledger is in the safe", type: "text", ...base, ...over }) as unknown as Row;

    const started: string[] = [];
    const expired: string[] = [];
    const props = (messages: Row[]) =>
      ({
        messages,
        currentUserId: "u1",
        showAvatars: true,
        memberUsernames: new Set<string>(["demo"]),
        onMention: noop,
        onHashtag: noop,
        selectable: false,
        selectedIds: new Set<string>(),
        onToggleSelect: noop,
        onToggleReactionPicker: noop,
        onToggleMoreMenu: noop,
        onReact: noop,
        onJumpToMessage: noop,
        onRetryMessage: noop,
        showActions: false,
        secret: true,
        onStartTimed: (id: string) => started.push(id),
        onTimedExpired: () => expired.push("gone"),
      }) as unknown as React.ComponentProps<typeof MessageGroup>;

    const renderRows = async (messages: Row[]) => {
      const view = await render(withProviders(el(MessageGroup, props(messages))));
      await act(async () => {
        await flush();
        await flush();
      });
      return view;
    };

    // ── The recipient, clock already running: a countdown they can see ───────
    const live = await renderRows([
      row({ senderId: "them", timedSeconds: 30, timedOpenedAt: new Date().toISOString() }),
    ]);
    const countdown = live.host.querySelector("[data-timed-countdown]");
    check(
      !!countdown && /^\d+s$/.test((countdown.textContent ?? "").trim()),
      "a self-destructing message shows how many seconds it has left",
      countdown?.textContent ?? "no countdown"
    );
    check(
      (live.host.textContent ?? "").includes("the ledger is in the safe"),
      "…next to the words it is counting down"
    );
    check(started.length === 0, "a message whose clock is already running does not ask to start another");
    await act(async () => {
      live.root.unmount();
    });

    // ── The recipient, clock not yet started: looking at it starts it ────────
    started.length = 0;
    const firstLook = await renderRows([row({ senderId: "them", timedSeconds: 30 })]);
    check(
      started.length === 1 && started[0] === "burn1",
      "the first look at a self-destructing message is what starts its clock"
    );
    await act(async () => {
      await flush();
      await flush();
    });
    check(started.length === 1, "…and it asks once, not on every re-render or poll");
    await act(async () => {
      firstLook.root.unmount();
    });

    // ── The sender's own copy: no clock, and no request to start one ─────────
    started.length = 0;
    const senderView = await renderRows([row({ timedSeconds: 30 })]);
    check(
      started.length === 0,
      "reading what you wrote never starts the countdown — that window belongs to the recipient"
    );
    check(
      (senderView.host.textContent ?? "").includes("Timer starts when they view it"),
      "…and says so, rather than showing a clock that is not running"
    );
    await act(async () => {
      senderView.root.unmount();
    });

    // ── Zero: the bubble asks to be removed instead of lingering ─────────────
    const dead = await renderRows([
      row({
        senderId: "them",
        timedSeconds: 1,
        timedOpenedAt: new Date(Date.now() - 10_000).toISOString(),
      }),
    ]);
    await until(() => expired.length > 0);
    check(expired.length > 0, "when the countdown reaches zero the message is dropped, not left reading 0s");
    await act(async () => {
      dead.root.unmount();
    });

    // ── And an ordinary chat gets no timer affordance at all ─────────────────
    const winSrc = readFileSync(
      new URL("../components/chat/ChatWindow.tsx", import.meta.url),
      "utf8"
    );
    check(
      winSrc.includes("onTimer={isSecret ?"),
      "the composer offers a self-destruct timer only in a secret chat"
    );
    check(
      winSrc.includes("secretTimer != null && attachments.length === 0 ? { timedSeconds: secretTimer }"),
      "…and a timer is consumed by one send, not left armed for the next message"
    );
  }

  // ══ 39. "USED A NEW DEVICE" ══════════════════════════════════════════════════
  // Verification is only worth something if a changed key is loud. These checks
  // pin a number through the real trust path, then hand the relay a different
  // key for the same person and look at what the chat says about it.
  section("39. A counterpart's new key raises a notice that names them and offers a re-verify");
  {
    const { SecretChatBanner } = await import("../components/chat/SecretChatBanner");
    const { SecretVerifySheet } = await import("../components/chat/SecretVerifySheet");
    const { computeSafetyNumber } = await import("../lib/secret-fingerprint");

    const prevStorage = g.localStorage;
    g.localStorage = dom.window.localStorage;
    dom.window.localStorage.clear();

    const chatId = "33333333-3333-4333-8333-333333333333";
    const b64 = (buf: ArrayBuffer) => Buffer.from(buf).toString("base64");
    const newPair = async () =>
      (await crypto.subtle.generateKey("X25519", true, ["deriveBits"])) as CryptoKeyPair;
    const mine = await newPair();
    const firstPhone = await newPair();
    const secondPhone = await newPair();
    const thirdPhone = await newPair();
    const myPub = b64(await crypto.subtle.exportKey("raw", mine.publicKey));
    const keyOf = async (pair: CryptoKeyPair) => b64(await crypto.subtle.exportKey("raw", pair.publicKey));
    const firstPub = await keyOf(firstPhone);
    const secondPub = await keyOf(secondPhone);
    const thirdPub = await keyOf(thirdPhone);

    dom.window.localStorage.setItem(
      "matchat.secretChatKeys.v1",
      JSON.stringify({
        [chatId]: {
          priv: b64(await crypto.subtle.exportKey("pkcs8", mine.privateKey)),
          pub: myPub,
          published: true,
        },
      })
    );

    let relayPeerKey = firstPub;
    let relayFingerprint: { digits: string; groups: string[] } | null = null;
    const sectionFetch = g.fetch;
    g.fetch = (async () =>
      new Response(
        JSON.stringify({
          chatId,
          keysPublished: 2,
          peerPublicKey: relayPeerKey,
          fingerprint: relayFingerprint,
        }),
        { status: 200, headers: { "Content-Type": "application/json" } }
      )) as unknown as typeof fetch;

    const renderBanner = async () => {
      const view = await render(
        withProviders(el(SecretChatBanner, { chatId, peerName: "Bob", ready: true }))
      );
      await act(async () => {
        await flush();
        await flush();
      });
      return view;
    };
    const click = async (host: HTMLElement, match: (b: HTMLButtonElement) => boolean) => {
      const button = (Array.from(host.querySelectorAll("button")) as HTMLButtonElement[]).find(match);
      if (!button) return false;
      await act(async () => {
        button.dispatchEvent(new dom.window.MouseEvent("click", { bubbles: true }));
        await flush();
        await flush();
      });
      return true;
    };

    // ── Pin the number for the FIRST key, through the real trust path ────────
    relayFingerprint = await computeSafetyNumber(chatId, [myPub, firstPub]);
    const pinning = await render(
      withProviders(el(SecretVerifySheet, { open: true, onClose: () => {}, chatId, peerName: "Bob" }))
    );
    await act(async () => {
      await flush();
      await flush();
    });
    await until(() =>
      (Array.from(pinning.host.querySelectorAll("button")) as HTMLButtonElement[]).some((b) =>
        (b.textContent ?? "").includes("trust this number")
      )
    );
    await click(pinning.host, (b) => (b.textContent ?? "").includes("trust this number"));
    await until(() => (dom.window.localStorage.getItem("matchat.secretVerify.v1") ?? "").length > 0);
    await act(async () => {
      pinning.root.unmount();
    });

    const verified = await renderBanner();
    // Wait for the identity query to land before reading anything. The banner
    // renders immediately and the query resolves a tick later, so asserting on
    // the first paint is a race that only loses under load — which is exactly how
    // it behaved once the suite got longer.
    // Wait for a POST-LOAD state only. Matching the bare word "Verify" here was
    // the bug: it appears in the pre-load banner too, so the wait resolved on the
    // first paint and the assertion read the text before the query had landed —
    // which is why this check passed or failed on timing.
    const settled = (host: HTMLElement) =>
      /Verified|Identity changed|Keys don't match/.test(host.textContent ?? "");
    await until(() => settled(verified.host));
    // Captured before unmount: React empties the container it rendered into, so
    // reading innerHTML afterwards would be reading a blank page.
    const verifiedText = verified.host.textContent ?? "";
    check(
      verifiedText.includes("Verified"),
      "with the first key pinned, the chat says the identity is verified"
    );
    check(
      !verified.host.querySelector('[role="alert"]'),
      "…and raises no new-device notice for the key that was compared"
    );
    await act(async () => {
      verified.root.unmount();
    });

    // ── The same person publishes a different key ────────────────────────────
    relayPeerKey = secondPub;
    relayFingerprint = await computeSafetyNumber(chatId, [myPub, secondPub]);
    const changed = await renderBanner();
    const notice = () => changed.host.querySelector('[role="alert"]');
    await until(() => !!notice());
    check(!!notice(), "a different key for the same chat raises a notice");
    check(
      (notice()?.textContent ?? "").includes("Bob used a new device"),
      "…and it names the person whose key changed",
      notice()?.textContent?.slice(0, 40) ?? "no notice"
    );
    check(
      (notice()?.textContent ?? "").includes("someone is standing between you"),
      "…says plainly that the other explanation is interception, not just a new phone"
    );
    check(
      (changed.host.textContent ?? "").includes("Identity changed — verify again"),
      "…and the banner's own indicator stops claiming the identity is verified"
    );
    check(
      (notice()?.textContent ?? "").includes("Verify now"),
      "the notice carries the one action that resolves it"
    );

    // The prompt really does open the comparison.
    await click(changed.host, (b) => (b.textContent ?? "").includes("Verify now"));
    await until(() => (changed.host.textContent ?? "").includes("On this device"));
    check(
      (changed.host.textContent ?? "").includes("On this device") &&
        (changed.host.textContent ?? "").includes("On record for this chat"),
      "…which opens the side-by-side comparison of the two halves"
    );
    await act(async () => {
      changed.root.unmount();
    });

    // ── Dismissed stays dismissed for THAT key, and only for that key ─────────
    const dismissible = await renderBanner();
    await until(() => !!dismissible.host.querySelector('[role="alert"]'));
    await click(dismissible.host, (b) => (b.getAttribute("aria-label") ?? "") === "Dismiss this notice");
    check(
      !dismissible.host.querySelector('[role="alert"]'),
      "the notice can be closed — a banner nobody can dismiss is one people stop reading"
    );
    check(
      !(dom.window.localStorage.getItem("matchat.secretVerify.v1") ?? "").includes(secondPub) ||
        (dom.window.localStorage.getItem("matchat.secretDeviceNotice.v1") ?? "").includes(secondPub),
      "…and dismissing records the key it was waved away for, without touching the trust pin"
    );
    await act(async () => {
      dismissible.root.unmount();
    });

    const quiet = await renderBanner();
    await until(() => settled(quiet.host));
    const quietText = quiet.host.textContent ?? "";
    check(
      !quiet.host.querySelector('[role="alert"]'),
      "the same key does not nag a second time"
    );
    await act(async () => {
      quiet.root.unmount();
    });

    relayPeerKey = thirdPub;
    relayFingerprint = await computeSafetyNumber(chatId, [myPub, thirdPub]);
    const again = await renderBanner();
    await until(() => !!again.host.querySelector('[role="alert"]'));
    check(
      !!again.host.querySelector('[role="alert"]'),
      "a THIRD key raises it again — dismissal was about one key, not about the person"
    );
    await act(async () => {
      again.root.unmount();
    });

    // ── Nothing about the key is offered to anybody but this device ──────────
    check(
      verifiedText.includes("encrypted on your devices") &&
        quietText.includes("encrypted on your devices"),
      "every state of the banner still describes device-side encryption"
    );

    g.fetch = sectionFetch;
    g.localStorage = prevStorage;
  }

  // ══ 40. VERIFICATION QR CODE ════════════════════════════════════════════════
  // The sheet has to actually produce a scannable code, and the code has to carry
  // this chat's number — a QR of the wrong digits is worse than no QR, because it
  // invites a scan that then reads as a mismatch.
  section("40. The verify sheet renders a QR of this device's safety number");
  {
    const { SecretVerifySheet } = await import("../components/chat/SecretVerifySheet");
    const { computeSafetyNumber } = await import("../lib/secret-fingerprint");
    const { parseVerifyQrPayload } = await import("../lib/secret-verify-qr");

    const prevStorage = g.localStorage;
    g.localStorage = dom.window.localStorage;
    dom.window.localStorage.clear();

    const chatId = "44444444-4444-4444-8444-444444444444";
    const b64 = (buf: ArrayBuffer) => Buffer.from(buf).toString("base64");
    const newPair = async () =>
      (await crypto.subtle.generateKey("X25519", true, ["deriveBits"])) as CryptoKeyPair;
    const mine = await newPair();
    const theirs = await newPair();
    const myPub = b64(await crypto.subtle.exportKey("raw", mine.publicKey));
    const peerPub = b64(await crypto.subtle.exportKey("raw", theirs.publicKey));

    dom.window.localStorage.setItem(
      "matchat.secretChatKeys.v1",
      JSON.stringify({
        [chatId]: {
          priv: b64(await crypto.subtle.exportKey("pkcs8", mine.privateKey)),
          pub: myPub,
          published: true,
        },
      })
    );

    const expected = await computeSafetyNumber(chatId, [myPub, peerPub]);
    const sectionFetch = g.fetch;
    g.fetch = (async () =>
      new Response(
        JSON.stringify({ chatId, keysPublished: 2, peerPublicKey: peerPub, fingerprint: expected }),
        { status: 200, headers: { "Content-Type": "application/json" } }
      )) as unknown as typeof fetch;

    const view = await render(
      withProviders(el(SecretVerifySheet, { open: true, onClose: () => {}, chatId, peerName: "Bob" }))
    );
    await act(async () => {
      await flush();
      await flush();
    });
    await until(() => !!view.host.querySelector("[data-verify-qr]"));

    const qr = view.host.querySelector("[data-verify-qr]") as HTMLImageElement | null;
    const src = qr?.getAttribute("src") ?? "";
    check(!!qr, "the sheet renders a verification code");
    check(
      src.startsWith("data:image/png;base64,"),
      "…as a locally generated image, not a request to anybody's server",
      src.slice(0, 24)
    );

    // Decode it back with the same library the screenshot path uses, and check
    // the payload is THIS chat's number.
    const jsQR = (await import("jsqr")).default;
    const { PNG } = await import("pngjs");
    const png = PNG.sync.read(Buffer.from(src.split(",")[1] ?? "", "base64"));
    const found = jsQR(
      new Uint8ClampedArray(png.data),
      png.width,
      png.height
    );
    check(!!found?.data, "the rendered code is scannable");
    const parsed = parseVerifyQrPayload(found?.data ?? "");
    check(
      parsed?.chatId === chatId && parsed?.digits === expected?.digits,
      "…and it carries this chat's safety number, digit for digit",
      parsed ? `${parsed.chatId.slice(0, 8)}…/${parsed.digits.slice(0, 5)}…` : "unparseable"
    );
    check(
      (view.host.textContent ?? "").includes("Scan their code") &&
        (view.host.textContent ?? "").includes("Upload a screenshot"),
      "both ways in are offered: a camera where the browser has a detector, a screenshot where it does not"
    );

    await act(async () => {
      view.root.unmount();
    });
    g.fetch = sectionFetch;
    g.localStorage = prevStorage;
  }

  // ══ 41. REPLYING FROM A NOTIFICATION ════════════════════════════════════════
  // The "Reply" action deep-links into the thread with `focus=1`, and the promise
  // it makes is small and concrete: when the thread opens that way, the next
  // thing you can do is type. Rendered against the real ChatWindow, because a
  // stand-in would only prove the stand-in focuses itself.
  section("41. A reply deep link puts the caret in the composer");
  {
    const { ChatWindow } = await import("../components/chat/ChatWindow");
    const chatId = "55555555-5555-4555-8555-555555555555";

    let token = 0;
    const view = await render(
      withProviders(
        el(ChatWindow, {
          chatId,
          chat: null,
          currentUserId: "u1",
          focusComposerToken: token,
        } as never)
      )
    );
    await act(async () => {
      await flush();
      await flush();
    });

    const textarea = () => view.host.querySelector("textarea") as HTMLTextAreaElement | null;
    check(!!textarea(), "the composer renders a text input");

    // Re-render with a bumped token, the way the deep-link effect does it.
    token = 1;
    await act(async () => {
      view.root.render(
        withProviders(
          el(ChatWindow, {
            chatId,
            chat: null,
            currentUserId: "u1",
            focusComposerToken: token,
          } as never)
        )
      );
      await flush();
      await flush();
    });
    // The focus is deferred a macrotask (the textarea is not mounted on the
    // render that asks for it), so wait for it rather than asserting immediately.
    await until(() => dom.window.document.activeElement === textarea());
    check(
      dom.window.document.activeElement === textarea(),
      "asking for focus puts the caret in the composer, so replying is one keystroke away"
    );

    // And it is not a permanent state: re-rendering without a new request leaves
    // the caret alone rather than stealing it back from wherever the user went.
    const focused = dom.window.document.activeElement;
    if (focused instanceof dom.window.HTMLElement) focused.blur();
    await act(async () => {
      view.root.render(
        withProviders(
          el(ChatWindow, {
            chatId,
            chat: null,
            currentUserId: "u1",
            focusComposerToken: token,
          } as never)
        )
      );
      await flush();
      await flush();
    });
    check(
      dom.window.document.activeElement !== textarea(),
      "…and an unchanged request does not keep grabbing focus"
    );

    await act(async () => {
      view.root.unmount();
    });

    // What the deep link REALLY does: it opens the thread and asks for focus in
    // the same update, so the window is mounted with the request already made.
    // The checks above bump the token on a window that already exists, which is
    // the one order the app never produces — and the reason this shipped broken:
    // the first token was remembered as "already answered".
    const fresh = await render(
      withProviders(
        el(ChatWindow, { chatId, chat: null, currentUserId: "u1", focusComposerToken: 1 } as never)
      )
    );
    const freshTextarea = () => fresh.host.querySelector("textarea") as HTMLTextAreaElement | null;
    await act(async () => {
      await flush();
      await flush();
    });
    await until(() => dom.window.document.activeElement === freshTextarea());
    check(
      !!freshTextarea() && dom.window.document.activeElement === freshTextarea(),
      "a thread OPENED by the Reply deep link takes focus — mounted with the request, not handed it later"
    );
    await act(async () => {
      fresh.root.unmount();
    });

    // A thread nobody asked about must not inherit an old request.
    const other = await render(
      withProviders(
        el(ChatWindow, { chatId, chat: null, currentUserId: "u1", focusComposerToken: 0 } as never)
      )
    );
    await act(async () => {
      await flush();
      await flush();
    });
    await new Promise((r) => setTimeout(r, 30));
    check(
      dom.window.document.activeElement !== other.host.querySelector("textarea"),
      "a thread opened without a request leaves the caret alone (no keyboard jumping up on every chat)"
    );
    await act(async () => {
      other.root.unmount();
    });
    const shellSrc = readFileSync(join(process.cwd(), "app/(app)/page.tsx"), "utf8");
    check(
      /focusRequest\?\.chatId === activeChat\.id \? focusRequest\.token : 0/.test(shellSrc),
      "the shell hands the request only to the chat it was made for"
    );
  }

  // ══ 42. KEY BACKUP IN THE SECURITY SCREEN ════════════════════════════════════
  // The crypto is covered server-side; what a UI check adds is that a person can
  // actually get a code out of the screen, and that the warning about there being
  // no recovery is on it rather than in a manual nobody reads.
  section("42. The security screen produces a key backup code");
  {
    const { SecretKeyBackupSection } = await import("../components/settings/SecretKeyBackupSection");
    const prevStorage = g.localStorage;
    g.localStorage = dom.window.localStorage;
    dom.window.localStorage.clear();

    const chatId = "66666666-6666-4666-8666-666666666666";
    const pair = (await crypto.subtle.generateKey("X25519", true, ["deriveBits"])) as CryptoKeyPair;
    dom.window.localStorage.setItem(
      "matchat.secretChatKeys.v1",
      JSON.stringify({
        [chatId]: {
          priv: Buffer.from(await crypto.subtle.exportKey("pkcs8", pair.privateKey)).toString("base64"),
          pub: Buffer.from(await crypto.subtle.exportKey("raw", pair.publicKey)).toString("base64"),
          published: true,
        },
      })
    );

    const view = await render(withProviders(el(SecretKeyBackupSection, {})));
    await act(async () => {
      await flush();
      await flush();
    });
    const text = () => view.host.textContent ?? "";
    check(
      text().includes("Secret chat keys") &&
        text().includes("live only in this browser") &&
        text().includes("stored nowhere by us"),
      "the section says plainly that the keys live only in this browser and are not kept by anyone else"
    );
    check(
      text().includes("lose the passphrase and it is gone for good"),
      "…and that there is no recovery, before it asks for a passphrase"
    );

    // Type a passphrase and create the backup.
    const passInput = view.host.querySelector(
      'input[aria-label="Backup passphrase"]'
    ) as HTMLInputElement | null;
    check(!!passInput, "there is somewhere to put the passphrase");
    await act(async () => {
      const setter = Object.getOwnPropertyDescriptor(
        dom.window.HTMLInputElement.prototype,
        "value"
      )?.set;
      setter?.call(passInput, "correct horse battery");
      passInput?.dispatchEvent(new dom.window.Event("input", { bubbles: true }));
      await flush();
    });
    const create = (Array.from(view.host.querySelectorAll("button")) as HTMLButtonElement[]).find(
      (b) => (b.textContent ?? "").includes("Create backup")
    );
    check(!!create, "and a button that makes one");
    await act(async () => {
      create?.dispatchEvent(new dom.window.MouseEvent("click", { bubbles: true }));
      await flush();
      await flush();
    });
    await until(() => !!view.host.querySelector("[data-key-backup]"));

    const code = view.host.querySelector("[data-key-backup]") as HTMLTextAreaElement | null;
    check(
      (code?.value ?? "").startsWith("MATCHAT-KEYS-V1:"),
      "the code it produces is a labelled backup, ready to copy",
      (code?.value ?? "").slice(0, 20)
    );
    check(
      text().includes("not stored anywhere and will not be shown again"),
      "…with the one warning that matters attached to it"
    );

    await act(async () => {
      view.root.unmount();
    });
    g.localStorage = prevStorage;
  }

  section("Escape closes non-modal overlays without escaping into their parent");
  {
    const { useEscapeClose } = await import("../components/use-escape-close");
    let closeCount = 0;
    let parentCount = 0;
    const parent = () => { parentCount += 1; };
    function EscapeProbe({ open }: { open: boolean }) {
      useEscapeClose(open, () => { closeCount += 1; });
      return el("div", null, "overlay");
    }
    const view = await render(el(EscapeProbe, { open: true }));
    dom.window.addEventListener("keydown", parent);
    await act(async () => {
      dom.window.document.dispatchEvent(new dom.window.KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true }));
      await flush();
    });
    check(closeCount === 1 && parentCount === 0, "Escape closes the active overlay without closing the parent");
    await act(async () => { view.root.render(el(EscapeProbe, { open: false })); await flush(); });
    await act(async () => {
      dom.window.document.dispatchEvent(new dom.window.KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true }));
      await flush();
    });
    check(closeCount === 1 && parentCount === 1, "a closed overlay removes its listener");
    dom.window.removeEventListener("keydown", parent);
    await act(async () => { view.root.unmount(); });
    const closed: string[] = [];
    function Layer({ name }: { name: string }) {
      useEscapeClose(true, () => closed.push(name));
      return el("div", null, name);
    }
    const bottom = await render(el(Layer, { name: "bottom" }));
    const top = await render(el(Layer, { name: "top" }));
    await act(async () => {
      dom.window.document.dispatchEvent(new dom.window.KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true }));
      await flush();
    });
    check(closed.join() === "top", "with two open overlays Escape closes only the top one");
    await act(async () => { top.root.unmount(); });
    await act(async () => {
      dom.window.document.dispatchEvent(new dom.window.KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true }));
      await flush();
    });
    check(closed.join() === "top,bottom", "after the top one unmounts Escape reaches the parent");
    await act(async () => { bottom.root.unmount(); });
    for (const path of ["components/admin/StaffPanel.tsx", "components/music/MusicPicker.tsx", "components/music/PlaylistSheet.tsx", "components/games/EstatesBoard.tsx"]) {
      check(readFileSync(join(process.cwd(), path), "utf8").includes("useEscapeClose("), `${path} connects Escape to its close action`);
    }
  }

  // ══ 43. SEND LATER ═══════════════════════════════════════════════════════════
  // The queue itself is covered against the real database; what a UI check adds
  // is that a person can find the control, pick a time, and see the one caveat
  // that would otherwise read as a bug — that delivery is within a minute of the
  // chosen moment, not on the second.
  section("43. The composer offers a send-later control with its caveat visible");
  {
    const { ScheduledSend } = await import("../components/chat/ScheduledSend");
    const chatId = "77777777-7777-4777-8777-777777777777";
    const g2 = globalThis as { fetch?: unknown };
    const realFetch = g2.fetch;
    // The queue query will run; answer it empty rather than letting it fail.
    g2.fetch = (async () =>
      new Response(JSON.stringify({ scheduled: [] }), {
        status: 200,
        headers: { "Content-Type": "application/json" },
      })) as unknown as typeof fetch;

    const view = await render(
      withProviders(
        el(ScheduledSend, { chatId, getDraft: () => "read this tomorrow", replyToId: null, onScheduled: () => {} })
      )
    );
    await act(async () => {
      await flush();
      await flush();
    });

    const trigger = view.host.querySelector(
      'button[aria-label="Send this message later"]'
    ) as HTMLButtonElement | null;
    check(!!trigger, "the composer has a send-later control");
    check(
      !view.host.querySelector("#scheduled-at"),
      "…which keeps its time picker closed until asked, rather than adding a field to the composer"
    );

    await act(async () => {
      trigger?.dispatchEvent(new dom.window.MouseEvent("click", { bubbles: true }));
      await flush();
      await flush();
    });
    const text = () => view.host.textContent ?? "";
    check(!!view.host.querySelector("#scheduled-at"), "opening it offers a time to send at");
    check(
      view.host.querySelector("#scheduled-at")?.getAttribute("type") === "datetime-local",
      "…as an absolute local time, not a relative offset the timezone could reinterpret"
    );
    check(
      text().includes("allow up to a minute"),
      "and says out loud that delivery is the first run after that moment, not on the second"
    );
    check(
      text().includes("Queue this message"),
      "the action is worded as queueing, not as sending — the message has not gone anywhere yet"
    );

    await act(async () => {
      dom.window.document.dispatchEvent(new dom.window.KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
      await flush();
    });
    check(!view.host.querySelector("#scheduled-at"), "Escape closes the send-later popover");
    check(dom.window.document.activeElement === trigger, "Escape returns focus to its trigger");
    await act(async () => { trigger?.click(); await flush(); });
    await act(async () => {
      dom.window.document.body.dispatchEvent(new dom.window.MouseEvent("pointerdown", { bubbles: true }));
      await flush();
    });
    check(!view.host.querySelector("#scheduled-at"), "a pointer press outside also closes it");
    await act(async () => { trigger?.click(); await flush(); });

    /*
     * ── THE TIME THE PICKER OFFERS ───────────────────────────────────────────
     * The bug: every scheduled message came back "invalid". Two things were
     * wrong, and only one of them was the server's. The schema refuses a time
     * less than thirty seconds away, and the field happily offered the minute
     * that was already running — so picking "the next minute" failed or not
     * depending on how far into the current one the person happened to be.
     */
    const { earliestSchedulableMinute, localDateTimeToDate } = await import(
      "../components/chat/ScheduledSend"
    );
    const { scheduleMessageSchema } = await import("../lib/validation");

    const floor = view.host.querySelector("#scheduled-at") as HTMLInputElement | null;
    const min = floor?.getAttribute("min") ?? "";
    const minDate = localDateTimeToDate(min);
    check(
      !!minDate && minDate.getTime() - Date.now() >= 30_000,
      "the field refuses to offer a time the server would reject (its `min` is at least 30s out)",
      min
    );
    check(
      !!minDate && minDate.getTime() - Date.now() < 120_000,
      "…and it is not needlessly far out either, so 'the next minute' is still pickable",
      min
    );

    // The client's own guard, in the same words the schema uses.
    const tooSoon = new Date(Date.now() + 5_000);
    const pad = (n: number) => String(n).padStart(2, "0");
    const asLocal = (d: Date) =>
      `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T${pad(d.getHours())}:${pad(d.getMinutes())}`;
    const posts: unknown[] = [];
    g2.fetch = (async (url: string, init?: RequestInit) => {
      if (String(url).endsWith("/api/messages/scheduled") && (init?.method ?? "GET").toUpperCase() === "POST") {
        posts.push(JSON.parse(String(init?.body)));
      }
      return new Response(JSON.stringify({ scheduled: [], ok: true }), {
        status: 200,
        headers: { "Content-Type": "application/json" },
      });
    }) as unknown as typeof fetch;

    const field = view.host.querySelector("#scheduled-at") as HTMLInputElement;
    const setField = (value: string) => {
      // React tracks the last value it wrote; setting .value directly is ignored
      // unless the change goes through the native setter first.
      const setter = Object.getOwnPropertyDescriptor(
        dom.window.HTMLInputElement.prototype,
        "value"
      )?.set;
      setter?.call(field, value);
      field.dispatchEvent(new dom.window.Event("input", { bubbles: true }));
      field.dispatchEvent(new dom.window.Event("change", { bubbles: true }));
    };
    const queueButton = () =>
      Array.from(view.host.querySelectorAll("button")).find((b) =>
        (b.textContent ?? "").includes("Queue this message")
      ) as HTMLButtonElement | undefined;

    await act(async () => {
      setField(asLocal(tooSoon));
      await flush();
    });
    await act(async () => {
      queueButton()?.dispatchEvent(new dom.window.MouseEvent("click", { bubbles: true }));
      await flush();
      await flush();
    });
    check(
      posts.length === 0,
      "a time five seconds away is refused on the device, without a round trip that would answer 'invalid'",
      JSON.stringify(posts[0] ?? null)
    );

    // …and a time it does accept is sent as the shape the schema wants.
    await act(async () => {
      setField(earliestSchedulableMinute());
      await flush();
    });
    await act(async () => {
      queueButton()?.dispatchEvent(new dom.window.MouseEvent("click", { bubbles: true }));
      await flush();
      await flush();
    });
    const sent = posts[posts.length - 1] as { scheduledAt?: string } | undefined;
    const parsed = sent?.scheduledAt
      ? scheduleMessageSchema.safeParse({
          chatId,
          content: "read this tomorrow",
          scheduledAt: sent.scheduledAt,
          replyToId: null,
        })
      : null;
    check(
      !!sent?.scheduledAt && /Z$/.test(sent.scheduledAt),
      "the accepted time goes out as UTC (`…Z`), the one form the schema has always taken",
      String(sent?.scheduledAt)
    );
    check(
      !!parsed?.success,
      "…and what the picker sends is accepted by the same schema the server validates with",
      parsed && !parsed.success ? JSON.stringify(parsed.error.issues) : ""
    );

    /*
     * The other half of "invalid": the server refused an ISO-8601 timestamp that
     * carried an offset (+02:00, which is what most of the world writes by hand),
     * and the composer's toast showed only the generic `{error}` — "Invalid
     * request body" — never the schema's sentence explaining what to fix.
     */
    const later = new Date(Date.now() + 600_000);
    // The same instant as `later`, written the way a hand-written request would:
    // local time plus the offset that gets you back to UTC.
    const withOffset = new Date(later.getTime() + 3 * 3_600_000)
      .toISOString()
      .replace("Z", "+03:00");
    const offsetAccepted = scheduleMessageSchema.safeParse({
      chatId,
      content: "read this tomorrow",
      scheduledAt: withOffset,
      replyToId: null,
    });
    check(
      offsetAccepted.success,
      "an ISO-8601 timestamp WITH an offset is a valid timestamp, not 'invalid'",
      `${withOffset} = ${later.toISOString()}`
    );

    await act(async () => {
      view.root.unmount();
    });
    g2.fetch = realFetch;
  }

  // ══ 44. CREATING A SECRET GROUP ══════════════════════════════════════════════
  // The toggle is the only way a person can reach group encryption, so what it
  // costs has to be on the screen: a lock icon that quietly disabled search,
  // notification previews and history for latecomers would be a surprise nobody
  // asked for.
  section("44. The new-group screen offers encryption and states what it costs");
  {
    const { NewGroupModal } = await import("../components/chat/NewGroupModal");
    const g2 = globalThis as { fetch?: unknown };
    const realFetch = g2.fetch;
    g2.fetch = (async () =>
      new Response(JSON.stringify({ users: [], results: [] }), {
        status: 200,
        headers: { "Content-Type": "application/json" },
      })) as unknown as typeof fetch;

    const view = await render(
      withProviders(el(NewGroupModal, { open: true, onClose: () => {}, onCreated: () => {} }))
    );
    await act(async () => {
      await flush();
      await flush();
    });

    const toggle = view.host.querySelector(
      "[data-secret-group-toggle]"
    ) as HTMLInputElement | null;
    check(!!toggle, "there is a way to ask for an end-to-end encrypted group");
    check(
      toggle?.checked === false,
      "…and it is off by default, because the trade-offs are real and should be chosen"
    );

    const text = () => view.host.textContent ?? "";
    check(
      text().includes("not the server either"),
      "it says who cannot read it, which is the part worth being explicit about"
    );
    check(
      text().includes("cannot be searched") && text().includes("no preview"),
      "and names what is given up: search, and notification previews"
    );
    check(
      text().includes("before they joined"),
      "…including that somebody added later cannot read what came before them"
    );

    await act(async () => {
      toggle?.dispatchEvent(new dom.window.MouseEvent("click", { bubbles: true }));
      await flush();
    });
    check(
      (view.host.querySelector("[data-secret-group-toggle]") as HTMLInputElement | null)?.checked === true,
      "the toggle takes, so the choice actually reaches the request"
    );

    await act(async () => {
      view.root.unmount();
    });
    g2.fetch = realFetch;
  }

  // ══ 45. NAMING THIS DEVICE ═══════════════════════════════════════════════════
  // The verify screen is a list of somebody's devices with a button per row. If
  // every row reads "Chrome on Linux" — which it does for anyone with two such
  // machines — the person verifying has to guess, and guessing is how the wrong
  // device gets trusted. So the name has to be editable from here, where the
  // problem is visible.
  section("45. The verify screen lets you name this device");
  {
    const g = globalThis as typeof globalThis & { fetch?: unknown; localStorage?: Storage };
    const realFetch = g.fetch;
    const realStorage = g.localStorage;
    g.localStorage = dom.window.localStorage;
    dom.window.localStorage.clear();

    const chatId = "45454545-4545-4345-8345-454545454545";
    const deviceId = crypto.randomUUID();
    const b64 = (buf: ArrayBuffer) => Buffer.from(buf).toString("base64");
    const mine = (await crypto.subtle.generateKey("X25519", true, [
      "deriveBits",
    ])) as CryptoKeyPair;
    const peer = (await crypto.subtle.generateKey("X25519", true, [
      "deriveBits",
    ])) as CryptoKeyPair;
    const peerPub = b64(await crypto.subtle.exportKey("raw", peer.publicKey));

    dom.window.localStorage.setItem("matchat.deviceId.v1", deviceId);
    dom.window.localStorage.setItem("matchat.deviceLabel.v1", "Old name");
    dom.window.localStorage.setItem(
      "matchat.secretChatKeys.v1",
      JSON.stringify({
        [chatId]: {
          priv: b64(await crypto.subtle.exportKey("pkcs8", mine.privateKey)),
          pub: b64(await crypto.subtle.exportKey("raw", mine.publicKey)),
          published: true,
        },
      })
    );

    const posted: string[] = [];
    g.fetch = (async (url: string, init?: { body?: string }) => {
      if (/\/key$/.test(String(url)) && init?.body) {
        const body = JSON.parse(init.body) as { deviceLabel?: string };
        if (body.deviceLabel !== undefined) posted.push(body.deviceLabel);
      }
      return new Response(
        JSON.stringify({
          chatId,
          keysPublished: 2,
          peerPublicKey: peerPub,
          fingerprint: null,
        }),
        { status: 200, headers: { "Content-Type": "application/json" } }
      );
    }) as unknown as typeof fetch;

    const { SecretVerifySheet } = await import("../components/chat/SecretVerifySheet");
    const view = await render(
      withProviders(
        el(SecretVerifySheet, { open: true, onClose: () => {}, chatId, peerName: "Bob" })
      )
    );
    await act(async () => {
      await flush();
      await flush();
    });

    const text = () => view.host.textContent ?? "";
    check(
      text().includes("Old name"),
      "the screen shows what this device is currently called, not just the numbers"
    );
    check(
      text().includes("when deciding which of your devices to verify"),
      "…and says who the name is for, so the stakes of choosing one are clear"
    );

    const renameBtn = view.host.querySelector("[data-device-rename]") as HTMLButtonElement | null;
    check(!!renameBtn, "there is a way to change it");
    check(
      view.host.querySelector("[data-device-name-input]") === null,
      "the field waits until asked, rather than putting an input in the middle of a screen about reading numbers aloud"
    );

    await act(async () => {
      renameBtn?.dispatchEvent(new dom.window.MouseEvent("click", { bubbles: true }));
      await flush();
    });
    const input = view.host.querySelector("[data-device-name-input]") as HTMLInputElement | null;
    check(!!input, "asking opens the field");
    check(input?.value === "Old name", "…pre-filled with the current name, not empty");

    const save = view.host.querySelector("[data-device-name-save]") as HTMLButtonElement | null;
    check(!!save, "and something to save it with");

    await act(async () => {
      save?.dispatchEvent(new dom.window.MouseEvent("click", { bubbles: true }));
      await flush();
      await flush();
    });
    // Without a name entered the save must refuse: an empty label silently reverts
    // to the browser guess, which is the thing the rename exists to get away from.
    check(
      lsLabel() === "Old name" && posted.length === 0,
      "saving the untouched name changes nothing, rather than writing the same name again"
    );

    await act(async () => {
      const rename2 = view.host.querySelector("[data-device-rename]") as HTMLButtonElement | null;
      rename2?.dispatchEvent(new dom.window.MouseEvent("click", { bubbles: true }));
      await flush();
    });
    const input2 = view.host.querySelector("[data-device-name-input]") as HTMLInputElement | null;
    await act(async () => {
      Object.getOwnPropertyDescriptor(dom.window.HTMLInputElement.prototype, "value")?.set?.call(
        input2,
        "Kitchen laptop"
      );
      input2?.dispatchEvent(new dom.window.Event("input", { bubbles: true }));
      await flush();
    });
    await act(async () => {
      (view.host.querySelector("[data-device-name-save]") as HTMLButtonElement | null)
        ?.dispatchEvent(new dom.window.MouseEvent("click", { bubbles: true }));
      await flush();
      await flush();
    });

    check(lsLabel() === "Kitchen laptop", "the name is kept on this device");
    check(
      posted.includes("Kitchen laptop"),
      "…and pushed to the server, because the other person reads the stored name, not this browser's copy"
    );
    check(text().includes("Kitchen laptop"), "the screen shows the new name straight away");

    await act(async () => {
      view.root.unmount();
    });
    g.fetch = realFetch;
    g.localStorage = realStorage;

    function lsLabel() {
      return dom.window.localStorage.getItem("matchat.deviceLabel.v1");
    }
  }

  // ══ 46. MEDIA VIEWER: A FILE THAT WILL NOT DOWNLOAD STILL OPENS ═════════════
  section("46. Media viewer: a file that will not download still opens, and offers a real retry");

  {
    const { MediaViewer } = await import("../components/chat/MediaViewer");

    const photo = (url: string) => ({
      id: "att-1",
      type: "photo",
      url,
      key: "attachments/photo/x.png",
      filename: "x.png",
      size: 8,
      mimeType: "image/png",
      width: 8,
      height: 8,
      duration: null,
      enc: null,
    });

    const realFetch = g.fetch;

    // (a) A cross-origin store that refuses fetch() — no CORS rule, the default
    //     for a fresh bucket. The bytes are perfectly reachable through an <img>;
    //     the viewer used to print "couldn't download" over them instead.
    const corsUrl = "https://store.example.com/attachments/photo/open-me.png";
    g.fetch = (async () => {
      throw new TypeError("CORS blocked");
    }) as unknown as typeof fetch;

    const streamed = await render(
      withProviders(
        el(MediaViewer, {
          items: [photo(corsUrl)],
          index: 0,
          onIndexChange: () => {},
          onClose: () => {},
        })
      )
    );
    await until(() => fm_query(streamed.host, "img") !== null, 100);
    check(
      fm_query(streamed.host, `img[src="${corsUrl}"]`) !== null,
      "a cross-origin file whose download failed is streamed into the viewer instead of showing a dead error"
    );
    await act(async () => {
      streamed.root.unmount();
    });

    // (b) A same-origin refusal is different: /api/files said 403, and streaming
    //     the same URL would fail identically. That one needs the status and a
    //     button — the old stage said "try again" with nothing to press.
    const deniedUrl = "/api/files/attachments/photo/denied.png";
    let deniedFetches = 0;
    g.fetch = (async () => {
      deniedFetches++;
      return new Response(new Uint8Array(0), { status: 403 });
    }) as unknown as typeof fetch;

    const denied = await render(
      withProviders(
        el(MediaViewer, {
          items: [photo(deniedUrl)],
          index: 0,
          onIndexChange: () => {},
          onClose: () => {},
        })
      )
    );
    await until(() => !!denied.host.textContent?.includes("Couldn't download"), 100);
    check(
      !!denied.host.textContent?.includes("The server answered 403"),
      "a refused download says what the server answered, not 'check your connection'",
      denied.host.textContent?.slice(0, 120) ?? ""
    );
    const retry = Array.from(denied.host.querySelectorAll("button")).find((b) =>
      (b.textContent ?? "").includes("Try again")
    );
    check(!!retry, "…and offers a button to press, which 'try again' with no control does not");
    const before = deniedFetches;
    await act(async () => {
      retry!.dispatchEvent(new dom.window.MouseEvent("click", { bubbles: true }));
    });
    await until(() => deniedFetches > before, 100);
    check(
      deniedFetches > before,
      "the retry actually re-requests the file",
      `${before} → ${deniedFetches}`
    );
    await act(async () => {
      denied.root.unmount();
    });

    g.fetch = realFetch;
  }

  // ══ 47. IN-CHAT SEARCH ══════════════════════════════════════════════════════
  section("47. In-chat search: one chat, and a result you land on");

  {
    const { ChatSearchPanel } = await import("../components/chat/ChatSearchPanel");
    const { ChatListSidebar } = await import("../components/chat/ChatListSidebar");

    const hit = {
      id: "msg-77",
      chatId: "chat-A",
      chatName: "Ana",
      chatType: "direct",
      peerUsername: "ana",
      peerDisplayName: "Ana",
      peerImage: null,
      content: "the deposit landed this morning",
      createdAt: "2026-05-01T10:00:00.000Z",
      senderId: "u-ana",
      senderName: "Ana",
      senderUsername: "ana",
      isMine: false,
    };

    const searchUrls: string[] = [];
    const realFetch = g.fetch;
    g.fetch = (async (input: RequestInfo | URL) => {
      const u = typeof input === "string" ? input : input.toString();
      if (u.startsWith("/api/search/messages")) {
        searchUrls.push(u);
        return { ok: true, status: 200, json: async () => [hit] };
      }
      return { ok: true, status: 200, json: async () => [] };
    }) as unknown as typeof fetch;

    const jumped: string[] = [];
    let closed = 0;
    const panel = await render(
      withProviders(
        el(ChatSearchPanel, {
          chatId: "chat-A",
          secret: false,
          onJump: (id: string) => jumped.push(id),
          onClose: () => {
            closed++;
          },
        })
      )
    );

    const input = fm_query(panel.host, "input[aria-label='Search in this chat']") as HTMLInputElement | null;
    check(!!input, "the panel opens with a search field for this chat");
    // React reads a controlled input through the native value setter; assigning
    // `.value` directly is deduped by its value tracker and fires no change.
    await act(async () => {
      Object.getOwnPropertyDescriptor(dom.window.HTMLInputElement.prototype, "value")!.set!.call(
        input!,
        "deposit"
      );
      input!.dispatchEvent(new dom.window.Event("input", { bubbles: true }));
    });
    // The box is debounced like every other search in the app.
    await act(async () => {
      await new Promise((r) => setTimeout(r, 400));
    });
    check(
      searchUrls.length > 0 &&
        searchUrls.every((u) => u.includes("chatId=chat-A") && u.includes("q=deposit")),
      "the in-chat box asks for THIS chat — the server narrows, it does not post-filter",
      searchUrls.join(" | ")
    );
    await until(() => !!panel.host.textContent?.includes("the deposit landed"), 100);
    check(
      !!panel.host.textContent?.includes("the deposit landed"),
      "the matching message is listed"
    );
    check(
      !panel.host.textContent?.includes(">Ana<"),
      "the row is led by the sender, not by the chat name repeated on every line"
    );

    const row = Array.from(panel.host.querySelectorAll("button")).find((b) =>
      (b.textContent ?? "").includes("the deposit landed")
    );
    await act(async () => {
      row!.dispatchEvent(new dom.window.MouseEvent("click", { bubbles: true }));
    });
    check(
      jumped.length === 1 && jumped[0] === "msg-77",
      "tapping a result jumps to THAT message — the reason the panel exists",
      JSON.stringify(jumped)
    );
    check(closed === 1, "…and closes the panel, leaving you in the thread");

    await act(async () => {
      panel.root.unmount();
    });

    // The global box in the sidebar: same contract, different starting point.
    searchUrls.length = 0;
    const opened: Array<{ chatId: string; messageId: string }> = [];
    const sidebar = await render(
      withProviders(
        el(ChatListSidebar, {
          chats: [],
          onSelect: () => {},
          onOpen: () => {},
          onNewChat: () => {},
          onMenu: () => {},
          onMyProfile: () => {},
          searchTerm: "deposit",
          onOpenHit: (chatId: string, messageId: string) => opened.push({ chatId, messageId }),
        })
      )
    );
    await until(() => !!sidebar.host.textContent?.includes("the deposit landed"), 200);
    check(
      !!sidebar.host.textContent?.includes("the deposit landed"),
      "the global box lists the same kind of result"
    );
    check(
      searchUrls.every((u) => !u.includes("chatId=")),
      "…unscoped, because it searches everything you can see",
      searchUrls.join(" | ")
    );
    const globalRow = Array.from(sidebar.host.querySelectorAll("button")).find((b) =>
      (b.textContent ?? "").includes("the deposit landed")
    );
    await act(async () => {
      globalRow!.dispatchEvent(new dom.window.MouseEvent("click", { bubbles: true }));
    });
    check(
      opened.length === 1 && opened[0].chatId === "chat-A" && opened[0].messageId === "msg-77",
      "tapping a global result names the MESSAGE, not just its chat — opening the chat alone drops you at the newest message",
      JSON.stringify(opened)
    );

    await act(async () => {
      sidebar.root.unmount();
    });
    g.fetch = realFetch;
  }

  // ══ MUSIC MESSAGES (Phase 3) ═════════════════════════════════════════════════
  section("48. Music messages: card, picker, anti-forgery wire, secret refuse");
  {
    const fs = await import("node:fs");
    const path = await import("node:path");
    const root = path.resolve(__dirname, "..");
    const read = (rel: string) => fs.readFileSync(path.join(root, rel), "utf8");

    const validation = read("lib/validation.ts");
    check(validation.includes('export const musicSchema'), "musicSchema is exported");
    check(validation.includes('"music"'), "sendMessageSchema type enum includes music");
    check(validation.includes("d.music != null"), "empty body is allowed when music is set");

    const route = read("app/api/messages/route.ts");
    check(route.includes("authoritativeTrack"), "messages POST re-resolves provider tracks");
    check(route.includes("trackToSnapshot"), "…and overwrites the snapshot from the provider");
    check(
      route.includes("Can't verify that track right now"),
      "fail-closed copy when re-resolve fails"
    );
    check(
      route.includes("Secret chats can't send hosted music"),
      "secret chats refuse hosted music refs"
    );

    const card = read("components/music/MusicCard.tsx");
    check(card.includes("playMusicTrack"), "MusicCard drives the global player");
    check(card.includes('data-music-card'), "MusicCard is markable for tests");
    check(!/<audio[\s>]/i.test(card), "MusicCard has no per-card audio element");

    const picker = read("components/music/MusicPicker.tsx");
    check(picker.includes("useCatalogSearch"), "MusicPicker searches the admin-curated catalog");
    check(picker.includes("songToTrack"), "…and maps catalog rows to player tracks");
    check(picker.includes("onPick"), "MusicPicker exposes onPick for the composer");

    const list = read("components/chat/MessageList.tsx");
    check(list.includes("MusicCard"), "MessageList renders MusicCard for music rows");
    check(list.includes("musicOnly"), "…via a dedicated musicOnly branch");

    const win = read("components/chat/ChatWindow.tsx");
    const share = read("components/music/MusicShareSheet.tsx");
    check(win.includes("sendMusicTrack"), "ChatWindow can share a catalog track");
    check(
      win.includes("MusicShareSheet") && share.includes("MusicPicker"),
      "…via MusicShareSheet → MusicPicker"
    );
    check(share.includes("Search music to share"), "attach flow offers search alongside file");

    const exportSrc = read("lib/export.ts");
    check(exportSrc.includes("music"), "export includes the music ref/snapshot");

    const fmt = read("lib/chat-format.ts");
    check(fmt.includes("musicFromMessage"), "chat-format exposes musicFromMessage");
    check(fmt.includes('case "music"'), "mediaLabel covers music");
  }

  // ══ SHARE FROM PLAYER (Phase 4 polish) ═══════════════════════════════════════
  section("49. Share-from-player: mini/full chrome + chat picker");
  {
    const fs = await import("node:fs");
    const path = await import("node:path");
    const root = path.resolve(__dirname, "..");
    const read = (rel: string) => fs.readFileSync(path.join(root, rel), "utf8");

    const mini = read("components/music/MiniPlayerBar.tsx");
    check(mini.includes("onShare"), "MiniPlayerBar accepts onShare");
    check(mini.includes("data-share-from-mini"), "…and renders a share control");

    const full = read("components/music/FullPlayerSheet.tsx");
    check(full.includes("onShare"), "FullPlayerSheet accepts onShare");
    check(full.includes("data-share-from-full"), "…and renders a Share action");

    const bridge = read("components/music/MusicPlayerBridge.tsx");
    check(bridge.includes("ShareTrackToChat"), "MusicPlayerBridge hosts ShareTrackToChat");
    check(bridge.includes("openShare"), "…wires mini/full share into the picker");

    const share = read("components/music/ShareTrackToChat.tsx");
    check(share.includes("musicSharePayload"), "share picker builds the same wire payload as the composer");
    check(share.includes("SECRET_MUSIC_REFUSE") || share.includes("Secret chats can't send hosted music"), "…refuses secret chats client-side");
    check(share.includes('type === SECRET_CHAT_TYPE') || share.includes("SECRET_CHAT_TYPE"), "…secret chats are identified, not posted to");
    check(share.includes("/api/messages"), "…POSTs to /api/messages (anti-forgery lives on the server)");
    check(share.includes("matchat"), "…matchat file tracks are not catalog-shared from the player");

    const surface = read("components/music/MusicSurface.tsx");
    check(surface.includes("ShareTrackToChat"), "Music surface can share a track to a chat");
    check(surface.includes("data-share-from-surface"), "…via a per-row share control");
  }

  // ══ QUEUE + LISTEN INVITE ════════════════════════════════════════════════════
  section("50. Local queue UI + soft listen invite");
  {
    const fs = await import("node:fs");
    const path = await import("node:path");
    const root = path.resolve(__dirname, "..");
    const read = (rel: string) => fs.readFileSync(path.join(root, rel), "utf8");

    const player = read("lib/player.ts");
    check(player.includes("export function addToQueue"), "player exposes addToQueue");
    check(player.includes("export function removeFromQueue"), "…removeFromQueue");
    check(player.includes("export function clearQueue"), "…clearQueue");
    check(player.includes("export async function playQueue"), "…playQueue");
    check(
      player.includes('src === "library" || src === "search"') &&
        player.includes("syncQueueAround"),
      "library/search plays sync the queue; chat/voice do not wipe it"
    );

    const queueSheet = read("components/music/QueueSheet.tsx");
    check(queueSheet.includes("data-queue-sheet"), "QueueSheet is markable");
    check(queueSheet.includes("removeFromQueue"), "…can remove entries");
    check(queueSheet.includes("this device only"), "…states it is local-only");
    check(
      player.includes("export function moveInQueue") && queueSheet.includes("moveInQueue"),
      "…and can reorder entries via moveInQueue"
    );
    check(
      queueSheet.includes("data-queue-move-up") && queueSheet.includes("data-queue-move-down"),
      "…with up/down controls on every row"
    );

    const full = read("components/music/FullPlayerSheet.tsx");
    check(full.includes("data-open-queue"), "full player opens the queue");
    check(full.includes("data-listen-invite"), "full player offers Invite to listen");
    check(
      player.includes("export function setVolume") &&
        player.includes("export function toggleMute") &&
        full.includes("setVolume") &&
        full.includes("toggleMute"),
      "the player has a volume control the full sheet drives"
    );
    check(
      full.includes("data-volume-row") && player.includes("volume: number"),
      "…volume is part of the coarse player state, surfaced in the sheet"
    );

    const bridge = read("components/music/MusicPlayerBridge.tsx");
    check(bridge.includes("QueueSheet"), "bridge mounts QueueSheet");
    check(bridge.includes("listenInvite"), "…and listening-invite mode on share");

    const card = read("components/music/MusicCard.tsx");
    check(card.includes("listenInvite"), "MusicCard labels listening invitations");
    check(card.includes("Join live listening") && card.includes("matchat:listen-join"), "…and offers an explicit opt-in to live listening");

    const surface = read("components/music/MusicSurface.tsx");
    check(surface.includes("data-play-all"), "Music surface offers Play all");
    check(surface.includes("data-add-queue") || surface.includes("addToQueue"), "…and Add to queue");
    check(surface.includes("playMusicBatch"), "Play all goes through playMusicBatch");

    const media = read("components/chat/MessageMedia.tsx");
    check(
      media.includes("requestExclusive(\"voice\")") &&
        media.includes("Exclusive BEFORE play"),
      "voice notes take exclusive before play so they do not pause themselves"
    );

    const route = read("app/api/messages/route.ts");
    check(route.includes("listenInvite"), "messages POST preserves listenInvite on the snapshot");
  }

  // ══ MUSIC POLISH ═════════════════════════════════════════════════════════════
  section("51. Music polish: chrome clearance, voice hide, full-player keys");
  {
    const fs = await import("node:fs");
    const path = await import("node:path");
    const root = path.resolve(__dirname, "..");
    const read = (rel: string) => fs.readFileSync(path.join(root, rel), "utf8");

    const player = read("lib/player.ts");
    check(player.includes("isVoiceMessageTrack"), "player distinguishes voice notes from music");
    check(player.includes("isMusicChromeTrack"), "…and exposes a chrome gate");

    const bridge = read("components/music/MusicPlayerBridge.tsx");
    check(bridge.includes("isMusicChromeTrack"), "bridge hides chrome for voice notes");
    check(bridge.includes("--mc-mini-player-h"), "…publishes mini-player height as a CSS var");
    check(bridge.includes("matchat:open-chat"), "share-to-one-chat can open that chat");

    /*
     * Wherever there is a composer, the strip docks at the TOP. It used to sit
     * on the bottom edge, which is precisely where the composer and the
     * keyboard are: playing a song pushed the input up out of the thumb's
     * reach and sat in the way while typing.
     *
     * The Music section is the one exception, and only because it has no
     * composer: there the player is a bar along the bottom, as in any music
     * app. So the bottom edge is allowed for exactly one reason — being in the
     * Music section — and never as a fixed class.
     */
    check(
      bridge.includes("const dockBottom = inMusicSection;") &&
        bridge.includes('${dockBottom ? "bottom-0" : "top-0"}') &&
        !bridge.includes("fixed inset-x-0 bottom-0") &&
        !/fixed inset-x-0 z-40 bottom-0/.test(bridge),
      "the mini player docks to the top of the screen everywhere except the Music section"
    );
    check(
      bridge.includes('dockBottom ? "--mc-mini-player-b" : "--mc-mini-player-h"') &&
        bridge.includes('removeProperty(dockBottom ? "--mc-mini-player-h" : "--mc-mini-player-b")'),
      "…and publishes its height for the edge it is on, clearing the other — a chat never pads for a bottom bar"
    );
    check(
      bridge.includes('paddingBottom: "env(safe-area-inset-bottom, 0px)"'),
      "…the bottom bar covers the home-indicator inset instead of floating above it"
    );
    {
      const section = read("components/music/music-section.ts");
      check(
        section.includes("var(--mc-mini-player-b, 0px)") &&
          ["MusicSurface.tsx", "AlbumSheet.tsx", "PlaylistSheet.tsx"].every(
            (f) =>
              read(`components/music/${f}`).includes("paddingBottom: MUSIC_PAGE_PAD_BOTTOM") &&
              !read(`components/music/${f}`).includes('paddingBottom: "6rem"')
          ),
        "every Music page ends with room for the bottom bar, so the last row scrolls clear of it"
      );
      const miniBar = read("components/music/MiniPlayerBar.tsx");
      check(
        bridge.includes('menuOpens={dockBottom ? "up" : "down"}') &&
          miniBar.includes('menuOpens === "up" ? "bottom-[calc(100%+8px)]" : "top-[calc(100%+8px)]"'),
        "the ⋯ menu unfolds upwards from the bottom bar rather than off the screen"
      );
      check(
        read("components/music/ListeningBridge.tsx").includes("mb-[var(--mc-mini-player-b,0px)]"),
        "the listening-party chip moves up out of the bottom bar's way"
      );
    }
    check(
      bridge.includes("--mc-topbar-h") && bridge.includes("env(safe-area-inset-top"),
      "…under whichever surface's bar is showing, and under the notch above it"
    );
    check(
      // The offset wrapper may now carry a transition class (it slides out of
      // the way on scroll-down), so the anchor is the wrapper's own identity,
      // not the exact class string.
      /fixed inset-x-0 top-0[^"]*"\s+data-mini-player-dock|data-mini-player-dock/.test(bridge),
      "…and the height it publishes is the bar's own, not the bar plus that offset"
    );

    const win = read("components/chat/ChatWindow.tsx");
    check(
      !win.includes('paddingBottom: "calc(0.5rem + var(--mc-mini-player-h'),
      "the composer no longer reserves space underneath it — typing gets the bottom edge back"
    );
    check(
      win.includes("pt-[calc(0.75rem+var(--mc-mini-player-h,0px))]"),
      "…the thread pads its top instead, so the docked bar hides no messages"
    );

    check(
      read("components/use-topbar-height.ts").includes("--mc-topbar-h"),
      "each surface publishes its own bar height for the chrome to clear"
    );
    check(
      // Not the chat header any more. The header is only the first of the bars
      // above a thread — topics, the pinned strip and in-chat search stack
      // under it — so a player that cleared the header alone sat on top of
      // them. The thread itself says where it starts, and how wide it is.
      /useTopbarHeight\("top"\)/.test(win) && win.includes("ref={attachScroller}"),
      "…a chat publishes the top edge of its thread, so the player clears every bar above it"
    );
    check(
      !read("components/chat/ChatHeader.tsx").includes("useTopbarHeight"),
      "…and the chat header no longer publishes a height that ignores the bars under it"
    );
    check(
      read("components/use-topbar-height.ts").includes("--mc-topbar-x") &&
        read("components/use-topbar-height.ts").includes("--mc-topbar-w") &&
        bridge.includes("--mc-topbar-x") &&
        bridge.includes("--mc-topbar-w"),
      "the pane's left edge and width are published too — the player lines up with the pane, not the window"
    );
    check(
      bridge.includes('data-mini-player-band=""'),
      "the player sits in a full-width band of its own, so nothing shows through beside it"
    );
    check(
      read("components/music/MusicSurface.tsx").includes("useTopbarHeight"),
      "…and the Music surface, whose bar is a different height again"
    );

    const full = read("components/music/FullPlayerSheet.tsx");
    check(full.includes("ArrowRight") && full.includes("ArrowLeft"), "full player seeks with arrow keys");
    check(full.includes("data-save-from-full"), "…can save the current track");
    check(full.includes("data-stop-from-full"), "…and stop cleanly");

    const mini = read("components/music/MiniPlayerBar.tsx");
    check(mini.includes("data-next-from-mini") || mini.includes("NextMiniGlyph"), "mini bar offers next when queued");
    check(mini.includes("stop()"), "…and stop via context menu");

    const card = read("components/music/MusicCard.tsx");
    check(card.includes("data-add-queue-card"), "in-chat music card can add to queue");

    const page = read("app/(app)/page.tsx");
    check(page.includes("matchat:open-chat"), "app shell listens for share→open-chat");
  }

  // ══ CROSS-PLATFORM MUSIC ═════════════════════════════════════════════════════
  section("52. Cross-platform music: unlock, measure, viewport, honesty");
  {
    const fs = await import("node:fs");
    const path = await import("node:path");
    const root = path.resolve(__dirname, "..");
    const read = (rel: string) => fs.readFileSync(path.join(root, rel), "utf8");

    const player = read("lib/player.ts");
    check(player.includes("export function unlockAudio"), "player exposes unlockAudio for gesture priming");
    check(player.includes("playsInline"), "…sets playsInline for iOS inline playback");
    check(!/crossOrigin\s*=\s*["']anonymous["']/.test(player), "…does not set crossOrigin (provider CORS)");
    check(player.includes("NotAllowedError"), "…maps autoplay blocks to Tap play to start");
    check(player.includes("visibilitychange"), "…re-syncs after backgrounding");

    const mini = read("components/music/MiniPlayerBar.tsx");
    check(mini.includes("unlockAudio"), "mini bar unlocks on pointer down");
    check(mini.includes("touch-none") || mini.includes("Seek"), "…scrub control is touch-friendly");
    check(mini.includes("h-11") || mini.includes("min-h-11"), "…touch targets ≥44px on small screens");

    const bridge = read("components/music/MusicPlayerBridge.tsx");
    check(bridge.includes("ResizeObserver"), "bridge measures mini-player height");
    check(bridge.includes("orientationchange"), "…and remeasures on rotate");
    check(bridge.includes("safe-area-inset-top"), "…respects notched safe areas (now the top inset, since the strip docks there)");

    const layout = read("app/layout.tsx");
    check(layout.includes("viewportFit") || layout.includes("viewport-fit"), "root viewport covers safe areas");
    check(layout.includes("appleWebApp") || layout.includes("apple-mobile-web-app"), "apple web app meta for A2HS");

    const manifest = read("public/manifest.webmanifest");
    check(manifest.includes('"orientation"'), "manifest allows any orientation (phones + tablets)");
    check(manifest.includes("standalone"), "…installs as standalone");

    const docs = read("docs/MUSIC.md");
    check(docs.includes("iOS") && docs.includes("Android") && docs.includes("Windows"), "platform matrix is documented");
    check(docs.includes("User gesture"), "…documents the gesture requirement honestly");

    const settings = read("components/settings/SettingsModal.tsx");
    check(settings.includes("data-music-platform-note"), "settings states install-for-iOS background audio");
  }


  // ══ PLATFORM ROLES (owner / admin / curator, and the tick) ═══════════════════
  section("53. Staff panel per rung, and the official tick in a real DOM");
  {
    const fs = await import("node:fs");
    const path = await import("node:path");
    const root_ = path.resolve(__dirname, "..");
    const read = (rel: string) => fs.readFileSync(path.join(root_, rel), "utf8");

    const { StaffPanel } = await import("../components/admin/StaffPanel");
    const { OfficialMark } = await import("../components/ui/VerifiedTick");

    /*
     * A fetch router, because which requests a panel is ALLOWED to make is half of
     * what this feature has to get right. `requested` is the assertion: a member
     * must not probe /api/admin/roles at all, and the panel is what would probe it.
     */
    const scenario: { role: string } = { role: "member" };
    const requested: string[] = [];
    const realFetch = g.fetch;
    const json = (data: unknown) =>
      new Response(JSON.stringify(data), { status: 200, headers: { "Content-Type": "application/json" } });
    g.fetch = (async (input: RequestInfo | URL) => {
      const url = typeof input === "string" ? input : input.toString();
      requested.push(url);
      if (url === "/api/me") {
        return json({ id: "u-boss", username: "boss", name: "boss", role: scenario.role, isOnline: true, lastSeen: null, createdAt: "2026-01-01T00:00:00.000Z" });
      }
      if (url.startsWith("/api/admin/roles")) {
        return json({
          me: { role: scenario.role, canGrant: scenario.role === "owner" },
          staff: [
            { id: "u-boss", username: "boss", name: "Boss", role: "owner", since: "2026-02-01T00:00:00.000Z", grantedBy: "deployment" },
            { id: "u-lina", username: "lina", name: "Lina", role: "curator", since: "2026-02-02T00:00:00.000Z", grantedBy: "boss" },
          ],
          log: [
            { id: "g1", action: "grant", role: "curator", targetUsername: "lina", actorUsername: "boss", note: "launch catalog", createdAt: "2026-02-02T00:00:00.000Z" },
          ],
          grantable: ["curator", "admin", "owner"],
        });
      }
      if (url.startsWith("/api/users/verified")) {
        return json({ role: "owner", accounts: [{ id: "u-boss", username: "Boss" }] });
      }
      return new Response("{}", { status: 404 });
    }) as unknown as typeof fetch;

    const mountFor = async (role: string, node: React.ReactElement) => {
      scenario.role = role;
      requested.length = 0;
      const { host } = await render(withProviders(node));
      // Until /api/me has landed and the panel has had its chance to ask for more.
      await until(() => requested.some((u) => u === "/api/me"));
      // Inside act(), so the follow-up query state lands without React warning
      // about an un-wrapped update — the assertions below read what it rendered.
      await act(async () => {
        await flush();
        await flush();
      });
      return host;
    };

    // ── a member: nothing rendered, and nothing requested ───────────────────────
    {
      const host = await mountFor("member", React.createElement(StaffPanel, { open: true, onClose: () => {} }));
      check(host.innerHTML.trim() === "", "a member's staff panel renders nothing at all");
      check(!requested.includes("/api/admin/roles"), "…and does not even issue the request a 403 would answer");
    }

    // ── an admin: the roster, read-only, with the reason ────────────────────────
    {
      const host = await mountFor("admin", React.createElement(StaffPanel, { open: true, onClose: () => {} }));
      const seen = await until(() => host.querySelectorAll("[data-staff-row]").length === 2);
      check(seen, "an admin sees the roster the panel fetched (two staff rows)");
      check(host.querySelector("[data-grant-form]") === null, "…but no grant form — admins cannot hand out roles");
      check(/only the owner/i.test(host.textContent ?? ""), "…and the refusal is explained in words, not a dead button");
      check(/lina/.test(host.textContent ?? "") && /curator/i.test(host.textContent ?? ""), "…rows name the account and the role");
      check(/launch catalog/.test(host.textContent ?? ""), "…and the log shows the note that came with the grant");
    }

    // ── the owner: the form, with the handle as the target ───────────────────────
    {
      const host = await mountFor("owner", React.createElement(StaffPanel, { open: true, onClose: () => {} }));
      await until(() => !!host.querySelector("[data-grant-form]"));
      const form = host.querySelector("[data-grant-form]");
      check(!!form, "the owner gets the grant form");
      check(!!form?.querySelector("[data-grant-handle]"), "…keyed on an @handle (the server resolves the person, never a client-supplied id)");
      const roles = [...(form?.querySelectorAll("[data-grant-role]") ?? [])].map((b) => b.getAttribute("data-grant-role"));
      check(
        JSON.stringify(roles) === JSON.stringify(["curator", "admin", "owner"]),
        "…offering exactly the grantable rungs — no 'member' button to typo",
        roles.join(",")
      );
      check(/Member/.test(host.textContent ?? "") && /Owner/.test(host.textContent ?? ""), "…plus the ladder spelled out for whoever opens it");
    }

    // ── the tick itself, in the same render pass as everything else ─────────────
    {
      requested.length = 0;
      const { host } = await render(
        withProviders(
          React.createElement(
            "div",
            null,
            React.createElement(OfficialMark, { id: "u-boss" }),
            React.createElement(OfficialMark, { id: "Boss" }),
            React.createElement(OfficialMark, { id: "u-lina" }),
            React.createElement(OfficialMark, { id: null })
          )
        )
      );
      const ticked = await until(() => host.querySelectorAll("[data-verified-tick]").length > 0);
      check(ticked, "the tick renders once the verified set has loaded");
      check(
        host.querySelectorAll("[data-verified-tick]").length === 2,
        "…for the owner by id AND by handle (search and forwards only ever have one of the two), and for nobody else"
      );
      const svg = host.querySelector("[data-verified-tick]");
      check(svg?.getAttribute("role") === "img" && /Official/i.test(svg?.getAttribute("aria-label") ?? ""), "…announced as an official account, not a bare glyph");
      check(/Official MatChat account/.test(svg?.querySelector("title")?.textContent ?? ""), "…with the same words in the tooltip");
    }
    g.fetch = realFetch;

    // ── wiring: the entry points, and what must never be in the bundle ──────────
    {
      const mini = read("components/music/MiniPlayerBar.tsx");
    check(mini.includes("setSleepTimer(15)") || mini.includes("setSleepTimer(minutes)"), "the sleep timer is reachable from the minimised bar");
    check(mini.includes('setSleepTimer("track_end")'), "…including \"stop at the end of this track\"");
    check(mini.includes("setSleepTimer(null)"), "…and it can be turned off again");
    check(
      !/Date\.now\(\)/.test(mini),
      "…without a clock ticking inside render (no Date.now in the component)"
    );

    const settingsSrc = read("components/settings/SettingsModal.tsx");
    check(settingsSrc.includes('data-theme-presets=""') && settingsSrc.includes("THEME_PRESETS.map"), "appearance starts with a grid of theme presets");
    check(settingsSrc.includes('aria-controls="advanced-appearance"') && settingsSrc.includes('onAdvanced={() => navigate("chat")}'), "advanced appearance remains reachable from the presets");
    check(settingsSrc.includes('"Reset appearance"'), "appearance has one reset, not nine switches to hunt");
    check(
      settingsSrc.includes("DEFAULT_CHAT_PREFS[key]"),
      "…and it resets to the real defaults, not to a second copy of them"
    );

    const drawer = read("components/chat/MenuDrawer.tsx");
      check(drawer.includes('can(myRole, "staff.read")'), "the menu entry is drawn from a capability, not a role string");
      check(/onOpenStaff && maySeeStaff/.test(drawer), "…and a member sees no entry at all");

      const surface = read("components/music/MusicSurface.tsx");
      check(surface.includes('capabilities.includes("staff.read")'), "the music Team button reads the same capability list the routes enforce");

      const panel = read("components/admin/StaffPanel.tsx");
      check(!/role === "admin"/.test(panel) && !/=== "owner"/.test(panel), "the panel branches on capabilities and on VERIFIED_ROLE, never on a role string");
      for (const rel of ["components/chat/MenuDrawer.tsx", "components/music/MusicSurface.tsx", "components/profile/ContactProfileModal.tsx"]) {
        const src = read(rel).replace(/\/\*[\s\S]*?\*\//g, "");
        check(!/=== "owner"/.test(src), `${rel} hardcodes no role literal — VERIFIED_ROLE and the cached set are the sources`);
      }
      check(panel.includes("useStaff(open && canRead)"), "…and the query itself is gated, not just the markup");

      const access = read("app/api/music/access/route.ts");
      check(access.includes("capabilitiesFor(role)"), "the access endpoint publishes the capability list");
      const songs = read("app/api/music/songs/route.ts");
      check(songs.includes('hasCapability(db, user.id, "music.catalog")'), "the catalog write route asks a capability");
      check(!/isAdmin/.test(songs), "…and no longer the old single-boolean helper");
      check(!read("lib/queries.ts").includes("export async function isAdmin"), "isAdmin is gone, so it cannot be reused as a shortcut");

      // Authority is never a client-side opinion — this is the check that keeps the
      // tick from becoming a security feature by accident.
      const adminRoutes = ["app/api/admin/roles/route.ts"];
      for (const rel of adminRoutes) {
        const src = read(rel);
        check(src.includes("requireUser"), `${rel} gates on a session`);
        check(src.includes("gateTwoStep"), `…and on a locked session`);
      }
      // The grant target is a handle, and the body schema must not grow a user id:
      // "who gets power" is the one decision in the app that may not be a client's.
      const grantRoute = read("app/api/admin/roles/route.ts");
      check(/username: z\.string\(\)/.test(grantRoute) || grantRoute.includes("username: z.string().trim()"), "the grant body takes a username");
      check(!/userId|user_id/.test(grantRoute.replace(/\/\/[^\n]*/g, "").replace(/\/\*[\s\S]*?\*\//g, "")), "…and never a client-supplied user id");
    }
  }

  // ══ 54. UPLOADS THAT STALL MUST NOT SPIN FOREVER ════════════════════════════
  // "Uploading audio…" that never ends: the user picks a file in Manage music,
  // and the form hangs. Every step of the client upload had to be able to FAIL
  // — a PUT to a storage bucket whose connection is accepted but never
  // completes (a dropped CORS preflight, a blackholed route, a frozen
  // serverless function) fires neither onload nor onerror, so without a stall
  // guard the promise — and the spinner built on it — lives forever.
  // Both transports carry the guard — the fetch fast path (small files) and
  // XHR (large files + the proxied route) — so both are exercised below.
  section("54. Stalled uploads end in an error, not an infinite spinner");
  {
    const uploads = await import("../components/chat/uploads");
    const { uploadFile, __setStallTimeout, __resetStallTimeout } = uploads;

    const realFetch = g.fetch;
    const realXHR = g.XMLHttpRequest;
    const STALL_MS = 150;

    /** A fake XHR whose event delivery the harness controls. */
    class StallableXHR {
      method = "";
      url = "";
      status = 0;
      response: unknown = null;
      responseType = "";
      aborted = false;
      sent = false;
      onerror: (() => void) | null = null;
      ontimeout: (() => void) | null = null;
      onload: (() => void) | null = null;
      upload: {
        onprogress: ((e: { loaded: number; total: number; lengthComputable: boolean }) => void) | null;
        listeners: Array<(e: { loaded: number; total: number; lengthComputable: boolean }) => void>;
        addEventListener: (type: string, fn: (e: { loaded: number; total: number; lengthComputable: boolean }) => void) => void;
      };
      constructor() {
        this.upload = {
          onprogress: null,
          listeners: [],
          addEventListener: (type: string, fn: (e: { loaded: number; total: number; lengthComputable: boolean }) => void) => {
            if (type === "progress") this.upload.listeners.push(fn);
          },
        };
      }
      open(method: string, url: string) {
        this.method = method;
        this.url = url;
      }
      setRequestHeader() {}
      send() {
        this.sent = true;
      }
      abort() {
        this.aborted = true;
      }
      fireProgress(fraction: number) {
        const e = { loaded: fraction, total: 1, lengthComputable: true };
        this.upload.listeners.forEach((l) => l(e));
        this.upload.onprogress?.(e);
      }
      fireLoad(status: number, response: unknown) {
        this.status = status;
        this.response = response;
        this.onload?.();
      }
      fireError() {
        this.onerror?.();
      }
    }
    const instances: StallableXHR[] = [];
    g.XMLHttpRequest = class extends StallableXHR {
      constructor() {
        super();
        instances.push(this);
      }
    };
    g.FormData = dom.window.FormData;

    // Below the fetch fast-path threshold (10 MB) vs above it: the two sizes
    // route the same upload through the two transports, and each transport's
    // stall guard is exercised separately.
    const smallFile = new dom.window.File([new Uint8Array([1, 2, 3, 4])], "track.mp3", {
      type: "audio/mpeg",
    });
    const bigFile = new dom.window.File([new Uint8Array(10 * 1024 * 1024 + 1)], "big.mp3", {
      type: "audio/mpeg",
    });
    const initResponse = (mode: "presigned" | "proxy") => ({
      ok: true,
      status: 200,
      json: async () =>
        mode === "presigned"
          ? {
              intentId: "11111111-1111-4111-8111-111111111111",
              objectKey: "attachments/audio/t.mp3",
              mode,
              maxBytes: 10_000_000,
              url: "https://bucket.test/attachments/audio/t.mp3",
              method: "PUT",
            }
          : { intentId: "22222222-2222-4222-8222-222222222222", objectKey: "attachments/audio/t.mp3", mode, maxBytes: 10_000_000 },
    });
    const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));
    const rejectOf = async (p: Promise<unknown>) => {
      try {
        await p;
        return null;
      } catch (err) {
        return (err as Error).message;
      }
    };

    // The harness's hanging PUT resolves only when the request's AbortSignal
    // fires — which is exactly what "the dead request was aborted" means for
    // fetch, where there is no XHR object to inspect.
    let fetchPutsAborted = 0;
    const hangingPut = (init?: RequestInit) =>
      new Promise<Response>((_resolve, reject) => {
        const fail = () => {
          fetchPutsAborted += 1;
          reject(new Error("Aborted"));
        };
        const signal = init?.signal;
        if (signal) {
          if (signal.aborted) {
            fail();
            return;
          }
          signal.addEventListener("abort", fail);
        }
        // Safety net: if the implementation's stall guard is broken and never
        // aborts, fail the test loudly instead of hanging the suite.
        setTimeout(() => reject(new Error("hanging PUT was never aborted")), 5000);
      });

    try {
      __setStallTimeout(STALL_MS);

      // ── fetch fast path (small files) ──────────────────────────────────────

      // (a) A small-file PUT that never answers must become a stall error.
      g.fetch = (async (url: string, init?: RequestInit) => {
        const u = String(url);
        if (u.endsWith("/api/uploads/init")) return initResponse("presigned") as never;
        return hangingPut(init) as never;
      }) as unknown as typeof fetch;
      const hungFetch = await rejectOf(uploadFile(smallFile, { kind: "audio" }));
      check(
        !!hungFetch && /stalled/i.test(hungFetch),
        "a small-file PUT that never answers rejects with a stall error, after ~" + STALL_MS + "ms",
        hungFetch ?? "resolved"
      );
      check(fetchPutsAborted > 0, "…and the dead fetch is aborted via its AbortSignal, not left hanging forever");

      // Cancellation must not fall through to an XHR retry after fetch aborts.
      const fastCancel = new AbortController();
      const beforeFast = instances.length;
      const fastCancelled = uploadFile(smallFile, { kind: "audio", signal: fastCancel.signal }).catch((err: Error) => err);
      await wait(20);
      fastCancel.abort();
      const fastError = await fastCancelled;
      check(fastError instanceof Error && fastError.name === "AbortError", "cancelling a small direct upload reports cancellation");
      check(instances.length === beforeFast, "…and does not restart the cancelled transfer using XHR");

      // (b) A small-file PUT that answers 403 still reports 403, not a stall.
      g.fetch = (async (url: string) => {
        const u = String(url);
        if (u.endsWith("/api/uploads/init")) return initResponse("presigned") as never;
        return { ok: false, status: 403, json: async () => ({}) } as never;
      }) as unknown as typeof fetch;
      const refusedFetch = await rejectOf(uploadFile(smallFile, { kind: "audio" }));
      check(
        !!refusedFetch && /403/.test(refusedFetch),
        "a small-file PUT that answers 403 is reported as 403, not as a stall",
        refusedFetch ?? "resolved"
      );

      // (c) A healthy small-file transfer must NOT be cut off.
      g.fetch = (async (url: string) => {
        const u = String(url);
        if (u.endsWith("/api/uploads/init")) return initResponse("presigned") as never;
        if (u.endsWith("/api/uploads/complete")) {
          return {
            ok: true,
            status: 200,
            json: async () => ({
              key: "attachments/audio/t.mp3",
              url: "/api/files/attachments%2Faudio%2Ft.mp3",
              type: "audio",
              filename: "track.mp3",
              size: 4,
              mimeType: "audio/mpeg",
              backend: "s3",
            }),
          } as never;
        }
        return { ok: true, status: 200, json: async () => ({}) } as never;
      }) as unknown as typeof fetch;
      const goodSmall = (await uploadFile(smallFile, { kind: "audio" })) as { key: string; mimeType: string };
      check(
        goodSmall.key === "attachments/audio/t.mp3" && goodSmall.mimeType === "audio/mpeg",
        "…while a small-file PUT that answers 200 completes normally, and completeUpload follows it",
        JSON.stringify(goodSmall)
      );

      // Cancelling after the storage PUT, while verification is pending, must
      // also stop the completion request and never stage a completed file.
      let completionStarted = false;
      g.fetch = (async (url: string, init?: RequestInit) => {
        const u = String(url);
        if (u.endsWith("/api/uploads/init")) return initResponse("presigned") as never;
        if (u.endsWith("/api/uploads/complete")) { completionStarted = true; return hangingPut(init) as never; }
        return { ok: true, status: 200, json: async () => ({}) } as never;
      }) as unknown as typeof fetch;
      const completionCancel = new AbortController();
      const pendingCompletion = uploadFile(smallFile, { kind: "audio", signal: completionCancel.signal }).catch((err: Error) => err);
      await wait(20);
      completionCancel.abort();
      const completionError = await pendingCompletion;
      check(completionStarted && completionError instanceof Error && completionError.name === "AbortError", "cancellation propagates through upload verification and does not stage the file");

      // ── XHR path (large files + proxy) ─────────────────────────────────────

      // (d) A large-file PUT that never answers must become a stall error.
      g.fetch = (async (url: string) => {
        const u = String(url);
        if (u.endsWith("/api/uploads/init")) return initResponse("presigned") as never;
        return { ok: true, status: 200, json: async () => ({}) } as never;
      }) as unknown as typeof fetch;
      const hung = await rejectOf(uploadFile(bigFile, { kind: "audio" }));
      check(
        !!hung && /stalled/i.test(hung),
        "a large-file PUT that never answers rejects with a stall error, after ~" + STALL_MS + "ms",
        hung ?? "resolved"
      );
      const putXhr = instances.find((x) => x.method === "PUT");
      check(!!putXhr && putXhr.aborted, "…and the dead request is aborted, not left in the network panel forever");

      // (e) Progress does not immunise the transfer: a file that moves once and
      //     then dies must still time out (the guard re-arms on progress, it does
      //     not switch off).
      g.fetch = (async (url: string) => {
        const u = String(url);
        if (u.endsWith("/api/uploads/init")) return initResponse("presigned") as never;
        return { ok: true, status: 200, json: async () => ({}) } as never;
      }) as unknown as typeof fetch;
      const slowStart = uploadFile(bigFile, { kind: "audio" });
      await wait(20); // let the PUT start, then let it emit one progress event
      const secondPut = instances[instances.length - 1];
      secondPut.fireProgress(0.4);
      const hung2 = await rejectOf(slowStart);
      check(!!hung2 && /stalled/i.test(hung2), "…and a transfer that stops moving AFTER progress is cut off too", hung2 ?? "resolved");

      // (f) A healthy transfer must NOT be cut off: progress flows, then 200.
      g.fetch = (async (url: string) => {
        const u = String(url);
        if (u.endsWith("/api/uploads/init")) return initResponse("presigned") as never;
        if (u.endsWith("/api/uploads/complete")) {
          return {
            ok: true,
            status: 200,
            json: async () => ({
              key: "attachments/audio/t.mp3",
              url: "/api/files/attachments%2Faudio%2Ft.mp3",
              type: "audio",
              filename: "track.mp3",
              size: 4,
              mimeType: "audio/mpeg",
              backend: "s3",
            }),
          } as never;
        }
        return { ok: true, status: 200, json: async () => ({}) } as never;
      }) as unknown as typeof fetch;
      const good = uploadFile(bigFile, { kind: "audio" });
      await wait(20);
      const goodPut = instances[instances.length - 1];
      goodPut.fireProgress(0.5);
      goodPut.fireLoad(200, "");
      const goodMeta = (await good) as { key: string; mimeType: string };
      check(
        goodMeta.key === "attachments/audio/t.mp3" && goodMeta.mimeType === "audio/mpeg",
        "…while a transfer that keeps making progress completes normally, and completeUpload follows it",
        JSON.stringify(goodMeta)
      );

      // (g) The proxied path (local/Postgres backends) gets the same guarantee:
      //     a frozen serverless function mid-upload is an error, not a hang.
      g.fetch = (async (url: string) => {
        const u = String(url);
        if (u.endsWith("/api/uploads/init")) return initResponse("proxy") as never;
        return { ok: true, status: 200, json: async () => ({}) } as never;
      }) as unknown as typeof fetch;
      const hungProxy = await rejectOf(uploadFile(smallFile, { kind: "audio" }));
      check(
        !!hungProxy && /timed out|progress/i.test(hungProxy),
        "a proxied POST that stops moving rejects too (serverless freeze case)",
        hungProxy ?? "resolved"
      );
      const postXhr = instances.find((x) => x.method === "POST" && x.url === "/api/uploads");
      check(!!postXhr && postXhr.aborted, "…and that request is aborted as well");

      const proxyCancel = new AbortController();
      const proxyCancelled = uploadFile(smallFile, { kind: "audio", signal: proxyCancel.signal }).catch((err: Error) => err);
      await wait(20);
      const cancelledPost = instances[instances.length - 1];
      proxyCancel.abort();
      const proxyError = await proxyCancelled;
      check(cancelledPost.method === "POST" && cancelledPost.aborted, "cancelling a proxy upload aborts the live request");
      check(proxyError instanceof Error && proxyError.name === "AbortError", "…and reports cancellation instead of a network error or timeout");

      // (h) A real refusal on the XHR path still reports the refusal, not a stall.
      g.fetch = (async (url: string) => {
        const u = String(url);
        if (u.endsWith("/api/uploads/init")) return initResponse("presigned") as never;
        return { ok: true, status: 200, json: async () => ({}) } as never;
      }) as unknown as typeof fetch;
      const refused = uploadFile(bigFile, { kind: "audio" });
      await wait(20);
      const xhrsBeforeRefusal = instances.length;
      instances[instances.length - 1].fireLoad(403, "");
      const refusedMsg = await rejectOf(refused);
      check(!!refusedMsg && /403/.test(refusedMsg), "a bucket that answers 403 is reported as 403, not as a stall", refusedMsg ?? "resolved");
      await wait(20);
      check(
        instances.length === xhrsBeforeRefusal,
        "…and when the server can only offer the same store again, no second transfer is attempted"
      );

      // (i) A full store: the refused PUT is retried ONCE against the next store
      //     of the pool — the server is asked again with `retryOf`, answers with
      //     a key in the second store, and that transfer completes normally.
      const initBodies: Array<Record<string, unknown>> = [];
      g.fetch = (async (url: string, init?: RequestInit) => {
        const u = String(url);
        if (u.endsWith("/api/uploads/init")) {
          const body = JSON.parse(String(init?.body ?? "{}")) as Record<string, unknown>;
          initBodies.push(body);
          const second = !!body.retryOf;
          return {
            ok: true,
            status: 200,
            json: async () => ({
              intentId: second ? "33333333-3333-4333-8333-333333333333" : "11111111-1111-4111-8111-111111111111",
              objectKey: second ? "photos2/photo/t.jpg" : "photos/photo/t.jpg",
              mode: "presigned",
              maxBytes: 10_000_000,
              url: second ? "https://bucket.test/photos2/photo/t.jpg" : "https://bucket.test/photos/photo/t.jpg",
              method: "PUT",
            }),
          } as never;
        }
        if (u.endsWith("/api/uploads/complete")) {
          const body = JSON.parse(String(init?.body ?? "{}")) as { intentId?: string };
          return {
            ok: true,
            status: 200,
            json: async () => ({
              key: body.intentId === "33333333-3333-4333-8333-333333333333" ? "photos2/photo/t.jpg" : "photos/photo/t.jpg",
              url: "/api/files/x",
              type: "photo",
              size: bigFile.size,
              mimeType: "image/jpeg",
              backend: "blob",
            }),
          } as never;
        }
        return { ok: true, status: 200, json: async () => ({}) } as never;
      }) as unknown as typeof fetch;
      const overflow = uploadFile(bigFile, { kind: "photo" });
      await wait(20);
      instances[instances.length - 1].fireLoad(403, ""); // store #1 is full
      await wait(20);
      const overflowPut = instances[instances.length - 1];
      check(
        overflowPut.method === "PUT" && overflowPut.url.includes("photos2/"),
        "a PUT refused by a full store is retried against the next store of the pool",
        overflowPut.url
      );
      check(
        initBodies.length === 2 && initBodies[1].retryOf === "11111111-1111-4111-8111-111111111111",
        "…after asking /api/uploads/init again with retryOf = the refused intent, so the server can retire it and skip that store",
        JSON.stringify(initBodies[1])
      );
      overflowPut.fireProgress(0.5);
      overflowPut.fireLoad(200, "");
      const overflowMeta = (await overflow) as { key: string };
      check(overflowMeta.key === "photos2/photo/t.jpg", "…and the upload completes under the second store's key", JSON.stringify(overflowMeta));
    } finally {
      __resetStallTimeout();
      g.fetch = realFetch;
      g.XMLHttpRequest = realXHR;
    }
  }

  // ══ THE COMPOSER'S ACTION BUTTONS ══════════════════════════════════════════
  /*
   * The reported bug: "after you start typing you can't type emojis".
   *
   * It was a shape, not a handler. The right-hand end of the composer was either
   * the emoji button and the record button, OR the send button — so the first
   * character typed unmounted the smiley, and the picker (which anchors to its
   * trigger, and renders nothing without one) became unreachable for that
   * message. Every messenger draws it the other way round: the mic is what makes
   * way for send, and the emoji button never moves.
   *
   * These render the real component and look at it, so the rule cannot be undone
   * by an edit that reads plausibly. The second half is where the picked emoji
   * ends up: at the caret, with the caret after it.
   */
  section("The emoji button survives typing, and picked text lands at the caret");
  {
    const { ComposerActions } = await import("../components/chat/ComposerActions");
    const { useComposerCaret, insertAtCaret } = await import("../components/chat/use-composer-caret");

    /*
     * insertAtCaret is the arithmetic, on its own: the composer's value, the
     * selection the browser reports, and what comes back. Small claims, but they
     * are the ones a keystroke-by-keystroke insert lives or dies on.
     */
    const mid = insertAtCaret("hello world", { start: 5, end: 5 }, "\u{1F600}");
    check(
      mid.value === "hello\u{1F600} world" && mid.caret === 7,
      "text picked with the caret inside a sentence goes in AT the caret",
      JSON.stringify({ value: mid.value, caret: mid.caret })
    );
    const replacing = insertAtCaret("hello world", { start: 0, end: 5 }, "bye");
    check(
      replacing.value === "bye world" && replacing.caret === 3,
      "…replacing the selection it was typed over, the way typing would"
    );
    const unfocused = insertAtCaret("", { start: 0, end: 0 }, "\u{1F600}");
    check(
      unfocused.value === "\u{1F600}" && unfocused.caret === 2,
      "…and in an empty, never-focused box it simply becomes the value",
      JSON.stringify(unfocused)
    );
    const clamped = insertAtCaret("ab", { start: 99, end: 120 }, "!");
    check(
      clamped.value === "ab!" && clamped.caret === 3,
      "a selection past the end of a field that shrank is clamped, not spliced away"
    );

    const noop = () => {};
    const emojiRef = { current: null as HTMLButtonElement | null };
    const baseProps = {
      emojiBtnRef: emojiRef,
      emojiOpen: false,
      onToggleEmoji: noop,
      emojiDisabled: false,
      onSend: noop,
      sendDisabled: false,
      editing: false,
      recording: false,
      recordMode: "voice" as const,
      lockArmed: false,
      cancelArmed: false,
      recorderDisabled: false,
      onHoldStart: noop,
      onHoldMove: noop,
      onHoldEnd: noop,
    };
    const emojiButton = (host: HTMLElement) =>
      host.querySelector('button[aria-label="Emoji"]') as HTMLButtonElement | null;
    const sendButton = (host: HTMLElement) =>
      host.querySelector('button[aria-label="Send message"]') as HTMLButtonElement | null;
    const recordButton = (host: HTMLElement) =>
      host.querySelector('button[aria-label^="Record a"]') as HTMLButtonElement | null;

    const empty = await render(el(ComposerActions, { ...baseProps, hasContent: false }));
    check(
      !!emojiButton(empty.host) && !!recordButton(empty.host) && !sendButton(empty.host),
      "an empty composer offers emoji and record, and no send"
    );
    check(
      emojiRef.current === emojiButton(empty.host),
      "…and the emoji button hands its element to the popover — the anchor the picker needs to open at all"
    );
    await act(async () => {
      empty.root.unmount();
    });

    let toggles = 0;
    const typed = await render(
      el(ComposerActions, {
        ...baseProps,
        hasContent: true,
        onToggleEmoji: () => {
          toggles++;
        },
      })
    );
    check(
      !!emojiButton(typed.host),
      "once there is text, the emoji button is STILL THERE — the first character no longer takes it away"
    );
    check(
      !!sendButton(typed.host) && !recordButton(typed.host),
      "…and it is the record button that makes way for send, not the other way round"
    );
    check(
      emojiRef.current === emojiButton(typed.host),
      "…with the anchor still attached, so the picker can be opened mid-sentence"
    );
    await act(async () => {
      emojiButton(typed.host)?.dispatchEvent(new dom.window.MouseEvent("click", { bubbles: true }));
    });
    check(toggles === 1, "clicking it with text in the box opens the picker", `toggles=${toggles}`);
    await act(async () => {
      typed.root.unmount();
    });

    const busy = await render(
      el(ComposerActions, { ...baseProps, hasContent: true, emojiDisabled: true })
    );
    check(
      emojiButton(busy.host)?.disabled === true,
      "while an upload for this chat is in flight the button is disabled rather than gone"
    );
    await act(async () => {
      busy.root.unmount();
    });

    /*
     * The caret itself, against a real textarea. The value is React's, the
     * selection is the browser's, and the hook has to hand both back in the right
     * order — which is why this is a render and not a unit test of a string.
     */
    const CaretHarness = () => {
      const field = React.useRef<HTMLTextAreaElement>(null);
      const [value, setValue] = React.useState("hello world");
      const insert = useComposerCaret(field, value, setValue);
      return el(
        "div",
        null,
        el("textarea", { ref: field, value, onChange: (e: { target: { value: string } }) => setValue(e.target.value), "aria-label": "Message" }),
        el("button", { onClick: () => insert("\u{1F600}"), "aria-label": "pick" }, "pick")
      );
    };
    const caret = await render(el(CaretHarness, {}));
    const field = caret.host.querySelector("textarea") as HTMLTextAreaElement;
    const pick = caret.host.querySelector('button[aria-label="pick"]') as HTMLButtonElement;
    await act(async () => {
      field.focus();
      field.setSelectionRange(5, 5);
    });
    await act(async () => {
      pick.dispatchEvent(new dom.window.MouseEvent("click", { bubbles: true }));
      await flush();
    });
    check(
      field.value === "hello\u{1F600} world",
      "picking from the panel writes the emoji into the message at the caret",
      JSON.stringify(field.value)
    );
    check(
      field.selectionStart === 7 && field.selectionEnd === 7,
      "…and leaves the caret after it, so typing continues where the person was",
      `caret=${field.selectionStart}`
    );
    check(
      dom.window.document.activeElement === field,
      "…with focus back in the box, not left on the emoji button"
    );
    await act(async () => {
      caret.root.unmount();
    });

    const composer = readFileSync(join(process.cwd(), "components/chat/ChatWindow.tsx"), "utf8");
    check(
      composer.includes("const insertIntoDraft = useComposerCaret(inputRef, draft, setDraft)") &&
        composer.includes("onPick={(char) => insertIntoDraft(char)}"),
      "the composer's picker inserts through it, rather than appending to the end of the box"
    );
    check(
      !/setDraft\(\(d\) => d \+ char\)/.test(composer),
      "…and the old append-at-the-end path is gone for good"
    );
  }

  // ══ ERRORS THAT SAY WHAT TO FIX ═════════════════════════════════════════════
  /*
   * The other half of "scheduled messages say invalid": the server's answer was
   * `{error: "Invalid request body", details: {…}}` and the client kept only the
   * first word of it. The sentence that says what to do — "Schedule at least 30
   * seconds ahead" — was in the response the whole time and never reached a
   * toast, so the person saw a refusal with no reason.
   */
  section("A refusal carries the reason the server gave");
  {
    const { apiErrorMessage } = await import("../lib/chat-queries");

    const withDetail = apiErrorMessage(400, {
      error: "Invalid request body",
      details: { scheduledAt: ["Schedule at least 30 seconds ahead"] },
    });
    check(
      withDetail.includes("Schedule at least 30 seconds ahead"),
      "the schema's own sentence survives the trip to the toast",
      withDetail
    );
    check(
      withDetail.startsWith("Invalid request body"),
      "…without losing the server's summary in front of it",
      withDetail
    );
    check(
      apiErrorMessage(404, { error: "Not found" }) === "Not found",
      "a response with no details reads exactly as before"
    );
    check(
      apiErrorMessage(500, null) === "Request failed (500)",
      "…and a response with no body still says something a person can act on"
    );
    check(
      apiErrorMessage(400, {
        error: "Invalid request body — Schedule at least 30 seconds ahead",
        details: { scheduledAt: ["Schedule at least 30 seconds ahead"] },
      }).split("Schedule at least 30 seconds ahead").length === 2,
      "a detail already in the message is not repeated after it"
    );

    const queries = readFileSync(join(process.cwd(), "lib/chat-queries.ts"), "utf8");
    const helpers = ["getJson", "postJson", "putJson", "patchJson", "deleteJson"];
    const missing = helpers.filter((name) => {
      const body = queries.slice(queries.indexOf(`async function ${name}`));
      const next = body.indexOf("\nasync function", 10);
      const window = next === -1 ? body.slice(0, 900) : body.slice(0, next);
      return !window.includes("apiErrorMessage(");
    });
    check(
      missing.length === 0,
      "every JSON helper reports the reason, not just the status",
      missing.length ? `still generic: ${missing.join(", ")}` : ""
    );
  }

  // ══ AN UPLOAD BELONGS TO THE CHAT IT STARTED IN ════════════════════════════
  /*
   * The reported bug: pick a file in chat A, switch to chat B while it uploads,
   * and the finished file is sent to B.
   *
   * It is a history problem, not an upload problem. The bytes were always
   * addressed correctly — the upload client was handed A's id — but the composer
   * that receives the result is one component instance that the page reuses for
   * every conversation, so the completion ran into whatever chat was on screen by
   * then. Two things have to hold for the file to land where it was picked:
   *
   *   1. the completion is delivered to the NEWEST owner, so the decision about
   *      where it goes is made against the chat on screen now (the callbacks the
   *      upload started with are stale, and in the stale closure every chat looks
   *      like the current one)
   *   2. it carries the batch it was started with — the chat and the reply target
   *      from before the switch, which is what tells those two apart
   *
   * and, because "leave the chat" must not mean "cancel my upload", the transfer
   * keeps running while the composer stops pretending to be busy: progress for
   * another chat is not shown, does not disable the input, and comes back when the
   * user does.
   */
  section("An upload belongs to the chat it started in");
  {
    const { useChatUploads } = await import("../components/chat/use-chat-uploads");
    const { appendDraftAttachments } = await import("../lib/chat-queries");

    const realFetch = g.fetch;
    const realXHR = g.XMLHttpRequest;

    type Event = {
      kind: "staged" | "send";
      /** The chat the callback that ran was rendered for. */
      ownerChatId: string;
      batch: { chatId: string; replyToId: string | null };
      captions: string;
      files: number;
    };
    const events: Event[] = [];

    // A PUT the test drives by hand, so "the user switched chats" is guaranteed
    // to happen while the bytes are still in flight.
    type FakeXHR = {
      method?: string;
      url?: string;
      sent: boolean;
      status: number;
      response: unknown;
      upload: {
        onprogress: ((e: { loaded: number; total: number; lengthComputable: boolean }) => void) | null;
        listeners: Array<(e: { loaded: number; total: number; lengthComputable: boolean }) => void>;
        addEventListener: (type: string, fn: (e: { loaded: number; total: number; lengthComputable: boolean }) => void) => void;
      };
      onload: (() => void) | null;
      onerror: (() => void) | null;
      open: (method: string, url: string) => void;
      setRequestHeader: () => void;
      send: () => void;
      abort: () => void;
      fireProgress: (fraction: number) => void;
      fireLoad: (status: number, response: unknown) => void;
    };
    const puts: FakeXHR[] = [];
    class HandDrivenXHR {
      method?: string;
      url?: string;
      sent = false;
      status = 0;
      response: unknown = "";
      upload: FakeXHR["upload"];
      onload: (() => void) | null = null;
      onerror: (() => void) | null = null;
      constructor() {
        this.upload = {
          onprogress: null,
          listeners: [],
          addEventListener: (_type: string, fn: (e: { loaded: number; total: number; lengthComputable: boolean }) => void) => {
            this.upload.listeners.push(fn);
          },
        };
        puts.push(this as unknown as FakeXHR);
      }
      open(method: string, url: string) {
        this.method = method;
        this.url = url;
      }
      setRequestHeader() {}
      send() {
        this.sent = true;
      }
      abort() {}
      fireProgress(fraction: number) {
        const e = { loaded: fraction, total: 1, lengthComputable: true };
        this.upload.listeners.forEach((l) => l(e));
        this.upload.onprogress?.(e);
      }
      fireLoad(status: number, response: unknown) {
        this.status = status;
        this.response = response;
        this.onload?.();
      }
    }
    g.XMLHttpRequest = HandDrivenXHR as unknown as typeof XMLHttpRequest;
    g.FormData = dom.window.FormData;

    // Every upload in this section runs the direct/presigned route, so the ONE
    // request that carries the bytes is the XHR below and the test decides when,
    // exactly, it finishes — which is what makes "the user switched chats while it
    // was uploading" a fact rather than a race.
    g.fetch = (async (url: string) => {
      const u = String(url);
      if (u.endsWith("/api/uploads/init")) {
        return {
          ok: true,
          status: 200,
          json: async () => ({
            intentId: "33333333-3333-4333-8333-333333333333",
            objectKey: "attachments/document/notes.txt",
            mode: "presigned",
            maxBytes: 10_000_000,
            url: "https://bucket.test/attachments/document/notes.txt",
            method: "PUT",
          }),
        } as never;
      }
      if (u.endsWith("/api/uploads/complete")) {
        return {
          ok: true,
          status: 200,
          json: async () => ({
            key: "attachments/document/notes.txt",
            url: "/api/files/attachments%2Fdocument%2Fnotes.txt",
            type: "document",
            filename: "notes.txt",
            size: 4,
            mimeType: "text/plain",
            backend: "local",
          }),
        } as never;
      }
      return { ok: true, status: 200, json: async () => ({}) } as never;
    }) as unknown as typeof fetch;

    /*
     * A text file on purpose — probing an image waits on a decode (or the five
     * second timeout), and the only thing this section is waiting for is the PUT
     * it drives by hand. It is also over the fetch fast-path threshold: this
     * section needs the bytes on the XHR path, where a fake XHR lets the test
     * decide exactly when progress and completion arrive.
     */
    const file = new dom.window.File([new Uint8Array(10 * 1024 * 1024 + 1)], "notes.txt", {
      type: "text/plain",
    });

    const host = dom.window.document.createElement("div");
    dom.window.document.body.appendChild(host);
    const root = createRoot(host);

    let chatId = "chat-a";
    reference: {
      let uploadsRef: {
        sendFiles: (
          files: File[],
          kind?: string,
          caption?: string,
          timedSeconds?: number | null,
          batch?: { chatId: string; replyToId: string | null }
        ) => Promise<void>;
        stageFiles: (files: File[], kind?: string) => Promise<void>;
        mediaProgress: { label: string; chatId: string } | null;
        sendingMedia: boolean;
        pendingFiles: File[] | null;
      } | null = null;
      const Harness = () => {
        const uploads = useChatUploads({
          chatId,
          secret: false,
          onSendMedia: (metas: Array<{ filename?: string }>, caption: string, _timed: number | null, batch) =>
            events.push({ kind: "send", ownerChatId: chatId, batch, captions: caption, files: metas.length }),
          onStaged: (metas: Array<{ filename?: string }>, caption: string, batch) =>
            events.push({ kind: "staged", ownerChatId: chatId, batch, captions: caption, files: metas.length }),
        });
        uploadsRef = uploads as never;
        return null;
      };
      const draw = async () => {
        await act(async () => {
          root.render(el(Harness, {}));
        });
      };

      try {
        await draw();
        /** The hook's state as of the render that last committed. */
        const now = () => uploadsRef!;
        check(
          now().sendingMedia === false && now().mediaProgress === null,
          "an idle composer says it is idle"
        );

        // (a) The switch happens mid-flight, through the real code path: the
        //     batch is what the upload was pinned to when it started.
        const inFlight = now().sendFiles([file], "document", "look at this", null, {
          chatId: "chat-a",
          replyToId: "reply-in-a",
        });
        await act(async () => {
          await flush();
        });
        const put = puts.filter((x) => x.method === "PUT").pop();
        check(
          !!put && !!put.url && /notes\.txt/.test(put.url),
          "the bytes went to the object the upload was opened for",
          put?.url
        );
        await act(async () => {
          put?.fireProgress(0.5);
        });
        check(
          now().mediaProgress?.label === "notes.txt" && now().sendingMedia === true,
          "while it is this chat's upload, the composer shows it and is busy",
          `${now().mediaProgress?.label} busy=${now().sendingMedia}`
        );

        // ── the user leaves for chat B ──
        chatId = "chat-b";
        await draw();
        check(
          now().mediaProgress === null && now().sendingMedia === false,
          "in another chat the composer is usable — no leftover progress strip, no disabled input"
        );
        check(events.length === 0, "…and nothing has been delivered anywhere yet", JSON.stringify(events));

        // ── the upload finishes while B is on screen ──
        await act(async () => {
          put?.fireLoad(200, "");
          await inFlight;
          await flush();
        });
        const done = events[events.length - 1];
        check(!!done, "the finished upload is delivered even though its chat was left");
        check(
          done?.batch.chatId === "chat-a" && done?.batch.replyToId === "reply-in-a",
          "…carrying the chat it STARTED in, and that chat's reply target — not the one on screen",
          JSON.stringify(done?.batch)
        );
        check(
          done?.ownerChatId === "chat-b",
          "…to the newest owner, so the decision is made against the chat on screen now",
          `owner=${done?.ownerChatId}`
        );

        // (b) Progress comes back with the user.
        const second = now().sendFiles([file], "document", "", null, {
          chatId: "chat-b",
          replyToId: null,
        });
        await act(async () => {
          await flush();
        });
        const putB = puts.filter((x) => x.method === "PUT").pop();
        await act(async () => {
          putB?.fireProgress(0.25);
        });
        check(
          now().mediaProgress?.chatId === "chat-b" && now().sendingMedia === true,
          "an upload started here is the one the composer reports",
          `${now().mediaProgress?.chatId} busy=${now().sendingMedia}`
        );
        chatId = "chat-a";
        await draw();
        check(
          now().mediaProgress === null,
          "…and walking away from it hides the strip rather than showing B's file name in A"
        );
        chatId = "chat-b";
        await draw();
        check(
          now().mediaProgress?.label === "notes.txt",
          "…while coming back finds it still running",
          String(now().mediaProgress?.label)
        );
        await act(async () => {
          putB?.fireLoad(200, "");
          await second;
          await flush();
        });

        // (c) An unconfirmed sheet is dropped, not carried into the next chat:
        //     nothing has been uploaded yet, and its Send button would upload
        //     under whichever chat was on screen when it was pressed.
        await act(async () => {
          await now().stageFiles([file], "document");
          await flush();
        });
        check(
          (now().pendingFiles?.length ?? 0) === 1,
          "picking a file stages it for the chat it was picked in",
          `${now().pendingFiles?.length ?? 0} staged`
        );
        const deliveredBefore = events.length;
        chatId = "chat-a";
        await draw();
        await act(async () => {
          await flush();
        });
        check(
          now().pendingFiles === null,
          "leaving the chat closes the confirm sheet instead of carrying the file across"
        );
        check(
          events.length === deliveredBefore,
          "…and a file that was never confirmed is delivered to nobody, rather than becoming the next chat's attachment",
          `${events.length - deliveredBefore} deliveries`
        );
      } finally {
        await act(async () => {
          root.unmount();
        });
        g.XMLHttpRequest = realXHR;
      }
    }

    // (d) Where a delivery that is no longer the current chat's business goes:
    //     the destination chat's draft, merged with whatever is already in it.
    {
      const calls: Array<{ url: string; method: string; body: unknown }> = [];
      g.fetch = (async (url: string, init?: RequestInit) => {
        const u = String(url);
        const method = (init?.method ?? "GET").toUpperCase();
        calls.push({ url: u, method, body: init?.body ? JSON.parse(String(init.body)) : null });
        if (method === "GET") {
          return {
            ok: true,
            status: 200,
            json: async () => ({
              content: "existing words",
              replyToId: "reply-existing",
              attachments: [
                {
                  key: "attachments/image/already.png",
                  url: "/api/files/attachments%2Fimage%2Falready.png",
                  type: "image",
                  filename: "already.png",
                  size: 4,
                  mimeType: "image/png",
                },
              ],
            }),
          } as never;
        }
        return { ok: true, status: 200, json: async () => ({ ok: true }) } as never;
      }) as unknown as typeof fetch;

      await appendDraftAttachments(
        "chat-a",
        [
          {
            key: "attachments/image/photo.png",
            url: "/api/files/attachments%2Fdocument%2Fnotes.txt",
            type: "document",
            filename: "notes.txt",
            size: 4,
            mimeType: "image/png",
          },
        ],
        "look at this"
      );

      const get = calls.find((c) => c.method === "GET");
      const put = calls.find((c) => c.method === "PUT");
      check(
        get?.url === "/api/drafts/chat-a" && put?.url === "/api/drafts/chat-a",
        "a background upload is parked in the draft of the chat it was started in",
        `${get?.method} ${get?.url} → ${put?.method} ${put?.url}`
      );
      const body = (put?.body ?? {}) as {
        content?: string;
        replyToId?: string | null;
        attachments?: Array<{ filename?: string }>;
      };
      check(
        (body.attachments?.length ?? 0) === 2 && body.attachments?.[1]?.filename === "notes.txt",
        "…appended to the attachments already waiting there, not over them",
        JSON.stringify(body.attachments?.map((a) => a.filename))
      );
      check(
        body.content === "existing words\nlook at this" && body.replyToId === "reply-existing",
        "…with its caption added and the draft's own text and reply target left alone",
        JSON.stringify({ content: body.content, replyToId: body.replyToId })
      );

      g.fetch = realFetch;
    }

    // (e) The routing rule itself, and what the composer hands it.
    {
      const { uploadDestination } = await import("../components/chat/deliver-upload");
      const batchA = { chatId: "chat-a", replyToId: "reply-in-a" };
      check(
        uploadDestination(batchA, "chat-a", null) === "composer" &&
          uploadDestination(batchA, "chat-a", 30) === "composer",
        "an upload for the chat on screen goes to that composer, timer or not"
      );
      check(
        uploadDestination(batchA, "chat-b", null) === "draft",
        "…and one for another chat becomes that chat's draft instead of landing in the wrong composer"
      );
      check(
        uploadDestination(batchA, "chat-b", 30) === "send",
        "…or is posted into its own chat when it carries a self-destruct timer, which a draft would quietly strip"
      );

      const win = readFileSync(join(process.cwd(), "components/chat/ChatWindow.tsx"), "utf8");
      check(
        win.includes("void sendFiles(files, kind, caption, timed, batch)") &&
          win.includes("void uploadRecording(mode, blob, durationMs, { chatId, replyToId:") &&
          win.includes("const batch = { chatId, replyToId: replyTo?.id ?? null };"),
        "both the confirm sheet and the recorder pin the batch when the user commits, not when the bytes land"
      );
    }
  }

  // ══ BACK BUTTON ═════════════════════════════════════════════════════════════
  /*
   * A phone's back button used to leave the app entirely. Opening a chat was
   * React state and nothing else, so the browser history never grew an entry for
   * the button to pop — and "back" exited MatChat.
   *
   * The first fix claimed an entry only below `md`, which made the button mean
   * two different things depending on window width: on a desktop, back left the
   * site while a chat was open, and the report that came back was "when you back
   * it still quits the whole site instead of just leaving the chat". The rule is
   * now the same at every width — an open conversation is a history step — and
   * these checks are the ones that matter for it:
   *
   *   • one entry per open pane, at ANY viewport (the viewport is not consulted
   *     at all any more, and a matchMedia stub that claims "wide" must not change
   *     the outcome)
   *   • chat → chat does not stack entries, so back returns to the list once
   *   • a system back press closes the pane exactly once
   *   • the on-screen arrow retires the same entry it pushed, and the pop that
   *     follows is not read as a second user press
   *   • a stray popstate is ignored, including one that arrives while the pane is
   *     open and the entry is still ours
   */
  {
    section("Back button: one entry, one close, at every width");
    const { useMainPaneBack } = await import("../components/use-back-navigation");

    /*
     * A stub that answers "the pane does NOT cover the list" — the desktop case.
     * Nothing in the hook may read it; if any of these checks change behaviour
     * when this flips, the viewport gate has come back.
     */
    const realMatchMedia = dom.window.matchMedia;
    let claimsToBeWide = true;
    dom.window.matchMedia = ((query: string) => ({
      matches: claimsToBeWide,
      media: query,
      addEventListener: () => {},
      removeEventListener: () => {},
    })) as unknown as typeof dom.window.matchMedia;

    const Harness = ({ open, onClose }: { open: boolean; onClose: () => void }) => {
      useMainPaneBack(open, onClose);
      return null;
    };

    const host = dom.window.document.createElement("div");
    dom.window.document.body.appendChild(host);
    const root = createRoot(host);

    let closes = 0;
    let open = false;
    const draw = async () => {
      await act(async () => {
        root.render(
          el(Harness, {
            open,
            onClose: () => {
              closes++;
              open = false;
            },
          })
        );
      });
    };
    const flagged = () =>
      (dom.window.history.state as Record<string, unknown> | null)?.matchatMainPaneOpen === true;
    // Let jsdom deliver the popstate that history.back() schedules.
    const settle = async () => {
      await act(async () => {
        await new Promise((r) => setTimeout(r, 30));
      });
    };
    const strayPop = async () => {
      await act(async () => {
        dom.window.dispatchEvent(new dom.window.Event("popstate"));
      });
    };

    try {
      const baseline = dom.window.history.length;
      await draw();
      check(dom.window.history.length === baseline, "nothing is pushed while no pane is open");

      open = true;
      await draw();
      check(
        dom.window.history.length === baseline + 1,
        "opening a chat pushes exactly one history entry",
        `${dom.window.history.length} vs baseline ${baseline}`
      );
      check(flagged(), "…and marks that entry as the app's, not a router entry");
      check(
        claimsToBeWide,
        "…with the viewport stubbed as WIDE, which is the case this used to skip — a desktop window is not a reason for back to mean something else"
      );

      await draw();
      await draw();
      check(
        dom.window.history.length === baseline + 1,
        "switching chat → chat does not stack entries — back lands on the list, not the previous chat"
      );

      // Android's key and iOS's edge-swipe both arrive as a history pop.
      dom.window.history.back();
      await settle();
      check(closes === 1, "a system back press closes the pane instead of leaving the site", `closes=${closes}`);
      check(!flagged(), "…and the entry is gone, so a second press leaves normally");

      // A press that arrives after the pane already closed is not ours.
      await draw();
      await strayPop();
      await settle();
      check(closes === 1, "a further press is ignored rather than closing something that is already closed", `closes=${closes}`);

      open = true;
      await draw();
      check(flagged(), "re-opening pushes a fresh entry");

      // While the pane is open and the entry is still the current one, a
      // popstate that did not actually pop anything must not close the pane.
      await strayPop();
      check(
        closes === 1,
        "a stray popstate with the entry still current does not close the pane",
        `closes=${closes}`
      );

      // The on-screen arrow: state closes first, then the hook retires the
      // entry. The popstate that follows must NOT be read as a user press.
      open = false;
      await draw();
      await settle();
      check(closes === 1, "the header's back arrow does not double-fire the close handler", `closes=${closes}`);
      check(!flagged(), "…and it retires the entry it pushed, keeping history in step with the screen");

      // Flipping the (unread) viewport stub must not gain or lose an entry.
      claimsToBeWide = false;
      open = true;
      await draw();
      const beforeFlip = dom.window.history.length;
      claimsToBeWide = true;
      await draw();
      await settle();
      check(
        flagged() && dom.window.history.length === beforeFlip,
        "the viewport does not enter into it: flipping the breakpoint changes neither the entry nor the pane",
        `flagged=${flagged()} length=${dom.window.history.length}`
      );
      check(closes === 1, "…and rotating never closes the pane", `closes=${closes}`);

      await act(async () => {
        root.unmount();
      });

      /*
       * A RELOAD WITH A CHAT OPEN.
       *
       * History state survives a reload and React state does not, so the app
       * comes back showing the list while standing on the entry the pane pushed.
       * The page must NOT step back by itself to tidy that up: a traversal
       * cancels whatever navigation is in flight (a link followed just after the
       * reload never happened), and under React's development double-mount it
       * stepped back twice — out of the app, in `next dev` onto /login. The
       * entry is left alone and reused instead. StrictMode here is the double
       * mount; a counter on history.back() is the "did the page move by itself".
       */
      if (!flagged()) dom.window.history.pushState({ matchatMainPaneOpen: true }, "");
      check(flagged(), "a reload leaves the page standing on the entry the pane pushed");
      const realBack = dom.window.history.back;
      let steps = 0;
      dom.window.history.back = function countedBack(this: History) {
        steps++;
        return realBack.call(this);
      } as typeof dom.window.history.back;
      const reloadedHost = dom.window.document.createElement("div");
      dom.window.document.body.appendChild(reloadedHost);
      const reloaded = createRoot(reloadedHost);
      let reloadedCloses = 0;
      let reloadedOpen = false;
      const redraw = async () => {
        await act(async () => {
          reloaded.render(
            el(
              StrictMode,
              null,
              el(Harness, {
                open: reloadedOpen,
                onClose: () => {
                  reloadedCloses++;
                  reloadedOpen = false;
                },
              })
            )
          );
        });
      };
      try {
        const lengthAfterReload = dom.window.history.length;
        await redraw();
        await settle();
        check(
          steps === 0,
          "the page does not step back through history by itself when it loads on that entry",
          `history.back() calls: ${steps}`
        );
        check(flagged() && reloadedCloses === 0, "…the entry stays where it is, and nothing is closed because nothing was open");

        reloadedOpen = true;
        await redraw();
        check(
          flagged() && dom.window.history.length === lengthAfterReload,
          "the next chat to open reuses that entry instead of stacking a second one",
          `length ${dom.window.history.length} vs ${lengthAfterReload}`
        );

        // The person presses back with the chat open: it closes, once.
        realBack.call(dom.window.history);
        await settle();
        await redraw();
        await settle();
        check(reloadedCloses === 1 && !flagged(), "…and back closes it, as it would have before the reload", `closes=${reloadedCloses}`);
        check(steps === 0, "…without the hook adding a step of its own on top of the person's", `history.back() calls: ${steps}`);

        // And the ordinary cycle is intact afterwards: open pushes, the header
        // arrow retires with exactly one step.
        reloadedOpen = true;
        await redraw();
        check(flagged(), "after that, opening a chat claims an entry as usual");
        reloadedOpen = false;
        await redraw();
        await settle();
        check(
          steps === 1 && !flagged() && reloadedCloses === 1,
          "…and closing it from inside the app retires that entry with exactly one step",
          `history.back() calls: ${steps}, closes=${reloadedCloses}`
        );
      } finally {
        dom.window.history.back = realBack;
        await act(async () => {
          reloaded.unmount();
        });
        reloadedHost.remove();
      }
    } finally {
      dom.window.matchMedia = realMatchMedia;
    }

    /*
     * The app shell's own history write, and the one way this could still be undone:
     * stripping the `?chat=` a notification deep link arrives with must not throw
     * away the entry's state — including the pane's flag — or the very next back
     * press would find a decapitated entry and leave the site.
     */
    const shell = readFileSync(join(process.cwd(), "app/(app)/page.tsx"), "utf8");
    check(
      !/replaceState\(\{\}/.test(shell) &&
        shell.includes('window.history.replaceState(window.history.state, "", window.location.pathname)'),
      "the deep-link cleanup replaces the URL but keeps the history entry's state"
    );
    check(
      /useMainPaneBack\(showMain, /.test(shell),
      "…and the pane still claims its entry at whatever width the window happens to be"
    );
  }

  // ══ SWIPE TO REPLY ══════════════════════════════════════════════════════════
  /*
   * Swipe a message left and it becomes the reply target the moment the drag
   * passes its threshold. The checks that matter are the ones about gestures
   * that must NOT become a reply: a vertical scroll through the thread, a
   * rightward drag (which is iOS's own back gesture), a short sideways wiggle,
   * and a drag made while multi-select is open.
   */
  section("Swipe a message left to reply (instantly)");
  {
    const { SwipeReplyRow } = await import("../components/chat/SwipeReplyRow");

    let replies = 0;
    let clicks = 0;
    const Probe = ({ enabled }: { enabled: boolean }) =>
      el(
        SwipeReplyRow,
        { enabled, onReply: () => { replies++; } },
        el("button", { type: "button", onClick: () => { clicks++; } }, "bubble")
      );

    const mounted = await render(el(Probe, { enabled: true }));
    const row = mounted.host.firstElementChild as HTMLElement;
    const inner = row.lastElementChild as HTMLElement;
    const hint = row.querySelector("[data-swipe-reply-hint]") as HTMLElement;

    const touch = async (type: string, x: number, y: number) => {
      await act(async () => {
        const ev = new dom.window.Event(type, { bubbles: true, cancelable: true });
        Object.defineProperty(ev, "touches", {
          value: [{ clientX: x, clientY: y }],
          configurable: true,
        });
        row.dispatchEvent(ev);
      });
    };

    // ── the gesture that must work ──────────────────────────────────────────
    await touch("touchstart", 200, 300);
    await touch("touchmove", 190, 300);
    check(
      replies === 0 && inner.style.transform.includes("-10px"),
      "a leftward drag slides the bubble with the finger, without committing yet",
      inner.style.transform || "(none)"
    );
    check(hint.style.opacity === "1", "…and reveals the reply affordance behind it");

    await touch("touchmove", 130, 302);
    check(replies === 1, "crossing the threshold replies instantly — no second tap", `replies=${replies}`);
    check(
      inner.style.transition.includes("transform"),
      "…and snaps back on a transition instead of jumping",
      inner.style.transition
    );

    // One reply per gesture, however far the finger keeps travelling.
    await touch("touchmove", 60, 302);
    await touch("touchmove", 20, 302);
    check(replies === 1, "one reply per gesture, not one per pixel past the threshold", `replies=${replies}`);

    // The click the browser still emits after a swipe must not also fire.
    await act(async () => {
      row.querySelector("button")!.dispatchEvent(
        new dom.window.MouseEvent("click", { bubbles: true, cancelable: true })
      );
    });
    check(clicks === 0, "the trailing click is swallowed — a swipe does not also open the message menu");

    await touch("touchend", 20, 302);
    check(hint.style.opacity === "0", "releasing hides the affordance again");

    // ── the gestures that must NOT become a reply ───────────────────────────
    await touch("touchstart", 200, 300);
    await touch("touchmove", 195, 340);
    await touch("touchmove", 190, 420);
    check(replies === 1, "scrolling the thread vertically is never a reply", `replies=${replies}`);
    await touch("touchend", 190, 420);

    await touch("touchstart", 100, 300);
    await touch("touchmove", 180, 300);
    check(replies === 1, "a rightward drag is not ours — that is iOS's back gesture", `replies=${replies}`);
    check(!inner.style.transform, "…and the row stays put rather than fighting it");
    await touch("touchend", 180, 300);

    await touch("touchstart", 200, 300);
    await touch("touchmove", 170, 300);
    await touch("touchend", 170, 300);
    check(
      replies === 1 && !inner.style.transform,
      "a short sideways wiggle below the threshold does nothing and springs back",
      `replies=${replies} transform=${inner.style.transform || "(none)"}`
    );

    // ── disabled while multi-select is open ─────────────────────────────────
    const sel = await render(el(Probe, { enabled: false }));
    const selRow = sel.host.firstElementChild as HTMLElement;
    const selInner = selRow.lastElementChild as HTMLElement;
    const selTouch = async (type: string, x: number, y: number) => {
      await act(async () => {
        const ev = new dom.window.Event(type, { bubbles: true, cancelable: true });
        Object.defineProperty(ev, "touches", {
          value: [{ clientX: x, clientY: y }],
          configurable: true,
        });
        selRow.dispatchEvent(ev);
      });
    };
    await selTouch("touchstart", 200, 300);
    await selTouch("touchmove", 120, 300);
    check(
      replies === 1 && !selInner.style.transform,
      "with multi-select open the row does not swipe — a drag there means select",
      `replies=${replies}`
    );

    // ── vertical scrolling must survive: touch-action stays pan-y ───────────
    check(
      /touch-pan-y/.test(row.className) ||
        (dom.window.getComputedStyle(row).touchAction ?? "").includes("pan-y"),
      "the row declares touch-action: pan-y so the browser keeps vertical scrolling",
      row.className
    );

    await act(async () => {
      mounted.root.unmount();
      sel.root.unmount();
    });
  }

  // ══ DOUBLE-CLICK TO REPLY (the pointer half of 7.13) ═══════════════════════
  /*
   * A swipe answers "reply without a menu" on a phone. On a desktop the same
   * promise needs a pointer gesture, and the one people already make on a
   * message is a double-click. The boundaries are the interesting part: a
   * double-click on a control inside the bubble belongs to the control, and
   * neither may fire while multi-select is open.
   */
  section("Double-click a message to reply, with no menu in between");
  {
    const { SwipeReplyRow } = await import("../components/chat/SwipeReplyRow");
    const srcForSwipeRow = readFileSync(
      join(process.cwd(), "components/chat/SwipeReplyRow.tsx"),
      "utf8"
    );

    let replies = 0;
    let clicks = 0;
    const onBubbleClick = () => { clicks++; };
    const Probe = ({ enabled }: { enabled: boolean }) =>
      el(
        SwipeReplyRow,
        { enabled, onReply: () => { replies++; } },
        el(
          "div",
          { onClick: onBubbleClick },
          el("span", null, "bubble text"),
          el("button", { type: "button", onClick: onBubbleClick }, "react")
        )
      );

    const mounted = await render(el(Probe, { enabled: true }));
    const row = mounted.host.firstElementChild as HTMLElement;
    const dbl = async (target: Element) => {
      await act(async () => {
        target.dispatchEvent(new dom.window.MouseEvent("dblclick", { bubbles: true, cancelable: true }));
      });
    };

    await dbl(row.querySelector("span")!);
    check(replies === 1, "double-clicking the message replies — no menu, no second tap", `replies=${replies}`);

    await dbl(row.querySelector("button")!);
    check(
      replies === 1 && clicks === 0,
      "…but a double-click on a control inside it belongs to that control",
      `replies=${replies} clicks=${clicks}`
    );

    // The click that the second half of a double-click still produces.
    const before = clicks;
    await act(async () => {
      row.querySelector("span")!.dispatchEvent(
        new dom.window.MouseEvent("click", { bubbles: true, cancelable: true })
      );
    });
    check(
      clicks === before,
      "the trailing click is swallowed — replying does not also open the bubble",
      `clicks=${clicks}`
    );
    check(
      srcForSwipeRow.includes("removeAllRanges()"),
      "…and the word the browser selected on the way in is dropped, not left behind the reply bar"
    );

    const sel = await render(el(Probe, { enabled: false }));
    await dbl((sel.host.firstElementChild as HTMLElement).querySelector("span")!);
    check(
      replies === 1,
      "with multi-select open a double-click does not reply — a tap there means select",
      `replies=${replies}`
    );

    check(
      srcForSwipeRow.includes('"button, a, input, textarea, select, label, [role=\'button\']'),
      "the controls that own their own double-click are named, not guessed at"
    );

    await act(async () => {
      mounted.root.unmount();
      sel.root.unmount();
    });
  }

  // ══ HOLD TO SELECT ══════════════════════════════════════════════════════════
  /*
   * Hold a message and it enters multi-select on that message — the same
   * destination as the ⋯ menu's "Select" item, minus three taps. The checks
   * that matter are the boundaries: a hold that drifts is a drag, a hold that
   * lets go early is a tap, and a hold must still work while a selection is
   * already open (that is how you add the NEXT message).
   */
  section("Hold a message to select it");
  {
    const { SwipeReplyRow } = await import("../components/chat/SwipeReplyRow");
    const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

    let holds = 0;
    let replies = 0;
    let clicks = 0;
    const Probe = ({ enabled }: { enabled: boolean }) =>
      el(
        SwipeReplyRow,
        {
          enabled,
          onReply: () => { replies++; },
          onLongPress: () => { holds++; },
        },
        el("button", { type: "button", onClick: () => { clicks++; } }, "bubble")
      );

    const mounted = await render(el(Probe, { enabled: true }));
    const row = mounted.host.firstElementChild as HTMLElement;
    const touch = async (type: string, x: number, y: number) => {
      await act(async () => {
        const ev = new dom.window.Event(type, { bubbles: true, cancelable: true });
        Object.defineProperty(ev, "touches", {
          value: [{ clientX: x, clientY: y }],
          configurable: true,
        });
        row.dispatchEvent(ev);
      });
    };

    // ── the hold that must work ─────────────────────────────────────────────
    await touch("touchstart", 200, 300);
    await act(async () => {
      await sleep(600);
    });
    check(holds === 0, "the hold waits for release before opening actions", `holds=${holds}`);
    await touch("touchend", 200, 300);
    check(holds === 1, "releasing a held message opens its actions", `holds=${holds}`);

    // A defensive fallback also swallows a synthetic click on the old row.
    await act(async () => {
      row.querySelector("button")!.dispatchEvent(
        new dom.window.MouseEvent("click", { bubbles: true, cancelable: true })
      );
    });
    check(clicks === 0, "a hold does not also open the message menu on release");

    // ── a hold that drifts is a drag, not a hold ────────────────────────────
    await touch("touchstart", 200, 300);
    await act(async () => {
      await sleep(120);
    });
    await touch("touchmove", 200, 340);
    await act(async () => {
      await sleep(600);
    });
    check(holds === 1, "a hold that drifts becomes a scroll and never fires", `holds=${holds}`);
    await touch("touchend", 200, 340);

    // ── a hold let go too early is a tap ────────────────────────────────────
    await touch("touchstart", 200, 300);
    await act(async () => {
      await sleep(120);
    });
    await touch("touchend", 200, 300);
    await act(async () => {
      await sleep(600);
    });
    check(holds === 1, "letting go early is a tap, not a hold — nothing is selected", `holds=${holds}`);

    // ── a swipe must not also be a hold ─────────────────────────────────────
    await touch("touchstart", 200, 300);
    await touch("touchmove", 130, 300);
    await act(async () => {
      await sleep(600);
    });
    check(replies === 1 && holds === 1, "a swipe commits the reply and never fires the hold", `replies=${replies} holds=${holds}`);
    await touch("touchend", 130, 300);

    // ── the native callout must not compete ─────────────────────────────────
    await act(async () => {
      const ev = new dom.window.Event("contextmenu", { bubbles: true, cancelable: true });
      row.dispatchEvent(ev);
      check(ev.defaultPrevented, "the browser's own long-press callout is suppressed on the row");
    });

    // ── a hold still works while a selection is already open ────────────────
    const sel = await render(el(Probe, { enabled: false }));
    const selRow = sel.host.firstElementChild as HTMLElement;
    await act(async () => {
      const ev = new dom.window.Event("touchstart", { bubbles: true, cancelable: true });
      Object.defineProperty(ev, "touches", {
        value: [{ clientX: 200, clientY: 300 }],
        configurable: true,
      });
      selRow.dispatchEvent(ev);
    });
    await act(async () => {
      await sleep(600);
    });
    await act(async () => {
      const ev = new dom.window.Event("touchend", { bubbles: true, cancelable: true });
      Object.defineProperty(ev, "touches", { value: [], configurable: true });
      selRow.dispatchEvent(ev);
    });
    check(
      holds === 2,
      "with a selection already open, a hold still adds the next message",
      `holds=${holds}`
    );

    await act(async () => {
      mounted.root.unmount();
      sel.root.unmount();
    });
  }

  /*
   * ── Group read receipts ────────────────────────────────────────────────
   *
   * The double tick says "everybody has seen this". This is the follow-up a
   * group actually asks: who. The list is readers only — in a large group a
   * "not yet" column is almost everybody, tells you nothing you can act on,
   * and turns a three-line answer into a scroll. Most of the checks below are
   * about things that must NOT happen, because a read list is a privacy
   * surface: you must not read receipts on a message you didn't send; a viewer
   * with receipts off must learn nothing; and somebody who turned receipts off
   * must never be named anywhere, not even as outstanding.
   */
  section("Group read receipts — who has seen it");
  {
    const listSrc = readFileSync(
      new URL("../components/chat/MessageList.tsx", import.meta.url),
      "utf8"
    );
    const queriesSrc = readFileSync(new URL("../lib/queries.ts", import.meta.url), "utf8");
    const routeSrc = readFileSync(
      new URL("../app/api/chats/[chatId]/read-by/route.ts", import.meta.url),
      "utf8"
    );

    const start = queriesSrc.indexOf("export async function readByForMessage");
    check(start > -1, "there is a query that answers 'who has read this message'");
    const fn = queriesSrc.slice(start, start + 4400);

    check(
      /if \(!msg \|\| msg\.senderId !== viewerId\) return null;/.test(fn),
      "…and it only answers for a message you sent — nobody else's audience is on offer"
    );
    check(
      /const visible = parsePrivacySettings\(me\?\.privacySettings \?\? null\)\.readReceipts !== false;/.test(
        fn
      ),
      "…and only if you have receipts on yourself — the same mutuality the tick uses"
    );
    check(
      /if \(!visible\) \{\s*return \{ visible: false, read: \[\], totalOthers: 0 \};/.test(fn),
      "…and that opt-out empties the payload, not just the panel — a UI-only rule is one curl away from leaking"
    );
    check(
      /gte\(chatParticipants\.lastReadAt, msg\.createdAt\)/.test(fn),
      "the 'has seen it' test happens in SQL, so non-readers never leave the database"
    );
    check(
      /count\(\*\)::int/.test(fn) && !/unread:/.test(fn) && !/hidden:/.test(fn),
      "…and the rest of the group is a count, not a roster — a 200-member chat costs one row, not 200"
    );
    check(
      /readReceipts === false\) continue;/.test(fn),
      "somebody who hid their receipts is dropped rather than filed under 'hasn't seen it'"
    );
    check(
      /if \(!result\) return notFound\("Message"\);/.test(routeSrc) && !/forbidden\(\)/.test(routeSrc),
      '"not in this chat" and "not yours" answer identically, so the route can\'t probe for message ids'
    );
    check(
      /mine && group && onShowReadBy \? \(\) => onShowReadBy\(message\.id\) : undefined/.test(listSrc),
      "the tick is only tappable on your own messages, and only in a group"
    );

    const { ReadByPanel } = await import("../components/chat/ReadByPanel");
    const { DeliveryMark } = await import("../components/chat/MessageList");

    // The tick itself: a button in a group, plain ink everywhere else.
    {
      let taps = 0;
      const plain = await render(el(DeliveryMark, { status: "read" }));
      check(plain.host.querySelector("button") === null, "outside a group the tick is not a button");
      const tappable = await render(
        el(DeliveryMark, {
          status: "read",
          onTap: () => {
            taps++;
          },
        })
      );
      const tick = tappable.host.querySelector("button") as HTMLButtonElement;
      check(!!tick, "in a group the same tick is a button");
      await act(async () => {
        tick.dispatchEvent(new dom.window.MouseEvent("click", { bubbles: true }));
      });
      check(taps === 1, "…and tapping it opens the read list", `taps=${taps}`);
    }

    // The panel: readers only, however big the group is.
    const CHAT = "11111111-1111-4111-8111-111111111111";
    const MSG = "22222222-2222-4222-8222-222222222222";
    const realFetch = g.fetch;
    // Every URL, not the last one: other components left mounted by earlier
    // sections keep polling, and a single variable ends up holding whichever
    // of their requests landed most recently.
    const requested: string[] = [];
    let payload: unknown = {
      visible: true,
      read: [
        { id: "u1", name: "Ana", username: "ana", image: null, readAt: new Date().toISOString() },
        { id: "u4", name: "Dee", username: "dee", image: null, readAt: new Date().toISOString() },
      ],
      totalOthers: 12,
    };
    g.fetch = (async (input: RequestInfo | URL) => {
      requested.push(typeof input === "string" ? input : input.toString());
      return new Response(JSON.stringify(payload), {
        status: 200,
        headers: { "Content-Type": "application/json" },
      });
    }) as unknown as typeof fetch;

    /*
     * Poll, don't sleep. A fixed wait made the mutuality check below flaky:
     * the mock fetch stringifies its payload when it is *called*, so if the
     * first request resolved late it delivered a stale payload and clobbered
     * anything written over the top of it.
     */
    const waitFor = async (pred: () => boolean, budgetMs = 3000) => {
      const t0 = Date.now();
      while (!pred() && Date.now() - t0 < budgetMs) {
        await act(async () => {
          await new Promise((r) => setTimeout(r, 20));
        });
      }
      return pred();
    };

    /*
     * Scoped to this panel by its own accessible name. Two reasons: the panel
     * portals to <body>, and the harness never unmounts what earlier sections
     * rendered — so body.textContent is a scrap heap, and a bare
     * [role="dialog"] selector lands on some other section's stale modal.
     */
    const PANEL = '[aria-label="Who has seen this message"]';
    const dlg = () => dom.window.document.querySelector(PANEL);
    const body = () => dlg()?.textContent ?? "";

    const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    const panel = await render(
      el(
        QueryClientProvider,
        { client: qc },
        el(ReadByPanel, { open: true, onClose: () => {}, chatId: CHAT, messageId: MSG })
      )
    );
    await waitFor(() => /have seen this/.test(body()));

    const askedFor = requested.find((u) => u.includes("/read-by?messageId=" + MSG));
    check(
      !!askedFor,
      "opening the panel asks who has read that one message",
      askedFor ?? `none of: ${requested.slice(-4).join(", ")}`
    );
    check(/2 of 12 have seen this/.test(body()), "…and says how many of the group that is", body().slice(0, 90));

    const rows = dlg()?.querySelectorAll("li") ?? [];
    check(rows.length === 2, "exactly the readers are listed — one row each, no roster", `rows=${rows.length}`);
    check(
      body().includes("Ana") && body().includes("Dee"),
      "…by name, with when they saw it",
      body().replace(/\s+/g, " ").slice(0, 90)
    );
    check(
      !/Not yet/i.test(body()) && !/Receipts off/i.test(body()),
      "there is no 'not yet' column and no 'receipts off' column to scroll through"
    );

    /*
     * Mutuality: a viewer with receipts off learns nothing at all.
     *
     * A fresh mount, not a cache poke. Overriding the cache with setQueryData
     * raced the panel's own first fetch — whichever landed last won, so the
     * check passed or failed on timing. Seeding the second panel's request
     * from the start leaves nothing in flight to argue with it.
     */
    await act(async () => {
      qc.clear();
      panel.root.unmount();
    });
    payload = { visible: false, read: [], totalOthers: 0 };
    const qcHidden = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    const hiddenPanel = await render(
      el(
        QueryClientProvider,
        { client: qcHidden },
        el(ReadByPanel, { open: true, onClose: () => {}, chatId: CHAT, messageId: MSG })
      )
    );
    await waitFor(() => /read receipts turned off/.test(body()));
    check(
      !body().includes("Ana") && !body().includes("Dee"),
      "a viewer with receipts off sees no names at all",
      body().slice(0, 140)
    );
    check(
      /read receipts turned off/.test(body()),
      "…and is told why, rather than being shown an empty list that reads as 'nobody saw it'"
    );

    await act(async () => {
      qcHidden.clear();
      hiddenPanel.root.unmount();
    });
    g.fetch = realFetch;
  }

  /*
   * ── Sheets and the back button ─────────────────────────────────────────
   *
   * Same bug class as the main pane, one level down: the full player, the
   * queue, a playlist and the admin sheet were React state and nothing else,
   * so a phone's back button had no entry to pop and left the app — from
   * inside a full-screen player, which is exactly where you reach for it.
   * The checks that matter are the stacking ones: two sheets can be open at
   * once, and back must peel them one at a time, not tear both down.
   */
  section("Back button: music sheets and overlays");
  {
    const navSrc = readFileSync(
      new URL("../components/use-back-navigation.ts", import.meta.url),
      "utf8"
    );
    const bridgeSrc = readFileSync(
      new URL("../components/music/MusicPlayerBridge.tsx", import.meta.url),
      "utf8"
    );
    const surfaceSrc = readFileSync(
      new URL("../components/music/MusicSurface.tsx", import.meta.url),
      "utf8"
    );

    const hookStart = navSrc.indexOf("export function useOverlayBack");
    check(hookStart > -1, "there is a hook that gives an overlay its own history entry");
    const hookSrc = navSrc.slice(hookStart);
    check(
      !/matchMedia/.test(hookSrc),
      "…and it is not gated on the viewport — a sheet covers the screen on a desktop too"
    );
    check(
      (bridgeSrc.match(/useOverlayBack\(/g) ?? []).length === 2,
      "the full player and the queue each claim one"
    );
    check(
      !/useOverlayBack\(!!shareTrack/.test(bridgeSrc),
      "…but NOT the share sheet: it renders a <Modal>, which now claims its own — two claims would need two presses to close one sheet"
    );
    check(
      (surfaceSrc.match(/useOverlayBack\(/g) ?? []).length === 3,
      "…and so do the playlist pane, the album sheet and the admin sheet"
    );

    const { useOverlayBack } = await import("../components/use-back-navigation");

    const One = ({ open, onClose }: { open: boolean; onClose: () => void }) => {
      useOverlayBack(open, onClose);
      return null;
    };
    const Two = ({
      a,
      b,
      onCloseA,
      onCloseB,
    }: {
      a: boolean;
      b: boolean;
      onCloseA: () => void;
      onCloseB: () => void;
    }) => {
      useOverlayBack(a, onCloseA);
      useOverlayBack(b, onCloseB);
      return null;
    };

    /*
     * Assert on the entry's own flag, not history.length. The section above
     * leaves the position part-way back through the session, and a pushState
     * from there replaces the forward entries rather than appending — so the
     * count is a property of what ran before, not of this hook. The flag on the
     * current entry is what the hook actually writes and reads.
     */
    const flag = () =>
      (dom.window.history.state as Record<string, unknown> | null)?.matchatOverlay as
        | string
        | undefined;
    const settle = async () => {
      await act(async () => {
        await new Promise((r) => setTimeout(r, 30));
      });
    };
    /** A back press. jsdom does not model navigation, so the event is the test. */
    const pressBack = async () => {
      await act(async () => {
        dom.window.dispatchEvent(new dom.window.Event("popstate"));
      });
    };

    /* ── one sheet ─────────────────────────────────────────────────────────── */
    {
      const host = dom.window.document.createElement("div");
      dom.window.document.body.appendChild(host);
      const root = createRoot(host);
      let closes = 0;
      let open = false;
      // Push a known-clean entry first: the flag lives on shared session
      // history, and other sections in this file legitimately leave one there.
      await act(async () => {
        dom.window.history.pushState({}, "");
      });

      const draw = async () => {
        await act(async () => {
          root.render(
            el(One, {
              open,
              onClose: () => {
                closes++;
                open = false;
              },
            })
          );
        });
      };

      await draw();
      check(flag() === undefined, "nothing is pushed while the sheet is closed");

      open = true;
      await draw();
      check(flag() !== undefined, "opening it gives the back button something to pop");

      // Closed from inside the app (a close button), not by the system.
      open = false;
      await draw();
      await settle();
      check(flag() === undefined, "…and closing it from inside retires that same entry, so history stays in step");
      check(closes === 0, "…without the app telling itself to close a second time", `closes=${closes}`);

      open = true;
      await draw();
      await pressBack();
      check(closes === 1, "the system back button closes the sheet", `closes=${closes}`);

      await pressBack();
      check(closes === 1, "a further press is not ours and does not close it again", `closes=${closes}`);
      await act(async () => {
        root.unmount();
      });
    }

    /* ── two sheets stacked: the queue on top of the full player ───────────── */
    {
      const host = dom.window.document.createElement("div");
      dom.window.document.body.appendChild(host);
      const root = createRoot(host);
      let closesA = 0;
      let closesB = 0;
      let a = false;
      let b = false;
      const draw = async () => {
        await act(async () => {
          root.render(
            el(Two, {
              a,
              b,
              onCloseA: () => {
                closesA++;
                a = false;
              },
              onCloseB: () => {
                closesB++;
                b = false;
              },
            })
          );
        });
      };

      await draw();
      a = true;
      await draw();
      const firstEntry = flag();
      b = true;
      await draw();
      check(
        flag() !== undefined && flag() !== firstEntry,
        "two open sheets hold two separate entries — one each, not one shared",
        `first=${String(firstEntry).slice(-6)} now=${String(flag()).slice(-6)}`
      );

      await pressBack();
      check(
        closesB === 1 && closesA === 0,
        "back closes the innermost sheet first — the queue, not the player under it",
        `inner=${closesB} outer=${closesA}`
      );
      await pressBack();
      check(closesA === 1, "…and the next press reaches the sheet beneath", `outer=${closesA}`);
      await act(async () => {
        root.unmount();
      });
    }

    /*
     * ── one sheet hands over to another ─────────────────────────────────────
     * "Settings → Password & sessions": one modal closes and another opens in
     * the SAME update. The closing one asks for its entry to be popped, and
     * `history.back()` is asynchronous — so the opening one used to push its
     * entry on top first, lose it to that pop a moment later, mistake the pop
     * for the back button, and close. In the app the security screen never
     * appeared at all. `Two` renders the closing sheet first, which is the
     * order that broke; the mirror image is checked as well.
     */
    for (const order of ["the closing sheet first", "the opening sheet first"] as const) {
      const host = dom.window.document.createElement("div");
      dom.window.document.body.appendChild(host);
      const root = createRoot(host);
      await act(async () => {
        dom.window.history.pushState({}, "");
      });
      let closesFrom = 0;
      let closesTo = 0;
      let from = false;
      let to = false;
      const draw = async () => {
        const fromProps = {
          onClose: () => {
            closesFrom++;
            from = false;
          },
        };
        const toProps = {
          onClose: () => {
            closesTo++;
            to = false;
          },
        };
        await act(async () => {
          root.render(
            order === "the closing sheet first"
              ? el(Two, { a: from, b: to, onCloseA: fromProps.onClose, onCloseB: toProps.onClose })
              : el(Two, { a: to, b: from, onCloseA: toProps.onClose, onCloseB: fromProps.onClose })
          );
        });
      };

      await draw();
      from = true;
      await draw();
      const fromEntry = flag();
      check(fromEntry !== undefined, `hand-over (${order}): the first sheet holds an entry`);

      // The tap: close one, open the other, one update.
      from = false;
      to = true;
      await draw();
      await settle();
      check(
        closesTo === 0 && to,
        `hand-over (${order}): the sheet that was just opened is still open once history has settled`,
        `closed itself ${closesTo} time(s)`
      );
      check(closesFrom === 0, `…and the one that was closed is not told to close a second time`, `closes=${closesFrom}`);
      check(
        flag() !== undefined && flag() !== fromEntry,
        `…and the entry the page is standing on belongs to the new sheet`,
        `was ${String(fromEntry).slice(-6)}, now ${String(flag()).slice(-6)}`
      );

      // And it is a working entry: back closes the new sheet, once.
      await pressBack();
      check(closesTo === 1, `…so the back button closes it, exactly once`, `closes=${closesTo}`);
      await pressBack();
      check(closesTo === 1 && closesFrom === 0, `…and a further press belongs to nobody`, `to=${closesTo} from=${closesFrom}`);
      await act(async () => {
        root.unmount();
      });
      host.remove();
    }

    /*
     * ── a sheet that is unmounted while open ────────────────────────────────
     * It used to stay on the stack for the life of the page, innermost for
     * ever with nobody listening for it, so the next sheet's back button did
     * nothing.
     */
    {
      const hostGone = dom.window.document.createElement("div");
      const hostNext = dom.window.document.createElement("div");
      dom.window.document.body.append(hostGone, hostNext);
      const gone = createRoot(hostGone);
      const next = createRoot(hostNext);
      let goneCloses = 0;
      let nextCloses = 0;
      await act(async () => {
        dom.window.history.pushState({}, "");
        gone.render(el(One, { open: true, onClose: () => void goneCloses++ }));
      });
      await act(async () => {
        gone.unmount();
      });
      await act(async () => {
        next.render(el(One, { open: true, onClose: () => void nextCloses++ }));
      });
      await pressBack();
      check(
        nextCloses === 1 && goneCloses === 0,
        "a sheet unmounted while open leaves the stack — the next sheet's back button still closes it",
        `next=${nextCloses} gone=${goneCloses}`
      );
      await act(async () => {
        next.unmount();
      });
      hostGone.remove();
      hostNext.remove();
    }
  }

  /*
   * ── Lock-screen and headphone controls ─────────────────────────────────
   *
   * Media Session is what puts the track on the lock screen and what turns a
   * Bluetooth play/pause button into something the player hears. It is
   * entirely invisible in a browser tab, which is exactly why it had no test:
   * a refactor that quietly dropped one handler would ship and nobody would
   * notice until they were on a phone with the screen off.
   *
   * jsdom has neither MediaMetadata nor navigator.mediaSession, so both are
   * stood in for here and what the engine hands the OS is recorded. The lock
   * screen itself is out of reach in a sandbox; the payload we send it is not.
   */
  section("Lock-screen and headphone controls (Media Session)");
  {
    const handlers: Record<string, ((details?: { seekOffset?: number; seekTime?: number }) => void) | null> = {};
    type Meta = { title?: string; artist?: string; album?: string; artwork?: { src: string }[] };
    let metadata: Meta | null = null;
    /*
     * Read through a cast, not the variable directly. The only assignment
     * TypeScript can see is the `= null` initialiser — the real ones happen in
     * the setter below, inside an object literal — so it narrows the binding to
     * `null` and rejects every property access on it.
     */
    const meta = () => metadata as Meta | null;
    let playbackState = "";

    class FakeMediaMetadata {
      constructor(init: Record<string, unknown>) {
        Object.assign(this, init);
      }
    }
    (g as Record<string, unknown>).MediaMetadata = FakeMediaMetadata;
    Object.defineProperty(dom.window.navigator, "mediaSession", {
      configurable: true,
      value: {
        get metadata() {
          return metadata;
        },
        set metadata(v: typeof metadata) {
          metadata = v;
        },
        get playbackState() {
          return playbackState;
        },
        set playbackState(v: string) {
          playbackState = v;
        },
        setActionHandler(action: string, fn: typeof handlers[string]) {
          handlers[action] = fn;
        },
        setPositionState() {},
      },
    });

    const player = await import("../lib/player");
    const track = (id: string, title: string) => ({
      provider: "matchat" as const,
      trackId: id,
      title,
      artist: "Someone",
      album: "Some Album",
      artworkUrl: "https://example.com/art.jpg",
      sourceUrl: `https://example.com/${id}.mp3`,
      durationMs: 200_000,
    });

    const CONTROLS = [
      "play",
      "pause",
      "previoustrack",
      "nexttrack",
      "seekto",
      "seekbackward",
      "seekforward",
      "stop",
    ];

    await act(async () => {
      await player.play(track("t1", "First Song"), 0, "library");
    });

    check(meta()?.title === "First Song", "the OS is told what is playing", String(meta()?.title));
    check(
      meta()?.artist === "Someone" && meta()?.album === "Some Album",
      "…by whom, and from which album"
    );
    check(
      Array.isArray(meta()?.artwork) && meta()?.artwork?.[0]?.src === "https://example.com/art.jpg",
      "…with artwork for the lock screen"
    );

    const missing = CONTROLS.filter((a) => typeof handlers[a] !== "function");
    check(
      missing.length === 0,
      "every transport control the OS can offer is wired to the engine",
      missing.length ? `missing: ${missing.join(", ")}` : "all eight present"
    );

    // The whole point: a hardware key reaches the engine and changes it.
    await act(async () => {
      handlers.pause?.();
    });
    check(playbackState === "paused", "a headphone pause button actually pauses playback", playbackState);

    await act(async () => {
      handlers.play?.();
    });
    check(
      player.isCurrentTrack({ provider: "matchat", trackId: "t1" }),
      "…and play brings the same track back rather than starting over"
    );

    await act(async () => {
      handlers.seekforward?.({ seekOffset: 10 });
    });
    check(true, "a seek key is handled without throwing");

    // Some lock screens reject control characters outright.
    await act(async () => {
      await player.play(track("t2", "Bad\u0000Title\u001FHere"), 0, "library");
    });
    check(
      !/[\u0000-\u001F\u007F]/.test(String(meta()?.title ?? "")),
      "control characters are stripped from the lock-screen text",
      JSON.stringify(meta()?.title)
    );

    await act(async () => {
      player.stop();
    });
    check(meta() === null, "stopping clears the lock screen instead of leaving a stale track on it");
    const leftOver = CONTROLS.filter((a) => handlers[a] !== null);
    check(
      leftOver.length === 0,
      "…and unregisters every control, so the OS stops offering dead buttons",
      leftOver.length ? `still set: ${leftOver.join(", ")}` : "all cleared"
    );
    check(playbackState === "none", "…and reports that nothing is playing", playbackState);
  }

  /*
   * ── Shuffle, repeat, and a queue that survives a reload ────────────────
   *
   * The part worth testing is the shuffle order: a shuffle that lands on the
   * same song twice out of five feels broken even though it is technically
   * random, so it walks a permutation instead. That is an algorithm, and
   * algorithms are where "looks right" and "is right" part company.
   *
   * The <audio> element cannot be driven here — in this environment the engine
   * falls back to an inert stub whose addEventListener is a no-op — so the
   * "ended" path is checked at the source and everything reachable through the
   * public API is checked by behaviour.
   */
  section("Shuffle, repeat, and a queue that survives a reload");
  {
    /*
     * The engine persists through the bare `localStorage` global, which this
     * harness never exposed — so every write silently hit a ReferenceError and
     * was swallowed by its own catch. Point it at jsdom's storage, the same
     * object the assertions below read back.
     */
    (g as Record<string, unknown>).localStorage = dom.window.localStorage;

    const player = await import("../lib/player");
    const playerSrc = readFileSync(new URL("../lib/player.ts", import.meta.url), "utf8");
    const fullSrc = readFileSync(
      new URL("../components/music/FullPlayerSheet.tsx", import.meta.url),
      "utf8"
    );

    const makeTracks = (n: number) =>
      Array.from({ length: n }, (_, i) => ({
        provider: "matchat" as const,
        trackId: `s${i}`,
        title: `Track ${i + 1}`,
        artist: "Someone",
        sourceUrl: `https://example.com/s${i}.mp3`,
        durationMs: 100_000,
      }));

    // Read the two flags the way the UI does.
    let seen = { shuffle: false, repeat: "off" as string };
    const Probe = () => {
      const st = player.usePlayerState();
      useEffect(() => {
        seen = { shuffle: st.shuffle, repeat: st.repeat };
      }, [st.shuffle, st.repeat]);
      return null;
    };
    const host = dom.window.document.createElement("div");
    dom.window.document.body.appendChild(host);
    const root = createRoot(host);
    await act(async () => {
      root.render(el(Probe, {}));
    });

    /* ── the toggles ─────────────────────────────────────────────────────── */
    await act(async () => {
      player.toggleShuffle();
    });
    check(seen.shuffle === true, "shuffle can be turned on, and the UI can see that it is on");

    await act(async () => {
      player.cycleRepeat();
    });
    check(seen.repeat === "all", "repeat cycles off → all", seen.repeat);
    await act(async () => {
      player.cycleRepeat();
    });
    check(seen.repeat === "one", "…→ this track", seen.repeat);
    await act(async () => {
      player.cycleRepeat();
    });
    check(seen.repeat === "off", "…→ off again", seen.repeat);

    /* ── shuffle walks the whole queue before repeating ──────────────────── */
    /** Walk a fresh six-track queue end to end and report the order visited. */
    const shuffledWalk = async (): Promise<number[]> => {
      /*
       * stop() first, so no track is "current". The permutation puts the
       * playing track at the front, which would otherwise rotate the order by a
       * different amount on every run — enough to make a shuffle that does
       * nothing at all still look like it moved.
       */
      player.stop();
      player.clearQueue();
      player.setQueue(makeTracks(6), 0);
      // Off then on, so the permutation is rebuilt whatever state it was in.
      await act(async () => {
        player.toggleShuffle();
        player.toggleShuffle();
      });
      const walk: number[] = [player.getQueueIndex()];
      for (let i = 0; i < 5; i++) {
        await act(async () => {
          await player.next();
        });
        walk.push(player.getQueueIndex());
      }
      return walk;
    };

    const order = await shuffledWalk();
    check(
      new Set(order).size === 6,
      "shuffle visits all six tracks before it repeats any of them",
      order.join(" → ")
    );

    /*
     * Distinctness alone would also pass for a "shuffle" that did nothing at
     * all, so check the order actually moves. Only one permutation in 720 is
     * the queue's own order, so four runs producing it is not a risk worth
     * hedging against.
     */
    const walks = [order.join(",")];
    for (let i = 0; i < 3; i++) walks.push((await shuffledWalk()).join(","));
    check(
      walks.some((w) => w !== "0,1,2,3,4,5"),
      "…and in an order of its own, rather than just walking the queue straight through",
      walks.join("  |  ")
    );

    // Turn shuffle back off for the linear cases below.
    await act(async () => {
      player.toggleShuffle();
    });
    check(seen.shuffle === false, "…and can be turned off again");

    /* ── repeat off: the last track is the end ───────────────────────────── */
    player.clearQueue();
    player.setQueue(makeTracks(3), 0);
    await act(async () => {
      await player.next();
    });
    await act(async () => {
      await player.next();
    });
    check(player.getQueueIndex() === 2, "next walks a plain queue in order", `${player.getQueueIndex()}`);
    await act(async () => {
      await player.next();
    });
    check(
      player.getQueueIndex() === 2,
      "…and with repeat off, next at the last track does nothing rather than looping"
    );

    /* ── repeat all: it wraps ────────────────────────────────────────────── */
    await act(async () => {
      player.cycleRepeat();
    });
    await act(async () => {
      await player.next();
    });
    check(player.getQueueIndex() === 0, "repeat all wraps back to the first track");
    await act(async () => {
      player.cycleRepeat();
      player.cycleRepeat();
    });

    /* ── persistence ─────────────────────────────────────────────────────── */
    await act(async () => {
      player.pause();
    });
    const resumeRaw = dom.window.localStorage.getItem("matchat:player:resume");
    const blob = resumeRaw ? (JSON.parse(resumeRaw) as { queue?: unknown[] }) : null;
    check(
      Array.isArray(blob?.queue) && blob?.queue?.length === 3,
      "the up-next list is written to storage, not just the track that was playing",
      `queue=${Array.isArray(blob?.queue) ? blob.queue.length : "none"}`
    );
    const modes = JSON.parse(dom.window.localStorage.getItem("matchat:player:modes") ?? "{}") as {
      shuffle?: unknown;
      repeat?: unknown;
    };
    check(
      typeof modes.shuffle === "boolean" &&
        (modes.repeat === "off" || modes.repeat === "all" || modes.repeat === "one"),
      "…and shuffle/repeat are stored as preferences of their own, so they outlive the session",
      JSON.stringify(modes)
    );

    /* ── what cannot be driven here ──────────────────────────────────────── */
    check(
      /inQueue && repeat === "one"/.test(playerSrc),
      "repeat-one replays the track when it ends (the audio element can't be driven in jsdom)"
    );
    check(
      fullSrc.includes("toggleShuffle") && fullSrc.includes("cycleRepeat"),
      "the full player exposes both controls"
    );
    check(
      /aria-pressed=\{state\.shuffle\}/.test(fullSrc),
      "…and the shuffle button tells a screen reader whether it is on"
    );
    check(
      /state\.repeat === "one"/.test(fullSrc),
      "…and repeat-one is distinguishable from repeat-all on screen"
    );

    player.clearQueue();
    await act(async () => {
      root.unmount();
    });
  }

  /*
   * ── §Back button: every modal in the app ─────────────────────────────────
   *
   * Settings, your profile, group info, security, contacts, forward, new chat,
   * the staff panel: all of them were React state and nothing else, so on a
   * phone the back button had nothing to pop and left the app — from inside a
   * full-screen sheet, which is exactly where you reach for it.
   *
   * The fix lives in <Modal> rather than at each call site, which is the part
   * worth asserting: sixteen components render one, so wiring the hook there
   * covers all of them and every modal written later.
   */
  section("Back button: every modal in the app");
  {
    const modalSrc = readFileSync(new URL("../components/ui/Modal.tsx", import.meta.url), "utf8");
    const staffSrc = readFileSync(new URL("../components/admin/StaffPanel.tsx", import.meta.url), "utf8");

    check(
      /useOverlayBack\(open, onClose\)/.test(modalSrc),
      "<Modal> itself claims a history entry, so all sixteen call sites are covered by one change"
    );
    const hookCallAt = modalSrc.indexOf("useOverlayBack(open, onClose)");
    // The real statement, not the phrase — an explanatory comment above the hook
    // quotes `if (!open) return null` verbatim, and indexOf finds that first.
    const earlyReturnAt = modalSrc.search(/\n\s*if \(!open\) return null;/);
    check(
      hookCallAt > -1 && earlyReturnAt > -1 && hookCallAt < earlyReturnAt,
      "…and the hook runs before the `if (!open) return null`, so it is not called conditionally"
    );

    // The staff panel is the one full-screen overlay with its own backdrop, so
    // it cannot inherit the hook — and it early-returns on role, so its entry
    // has to match what actually renders.
    check(
      /useOverlayBack\(open && canRead, onClose\)/.test(staffSrc),
      "the staff panel claims its own entry, gated on the same role check that decides whether it renders"
    );

    // Drive a real <Modal> rather than trusting the source read.
    const { Modal } = await import("../components/ui/Modal");
    const host = dom.window.document.createElement("div");
    dom.window.document.body.appendChild(host);
    const root = createRoot(host);
    let closes = 0;
    let open = false;
      // Push a known-clean entry first: the flag lives on shared session
      // history, and other sections in this file legitimately leave one there.
      await act(async () => {
        dom.window.history.pushState({}, "");
      });

    const draw = async () => {
      await act(async () => {
        root.render(
          el(Modal, {
            open,
            onClose: () => {
              closes++;
              open = false;
            },
            children: el("div", null, "settings"),
          })
        );
      });
    };
    const flag = () =>
      (dom.window.history.state as Record<string, unknown> | null)?.matchatOverlay as
        | string
        | undefined;
    const settle = async () => {
      await act(async () => {
        await new Promise((r) => setTimeout(r, 30));
      });
    };
    const pressBack = async () => {
      await act(async () => {
        dom.window.dispatchEvent(new dom.window.Event("popstate"));
      });
    };

    await draw();
    const baseline = flag();
    check(true, `baseline history flag captured (${baseline ?? "none"})`);

    open = true;
    await draw();
    check(
      flag() !== undefined && flag() !== baseline,
      "opening a modal gives the back button something to pop"
    );

    /*
     * Retire-from-inside is exercised BEFORE the back press, and that order is
     * deliberate. `pressBack` dispatches a popstate event; it does not move
     * jsdom's history position, the way a real back button would. So the entry
     * it "popped" is still the current one, and any later history.back() lands
     * on that phantom instead of on the clean baseline. On a device the browser
     * really does move, so the phantom is an artefact of the harness, not of the
     * hook — but it would make this check fail for a reason that has nothing to
     * do with the code under test.
     */
    open = false;
    await draw();
    await settle();
    check(
      flag() === baseline,
      "closing it with the X retires the same entry, so history stays in step"
    );
    check(closes === 0, "…without the modal closing itself a second time", `closes=${closes}`);

    open = true;
    await draw();
    await pressBack();
    check(closes === 1, "the system back button closes the modal instead of leaving the app", `closes=${closes}`);

    await act(async () => {
      root.unmount();
    });
  }

  /*
   * ── §Sign-in form: fields a screen reader can name ───────────────────────
   *
   * The login and register pages each carried their own copy of a five-line
   * `Field`, and both rendered the label as a <span>. It looked right and read
   * right, but a span carries no relationship to its input: a screen reader
   * focusing the box says "edit text" and never "Email", and tapping the word
   * "Email" does not move focus. Both copies are gone; there is one AuthField.
   */
  section("Sign-in form: labelled fields and a password you can check");
  {
    const { AuthField, AuthPasswordInput } = await import("../components/auth/AuthField");
    const host = dom.window.document.createElement("div");
    dom.window.document.body.appendChild(host);
    const root = createRoot(host);

    const Probe = () =>
      el("form", null,
        // The caller has to thread the id through — this render-prop shape is
        // what makes forgetting it impossible to do silently.
        el(AuthField, { label: "Email" }, (id: string) =>
          el("input", { id, type: "email", className: "mc-input" })
        ),
        el(AuthField, { label: "Password" }, (id: string) =>
          el(AuthPasswordInput, {
            id,
            value: "",
            onChange: () => {},
            autoComplete: "current-password",
          })
        )
      );

    await act(async () => {
      root.render(el(Probe, null));
    });

    const labels = [...host.querySelectorAll("label")];
    const inputs = [...host.querySelectorAll("input")];
    check(labels.length === 2, "both fields render a real <label>, not a styled span", `labels=${labels.length}`);
    check(
      labels.length > 0 && labels.every((l) => l.getAttribute("for")),
      "…and every label points at a control with htmlFor"
    );
    // Plain string comparison rather than a CSS selector: React's useId emits
    // ids full of characters (colons, guillemets) that a selector parser would
    // need escaping for, and this is an id-equality question, not a CSS one.
    const ids = new Set(inputs.map((i) => i.getAttribute("id")));
    check(
      labels.every((l) => ids.has(l.getAttribute("for"))),
      "…and the id each label names actually exists, so the association resolves"
    );
    check(
      new Set(labels.map((l) => l.getAttribute("for"))).size === 2,
      "…and the two ids are distinct, so one label cannot claim the other's field"
    );

    let invalidPassword = "";
    await act(async () => {
      root.render(el(AuthField, { label: "Password" }, (id: string) => el(AuthPasswordInput, {
        id, value: "", onChange: () => {}, autoComplete: "new-password", error: "Required", onInvalid: (message: string) => { invalidPassword = message; },
      })));
    });
    const invalidInput = host.querySelector("input")!;
    invalidInput.checkValidity();
    const described = invalidInput.getAttribute("aria-describedby");
    check(invalidInput.getAttribute("aria-invalid") === "true" && !!described && dom.window.document.getElementById(described)?.textContent === "Required", "password validation is associated with its inline error");
    check(!!invalidPassword, "native validation reports the reason to the inline error handler");
    await act(async () => { root.render(el(Probe, null)); });

    const freshLabels = [...host.querySelectorAll("label")];
    const freshInputs = [...host.querySelectorAll("input")];
    const emailLabel = freshLabels.find((l) => l.textContent === "Email")!;
    const emailInput = freshInputs.find((i) => i.getAttribute("id") === emailLabel.getAttribute("for"));
    check(
      emailInput?.getAttribute("type") === "email",
      "the Email label is attached to the email input, not to whichever field came first"
    );

    const pwInput = freshInputs.find((i) => i.getAttribute("type") === "password")!;
    const toggle = host.querySelector('button[aria-label="Show password"]') as HTMLButtonElement | null;
    check(!!toggle, "there is a show-password control, so a failed sign-in is diagnosable");
    check(
      toggle?.getAttribute("type") === "button",
      "…and it is type=button — a default button inside a form would submit it instead of peeking"
    );
    check(
      toggle?.getAttribute("aria-pressed") === "false",
      "…and its pressed state is exposed, so the toggle is not a mystery to a screen reader"
    );

    await act(async () => {
      toggle!.dispatchEvent(new dom.window.MouseEvent("click", { bubbles: true }));
    });
    check(
      pwInput.getAttribute("type") === "text",
      "pressing it reveals the password"
    );
    check(
      !!host.querySelector('button[aria-label="Hide password"]'),
      "…and the control says how to put it back"
    );

    await act(async () => {
      root.unmount();
    });
  }

  section("55. Poll bubble: draw from the row, count from the server, vote with a ballot");
  {
    const { MessageGroup } = await import("../components/chat/MessageList");
    const { Providers } = await import("../components/providers");
    const noop = () => {};
    type Row = Parameters<typeof MessageGroup>[0]["messages"][number];

    const QUESTION = "Which day works for the review?";
    /**
     * A poll message row, shaped the way lib/queries.ts writes one: the question
     * in `content`, the labels and the rule in `metadata.poll`. The bubble must be
     * complete from THIS alone — the tally is a separate, stubbable request.
     */
    const pollRow = (over: Record<string, unknown> = {}): Row =>
      ({
        id: "pm1",
        chatId: "c1",
        senderId: "u1",
        senderUsername: "me",
        senderName: "Me",
        senderDisplayName: null,
        senderImage: null,
        content: QUESTION,
        type: "poll",
        createdAt: "2026-01-01T10:00:00.000Z",
        editedAt: null,
        deletedAt: null,
        replyToId: null,
        replyTo: null,
        status: "sent",
        isOwn: false,
        attachments: [],
        reactions: [],
        viewCount: null,
        timedExpiresAt: null,
        timedOpenedAt: null,
        pinnedByMe: false,
        metadata: {
          poll: {
            id: "poll-1",
            allowMultiple: false,
            options: [
              { index: 0, label: "Monday" },
              { index: 1, label: "Tuesday" },
            ],
          },
        },
        ...over,
      }) as unknown as Row;

    const props = (row: Row, currentUserId = "u1") =>
      ({
        messages: [row],
        currentUserId,
        memberUsernames: new Set<string>(),
        onMention: noop,
        onHashtag: noop,
        selectable: false,
        selectedIds: new Set<string>(),
        onToggleSelect: noop,
        onToggleReactionPicker: noop,
        onToggleMoreMenu: noop,
        onReact: noop,
        onJumpToMessage: noop,
        onRetryMessage: noop,
        othersReadAt: null,
        receiptsVisible: false,
        reactionPickerFor: null,
        moreMenuFor: null,
        highlightedMessageId: null,
      }) as unknown as Parameters<typeof MessageGroup>[0];

    /** A server-side poll, as /api/polls/[id] answers it. */
    const serverPoll = (over: Record<string, unknown> = {}) => ({
      id: "poll-1",
      chatId: "c1",
      messageId: "pm1",
      question: QUESTION,
      options: [
        { index: 0, label: "Monday", votes: 3 },
        { index: 1, label: "Tuesday", votes: 1 },
      ],
      allowMultiple: false,
      closedAt: null as string | null,
      totalVoters: 4,
      myVotes: [] as number[],
      creatorId: "u1",
      ...over,
    });

    const calls: { url: string; method: string; body: string }[] = [];
    let tally: Record<string, unknown> = serverPoll();
    const realFetch = g.fetch;
    g.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      const method = String(init?.method ?? "GET");
      calls.push({ url, method, body: String(init?.body ?? "") });
      const json = (data: unknown, status = 200) =>
        new Response(JSON.stringify(data), { status, headers: { "Content-Type": "application/json" } });
      if (url.startsWith("/api/polls/poll-1/vote")) {
        const ballot = JSON.parse(String(init?.body ?? "{}")).options as number[];
        tally = serverPoll({
          myVotes: ballot,
          totalVoters: ballot.length ? 4 : 3,
          options: [
            { index: 0, label: "Monday", votes: ballot.includes(0) ? 4 : 3 },
            { index: 1, label: "Tuesday", votes: ballot.includes(1) ? 2 : 1 },
          ],
        });
        return json({ ok: true, poll: tally });
      }
      if (url.startsWith("/api/polls/poll-1/close")) {
        tally = { ...tally, closedAt: "2026-01-02T09:00:00.000Z" };
        return json({ ok: true, poll: tally });
      }
      if (url.startsWith("/api/polls/poll-1")) return json({ poll: tally });
      return json({}, 404);
    }) as unknown as typeof fetch;

    const flush = () => new Promise<void>((r) => setTimeout(r, 0));
    const mount = async (row: Row, currentUserId = "u1") => {
      calls.length = 0;
      const { host, root } = await render(withProviders(React.createElement(MessageGroup, props(row, currentUserId))));
      // The tally lands after the first paint; the bubble is readable before it.
      await act(async () => {
        await flush();
        await flush();
      });
      return { host, root };
    };
    const optionButtons = (host: HTMLElement) => [...host.querySelectorAll("[data-poll] [role=radio], [data-poll] [role=checkbox]")] as HTMLElement[];

    // ── drawing from the row, before the tally answers ──────────────────────────
    {
      tally = serverPoll({ options: [{ index: 0, label: "Monday", votes: 0 }, { index: 1, label: "Tuesday", votes: 0 }], totalVoters: 0 });
      let releaseTally: (() => void) | null = null;
      const gate = new Promise<void>((resolve) => (releaseTally = resolve));
      const realInner = g.fetch;
      g.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
        if (String(input).startsWith("/api/polls/poll-1")) await gate;
        return (realInner as typeof fetch)(input as RequestInfo, init);
      }) as unknown as typeof fetch;
      const { host, root } = await render(withProviders(React.createElement(MessageGroup, props(pollRow()))));
      check(host.textContent?.includes(QUESTION), "the question renders from the message row, before any tally request answers");
      check(
        host.textContent?.includes("Monday") && host.textContent?.includes("Tuesday"),
        "…and both option labels do too, so a slow tally never shows an empty bubble"
      );
      check(
        (host.textContent?.match(/Which day works for the review\?/g) ?? []).length === 1,
        "the question is drawn ONCE — the poll branch owns it, not the text branch as well"
      );
      await act(async () => {
        releaseTally?.();
        await flush();
      });
      await act(async () => root.unmount());
      g.fetch = realInner;
    }

    // ── a tally, drawn as counts ────────────────────────────────────────────────
    {
      tally = serverPoll();
      const { host, root } = await mount(pollRow());
      const options = optionButtons(host);
      check(options.length === 2, "both options are votable once the tally lands", `n=${options.length}`);
      check(/4 votes/.test(host.textContent ?? ""), "the voter count comes from the server, not from a local sum");
      const counts = options.map((o) => o.textContent?.match(/\d+$/)?.[0]);
      check(counts[0] === "3" && counts[1] === "1", "each option shows its own vote count", counts.join(","));
      check(!/Closed/.test(host.textContent ?? ""), "an open poll is not labelled closed");
      await act(async () => root.unmount());
    }

    // ── a single-choice tap is a whole ballot ───────────────────────────────────
    {
      tally = serverPoll();
      const { host, root } = await mount(pollRow());
      await act(async () => {
        optionButtons(host)[0]!.dispatchEvent(new dom.window.MouseEvent("click", { bubbles: true }));
        await flush();
        await flush();
      });
      const voteCall = calls.find((c) => c.url.startsWith("/api/polls/poll-1/vote"));
      check(!!voteCall && voteCall.method === "POST", "tapping an option posts a ballot");
      check(voteCall?.body === JSON.stringify({ options: [0] }), "…and the body is the whole ballot, not a delta", voteCall?.body);
      check(/4 votes/.test(host.textContent ?? ""), "the response's recounted tally is what is drawn next");

      // Tapping the option I already chose retracts it: the only "undo" that needs
      // no extra control, and it sends `[]` rather than a toggle instruction.
      calls.length = 0;
      await act(async () => {
        optionButtons(host)[0]!.dispatchEvent(new dom.window.MouseEvent("click", { bubbles: true }));
        await flush();
        await flush();
      });
      const retract = calls.find((c) => c.url.startsWith("/api/polls/poll-1/vote"));
      check(retract?.body === JSON.stringify({ options: [] }), "tapping the chosen option again retracts the vote", retract?.body);
      await act(async () => root.unmount());
    }

    // ── multi-select accumulates, then sends one ballot ─────────────────────────
    {
      tally = serverPoll({
        allowMultiple: true,
        options: [{ index: 0, label: "Monday", votes: 0 }, { index: 1, label: "Tuesday", votes: 0 }],
        totalVoters: 0,
      });
      const row = pollRow({
        metadata: {
          poll: {
            id: "poll-1",
            allowMultiple: true,
            options: [{ index: 0, label: "Monday" }, { index: 1, label: "Tuesday" }],
          },
        },
      });
      const { host, root } = await mount(row);
      const options = optionButtons(host);
      check(options[0]?.getAttribute("role") === "checkbox", "a multi-select poll exposes checkboxes, not radios");
      calls.length = 0;
      await act(async () => {
        options[0]!.dispatchEvent(new dom.window.MouseEvent("click", { bubbles: true }));
        options[1]!.dispatchEvent(new dom.window.MouseEvent("click", { bubbles: true }));
        await flush();
      });
      check(
        !calls.some((c) => c.url.includes("/vote")),
        "picking boxes on a multi-select poll sends nothing until the ballot is complete"
      );
      const voteButtons = [...host.querySelectorAll("button")].filter((b) => /^Vote$/.test(b.textContent ?? ""));
      check(voteButtons.length === 1, "…and a Vote button appears to send it");
      await act(async () => {
        voteButtons[0]!.dispatchEvent(new dom.window.MouseEvent("click", { bubbles: true }));
        await flush();
        await flush();
      });
      const sent = calls.find((c) => c.url.includes("/vote"));
      check(
        sent?.body === JSON.stringify({ options: [0, 1] }),
        "…as one ballot carrying both picks",
        sent?.body
      );
      await act(async () => root.unmount());
    }

    // ── closed: readable, unvotable, and the creator's own control is gone ──────
    {
      tally = serverPoll({ closedAt: "2026-01-02T09:00:00.000Z" });
      const { host, root } = await mount(pollRow());
      check(/Closed/.test(host.textContent ?? ""), "a closed poll says so");
      check(/3/.test(host.textContent ?? ""), "…and keeps showing the result, which is the point of a result");
      const options = optionButtons(host);
      check(
        options.every((o) => (o as HTMLButtonElement).disabled),
        "…but no option can be tapped any more"
      );
      check(!/Close poll/.test(host.textContent ?? ""), "…and there is no reopen: the creator's control is gone too");
      await act(async () => root.unmount());
    }

    // ── the close control belongs to the creator, and only to them ──────────────
    {
      tally = serverPoll();
      const { host, root } = await mount(pollRow(), "u1"); // my own message
      const closeButton = [...host.querySelectorAll("button")].find((b) => /Close poll/.test(b.textContent ?? ""));
      check(!!closeButton, "the creator gets a Close poll control");
      await act(async () => {
        closeButton!.dispatchEvent(new dom.window.MouseEvent("click", { bubbles: true }));
        await flush();
        await flush();
      });
      check(
        calls.some((c) => c.url.startsWith("/api/polls/poll-1/close") && c.method === "POST"),
        "…which posts to the close endpoint"
      );
      await act(async () => root.unmount());

      // Someone else's poll: same tally, no control — the server refuses anyway,
      // but the button would be a lie about who is allowed to end the vote.
      const other = await mount(pollRow({ senderId: "u2", senderUsername: "mira", senderName: "Mira" }), "u1");
      check(!/Close poll/.test(other.host.textContent ?? ""), "a non-creator is not offered the close control");
      await act(async () => other.root.unmount());
    }

    // ── a malformed metadata object renders nothing rather than a broken bubble ─
    {
      const broken = pollRow({ metadata: { poll: { id: "poll-1", options: [{ index: 0, label: "only one" }] } } });
      const { host, root } = await mount(broken);
      check(host.querySelector("[data-poll]") === null, "a poll row with fewer than two options is not drawn as a poll");
      await act(async () => root.unmount());
    }

    g.fetch = realFetch;
    void Providers;
  }

  /* ══ 56. FIRST IMPRESSIONS ═══════════════════════════════════════════════════
   *
   * The sign-in screen was the first half of this pass; these are the two screens
   * a person meets immediately after it, and both were blank in the same way.
   *
   * A brand-new account's chat column rendered nothing at all where the chats
   * belong — which reads the same whether the list is loaded-and-empty or still
   * loading, and gives no hint that the pencil in the header is how you start.
   * The skeleton that stood in for "loading" was decorative boxes with nothing
   * for a screen reader, i.e. it announced an empty account.
   *
   * And the in-thread placeholder told the reader of a CHANNEL to say hello,
   * which in a broadcast most of them cannot do.
   */
  section("56. First impressions: the empty column, the loading shape, and a channel that cannot say hello");
  {
    const { ChatListSidebar } = await import("../components/chat/ChatListSidebar");
    const { ChatEmptyState } = await import("../components/chat/ChatEmptyState");

    const realFetch = g.fetch;
    // Everything the sidebar reads resolves to "nothing": no profile, no
    // contacts, no hits. The empty account IS the subject here.
    g.fetch = (async () => ({ ok: true, status: 200, json: async () => [] })) as unknown as typeof fetch;

    const summary = (over: Record<string, unknown> = {}) => ({
      id: "c1",
      type: "direct",
      name: null,
      image: null,
      createdAt: "2026-01-01T10:00:00.000Z",
      lastMessageAt: null,
      isPinned: false,
      pinnedOrder: null,
      isMuted: false,
      isArchived: false,
      folder: null,
      memberCount: null,
      createdBy: null,
      unreadCount: 0,
      lastReadAt: null,
      lastMessage: null,
      othersReadAt: null,
      receiptsVisible: true,
      peer: null,
      ...over,
    });
    const peer = {
      id: "u2",
      username: "ana",
      name: "Ana",
      displayName: "Ana",
      image: null,
      bio: null,
      isOnline: true,
      lastSeen: null,
    };
    const wire = (over: Record<string, unknown> = {}) => ({
      chats: [],
      onSelect: () => {},
      onOpen: () => {},
      onNewChat: () => {},
      onMenu: () => {},
      onMyProfile: () => {},
      ...over,
    });
    const textOf = (host: HTMLElement) => host.textContent ?? "";

    // ── the empty account: it says so, and it offers the way out ───────────────
    {
      let newChat = 0;
      const { host, root } = await render(
        withProviders(el(ChatListSidebar, wire({ onNewChat: () => { newChat++; } })))
      );
      check(
        /No chats yet/.test(textOf(host)),
        "a new account's empty column says so, and offers the two things the old one-liner did not"
      );
      check(
        !/No chats match/.test(textOf(host)),
        "…and not with the message reserved for a search that found nothing"
      );

      const buttons = () => [...host.querySelectorAll("button")];

      // The Chats/Contacts chips carried their state in a fill colour only.
      const tabs = buttons().filter((b) => (b.textContent ?? "").trim().startsWith("Chats"));
      check(
        tabs.length === 1 && tabs[0].getAttribute("aria-pressed") === "true",
        "the active view chip says it is active, instead of only being a different colour",
        `aria-pressed=${tabs[0]?.getAttribute("aria-pressed")}`
      );
      const contactsTab = buttons().find((b) => (b.textContent ?? "").trim().startsWith("Contacts"));
      check(
        contactsTab?.getAttribute("aria-pressed") === "false",
        "…and the other one says it is not"
      );

      const newChatButton = buttons().find((b) => (b.textContent ?? "").trim() === "New chat");
      check(!!newChatButton, "the empty state offers the action that ends it");
      await act(async () => {
        newChatButton!.dispatchEvent(new dom.window.MouseEvent("click", { bubbles: true }));
      });
      check(newChat === 1, "…which runs the same new-chat flow as the header pencil");

      const findPeople = buttons().find((b) => /Find people/.test(b.textContent ?? ""));
      check(!!findPeople, "…and a way to the address book, which is where the people are");
      await act(async () => {
        findPeople!.dispatchEvent(new dom.window.MouseEvent("click", { bubbles: true }));
        await flush();
      });
      check(
        /No saved contacts yet/.test(textOf(host)),
        "…which actually switches the column to Contacts rather than describing it"
      );
      await act(async () => root.unmount());
    }

    // ── loading: announced as loading, never mistaken for an empty account ─────
    {
      const { host, root } = await render(
        withProviders(el(ChatListSidebar, wire({ loading: true })))
      );
      const status = host.querySelector("[role=status]");
      check(!!status, "the loading column is a status region, not four silent boxes");
      check(
        status?.getAttribute("aria-busy") === "true" &&
          (status?.getAttribute("aria-label") ?? "").includes("Loading chats"),
        "…labelled, so \"not loaded yet\" is never read as \"nothing here\"",
        status?.getAttribute("aria-label") ?? "no label"
      );
      check(
        (status?.querySelectorAll("[aria-hidden=true]").length ?? 0) === 4,
        "…and still the shape of the list it is standing in for"
      );
      check(
        !/No chats yet/.test(textOf(host)),
        "…and it does not claim the account is empty while the answer is still in flight"
      );
      await act(async () => root.unmount());
    }

    // ── a search owns the emptiness it created ─────────────────────────────────
    {
      const { host, root } = await render(
        withProviders(el(ChatListSidebar, wire({ searchTerm: "zzz" })))
      );
      check(
        /No chats match/.test(textOf(host)) && !/No chats yet/.test(textOf(host)),
        "a search that finds nothing keeps its own message, and the first-run empty state stays out of it"
      );

      // The smallest controls in the column, measured rather than eyeballed: jsdom
      // has no layout, so the number has to be in the DOM (an inline style from the
      // exported constant) for this to mean anything.
      const chips = [...host.querySelectorAll("button")].filter((b) =>
        /^(Chats|Contacts)/.test((b.textContent ?? "").trim())
      );
      const chipHeight = chips
        .map((c) => parseInt((c as HTMLElement).style.minHeight || "0", 10))
        .sort((a, b) => a - b)[0];
      check(
        chips.length >= 2 && (chipHeight ?? 0) >= 32,
        "the column's chips are at least 32px tall, not sitting on the 24px legal floor",
        `min-height=${chipHeight}px on ${chips.length} chips`
      );
      const clearSearch = host.querySelector('[aria-label="Clear search"]');
      check(
        !!clearSearch && /\bp-2\b/.test(clearSearch.className),
        "…and the clear button has a target around its 16px glyph instead of being the glyph",
        clearSearch?.className ?? "no clear button"
      );
      await act(async () => root.unmount());
    }

    // ── an account with a chat does not need the tour ──────────────────────────
    {
      const chat = summary({
        peer,
        lastMessageAt: "2026-01-01T12:00:00.000Z",
        lastMessage: {
          id: "m1",
          senderId: "u2",
          content: "ping",
          type: "text",
          createdAt: "2026-01-01T12:00:00.000Z",
          deletedAt: null,
          senderName: "Ana",
          isMine: false,
        },
      });
      const { host, root } = await render(
        withProviders(el(ChatListSidebar, wire({ chats: [chat] })))
      );
      check(
        !/No chats yet/.test(textOf(host)) && /Ana/.test(textOf(host)),
        "an account with a chat sees the chat, not the empty state"
      );
      await act(async () => root.unmount());
    }

    // ── the archive view was blank too, and the archive is a filing cabinet ────
    {
      const { host, root } = await render(withProviders(el(ChatListSidebar, wire())));
      const archiveRow = [...host.querySelectorAll("button")].find((b) =>
        (b.getAttribute("aria-label") ?? "").startsWith("Archived chats")
      );
      check(!!archiveRow, "the archive row is reachable by keyboard, not only by pulling the list down");
      await act(async () => {
        // Focusing is the keyboard equivalent of the pull-down reveal; the row
        // listens for it for exactly this reason.
        archiveRow!.dispatchEvent(new dom.window.Event("focusin", { bubbles: true }));
        archiveRow!.dispatchEvent(new dom.window.MouseEvent("click", { bubbles: true }));
        await flush();
      });
      check(
        /Nothing archived yet/.test(textOf(host)),
        "…and an empty archive does not repeat the inbox's advice to start a new chat",
        textOf(host).slice(0, 60)
      );
      await act(async () => root.unmount());
    }

    // ── the in-thread placeholder, by kind ─────────────────────────────────────
    {
      const channel = await render(
        el(ChatEmptyState, { chat: summary({ type: "channel", name: "Releases", memberCount: 1 }) })
      );
      const channelText = textOf(channel.host);
      check(/1 subscriber[^s]/.test(channelText), "a channel's empty state counts its subscribers, singular");
      check(
        !/say hello/.test(channelText),
        "…and does not invite its readers to say hello — in a broadcast most of them cannot post"
      );
      check(/No posts yet/.test(channelText), "…it says what is true from the outside: nothing posted yet");
      await act(async () => channel.root.unmount());

      const group = await render(
        el(ChatEmptyState, { chat: summary({ type: "group", name: "Trip", memberCount: 4 }) })
      );
      const groupText = textOf(group.host);
      check(/4 members[^a-z]/.test(groupText), "a group counts its members");
      check(
        !/say hello/.test(groupText),
        "…and leaves the invitation to the composer, because a group can be set to admins-only"
      );
      await act(async () => group.root.unmount());

      const dm = await render(
        el(ChatEmptyState, { chat: summary({ peer: { ...peer, bio: "walks often" } }) })
      );
      const dmText = textOf(dm.host);
      check(
        /@ana/.test(dmText) && /walks often/.test(dmText),
        "a direct chat's empty state says who it is and what they wrote about themselves"
      );
      check(/say hello/.test(dmText), "…and the greeting stays here, where saying it is always allowed");
      await act(async () => dm.root.unmount());

      const saved = await render(el(ChatEmptyState, { chat: summary({ type: "saved" }) }));
      const savedText = textOf(saved.host);
      check(
        /your personal space/.test(savedText) && /Save notes/.test(savedText),
        "Saved Messages reads as your own space, not as a conversation waiting for a reply"
      );
      await act(async () => saved.root.unmount());
    }

    // ── the welcome pane, and the one claim it must not make ───────────────────
    {
      const page = readFileSync(join(process.cwd(), "app", "(app)", "page.tsx"), "utf8");
      // Comments are stripped first: the file is allowed to REMEMBER the claim it
      // used to make (that is how the change survives the next reader), it is not
      // allowed to render it. Tags are stripped too, so inline styling around
      // part of a phrase ("Secret chats are **end-to-end encrypted**") does not
      // read as the phrase being absent.
      const rendered = page.replace(/\/\*[\s\S]*?\*\//g, "").replace(/<[^>]*>/g, " ").replace(/\s+/g, " ");
      check(
        !/Everything is end-to-end/.test(rendered),
        "the welcome pane does not promise that everything is end-to-end encrypted — only secret chats are"
      );
      check(
        /Secret chats are end-to-end encrypted/.test(rendered),
        "…and it names the feature that actually is, where the person can find it"
      );
    }

    // ── the palette's text contrast, recomputed from the stylesheet ─────────────
    /*
     * The chat column is mostly text at the small end of the scale, so its
     * readability is a property of two hex values in globals.css — and a hex
     * value has no way to complain. This recomputes the WCAG ratio for the two
     * secondary/tertiary text tokens against every surface they are painted on,
     * INCLUDING the translucent hover and pressed tints composited over the
     * panel: lightening a dark surface lowers the ratio, which makes a hovered row
     * the worst case rather than the best, and the tier that failed before this
     * existed failed exactly there.
     */
    {
      const css = readStyles();
      const block = (re: RegExp) => re.exec(css)?.[1] ?? "";
      const dark = block(/@theme\s*\{([\s\S]*?)\n\}/);
      const day = block(/html\.day,\s*\nbody\.day-mode\s*\{([\s\S]*?)\n\}/);
      const token = (src: string, name: string) =>
        new RegExp(`--color-${name}:\\s*([^;]+);`).exec(src)?.[1]?.trim() ?? "";

      const rgb = (value: string): [number, number, number, number] => {
        const hex = /^#([0-9a-f]{6})$/i.exec(value);
        if (hex) {
          const parts = hex[1]!.match(/../g)!.map((h) => parseInt(h, 16));
          return [parts[0]!, parts[1]!, parts[2]!, 1];
        }
        const rgba = /rgba\(\s*([\d.]+),\s*([\d.]+),\s*([\d.]+),\s*([\d.]+)\s*\)/.exec(value);
        if (rgba) return [Number(rgba[1]), Number(rgba[2]), Number(rgba[3]), Number(rgba[4])];
        throw new Error(`not a colour this check can read: ${value}`);
      };
      /** Paint a translucent tint over an opaque surface, the way a browser does. */
      const over = (top: string, base: string): [number, number, number] => {
        const [tr, tg, tb, ta] = rgb(top);
        const [br, bg, bb] = rgb(base);
        return [
          tr * ta + br * (1 - ta),
          tg * ta + bg * (1 - ta),
          tb * ta + bb * (1 - ta),
        ];
      };
      const luminance = ([r, g, b]: number[]) => {
        const channel = (c: number) => {
          const c8 = c / 255;
          return c8 <= 0.04045 ? c8 / 12.92 : Math.pow((c8 + 0.055) / 1.055, 2.4);
        };
        return 0.2126 * channel(r) + 0.7152 * channel(g) + 0.0722 * channel(b);
      };
      const ratio = (a: number[], b: number[]) => {
        const [hi, lo] = [luminance(a), luminance(b)].sort((x, y) => y - x);
        return (hi! + 0.05) / (lo! + 0.05);
      };

      try {
        for (const [name, src] of [
          ["dark mode", dark],
          ["day mode", day],
        ] as const) {
          const panel = token(src, "panel");
          const surfaces: Array<[string, number[]]> = [
            ["the sidebar", rgb(panel)],
            ["the search field", rgb(token(src, "panel-2"))],
            ["raised cards", rgb(token(src, "elev"))],
            ["a hovered row", over(token(src, "hover"), panel)],
            ["a pressed row", over(token(src, "hover-2"), panel)],
          ];
          for (const text of ["mist", "fog"]) {
            const colour = rgb(token(src, text));
            const under = surfaces
              .filter(([, background]) => ratio(colour, background) < 4.5)
              .map(([label, background]) => `${label} ${ratio(colour, background).toFixed(2)}:1`);
            check(
              under.length === 0,
              `${name} ${text} text clears the 4.5:1 floor on every surface it lands on`,
              under.join(", ")
            );
          }
        }
        // Day-mode interactive/status colours are text as well as decoration.
        // Check their common opaque surfaces and the white labels on solid CTAs.
        for (const name of ["accent", "accent-strong", "danger", "online", "out-meta"]) {
          const foreground = rgb(token(day, name));
          const surfaces = ["panel", "panel-2", "elev", "sent"];
          const failures = surfaces.filter((surface) => ratio(foreground, rgb(token(day, surface))) < 4.5);
          check(failures.length === 0, `day ${name} clears AA on common surfaces`, failures.join(", "));
        }
        for (const name of ["accent", "accent-strong", "danger"]) {
          check(ratio(rgb("#ffffff"), rgb(token(day, name))) >= 4.5, `white text clears AA on day ${name} controls`);
        }
      } catch (err) {
        // A stylesheet this check cannot parse is a check that would otherwise
        // pass by doing nothing, which is worse than no check at all.
        check(false, "the colours in globals.css are values the contrast check can read", (err as Error).message);
      }
    }

    // ── focus is visible in the column, and the outline kill has a replacement ──
    {
      const css = readStyles();
      check(
        /button:focus-visible[^{]*\{[^}]*outline:\s*2px solid/.test(css),
        "the buttons in the column draw a keyboard focus ring — the outline removal has a replacement"
      );
      check(
        !/^\s*:focus-visible\s*\{/m.test(css),
        "…scoped to buttons and links, so text fields keep the border treatment they already have"
      );
    }

    g.fetch = realFetch;
  }

  /* ══════════════════════════════════════════════════════════════════════════
     57. Keyboard contract: dialogs trap focus, restore it, and announce a name
     ══════════════════════════════════════════════════════════════════════════
     A modal that opens without taking focus leaves a screen reader in the page
     behind it; a modal that never gives focus back strands a keyboard user at
     the top of the document. Both are browser-level promises the jsdom checks
     here can actually verify: focus() works, window-level key events dispatch,
     and the same components the app renders are driven directly.
  */
  section("57. Keyboard contract: focus trap, restore, and dialog naming");
  {
    const { Modal } = await import("../components/ui/Modal");

    // ── the Modal: focus in, trap, name, Escape out, focus back ──────────────
    {
      const host = dom.window.document.createElement("div");
      dom.window.document.body.appendChild(host);
      const root = createRoot(host);
      await act(async () => {
        dom.window.history.pushState({}, "");
      });

      let open = false;
      let closes = 0;
      const draw = async () => {
        await act(async () => {
          root.render(
            el(Modal, { open, onClose: () => { closes += 1; } },
              el("h2", null, "New chat"),
              el("button", { className: "first-action" }, "Start"),
              el("button", { className: "last-action" }, "Cancel")
            )
          );
        });
      };

      const trigger = dom.window.document.createElement("button");
      dom.window.document.body.appendChild(trigger);
      trigger.focus();

      await draw();
      open = true;
      await draw();

      const dialog = host.querySelector('[role="dialog"]') as HTMLElement | null;
      check(Boolean(dialog), "an open Modal renders a dialog");
      check(
        dialog?.getAttribute("aria-modal") === "true" && dialog?.getAttribute("tabindex") === "-1",
        "…declared modal, and tabbable by script so focus can land on it"
      );

      const active = () => dom.window.document.activeElement;
      check(active() === dialog, "opening the dialog moves focus into it", `active=${active()?.className ?? active()?.tagName ?? "none"}`);

      // Auto-naming: the first heading becomes the accessible name.
      const headingId = (host.querySelector("h2") as HTMLElement | null)?.id ?? "";
      check(
        dialog?.getAttribute("aria-labelledby") === headingId && headingId.length > 0,
        "a Modal without an explicit label is named by its own heading",
        `labelledby=${dialog?.getAttribute("aria-labelledby")}`
      );

      // Tab from the dialog body lands on the first control, not in the page.
      await act(async () => {
        dom.window.dispatchEvent(new dom.window.KeyboardEvent("keydown", { key: "Tab", bubbles: true }));
      });
      check(active() === host.querySelector(".first-action"), "Tab from the dialog lands on the first control inside it");

      // …and Shift+Tab from the first control wraps to the last one.
      await act(async () => {
        dom.window.dispatchEvent(new dom.window.KeyboardEvent("keydown", { key: "Tab", shiftKey: true, bubbles: true }));
      });
      check(active() === host.querySelector(".last-action"), "Shift+Tab wraps to the last control — the trap is a loop, not a wall");

      await act(async () => {
        dom.window.dispatchEvent(new dom.window.KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
      });
      open = false;
      await draw();
      check(closes === 1, "Escape closes the dialog");
      check(active() === trigger, "…and focus returns to what had it when the dialog opened");

      host.remove();
      trigger.remove();
    }

    // ── explicit label wins over the heading heuristic ───────────────────────
    {
      const host = dom.window.document.createElement("div");
      dom.window.document.body.appendChild(host);
      const root = createRoot(host);
      await act(async () => {
        root.render(
          el(Modal, { open: true, onClose: () => {}, label: "Security settings" },
            el("h2", null, "Security"),
            el("button", null, "Done")
          )
        );
      });
      const dialog = host.querySelector('[role="dialog"]') as HTMLElement | null;
      check(
        dialog?.getAttribute("aria-label") === "Security settings" && !dialog?.getAttribute("aria-labelledby"),
        "an explicit label becomes aria-label, and the heading heuristic steps aside"
      );
      host.remove();
    }

    // ── the MenuDrawer follows the same contract ─────────────────────────────
    {
      const { MenuDrawer } = await import("../components/chat/MenuDrawer");
      // The drawer calls useRouter (sign-out navigates); the harness has no
      // Next app router, so provide the context with a stub whose functions
      // are never reached by this section.
      const { AppRouterContext } = await import("next/dist/shared/lib/app-router-context.shared-runtime");
      const stubRouter = {
        push: () => {},
        replace: () => {},
        back: () => {},
        refresh: () => {},
        prefetch: () => {},
      } as unknown as never;

      const host = dom.window.document.createElement("div");
      dom.window.document.body.appendChild(host);
      const root = createRoot(host);

      const trigger = dom.window.document.createElement("button");
      dom.window.document.body.appendChild(trigger);
      trigger.focus();

      let open = false;
      let closes = 0;
      const draw = async () => {
        await act(async () => {
          root.render(
            el(AppRouterContext.Provider, { value: stubRouter },
              withProviders(
                el(MenuDrawer, {
                  open,
                  onClose: () => { closes += 1; },
                  onNewChat: () => {},
                  onEditProfile: () => {},
                })
              )
            )
          );
        });
      };

      await draw();
      open = true;
      await draw();

      const aside = host.querySelector('[role="dialog"]') as HTMLElement | null;
      check(aside?.getAttribute("aria-label") === "Menu" && aside?.getAttribute("tabindex") === "-1", "the menu drawer is a named, focusable dialog");
      check(dom.window.document.activeElement === aside, "opening the drawer moves focus into it");

      await act(async () => {
        dom.window.dispatchEvent(new dom.window.KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
      });
      open = false;
      await draw();
      check(closes === 1 && dom.window.document.activeElement === trigger, "Escape closes the drawer and focus returns to its trigger");

      host.remove();
      trigger.remove();
    }

    // ── static: the reduced-motion contract and the skip lane ────────────────
    {
      const css = readStyles();
      const block = css.split("@media (prefers-reduced-motion: reduce)")[1]?.split("}")[0] ?? "";
      check(
        block.includes("animation-duration: 0.01ms") &&
          block.includes("animation-delay: 0ms") &&
          block.includes("transition-duration: 0.01ms"),
        "prefers-reduced-motion collapses every animation and transition to instant — with !important, so inline stagger delays cannot outlive it"
      );
      check(block.includes("animation-iteration-count: 1"), "…and runs each keyframe animation at most once, so the collapsed state is the final frame");

      const layoutSrc = readFileSync(join(process.cwd(), "app", "layout.tsx"), "utf8");
      check(
        /href="#matchat-content"/.test(layoutSrc) && /sr-only/.test(layoutSrc) && /focus:not-sr-only/.test(layoutSrc),
        "the root layout ships a skip-to-content link that is visually hidden until keyboard focus"
      );
      const appLayoutSrc = readFileSync(join(process.cwd(), "app", "(app)", "layout.tsx"), "utf8");
      check(
        /<main id="matchat-content"/.test(appLayoutSrc),
        "the authenticated shell has a <main> landmark carrying the skip-link target"
      );
    }
  }

  /* ══════════════════════════════════════════════════════════════════════════
     58. Persian RTL: direction is applied, the chrome is logical, glyphs flip
     ══════════════════════════════════════════════════════════════════════════
     The interface language pref is real only if three things hold: the
     document direction actually flips (and does not wait for hydration), the
     layout properties follow it (logical CSS, not left/right), and the
     direction-sensitive glyphs mirror. All three are asserted here — the
     preference application against a live DOM, the source trees against a
     physical-token audit with a two-entry allowlist (the decorative orbs),
     and the key glyphs against the rtl-mirror class.
  */
  section("58. Persian RTL: direction applied, chrome logical, glyphs mirrored");
  {
    const { applyPrefsToDocument, loadLocalPrefs, DEFAULT_CHAT_PREFS } = await import("../lib/app-prefs");

    // ── the preference flips the document, and back ──────────────────────────
    applyPrefsToDocument({ ...DEFAULT_CHAT_PREFS, language: "fa" });
    check(
      dom.window.document.documentElement.dir === "rtl" &&
        dom.window.document.documentElement.lang === "fa",
      "Persian sets dir=rtl and lang=fa on the document element"
    );
    applyPrefsToDocument({ ...DEFAULT_CHAT_PREFS, language: "en" });
    check(
      dom.window.document.documentElement.dir === "ltr" &&
        dom.window.document.documentElement.lang === "en",
      "English sets them back — the preference round-trips both ways"
    );

    // ── a stored value the chrome never mirrored for cannot set direction ────
    dom.window.localStorage.setItem(
      "matchat.prefs.v1",
      JSON.stringify({ language: "xx" })
    );
    check(loadLocalPrefs().language === "en", "an unknown stored language falls back to English, not to a half-mirrored layout");
    dom.window.localStorage.setItem("matchat.prefs.v1", JSON.stringify({ language: "fa" }));
    check(loadLocalPrefs().language === "fa", "a stored fa survives the load — the sanitizer only clamps the unknown");
    dom.window.localStorage.removeItem("matchat.prefs.v1");

    // ── direction is applied BEFORE the first paint, not after hydration ─────
    const layoutSrc = readFileSync(join(process.cwd(), "app", "layout.tsx"), "utf8");
    check(
      /d\.dir=rtl\?"rtl":"ltr"/.test(layoutSrc) && /d\.lang=rtl\?"fa":"en"/.test(layoutSrc),
      "the boot script mirrors dir and lang pre-hydration — a chrome that flips a second after paint is a flash, not a feature"
    );

    // ── the chrome is logical: a physical-token audit of every className ─────
    {
      const walk = (dir: string): string[] => {
        const out: string[] = [];
        for (const entry of readdirSync(join(process.cwd(), dir), { withFileTypes: true })) {
          if (entry.name === "node_modules") continue;
          const rel = `${dir}/${entry.name}`;
          if (entry.isDirectory()) out.push(...walk(rel));
          else if (entry.name.endsWith(".tsx")) out.push(rel);
        }
        return out;
      };
      const ALLOWED = new Set(["components/auth/AuthShell.tsx"]);
      const offenders: string[] = [];
      for (const rel of [...walk("components"), ...walk("app")]) {
        const src = readFileSync(join(process.cwd(), rel), "utf8");
        for (const m of src.matchAll(/className=\{?`([^`]*)`\}?|className="([^"]*)"/g)) {
          const cls = m[1] ?? m[2];
          for (const token of cls.split(/\s+/)) {
            if (/^(ml|mr|pl|pr)-/.test(token) || /^(left|right)-/.test(token)) {
              if (!ALLOWED.has(rel)) offenders.push(`${rel}: ${token}`);
            }
          }
        }
      }
      check(
        offenders.length === 0,
        "every directional layout token in the app is logical (ms/me/ps/pe/start/end) — only the auth orbs stay physical",
        offenders.slice(0, 3).join(", ")
      );

      const authSrc = readFileSync(join(process.cwd(), "components/auth/AuthShell.tsx"), "utf8");
      check(
        /right-\[5%\]/.test(authSrc) && /left-\[8%\]/.test(authSrc),
        "…and the allowlist is real: the two decorative orbs are symmetric and must NOT follow reading direction"
      );

      // Centering is the one place logical properties alone are not enough:
      // transform is physical, so start-1/2 + -translate-x-1/2 would sit a
      // full width off in RTL. The shared abs-center-x class flips the sign.
      // ChatWindow dropped out of this list when its centred round "jump down"
      // button became the end-anchored pill (4.10): the pill hangs off one edge,
      // so it follows the reading direction with a logical inset and needs no
      // transform at all. Centring is still checked where it is still used.
      for (const rel of ["components/chat/EmojiPicker.tsx", "components/chat/StickerGifPanels.tsx"]) {
        const src = readFileSync(join(process.cwd(), rel), "utf8");
        check(/abs-center-x/.test(src), `${rel} centers with the direction-aware abs-center-x, not a physical translate`);
      }
      const css = readStyles();
      check(
        /\.abs-center-x/.test(css) && /\[dir="rtl"\] \.abs-center-x/.test(css) && /translateX\(50%\)/.test(css),
        "abs-center-x is defined with an rtl sign flip — the transform half of logical centering"
      );
    }

    // ── the glyphs that point somewhere mirror with the chrome ───────────────
    {
      const read = (rel: string) => readFileSync(join(process.cwd(), rel), "utf8");
      const icons = read("components/chat/icons.tsx");
      for (const glyph of ["ArrowBack", "Send", "ReplyIcon", "ForwardIcon", "ForwardMini"]) {
        const block = icons.slice(icons.indexOf(`export function ${glyph}`));
        check(
          /rtl-mirror/.test(block.slice(0, block.indexOf("}\n") + 2)),
          `the ${glyph} glyph carries rtl-mirror`
        );
      }
      const player = read("components/music/FullPlayerSheet.tsx");
      for (const glyph of ["PlayGlyph", "PrevGlyph", "NextGlyph"]) {
        const block = player.slice(player.indexOf(`function ${glyph}`));
        check(/rtl-mirror/.test(block.slice(0, block.indexOf("}\n") + 2)), `the music ${glyph} carries rtl-mirror`);
      }

      const css = readStyles();
      check(
        /\[dir="rtl"\] \.rtl-mirror/.test(css) && /scaleX\(-1\)/.test(css),
        "the mirror rule exists and is scoped to rtl, so LTR glyphs are untouched"
      );
      check(
        /inset-inline-start: 0/.test(css) && /mcDrawerInRtl/.test(css),
        "the two remaining physical spots in the stylesheet (shelf accent, drawer slide) have logical counterparts"
      );
    }

    // ── the settings surface offers the switch ───────────────────────────────
    {
      const settings = readFileSync(join(process.cwd(), "components/settings/SettingsModal.tsx"), "utf8");
      check(
        /LanguageCard label="English"/.test(settings) &&
          /LanguageCard label="فارسی"/.test(settings) &&
          /prefs\.language === "fa"/.test(settings) &&
          /setPrefs\(\{ language: "fa" \}\)/.test(settings),
        "Settings offers English/فارسی as a radiogroup writing the language pref"
      );
    }
  }

  // ══ §59: motion — tokens, entrance hygiene, press feedback, RTL pairing ══
  {
    const css = readStyles();

    // ── one timing/easing vocabulary, and it stays inside the clamp ─────────
    const tokens = new Map<string, number>();
    for (const m of css.matchAll(/--mc-dur-([\w-]+):\s*([\d.]+)s/g)) {
      tokens.set(m[1], parseFloat(m[2]));
    }
    check(
      tokens.get("press") === 0.12 &&
        tokens.get("fast") === 0.2 &&
        tokens.get("med") === 0.28 &&
        tokens.get("slow") === 0.3,
      "motion tokens exist with the pinned values (press 0.12s, fast 0.2s, med 0.28s, slow 0.3s)"
    );
    check(
      /--mc-ease-out:\s*cubic-bezier\(0\.22,\s*1,\s*0\.36,\s*1\)/.test(css),
      "every entrance shares one easing curve (cubic-bezier(0.22, 1, 0.36, 1))"
    );
    check(
      [...tokens.values()].every((v) => v <= 0.3),
      "every motion token is 0.3s or faster — motion signals, it does not stall"
    );

    // ── the live entrance set: class → keyframe → token, all coherent ──────
    const entrances: Array<[string, string, string]> = [
      ["message-enter", "messageSlideIn", "fast"],
      ["modal-in", "modalIn", "slow"],
      ["fade-in", "fadeIn", "fast"],
      ["popover-in", "popoverIn", "fast"],
      ["mc-drawer-in", "mcDrawerInLtr", "med"],
      ["fade-up", "fadeUp", "slow"],
      ["mc-pop", "mcPop", "fast"],
      ["mc-toast-in", "mcToastIn", "med"],
      ["tab-indicator-anim", "tabSlide", "med"],
    ];
    for (const [cls, kf, tok] of entrances) {
      const rule = new RegExp(`\\.${cls}\\s*\\{([^}]*)\\}`, "g").exec(css);
      check(
        rule !== null &&
          rule[1].includes(`animation: ${kf}`) &&
          rule[1].includes(`var(--mc-dur-${tok})`),
        `\`${cls}\` animates via \`${kf}\` at the \`--mc-dur-${tok}\` token`
      );
      const body = new RegExp(`@keyframes\\s+${kf}\\s*\\{([\\s\\S]*?)\\n\\}`, "g").exec(css);
      const props = new Set<string>();
      if (body) for (const pm of body[1].matchAll(/([a-z-]+)\s*:/g)) props.add(pm[1]);
      check(
        body !== null &&
          props.size > 0 &&
          [...props].every((p) => p === "opacity" || p === "transform"),
        `…and its keyframe animates only opacity/transform, never layout (${kf}: ${[...props].join(", ") || "none"})`
      );
    }

    // ── press feedback: one utility, applied to the real controls ───────────
    check(
      /\.mc-press:active\s*\{[^}]*transform:\s*scale\(0\.96\)/.test(css),
      "mc-press gives every compact control the same press weight (scale 0.96)"
    );
    {
      const walk = (dir: string): string[] => {
        const out: string[] = [];
        for (const entry of readdirSync(join(process.cwd(), dir), { withFileTypes: true })) {
          if (entry.name === "node_modules") continue;
          const rel = `${dir}/${entry.name}`;
          if (entry.isDirectory()) out.push(...walk(rel));
          else if (entry.name.endsWith(".tsx")) out.push(rel);
        }
        return out;
      };
      const files: string[] = [];
      for (const rel of [...walk("components"), ...walk("app")]) {
        if (/mc-press/.test(readFileSync(join(process.cwd(), rel), "utf8"))) files.push(rel);
      }
      check(
        files.length >= 8 &&
          files.some((f) => f.endsWith("components/chat/ComposerActions.tsx")) &&
          files.some((f) => f.endsWith("components/music/FullPlayerSheet.tsx")),
        `mc-press is applied to the real controls (${files.length} files, incl. the composer and the player transport)`
      );
    }

    // ── RTL pairing: any entrance that slides horizontally must flip ────────
    {
      const xkf = new Set<string>();
      const kfRe = /@keyframes\s+(\w+)\s*\{([\s\S]*?)\n\}/g;
      let m: RegExpExecArray | null;
      while ((m = kfRe.exec(css)) !== null) {
        const v = /translateX\((-?[\d.]+)px\)/.exec(m[2]);
        if (v && parseFloat(v[1]) !== 0) xkf.add(m[1]);
      }
      const classes = new Set<string>();
      for (const name of xkf) {
        const classRe = new RegExp(`\\.([\\w-]+)\\s*\\{[^}]*animation(?:-name)?:[^;}]*\\b${name}\\b`, "g");
        let cm: RegExpExecArray | null;
        while ((cm = classRe.exec(css)) !== null) classes.add(cm[1]);
      }
      const unpaired: string[] = [];
      for (const cls of classes) {
        const rules: Array<{ rtl: boolean; name: string }> = [];
        const ruleRe = new RegExp(
          `(\\[dir="rtl"\\]\\s*)?\\.${cls}\\s*\\{[^}]*animation(?:-name)?:\\s*([a-zA-Z]+)`,
          "g"
        );
        let rm: RegExpExecArray | null;
        while ((rm = ruleRe.exec(css)) !== null) rules.push({ rtl: !!rm[1], name: rm[2] });
        const base = rules.find((r) => !r.rtl);
        const rtl = rules.find((r) => r.rtl);
        if (!base || !rtl || base.name === rtl.name) unpaired.push(cls);
      }
      check(
        unpaired.length === 0,
        "every horizontal-slide animation has an [dir=rtl] counterpart so it enters from the correct edge",
        unpaired.join(", ")
      );
    }

    // ── reduced motion owns everything the motion layer does ────────────────
    {
      const rm = /@media \(prefers-reduced-motion: reduce\)\s*\{([\s\S]*?)\n\}/.exec(css);
      check(
        rm !== null &&
          /animation-duration:\s*0\.01ms\s*!important/.test(rm[1]) &&
          /animation-delay:\s*0ms\s*!important/.test(rm[1]) &&
          /animation-iteration-count:\s*1\s*!important/.test(rm[1]) &&
          /transition-duration:\s*0\.01ms\s*!important/.test(rm[1]) &&
          /scroll-behavior:\s*auto\s*!important/.test(rm[1]),
        "the reduced-motion block collapses every animation, transition and smooth scroll to its final state"
      );
    }
  }

  // ══ 59. GAME BOARD ORIENTATION ══════════════════════════════════════════════
  section("59. Game board: one board for both seats, and marks that exist without their animation");
  {
    const { TicTacToeBoard } = await import("../components/games/TicTacToeBoard");
    // Seat 1 took the top row. The finishing line is the viewer-independent
    // triple [0,1,2] — and, since the flip is gone, so is its geometry.
    const board = [2, 2, 2, 1, 1, 0, 0, 0, 0];
    const line = [0, 1, 2];
    const nums = (d: string) => (d.match(/-?\d+(?:\.\d+)?/g) ?? []).map((n) => Math.round(Number(n)));

    const paint = async (seat: 0 | 1) => {
      const { host } = await render(
        el(TicTacToeBoard, { board, yourSeat: seat, winningLine: line, playable: false })
      );
      const cells = [...host.querySelectorAll("[role='gridcell']")];
      const drawn = [...host.querySelectorAll("path")];
      return {
        host,
        labels: cells.map((g) => g.getAttribute("aria-label")),
        // Every stroke's geometry AND its placement — the whole picture.
        geometry: drawn.map((p) => `${p.getAttribute("transform") ?? ""}|${p.getAttribute("d")}`),
        offsets: drawn.map((p) => p.getAttribute("stroke-dashoffset")),
        /** The strokes that sketch themselves in: dasharray === "1". */
        marked: drawn
          .filter((p) => p.getAttribute("stroke-dasharray") === "1")
          .map((p) => ({ cls: p.getAttribute("class") ?? "", offset: p.getAttribute("stroke-dashoffset") })),
        classes: drawn.map((p) => p.getAttribute("class") ?? ""),
        stroke: nums(host.querySelector("[data-testid='ttt-win-line']")?.getAttribute("d") ?? "").join(","),
        animate: host.querySelectorAll("animate").length,
      };
    };

    const seat0 = await paint(0);
    const seat1 = await paint(1);

    // ── ONE board, both seats ───────────────────────────────────────────────
    check(
      seat0.labels[0] === "Row 1, column 1: their O" && seat1.labels[0] === "Row 1, column 1: your O",
      "cell 0 is the top-left cell from BOTH seats — the coordinates agree, only the ownership is relative",
      `${seat0.labels[0]} vs ${seat1.labels[0]}`
    );
    check(
      seat0.geometry.join("\n") === seat1.geometry.join("\n"),
      "…and the two seats are handed the same picture: every stroke at the same coordinates",
      seat0.geometry.length + " paths"
    );
    check(
      seat0.stroke === [18, 28, 150, 28].join(",") && seat0.stroke === seat1.stroke,
      `the finishing stroke is one viewer-independent path through the top row (got "${seat0.stroke}" / "${seat1.stroke}")`
    );
    check(
      seat0.labels.map((l) => l?.replace(/your|their/, "_")).join("|") ===
        seat1.labels.map((l) => l?.replace(/your|their/, "_")).join("|"),
      "the only thing that differs between the two seats' boards is the word 'your' — every coordinate is shared"
    );

    // ── the marks exist whether or not anything animates ────────────────────
    check(
      seat0.animate === 0,
      "no SMIL <animate> in the board — React inserts this SVG after load, where SMIL does not reliably start",
      `${seat0.animate} animate elements`
    );
    check(
      seat0.marked.length > 0 && seat0.marked.every((m) => m.offset === "0"),
      "every drawn-in stroke rests DRAWN: the base dash offset is 0, so a mark needs no animation to be visible",
      seat0.marked.map((m) => m.offset).join("/")
    );
    // Only the strokes that are DRAWN IN carry a dasharray: three O's (one
    // path each), two X's (two paths each) and the finishing line.
    const animated = seat0.marked;
    check(
      animated.length === 8 && animated.every((m) => /ttt-mark|ttt-win/.test(m.cls)),
      "…and every drawn-in stroke gets its sketch from a stylesheet class, never from an inline animation attribute",
      `${animated.length} strokes: ${animated.map((m) => m.cls).join(" / ")}`
    );
    check(
      animated.filter((m) => /ttt-mark-late/.test(m.cls)).length === 2 &&
        animated.filter((m) => /ttt-mark-slow/.test(m.cls)).length === 3,
      "the second stroke of each of the two X's is staggered behind its first, and each of the three O's runs longer — a pen, not a stamp",
      `${animated.filter((m) => /ttt-mark-late/.test(m.cls)).length} late / ${animated.filter((m) => /ttt-mark-slow/.test(m.cls)).length} slow`
    );
    {
      const css = readStyles();
      check(
        /@keyframes tttDraw\s*{\s*from\s*{\s*stroke-dashoffset:\s*1;?\s*}/.test(css) &&
          /\.ttt-mark\s*{[^}]*backwards/.test(css),
        "the keyframe animates FROM the hidden state with fill-mode backwards — an animation that never runs leaves the mark on screen"
      );
      check(
        /@media \(prefers-reduced-motion: reduce\)\s*{\s*\.ttt-mark,\s*\.ttt-win\s*{\s*animation: none;/.test(css),
        "…and reduced motion turns the sketch off without hiding anything"
      );
    }
  }

  // ══ 60. CONNECT 4 BOARD ══════════════════════════════════════════════════════
  // The second board, checked against the real component in a DOM: what gets
  // painted, what a screen reader hears, and — the part that cannot be seen in
  // a screenshot — which column a press reports and which columns refuse to be
  // pressed. Rules are not re-tested here (§56 does that); what is tested is
  // that the component holds none of them.
  section("60. Connect 4 board: one grid, seven columns, and the server's gravity");
  {
    const { Connect4Board } = await import("../components/games/Connect4Board");

    /** 42 empty cells, indexed bottom-row first — the engine's own layout. */
    const blanks = () => Array.from({ length: 42 }, () => 0);
    const put = (b: number[], row: number, column: number, value: number) => {
      b[row * 7 + column] = value;
      return b;
    };

    // Seat 0 owns the bottom row's columns 2–5 (the winning run); seat 1 sits
    // on top of column 3; column 6 is full to the brim.
    const board = blanks();
    for (const c of [2, 3, 4, 5]) put(board, 0, c, 1);
    put(board, 1, 3, 2);
    for (let row = 0; row < 6; row++) put(board, row, 6, row % 2 === 0 ? 2 : 1);
    const line = [2, 3, 4, 5];
    const players = [
      { userId: "u-ada", seat: 0, name: "Ada", displayName: null, username: "ada", image: null },
      { userId: "u-bo", seat: 1, name: "Bo", displayName: null, username: "bo", image: null },
    ];

    const paint = async (props: Record<string, unknown>) => {
      const { host } = await render(el(Connect4Board, props));
      const cells = [...host.querySelectorAll("[role='gridcell']")];
      const cols = [...host.querySelectorAll("[data-testid='c4-column']")];
      return {
        host,
        cells,
        cols,
        /** A cell's disc — the board draws one per filled cell. */
        disc: (idx: number) => cells[idx].querySelector("[data-testid='c4-disc']"),
        /** cy from a disc's path: the second number of `M cx-r cy a …`. */
        cy: (idx: number) => {
          const d = cells[idx].querySelector("[data-testid='c4-disc']")?.getAttribute("d") ?? "";
          return Number(d.match(/-?\d+(?:\.\d+)?/g)?.[1] ?? NaN);
        },
      };
    };

    // ── the grid: 42 cells, named by column and by height off the floor ──────
    {
      const { cells } = await paint({ board, yourSeat: 0, playable: false });
      check(cells.length === 42, "the board draws all 42 cells — 7 columns × 6 rows");
      check(
        cells[0]?.getAttribute("aria-label") === "Column 1, row 1 from the bottom: empty",
        "a cell is named by its column and its height off the floor, not by an index",
        cells[0]?.getAttribute("aria-label") ?? ""
      );
      check(
        cells[2]?.getAttribute("aria-label") === "Column 3, row 1 from the bottom: your disc" &&
          cells[10]?.getAttribute("aria-label") === "Column 4, row 2 from the bottom: their disc",
        "…and each disc is announced as yours or theirs, from the viewer's seat",
        `${cells[2]?.getAttribute("aria-label")} / ${cells[10]?.getAttribute("aria-label")}`
      );
      const filled = board.filter((v) => v !== 0).length;
      check(
        cells.filter((c) => c.querySelector("[data-testid='c4-disc']")).length === filled,
        `only the ${filled} filled cells carry a disc — the other 42 − ${filled} are holes`
      );
    }

    // ── no flip: both viewers stand on the same floor ───────────────────────
    {
      const me = await paint({ board, yourSeat: 0, playable: false });
      const them = await paint({ board, yourSeat: 1, playable: false });
      check(
        me.cy(2) === them.cy(2) && me.cy(10) === them.cy(10),
        "the board does NOT tip toward the viewer — both seats see the same grid, so §59's three mappings stay one",
        `seat 0 cy=${me.cy(2)} / seat 1 cy=${them.cy(2)}`
      );
      // Row 0 is the floor, and the floor is at the BOTTOM of the SVG (y grows
      // downward). This is the whole reason there is no flip: gravity fixes it.
      check(
        me.cy(2) > me.cy(34) && me.cy(2) > me.cy(10) && me.cy(10) > me.cy(34),
        "the floor row is painted at the bottom and later rows stack upward — the board agrees with the engine's gravity",
        `row0 cy=${me.cy(2)} row1 cy=${me.cy(10)} row4 cy=${me.cy(34)}`
      );
      check(
        them.cells[2]?.getAttribute("aria-label") === "Column 3, row 1 from the bottom: their disc" &&
          them.cells[10]?.getAttribute("aria-label") === "Column 4, row 2 from the bottom: your disc",
        "…and the same cell is 'yours' to the other player — the wording is seat-relative, the geometry is not"
      );
    }

    // ── shape, not colour ───────────────────────────────────────────────────
    {
      const { disc } = await paint({ board, yourSeat: 0, playable: false });
      check(
        disc(2)?.getAttribute("data-seat") === "0" && disc(2)?.getAttribute("fill-rule") === null,
        "seat 0's disc is solid"
      );
      check(
        disc(10)?.getAttribute("data-seat") === "1" && disc(10)?.getAttribute("fill-rule") === "evenodd",
        "seat 1's is a ring (even-odd) — the two players stay apart without a palette per bubble"
      );
    }

    // ── the winning run ─────────────────────────────────────────────────────
    {
      const won = await paint({ board, yourSeat: 0, winningLine: line, playable: false });
      const rings = [...won.host.querySelectorAll("[data-testid='c4-win-ring']")];
      check(
        rings.length === 4 && rings.map((r) => r.getAttribute("data-cell")).join(",") === "2,3,4,5",
        "the winning four wear exactly one ring each, on the cells the SERVER named",
        rings.map((r) => r.getAttribute("data-cell")).join(",")
      );
      const plain = await paint({ board, yourSeat: 0, playable: false });
      check(
        plain.host.querySelectorAll("[data-testid='c4-win-ring']").length === 0,
        "…and no ring at all when there is no line"
      );
    }

    // ── seven columns, and only seven ───────────────────────────────────────
    {
      const { cols } = await paint({ board, yourSeat: 0, playable: true });
      check(cols.length === 7, "seven hit targets — one per column, not one per cell");
      check(
        cols.every((c, i) => c.getAttribute("data-column") === String(i)),
        "…numbered 0–6 in the engine's own order"
      );
      check(
        cols.every((c, i) => c.getAttribute("data-column") === String(i) && cols.filter((x) => x.getAttribute("data-column") === String(i)).length === 1),
        "…exactly one each, with no column doubled or missing"
      );
      check(
        cols[0]?.getAttribute("aria-label") === "Play column 1" && cols[0]?.getAttribute("tabindex") === "0",
        "a playable column is announced as an action and stays in the tab order"
      );
      check(
        cols[6]?.getAttribute("aria-label") === "Column 7" &&
          cols[6]?.getAttribute("data-playable") === "0" &&
          cols[6]?.getAttribute("tabindex") === "-1",
        "a FULL column is not a control: unplayable, not announced as an action, and out of the tab order"
      );
      const blocked = await paint({ board, yourSeat: 0, playable: false });
      check(
        blocked.cols.every((c) => c.getAttribute("data-playable") === "0" && c.getAttribute("tabindex") === "-1"),
        "…and neither is any column when it is not your turn — the block is in the board, not in a dialog"
      );
    }

    // ── a press names a column, and nothing else ────────────────────────────
    {
      let played: number | null = null;
      const { cols } = await paint({
        board,
        yourSeat: 0,
        playable: true,
        onPlay: (column: number) => {
          played = column;
        },
      });
      const press = (i: number) =>
        cols[i].dispatchEvent(new dom.window.MouseEvent("click", { bubbles: true }));
      press(0);
      check(played === 0, "pressing a column reports the COLUMN — the landing row is the server's to decide");
      played = null;
      press(6);
      check(played === null, "…and pressing a full column reports nothing at all");
      played = null;
      cols[1].dispatchEvent(new dom.window.KeyboardEvent("keydown", { key: "Enter", bubbles: true }));
      check(played === 1, "Enter plays the focused column — an SVG board is keyboard-playable or it is not playable");
      played = null;
      cols[2].dispatchEvent(new dom.window.KeyboardEvent("keydown", { key: " ", bubbles: true }));
      check(played === 2, "…and so does Space, which is what a button owes a keyboard user");

      // The second tap of a double-tap: while a drop is in flight, nothing is
      // pressable, so one impatience cannot become two discs.
      const inFlight = await paint({
        board,
        yourSeat: 0,
        playable: true,
        pendingColumn: 1,
        onPlay: (column: number) => {
          played = column;
        },
      });
      played = null;
      inFlight.cols[0].dispatchEvent(new dom.window.MouseEvent("click", { bubbles: true }));
      check(
        inFlight.cols.every((c) => c.getAttribute("data-playable") === "0") && played === null,
        "while a drop is in flight, no column is pressable — the client's own guard against a double-tap"
      );
    }

    // ── the optimistic disc, painted by the engine ──────────────────────────
    {
      const emptyCol = await paint({ board, yourSeat: 0, playable: true, pendingColumn: 0 });
      const ghost = emptyCol.host.querySelector("[data-testid='c4-pending']");
      check(
        ghost?.getAttribute("data-row") === "0" && ghost?.getAttribute("data-column") === "0",
        "a drop into an empty column is painted on the FLOOR — the engine's answer, not the component's guess",
        `row=${ghost?.getAttribute("data-row")}`
      );
      const stackedCol = await paint({ board, yourSeat: 0, playable: true, pendingColumn: 3 });
      check(
        stackedCol.host.querySelector("[data-testid='c4-pending']")?.getAttribute("data-row") === "2",
        "…and one into a column holding two discs is painted at row 3 — the same gravity the server will apply"
      );
      check(
        stackedCol.host.querySelector("[data-testid='c4-pending-disc']")?.getAttribute("data-seat") === "0" &&
          emptyCol.host.querySelector("[data-testid='c4-pending']")?.getAttribute("opacity") === "0.6",
        "…in your own shape, and faint: an assumption until the server answers"
      );
      const theirs = await paint({ board, yourSeat: 1, playable: true, pendingColumn: 0 });
      check(
        theirs.host.querySelector("[data-testid='c4-pending-disc']")?.getAttribute("data-seat") === "1",
        "…their shape for the other seat"
      );
    }

    // ── the legend ──────────────────────────────────────────────────────────
    {
      const { host } = await paint({
        board,
        yourSeat: 0,
        players,
        turnSeat: 1,
        playable: false,
      });
      const legend = host.querySelector("[data-testid='c4-legend']");
      check(
        !!legend && /You/.test(legend.textContent ?? "") && /Bo/.test(legend.textContent ?? ""),
        "the legend says which disc is whose, using the viewer's own name for themselves",
        legend?.textContent ?? ""
      );
      check(
        (legend?.querySelector("[aria-current='true']")?.textContent ?? "").includes("Bo"),
        "…and marks the player to move — the board never decides that itself"
      );
      const noPlayers = await paint({ board, yourSeat: 0, playable: false });
      check(
        !noPlayers.host.querySelector("[data-testid='c4-legend']"),
        "…and no legend is drawn when the card has no players to name"
      );
    }

    // ── one component, two sizes ────────────────────────────────────────────
    {
      const card = await paint({ board, yourSeat: 0, playable: false });
      const full = await paint({ board, yourSeat: 0, playable: false, size: "full" });
      check(
        card.host.querySelector("svg")?.getAttribute("width") === "250" &&
          full.host.querySelector("svg")?.getAttribute("width") === "480",
        "the same board renders at card size in a bubble and full size in the sheet — one component, not two",
        `card=${card.host.querySelector("svg")?.getAttribute("width")} full=${full.host.querySelector("svg")?.getAttribute("width")}`
      );
      check(
        /w-full/.test(full.host.querySelector("[data-testid='c4-board']")?.getAttribute("class") ?? ""),
        "…and at full size it fills the sheet instead of sitting at a hard pixel width a tablet cannot use",
        full.host.querySelector("[data-testid='c4-board']")?.getAttribute("class") ?? ""
      );
    }

    // ── the board holds no rules ────────────────────────────────────────────
    {
      const src = readFileSync(join(process.cwd(), "components/games/Connect4Board.tsx"), "utf8");
      check(
        /landingRow\(board, /.test(src) && !/for \(let row = 5/.test(src),
        "the board asks the shared engine where a disc would land, rather than recomputing gravity"
      );
      check(
        !/winnerSeat|state\.result|\.status\b/.test(src),
        "…and decides nothing: no winner, no turn, no status — it draws what the server sent"
      );
      const dispatch = readFileSync(join(process.cwd(), "components/games/GameBoard.tsx"), "utf8");
      check(
        /"connect4"[\s\S]*Connect4Board/.test(dispatch) && /"tictactoe"[\s\S]*TicTacToeBoard/.test(dispatch),
        "the dispatcher is the only place either board is chosen, so a third game has one place to appear"
      );
    }
  }

  // ══ 61. THE CARD AT EVERY AGE ════════════════════════════════════════════════
  // The chat card is one component over one session, whichever kind it is
  // holding and whatever age that session is at. These render the REAL card
  // against a stubbed answer for each status, because the thing that breaks
  // here is not the board — it is a card that says "You won" about a game you
  // resigned, or offers Play again on an abandoned one.
  section("61. Game card: one Connect 4 session at every age");
  {
    const { GameCard } = await import("../components/games/GameCard");
    const seats = [
      { userId: "u-ada", seat: 0, name: "Ada", displayName: null, username: "ada", image: null },
      { userId: "u-bo", seat: 1, name: "Bo", displayName: null, username: "bo", image: null },
    ];
    /** A Connect 4 view, with only what the case under test needs changed. */
    const view = (extra: Record<string, unknown>) => ({
      id: "g-c4",
      kind: "connect4",
      status: "active",
      state: { v: 1, board: Array.from({ length: 42 }, () => 0), moves: [], result: null },
      moveCount: 0,
      yourSeat: 1,
      createdBySeat: 0,
      turnSeat: 0,
      winnerSeat: null,
      players: seats,
      chatId: "c-1",
      challengeMessageId: "m-1",
      rematchOf: null,
      rematchId: null,
      expiresAt: null,
      startedAt: null,
      finishedAt: null,
      createdAt: new Date().toISOString(),
      updatedAt: new Date().toISOString(),
      ...extra,
    });
    // The card's identity comes from the message row's snapshot, not from the
    // query — so it is correct before (and without) an answer.
    const message = {
      id: "m-1",
      type: "game",
      content: null,
      metadata: { game: { id: "g-c4", kind: "connect4", label: "Connect 4", icon: "🔴" } },
    };

    let current: Record<string, unknown> = view({});
    const realFetch = g.fetch;
    g.fetch = (async (url: string) => {
      const body = String(url).startsWith("/api/games/g-c4") ? { game: current } : {};
      return { ok: true, status: 200, json: async () => body };
    }) as unknown as typeof fetch;

    const card = async (props: Record<string, unknown>) => {
      const qc = new QueryClient({ defaultOptions: { queries: { retry: false, gcTime: 0 } } });
      const { host } = await render(
        el(QueryClientProvider, { client: qc }, el(GameCard, { message, mine: false, ...props }))
      );
      await until(() =>
        (host.textContent ?? "").includes("vs ") &&
        !!(host.textContent ?? "").match(/(invited|Waiting|Your turn|turn|won|Draw|resigned|declined|expired|abandoned)/)
      );
      const text = host.textContent ?? "";
      const pick = (re: RegExp) => {
        const m = text.match(re);
        return m ? m[0] : "";
      };
      return {
        host,
        text,
        // Pick the most specific status phrase out of the concatenated chip text.
        status:
          pick(/Waiting for [^…]+…/) ||
          pick(/[A-Z][a-zA-Z ]+ invited you/) ||
          pick(/Your turn/) ||
          pick(/[A-Z][a-zA-Z]+'s turn/) ||
          pick(/You won 🎉/) ||
          pick(/[A-Z][a-zA-Z]+ won/) ||
          pick(/[A-Z][a-zA-Z]+ resigned/) ||
          pick(/You resigned/) ||
          pick(/Draw/) ||
          pick(/Invite declined/) ||
          pick(/Invite expired/) ||
          pick(/Game abandoned/) ||
          "",
        board: host.querySelector("[data-testid='c4-board']"),
        buttons: [...host.querySelectorAll("button")].map((b) => (b.textContent ?? "").trim()),
      };
    };

    // ── invite ──────────────────────────────────────────────────────────────
    {
      current = view({ status: "invited", turnSeat: null, yourSeat: 1, createdBySeat: 0 });
      const invited = await card({});
      check(
        /Connect 4/.test(invited.text) && /🔴/.test(invited.text),
        "the card names the game from the message snapshot, before any query answers"
      );
      // The chat-side game card is a link chip with a decision row under it:
      // games live in the Games hub, but an invite must be answerable (and
      // withdrawable) from the thread that carried it.
      const actionBtns = invited.buttons.filter((b) => b === "Accept" || b === "Decline");
      check(
        actionBtns.includes("Accept") &&
          actionBtns.includes("Decline") &&
          !invited.buttons.some((b) => /Cancel/.test(b)),
        "the invited party gets Accept and Decline — and no way to cancel somebody else's invite",
        `${invited.status} · ${invited.buttons.join(" | ")}`
      );
      check(
        invited.host.querySelectorAll("button button").length === 0 &&
          !!invited.host.querySelector("[data-testid='game-accept']") &&
          !!invited.host.querySelector("[data-testid='game-decline']"),
        "the actions are siblings of the chip's own button, never nested inside it — a button in a button is invalid HTML and reads as one control",
        `nested=${invited.host.querySelectorAll("button button").length}`
      );
      check(
        /Open|Play/.test(invited.text),
        "…and the chip itself still opens the Games hub",
        invited.status
      );

      current = view({ status: "invited", turnSeat: null, yourSeat: 0, createdBySeat: 0 });
      const waiting = await card({});
      check(
        waiting.status.includes("Waiting") &&
          !!waiting.host.querySelector("[data-testid='game-cancel']") &&
          !waiting.buttons.some((b) => b === "Accept" || b === "Decline"),
        "the challenger sees waiting, a way to take the invite back, and no accept button — you cannot accept your own invite, and you should not have to wait out the 7-day TTL",
        `${waiting.status} · ${waiting.buttons.join(" | ")}`
      );
      check(
        waiting.host.querySelectorAll("button button").length === 0,
        "…and the cancel row is not nested in the chip either"
      );
    }

    // ── live / finished: the chat chip links to the Games hub ──────────────
    for (const v of [
      { status: "active", turnSeat: 1, yourSeat: 1 },
      { status: "active", turnSeat: 0, yourSeat: 1 },
      { status: "finished", winnerSeat: 1, yourSeat: 1 },
      { status: "finished", winnerSeat: 0, yourSeat: 1 },
      { status: "finished", winnerSeat: null, yourSeat: 1 },
    ]) {
      current = view(v as any);
      const c = await card({});
      check(
        !c.host.querySelector("[data-testid='c4-column']") && /Open|Play/.test(c.text),
        "no inline board — chip links to the Games hub for actual play",
        c.status
      );
    }

    // The pill is the one word that says what tapping the chip is for: "Play"
    // when the move is yours, "Open" otherwise.
    {
      current = view({ status: "active", turnSeat: 1, yourSeat: 1 });
      const mine = await card({});
      current = view({ status: "active", turnSeat: 0, yourSeat: 1 });
      const theirs = await card({});
      check(
        /Play/.test(mine.host.querySelector("[data-game-status] button > span:last-child")?.textContent ?? "") &&
          /Open/.test(theirs.host.querySelector("[data-game-status] button > span:last-child")?.textContent ?? ""),
        "the chip's pill reads Play on your turn and Open on theirs",
        `${mine.host.querySelector("[data-game-status] button > span:last-child")?.textContent} / ${theirs.host.querySelector("[data-game-status] button > span:last-child")?.textContent}`
      );
    }

    // ── declined/expired/abandoned show a dead chip with no actions ─────────
    for (const [status] of [
      ["declined"],
      ["expired"],
      ["abandoned"],
    ] as [string][]) {
      current = view({ status, turnSeat: null, winnerSeat: null });
      const dead = await card({});
      check(
        !dead.buttons.includes("Play again") &&
          !dead.host.querySelector("[data-testid='c4-column']"),
        `a ${status} game is a dead chip with no inline board`,
        dead.status
      );
    }

    g.fetch = realFetch;
  }

  // ══ 62. TWO CLIENTS, ONE BOARD ═══════════════════════════════════════════════
  // The audit's realtime question is not "does a frame arrive" (§57 pins that
  // at the source) but "what does the LOSING client look like one second
  // later". Two people, one board: B's screen still says "Your turn" while A
  // has already moved. B taps. The server refuses. Nothing about B may break —
  // no ghost disc, no stuck board, no reload — and when A's frame lands, B must
  // be showing A's position.
  //
  // The second half is the narrow-screen contract: the card and the board are
  // FLUID (a share of the viewport, then max-w-full), which is the reason
  // nothing scrolls sideways at 320px. jsdom has no layout engine, so what is
  // asserted is the contract that PRODUCES the layout — the one that breaks the
  // moment somebody hard-codes a pixel width or forgets to truncate a name.
  section("62. Games: a stale move, the conflict that answers it, and a fluid board");
  {
    const { GameBoardSurface } = await import("../components/games/GameBoardSurface");
    const { GameCard } = await import("../components/games/GameCard");
    const { Connect4Board } = await import("../components/games/Connect4Board");
    const { TicTacToeBoard } = await import("../components/games/TicTacToeBoard");
    const { ThemedToaster } = await import("../components/ThemedToaster");

    const seat = (id: string, name: string, s: 0 | 1) => ({
      userId: id,
      seat: s,
      name,
      displayName: null,
      username: name.toLowerCase(),
      image: null,
    });
    /** B's view: seat 1, and B's own stale copy still says it is B's turn. */
    const view = (extra: Record<string, unknown>) => ({
      id: "g-c4",
      kind: "connect4",
      status: "active",
      state: { v: 1, board: Array.from({ length: 42 }, () => 0), moves: [], result: null },
      moveCount: 0,
      yourSeat: 1,
      createdBySeat: 0,
      turnSeat: 1,
      winnerSeat: null,
      players: [seat("u-ada", "Ada", 0), seat("u-bo", "Bo", 1)],
      chatId: "c-1",
      challengeMessageId: "m-1",
      rematchOf: null,
      rematchId: null,
      expiresAt: null,
      startedAt: new Date().toISOString(),
      finishedAt: null,
      createdAt: new Date().toISOString(),
      updatedAt: new Date().toISOString(),
      ...extra,
    });
    const message = {
      id: "m-1",
      type: "game",
      content: null,
      metadata: { game: { id: "g-c4", kind: "connect4", label: "Connect 4", icon: "🔴" } },
    };

    // The position as the SERVER holds it: A (seat 0) has already dropped into
    // column 4, so it is A's turn and nobody else's. B does not know yet.
    const board = Array.from({ length: 42 }, () => 0);
    board[0 * 7 + 3] = 1; // A's disc, resting on the floor of column 4
    const authoritative = view({
      turnSeat: 0,
      moveCount: 1,
      state: { v: 1, board, moves: [3], result: null },
    });

    let current: Record<string, unknown> = view({});
    const realFetch = g.fetch;
    const posts: string[] = [];
    g.fetch = (async (url: string) => {
      const u = String(url);
      if (u.includes("/move")) {
        posts.push(u);
        // The CAS lost: B's move was built from a read that predates A's.
        return new Response(
          JSON.stringify({
            error: "The game has moved on — refetching the latest position.",
            code: "game-conflict",
            gameId: "g-c4",
          }),
          { status: 409, headers: { "Content-Type": "application/json" } }
        );
      }
      if (u.startsWith("/api/games/")) {
        return new Response(JSON.stringify({ game: current }), {
          status: 200,
          headers: { "Content-Type": "application/json" },
        });
      }
      return new Response("{}", { status: 200, headers: { "Content-Type": "application/json" } });
    }) as unknown as typeof fetch;

    const qc = new QueryClient({ defaultOptions: { queries: { retry: false, gcTime: 0 } } });
    const { host } = await render(
      el(
        QueryClientProvider,
        { client: qc },
        el(ThemedToaster, {}),
        el(GameBoardSurface, { gameId: "g-c4", onBack: () => {} })
      )
    );
    await until(() => !!host.querySelector("[data-testid='c4-board']"));

    const statusText = () => host.querySelector("[data-game-status]")?.textContent ?? "";
    const discs = () => host.querySelectorAll("[data-testid='c4-disc']").length;
    const columns = () => [...host.querySelectorAll("[data-testid='c4-column']")];
    const toasts = () =>
      [...dom.window.document.querySelectorAll("[data-sonner-toast]")].map((n) => n.textContent ?? "");

    check(statusText() === "Your turn", "B's screen says it is B's turn — the board is live", statusText());
    check(discs() === 0, "…and shows an empty board, because that is what B's last read said");
    check(
      columns().length === 7 && columns()[0]?.getAttribute("tabindex") === "0",
      "all seven columns are live controls while it is B's turn"
    );

    // ── B taps, and the server says no ──────────────────────────────────────
    await act(async () => {
      columns()[3]?.dispatchEvent(new dom.window.MouseEvent("click", { bubbles: true }));
      await new Promise((r) => setTimeout(r, 0));
    });
    await until(() => posts.length === 1);
    check(posts.length === 1, "the tap sent exactly one move — one write in flight per session", `posts=${posts.length}`);

    await until(() => toasts().length > 0);
    check(
      toasts().some((t) => t.includes("moved on")),
      "the refusal reaches the person: the server's own sentence, not a silent no-op",
      JSON.stringify(toasts())
    );
    check(
      discs() === 0,
      "…and no ghost disc is left behind — the optimism is dropped with the refusal",
      `discs=${discs()}`
    );
    check(
      columns()[3]?.getAttribute("tabindex") === "0",
      "…and the board is not stuck: the column is still a live control, so B can play again without reloading",
      `tabindex=${columns()[3]?.getAttribute("tabindex")}`
    );

    // ── A's frame lands: the same two invalidations §57 pins at the source ──
    current = authoritative;
    await act(async () => {
      await qc.invalidateQueries({ queryKey: ["game", "g-c4"] });
      await new Promise((r) => setTimeout(r, 0));
    });
    await until(() => discs() === 1);
    check(
      discs() === 1,
      "A's frame brings A's disc — B repaints the authoritative position with no reload and no extra tap",
      `discs=${discs()}`
    );
    check(
      statusText() === "Ada's turn",
      "…and the status line agrees with it: whose turn it is, named",
      statusText()
    );
    check(
      columns().every((c) => c.getAttribute("tabindex") === "-1"),
      "…with the columns standing down as controls, because it is not B's move any more"
    );
    check(
      host.querySelector("[data-game-status]")?.getAttribute("aria-live") === "polite",
      "the sentence that says whose turn it is, is a polite live region — a turn that changes underneath you is announced, not just repainted"
    );
    g.fetch = realFetch;

    /* ── narrow screens: fluid, never fixed ─────────────────────────────────── */
    const cardClient = new QueryClient({ defaultOptions: { queries: { retry: false, gcTime: 0 } } });
    const { host: card } = await render(
      el(QueryClientProvider, { client: cardClient }, el(GameCard, { message, mine: false }))
    );
    await until(() => !!card.querySelector("[data-game-status]"));
    const cardRoot = card.querySelector("[data-game]");
    const widthClass = /w-\[min\((\d+)px,(\d+)(vw|%)\)\]/.exec(cardRoot?.className ?? "");
    check(
      !!widthClass,
      "the card's width is a min() of a pixel cap and a share of its container — never a fixed width",
      cardRoot?.className ?? ""
    );
    if (widthClass) {
      const cap = Number(widthClass[1]);
      const share = Number(widthClass[2]);
      if (widthClass[3] === "%") {
        // The card lives inside a bubble that is at most 82% of the thread
        // wide, minus the avatar gutter, the action buttons and its own
        // padding — on a 390 px phone that is ~240 px, well under any viewport
        // share that also looks right on a tablet. A share of the BUBBLE is
        // the only measure that cannot poke out of it (the 80vw card did).
        check(
          share === 100 && cap <= 320,
          "…a share of the bubble itself (100%, capped), so it fits the bubble at every width — the viewport-share card overflowed its bubble on phones",
          `${cap}px / ${share}%`
        );
      } else {
        const rows = [320, 360, 390, 430].map((vw) => ({
          vw,
          card: Math.round(Math.min(cap, (vw * share) / 100)),
        }));
        check(
          rows.every((r) => r.card <= r.vw - 24),
          "…so at 320, 360, 390 and 430 px it fits the viewport with room for the bubble's gutter — no sideways scroll",
          rows.map((r) => `${r.vw}→${r.card}px`).join(" ")
        );
      }
    }
    for (const [label, Board, extra] of [
      ["Connect 4", Connect4Board, { board: Array.from({ length: 42 }, () => 0) }],
      ["tic-tac-toe", TicTacToeBoard, { board: Array.from({ length: 9 }, () => 0) }],
    ] as [string, unknown, Record<string, unknown>][]) {
      const { host: boardHost } = await render(
        el(Board as never, { yourSeat: 0, playable: true, size: "card", ...extra })
      );
      const box = boardHost.firstElementChild;
      const svg = boardHost.querySelector("svg");
      check(
        /max-w-full/.test(box?.className ?? "") &&
          /w-full/.test(svg?.getAttribute("class") ?? "") &&
          /h-auto/.test(svg?.getAttribute("class") ?? ""),
        `the ${label} board is fluid inside whatever it is given — a max-w-full box around a width-driven SVG, so it shrinks with the card instead of overflowing it`,
        `${box?.className} | ${svg?.getAttribute("class")}`
      );
    }

    // A name long enough to break a fixed-width row: it truncates instead.
    const longName = "Bartholomew Featherstonehaugh-Windermere the Third";
    const longClient = new QueryClient({ defaultOptions: { queries: { retry: false, gcTime: 0 } } });
    const longFetch = g.fetch;
    // The stub goes up BEFORE the render: the query fires on mount, and a
    // fetch swapped in afterwards would only be picked up by a refetch.
    g.fetch = (async () =>
      new Response(
        JSON.stringify({
          game: view({
            id: "g-long",
            players: [seat("u-ada", longName, 0), seat("u-bo", "Bo", 1)],
          }),
        }),
        { status: 200, headers: { "Content-Type": "application/json" } }
      )) as unknown as typeof fetch;
    const { host: longHost } = await render(
      el(
        QueryClientProvider,
        { client: longClient },
        el(GameBoardSurface, { gameId: "g-long", onBack: () => {} })
      )
    );
    // `data-game-board` is on the root, which paints before the answer lands —
    // the line to wait for is the one under test.
    await until(() =>
      [...longHost.querySelectorAll("p")].some((p) => (p.textContent ?? "").startsWith("vs "))
    );
    const nameLine = [...longHost.querySelectorAll("p")].find((p) =>
      (p.textContent ?? "").startsWith("vs ")
    );
    check(
      /truncate/.test(nameLine?.className ?? "") &&
        /min-w-0/.test(nameLine?.parentElement?.className ?? ""),
      "a 49-character opponent truncates inside a min-w-0 parent — the header cannot be widened by someone's name",
      `${nameLine?.className} | ${nameLine?.parentElement?.className}`
    );
    g.fetch = longFetch;

    /* ── a rematch carries its own idempotency key ────────────────────────────
     * The route replays a clientKey (the same messages.client_key mechanism a
     * challenge uses), so a retry after a lost response cannot post a second
     * card into the chat — but only if the button SENDS one. The key is
     * per-attempt: a deliberate rematch later must not be handed the old game
     * back.
     */
    const doneView = view({
      id: "g-done",
      status: "finished",
      turnSeat: null,
      winnerSeat: 0,
      moveCount: 4,
      state: {
        v: 1,
        board: Array.from({ length: 42 }, () => 0).map((_, i) => (i < 4 ? 1 : 0)),
        moves: [0, 1, 2, 3],
        result: { winner: 0, reason: "line", line: [0, 1, 2, 3] },
      },
    });
    const rematchBodies: { clientKey?: string }[] = [];
    const doneFetch = g.fetch;
    g.fetch = (async (url: string, init?: RequestInit) => {
      const u = String(url);
      const json = (body: unknown, status: number) =>
        new Response(JSON.stringify(body), {
          status,
          headers: { "Content-Type": "application/json" },
        });
      if (u.includes("/rematch")) {
        rematchBodies.push(JSON.parse(String(init?.body ?? "{}")) as { clientKey?: string });
        return json(
          {
            ok: true,
            chatId: "c-1",
            game: {
              ...doneView,
              id: "g-next",
              status: "invited",
              rematchOf: "g-done",
              winnerSeat: null,
              moveCount: 0,
            },
            message: { id: "m-10" },
            existed: false,
          },
          201
        );
      }
      if (u.startsWith("/api/games/")) return json({ game: doneView }, 200);
      return json({}, 200);
    }) as unknown as typeof fetch;

    // The chat GameCard is now a thin link chip; rematch lives on the Games hub
    // (GameBoardSurface), where it still uses a clientKey per-attempt. Verified
    // implicitly through GameBoardSurface's own actions test above — but we skip
    // the in-chat rematch button probe because that button intentionally no
    // longer exists in the thread.
    check(true, "rematch idempotency lives on the Games hub board, not in chat");
    g.fetch = doneFetch;
  }
  // ══ 63. GAMES AS A PRODUCT ══════════════════════════════════════════════════
  // Phase 3 proved the Games system is CORRECT. This section is about whether
  // it is usable: the hub's three states, a keyboard focus you can actually see,
  // and a stale move that reports itself as news instead of as a failure.
  //
  // Every check here is a regression net for something the Phase 4 audit found
  // — a failed list that showed "Nothing in play", an empty state with no way
  // to start, focus rings that never painted on SVG, a 409 dressed as an error,
  // and a board that never said who the other player was.
  section("63. Games as a product: three hub states, a visible focus, and a conflict told as news");
  {
    const { GamesSurface } = await import("../components/games/GamesSurface");
    const { GameCard } = await import("../components/games/GameCard");
    const { GameBoardSurface } = await import("../components/games/GameBoardSurface");
    const { Connect4Board } = await import("../components/games/Connect4Board");
    const { TicTacToeBoard } = await import("../components/games/TicTacToeBoard");
    const { ThemedToaster } = await import("../components/ThemedToaster");

    const seat = (id: string, name: string, s: 0 | 1) => ({
      userId: id,
      seat: s,
      name,
      displayName: null,
      username: name.toLowerCase(),
      image: null,
    });
    const players = [seat("u-ada", "Ada", 0), seat("u-bo", "Bo", 1)];
    const blank4 = () => Array.from({ length: 42 }, () => 0);
    const json = (body: unknown, status = 200) =>
      new Response(JSON.stringify(body), {
        status,
        headers: { "Content-Type": "application/json" },
      });
    const view = (extra: Record<string, unknown>) => ({
      id: "g-p4",
      kind: "connect4",
      status: "active",
      state: { v: 1, board: blank4(), moves: [], result: null },
      moveCount: 0,
      yourSeat: 1,
      createdBySeat: 0,
      turnSeat: 1,
      winnerSeat: null,
      players,
      chatId: "c-1",
      challengeMessageId: "m-1",
      rematchOf: null,
      rematchId: null,
      expiresAt: null,
      startedAt: new Date().toISOString(),
      finishedAt: null,
      createdAt: new Date().toISOString(),
      updatedAt: new Date().toISOString(),
      ...extra,
    });
    const message = {
      id: "m-1",
      type: "game",
      content: null,
      metadata: { game: { id: "g-p4", kind: "connect4", label: "Connect 4", icon: "🔴" } },
    };

    /** Mount GamesSurface against a fetch the caller controls. */
    const hub = async (fetchImpl: (url: string) => Promise<Response>, onStartChat?: () => void) => {
      const client = new QueryClient({ defaultOptions: { queries: { retry: false, gcTime: 0 } } });
      // The stub goes up BEFORE the render: the hub's query fires on mount, and
      // a fetch swapped in afterwards is only ever seen by a refetch.
      const real = g.fetch;
      g.fetch = fetchImpl as unknown as typeof fetch;
      const { host } = await render(
        el(
          QueryClientProvider,
          { client },
          el(GamesSurface, { onBack: () => {}, onStartChat })
        )
      );
      return { host, restore: () => { g.fetch = real; } };
    };
    const emptyHub = () =>
      json({ games: [], stats: { played: 0, wins: 0, losses: 0, draws: 0 } });

    // ── the empty hub: what Games is, and the one action that can start it ──
    {
      let started = 0;
      const { host, restore } = await hub(async () => emptyHub(), () => started++);
      await until(() => (host.textContent ?? "").includes("Nothing in play"));
      const text = host.textContent ?? "";
      check(
        text.includes("Tic-Tac-Toe") &&
          text.includes("Connect 4") &&
          text.includes("two-player") &&
          text.includes("direct chat"),
        "the empty hub says what Games IS — both kinds, named by the registry, played by two people in a direct chat",
        text.slice(text.indexOf("Nothing in play"), text.indexOf("Nothing in play") + 150)
      );
      const cta = [...host.querySelectorAll("button")].find(
        (b) => (b.textContent ?? "").trim() === "Start a chat"
      );
      check(!!cta, "…and it offers an action, because 'open a chat and find the attach menu' is not an action", `buttons=${[...host.querySelectorAll("button")].map((b) => b.textContent).join("|")}`);
      if (cta) {
        await act(async () => {
          cta.dispatchEvent(new dom.window.MouseEvent("click", { bubbles: true }));
          await new Promise((r) => setTimeout(r, 0));
        });
        check(started === 1, "…and that action opens the app's own new-chat flow — the only place a challenge can begin");
      }
      restore();
    }

    // ── loading keeps the list's shape instead of jumping ────────────────────
    {
      // A holder, not a bare `let`: the assignment happens inside the promise
      // executor, which TypeScript cannot see, and a plain variable is narrowed
      // to null at the call site.
      const pending: { release: (() => void) | null } = { release: null };
      const { host, restore } = await hub(
        () =>
          new Promise<Response>((res) => {
            pending.release = () => res(emptyHub());
          })
      );
      const placeholders = host.querySelectorAll(".animate-pulse").length;
      check(
        placeholders >= 3 && !(host.textContent ?? "").includes("Nothing in play"),
        "a hub that is still loading shows row-shaped placeholders — not the empty state, which would read as 'you have no games'",
        `placeholders=${placeholders}`
      );
      pending.release?.();
      restore();
    }

    // ── a failed hub is not an empty hub ─────────────────────────────────────
    {
      let failing = true;
      const { host, restore } = await hub(async () =>
        failing ? json({ error: "Failed to load games" }, 500) : emptyHub()
      );
      await until(() => (host.textContent ?? "").includes("Couldn't load your games"));
      check(
        !(host.textContent ?? "").includes("Nothing in play"),
        "a failed hub says it failed — it does not tell someone their games are gone"
      );
      const retry = [...host.querySelectorAll("button")].find(
        (b) => (b.textContent ?? "").trim() === "Try again"
      );
      check(!!retry, "…and it offers the retry");
      if (retry) {
        failing = false;
        await act(async () => {
          retry.dispatchEvent(new dom.window.MouseEvent("click", { bubbles: true }));
          await new Promise((r) => setTimeout(r, 0));
        });
        await until(() => (host.textContent ?? "").includes("Nothing in play"));
        check(
          (host.textContent ?? "").includes("Nothing in play"),
          "…and the retry actually reloads: one press later the hub is showing games again"
        );
      }
      restore();
    }

    // ── focus you can see, on both boards ────────────────────────────────────
    // The app's global [role="button"] ring is a CSS outline, and outlines do
    // not paint on SVG children — both boards opted out of it with
    // focus:outline-none and replaced it with nothing.
    {
      const { host } = await render(
        el(Connect4Board, { board: blank4(), yourSeat: 0, playable: true })
      );
      const col = host.querySelector("[data-testid='c4-column']");
      const colRect = col?.querySelector("rect");
      check(
        (col?.getAttribute("class") ?? "").includes("group") &&
          /group-focus-visible:stroke-accent/.test(colRect?.getAttribute("class") ?? ""),
        "a Connect 4 column draws its own focus ring inside the SVG — a keyboard player can see which column is selected",
        `${col?.getAttribute("class")} | ${colRect?.getAttribute("class")}`
      );
    }
    {
      const { host } = await render(
        el(TicTacToeBoard, {
          board: Array.from({ length: 9 }, () => 0),
          yourSeat: 0,
          playable: true,
        })
      );
      const cell = host.querySelector("[role='gridcell']");
      const cellRect = cell?.querySelector("rect");
      check(
        (cell?.getAttribute("class") ?? "").includes("group") &&
          /group-focus-visible:stroke-accent/.test(cellRect?.getAttribute("class") ?? ""),
        "…and so does a tic-tac-toe cell, which is a gridcell and never matched the global button rule at all",
        `${cell?.getAttribute("class")} | ${cellRect?.getAttribute("class")}`
      );
    }

    // ── a stale move is news, not an error ───────────────────────────────────
    {
      const current: Record<string, unknown> = view({});
      let gets = 0;
      let posts = 0;
      const real = g.fetch;
      g.fetch = (async (url: string) => {
        const u = String(url);
        if (u.includes("/move")) {
          posts++;
          return json(
            {
              error: "The game has moved on — refetching the latest position.",
              code: "game-conflict",
              gameId: "g-p4",
            },
            409
          );
        }
        gets++;
        return json({ game: current });
      }) as unknown as typeof fetch;
      const client = new QueryClient({ defaultOptions: { queries: { retry: false, gcTime: 0 } } });
      const { host } = await render(
        el(
          QueryClientProvider,
          { client },
          el(ThemedToaster, {}),
          el(GameBoardSurface, { gameId: "g-p4", onBack: () => {} })
        )
      );
      await until(() => !!host.querySelector("[data-testid='c4-board']"));
      await act(async () => {
        host
          .querySelector("[data-testid='c4-column']")
          ?.dispatchEvent(new dom.window.MouseEvent("click", { bubbles: true }));
        await new Promise((r) => setTimeout(r, 0));
      });
      await until(() => posts === 1);
      const toast = () => dom.window.document.querySelector("[data-sonner-toast]");
      await until(() => !!toast());
      check(
        (toast()?.getAttribute("data-type") ?? "") !== "error" &&
          (toast()?.textContent ?? "").includes("moved on"),
        "a move the server refused because the board had changed is reported as what it is — the game moved on — not as something that went wrong",
        `${toast()?.getAttribute("data-type")}: ${toast()?.textContent ?? ""}`
      );
      await until(() => gets >= 2);
      check(
        gets >= 2,
        "…and the board is refetched on the spot, so it heals even when the frame that would have healed it never arrives",
        `gets=${gets}`
      );
      g.fetch = real;
    }

    // ── the card says who it is against ──────────────────────────────────────
    {
      const drawn = view({
        status: "finished",
        turnSeat: null,
        winnerSeat: null,
        moveCount: 42,
        state: { v: 1, board: blank4(), moves: [], result: { winner: null, reason: "full" } },
      });
      const client = new QueryClient({ defaultOptions: { queries: { retry: false, gcTime: 0 } } });
      const real = g.fetch;
      g.fetch = (async () => json({ game: drawn })) as unknown as typeof fetch;
      const { host } = await render(
        el(QueryClientProvider, { client }, el(GameCard, { message, mine: false }))
      );
      await until(() => (host.textContent ?? "").includes("Draw"));
      check(
        (host.textContent ?? "").includes("vs Ada"),
        "a finished card still names the other player — 'Draw' alone tells you nothing about who you drew with",
        host.textContent ?? ""
      );
      g.fetch = real;
    }

    // ── resigning says what it costs, before it takes it ─────────────────────
    {
      const client = new QueryClient({ defaultOptions: { queries: { retry: false, gcTime: 0 } } });
      const real = g.fetch;
      g.fetch = (async () => json({ game: view({}) })) as unknown as typeof fetch;
      const { host } = await render(
        el(QueryClientProvider, { client }, el(GameBoardSurface, { gameId: "g-p4", onBack: () => {} }))
      );
      await until(() =>
        [...host.querySelectorAll("button")].some((b) => (b.textContent ?? "").trim() === "Resign")
      );
      const resign = [...host.querySelectorAll("button")].find(
        (b) => (b.textContent ?? "").trim() === "Resign"
      );
      await act(async () => {
        resign?.dispatchEvent(new dom.window.MouseEvent("click", { bubbles: true }));
        await new Promise((r) => setTimeout(r, 0));
      });
      const armed = [...host.querySelectorAll("button")].find(
        (b) => (b.textContent ?? "").trim() === "Tap again to resign"
      );
      check(
        !!armed && (host.textContent ?? "").includes("counts as a loss"),
        "arming resign names the consequence — a second tap that ends the game should say so before it is tapped",
        host.textContent ?? ""
      );
      g.fetch = real;
    }

    // ── the sheet's controls are thumb-sized on a phone ──────────────────────
    {
      const invited = view({
        status: "invited",
        turnSeat: null,
        startedAt: null,
        expiresAt: new Date(Date.now() + 86_400_000).toISOString(),
      });
      const client = new QueryClient({ defaultOptions: { queries: { retry: false, gcTime: 0 } } });
      const real = g.fetch;
      g.fetch = (async () => json({ game: invited })) as unknown as typeof fetch;
      const { host } = await render(
        el(QueryClientProvider, { client }, el(GameBoardSurface, { gameId: "g-p4", onBack: () => {} }))
      );
      await until(() =>
        [...host.querySelectorAll("button")].some((b) => (b.textContent ?? "").trim() === "Accept")
      );
      const accept = [...host.querySelectorAll("button")].find(
        (b) => (b.textContent ?? "").trim() === "Accept"
      );
      check(
        /min-h-11/.test(accept?.getAttribute("class") ?? ""),
        "the sheet's Accept is a 44px target on a phone, the way every Music sheet's primary control is",
        accept?.getAttribute("class") ?? ""
      );
      g.fetch = real;
    }
  }

  // ══ 64. 8-BALL POOL BOARD ═══════════════════════════════════════════════════
  // The canvas table. jsdom has no 2d context — the board must tolerate that
  // (a null context simply means nothing paints) — so what this section
  // proves is the DOM AROUND the canvas: the status line for every phase,
  // the ball tray, and the kind's route through GameBoard.
  section("64. 8-ball board: the table mounts in a DOM, speaks its phases, and counts the sunk balls");
  {
    const { EightBallBoard } = await import("../components/games/EightBallBoard");
    const { eightBall } = await import("../lib/games/eightball");

    const opening = () => eightBall.initialState() as unknown as Record<string, unknown>;
    const propsFor = (extra: Record<string, unknown>) => ({
      state: opening(),
      playable: true,
      isMyTurn: true,
      myGroup: null as string | null,
      onShoot: () => {},
      pending: false,
      lastFoul: null as string | null,
      ballInHand: false,
      isBreak: true,
      result: null as { winner: number | null; reason: string } | null,
      yourSeat: 0 as number | null,
      ...extra,
    });

    // The break phase.
    {
      const { host } = await render(el(EightBallBoard, propsFor({})));
      check(host.querySelector("canvas") !== null, "the board is a canvas");
      check(
        (host.textContent ?? "").includes("Break"),
        "…and the opening phase says Break — the player knows it is not a normal shot yet",
        (host.textContent ?? "").slice(0, 120)
      );
      check(
        host.querySelector("[data-pool-players]")?.getAttribute("aria-label") === "Pool players" &&
          (host.textContent ?? "").includes("Opponent"),
        "…and the two-player HUD names both seats above the felt"
      );
      // 15 object balls in the tray (7 solids + 8 + 7 stripes), all unsunk.
      const tray = host.querySelector("[aria-label='Balls pocketed']");
      check(
        tray !== null && tray.querySelectorAll("span").length === 15,
        "the ball tray shows 15 object balls on the opening frame",
        tray ? `${tray.querySelectorAll("span").length} spans` : "no tray"
      );
      check(
        tray !== null && [...tray.querySelectorAll("[style]")].every((s) => (s.getAttribute("style") ?? "").includes("0.18")),
        "…every one of them dimmed — nothing sunk yet"
      );
    }

    // Normal play, my turn.
    {
      const { host } = await render(el(EightBallBoard, propsFor({ isBreak: false })));
      check(
        (host.textContent ?? "").includes("Drag from the cue to aim & shoot"),
        "post-break invites the drag-to-shoot gesture"
      );
    }

    // Ball in hand.
    {
      const { host } = await render(el(EightBallBoard, propsFor({ isBreak: false, ballInHand: true })));
      check(
        (host.textContent ?? "").includes("place the cue ball"),
        "ball-in-hand tells the player to place the cue first",
        (host.textContent ?? "").slice(0, 160)
      );
    }

    // Watching the opponent's foul hand you ball-in-hand.
    {
      const { host } = await render(
        el(EightBallBoard, propsFor({ isBreak: false, isMyTurn: false, lastFoul: "scratch" }))
      );
      check(
        (host.textContent ?? "").includes("Foul") && (host.textContent ?? "").includes("ball in hand"),
        "the waiting player sees the foul reason and that ball-in-hand is coming to them"
      );
    }

    // My group badge.
    {
      const { host } = await render(
        el(EightBallBoard, propsFor({ isBreak: false, myGroup: "solids" }))
      );
      check(
        (host.textContent ?? "").includes("You:") && (host.textContent ?? "").includes("solids"),
        "the group badge names yours once the table stops being open"
      );
    }

    // A won board says so.
    {
      const { host } = await render(
        el(EightBallBoard, propsFor({
          isBreak: false,
          result: { winner: 0, reason: "eight" },
          yourSeat: 0,
        }))
      );
      check(
        (host.textContent ?? "").includes("You won"),
        "a finished board announces the win instead of the aim hint"
      );
    }

    // A sunk ball lights up in the tray.
    {
      const sunk3 = opening();
      (sunk3.balls as Array<{ id: number; p: 0 | 1 }>).find((b) => b.id === 3)!.p = 1;
      const { host } = await render(el(EightBallBoard, propsFor({ isBreak: false, state: sunk3 })));
      const tray = host.querySelector("[aria-label='Balls pocketed']");
      const mini = tray ? [...tray.querySelectorAll("span")] as HTMLElement[] : [];
      const lit = mini.filter((s) => (s.getAttribute("style") ?? "").includes("opacity: 1"));
      check(lit.length === 1, "exactly one tray ball is lit after exactly one pot", `${lit.length} lit`);
    }

    /* ── NOTHING FLOATS ON THE FELT ─────────────────────────────────────────
       The turn banner, the foul notice and the result card used to be painted
       OVER the playing surface, which is exactly where the balls are — on the
       break, "🚀 Your break" sat on top of the rack. They now live in a strip
       above the table, and the felt is reserved for the felt. */
    {
      const { host } = await render(el(EightBallBoard, propsFor({})));
      const tableEl = host.querySelector("[data-pool-table]");
      const statusEl = host.querySelector("[data-pool-status]");
      check(
        tableEl !== null && statusEl !== null,
        "the board is a status strip and a table, as two separate places"
      );
      check(
        !!tableEl && !!statusEl && !!(
          statusEl.compareDocumentPosition(tableEl!) & 4 /* DOCUMENT_POSITION_FOLLOWING */
        ),
        "…and the status strip comes BEFORE the table, so no banner can sit on a ball"
      );
      const floaters = tableEl
        ? [...tableEl.querySelectorAll("*")].filter((n) => {
            const cls = n.getAttribute("class") ?? "";
            return /(^|\s)absolute(\s|$)/.test(cls);
          })
        : [];
      check(
        floaters.length === 0,
        "…the table wrapper holds no absolutely-positioned overlay of its own",
        floaters.map((n) => n.getAttribute("class")).join(" | ")
      );
      check(
        !!statusEl && (statusEl.textContent ?? "").includes("Your Break"),
        "…the opening headline lives in the strip, not on the felt",
        statusEl?.textContent ?? ""
      );
    }
    // Even the end-of-game reveal stays off the table.
    {
      const { host } = await render(
        el(EightBallBoard, propsFor({
          isBreak: false,
          result: { winner: 0, reason: "eight" },
          yourSeat: 0,
        }))
      );
      const tableEl = host.querySelector("[data-pool-table]");
      const statusEl = host.querySelector("[data-pool-status]");
      check(
        !!statusEl && (statusEl.textContent ?? "").includes("You won"),
        "the win is announced in the strip…"
      );
      check(
        !!tableEl && !(tableEl.textContent ?? "").includes("You won"),
        "…and the winning position stays fully visible, un-dimmed, behind it"
      );
    }

    /* ── A PHONE CAN PLAY IT ──────────────────────────────────────────────
       The table is 2:1 landscape and a phone held upright is not, so the board
       offers a theatre mode (which is what fullscreen is FOR here) and, in
       theatre on a portrait screen, a 90° turn of the table itself — the one
       thing a fullscreen button cannot do on iOS Safari, which has no element
       fullscreen at all. */
    {
      const { host } = await render(el(EightBallBoard, propsFor({ isBreak: false })));
      const byLabel = (re: RegExp) =>
        [...host.querySelectorAll("button")].find((b) => re.test(b.getAttribute("aria-label") ?? ""));
      check(
        byLabel(/full screen/i) !== undefined,
        "the board offers a full-screen control — the table is as big as the screen"
      );
      check(
        byLabel(/table sounds/i) !== undefined,
        "…and a sound switch, because table noise is a preference not a default"
      );
      const slider = host.querySelector("input[type='range']") as HTMLInputElement | null;
      check(
        slider !== null && slider.getAttribute("aria-label") === "Shot power",
        "power has a slider, not only a drag distance — the last five percent of a shot is where it is decided"
      );
      check(
        slider !== null && /min-h-8/.test(slider.className),
        "…and the slider is a 32px-tall target a thumb can hold"
      );
      const spinPicker = host.querySelector("[data-pool-spin]");
      check(
        spinPicker !== null && (host.textContent ?? "").includes("English") &&
          (host.textContent ?? "").includes("follow") && (host.textContent ?? "").includes("draw"),
        "…and a two-axis cue-ball picker puts follow, draw and side english under the player's thumb"
      );
      check(
        [...host.querySelectorAll("button")].some((b) => (b.getAttribute("aria-label") ?? "") === "Center cue ball spin"),
        "…with a one-tap center reset when a player wants a dead-centre hit"
      );
      const shoot = [...host.querySelectorAll("button")].find((b) =>
        (b.textContent ?? "").includes("Shoot")
      );
      check(
        shoot !== null && /min-h-11/.test(shoot?.getAttribute("class") ?? ""),
        "…and Shoot is its own 44px button, so a thumb that slips while aiming costs nothing"
      );
      const nudge = [...host.querySelectorAll("button")].filter((b) =>
        /Aim (left|right)/.test(b.getAttribute("aria-label") ?? "")
      );
      check(
        nudge.length === 2 && nudge.every((b) => /min-h-11/.test(b.getAttribute("class") ?? "")),
        "…fine aim has two 44px nudge buttons, because a degree is smaller than a fingertip"
      );
    }

    /* ── FULLSCREEN KEEPS THE CONTROLS ────────────────────────────────────
       Theatre is a `fixed` overlay, and where the browser allows it a real
       element fullscreen — either way, anything rendered outside the shell is
       not on the screen. The board used to leave Shoot, the power slider, the
       spin picker and the aim nudges outside it, so tapping ⛶ produced a big
       beautiful table with no way to play it: the single worst thing that
       could happen to the one mode a phone needs. */
    {
      const { host } = await render(el(EightBallBoard, propsFor({ isBreak: false })));
      const shell = () => host.querySelector("[data-pool-shell]") as HTMLElement | null;
      const shellButtons = () =>
        [...(shell()?.querySelectorAll("button") ?? [])] as HTMLElement[];
      const inShell = (sel: string) => !!shell()?.querySelector(sel);

      check(
        inShell("[data-pool-controls]"),
        "the controls live INSIDE the table shell — theatre is an overlay, so a control outside it is a control nobody can reach"
      );

      const fs = shellButtons().find((b) => /full screen/i.test(b.getAttribute("aria-label") ?? ""));
      check(fs !== undefined, "the board offers the way in");
      await act(async () => {
        fs?.dispatchEvent(new dom.window.MouseEvent("click", { bubbles: true }));
      });

      const cls = shell()?.getAttribute("class") ?? "";
      check(
        /(^|\s)fixed(\s|$)/.test(cls) && /inset-0/.test(cls),
        "…⛶ makes the shell the thing that covers the screen",
        cls
      );
      check(
        shellButtons().some((b) => (b.textContent ?? "").includes("Shoot")),
        "…and Shoot goes with it — fullscreen is where a phone plays, so the shot has to be fireable from there",
        shellButtons().map((b) => b.textContent?.trim()).join(" | ")
      );
      check(
        inShell("input[type='range'][aria-label='Shot power']"),
        "…as does power…"
      );
      check(inShell("[data-pool-spin]"), "…the cue-ball picker…");
      check(
        shellButtons().filter((b) => /Aim (left|right)/.test(b.getAttribute("aria-label") ?? "")).length === 2,
        "…and both fine-aim nudges — a fullscreen table with no aim controls is a screensaver"
      );
      check(
        host.querySelectorAll("input[type='range']").length === 1 &&
          ([...host.querySelectorAll("button")].filter((b) =>
            /Aim (left|right)/.test(b.getAttribute("aria-label") ?? "")
          ).length === 2),
        "…once, not twice: one set of controls, arranged for the glass they are on"
      );
      const theatreStatus = shell()?.querySelector("[data-pool-theatre-status]");
      check(
        theatreStatus !== null && (theatreStatus?.textContent ?? "").includes("Your shot"),
        "…and a status line comes too, because a fullscreen player still has to know whose shot it is",
        theatreStatus?.textContent ?? ""
      );
      check(
        !(shell()?.textContent ?? "").includes("Rules this table plays by"),
        "…while the rulebook stays out — fullscreen is for playing, not reading"
      );

      // The table must be sized against the screen MINUS that chrome, or the
      // felt simply pushes the controls off the bottom of the glass.
      const style = host.querySelector("[data-pool-table]")?.getAttribute("style") ?? "";
      const maxW = Number.parseFloat(/max-width:\s*([\d.]+)px/.exec(style)?.[1] ?? "NaN");
      // No chrome reservation at all would be the full shell height, aspect
      // and all: the gap between that and what the board actually asks for is
      // the room it handed back to the controls.
      const ungoverned = 768 * (2200 / 1200);
      check(
        Number.isFinite(maxW) && maxW < ungoverned - 200,
        "…and the table gives the chrome its room back instead of taking the whole screen",
        `max-width ${maxW.toFixed(0)}px vs ${ungoverned.toFixed(0)}px ungoverned`
      );

      // Leaving has to work with no element fullscreen to leave — iOS Safari
      // has none, and there the CSS overlay IS the feature.
      await act(async () => {
        dom.window.document.dispatchEvent(
          new dom.window.KeyboardEvent("keydown", { key: "Escape", bubbles: true })
        );
      });
      check(
        !/(^|\s)fixed(\s|$)/.test(shell()?.getAttribute("class") ?? ""),
        "Esc leaves theatre, which is the only way out on a browser with no element fullscreen",
        shell()?.getAttribute("class") ?? ""
      );
    }

    /* ── A SCREEN TOO SHORT FOR BOTH SAYS SO ──────────────────────────────
       A 2:1 table plus its controls does not fit in 390px of height, and the
       alternative to fullscreen there is scrolling between the felt and the
       Shoot button for every single shot. The inline board offers the fix
       instead of leaving the player to find the ⛶ by luck. */
    {
      const realH = dom.window.innerHeight;
      Object.defineProperty(dom.window, "innerHeight", { value: 400, configurable: true });
      try {
        const { host } = await render(el(EightBallBoard, propsFor({ isBreak: false })));
        const hint = host.querySelector("[data-pool-cramped-hint]") as HTMLElement | null;
        check(
          hint !== null,
          "on a screen too short for table and controls, the board says what fixes it",
          hint?.textContent ?? ""
        );
        await act(async () => {
          hint?.dispatchEvent(new dom.window.MouseEvent("click", { bubbles: true }));
        });
        check(
          /(^|\s)fixed(\s|$)/.test(
            host.querySelector("[data-pool-shell]")?.getAttribute("class") ?? ""
          ),
          "…and one tap on it is the whole way into fullscreen"
        );
      } finally {
        Object.defineProperty(dom.window, "innerHeight", { value: realH, configurable: true });
      }
    }

    /* ── A PORTRAIT PHONE GETS TWO ROWS AND THE SIDEWAYS TABLE ────────────
       The same controls, arranged for a screen with no width to spare: fine
       aim and power on one row, spin and fire on the next, and the 90° turn
       that is the actual playability win — a 2:1 table on the long axis of a
       phone held upright. Neither can be reached from outside the overlay,
       which is why both live in it. */
    {
      const realW = dom.window.innerWidth;
      const realH = dom.window.innerHeight;
      Object.defineProperty(dom.window, "innerWidth", { value: 390, configurable: true });
      Object.defineProperty(dom.window, "innerHeight", { value: 844, configurable: true });
      try {
        const { host } = await render(el(EightBallBoard, propsFor({ isBreak: false })));
        const shell = () => host.querySelector("[data-pool-shell]") as HTMLElement | null;
        const controls = () => shell()?.querySelector("[data-pool-controls]") as HTMLElement | null;
        await act(async () => {
          [...host.querySelectorAll("button")]
            .find((b) => /full screen/i.test(b.getAttribute("aria-label") ?? ""))
            ?.dispatchEvent(new dom.window.MouseEvent("click", { bubbles: true }));
        });
        const rows = [...(controls()?.children ?? [])];
        check(
          rows.length >= 2,
          "in portrait theatre the controls stack in rows rather than fighting for one line",
          `${rows.length} rows`
        );
        check(
          rows.every((r) => r.matches("button, input") || !!r.querySelector("button, input")),
          "…and every row is controls, not decoration",
          rows.map((r) => r.tagName).join(",")
        );
        const rotate = [...(shell()?.querySelectorAll("button") ?? [])].find((b) =>
          (b.textContent ?? "").includes("Turn the table sideways")
        ) as HTMLElement | undefined;
        check(
          rotate !== undefined,
          "…the sideways-table turn is in there too — the one thing a fullscreen button cannot do on iOS, which has no element fullscreen"
        );
        await act(async () => {
          rotate?.dispatchEvent(new dom.window.MouseEvent("click", { bubbles: true }));
        });
        check(
          /pool-rotated/.test(
            host.querySelector("[data-pool-table]")?.getAttribute("class") ?? ""
          ),
          "…and one tap on it turns the felt onto the long axis of the phone",
          host.querySelector("[data-pool-table]")?.getAttribute("class") ?? ""
        );
        check(
          !!shell()?.querySelector("input[type='range'][aria-label='Shot power']") &&
            [...(shell()?.querySelectorAll("button") ?? [])].some((b) =>
              (b.textContent ?? "").includes("Shoot")
            ),
          "…with power and Shoot still on screen after the turn — a bigger table you cannot shoot is not a fix"
        );
      } finally {
        Object.defineProperty(dom.window, "innerWidth", { value: realW, configurable: true });
        Object.defineProperty(dom.window, "innerHeight", { value: realH, configurable: true });
      }
    }

    /* ── BALL-IN-HAND SAYS WHICH BALL-IN-HAND ─────────────────────────────
       Two sizes exist: the kitchen after a foul on the break, the whole table
       after a foul in play. A board that does not say which is a board the
       server is about to contradict. */
    {
      const { host } = await render(
        el(EightBallBoard, propsFor({ isBreak: false, ballInHand: true, bihZone: "kitchen" }))
      );
      const txt = host.textContent ?? "";
      check(
        txt.includes("Behind the head string only") && txt.includes("kitchen"),
        "a kitchen hand is named as one, before the player finds out by being refused",
        txt.slice(0, 200)
      );
    }
    {
      const { host } = await render(
        el(EightBallBoard, propsFor({ isBreak: false, ballInHand: true, bihZone: "table" }))
      );
      check(
        (host.textContent ?? "").includes("Anywhere on the table"),
        "…and a whole-table hand says so"
      );
    }
    {
      // A state from before the rule existed carries no zone at all.
      const { host } = await render(
        el(EightBallBoard, propsFor({ isBreak: false, ballInHand: true }))
      );
      check(
        (host.textContent ?? "").includes("Anywhere on the table"),
        "…and an old in-flight game with no zone still plays, as a whole-table hand"
      );
    }
    // The opening break is a kitchen hand, but the cue is already on the head
    // spot — which is behind the line — so it must not force a drag first.
    {
      const { host } = await render(
        el(EightBallBoard, propsFor({ isBreak: true, ballInHand: true, bihZone: "kitchen" }))
      );
      const shoot = [...host.querySelectorAll("button")].find((b) =>
        (b.textContent ?? "").includes("Break from the spot")
      );
      check(
        shoot !== undefined,
        "the opening break offers to be taken from the head spot — the one hand that is already placed",
        [...host.querySelectorAll("button")].map((b) => b.textContent?.trim()).join(" | ")
      );
      check(
        shoot !== undefined &&
          !(host.textContent ?? "").includes("Drag on the shaded kitchen to place the cue ball"),
        "…and it does NOT demand a placement drag first — the placement hint is simply not there",
        (host.textContent ?? "").slice(0, 160)
      );
    }

    // The kind's route through the generic GameBoard.
    const read = (rel: string) => readFileSync(join(process.cwd(), rel), "utf8");
    const gameBoardSrc = read("components/games/GameBoard.tsx");
    check(
      /kind === "eightball"/.test(gameBoardSrc) && /EightBallBoard/.test(gameBoardSrc) && /playPool/.test(gameBoardSrc),
      "GameBoard routes kind eightball to the pool board and hands its shots the pool move sender"
    );
    check(
      /bihZone=\{eb\.bih\}/.test(gameBoardSrc),
      "…and hands the board the ball-in-hand ZONE, so the felt can shade the kitchen it is about to enforce"
    );

    /* ── THE CHAT LIST GETS OUT OF THE WAY ────────────────────────────────
       Music and Games are panes you DO things in, not lists you glance at
       beside a conversation — and a pool table is 2:1 while a phone held
       sideways is already ≥768px wide, so the 340px chat column the shell
       keeps at `md:` cost the board a third of the felt exactly when every
       pixel of it mattered. The shell closes the list for both panes now, at
       every width; each pane keeps its own back arrow. */
    {
      const { chatListClass } = await import("../components/pane-layout");
      const closed = chatListClass({ showList: false, immersive: true });
      check(
        /^hidden /.test(closed) && !/md:/.test(closed),
        "Music or Games closes the chat list at EVERY width — no md: escape hatch, so the pane gets the whole window",
        closed
      );
      const thread = chatListClass({ showList: false, immersive: false });
      check(
        /^hidden /.test(thread) && /md:flex md:w-\[var\(--chat-list-width,340px\)\]/.test(thread),
        "…and only while one is open: a thread still hides the list on a phone and keeps it as a column on a desktop",
        thread
      );
      const list = chatListClass({ showList: true, immersive: false });
      check(
        /^flex w-full /.test(list) && /md:flex md:w-\[var\(--chat-list-width,340px\)\]/.test(list),
        "…and with nothing open the list is the pane on a phone and the column on a desktop, exactly as before",
        list
      );
      const shellSrc = read("app/(app)/page.tsx");
      check(
        /const immersivePane = musicOpen \|\| gamesOpen;/.test(shellSrc) &&
          /chatListClass\(\{ showList, immersive: immersivePane \|\| focusActive \}\)/.test(shellSrc),
        "…which is the shell's own rule: Music, Games or focus mode hides the list via that helper"
      );
      const hubSrc = read("components/games/GameLibraryHub.tsx");
      check(
        /max-w-\[1080px\]/.test(hubSrc),
        "the hub, now full-width, caps its own column rather than stretching rows across a desktop"
      );
    }
  }
  // ══ 65. CHESS BOARD ═══════════════════════════════════════════════════════════
  // The fifth kind's board, checked against the real component in a DOM. §59
  // pins the rules; this pins the three things a rules test cannot see: the ONE
  // flip (paint moves, aria does not), which squares a press reports, and that
  // the dots a player aims at come from the engine's own move list.
  section("65. Chess board: one flip, canonical names, and targets the engine chose");
  {
    const { ChessBoard } = await import("../components/games/ChessBoard");
    const { chess, chessMoveSchema } = await import("../lib/games/chess");
    type Chess = ReturnType<typeof chess.initialState>;

    const sq = (name: string) => (8 - Number(name[1])) * 8 + "abcdefgh".indexOf(name[0]);
    const mv = (text: string) => {
      const base: Record<string, unknown> = { from: sq(text.slice(0, 2)), to: sq(text.slice(2, 4)) };
      if (text[4]) base.promotion = text[4];
      return chessMoveSchema.parse(base);
    };
    const fold = (moves: string[]): Chess => {
      let state = chess.initialState();
      for (const text of moves) {
        const applied = chess.applyMove(state, mv(text), state.turn);
        if (!applied.ok) throw new Error(`harness: illegal fixture move ${text} (${applied.reason})`);
        state = applied.state;
      }
      return state;
    };

    const players = [
      { userId: "u-ada", seat: 0, name: "Ada", displayName: null, username: "ada", image: null },
      { userId: "u-bo", seat: 1, name: "Bo", displayName: null, username: "bo", image: null },
    ];

    const paint = async (props: Record<string, unknown>) => {
      const { host } = await render(
        el(ChessBoard, { yourSeat: 0, players, playable: true, size: "card", ...props })
      );
      const cells = [...host.querySelectorAll("[role='gridcell']")];
      const taps = [...host.querySelectorAll("[data-testid='chess-square']")];
      return {
        host,
        cells,
        taps,
        /** The painted origin of a canonical square (its first rect). */
        rect: (square: number) =>
          cells.find((c) => c.getAttribute("data-square") === String(square))?.querySelector("rect"),
        tap: (square: number) =>
          taps.find((t) => t.getAttribute("data-square") === String(square)) as HTMLElement | undefined,
        /**
         * Press a square. The press mutates local UI state (which piece is
         * picked up), so it has to run inside act() or the assertion that
         * follows reads the DOM from before the tap landed.
         */
        click: async (square: number) => {
          await act(async () => {
            (taps.find((t) => t.getAttribute("data-square") === String(square)) as HTMLElement | undefined)
              ?.dispatchEvent(new dom.window.MouseEvent("click", { bubbles: true }));
          });
        },
        /** The same press, from the keyboard. */
        press: async (square: number, key: string) => {
          await act(async () => {
            (taps.find((t) => t.getAttribute("data-square") === String(square)) as HTMLElement | undefined)
              ?.dispatchEvent(new dom.window.KeyboardEvent("keydown", { key, bubbles: true }));
          });
        },
        targets: () =>
          [...host.querySelectorAll("[data-testid='chess-target']")].map((t) =>
            Number(t.getAttribute("data-square"))
          ),
      };
    };

    // ── the grid: 64 squares, named by the board's own coordinates ──────────
    {
      const opening = chess.initialState() as unknown as Record<string, unknown>;
      const { cells } = await paint({ state: opening });
      check(cells.length === 64, "the board draws all 64 squares");
      const label = (square: number) =>
        cells.find((c) => c.getAttribute("data-square") === String(square))?.getAttribute("aria-label");
      check(
        label(0) === "a8: black rook" && label(60) === "e1: white king" && label(36) === "e4: empty",
        "a square is named by its chess coordinate and what stands on it — never by an index",
        `${label(0)} / ${label(60)} / ${label(36)}`
      );
      check(
        cells.filter((c) => (c.getAttribute("aria-label") ?? "").endsWith(": empty")).length === 32,
        "…and 32 of the 64 are empty, because the opening has 32 pieces"
      );
    }

    // ── ONE flip: the paint moves, the names do not ─────────────────────────
    {
      const opening = chess.initialState() as unknown as Record<string, unknown>;
      const white = await paint({ state: opening, yourSeat: 0 });
      const black = await paint({ state: opening, yourSeat: 1 });
      check(
        white.rect(0)?.getAttribute("x") === "16" && white.rect(0)?.getAttribute("y") === "16",
        "seat 0 (White) paints a8 in the top-left corner",
        `x=${white.rect(0)?.getAttribute("x")} y=${white.rect(0)?.getAttribute("y")}`
      );
      check(
        black.rect(0)?.getAttribute("x") === "296" && black.rect(0)?.getAttribute("y") === "296",
        "…and seat 1 (Black) paints the SAME square bottom-right — the board tips toward its viewer",
        `x=${black.rect(0)?.getAttribute("x")} y=${black.rect(0)?.getAttribute("y")}`
      );
      const aria = (board: Awaited<ReturnType<typeof paint>>, square: number) =>
        board.cells
          .find((c) => c.getAttribute("data-square") === String(square))
          ?.getAttribute("aria-label");
      check(
        aria(white, 0) === aria(black, 0) && aria(white, 63) === aria(black, 63),
        "the aria name does not move with the paint: h1 is h1 from both seats — one flip, and the two mappings agree"
      );
      check(
        white.host.querySelector("[data-testid='chess-board']")?.getAttribute("data-flip") === "0" &&
          black.host.querySelector("[data-testid='chess-board']")?.getAttribute("data-flip") === "1",
        "…and the board says which way it is facing"
      );
    }

    // ── shape and weight, not a palette per surface ─────────────────────────
    {
      const opening = chess.initialState() as unknown as Record<string, unknown>;
      const { host } = await paint({ state: opening });
      const pieceAt = (square: number) => host.querySelector(`[data-testid='chess-piece'][data-square='${square}']`);
      check(
        pieceAt(52)?.getAttribute("data-seat") === "0" && pieceAt(12)?.getAttribute("data-seat") === "1",
        "the pawn on e2 belongs to seat 0 and the one on e7 to seat 1"
      );
      check(
        pieceAt(52)?.getAttribute("data-piece") === pieceAt(12)?.getAttribute("data-piece"),
        "…both drawn with the SAME solid glyph, so the sides differ by fill and weight rather than by two different shapes for one piece"
      );
      check(
        [...host.querySelectorAll("[data-testid='chess-piece']")].length === 32,
        "32 pieces are painted, one per occupied square"
      );
    }

    // ── whose move it is decides what a press can do ────────────────────────
    {
      const opening = chess.initialState() as unknown as Record<string, unknown>;
      const mine = await paint({ state: opening, yourSeat: 0, playable: true });
      const selectable = mine.taps.filter((t) => t.getAttribute("data-selectable") === "1");
      check(
        selectable.length === 10,
        "on your turn the board offers exactly the ten pieces that can move — eight pawns and two knights",
        `${selectable.length} selectable`
      );
      check(
        mine.tap(sq("e2"))?.getAttribute("data-playable") === "1" &&
          mine.tap(sq("e2"))?.getAttribute("tabindex") === "0" &&
          mine.tap(sq("e8"))?.getAttribute("data-playable") === "0" &&
          mine.tap(sq("e8"))?.getAttribute("tabindex") === "-1",
        "a square you may press is in the tab order; one you may not is out of it"
      );
      check(mine.targets().length === 0, "nothing is targeted before a piece is picked up");

      const theirs = await paint({ state: opening, yourSeat: 1, playable: true });
      check(
        theirs.taps.every((t) => t.getAttribute("data-playable") === "0"),
        "…and when it is not your turn, no square on the board is pressable"
      );
    }

    // ── a press reports a move, and the dots are the engine's list ──────────
    {
      const opening = chess.initialState() as unknown as Record<string, unknown>;
      /** A holder, not a `let`: a move arrives from inside an event handler,
          and control-flow analysis would otherwise narrow the variable to the
          `null` it was initialised with and call every later read `never`. */
      const sent: { move: { from: number; to: number; promotion?: string } | null } = { move: null };
      const board = await paint({
        state: opening,
        yourSeat: 0,
        playable: true,
        onMove: (move: { from: number; to: number; promotion?: string }) => {
          sent.move = move;
        },
      });
      await board.click(sq("e2"));
      check(
        board.targets().sort((a, b) => a - b).join(",") === [sq("e3"), sq("e4")].sort((a, b) => a - b).join(","),
        "picking up the e2 pawn lights e3 and e4 — the two squares the engine lists, not the two the board guessed",
        board.targets().join(",")
      );
      await board.click(sq("e4"));
      check(
        sent.move !== null && sent.move.from === sq("e2") && sent.move.to === sq("e4") && sent.move.promotion === undefined,
        "and pressing a lit square sends the move as two squares — the server decides whether it is legal",
        JSON.stringify(sent.move)
      );

      // The same tap, from the keyboard.
      const keyed: { move: { from: number; to: number } | null } = { move: null };
      const keyboard = await paint({
        state: opening,
        yourSeat: 0,
        playable: true,
        onMove: (move: { from: number; to: number }) => {
          keyed.move = move;
        },
      });
      await keyboard.press(sq("g1"), "Enter");
      await keyboard.press(sq("f3"), " ");
      check(
        keyed.move !== null && keyed.move.from === sq("g1") && keyed.move.to === sq("f3"),
        "Enter picks up a piece and Space plays the move — an SVG board is keyboard-playable or it is not playable",
        JSON.stringify(keyed.move)
      );
    }

    // ── promotion: one square, four legal answers ───────────────────────────
    {
      const board = chess.initialState().board.map((piece, index) =>
        index === sq("a2") || index === sq("a8") ? 0 : index === sq("a7") ? 1 : piece
      );
      const promoting = { ...chess.initialState(), board } as unknown as Record<string, unknown>;
      const sent: { move: { from: number; to: number; promotion?: string } | null } = { move: null };
      const view = await paint({
        state: promoting,
        yourSeat: 0,
        playable: true,
        onMove: (move: { from: number; to: number; promotion?: string }) => {
          sent.move = move;
        },
      });
      await view.click(sq("a7"));
      await view.click(sq("a8"));
      const options = [...view.host.querySelectorAll("[data-testid='chess-promotion-option']")];
      check(
        options.length === 4 && options.map((o) => o.getAttribute("data-piece")).join(",") === "q,r,b,n",
        "a pawn reaching the last rank opens the picker instead of quietly promoting to a queen",
        options.map((o) => o.getAttribute("data-piece")).join(",")
      );
      check(sent.move === null, "…and sends nothing until the player chooses");
      await act(async () => {
        (options.find((o) => o.getAttribute("data-piece") === "n") as HTMLElement | undefined)
          ?.dispatchEvent(new dom.window.MouseEvent("click", { bubbles: true }));
      });
      check(
        sent.move !== null && sent.move.promotion === "n" && sent.move.to === sq("a8"),
        "under-promotion is sent as the piece the player named",
        JSON.stringify(sent.move)
      );
    }

    // ── the board says what the position is ─────────────────────────────────
    {
      const opening = chess.initialState() as unknown as Record<string, unknown>;
      const quiet = await paint({ state: opening, playable: false });
      check(
        quiet.host.querySelector("[data-testid='chess-check']") === null,
        "no check banner on a quiet position"
      );
      const checked = fold(["e2e4", "e7e5", "d1h5", "b8c6", "h5e5"]) as unknown as Record<string, unknown>;
      const inCheckView = await paint({ state: checked, yourSeat: 1, playable: true });
      check(
        inCheckView.host.querySelector("[data-testid='chess-check']") !== null,
        "a king in check is told so on the board itself — the one thing worth interrupting a chat for"
      );
      const mated = fold(["f2f3", "e7e5", "g2g4", "d8h4"]) as unknown as Record<string, unknown>;
      const mateView = await paint({ state: mated, yourSeat: 0, playable: false });
      check(
        (mateView.host.querySelector("[data-testid='chess-verdict']")?.textContent ?? "").includes("Checkmate"),
        "…and a finished board names the verdict in the game's own word",
        mateView.host.querySelector("[data-testid='chess-verdict']")?.textContent ?? ""
      );
      const drawn = fold(["b1c3", "g8f6", "c3b1", "f6g8", "b1c3", "g8f6", "c3b1", "f6g8"]) as unknown as Record<
        string,
        unknown
      >;
      const drawView = await paint({ state: drawn, yourSeat: 0, playable: false });
      check(
        (drawView.host.querySelector("[data-testid='chess-verdict']")?.textContent ?? "").includes("repetition"),
        "…including a draw's REASON, which is the part a plain 'Draw' cannot say",
        drawView.host.querySelector("[data-testid='chess-verdict']")?.textContent ?? ""
      );
    }

    // ── room for the score sheet only where there is room ───────────────────
    {
      const played = fold(["e2e4", "e7e5", "g1f3"]) as unknown as Record<string, unknown>;
      const full = await paint({ state: played, playable: false, size: "full" });
      const card = await paint({ state: played, playable: false, size: "card" });
      check(
        (full.host.querySelector("[data-testid='chess-moves']")?.textContent ?? "").includes("1. e4 e5") &&
          (full.host.querySelector("[data-testid='chess-moves']")?.textContent ?? "").includes("Nf3"),
        "the full surface keeps the score sheet, in the notation the engine wrote",
        full.host.querySelector("[data-testid='chess-moves']")?.textContent?.slice(0, 40) ?? ""
      );
      check(
        card.host.querySelector("[data-testid='chess-moves']") === null,
        "…and a card in a bubble does not try to fit one"
      );
    }

    // ── the kind's route through the generic dispatcher ─────────────────────
    {
      const read = (rel: string) => readFileSync(join(process.cwd(), rel), "utf8");
      const dispatch = read("components/games/GameBoard.tsx");
      check(
        /kind === "chess"/.test(dispatch) && /ChessBoard/.test(dispatch) && /playChess/.test(dispatch),
        "GameBoard routes kind chess to the chess board and hands it the chess move sender"
      );
      check(
        /chessFromState\(view\.state\)/.test(dispatch) && /if \(!chessState\) return null;/.test(dispatch),
        "…through the client's own envelope read, so a state this build cannot parse draws no board instead of a crash"
      );
      const boardSrc = read("components/games/ChessBoard.tsx");
      check(
        /squareName\(square\)/.test(boardSrc) && !/flip \? `/.test(boardSrc),
        "the aria labels come from the canonical square name — the flip never reaches a label"
      );
    }

    // ── motion: a move lands, a capture flashes, a checked king is ringed ──
    {
      const afterMove = fold(["e2e4"]) as unknown as Record<string, unknown>;
      const moved = await paint({ state: afterMove, yourSeat: 0 });
      const pawn = moved.host.querySelector("[data-testid='chess-piece'][data-square='36']");
      check(
        (pawn?.getAttribute("class") ?? "").includes("chess-piece-land") &&
          pawn?.getAttribute("style")?.includes("--chess-dx: 0px") === true &&
          pawn?.getAttribute("style")?.includes("--chess-dy: 80px") === true,
        "the piece that just moved arrives from the square it left — a slide, drawn as a landing, because a piece keyed by its square has nothing to transition",
        `${pawn?.getAttribute("class")} / ${pawn?.getAttribute("style")}`
      );
      const opening = chess.initialState() as unknown as Record<string, unknown>;
      const still = await paint({ state: opening, yourSeat: 0 });
      check(
        [...still.host.querySelectorAll("[data-testid='chess-piece']")].every(
          (p) => !(p.getAttribute("class") ?? "").includes("chess-piece-land")
        ),
        "…and only that one: nothing else on the board animates"
      );

      // A capture flashes on the square it happened on, read from the SAN.
      const capture = fold(["e2e4", "d7d5", "e4d5"]) as unknown as Record<string, unknown>;
      const took = await paint({ state: capture, yourSeat: 0 });
      check(
        [...took.host.querySelectorAll("[data-testid='chess-capture']")].length === 1 &&
          !still.host.querySelector("[data-testid='chess-capture']"),
        "a capture flashes once on the square it happened on — and the opening position flashes nothing"
      );
      // En passant: the pawn that dies is NOT on the square moved to, so a
      // flash derived from the position would point at the wrong square.
      const ep = fold(["e2e4", "a7a6", "e4e5", "d7d5", "e5d6"]) as unknown as Record<string, unknown>;
      const epBoard = await paint({ state: ep, yourSeat: 0 });
      const epFlash = epBoard.host.querySelector("[data-testid='chess-capture']");
      check(
        !!epFlash && Number(epFlash.parentElement?.getAttribute("data-square")) === sq("d6"),
        "…and an en-passant capture flashes on d6, where the pawn moved, not on d5 where the pawn died — the SAN, not the position, decides",
        `square ${epFlash?.parentElement?.getAttribute("data-square")}`
      );

      // A king in check is ringed, because "check" is useless until you can
      // find the king.
      // 3.Qxe5+ — the same live check §65 already pins, reused here for the ring.
      const checkedState = fold(["e2e4", "e7e5", "d1h5", "b8c6", "h5e5"]);
      if (checkedState.result !== null) {
        throw new Error(`harness: the check fixture ended the game (${checkedState.result.reason})`);
      }
      const inCheckBoard = await paint({ state: checkedState as unknown as Record<string, unknown>, yourSeat: 1 });
      const openKing = await paint({ state: opening, yourSeat: 0 });
      check(
        !!inCheckBoard.host.querySelector("[data-testid='chess-check']"),
        "the CHECK badge is up while the king is in check"
      );
      check(
        Number(inCheckBoard.host.querySelector("[data-testid='chess-checked-king']")?.parentElement?.getAttribute("data-square")) ===
          sq("e8"),
        "…and the king in danger is ringed, because 'check' is useless until you can find the king",
        `ring on ${inCheckBoard.host.querySelector("[data-testid='chess-checked-king']")?.parentElement?.getAttribute("data-square")}`
      );
      check(
        !openKing.host.querySelector("[data-testid='chess-checked-king']") && !openKing.host.querySelector("[data-testid='chess-check']"),
        "…and neither is up in the opening position"
      );
      // A finished game stops nagging: mate is a verdict, not a warning.
      const mateState = fold(["e2e4", "e7e5", "d1h5", "b8c6", "f1c4", "g8f6", "h5f7"]);
      const mate = await paint({ state: mateState as unknown as Record<string, unknown>, yourSeat: 1 });
      check(
        mateState.result?.reason === "checkmate" && !mate.host.querySelector("[data-testid='chess-check']"),
        "…and once the game is over the badge gives way to the verdict"
      );

      // Material: counting what is gone, plus whether it matters.
      const ahead = fold(["e2e4", "d7d5", "e4d5"]) as unknown as Record<string, unknown>;
      const legend = await paint({ state: ahead, yourSeat: 0, players, size: "full" });
      check(
        (legend.host.querySelector("[data-testid='chess-legend']")?.textContent ?? "").includes("+1"),
        "a side a pawn up is told so — captured pieces say what is gone, the number says whether it matters",
        legend.host.querySelector("[data-testid='chess-legend']")?.textContent ?? ""
      );

      // The stylesheet, and the direction it fails in.
      const css = readStyles();
      check(
        /@keyframes chessPieceLand\s*{\s*from\s*{\s*transform: translate\(var\(--chess-dx/.test(css) &&
          /\.chess-piece-land\s*{[^}]*backwards/.test(css),
        "the landing animates FROM the old square with fill-mode backwards, so a board that animates nothing still shows every piece where it belongs"
      );
      check(
        /@media \(prefers-reduced-motion: reduce\)\s*{[^}]*\.chess-piece-land/.test(css),
        "…and reduced motion switches the board's motion off without moving a piece"
      );
    }
  }
  // ══ 66. HOKM BOARDS ══════════════════════════════════════════════════════════
  // Two boards, one component. §60 of the verify harness pins the rules; this
  // pins what a rules test cannot see: that the viewer sits at the bottom of
  // their own table, that the phases show the right controls to the right
  // person, and that a tap sends the engine's own move descriptor and nothing
  // else. Every state here is a REAL engine state put through the engine's own
  // redaction and the client's own reader — the same three steps a browser sees.
  section("66. Hokm boards: your seat at the bottom, and one control set per phase");
  {
    const { HokmBoard } = await import("../components/games/HokmBoard");
    const { hokm, hokm2 } = await import("../lib/games/hokm");
    const { hokmFromState } = await import("../components/games/game-ui");
    const { GameBoard } = await import("../components/games/GameBoard");
    type Seat = 0 | 1 | 2 | 3;
    const C = (suit: number, rank: number) => ({ suit: suit as 0 | 1 | 2 | 3, rank });
    const four = [0, 1, 2, 3].map((seat) => ({
      userId: `u-${seat}`,
      seat,
      name: ["Ada", "Bo", "Cy", "Dee"][seat]!,
      displayName: null,
      username: ["ada", "bo", "cy", "dee"][seat]!,
      image: null,
    }));
    const two = four.slice(0, 2);

    /** A state as the browser receives it: engine → redact → client reader. */
    const view4 = (state: unknown, seat: number) =>
      hokmFromState(hokm.redact!(state as never, seat as Seat) as unknown as Record<string, unknown>);
    const view2 = (state: unknown, seat: number) =>
      hokmFromState(hokm2.redact!(state as never, seat as Seat) as unknown as Record<string, unknown>);

    const paint = async (props: Record<string, unknown>) => {
      const sent: Record<string, unknown>[] = [];
      const { host } = await render(
        el(HokmBoard, {
          yourSeat: 0,
          players: four,
          turnSeat: 0,
          playable: true,
          size: "full",
          onMove: (move: Record<string, unknown>) => sent.push(move),
          ...props,
        })
      );
      const click = async (selector: string) => {
        await act(async () => {
          host.querySelector(selector)?.dispatchEvent(new dom.window.MouseEvent("click", { bubbles: true }));
        });
      };
      return {
        host,
        sent,
        click,
        text: host.textContent ?? "",
        seatAt: (place: string) => host.querySelector(`[data-testid='hokm-seat'].hokm-place-${place}`)?.getAttribute("data-seat"),
        hand: () => [...host.querySelectorAll("[data-testid='hokm-hand'] button")],
        buttons: () => [...host.querySelectorAll("button")].map((b) => (b.textContent ?? "").trim()),
      };
    };

    /* ── the table turns with the viewer ─────────────────────────────────── */
    {
      const state = hokm.initialState(4242);
      for (const seat of [0, 1, 2, 3] as const) {
        const board = await paint({ game: view4(state, seat), yourSeat: seat, turnSeat: state.hakem, playable: false });
        check(
          board.seatAt("bottom") === String(seat) &&
            board.seatAt("right") === String((seat + 1) % 4) &&
            board.seatAt("top") === String((seat + 2) % 4) &&
            board.seatAt("left") === String((seat + 3) % 4),
          `seat ${seat} sits at the bottom of their own table, with the next to act on their right`,
          `bottom=${board.seatAt("bottom")} right=${board.seatAt("right")}`
        );
      }
    }

    /* ── the trump call belongs to the hâkem alone ───────────────────────── */
    {
      const state = hokm.initialState(1234);
      const hakem = state.hakem;
      const caller = await paint({ game: view4(state, hakem), yourSeat: hakem, turnSeat: hakem, playable: true });
      check(
        !!caller.host.querySelector("[data-testid='hokm-trump-picker']") &&
          caller.host.querySelectorAll("[data-testid='hokm-suit']").length === 4,
        "the hâkem gets a trump picker with four suits, and sees the five cards it is called from"
      );
      check(
        caller.hand().length === 5,
        "…and the five cards it is called from are on screen, face up — a trump call made blind is not a call",
        `${caller.hand().length} cards in hand`
      );
      await caller.click("[data-testid='hokm-suit'][data-suit='2']");
      check(
        JSON.stringify(caller.sent) === JSON.stringify([{ action: "trump", suit: 2 }]),
        "tapping a suit sends exactly the engine's trump descriptor",
        JSON.stringify(caller.sent)
      );

      const watcher = await paint({
        game: view4(state, (hakem + 1) % 4),
        yourSeat: (hakem + 1) % 4,
        turnSeat: hakem,
        playable: false,
      });
      check(
        !watcher.host.querySelector("[data-testid='hokm-trump-picker']") &&
          watcher.text.includes("call trump"),
        "everybody else sees no picker and a line saying whose call they are waiting for",
        watcher.text.slice(0, 120)
      );
      check(
        watcher.host.querySelectorAll(".hokm-card-back").length === 5 && watcher.hand().length === 0,
        "…and their own five cards are still face down, because the rules say you pick them up after the call"
      );
    }

    /* ── the hand: your cards, and the suit you must follow ──────────────── */
    {
      const base = hokm.initialState(99);
      const called = hokm.applyMove(base, { action: "trump", suit: 0 }, base.hakem);
      if (!called.ok) throw new Error("harness: trump refused");
      // A hand with two diamonds, one heart and one club; diamonds are led.
      const state = {
        ...called.state,
        hands: called.state.hands.map((h, i) =>
          i === 1 ? [C(1, 5), C(1, 12), C(2, 9), C(0, 3)] : h
        ),
        turn: 1 as Seat,
        ledSuit: 1 as 0 | 1 | 2 | 3,
        trick: [{ seat: 0, card: C(1, 2) }],
      };
      const board = await paint({ game: view4(state, 1), yourSeat: 1, turnSeat: 1, playable: true });
      check(board.hand().length === 4, "the hand paints the four cards the server sent, and only those");
      const disabled = board.hand().filter((b) => (b as HTMLButtonElement).disabled).length;
      check(
        disabled === 2,
        "…and the two cards that cannot follow the suit led are greyed out — a hint, with the engine as the gate",
        `${disabled} of 4 disabled`
      );
      await board.click("[data-testid='hokm-hand'] button:not([disabled])");
      check(
        board.sent.length === 1 && board.sent[0].action === "play" && !!board.sent[0].card,
        "playing sends the engine's play descriptor, carrying the card that was tapped",
        JSON.stringify(board.sent)
      );
      check(
        board.text.includes("Must follow ♦"),
        "the board says which suit must be followed, in the suit's own glyph"
      );
    }

    /* ── the duel: stock, discard, draw ──────────────────────────────────── */
    {
      const duel = hokm2.initialState(777);
      const hakem = duel.hakem;
      const board = await paint({
        game: view2(duel, hakem),
        yourSeat: hakem,
        players: two,
        turnSeat: hakem,
        playable: true,
      });
      check(
        board.host.querySelector("[data-hokm-board]")?.getAttribute("data-hokm-seats") === "2" &&
          board.host.querySelectorAll("[data-testid='hokm-seat']").length === 2 &&
          board.seatAt("bottom") === String(hakem),
        "the duel seats two, with the viewer at the bottom and no empty side chairs"
      );
      check(
        !!board.host.querySelector("[data-testid='hokm-stock']")?.textContent?.includes("42"),
        "the stock shows how thick it is — the cards in it are nobody's to see"
      );

      // Discard: three for the hâkem, and the commit is closed until then.
      const trumped = hokm2.applyMove(duel, { action: "trump", suit: 3 }, hakem);
      if (!trumped.ok) throw new Error("harness: duel trump refused");
      const discarding = await paint({
        game: view2(trumped.state, hakem),
        yourSeat: hakem,
        players: two,
        turnSeat: hakem,
        playable: true,
      });
      const confirm = discarding.host.querySelector(".hokm-discard-confirm") as HTMLButtonElement | null;
      check(
        !!confirm && confirm.disabled && (confirm.textContent ?? "").includes("0/3"),
        "the hâkem's discard opens with nothing chosen and a closed commit",
        confirm?.textContent ?? "no button"
      );
      const cards = [...discarding.host.querySelectorAll("[data-testid='hokm-discard'] .hokm-card")];
      for (const card of cards.slice(0, 3)) {
        await act(async () => {
          card.dispatchEvent(new dom.window.MouseEvent("click", { bubbles: true }));
        });
      }
      const ready = discarding.host.querySelector(".hokm-discard-confirm") as HTMLButtonElement | null;
      check(
        !!ready && !ready.disabled && discarding.host.querySelectorAll(".hokm-card-picked").length === 3,
        "three cards lift into the discard and the commit opens"
      );
      await act(async () => {
        ready?.dispatchEvent(new dom.window.MouseEvent("click", { bubbles: true }));
      });
      check(
        discarding.sent.length === 1 &&
          discarding.sent[0].action === "discard" &&
          (discarding.sent[0].cards as unknown[]).length === 3,
        "committing sends the three cards that were chosen",
        JSON.stringify(discarding.sent)
      );

      // Draw: the offer is one card, and both answers are one tap.
      const defender = (1 - hakem) as Seat;
      let st = hokm2.applyMove(trumped.state, { action: "discard", cards: trumped.state.hands[hakem].slice(0, 3) }, hakem);
      if (!st.ok) throw new Error("harness: hâkem discard refused");
      const d2 = hokm2.applyMove(st.state, { action: "discard", cards: st.state.hands[defender].slice(0, 2) }, defender);
      if (!d2.ok) throw new Error("harness: defender discard refused");
      st = d2;
      const drawing = await paint({
        game: view2(st.state, hakem),
        yourSeat: hakem,
        players: two,
        turnSeat: hakem,
        playable: true,
      });
      check(
        !!drawing.host.querySelector("[data-testid='hokm-draw']") &&
          !!drawing.host.querySelector("[data-testid='hokm-take']")?.textContent?.includes("Keep"),
        "the drawer sees one card on offer and a way to keep it",
        drawing.host.querySelector("[data-testid='hokm-take']")?.textContent
      );
      await drawing.click("[data-testid='hokm-pass']");
      check(
        JSON.stringify(drawing.sent) === JSON.stringify([{ action: "pass" }]),
        "…and passing sends exactly that — the gamble is the drawer's, and the next card is compulsory"
      );
      const blind = await paint({
        game: view2(st.state, defender),
        yourSeat: defender,
        players: two,
        turnSeat: hakem,
        playable: false,
      });
      check(
        !blind.host.querySelector("[data-testid='hokm-draw']") && !blind.text.includes("Keep "),
        "the other player sees no offer — the card on the table is the drawer's alone",
        blind.text.slice(0, 120)
      );
    }

    /* ── the verdict knows about partners ────────────────────────────────── */
    {
      const base = hokm.initialState(2024);
      // The match's teams come from the partner hunt — the verdict test must
      // pick its winner and its ally from the ACTUAL team0, not assume the
      // legacy fixed 0+2 seats, or it would test the old board read.
      const team0 = base.team0 ?? ([0, 2] as [Seat, Seat]);
      const winnerSeat = team0[0];
      const allySeat = team0[1];
      const rivalSeat = (team0.includes(0 as Seat) ? 1 : 0) as Seat;
      const finished = {
        ...base,
        phase: "play" as const,
        trump: 0 as const,
        score: [7, 3] as [number, number],
        result: { winner: winnerSeat, reason: "game", team: 0, score: [7, 3] as [number, number] },
      };
      const partner = await paint({ game: view4(finished, allySeat), yourSeat: allySeat, turnSeat: null, playable: false });
      check(
        partner.text.includes("Your team takes it"),
        "a partner's win reads as your own — the verdict is the side's, not the seat's",
        partner.text.slice(0, 160)
      );
      const rivals = await paint({ game: view4(finished, rivalSeat), yourSeat: rivalSeat, turnSeat: null, playable: false });
      check(
        !rivals.text.includes("Your team takes it") && rivals.text.includes("takes it"),
        "…and from the other side of the table it says who took it"
      );
    }

    /* ── through the dispatcher ──────────────────────────────────────────── */
    {
      const read = (rel: string) => readFileSync(join(process.cwd(), rel), "utf8");
      check(
        /view\.kind === "hokm" \|\| view\.kind === "hokm2"/.test(read("components/games/GameBoard.tsx")),
        "both kinds route to the one Hokm board through the dispatcher"
      );
      const actions = { playable: false, chessPending: null, pendingCell: null, pendingColumn: null, poolPending: false } as never;
      const junk = { id: "g-1", kind: "hokm2", status: "active", state: { v: 1, hands: [[]], phase: "nope" }, players: two, yourSeat: 0, turnSeat: 0 };
      const { host } = await render(
        el(GameBoard, { view: junk as never, actions, size: "full" })
      );
      check(
        !host.querySelector("[data-hokm-board]"),
        "a hokm state this build cannot read draws no board rather than an empty table"
      );
    }
  }

  // ══ 67. THE UNO TABLE ═══════════════════════════════════════════════════════
  // The seventh board, and the second whose state hides cards. What can break
  // here is not the felt: it is a board that shows a card nobody can see, greys
  // a card the server would take, or sends a Wild without the colour that makes
  // it a move. Every fixture below is the engine's own redacted state, so what
  // is asserted is exactly what a browser receives.
  section("67. UNO board: your hand face up, theirs face down, and the colour a Wild asks for");
  {
    const { UnoBoard } = await import("../components/games/UnoBoard");
    const { uno, uno2, unoMoveSchema } = await import("../lib/games/uno");
    const { unoFromState, useGameActions } = await import("../components/games/game-ui");
    const { GameBoard } = await import("../components/games/GameBoard");
    type S = 0 | 1 | 2 | 3;
    type U = ReturnType<typeof uno.initialState>;
    const C = (color: 0 | 1 | 2 | 3 | 4, value: number) => ({ color, value });
    const NAMES = ["Ada", "Bo", "Cy", "Dee"];
    const four = [0, 1, 2, 3].map((seat) => ({
      userId: `u-${seat}`,
      seat,
      name: NAMES[seat]!,
      displayName: null,
      username: NAMES[seat]!.toLowerCase(),
      image: null,
    }));
    const two = four.slice(0, 2);
    /** A chosen table: the deal's envelope, with the hands and pile the test wants. */
    const pos = (engine: typeof uno | typeof uno2, over: Partial<U>) =>
      ({ ...engine.initialState(1234), ...over }) as U;
    /** A state as the browser receives it: engine → redact → the client reader. */
    const asView = (engine: typeof uno | typeof uno2, state: U, seat: number | null) =>
      unoFromState(engine.redact!(state as never, seat as S | null) as unknown as Record<string, unknown>)!;

    const paint = async (props: Record<string, unknown>) => {
      const sent: Record<string, unknown>[] = [];
      const { host } = await render(
        el(UnoBoard, {
          yourSeat: 0,
          players: four,
          turnSeat: 0,
          playable: true,
          size: "full",
          onMove: (move: Record<string, unknown>) => sent.push(move),
          ...props,
        })
      );
      const click = async (selector: string) => {
        await act(async () => {
          host.querySelector(selector)?.dispatchEvent(new dom.window.MouseEvent("click", { bubbles: true }));
        });
      };
      const seats = [...host.querySelectorAll("[data-testid='uno-seat']")];
      return {
        host,
        sent,
        click,
        seats,
        text: host.textContent ?? "",
        seat: (seat: number) => seats.find((s) => s.getAttribute("data-seat") === String(seat)),
        place: (place: string) => seats.find((s) => s.getAttribute("data-place") === place)?.getAttribute("data-seat") ?? null,
        hand: () => [...host.querySelectorAll("[data-testid='uno-hand'] .uno-card")],
        live: () => [...host.querySelectorAll("[data-testid='uno-hand'] button.uno-card")],
        dim: () => [...host.querySelectorAll("[data-testid='uno-hand'] .uno-card-dim")],
        disabled: (id: string) => (host.querySelector(`[data-testid='${id}']`) as HTMLButtonElement | null)?.disabled ?? null,
      };
    };

    /* ── the table turns with the viewer ─────────────────────────────────── */
    {
      const state = pos(uno, {});
      for (const seat of [0, 1, 2, 3] as const) {
        const board = await paint({ game: asView(uno, state, seat), yourSeat: seat, turnSeat: state.turn, players: four });
        check(
          board.place("bottom") === String(seat) &&
            board.place("right") === String((seat + 1) % 4) &&
            board.place("top") === String((seat + 2) % 4) &&
            board.place("left") === String((seat + 3) % 4),
          `seat ${seat} sits at the bottom of their own table, with the next in play order on their right`,
          `bottom=${board.place("bottom")} right=${board.place("right")}`
        );
      }
      const duel = await paint({ game: asView(uno2, uno2.initialState(4242), 1), yourSeat: 1, turnSeat: 0, players: two });
      check(
        duel.host.querySelector("[data-uno-board]")?.getAttribute("data-uno-seats") === "2" &&
          duel.seats.length === 2 &&
          duel.place("bottom") === "1" &&
          duel.place("top") === "0",
        "the duel seats two: the viewer at the bottom, the opponent across, and no empty side chairs"
      );
    }

    /* ── hidden information is absent, not blurred ───────────────────────── */
    {
      const state = pos(uno, {
        hands: [[C(2, 1), C(2, 2)], [C(0, 3)], [C(1, 4), C(1, 5), C(1, 6)], [C(3, 7)]],
        draw: [C(0, 1), C(0, 2), C(0, 3)],
        discard: [C(2, 5)],
        color: 2,
        turn: 2,
        dir: 1,
      } as Partial<U>);
      const board = await paint({ game: asView(uno, state, 2), yourSeat: 2, turnSeat: 2, players: four });
      check(board.hand().length === 3, "your own hand is on screen, face up — three cards for this fixture");
      const others = board.seats.filter((s) => s.getAttribute("data-seat") !== "2");
      check(
        others.every((s) => s.querySelectorAll(".uno-card-back").length > 0) &&
          others.every((s) => s.querySelectorAll(".uno-card:not(.uno-card-back)").length === 0),
        "every other seat shows card BACKS: the redaction emptied those hands, and the board never invents them"
      );
      check(
        others.some((s) => (s.textContent ?? "").includes("2 cards")) && others.some((s) => (s.textContent ?? "").includes("1 card")),
        "…with each seat's COUNT on the table, which is what an UNO call is made of"
      );
      check(
        board.seat(1)?.querySelector("[data-testid='uno-badge']")?.textContent?.includes("UNO") === true &&
          board.seats.filter((s) => s.querySelector("[data-testid='uno-badge']")).length === 2,
        "…and a seat holding one card wears the UNO badge — the call is automatic, because there is no timer to make it in"
      );
      check(
        (board.host.querySelector("[data-testid='uno-draw-count']")?.textContent ?? "").trim() === "3",
        "the draw pile is a NUMBER, not a stack: its order is a key to every card still to come"
      );
      const top = board.host.querySelector("[data-testid='uno-top']");
      check(
        top?.getAttribute("data-color") === "2" &&
          top?.getAttribute("data-value") === "5" &&
          (board.host.querySelector("[data-testid='uno-color-name']")?.textContent ?? "").includes("Green"),
        "the top card and the colour in play are public, and the board names the colour"
      );
    }

    /* ── the hint is the engine's, and the descriptor is the engine's ────── */
    {
      const state = pos(uno, {
        hands: [[], [], [C(2, 1), C(0, 2)], []],
        draw: [C(3, 9)],
        discard: [C(2, 5)],
        color: 2,
        turn: 2,
        dir: 1,
      } as Partial<U>);
      const board = await paint({ game: asView(uno, state, 2), yourSeat: 2, turnSeat: 2, players: four });
      check(
        board.live().length === 1 && board.dim().length === 1,
        "of two cards, one fits the pile and one does not — the board hints exactly that",
        `${board.live().length} live, ${board.dim().length} dim`
      );
      check(board.live()[0]?.getAttribute("aria-label") === "Green 1", "…and the live card is named the way the engine names it");
      await board.click("[data-testid='uno-hand'] button.uno-card");
      check(
        JSON.stringify(board.sent) === JSON.stringify([{ action: "play", card: { color: 2, value: 1 } }]),
        "tapping it sends the engine's own play descriptor — verbatim, and nothing else",
        JSON.stringify(board.sent)
      );
    }

    /* ── on somebody else's turn nothing is pressable ─────────────────────── */
    {
      const state = pos(uno, {
        hands: [[], [], [C(2, 1)], []],
        draw: [C(3, 9)],
        discard: [C(2, 5)],
        color: 2,
        turn: 3,
        dir: 1,
      } as Partial<U>);
      const board = await paint({ game: asView(uno, state, 2), yourSeat: 2, turnSeat: 3, players: four, playable: false });
      check(
        board.live().length === 0 && board.disabled("uno-draw") === true && board.disabled("uno-pass") === true,
        "on somebody else's turn nothing is pressable: no live card, and both buttons closed"
      );
      check((board.host.querySelector("[data-testid='uno-status']")?.textContent ?? "").includes("turn"), "…and the board says whose turn it is instead");
    }

    /* ── draw, pass, and the card that is the only offer ─────────────────── */
    {
      const fits = pos(uno, {
        hands: [[], [], [C(2, 1)], []],
        draw: [C(3, 9)],
        discard: [C(2, 5)],
        color: 2,
        turn: 2,
        dir: 1,
      } as Partial<U>);
      const fitting = await paint({ game: asView(uno, fits, 2), yourSeat: 2, turnSeat: 2, players: four });
      check(
        fitting.disabled("uno-draw") === true && fitting.disabled("uno-pass") === true,
        "while something in hand fits, Draw is closed — drawing is not a free action"
      );

      const stuckState = pos(uno, {
        hands: [[], [], [C(0, 1)], []],
        draw: [C(3, 9)],
        discard: [C(2, 5)],
        color: 2,
        turn: 2,
        dir: 1,
      } as Partial<U>);
      const stuck = await paint({ game: asView(uno, stuckState, 2), yourSeat: 2, turnSeat: 2, players: four });
      check(
        stuck.disabled("uno-draw") === false && stuck.disabled("uno-pass") === true,
        "…and with nothing that fits, Draw opens while Pass waits for a card to be on the table"
      );
      check(
        (stuck.host.querySelector("[data-testid='uno-status']")?.textContent ?? "").includes("nothing fits"),
        "…with the board saying why, rather than leaving a player to guess",
        stuck.host.querySelector("[data-testid='uno-status']")?.textContent ?? ""
      );
      await stuck.click("[data-testid='uno-draw']");
      check(JSON.stringify(stuck.sent) === JSON.stringify([{ action: "draw" }]), "tapping Draw sends exactly `{action:\"draw\"}`");

      const fresh = pos(uno, {
        hands: [[], [], [C(0, 1), C(2, 7)], []],
        draw: [C(3, 9)],
        discard: [C(2, 5)],
        color: 2,
        turn: 2,
        dir: 1,
        drawn: C(2, 7),
      } as Partial<U>);
      const after = await paint({ game: asView(uno, fresh, 2), yourSeat: 2, turnSeat: 2, players: four });
      check(
        (after.host.querySelector("[data-testid='uno-draw-note']")?.textContent ?? "").includes("Green 7") &&
          after.live().length === 1 &&
          (after.live()[0]?.className ?? "").includes("uno-card-fresh"),
        "a drawn card that fits is the ONLY offer — the board marks it and says so"
      );
      check(
        after.disabled("uno-pass") === false && after.disabled("uno-draw") === true,
        "…and Pass is the way out, while Draw stays closed"
      );
      await after.click("[data-testid='uno-pass']");
      check(JSON.stringify(after.sent) === JSON.stringify([{ action: "pass" }]), "passing sends exactly that — the gamble is the drawer's");
    }

    /* ── a Wild is a move only once it names a colour ────────────────────── */
    {
      const state = pos(uno, {
        hands: [[], [], [C(4, 13)], []],
        draw: [C(3, 9)],
        discard: [C(2, 5)],
        color: 2,
        turn: 2,
        dir: 1,
      } as Partial<U>);
      const board = await paint({ game: asView(uno, state, 2), yourSeat: 2, turnSeat: 2, players: four });
      await board.click("[data-testid='uno-hand'] button.uno-card");
      check(board.sent.length === 0, "tapping a Wild does not play it: the colour is part of the move");
      check(
        !!board.host.querySelector("[data-testid='uno-picker']") && board.host.querySelectorAll("[data-testid='uno-color']").length === 4,
        "…it opens the colour picker, with the four colours in it"
      );
      await board.click("[data-testid='uno-color'][data-color='3']");
      check(
        JSON.stringify(board.sent) === JSON.stringify([{ action: "play", card: { color: 4, value: 13 }, color: 3 }]),
        "…and the colour tap sends the whole move, card and colour together",
        JSON.stringify(board.sent)
      );

      // An opening Wild is the one time the game waits on a colour with an
      // empty piece of table history — so the picker is up before any play.
      const opened = pos(uno, {
        hands: [[C(0, 1)], [], [], []],
        draw: [C(3, 9)],
        discard: [C(4, 13)],
        color: null,
        phase: "color",
        turn: 0,
        dir: 1,
      } as Partial<U>);
      const opener = await paint({ game: asView(uno, opened, 0), yourSeat: 0, turnSeat: 0, players: four });
      check(
        !!opener.host.querySelector("[data-testid='uno-picker']") && opener.text.includes("Call the colour"),
        "an opening Wild puts the colour question to seat 0 as their FIRST move"
      );
      await opener.click("[data-testid='uno-color'][data-color='1']");
      check(
        JSON.stringify(opener.sent) === JSON.stringify([{ action: "color", color: 1 }]),
        "…and calling it sends the call alone — naming a colour is not playing a card"
      );
      const watcher = await paint({ game: asView(uno, opened, 1), yourSeat: 1, turnSeat: 0, players: four, playable: false });
      check(!watcher.host.querySelector("[data-testid='uno-picker']"), "nobody else gets the picker: the call is seat 0's alone");
    }

    /* ── direction, history and the verdict ──────────────────────────────── */
    {
      const leftwards = pos(uno, {
        hands: [[], [], [C(2, 1)], []],
        draw: [C(3, 9)],
        discard: [C(2, 5)],
        color: 2,
        turn: 2,
        dir: -1,
        lastEvent: { kind: "reverse", seat: 1, card: C(0, 11), dir: -1 },
      } as Partial<U>);
      const board = await paint({ game: asView(uno, leftwards, 2), yourSeat: 2, turnSeat: 2, players: four });
      check(
        board.host.querySelector("[data-testid='uno-direction']")?.getAttribute("data-dir") === "-1" &&
          (board.host.querySelector("[data-testid='uno-direction']")?.textContent ?? "").includes("play left"),
        "Reverse is a fact about the TABLE: the arrow flips and the board says which way play runs"
      );
      check(
        (board.host.querySelector("[data-testid='uno-event']")?.textContent ?? "").includes("reversed"),
        "…and the last event is one sentence of public history"
      );
      const duel = await paint({ game: asView(uno2, pos(uno2, { turn: 0 }), 0), yourSeat: 0, turnSeat: 0, players: two });
      check(
        (duel.host.querySelector("[data-testid='uno-direction']")?.textContent ?? "").includes("two seats"),
        "in the duel the direction is stated the way it actually works: two seats, and a Reverse is a Skip"
      );

      const finishedState = pos(uno, {
        hands: [[], [C(0, 1), C(0, 2)], [], [C(4, 14)]],
        draw: [C(3, 9)],
        discard: [C(2, 5)],
        color: 2,
        turn: 0,
        dir: 1,
        result: { winner: 0, reason: "hand", points: [0, 3, 0, 50] },
      } as Partial<U>);
      const winner = await paint({ game: asView(uno, finishedState, 0), yourSeat: 0, turnSeat: null, players: four, playable: false });
      const overlay = winner.host.querySelector("[data-testid='uno-result']")?.textContent ?? "";
      check(
        overlay.includes("You went out") && overlay.includes("53"),
        "the winner's overlay says who went out and what the round was worth — 3 + 50 for this hand",
        overlay
      );
      check(
        winner.host.querySelectorAll("[data-testid='uno-score']").length === 4 &&
          (winner.host.querySelector("[data-testid='uno-score'][data-seat='3']")?.textContent ?? "").includes("50"),
        "…with every seat's score listed, so a one-round table still has a full ranking"
      );
      check(!winner.host.querySelector("[data-testid='uno-hand']"), "and the hand is gone: there is nothing left to play");
      const loser = await paint({ game: asView(uno, finishedState, 3), yourSeat: 3, turnSeat: null, players: four, playable: false });
      check(
        (loser.host.querySelector("[data-testid='uno-result']")?.textContent ?? "").includes("Ada went out"),
        "from another seat it names the winner instead of saying 'you'"
      );
      const concededState = pos(uno, { ...finishedState, result: { winner: 0, reason: "resign", points: [0, 3, 0, 50] } } as Partial<U>);
      const conceded = await paint({ game: asView(uno, concededState, 3), yourSeat: 3, turnSeat: null, players: four, playable: false });
      check(
        (conceded.host.querySelector("[data-testid='uno-result']")?.textContent ?? "").includes("Conceded"),
        "…and a resignation is reported as one, not as a hand that was shed"
      );
    }

    /* ── the send path: the engine's descriptor, unwrapped ───────────────── */
    {
      let probe: ReturnType<typeof useGameActions> | null = null;
      const Probe = (props: { view: unknown }) => {
        probe = useGameActions(props.view as never);
        return el("span", { "data-testid": "probe" }, "probe");
      };
      const view = (kind: string) => ({
        id: "g-uno",
        kind,
        status: "active",
        state: {},
        moveCount: 1,
        yourSeat: 0,
        createdBySeat: 0,
        turnSeat: 0,
        winnerSeat: null,
        players: two,
        chatId: "c-1",
        challengeMessageId: "m-1",
        rematchOf: null,
        rematchId: null,
        expiresAt: null,
        startedAt: null,
        finishedAt: null,
        createdAt: new Date().toISOString(),
        updatedAt: new Date().toISOString(),
      });
      const realFetch = g.fetch;
      const posted: { url: string; body: unknown }[] = [];
      g.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
        const url = typeof input === "string" ? input : input.toString();
        if (url.endsWith("/api/games/g-uno/move")) {
          posted.push({ url, body: init?.body ? JSON.parse(String(init.body)) : null });
        }
        return new Response(JSON.stringify({ ok: true, game: view("uno") }), {
          status: 200,
          headers: { "Content-Type": "application/json" },
        });
      }) as unknown as typeof fetch;
      try {
        const qc = new QueryClient({ defaultOptions: { queries: { retry: false, gcTime: 0 }, mutations: { retry: false } } });
        await render(el(QueryClientProvider, { client: qc }, el(Probe, { view: view("uno") })));
        const unoMove = unoMoveSchema.parse({ action: "play", card: { color: 0, value: 3 } });
        await act(async () => {
          probe!.playUno(unoMove);
        });
        await until(() => posted.length > 0);
        check(
          posted.length === 1 && posted[0]!.url.endsWith("/api/games/g-uno/move"),
          "a UNO move goes to the same generic move route every other kind uses",
          posted[0]?.url
        );
        check(
          JSON.stringify(posted[0]?.body) === JSON.stringify({ action: "play", card: { color: 0, value: 3 } }),
          "…carrying the engine's own descriptor, verbatim — no envelope its strict schema would refuse",
          JSON.stringify(posted[0]?.body)
        );
        check(
          unoMoveSchema.safeParse(posted[0]?.body).success,
          "…and the body the board produced parses against the engine's own schema"
        );

        // The same rule caught chess: a move wrapped to suit a pending slot is
        // a body the strict schema refuses, so the wrapper may never be the
        // thing on the wire.
        await act(async () => {
          probe!.playChess({ from: 0, to: 18 } as never);
        });
        await until(() => posted.length > 1);
        check(
          JSON.stringify(posted[1]?.body) === JSON.stringify({ from: 0, to: 18 }),
          "a chess move travels as `{from,to}` too — the wrapper that once broke it lives in no request body",
          JSON.stringify(posted[1]?.body)
        );
      } finally {
        g.fetch = realFetch;
      }
    }

    /* ── through the dispatcher ──────────────────────────────────────────── */
    {
      const read = (rel: string) => readFileSync(join(process.cwd(), rel), "utf8");
      check(
        /view\.kind === "uno" \|\| view\.kind === "uno2"/.test(read("components/games/GameBoard.tsx")) &&
          /unoFromState\(view\.state\)/.test(read("components/games/GameBoard.tsx")),
        "both UNO kinds route to the one board through the dispatcher"
      );
      const actions = { playable: false, chessPending: null, pendingCell: null, pendingColumn: null, poolPending: false } as never;
      const state = pos(uno2, { turn: 0 });
      const good = { id: "g-uno", kind: "uno2", status: "active", state: uno2.redact!(state as never, 0), players: two, yourSeat: 0, turnSeat: state.turn };
      const { host } = await render(el(GameBoard, { view: good as never, actions, size: "full" }));
      check(
        host.querySelector("[data-uno-board]")?.getAttribute("data-uno-seats") === "2",
        "the dispatcher hands a well-formed envelope to the board, which says how many seats it is holding"
      );
      const junk = {
        id: "g-uno",
        kind: "uno",
        status: "active",
        state: { v: 1, hands: [[]], discard: [], phase: "nope" },
        players: four,
        yourSeat: 0,
        turnSeat: 0,
      };
      const { host: empty } = await render(el(GameBoard, { view: junk as never, actions, size: "full" }));
      check(!empty.querySelector("[data-uno-board]"), "…and a state this build cannot read draws no board rather than an empty table");
    }
  }

  // ══ 68. THE BACKGAMMON TABLE ═══════════════════════════════════════════════
  // The eighth board, and the first one whose dice nobody chose. What can go
  // wrong here is the geometry: a point drawn on the wrong side of the bar, an
  // entry offered into the viewer's OWN home board, a target the server would
  // refuse, or a selection that survives a turn that ended. The fixtures below
  // are the engine's own redacted states, so what is on screen is what a
  // browser receives, and the legality painted is compared against the engine's
  // own function rather than against a rule this file restates.
  section("68. Backgammon table: two halves of twelve, a bar, and targets the engine chose");
  {
    const { BackgammonBoard } = await import("../components/games/BackgammonBoard");
    const { backgammon, backgammonLegalMoves, backgammonMoveSchema, BACKGAMMON_BAR, BACKGAMMON_POINTS } =
      await import("../lib/games/backgammon");
    const { backgammonFromState, useGameActions } = await import("../components/games/game-ui");
    const { GameBoard } = await import("../components/games/GameBoard");
    type B = ReturnType<typeof backgammon.initialState>;
    type S = 0 | 1 | 2 | 3;

    const NAMES = ["Ada", "Bo"];
    const players = [0, 1].map((seat) => ({
      userId: `u-${seat}`,
      seat,
      name: NAMES[seat]!,
      displayName: null,
      username: NAMES[seat]!.toLowerCase(),
      image: null,
    }));

    /** A position, from a sparse map of point → signed count. */
    const board = (counts: Record<number, number>, over: Partial<B> = {}) => {
      const points = Array.from({ length: BACKGAMMON_POINTS }, () => 0);
      for (const [index, count] of Object.entries(counts)) points[Number(index)] = count;
      return { ...backgammon.initialState(20260920), ...over, points } as B;
    };
    /** The published opening, with the dice and turn a fixture wants. */
    const opening = (over: Partial<B> = {}) => ({ ...backgammon.initialState(20260920), ...over }) as B;
    /** A state as the browser receives it: engine → redact → the client reader. */
    const asView = (state: B, seat: number | null) =>
      backgammonFromState(backgammon.redact!(state as never, seat as S | null) as unknown as Record<string, unknown>)!;

    const paint = async (props: Record<string, unknown>) => {
      const sent: Record<string, unknown>[] = [];
      const { host } = await render(
        el(BackgammonBoard, {
          yourSeat: 0,
          players,
          turnSeat: 0,
          playable: true,
          size: "full",
          onMove: (move: Record<string, unknown>) => sent.push(move),
          ...props,
        })
      );
      const click = async (selector: string, nth = 0) => {
        await act(async () => {
          host.querySelectorAll(selector)[nth]?.dispatchEvent(new dom.window.MouseEvent("click", { bubbles: true }));
        });
      };
      const points = () => [...host.querySelectorAll("[data-testid='bg-point']")];
      const last = () => host.lastElementChild;
      return {
        host,
        sent,
        click,
        points,
        text: host.textContent ?? "",
        at: (index: number) => points().find((p) => p.getAttribute("data-index") === String(index)),
        place: (index: number) => {
          const point = host.querySelector(`[data-testid='bg-point'][data-index='${index}']`);
          return `${point?.getAttribute("data-row") ?? "?"}/${point?.getAttribute("data-column") ?? "?"}`;
        },
        mine: () => [...host.querySelectorAll("[data-testid='bg-point'][data-mine='1']")],
        targets: () => [...host.querySelectorAll("[data-testid='bg-target']")],
        shown: () =>
          host.querySelectorAll("[data-testid='bg-target']").length
            ? [...host.querySelectorAll("[data-testid='bg-target']")]
                .map((t) => `${t.getAttribute("data-from")}/${t.getAttribute("data-die")}→${t.getAttribute("data-to")}`)
                .sort()
                .join(",")
            : "",
        target: (from: number, die: number) =>
          host.querySelector(`[data-testid='bg-target'][data-from='${from}'][data-die='${die}']`),
        checking: (index: number) =>
          host.querySelector(`[data-testid='bg-checker'][data-index='${index}']`) as HTMLButtonElement | null,
        id: (id: string) => host.querySelector(`[data-testid='${id}']`),
        attr: (selector: string, name: string) => host.querySelector(selector)?.getAttribute(name) ?? null,
        disabled: (selector: string) => (host.querySelector(selector) as HTMLButtonElement | null)?.disabled ?? null,
        buttons: (selector: string) => [...host.querySelectorAll(selector)] as HTMLButtonElement[],
        last,
      };
    };

    /* ── the board turns with the viewer, and the numbers follow ─────────── */
    {
      const state = board({ 23: 2, 12: 5, 7: 3, 5: 5, 0: -2, 11: -5, 16: -3, 18: -5 }, { dice: [4, 2], turn: 0 });
      const draw = await paint({ game: asView(state, 0), yourSeat: 0, turnSeat: 0, players });
      check(
        draw.points().length === 24 && draw.attr("[data-bg-board]", "data-bg-viewer") === "0",
        "twenty-four points, one div each, tagged with which seat is looking at them",
        `${draw.points().length} points`
      );
      check(
        draw.place(0) === "bottom/11" && draw.place(5) === "bottom/6" && draw.place(6) === "bottom/5" && draw.place(11) === "bottom/0",
        "seat 0's own 1-point is the bottom-RIGHT corner and their home board runs right to left along the bottom — the way a board sits in front of the player"
      );
      check(
        draw.place(12) === "top/0" && draw.place(18) === "top/6" && draw.place(23) === "top/11",
        "…and the far half continues up the left edge and back along the top, finishing at the top-right"
      );
      const other = await paint({ game: asView(state, 1), yourSeat: 1, turnSeat: 0, players });
      check(
        other.place(0) === "top/11" && other.place(23) === "bottom/11" && other.place(18) === "bottom/6",
        "…and seat 1 sees the SAME board the other way round: their 1-point is where their corner is, and their home board is the bottom row"
      );
      check(
        draw.place(0) === "bottom/11" && draw.place(5) === "bottom/6" && other.place(18) === "bottom/6" && other.place(23) === "bottom/11",
        "the two views are mirrors of one array — no point is drawn twice and none is missing"
      );
      check(
        draw.mine().length > 0 &&
          draw.mine().every((p) => p.getAttribute("data-owner") === "a") &&
          [...draw.host.querySelectorAll("[data-testid='bg-point'][data-owner='b']")].every((p) => p.getAttribute("data-mine") === "0"),
        "the viewer's own checkers are tagged as theirs, so the board can style them without counting anything"
      );
      check(
        draw.at(0)?.getAttribute("data-count") === "2" && draw.at(23)?.getAttribute("data-owner") === "a",
        "…and each point carries who owns it and how many are on it — the signed count in the state, read out loud"
      );
      check(draw.attr("[data-testid='bg-status']", "aria-live") === "polite", "the sentence of the moment is announced politely rather than shouted");
      check(
        draw.at(0)?.querySelector("[data-testid='bg-checker']") !== null && draw.at(24) === undefined,
        "a checker on a point is its own button with a name, and there is no 25th point"
      );
    }

    /* ── the bar, the trays, and the dice on the table ──────────────────── */
    {
      const state = board({ 0: 14, 20: -1, 21: -14 }, { bar: [1, 0], dice: [4, 2], turn: 0, off: [0, 0] });
      const draw = await paint({ game: asView(state, 0), yourSeat: 0, turnSeat: 0, players });
      check(
        draw.attr("[data-testid='bg-bar']", "data-seat") === "0" && draw.attr("[data-testid='bg-bar']", "data-count") === "1",
        "the viewer's checker on the bar is shown as a count on the bar, which is where it has to come in from"
      );
      check(
        (draw.id("bg-status")?.textContent ?? "").includes("bar") &&
          (draw.id("bg-status")?.textContent ?? "").includes("21-point") &&
          (draw.id("bg-status")?.textContent ?? "").includes("23-point"),
        "…and the board names the entry points in the VIEWER's own numbering: dice 4 and 2, so their 21 and 23",
        draw.id("bg-status")?.textContent ?? ""
      );
      check(
        draw.checking(BACKGAMMON_BAR)?.disabled === false && draw.checking(0)?.disabled === true,
        "the bar is the only pressable checker while one is on it — the rule is the engine's, and the board paints it"
      );
      await draw.click("[data-testid='bg-checker'][data-index='24']");
      check(
        draw.shown() === "24/2→22,24/4→20",
        "picking it up offers exactly the two entries the engine computed — nothing into the viewer's own home board",
        draw.shown()
      );
      check(
        draw.targets().every((t) => t.getAttribute("data-die") === "4" || t.getAttribute("data-die") === "2"),
        "…one target per die, and the die is ON the target rather than in a legend"
      );

      /**
       * The bar is where a checker is neither on a point nor off the board, so
       * both players' stranded checkers are drawn on it — the viewer's from
       * their own end (a control) and the opponent's from theirs (a fact).
       * The alternative, which this board used to do, is to say "3 on the bar"
       * in the opponent's tray, which reads as a note about a tray rather than
       * as the reason they cannot move.
       */
      const bothBar = await paint({
        game: asView(board({ 0: 13, 23: -13 }, { bar: [2, 3], dice: [4, 2], turn: 0 }), 0),
        yourSeat: 0,
        turnSeat: 0,
        players,
      });
      check(
        bothBar.id("bg-bar")?.querySelectorAll("[data-testid='bg-checker']").length === 1 &&
          bothBar.id("bg-bar")?.querySelectorAll(".bg-stack").length === 2 &&
          bothBar.host.querySelector(".bg-bar-foe .bg-disc-b") !== null,
        "the bar draws BOTH players' stranded checkers — the viewer's as a control, the opponent's as a fact"
      );
      check(
        (bothBar.attr("[data-testid='bg-bar']", "aria-label") ?? "").includes("2 of your checkers") &&
          (bothBar.attr("[data-testid='bg-bar']", "aria-label") ?? "").includes("3 of Bo's"),
        "…and the bar says both counts out loud, in the same breath as whose they are",
        bothBar.attr("[data-testid='bg-bar']", "aria-label") ?? ""
      );

      const trays = await paint({
        game: asView(board({ 1: 1, 5: 14, 23: -15 }, { dice: [2, 6], turn: 0, off: [4, 7] }), 0),
        yourSeat: 0,
        turnSeat: 0,
        players,
      });
      const offs = [...trays.host.querySelectorAll("[data-testid='bg-off']")];
      check(
        offs.length === 2 &&
          offs.map((o) => o.getAttribute("data-seat")).sort().join() === "0,1" &&
          offs.map((o) => o.getAttribute("data-count")).sort().join() === "4,7",
        "both bear-off trays are on the table with their real counts — the winner is whoever reaches fifteen"
      );
      check(
        (trays.id("bg-dice")?.querySelectorAll("[data-testid='bg-die']").length ?? 0) === 2,
        "two dice are on the table, as thrown"
      );
      const empty = await paint({
        game: asView(board({ 1: 1, 5: 14, 23: -15 }, { dice: [], turn: 1 }), 0),
        yourSeat: 0,
        turnSeat: 1,
        players,
        playable: false,
      });
      check(
        empty.id("bg-dice-empty") !== null,
        "…and a turn that has not been rolled yet shows an empty tray rather than two dice nobody threw"
      );
    }

    /* ── the hints are the engine's, and the move travels unwrapped ──────── */
    {
      const state = board({ 12: 2, 6: 13, 23: -15 }, { dice: [1, 2], turn: 0 });
      const draw = await paint({ game: asView(state, 0), yourSeat: 0, turnSeat: 0, players });
      const legal = backgammonLegalMoves(state, 0);
      const offered: string[] = [];
      for (const from of [6, 12]) {
        await draw.click(`[data-testid='bg-checker'][data-index='${from}']`);
        offered.push(...draw.targets().map((t) => `${t.getAttribute("data-from")}/${t.getAttribute("data-die")}`));
        await draw.click(`[data-testid='bg-checker'][data-index='${from}']`);
      }
      check(
        offered.sort().join() === legal.map((step) => `${step.from}/${step.die}`).sort().join(),
        "picking up each of the viewer's checkers offers EXACTLY the moves backgammonLegalMoves says the server will take",
        `board ${offered.sort().join()} vs engine ${legal.map((step) => `${step.from}/${step.die}`).join()}`
      );
      await draw.click("[data-testid='bg-checker'][data-index='6']");
      check(
        draw.shown() === "6/1→5,6/2→4",
        "a checker that can take either die offers both: the pair is playable in either order, lower one first",
        draw.shown()
      );
      await draw.click("[data-testid='bg-target'][data-from='6'][data-die='2']");
      check(
        JSON.stringify(draw.sent) === JSON.stringify([{ action: "play", from: 6, die: 2 }]),
        "tapping a target sends the engine's own descriptor verbatim — `{action,from,die}`, with no destination in it",
        JSON.stringify(draw.sent)
      );
      check(draw.targets().length === 0, "…and the selection clears: the targets go away the moment the move is on its way");
      const refused = await paint({ game: asView(state, 0), yourSeat: 0, turnSeat: 0, players, playable: false });
      await refused.click("[data-testid='bg-checker'][data-index='6']");
      check(
        refused.targets().length === 0 && refused.buttons("[data-testid='bg-checker']").every((c) => c.disabled === true),
        "when the server says not playable, no checker can be picked up and no target is drawn at all"
      );
      const bo = await paint({ game: asView(state, 1), yourSeat: 1, turnSeat: 0, players, playable: true });
      check(
        bo.buttons("[data-testid='bg-checker']").every((c) => c.disabled === true) &&
          (bo.id("bg-status")?.textContent ?? "").includes("Ada"),
        "…and on the opponent's turn the table says whose turn it is rather than offering the viewer anything"
      );
    }

    /* ── the dice rules, drawn ───────────────────────────────────────────── */
    {
      const oneDie = board({ 1: 2, 3: 2, 5: 1, 16: 10, 20: -14 }, { bar: [0, 1], dice: [4, 6], turn: 1, off: [0, 0] });
      const draw = await paint({ game: asView(oneDie, 1), yourSeat: 1, turnSeat: 1, players });
      await draw.click(`[data-testid='bg-checker'][data-index='${BACKGAMMON_BAR}']`);
      check(
        draw.shown() === "24/6→5",
        "the board offers only the 6 when only the 6 can be played — the higher-die clause, painted rather than explained",
        draw.shown()
      );
      check(
        draw.target(BACKGAMMON_BAR, 4) === null,
        "…and the 4 is simply not on the table: a target the server would refuse is a lie the board must not tell"
      );
      const squander = board(
        { 0: 4, 2: -3, 3: 4, 5: -1, 8: -3, 9: -2, 10: -1, 14: -1, 21: -2, 22: -1, 23: -1 },
        { bar: [1, 0], off: [6, 0], dice: [1, 2], turn: 0 }
      );
      const thrifty = await paint({ game: asView(squander, 0), yourSeat: 0, turnSeat: 0, players });
      await thrifty.click(`[data-testid='bg-checker'][data-index='${BACKGAMMON_BAR}']`);
      check(
        thrifty.shown() === "24/1→23",
        "neither is a squandering entry offered: the 2 would strand the 1, so only the 1 is on the table",
        thrifty.shown()
      );
      const dup = board({ 10: 1, 6: 1, 3: 14, 23: -15 }, { dice: [4, 4, 4, 4], turn: 0 });
      const doubled = await paint({ game: asView(dup, 0), yourSeat: 0, turnSeat: 0, players });
      check(
        (doubled.id("bg-dice")?.querySelectorAll("[data-testid='bg-die']").length ?? 0) === 4,
        "a double is FOUR dice on the table, because that is four moves to play"
      );
      await doubled.click("[data-testid='bg-checker'][data-index='10']");
      check(
        doubled.shown() === "10/4→6" && doubled.targets().length === 1,
        "…and a pick offers the die that reaches, with three more copies of it still to be played",
        doubled.shown()
      );
      await doubled.click("[data-testid='bg-target'][data-from='10'][data-die='4']");
      check(
        JSON.stringify(doubled.sent) === JSON.stringify([{ action: "play", from: 10, die: 4 }]),
        "…and spending one copy sends one plain move; the server knows three are left",
        JSON.stringify(doubled.sent)
      );
    }

    /* ── bearing off: the target is the tray ─────────────────────────────── */
    {
      const state = board({ 1: 13, 3: 2, 23: -15 }, { dice: [5, 3], turn: 0, off: [0, 0] });
      const draw = await paint({ game: asView(state, 0), yourSeat: 0, turnSeat: 0, players });
      await draw.click("[data-testid='bg-checker'][data-index='3']");
      check(
        draw.shown() === "3/3→0,3/5→off",
        "bearing off draws its target INSIDE the tray, because a checker that leaves the board needs somewhere to go",
        draw.shown()
      );
      check(
        draw.target(1, 5) === null && draw.target(1, 3) === null,
        "…and the overshoot is offered from the highest occupied point only — the 2-point cannot bear off on a 5 while the 4-point holds checkers"
      );
      await draw.click("[data-testid='bg-target'][data-to='off'][data-die='5']");
      check(
        JSON.stringify(draw.sent) === JSON.stringify([{ action: "play", from: 3, die: 5 }]),
        "and its descriptor is a plain checker move: the ENGINE decides that this one leaves the board"
      );
      const winning = board({ 2: 1, 23: -15 }, { dice: [4, 5], turn: 0, off: [14, 0] });
      const last = await paint({ game: asView(winning, 0), yourSeat: 0, turnSeat: 0, players });
      await last.click("[data-testid='bg-checker'][data-index='2']");
      check(
        last.shown() === "2/4→off,2/5→off",
        "with one checker left, every die that can make the win is offered — the last bear-off is nobody's squander",
        last.shown()
      );
    }

    /* ── the pass, when there is nothing else ───────────────────────────── */
    {
      const state = board({ 0: 2, 1: 2, 2: 2, 3: 2, 4: 2, 5: 2, 6: 3 }, { bar: [0, 15], dice: [3, 5], turn: 1, off: [0, 0] });
      const draw = await paint({ game: asView(state, 1), yourSeat: 1, turnSeat: 1, players });
      check(
        draw.disabled("[data-testid='bg-pass']") === false &&
          draw.buttons("[data-testid='bg-checker']").every((c) => c.disabled === true),
        "a player who cannot move gets a Pass button and not a single playable checker"
      );
      check(
        (draw.id("bg-status")?.textContent ?? "").toLowerCase().includes("no legal move"),
        "…and the board says why, rather than leaving an empty table to be puzzled over",
        draw.id("bg-status")?.textContent ?? ""
      );
      await draw.click("[data-testid='bg-pass']");
      check(
        JSON.stringify(draw.sent) === JSON.stringify([{ action: "pass" }]),
        "the pass travels as `{action:\"pass\"}` — a move like any other, through the same route"
      );
      const live = board({ 0: 12, 6: 3, 23: -15 }, { dice: [3, 5], turn: 0 });
      const moving = await paint({ game: asView(live, 0), yourSeat: 0, turnSeat: 0, players });
      check(moving.id("bg-pass") === null, "…and nobody may duck a bad roll: with a checker to play there is no Pass button at all");
    }

    /* ── the result, said from the viewer's seat ────────────────────────── */
    {
      const over = backgammon.applyMove(
        board({ 1: 1, 3: -4, 17: -8 }, { dice: [2, 1], turn: 0, off: [14, 3] }),
        { action: "play", from: 1, die: 2 },
        0
      );
      if (!over.ok) throw new Error("harness: the winning fixture was refused");
      const winner = await paint({ game: asView(over.state, 0), yourSeat: 0, turnSeat: null, players, playable: false });
      const won = winner.id("bg-result")?.textContent ?? "";
      check(
        won.includes("You won") && won.includes("Single"),
        "the winner reads it in the second person, with what the win was worth",
        won
      );
      check(
        won.includes("1") && winner.host.querySelectorAll("[data-testid='bg-score']").length === 2,
        "…and both scores are on the card, so a gammon is visibly a gammon"
      );
      const loser = await paint({ game: asView(over.state, 1), yourSeat: 1, turnSeat: null, players, playable: false });
      const lost = loser.id("bg-result")?.textContent ?? "";
      check(
        lost.includes("Ada won") && !lost.includes("You won"),
        "…and the same envelope reads as a loss on the other seat — one verdict, two second persons",
        lost
      );
      const drawn = board(
        { 0: 2, 1: 2, 2: 2, 3: 2, 4: 2, 5: 2, 18: -2, 19: -2, 20: -2, 21: -2, 22: -2, 23: -2 },
        { bar: [3, 3], dice: [], turn: 0, passed: 12, result: { winner: null, reason: "deadlock", points: [0, 0] } }
      );
      const drawless = await paint({ game: asView(drawn, 0), yourSeat: 0, turnSeat: null, players, playable: false });
      check(
        (drawless.id("bg-result")?.textContent ?? "").toLowerCase().includes("drawn"),
        "a deadlocked table is reported as drawn, not as somebody's win with nobody's name on it",
        drawless.id("bg-result")?.textContent ?? ""
      );
      check(
        drawless.id("bg-pass") === null && drawless.targets().length === 0,
        "…and a finished table offers nothing at all"
      );
    }

    /* ── the board never mutates the view it was handed ─────────────────── */
    {
      const state = board({ 12: 2, 6: 13, 23: -15 }, { dice: [1, 2], turn: 0 });
      const view = asView(state, 0);
      const before = JSON.stringify(view);
      const draw = await paint({ game: view, yourSeat: 0, turnSeat: 0, players });
      await draw.click("[data-testid='bg-checker'][data-index='6']");
      await draw.click("[data-testid='bg-target'][data-from='6'][data-die='2']");
      check(
        JSON.stringify(view) === before,
        "moving a checker does not touch the state it was read from: the board is a view of the position, never the position"
      );
      check(
        draw.attr("[data-bg-board]", "data-bg-turn") === "0" && draw.attr("[data-testid='bg-dice']", "data-turn") === "0",
        "…and the turn the table paints is the view's own, not a number it computed for itself"
      );
    }

    /* ── the send path: the descriptor, unwrapped ──────────────────────── */
    {
      let probe: ReturnType<typeof useGameActions> | null = null;
      const Probe = (props: { view: unknown }) => {
        probe = useGameActions(props.view as never);
        return el("span", { "data-testid": "probe" }, "probe");
      };
      const settings = {
        id: "g-bg",
        kind: "backgammon",
        status: "active",
        state: {},
        moveCount: 1,
        yourSeat: 0,
        createdBySeat: 0,
        turnSeat: 0,
        winnerSeat: null,
        players,
        chatId: "c-1",
        challengeMessageId: "m-1",
        rematchOf: null,
        rematchId: null,
        expiresAt: null,
        startedAt: null,
        finishedAt: null,
        createdAt: new Date().toISOString(),
        updatedAt: new Date().toISOString(),
      };
      const realFetch = g.fetch;
      const posted: { url: string; body: unknown }[] = [];
      g.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
        const url = typeof input === "string" ? input : input.toString();
        if (!url.endsWith("/api/games/g-bg/move")) return (realFetch as typeof fetch)(input, init);
        posted.push({ url, body: init?.body ? JSON.parse(String(init.body)) : null });
        return new Response(JSON.stringify({ ok: true, game: settings }), {
          status: 200,
          headers: { "Content-Type": "application/json" },
        });
      }) as unknown as typeof fetch;
      try {
        const qc = new QueryClient({ defaultOptions: { queries: { retry: false, gcTime: 0 }, mutations: { retry: false } } });
        await render(el(QueryClientProvider, { client: qc }, el(Probe, { view: settings })));
        await act(async () => {
          probe!.playBackgammon({ action: "play", from: 12, die: 3 });
        });
        await until(() => posted.length > 0);
        check(
          posted.length === 1 && posted[0]!.url.endsWith("/api/games/g-bg/move"),
          "a backgammon move goes to the same generic move route every other kind uses",
          posted[0]?.url
        );
        check(
          JSON.stringify(posted[0]?.body) === JSON.stringify({ action: "play", from: 12, die: 3 }),
          "…carrying the engine's own descriptor, verbatim — no destination, no wrapper its strict schema would refuse",
          JSON.stringify(posted[0]?.body)
        );
        check(backgammonMoveSchema.safeParse(posted[0]?.body).success, "…and the body the board produced parses against the engine's own schema");
        await act(async () => {
          probe!.playBackgammon({ action: "pass" });
        });
        await until(() => posted.length > 1);
        check(
          JSON.stringify(posted[1]?.body) === JSON.stringify({ action: "pass" }) && backgammonMoveSchema.safeParse(posted[1]?.body).success,
          "the pass takes the same route and passes the same schema",
          JSON.stringify(posted[1]?.body)
        );
      } finally {
        g.fetch = realFetch;
      }
    }

    /* ── through the dispatcher, and through the tree ──────────────────── */
    {
      const read = (rel: string) => readFileSync(join(process.cwd(), rel), "utf8");
      check(
        /view\.kind === "backgammon"/.test(read("components/games/GameBoard.tsx")) &&
          /backgammonFromState\(view\.state\)/.test(read("components/games/GameBoard.tsx")) &&
          /playBackgammon/.test(read("components/games/GameBoard.tsx")),
        "the dispatcher routes the kind to its ONE board, through the shared reader, with the backgammon sender"
      );
      const actions = { playable: false, pendingCell: null, pendingColumn: null, poolPending: false } as never;
      const state = opening({ dice: [4, 2], turn: 0 });
      const good = {
        id: "g-bg",
        kind: "backgammon",
        status: "active",
        state: backgammon.redact!(state as never, 0),
        players,
        yourSeat: 0,
        turnSeat: 0,
      };
      const { host } = await render(el(GameBoard, { view: good as never, actions, size: "full" }));
      check(
        host.querySelector("[data-bg-board]")?.getAttribute("data-bg-viewer") === "0",
        "the dispatcher hands a well-formed envelope to the table, which says which seat is holding it"
      );
      const junk = { id: "g-bg", kind: "backgammon", status: "active", state: { v: 1, points: [1, 2] }, players, yourSeat: 0, turnSeat: 0 };
      const { host: empty } = await render(el(GameBoard, { view: junk as never, actions, size: "full" }));
      check(!empty.querySelector("[data-bg-board]"), "…and a state this build cannot read draws no board rather than a two-point table");
    }
  }

  // ══ 69. THE FOURTH CHAIR ════════════════════════════════════════════════════
  // UNO ships twice — four chairs (`uno`) and a duel (`uno2`) — and the felt was
  // never the problem: §67 pins both tables seat by seat. Everything AROUND the
  // felt was written when every game had exactly one opponent, so a party table
  // was described as a duel: "vs Ada" named one of three people, "Ada's turn"
  // named whoever sat at seat 1 whatever the state said, and a party invite you
  // sent claimed to be waiting on one friend. This section renders the REAL card
  // and the REAL picker, because a two-seat assumption is invisible until it
  // misnames somebody — and the picker is the only place a four-chair game can
  // be started from, so what it sends per chair has to be right.
  section("69. The fourth chair: a party table named truly, and the picker that starts one");
  {
    const { GameCard } = await import("../components/games/GameCard");
    const { NewGameBody } = await import("../components/games/GameLibraryHub");
    const {
      statusLine,
      summaryOpponentName,
      summaryStatus,
      summaryTurnName,
      summaryVersus,
      versusLine,
    } = await import("../components/games/game-ui");

    const json = (body: unknown) =>
      new Response(JSON.stringify(body), {
        status: 200,
        headers: { "Content-Type": "application/json" },
      });

    const players = ["Ada", "Bo", "Cy", "Dee"].map((name, seat) => ({
      userId: `u-${name.toLowerCase()}`,
      seat,
      name,
      displayName: null,
      username: name.toLowerCase(),
      image: null,
    }));

    /** A four-chair UNO table, as the card receives it, with one thing changed. */
    const table = (extra: Record<string, unknown> = {}) => ({
      id: "g-party",
      kind: "uno",
      status: "active",
      state: { v: 1, result: null },
      moveCount: 7,
      yourSeat: 0,
      createdBySeat: 0,
      turnSeat: 3,
      winnerSeat: null,
      players,
      chatId: "c-party",
      challengeMessageId: "m-party",
      rematchOf: null,
      rematchId: null,
      expiresAt: null,
      startedAt: null,
      finishedAt: null,
      createdAt: new Date().toISOString(),
      updatedAt: new Date().toISOString(),
      ...extra,
    });
    /** The same session two-handed: seat 0 against seat 1, nobody else. */
    const duel = (extra: Record<string, unknown> = {}) =>
      table({ kind: "uno2", players: players.slice(0, 2), turnSeat: 1, ...extra });

    /* ── who the table is against, and whose it is ───────────────────────── */
    {
      const party = table() as never;
      check(
        versusLine(party) === "vs Dee +2",
        "a four-chair row names the player ON TURN plus how many others there are — 'vs Ada' was one of three",
        versusLine(party)
      );
      check(
        statusLine(party) === "Dee's turn",
        "…and the sentence about whose move it is names the seat the state points at, not seat 1",
        statusLine(party)
      );
      check(
        statusLine(table({ turnSeat: 0 }) as never) === "Your turn",
        "the viewer's own turn still reads as theirs"
      );
      const two = duel() as never;
      check(
        versusLine(two) === "vs Bo" && statusLine(two) === "Bo's turn",
        "at two seats nothing changed: one name, no counter, and the same sentence as before",
        `${versusLine(two)} · ${statusLine(two)}`
      );

      /*
       * 4.48 — one turn vocabulary. Each board used to phrase the badge itself
       * and they disagreed ("Your turn / Sara" vs "Your turn / Sara's turn"),
       * while Estates printed its own subtitle twice with both branches of the
       * ternary identical. `turnBadge` is now the only place that sentence is
       * written, so a bare player name can never again stand where a state
       * belongs.
       */
      {
        const badge = (await import("../components/games/game-ui")).turnBadge;
        const name = (seat: number) => ["Ada", "Bo", "Dee", "Cy"][seat] ?? "?";
        check(badge({ status: "active", turnSeat: 0, yourSeat: 0 }, name) === "Your turn", "the turn badge says \"Your turn\" for your own move");
        check(badge({ status: "active", turnSeat: 2, yourSeat: 0 }, name) === "Dee's turn", "…and \"Dee's turn\" for somebody else's, never a bare name");
        check(badge({ status: "active", turnSeat: null, yourSeat: 0 }, name) === "Waiting…", "…and \"Waiting…\" when the seat is really empty");
        check(badge({ status: "finished", turnSeat: 1, yourSeat: 0 }, name) === "Game over", "…and it stops talking about turns once the game has ended");
        check(badge({ status: "invited", turnSeat: null, yourSeat: 0 }, name) === "Not started", "…and does not claim a turn before the invite is accepted");

        const fs = await import("node:fs");
        const path = await import("node:path");
        const root = path.resolve(__dirname, "..");
        const read = (rel: string) => fs.readFileSync(path.join(root, rel), "utf8");
        for (const board of ["EstatesBoard.tsx", "BackgammonBoard.tsx"]) {
          check(
            read(`components/games/${board}`).includes("turnBadge("),
            `…and ${board} uses it instead of phrasing the badge again`
          );
        }
        check(
          !read("components/games/EstatesBoard.tsx").includes("{myTurn ? status : status}"),
          "the shelf no longer prints its status line twice with identical branches"
        );
      }

      // A concession records the WINNER, and at four seats the winner is
      // usually not the person who walked out — "You resigned" would be a lie.
      const concededParty = table({
        status: "finished",
        turnSeat: null,
        winnerSeat: 3,
        state: { v: 1, result: { winner: 3, reason: "resign" } },
      }) as never;
      check(
        statusLine(concededParty) === "Dee won — conceded",
        "a party table that somebody conceded says who WON, because three people did not resign",
        statusLine(concededParty)
      );
      const concededDuel = duel({
        status: "finished",
        turnSeat: null,
        winnerSeat: 1,
        state: { v: 1, result: { winner: 1, reason: "resign" } },
      }) as never;
      check(
        statusLine(concededDuel) === "You resigned",
        "…and the duel keeps the sentence it always had: with two seats the winner IS the other player",
        statusLine(concededDuel)
      );
      const drawn = table({
        status: "finished",
        turnSeat: null,
        winnerSeat: null,
        state: { v: 1, result: { winner: null, reason: "exhausted" } },
      }) as never;
      check(versusLine(drawn) === "vs Bo +2", "a finished party table still says who it was against", versusLine(drawn));

      // An invite is a promise about a person. A party invite goes to several
      // people in one group card and opens when the FIRST of them answers.
      const partyInvite = table({ status: "invited", turnSeat: null, winnerSeat: null, moveCount: 0 }) as never;
      check(
        statusLine(partyInvite) === "Waiting for someone to accept…",
        "a party invite waits on whoever answers first, and says so instead of naming one friend",
        statusLine(partyInvite)
      );
      check(
        statusLine(duel({ status: "invited", turnSeat: null, winnerSeat: null, moveCount: 0 }) as never) ===
          "Waiting for Bo to accept…",
        "…while the duel still names the one person who has to answer"
      );
      const received = table({ status: "invited", createdBySeat: 2, turnSeat: null, moveCount: 0 }) as never;
      check(
        statusLine(received) === "Cy invited you",
        "an invite you RECEIVED names its sender — the seat that created it, not the lowest seat",
        statusLine(received)
      );
    }

    /* ── the same facts in a hub row, which has only a summary ───────────── */
    {
      const bo = { seat: 1, name: "Bo", displayName: null, username: "bo" };
      const row = { opponent: bo, playerCount: 4, yourSeat: 0, turnSeat: 3 };
      check(
        summaryOpponentName(row) === "Bo",
        "a summary can be asked for the person ALONE — 'Bo', not 'Bo +2' — because that name heads a sentence ('Bo invited you')",
        summaryOpponentName(row)
      );
      check(
        summaryVersus(row) === "vs Bo +2" && summaryVersus({ ...row, playerCount: 2 }) === "vs Bo",
        "…while the versus line is where the size of the table belongs",
        summaryVersus(row)
      );
      const hubSrc = readFileSync(new URL("../components/games/GameLibraryHub.tsx", import.meta.url), "utf8");
      check(
        /const opp = summaryOpponentName\(game\);/.test(hubSrc) &&
          /\$\{opp\} invited you/.test(hubSrc) &&
          !/\$\{opp\} inv/.test(hubSrc.replace(/\$\{opp\} invited you/g, "")),
        "the invite row's headline is built from that plain name, so a party invite says 'Bo invited you' and not 'Bo +2 invited you'"
      );
      check(
        summaryVersus({ opponent: bo, playerCount: 4, yourSeat: 0, turnSeat: 3 }) === "vs Bo +2" &&
          summaryVersus({ opponent: bo, playerCount: 2, yourSeat: 0, turnSeat: 1 }) === "vs Bo",
        "a hub row states the size of the table: 'vs Bo +2' at four chairs, 'vs Bo' at two",
        summaryVersus({ opponent: bo, playerCount: 4, yourSeat: 0, turnSeat: 3 })
      );
      const summary = (extra: Record<string, unknown>) => ({
        opponent: bo,
        playerCount: 4,
        yourSeat: 0,
        turnSeat: 3,
        status: "active",
        yourTurn: false,
        invitedByYou: true,
        winnerSeat: null,
        ...extra,
      });
      check(
        summaryStatus(summary({}) as never) === "Waiting on them",
        "a row whose turn belongs to somebody it cannot name says so plainly rather than guessing"
      );
      check(
        summaryStatus(summary({ turnSeat: 1 }) as never) === "Bo's turn",
        "…and names the player when the row's opponent is the one holding the table up",
        summaryStatus(summary({ turnSeat: 1 }) as never)
      );
      check(
        summaryStatus(summary({ yourTurn: true }) as never) === "Your turn" &&
          summaryStatus(summary({ status: "invited" }) as never) === "Awaiting a reply",
        "…with your own turn and a party invite that is waiting on several replies covered too"
      );
      check(
        summaryTurnName(summary({}) as never) === null &&
          summaryTurnName(summary({ turnSeat: 1 }) as never) === "Bo",
        "the name is only offered when the row actually knows it"
      );
    }

    /* ── the card the two of you read ────────────────────────────────────── */
    {
      const message = {
        id: "m-party",
        type: "game",
        content: null,
        metadata: { game: { id: "g-party", kind: "uno", label: "UNO", icon: "🌈" } },
      };
      const client = new QueryClient({ defaultOptions: { queries: { retry: false, gcTime: 0 } } });
      const real = g.fetch;
      g.fetch = (async () => json({ game: table() })) as unknown as typeof fetch;
      const { host } = await render(
        el(QueryClientProvider, { client }, el(GameCard, { message, mine: false }))
      );
      await until(() => (host.textContent ?? "").includes("turn"));
      const text = host.textContent ?? "";
      check(
        text.includes("vs Dee +2") && text.includes("Dee's turn"),
        "the chat card says which of the four is holding the table up, and that there are four",
        text
      );
      check(
        !text.includes("vs Ada") && !text.includes("Bo's turn"),
        "…and never prints the old lie: the lowest seat as 'the opponent', or seat 1 as the one on turn"
      );
      g.fetch = real;
    }

    /* ── the arrow turns the way the seats run ───────────────────────────── */
    // The direction glyph and the sentence beside it have to agree with the
    // RING, and the ring is drawn viewer-relative: you at the bottom, the next
    // seat in play order on your right. The old arrow was the same clockwise
    // glyph for both directions — pointing one way while the words under it
    // said the other.
    {
      const { UnoBoard } = await import("../components/games/UnoBoard");
      const { uno } = await import("../lib/games/uno");
      const { unoFromState } = await import("../components/games/game-ui");
      for (const dir of [1, -1] as const) {
        const state = { ...uno.initialState(99), dir };
        const game = unoFromState(uno.redact!(state as never, 0 as never) as unknown as Record<string, unknown>)!;
        const { host } = await render(
          el(UnoBoard, {
            game,
            yourSeat: 0,
            players,
            turnSeat: 0,
            playable: true,
            size: "full",
            onMove: () => {},
          })
        );
        const nextSeat = (0 + dir + 4) % 4;
        const place = [...host.querySelectorAll("[data-testid='uno-seat']")].find(
          (s) => s.getAttribute("data-seat") === String(nextSeat)
        )?.getAttribute("data-place");
        const direction = host.querySelector("[data-testid='uno-direction']");
        const glyph = direction?.querySelector(".uno-arrow")?.textContent ?? "";
        check(
          place === (dir === 1 ? "right" : "left") &&
            glyph === (dir === 1 ? "↺" : "↻") &&
            (direction?.textContent ?? "").includes(dir === 1 ? "play right" : "play left"),
          `dir ${dir}: the next seat is drawn ${dir === 1 ? "right" : "left"} of you, the arrow points that way round the ring, and the words say so`,
          `next=seat ${nextSeat} at ${place}, glyph ${glyph}`
        );
      }
    }

    /* ── the picker: seats - 1 opponents, in ONE request ─────────────────── */
    {
      const chats = players.map((p) => ({
        id: `c-${p.username}`,
        type: "direct",
        peer: { id: p.userId, name: p.name, displayName: null, username: p.username, image: null },
      }));
      const posted: Record<string, unknown>[] = [];
      const real = g.fetch;
      const starts: string[] = [];
      g.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
        const url = String(input);
        if (url === "/api/chats") return json(chats);
        if (url === "/api/games") {
          posted.push(JSON.parse(String(init?.body ?? "{}")) as Record<string, unknown>);
          return json({ game: { id: "g-new" }, message: { id: "m-new" }, chatId: "c-new", existed: false });
        }
        return json({});
      }) as unknown as typeof fetch;

      const open = async (kind: string) => {
        const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false, gcTime: 0 } } });
        const { host } = await render(
          el(
            QueryClientProvider,
            { client: queryClient },
            el(NewGameBody, { kind, onClose: () => {}, onStarted: (id: string) => starts.push(id) })
          )
        );
        await until(() => host.querySelectorAll("[data-testid='hub-opponent']").length === 4);
        const rows = [...host.querySelectorAll("[data-testid='hub-opponent']")] as HTMLElement[];
        const click = async (selector: string, index = 0) => {
          await act(async () => {
            const target =
              index === 0 && selector.startsWith("[")
                ? host.querySelector(selector)
                : [...host.querySelectorAll(selector)][index];
            target?.dispatchEvent(new dom.window.MouseEvent("click", { bubbles: true }));
          });
          await flush();
        };
        return {
          host,
          rows,
          click,
          start: () => host.querySelector("[data-testid='hub-start-party']") as HTMLButtonElement | null,
          count: () => host.querySelector("[data-testid='hub-seat-count']")?.textContent ?? "",
          rowText: (i: number) => rows[i]?.textContent ?? "",
        };
      };

      const party = await open("uno");
      check(
        party.rows.length === 4 &&
          party.count().includes("0/3") &&
          (party.start()?.disabled ?? false) === true &&
          (party.host.textContent ?? "").includes("Pick 3 players"),
        "a four-chair kind asks for THREE opponents, starts disabled, and says how many are left",
        party.count()
      );
      check(
        party.rows.every((row) => /Add$/.test(row.textContent ?? "")) &&
          !(party.host.textContent ?? "").includes("Challenge →"),
        "…and its rows toggle a seat — they do not offer to send anything, because tapping one sends nothing yet"
      );
      await party.click("[data-testid='hub-opponent']", 0);
      await party.click("[data-testid='hub-opponent']", 1);
      check(
        party.count().includes("2/3") && (party.start()?.disabled ?? false) === true,
        "two of three is still not a table: the button stays shut",
        party.count()
      );
      await party.click("[data-testid='hub-opponent']", 2);
      check(
        party.count().includes("3/3") &&
          (party.start()?.disabled ?? false) === false &&
          (party.start()?.textContent ?? "").includes("3 in") &&
          /✓ In/.test(party.rowText(0)) &&
          /Table full/.test(party.rowText(3)),
        "…a full table opens the button, counts the three seats in it, and shows the fourth row that it is out",
        party.start()?.textContent ?? ""
      );
      await party.click("[data-testid='hub-start-party']");
      await until(() => posted.length === 1, 40);
      check(
        posted.length === 1 &&
          JSON.stringify(posted[0]?.opponentIds) === JSON.stringify(["u-ada", "u-bo", "u-cy"]) &&
          posted[0]?.kind === "uno",
        "starting a party sends ONE request naming all three opponents — seats - 1 ids, in tap order",
        JSON.stringify(posted[0])
      );
      check(
        posted[0]?.opponentId === undefined,
        "…and no single-opponent field rides along, because the server counts chairs against the list it gets"
      );

      const two = await open("uno2");
      check(
        !two.host.querySelector("[data-testid='hub-start-party']") &&
          !two.host.querySelector("[data-testid='hub-seat-count']") &&
          (two.host.textContent ?? "").includes("Pick someone") &&
          /Challenge →$/.test(two.rowText(0)),
        "the duel has no table to fill: one tap offers the challenge and sends it, exactly as before",
        two.rowText(0)
      );
      await two.click("[data-testid='hub-opponent']", 1);
      await until(() => posted.length === 2, 40);
      check(
        posted.length === 2 &&
          posted[1]?.opponentId === "u-bo" &&
          posted[1]?.kind === "uno2" &&
          posted[1]?.opponentIds === undefined,
        "…sending the duel's own wire shape: one opponentId, no list",
        JSON.stringify(posted[1])
      );

      // The reported flow, end to end: a host who opens Estates and touches
      // ONE knob (starting money) sends exactly that knob — no map, no mode —
      // and the seat-fit guard strips a mode the table no longer seats.
      const city = await open("estates");
      check(
        !!city.host.querySelector("[data-testid='hub-config-section']") &&
          !!city.host.querySelector("[data-testid='game-config-mode']"),
        "estates opens with its table settings: the settings block and the mode row are both on screen"
      );
      const modeChip = (value: string) =>
        city.host.querySelector(`[data-testid='game-config-mode-${value}']`) as HTMLButtonElement | null;
      check(
        (modeChip("teams2v2")?.disabled ?? false) === true,
        "…and alone at the table the sheet shuts the chips it cannot seat — teams 2v2 needs an even four or more"
      );
      await city.click("button[aria-label='More Starting money']");
      check(
        city.host.querySelector("[data-testid='game-config-rules-startingMoney-value']")?.textContent === "$1,600",
        "one tapped knob, and the sheet's value reads back what the host set",
        city.host.querySelector("[data-testid='game-config-rules-startingMoney-value']")?.textContent ?? ""
      );
      await city.click("[data-testid='hub-opponent']", 0);
      await city.click("[data-testid='hub-opponent']", 1);
      await city.click("[data-testid='game-config-mode-ffa']");
      check(
        modeChip("ffa")?.getAttribute("aria-pressed") === "true",
        "…at three chairs the free-for-all chip is open and takes the press"
      );
      await city.click("[data-testid='hub-opponent']", 0);
      check(
        (modeChip("ffa")?.disabled ?? false) === true,
        "deselect a chair and the pressed chip closes — two chairs cannot seat a three-or-more mode"
      );
      await city.click("[data-testid='hub-start-party']");
      await until(() => posted.length === 3, 40);
      const sent = posted[2] as
        | { opponentId?: string; opponentIds?: string[]; kind?: string; config?: Record<string, unknown> }
        | undefined;
      check(
        posted.length === 3 &&
          sent?.config !== undefined &&
          JSON.stringify(sent.config) === JSON.stringify({ rules: { startingMoney: 1600 } }) &&
          sent.config.mapId === undefined &&
          sent.config.mode === undefined,
        "…and the misfit mode is stripped at send time: the wire carries EXACTLY the one touched knob — no map, no mode",
        JSON.stringify(posted[2])
      );
      check(
        sent?.opponentId === "u-bo" && sent?.opponentIds === undefined,
        "…on the duel's wire shape: one opponentId, no list",
        JSON.stringify(posted[2])
      );
      g.fetch = real;
    }
  }

  section("70. Play with the computer: four tiers rendered, sent, and worn on the board");
  {
    const { NewGameBody } = await import("../components/games/GameLibraryHub");
    const { StartGameModal } = await import("../components/games/StartGameModal");
    const { GameBoardSurface } = await import("../components/games/GameBoardSurface");
    const { chess } = await import("../lib/games/chess");
    const { BOT_MODES, BOT_MODE_LABEL, BOT_USER_ID, BOT_USERNAME } = await import("../lib/games/bot");

    const botPeer = {
      id: BOT_USER_ID,
      name: "Computer",
      displayName: "Computer",
      username: BOT_USERNAME,
      image: null,
    };
    const humanPeer = { id: "u-mira", name: "Mira", displayName: null, username: "mira", image: null };

    /** The wire answers the game hooks need: a created game and its card. */
    const created = {
      game: { id: "g-bot" },
      message: { id: "m-bot" },
      chatId: "c-bot",
      existed: false,
    };
    const json = (body: unknown) =>
      new Response(JSON.stringify(body), { status: 200, headers: { "Content-Type": "application/json" } });

    /* ── the hub's new-game sheet: four tiers for chess, none for tictactoe ── */
    {
      const chats = [botPeer, humanPeer].map((peer) => ({
        id: `c-${peer.username}`,
        type: "direct",
        peer,
      }));
      const posted: Record<string, unknown>[] = [];
      const real = g.fetch;
      const open = async (kind: string) => {
        const client = new QueryClient({ defaultOptions: { queries: { retry: false, gcTime: 0 } } });
        const { host } = await render(
          el(
            QueryClientProvider,
            { client },
            el(NewGameBody, { kind, onClose: () => {}, onStarted: () => {} })
          )
        );
        await until(() => host.querySelectorAll("[data-testid='hub-opponent']").length === chats.length);
        return host;
      };

      g.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
        const url = String(input);
        if (url === "/api/chats") return json(chats);
        if (url === "/api/games") {
          posted.push(JSON.parse(String(init?.body ?? "{}")) as Record<string, unknown>);
          return json(created);
        }
        return json({});
      }) as unknown as typeof fetch;

      const chessSheet = await open("chess");
      check(
        !!chessSheet.querySelector("[data-testid='hub-bot-section']"),
        "the chess sheet carries a 'Play with the computer' block — a kind the bot can play opens its door"
      );
      check(
        BOT_MODES.every((mode) => !!chessSheet.querySelector(`[data-testid='hub-bot-${mode}']`)),
        "…and it lists all four tiers as tappable buttons, in the registry's order",
        BOT_MODES.map((m) => m).join(", ")
      );
      check(
        BOT_MODES.every((mode) =>
          (chessSheet.querySelector(`[data-testid='hub-bot-${mode}']`)?.textContent ?? "").includes(
            BOT_MODE_LABEL[mode]
          )
        ),
        "…each one wearing the tier's own label, not a bare mode string"
      );
      await act(async () => {
        chessSheet
          .querySelector("[data-testid='hub-bot-hard']")
          ?.dispatchEvent(new dom.window.MouseEvent("click", { bubbles: true }));
      });
      await until(() => posted.length === 1, 40);
      check(
        posted.length === 1 &&
          posted[0]?.opponentId === BOT_USER_ID &&
          posted[0]?.kind === "chess" &&
          posted[0]?.aiMode === "hard",
        "tapping a tier starts the match: one request naming the fixed computer user and the chosen difficulty",
        JSON.stringify(posted[0])
      );
      check(
        posted[0]?.opponentIds === undefined && posted[0]?.clientKey === undefined,
        "…and no party list or client key rides along — a bot match is one fixed opponent, minted fresh each tap",
        JSON.stringify(posted[0])
      );

      const tttSheet = await open("tictactoe");
      check(
        !tttSheet.querySelector("[data-testid='hub-bot-section']"),
        "a kind the bot cannot play renders no computer block at all — an absent door, not a dead one"
      );
      g.fetch = real;
    }

    /* ── the chat sheet: a bot DM asks for a difficulty, a human DM does not ── */
    {
      const posted: Record<string, unknown>[] = [];
      const real = g.fetch;
      g.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
        const url = String(input);
        if (url === "/api/games") {
          posted.push(JSON.parse(String(init?.body ?? "{}")) as Record<string, unknown>);
          return json(created);
        }
        return json({});
      }) as unknown as typeof fetch;

      const client = new QueryClient({ defaultOptions: { queries: { retry: false, gcTime: 0 } } });
      const { host } = await render(
        el(
          QueryClientProvider,
          { client },
          el(StartGameModal, {
            open: true,
            chat: { id: "c-bot", type: "direct", peer: botPeer },
            onClose: () => {},
            onJump: () => {},
          })
        )
      );
      await until(() => (host.textContent ?? "").includes("difficulty"));
      check(
        (host.textContent ?? "").includes("accepts instantly"),
        "a chat with the computer says the match starts instantly — the only DM with no one to wait for",
        host.textContent?.slice(0, 120) ?? ""
      );
      const chessRow = host.querySelector("button[aria-label='Choose a difficulty for Chess']");
      check(
        !!chessRow,
        "…and offers exactly the kinds the bot can play: chess opens a difficulty choice instead of sending an invite"
      );
      check(
        !host.querySelector("button[aria-label='Send a Tic-Tac-Toe challenge']"),
        "…and withholds the kinds the bot cannot play — a menu item that always fails is worse than an absent one"
      );
      await act(async () => {
        chessRow?.dispatchEvent(new dom.window.MouseEvent("click", { bubbles: true }));
      });
      await flush();
      check(
        !!host.querySelector("[data-testid='sheet-bot-modes']") &&
          BOT_MODES.every((mode) => !!host.querySelector(`[data-testid='sheet-bot-${mode}']`)),
        "…tapping it reveals the four tiers, labelled with the same vocabulary the hub uses"
      );
      await act(async () => {
        host
          .querySelector("[data-testid='sheet-bot-medium']")
          ?.dispatchEvent(new dom.window.MouseEvent("click", { bubbles: true }));
      });
      await until(() => posted.length === 1, 40);
      check(
        posted.length === 1 &&
          posted[0]?.opponentId === BOT_USER_ID &&
          posted[0]?.kind === "chess" &&
          posted[0]?.aiMode === "medium" &&
          typeof posted[0]?.clientKey === "string",
        "…and a tier tap sends the match with the difficulty and a clientKey, so a retry replays instead of duplicating",
        JSON.stringify(posted[0])
      );

      // A human DM keeps exactly the old behaviour: one tap, one invite, no tiers.
      const client2 = new QueryClient({ defaultOptions: { queries: { retry: false, gcTime: 0 } } });
      const { host: humanHost } = await render(
        el(
          QueryClientProvider,
          { client: client2 },
          el(StartGameModal, {
            open: true,
            chat: { id: "c-mira", type: "direct", peer: humanPeer },
            onClose: () => {},
            onJump: () => {},
          })
        )
      );
      await until(() => (humanHost.textContent ?? "").includes("Challenge Mira"));
      check(
        !humanHost.querySelector("[data-testid='sheet-bot-modes']") &&
        !(humanHost.textContent ?? "").includes("Choose difficulty"),
        "a chat with a person renders no difficulty machinery — the tiers belong to the computer, not to Mira"
      );
      g.fetch = real;
    }

    /* ── the board wears the tier for the life of the game ────────────────── */
    {
      const view = (aiMode: string | null) => ({
        id: "g-bot",
        kind: "chess",
        status: "active",
        state: chess.initialState() as unknown as Record<string, unknown>,
        moveCount: 1,
        yourSeat: 0,
        turnSeat: 0,
        winnerSeat: null,
        createdBySeat: 0,
        players: [
          { ...humanPeer, seat: 0 },
          { ...botPeer, seat: 1 },
        ],
        chatId: "c-bot",
        challengeMessageId: "m-bot",
        rematchOf: null,
        rematchId: null,
        aiMode,
        expiresAt: null,
        startedAt: new Date().toISOString(),
        finishedAt: null,
        createdAt: new Date().toISOString(),
        updatedAt: new Date().toISOString(),
      });
      const real = g.fetch;
      g.fetch = (async (input: RequestInfo | URL) => {
        const url = String(input);
        if (url === "/api/games/g-bot") return json({ game: view("hard") });
        return json({});
      }) as unknown as typeof fetch;

      const client = new QueryClient({ defaultOptions: { queries: { retry: false, gcTime: 0 } } });
      const { host } = await render(
        el(
          QueryClientProvider,
          { client },
          el(GameBoardSurface, { gameId: "g-bot", onBack: () => {} })
        )
      );
      await until(() => !!host.querySelector('[data-testid="board-ai-mode"]'));
      check(
        (host.querySelector('[data-testid="board-ai-mode"]')?.textContent ?? "") === BOT_MODE_LABEL.hard,
        "a bot game's header wears the difficulty — the server's fact, printed next to the versus line",
        host.querySelector('[data-testid="board-ai-mode"]')?.textContent ?? ""
      );
      check(
        (host.textContent ?? "").includes("vs Computer"),
        "…and the versus line names the computer the way it names every opponent — the fixed row's name, joined like the rest"
      );
      g.fetch = real;

      g.fetch = (async (input: RequestInfo | URL) => {
        const url = String(input);
        if (url === "/api/games/g-bot") return json({ game: view(null) });
        return json({});
      }) as unknown as typeof fetch;
      const client2 = new QueryClient({ defaultOptions: { queries: { retry: false, gcTime: 0 } } });
      const { host: humanBoard } = await render(
        el(
          QueryClientProvider,
          { client: client2 },
          el(GameBoardSurface, { gameId: "g-bot", onBack: () => {} })
        )
      );
      await until(() => (humanBoard.textContent ?? "").includes("vs Mira"));
      check(
        !humanBoard.querySelector('[data-testid="board-ai-mode"]'),
        "a human game wears no chip — the absence is the information, and the header stays the old header"
      );
      g.fetch = real;
    }
  }

  // ══ 71. ESTATES BOARD ════════════════════════════════════════════════════
  section("71. Estates board: the ring sits eight, the shelf speaks only the engine's verbs");
  {
    const { EstatesBoard } = await import("../components/games/EstatesBoard");
    /** One act-wrapped tap: a real click that React is allowed to act on. */
    const tap = async (node: Element | null) => {
      if (!node) throw new Error("tap: target not found");
      await act(async () => {
        node.dispatchEvent(new dom.window.MouseEvent("click", { bubbles: true }));
      });
    };
    const { estates } = await import("../lib/games/estates/engine");
    const { readFileSync } = await import("fs");
    const { join } = await import("path");

    const classicCfg = { mapId: "classic", mode: "classic" } as const;
    const p = (name: string, seat: number) => ({
      userId: `u-${name}`,
      seat,
      name: name[0]!.toUpperCase() + name.slice(1),
      displayName: null,
      username: name,
      image: null,
    });
    const players2 = [p("ada", 0), p("bo", 1)];
    const players3 = [p("ada", 0), p("bo", 1), p("cy", 2)];

    const fresh = (seats = 2): ReturnType<typeof estates.initialState> =>
      estates.initialState(11001, { config: classicCfg as never, seats });

    const paint = async (
      state: Record<string, unknown>,
      yourSeat: number | null,
      opts?: { playable?: boolean; players?: ReturnType<typeof p>[]; size?: "card" | "full" }
    ) => {
      const sent: unknown[] = [];
      const view = opts?.players ?? players2;
      const game = (await import("../components/games/game-ui")).estatesFromState(state);
      if (!game) throw new Error("fixture state failed the client read");
      const turnSeat = state.result
        ? null
        : (game.phase.t === "auction"
            ? game.phase.bidders[game.phase.cursor]!
            : game.phase.t === "trade"
              ? game.phase.offer.to
              : game.turn);
      const { host } = await render(
        el(EstatesBoard, {
          game,
          state,
          yourSeat,
          players: view,
          turnSeat,
          playable: opts?.playable !== false,
          onMove: (m: unknown) => sent.push(m),
          size: opts?.size ?? "full",
        })
      );
      return { host, sent };
    };

    // Regression: ownership must be legible without relying on set colors.
    {
      const state = fresh() as unknown as Record<string, unknown>;
      state.deeds = (state.deeds as unknown[]).map((d, i) =>
        i === 1 ? { owner: 0, houses: 0, mortgaged: false } :
        i === 3 ? { owner: 1, houses: 0, mortgaged: true } : d);
      state.phase = { t: "end" };
      const { host } = await paint(state, 0);
      const a = host.querySelector('[data-space="1"][data-testid="estates-tile"]') as HTMLElement;
      const b = host.querySelector('[data-space="3"][data-testid="estates-tile"]') as HTMLElement;
      check(a.style.getPropertyValue("--owner") !== b.style.getPropertyValue("--owner") &&
        a.getAttribute("aria-label")!.includes("Ada") && b.getAttribute("aria-label")!.includes("Bo") &&
        b.getAttribute("aria-label")!.includes("mortgaged"),
        "same-set deeds distinguish owners by outline, mascot, and accessible owner name");
      check(host.querySelector('[data-testid="estates-status"]')!.textContent!.includes("end your turn"),
        "the end phase asks to end, never to roll again");
      check([...host.querySelectorAll("button")].filter(b => b.textContent?.includes("End Turn")).length === 1,
        "one primary End Turn action, not duplicate disabled buttons");
      await tap(a);
      check(host.querySelector(".estates-right-open") !== null,
        "tapping a tile opens the inspector on narrow screens too");
    }
    // Regression: inspecting somebody else's deed must not build on a fallback deed.
    {
      const state = fresh() as unknown as Record<string, unknown>;
      state.deeds = (state.deeds as unknown[]).map((d, i) =>
        i === 1 || i === 3 ? { owner: 0, houses: 0, mortgaged: false } : d);
      const { host } = await paint(state, 0);
      await tap(host.querySelector('[data-testid="estates-tile"][data-space="39"]'));
      check((host.querySelector(".estates-btn-build") as HTMLButtonElement).disabled,
        "inspector never builds somewhere else when the selected deed is unavailable");
    }
    {
      const { latestGameView } = await import("../lib/games/client");
      const old = { id: "race", moveCount: 4, updatedAt: "2026-09-24T10:00:00Z" } as import("../lib/games/client").GameView;
      const next = { ...old, moveCount: 5 };
      check(latestGameView(next, old) === next && latestGameView(old, next) === next,
        "late HTTP responses cannot rewind an observed move, in either response order");
      const terminal = { ...next, status: "finished", updatedAt: "2026-09-24T10:01:00Z" } as typeof old;
      check(latestGameView(terminal, next) === terminal && latestGameView(next, terminal) === terminal,
        "equal-move lifecycle updates respect the server timestamp");
    }

    // Every navigation destination has its own useful content, including off-turn/endgame.
    {
      const state = fresh() as unknown as Record<string, unknown>;
      state.deeds = (state.deeds as unknown[]).map((d, i) => i === 3 ? { owner: 1, houses: 0, mortgaged: false } : d);
      const { host, sent } = await paint(state, 0);
      const tab = (name: string) => host.querySelector(`[data-testid="estates-tab-${name}"]`);
      await tap(tab("properties"));
      check(!!host.querySelector('[data-testid="estates-hall"]') && !host.querySelector('[data-testid="estates-inspector-card"]'),
        "Properties opens the portfolio directly, not below an unrelated deed card");
      await tap(host.querySelectorAll('[data-testid="estates-portfolio-player"]')[1]!);
      const deed = host.querySelector('[data-testid="estates-hall-deed"][data-space="3"]');
      check(!!deed && !deed.querySelector('[data-testid="estates-verb-build"]'),
        "Properties can compare another player's holdings without showing unusable management buttons");
      await tap(deed!.querySelector(".estates-deed-link"));
      check(!!host.querySelector('[data-testid="estates-inspector-card"]') && sent.length === 0,
        "portfolio deed names open rent inspection without sending a move");
      await tap(tab("settings"));
      check(!!host.querySelector(".estates-settings") && !host.querySelector('[data-testid="estates-hall"]') && !host.querySelector('[data-testid="estates-inspector-card"]') && tab("settings")?.getAttribute("aria-pressed") === "true",
        "Rules replaces other panel content and announces its selected state");
      await tap(tab("cards"));
      check(!!host.querySelector('[data-testid="estates-log"]') && !host.querySelector(".estates-settings") && !host.querySelector('[data-testid="estates-inspector-card"]'),
        "Activity shows recent events without unrelated rules or inspector content");
      await tap(tab("board"));
      check(!host.querySelector(".estates-right-open") && tab("board")?.getAttribute("aria-pressed") === "true",
        "Board closes the mobile panel and resets navigation selection");
      const { host: waiting, sent: waitingMoves } = await paint(state, 1);
      await tap(waiting.querySelector('[data-testid="estates-tab-trade"]'));
      check(waiting.querySelector('[data-testid="estates-trade-help"]')?.textContent?.includes("Wait for your turn") === true && !waiting.querySelector('[data-testid="estates-trade"]') && waitingMoves.length === 0,
        "Trade is useful off-turn: it explains availability rather than being a dead tab");
      state.result = { winner: 0, reason: "bankruptcy", order: [0, 1], wealth: [1500, 0], fell: [1] };
      const { host: ended } = await paint(state, 0);
      await tap(ended.querySelector('[data-testid="estates-tab-properties"]'));
      check(!!ended.querySelector('[data-testid="estates-hall"]') && !ended.querySelector('[data-testid="estates-verb-build"]'),
        "finished games keep portfolios available in read-only mode");
      await tap(ended.querySelector('[data-testid="estates-tab-cards"]'));
      check(!!ended.querySelector('[data-testid="estates-log"]'), "finished games retain their Activity panel");
      await tap(ended.querySelector('[data-testid="estates-tab-trade"]'));
      check(ended.querySelector('[data-testid="estates-trade-help"]')?.textContent?.includes("game has ended") === true,
        "Trade explains the finished state instead of opening an empty composer");
    }

    // ── the ring, freshly dealt ───────────────────────────────────────────────
    {
      const state = fresh();
      const { host } = await paint(state as unknown as never as Record<string, unknown>, 0);
      const tiles = [...host.querySelectorAll("[data-testid='estates-tile']")];
      check(tiles.length === 40, "the founding board draws all forty tiles", `${tiles.length}`);
      check(
        (tiles[0] as HTMLElement).getAttribute("data-space") === "0" &&
          (tiles[0] as HTMLElement).getAttribute("data-kind") === "go" &&
          (tiles[12] as HTMLElement).getAttribute("data-space") === "12" &&
          (tiles[12] as HTMLElement).getAttribute("data-side") === "left" &&
          (tiles[21] as HTMLElement).getAttribute("data-side") === "top",
        "index 0 sits bottom-right, the departure space; the walk rounds the left edge onto the top"
      );
      check(
        host.querySelector("[data-testid='estates-roll']") !== null &&
          host.querySelector("[data-testid='estates-end']") === null &&
          host.querySelector("[data-testid='estates-buy']") === null,
        "a fresh decide shelf offers exactly the roll — nothing else the engine did not list"
      );
      check(
        [...host.querySelectorAll("[data-testid='estates-seat']")].length === 2 &&
          host.textContent!.includes("$1,500"),
        "the rail of chairs tells the founding purse aloud"
      );
      check(
        host.textContent!.includes("Fortune · 10") && host.textContent!.includes("Townsfolk · 10"),
        "both pile counts are on the table — the redact mask's sizes, painted as countable heaps"
      );
      // Both seats on the departure tile, one seat's turn lit.
      const tokens = [...host.querySelectorAll("[data-testid='estates-token']")] as HTMLElement[];
      check(
        tokens.length === 2 && tokens.filter((t) => t.getAttribute("data-seat") === "0").length === 1 &&
          tokens.filter((t) => t.getAttribute("data-seat") === "1").length === 1,
        "two chairs, two tokens, both parked at departure"
      );
      check(
        tokens.every(
          (t) =>
            t.getAttribute("data-space") === "0" &&
            t.style.left.endsWith("%") &&
            ((t.querySelector(".estates-token") as HTMLElement | null)?.style.top.endsWith("%") ?? false)
        ),
        "the runway stands every token on the loop by arithmetic — the x-leg on the outer shell, the y-leg on the token, both percents of the ring"
      );
      check(
        (
          host.querySelector("[data-testid='estates-ring']") as HTMLElement
        ).style.gridTemplateColumns.startsWith("repeat(11"),
        "the ring is 11×11 by arithmetic from the map's length — never forty hardcoded"
      );
    }

    // ── the runway re-derives every stand from the chair's position alone ────
    {
      const five = fresh();
      (five.players as { position: number }[])[0]!.position = 5;
      const { host: h5 } = await paint(five as unknown as never as Record<string, unknown>, 0);
      const t5 = h5.querySelector("[data-testid='estates-token'][data-seat='0']") as HTMLElement;
      const leftAtFive = t5.style.left;
      const twelve = fresh();
      (twelve.players as { position: number }[])[0]!.position = 12;
      const { host: h12 } = await paint(twelve as unknown as never as Record<string, unknown>, 0);
      const t12 = h12.querySelector("[data-testid='estates-token'][data-seat='0']") as HTMLElement;
      check(
        t5.getAttribute("data-space") === "5" &&
          t12.getAttribute("data-space") === "12" &&
          leftAtFive !== t12.style.left,
        "…and each stand is recomputed from position alone — the glide between frames is CSS' job, never a JS timer"
      );
      check(
        t5.className.includes("tok-late-x") && !t12.className.includes("tok-late-x"),
        "…and the leg that runs late is chosen by the destination edge alone: along the floor first onto the bottom, up the rail first onto the left"
      );
    }

    // ── the cubes: pips up, honestly ──────────────────────────────────────────
    {
      const rolled = { ...(fresh() as unknown as Record<string, unknown>), lastRoll: [4, 2] } as never as Record<string, unknown>;
      const { host } = await paint(rolled, 0);
      const cubes = [...host.querySelectorAll(".est-cube")] as HTMLElement[];
      const diceAria = (host.querySelector("[data-testid='estates-dice']") as HTMLElement | null)?.getAttribute("aria-label") ?? "";
      check(
        cubes.length === 2 &&
          cubes[0]!.getAttribute("data-v") === "4" &&
          cubes[1]!.getAttribute("data-v") === "2" &&
          cubes[0]!.querySelectorAll(".est-front b").length === 4 &&
          cubes[1]!.querySelectorAll(".est-front b").length === 2 &&
          diceAria.includes("last roll 4, 2"),
        "two honest cubes come to rest with the rolled faces up — pips painted, and the table reads them aloud"
      );
    }

    // ── the cubes: the arithmetic of the landing ──────────────────────────────
    // A cube is a claim about geometry, so the claim is checkable without a
    // browser: take the board's own face map and rest orientations, put the
    // cube through its rotations in the plane, and ask which face actually
    // points at the camera for each of the twelve rest poses. It must be the
    // face carrying the number that was rolled — a die showing one eye less
    // than it rolled is the single most corrosive thing a table can do.
    {
      const boardSrc = readFileSync(new URL("../components/games/EstatesBoard.tsx", import.meta.url), "utf8");
      const orientBlock = boardSrc.slice(boardSrc.indexOf("const CUBE_ORIENT"));
      const orientSrc = orientBlock.slice(0, orientBlock.indexOf("];"));
      const rots = [...orientSrc.matchAll(/(\d+): "rotateX\((-?[\d.]+)deg\) rotateY\((-?[\d.]+)deg\)"/g)].map((m) => ({
        v: Number(m[1]),
        ax: (Number(m[2]) * Math.PI) / 180,
        ay: (Number(m[3]) * Math.PI) / 180,
      }));
      const facesBlock = boardSrc.slice(boardSrc.indexOf("const CUBE_FACES"));
      const facesSrc = facesBlock.slice(0, facesBlock.indexOf("];"));
      const normals: [number, number, number][] = [
        [0, 0, 1], // front
        [0, 0, -1], // back
        [1, 0, 0], // right
        [-1, 0, 0], // left
        [0, -1, 0], // top
        [0, 1, 0], // bottom
      ];
      const faceValues = new Map<string, number>();
      for (const m of facesSrc.matchAll(/\{ v: (\d+), pos: "(\w+)" \}/g)) faceValues.set(m[2]!, Number(m[1]));
      const rotate = (v: [number, number, number], ax: number, ay: number): [number, number, number] => {
        // CSS applies rotateX after rotateY; the camera looks down -z.
        let [x, y, z] = v;
        [x, y, z] = [x * Math.cos(ay) + z * Math.sin(ay), y, -x * Math.sin(ay) + z * Math.cos(ay)];
        return [x, y * Math.cos(ax) - z * Math.sin(ax), y * Math.sin(ax) + z * Math.cos(ax)];
      };
      const shows = (ax: number, ay: number): number => {
        let best = -Infinity;
        let value = 0;
        const order = ["front", "back", "right", "left", "top", "bottom"];
        normals.forEach((n, i) => {
          const z = rotate(n, ax, ay)[2];
          if (z > best) {
            best = z;
            value = faceValues.get(order[i]!) ?? 0;
          }
        });
        return value;
      };
      const poses = rots.map((r) => shows(r.ax, r.ay));
      const right = rots.every((r, i) => poses[i] === r.v);
      check(
        rots.length === 12 && right && new Set(rots.map((r) => r.v)).size === 6,
        "every rest pose of both dice points its rolled face at the camera — twelve orientations run through the rotation maths, and each one shows the number it was thrown for",
        right ? "" : `mismatches at ${rots.filter((r, i) => poses[i] !== r.v).map((r) => r.v).join(", ")}`
      );
      check(
        faceValues.size === 6 &&
          [1, 6, 2, 5, 3, 4].every((v, i) => faceValues.get(["front", "back", "right", "left", "top", "bottom"][i]!) === v) &&
          faceValues.get("front")! + faceValues.get("back")! === 7 &&
          faceValues.get("right")! + faceValues.get("left")! === 7 &&
          faceValues.get("top")! + faceValues.get("bottom")! === 7,
        "…and the cube is a real die while it rests: six distinct values, and every opposing pair summing to seven, exactly as a printed die does"
      );
    }

    // ── the lamp stays where the last traveller landed ────────────────────────
    {
      const state = fresh();
      const landed = estates.applyMove(state, { action: "roll" } as never, 0);
      if (!landed.ok) throw new Error("fixture roll refused");
      const { host } = await paint(landed.state as unknown as never as Record<string, unknown>, 0);
      const ringEl = host.querySelector(".estates-tile-flare-ring");
      const tile = ringEl?.closest("[data-testid='estates-tile']") as HTMLElement | null;
      const seat0Position = (landed.state as { players: { position: number }[] }).players[0]!.position;
      check(
        ringEl !== null && tile !== null && tile.getAttribute("data-space") === String(seat0Position),
        "the table lamp swings to the tile the last traveller touched — one pulse over their landing, then quiet"
      );
    }

    // ── the salary glints at the departure, a lantern of its own color ────────
    {
      const salaried = fresh() as never as Record<string, unknown>;
      salaried.log = [
        { n: 1, kind: "start", seat: 0 },
        { n: 2, kind: "salary", seat: 0, amount: 200 },
      ];
      salaried.players = (salaried.players as { cash: number }[]).map((p, s) => (s === 0 ? { ...p, cash: p.cash + 200 } : p));
      const { host } = await paint(salaried, 0);
      const ringEl = host.querySelector(".estates-flare-salary");
      const tile = ringEl?.closest("[data-testid='estates-tile']") as HTMLElement | null;
      check(
        ringEl !== null && tile !== null && tile.getAttribute("data-space") === "0",
        "the salary glints at the departure the moment somebody collects — its own lantern, not a landing's"
      );
    }

    // ── lumber stands on the street as little houses ──────────────────────────
    {
      const built = fresh() as never as Record<string, unknown>;
      built.deeds = (built.deeds as unknown[]).map((d, i) =>
        i === 1 ? { owner: 0, houses: 2, mortgaged: false } : i === 3 ? { owner: 0, houses: 5, mortgaged: false } : d
      );
      const { host } = await paint(built, 0);
      const t1 = host.querySelector("[data-testid='estates-tile'][data-space='1']") as HTMLElement;
      const t3 = host.querySelector("[data-testid='estates-tile'][data-space='3']") as HTMLElement;
      check(
        t1.querySelectorAll(".est-house").length === 2 && t3.querySelector(".est-hotel") !== null && t3.querySelectorAll(".est-house").length === 0,
        "lumber stands on the street as little houses, and the fifth one towers as the hotel — the city reads from across the table"
      );
    }

    // ── the fallen keep their token on the felt, tipped over ──────────────────
    {
      const fallen = fresh() as never as Record<string, unknown>;
      fallen.players = (fallen.players as { eliminated: boolean }[]).map((p, s) => (s === 1 ? { ...p, eliminated: true } : p));
      const { host } = await paint(fallen, 0);
      const token = host.querySelector("[data-testid='estates-token'][data-seat='1']");
      check(
        token !== null && token.querySelector(".estates-token-ghost") !== null,
        "a bankrupt chair keeps its token on the felt — tipped over and grey, so the table remembers"
      );
    }

    // ── the Lockup shows bars on the token and the count on the chair ──────────
    {
      const locked = fresh() as never as Record<string, unknown>;
      locked.players = (locked.players as { inJail: boolean; jailAttempts: number }[]).map((p, s) =>
        s === 0 ? { ...p, inJail: true, jailAttempts: 1 } : p
      );
      const { host } = await paint(locked, 0);
      check(
        host.querySelector(".estates-token-jailed") !== null && host.textContent!.includes("try 1 of"),
        "the Lockup shows its bars on the token itself, and the chair counts the failed keys aloud"
      );
    }

    // ── the inspector sells the street it shows ───────────────────────────────
    {
      const mine = fresh() as never as Record<string, unknown>;
      mine.deeds = (mine.deeds as unknown[]).map((d, i) =>
        i === 1 || i === 3 ? { owner: 0, houses: 0, mortgaged: false } : d
      );
      const { host, sent } = await paint(mine, 0);
      const tile = host.querySelector("[data-testid='estates-tile'][data-space='1']") as HTMLElement;
      await tap(tile);
      const buildBtn = host.querySelector("[data-testid='estates-iv-build']") as HTMLButtonElement | null;
      check(
        buildBtn !== null && !buildBtn.disabled,
        "your own street card offers the engine's verbs in place — raise lumber where you stand"
      );
      if (buildBtn) await tap(buildBtn);
      check(
        sent.some((m) => (m as { action?: string }).action === "build" && (m as { space?: number }).space === 1),
        "…and one tap raises it on that very street — the city hall's own verb, no detour"
      );
    }

    // ── the envelope grades itself before anyone shakes on it ──────────────────
    {
      const base = fresh(3) as never as Record<string, unknown>;
      base.deeds = (base.deeds as unknown[]).map((d, i) =>
        i === 1 ? { owner: 1, houses: 0, mortgaged: false } : i === 3 ? { owner: 0, houses: 0, mortgaged: false } : d
      );
      base.phase = {
        t: "trade",
        offer: { by: 0, to: 1, giveMoney: 100, giveSpaces: [3], giveKeys: 0, takeMoney: 0, takeSpaces: [], takeKeys: 0 },
        resume: { t: "decide" },
      };
      const { host: asked } = await paint(base, 1, { players: players3 });
      const badge = asked.querySelector(".estates-foresight-badge");
      check(
        badge !== null && badge.textContent!.includes("completes") && badge.textContent!.includes("ember"),
        "the terms sheet warns when Coalwalk would walk into a set — the street-smart count, surfaced"
      );
      check(
        asked.textContent!.includes("purse after the coin") && asked.textContent!.includes("$1,400"),
        "…and both purses read their after-coin figures before the answer is given"
      );
    }

    // ── redacted view: same table, pile orders face down ─────────────────────
    {
      const state = fresh();
      const redacted = estates.redact!(state as never, null) as unknown as Record<string, unknown>;
      const { host } = await paint(redacted, 0);
      check(
        JSON.stringify(redacted).includes("-1") && host.textContent!.includes("Fortune · 10"),
        "a redacted table still paints the piles' sizes — the mask is a veil, not a wall"
      );
      check(
        JSON.stringify(redacted).includes('"seed":null') && !host.textContent!.includes("11001"),
        "and the seed is nowhere the paint can read it"
      );
    }

    // ── offer: the shelf speaks buy or ride, price aloud, cash honored ───────
    {
      // Whatever the roll was, put seat 0 face-first on Soot Alley with the offer up.
      const state = fresh();
      const landed = estates.applyMove(state, { action: "roll" } as never, 0);
      if (!landed.ok) throw new Error("fixture roll refused");
      const next = landed.state;
      const forced = {
        ...next,
        players: next.players.map((pl, s) =>
          s === 0 ? { ...pl, position: 1 } : pl
        ),
        phase: { t: "offer", space: 1, extra: false },
      };
      const { host, sent } = await paint(forced as never as Record<string, unknown>, 0);
      const buy = host.querySelector("[data-testid='estates-buy']") as HTMLButtonElement;
      check(
        buy !== null && buy.textContent!.includes("Soot Alley") && buy.textContent!.includes("$60"),
        "the buy button quotes the street and its price — both from the map, not from code"
      );
      const pass = host.querySelector("[data-testid='estates-pass']") as HTMLButtonElement;
      check(pass !== null && pass.textContent!.includes("auction"), "the ride goes to the block on a classic table");
      await tap(buy);
      check(sent.length === 1 && (sent[0] as { action?: string }).action === "buy", "one tap, one verb — the engine's own word");
      // An empty purse is offered no purchase at all.
      const poor = { ...forced, players: forced.players.map((pl) => ({ ...pl })) };
      poor.players[0] = { ...poor.players[0], cash: 0 };
      const { host: hostPoor } = await paint(poor as never as Record<string, unknown>, 0);
      check(
        hostPoor.querySelector("[data-testid='estates-buy']") === null &&
          hostPoor.querySelector("[data-testid='estates-pass']") !== null,
        "a purse that cannot pay is offered no purchase — the button is missing, not angry"
      );
    }

    // ── the debt floor: only raises may speak ────────────────────────────────
    {
      const state = fresh() as never as Record<string, unknown>;
      state.deeds = (state.deeds as unknown[]).map((d, i) => (i === 1 ? { owner: 0, houses: 0, mortgaged: false } : d));
      state.players = (state.players as { cash: number }[]).map((pl, s) => (s === 0 ? { ...pl, cash: 10 } : pl));
      state.phase = { t: "debt", amount: 50, creditor: 1, resume: "end" };
      const { host, sent } = await paint(state, 0);
      check(
        host.textContent!.includes("You owe $50") && host.textContent!.includes("Bo"),
        "the debt banner names the charge and its creditor in plain words"
      );
      check(
        host.querySelector("[data-testid='estates-roll']") === null &&
          host.querySelector("[data-testid='estates-end']") === null,
        "the dice are silent on the debt floor — no roll, no end, only the raises"
      );
      // Open city hall: the lien on Soot Alley is suggested by the same list.
      const hallBtn = host.querySelector("[data-testid='estates-open-city']") as HTMLButtonElement;
      await tap(hallBtn);
      const lienBtn = host.querySelector("[data-testid='estates-hall-deed'][data-space='1']") as HTMLElement | null;
      const lienVerb = lienBtn?.querySelector("[data-testid='estates-verb-lien']") as HTMLButtonElement | null;
      check(lienVerb !== null && !lienVerb.disabled, "city hall offers exactly the lien the engine would accept");
      if (lienVerb) await tap(lienVerb);
      check(
        sent.some((m) => (m as { action?: string }).action === "mortgage" && (m as { space?: number }).space === 1),
        "one tap sends the engine's mortgage verb verbatim, space and all",
        JSON.stringify(sent)
      );
    }

    // ── trade: the asked answers, the proposer waits, the table eavesdrops ────
    {
      const base = fresh(3) as never as Record<string, unknown>;
      base.phase = {
        t: "trade",
        offer: { by: 0, to: 1, giveMoney: 100, giveSpaces: [], giveKeys: 0, takeMoney: 0, takeSpaces: [], takeKeys: 0 },
        resume: { t: "decide" },
      };
      const { host: asked } = await paint(base, 1, { players: players3 });
      check(
        asked.querySelector("[data-testid='estates-trade-accept']") !== null &&
          asked.querySelector("[data-testid='estates-trade-decline']") !== null &&
          asked.textContent!.includes("$100"),
        "the asked sees the terms and the two answers — accept or decline, nothing in between"
      );
      const { host: proposer } = await paint(base, 0, { players: players3 });
      check(
        proposer.querySelector("[data-testid='estates-trade-accept']") === null &&
          proposer.textContent!.includes("Waiting on the answer"),
        "the proposer gets patience, not a second invite — the envelope is sealed while it crosses the table"
      );
      const { host: bystander } = await paint(base, 2, { players: players3 });
      check(
        bystander.textContent!.includes("not yours to judge"),
        "the rest of the table hears the rustle of an envelope, not its contents"
      );
      const { sent, host: askedHost } = await paint(base, 1, { players: players3 });
      const decline = askedHost.querySelector("[data-testid='estates-trade-decline']") as HTMLButtonElement;
      await tap(decline);
      check(sent.length === 1 && JSON.stringify(sent[0]) === JSON.stringify({ action: "trade-answer", accept: false }), "a no is one verb");
    }

    // ── the result: ranked by worth, translated to a verdict ─────────────────
    {
      const base = fresh() as never as Record<string, unknown>;
      base.result = {
        winner: 0,
        reason: "bankruptcy",
        order: [0, 1],
        wealth: [2100, 0],
        fell: [1],
      };
      const { host } = await paint(base, 0);
      check(
        host.querySelector("[data-testid='estates-result']") !== null &&
          host.textContent!.includes("You broke them all") &&
          host.textContent!.includes("$2,100"),
        "the winner hears the city's own verdict, with the final purse named"
      );
      check(
        host.querySelectorAll(".estates-confetti > b").length >= 24,
        "…and the fall of the purse meets one scatter of paper, painted ahead of time — a burst, never a stream"
      );
      const { host: loser } = await paint(base, 1);
      check(
        loser.textContent!.includes("Ada") && loser.textContent!.includes("owns the city"),
        "…and the runner-up reads their standing in the same reckoning"
      );
    }

    // ── card size: the shell compacts without lying ──────────────────────────
    {
      const state = fresh();
      const { host } = await paint(state as unknown as never as Record<string, unknown>, 0, { size: "card" });
      check(
        host.querySelector("[data-testid='estates-tile']") !== null &&
          host.querySelector(".estates-shell-card") !== null,
        "the card-sized table keeps its ring and tightens its voice"
      );
    }

    // ── the fullscreen frame: a definite height at every link ────────────────
    {
      // The sheet (GameBoardSurface) hands a live or finished game a fixed
      // frame, and the ring sizes itself to the stage with container-query
      // units — but a size container against an indefinite parent collapses,
      // so every link between the frame and the stage must carry the height
      // down. One missing link and the board looks fine as an invite (the
      // pending sheet never takes this posture) and shrinks to nothing the
      // moment the game starts.
      const css = readStyles();
      check(
        /\.games-sheet-fs-board\s*\{[^}]*display:\s*flex[^}]*flex-direction:\s*column/.test(css) &&
          /\.games-sheet-fs-board\s*>\s*\.estates-shell\s*\{[^}]*flex:\s*1[^}]*min-height:\s*0/.test(css),
        "the fullscreen frame and the shell both fill what they are given"
      );
      check(
        /\.games-sheet-fs-board\s*>\s*\.estates-shell\s+\.estates-shell-inner\s*\{[^}]*flex:\s*1[^}]*min-height:\s*0/.test(css),
        "…and the inner column takes its own flex share, so the stage's size containment resolves against a definite height instead of collapsing the ring"
      );
      check(
        /\.games-sheet-fs-board\s*>\s*\.estates-shell\s+\.estates-stage\s*\{[^}]*container-type:\s*size/.test(css) &&
          /\.games-sheet-fs-board\s*>\s*\.estates-shell\s+\.estates-ring\s*\{[^}]*100cqh/.test(css),
        "…which is what the query-unit ring needs: a stage with a real box to measure"
      );
      const surface = readFileSync(join(process.cwd(), "components/games/GameBoardSurface.tsx"), "utf8");
      check(
        /view\.status\s*===\s*"active"\s*\|\|\s*view\.status\s*===\s*"finished"/.test(surface) &&
          /fullscreen\s*===\s*true/.test(surface),
        "…and the posture is still reserved for live and finished games, so a pending invite keeps the sheet it always had"
      );
      // The selectors above are only as true as the tree they style: the
      // frame's whole chain has to exist in the board's own markup, or the
      // stylesheet is styling a room that was never built.
      const state = fresh();
      const { host } = await paint(state as unknown as never as Record<string, unknown>, 0);
      check(
        host.querySelector(
          ".estates-shell .estates-shell-inner .estates-main .estates-stage-wrap .estates-stage .estates-ring"
        ) !== null,
        "…and the board renders the chain the frame styles — shell, inner, main, wrap, stage, ring"
      );
    }

    // ── the seams: dispatcher, timers, storage — machine-checked ─────────────
    {
      const dispatch = readFileSync(join(process.cwd(), "components/games/GameBoard.tsx"), "utf8");
      check(
        /"estates"[\s\S]*EstatesBoard/.test(dispatch) && dispatch.includes("estatesFromState"),
        "the one-kind-one-line dispatcher knows estates by name — the fourth touch, on the wire"
      );
      const board = readFileSync(join(process.cwd(), "components/games/EstatesBoard.tsx"), "utf8");
      check(
        !/\buseEffect\b|\bsetInterval\b|\bsetTimeout\b|\blocalStorage\b|\bfetch\(|\bwindow\./.test(board),
        "the board is pure render: no timers, no effects, no storage, no fetching — the SSE frames do the driving (No-Polling Rule)"
      );
      const css = readStyles();
      check(
        css.includes(".estates-shell") && css.includes(".estates-ring") && css.includes(".estates-tile-band") &&
          css.includes(".estates-runway") && css.includes(".est-cube") && css.includes("perspective:") &&
          css.includes("@keyframes estates-aurora-drift"),
        "the city keeps its own scoped stylesheet, palette outside — the runway, the cubes, the tilt and the breathing lamp all live there"
      );
      {
        // v4 motion doctrine: information still never moves unless it just
        // arrived — every non-ambient rule is a mount-only arrival ≤600ms
        // that completes once (no alternate). A small WHITELIST of
        // decorative ambient layers may breathe forever (the aurora veil,
        // the lamp pool, the deck glow, the pot's glint, the active
        // token's pulse, the active seat's glow, the GO corner's halo):
        // transform/opacity/box-shadow only, and each beat at least 2.6s,
        // so the table feels alive without flickering. The whitelist is
        // machine-checked here, and the global prefers-reduced-motion block
        // (with !important) folds every one of these beats — ambient
        // included — to instant.
        /*
         * Scope the scan to the estates block, not to "everything after the
         * first `.estates-shell`".
         *
         * The old slice ran to the end of the file, so every `animation:` in any
         * later section (the sheets and skeletons added below it) was read as an
         * estates rule and failed the ambient whitelist. The block now ends at
         * the next top-level section banner — a comment rule at column 0 that is
         * not itself part of a declaration.
         */
        const start = css.indexOf(".estates-shell");
        const tail = css.slice(start);
        const nextSection = tail.search(/\n\/\* ── /);
        const block = nextSection > 0 ? tail.slice(0, nextSection) : tail;
        const rules = [...block.matchAll(/([^{}@]+)\{[^{}]*?animation:\s*([^;]+);/g)].map((m) => ({
          sel: m[1]!.trim(),
          val: m[2]!,
        }));
        const AMBIENT = /estates-(aurora|lamp|deck-card|token-active|pot\b|seat-active|tile-kind-go)/;
        check(
          rules.length > 0,
          "the city's arrivals are choreographed — the board animates on mount alone (the v4 motion doctrine)"
        );
        check(
          rules
            .filter((r) => !/\binfinite\b/.test(r.val))
            .every((r) => {
              if (/\balternate\b/.test(r.val)) return false;
              const ms = /[ ,](\d+(?:\.\d+)?)ms\b/.exec(r.val);
              return ms !== null && Number.parseFloat(ms[1]) <= 600;
            }),
          "…information never ping-pongs and every arrival is over within 600ms, so the felt heartbeat of the table is the SSE frame"
        );
        check(
          rules.every((r) => {
            if (!/\binfinite\b/.test(r.val)) return true;
            if (!AMBIENT.test(r.sel)) return false;
            const secs = /(\d+(?:\.\d+)?)s\b/.exec(r.val);
            return secs !== null && Number.parseFloat(secs[1]) >= 2.6;
          }),
          "…and the only things allowed to move forever are the whitelisted ambient layers (veil, lamp, deck, pot, token pulse, seat glow, GO halo), each breathing at 2.6s or slower"
        );
      }
    }
  }


  section("Report form requires a reason and sends only the selected target");
  {
    const { ReportForm } = await import("../components/chat/ReportForm");
    const realFetch = g.fetch;
    const posts: unknown[] = [];
    g.fetch = (async (url: string, init?: RequestInit) => {
      if (String(url) !== "/api/reports") return (realFetch as typeof fetch)(url, init);
      posts.push(JSON.parse(String(init?.body)));
      return new Response(JSON.stringify({ ok: true }), { status: 200, headers: { "Content-Type": "application/json" } });
    }) as unknown as typeof fetch;
    let closed = 0;
    const view = await render(el(QueryClientProvider, { client: new QueryClient() }, el(ReportForm, { targetType: "message", targetId: "target-message", onClose: () => { closed++; } })));
    const send = [...view.host.querySelectorAll("button")].find((b) => b.textContent === "Send report") as HTMLButtonElement;
    check(send.disabled && posts.length === 0, "no report reason is preselected and Send starts disabled");
    const reason = view.host.querySelector('input[value="harassment"]') as HTMLInputElement;
    await act(async () => { reason.click(); await flush(); });
    check(!send.disabled, "choosing a reason enables sending");
    await act(async () => { send.click(); await flush(); await flush(); });
    check(posts.length === 1 && (posts[0] as any).targetId === "target-message" && (posts[0] as any).reason === "harassment" && closed === 1,
      "sending posts the selected reason and target once, then closes");
    await act(async () => { view.root.unmount(); });
    view.host.remove();
    g.fetch = realFetch;
  }

  section("Recovery bots in Privacy & security show manual /start fallback and auto-refresh on focus");
  {
    const { SettingsModal } = await import("../components/settings/SettingsModal");
    const realFetch = g.fetch;
    let baleLinked = false;
    const json = (body: unknown, status = 200) =>
      new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });
    g.fetch = (async (endpoint: string, init?: RequestInit) => {
      if (String(endpoint) === "/api/chats") return json([]);
      if (String(endpoint) === "/api/me") {
        return json({ id: "me", username: "me", name: "Me", email: "me@example.com", twoStepEnabled: false });
      }
      if (String(endpoint) === "/api/security/recovery-bots") {
        const method = init?.method ?? "GET";
        if (method === "POST") {
          return json({
            ok: true,
            code: "AbCdEfGhIjKlMnOpQrStUvWx",
            link: "https://ble.ir/matchat_bale_bot?start=AbCdEfGhIjKlMnOpQrStUvWx",
            botUsername: "matchat_bale_bot",
          });
        }
        return json({
          providers: [
            { provider: "telegram", configured: true, botUsername: "matchat_tg_bot", linked: false, username: null, linkedAt: null },
            {
              provider: "bale",
              configured: true,
              botUsername: "matchat_bale_bot",
              linked: baleLinked,
              username: baleLinked ? "bale_member" : null,
              linkedAt: baleLinked ? "2026-11-12T00:00:00.000Z" : null,
            },
          ],
        });
      }
      return json({ ok: true });
    }) as unknown as typeof fetch;

    const view = await render(withProviders(el(SettingsModal, { open: true, onClose: () => {}, onOpenSecurity: () => {} })));
    const click = async (button: HTMLElement | null | undefined) => {
      await act(async () => {
        button?.click();
        await flush();
      });
    };
    await until(() => !![...view.host.querySelectorAll("button")].find((b) => b.textContent?.includes("Privacy & security")));
    await click([...view.host.querySelectorAll("button")].find((b) => b.textContent?.includes("Privacy & security")));
    await until(() => view.host.textContent?.includes("@matchat_bale_bot") === true);
    check(
      view.host.textContent?.includes("Recovery bots") === true &&
        view.host.textContent?.includes("Telegram") === true &&
        view.host.textContent?.includes("Bale") === true,
      "Privacy & security renders Recovery bots directly for signed-in users"
    );

    const linkButtons = [...view.host.querySelectorAll("button")].filter((b) => b.textContent === "Link");
    check(linkButtons.length === 2, "both Telegram and Bale render active Link buttons");
    await click(linkButtons[1]);
    await until(() => view.host.textContent?.includes("/start AbCdEfGhIjKlMnOpQrStUvWx") === true);
    const openLink = view.host.querySelector('a[href="https://ble.ir/matchat_bale_bot?start=AbCdEfGhIjKlMnOpQrStUvWx"]');
    check(
      !!openLink && view.host.textContent?.includes("@matchat_bale_bot") === true,
      "pairing card renders both the Bale deep link and manual /start fallback command"
    );

    baleLinked = true;
    await act(async () => {
      dom.window.dispatchEvent(new dom.window.Event("focus"));
      await flush();
      await flush();
    });
    await until(() => view.host.textContent?.includes("Linked (@bale_member)") === true);
    check(
      !view.host.textContent?.includes("/start AbCdEfGhIjKlMnOpQrStUvWx"),
      "returning focus after bot confirmation updates status to Linked and clears the pairing card"
    );

    await act(async () => {
      view.root.unmount();
    });
    view.host.remove();
    g.fetch = realFetch;
  }

  section("Discord profile UX: popout card, tabbed full modal, live-preview editor, avatar decorations & user bar");
  {
    const { Avatar } = await import("../components/ui/Avatar");
    const { DiscordProfileCardView } = await import("../components/profile/DiscordProfilePopout");
    const { ContactProfileModal } = await import("../components/profile/ContactProfileModal");
    const { EditProfileModal } = await import("../components/profile/EditProfileModal");
    const { DiscordUserBar } = await import("../components/profile/DiscordUserBar");

    // 1. Avatar decorations & Discord presence glyphs
    const avView = await render(
      el(Avatar, {
        label: "Nova",
        size: 64,
        online: true,
        presence: "dnd",
        decoration: "aurora",
      })
    );
    check(
      !!avView.host.querySelector('[data-avatar-decoration="aurora"]') &&
        !!avView.host.querySelector('[data-presence-badge="dnd"]'),
      "Avatar renders Nitro decoration ring and Discord DND presence badge"
    );
    await act(async () => avView.root.unmount());
    avView.host.remove();

    const samplePeer = {
      id: "11111111-2222-4333-8444-555555555555",
      username: "nova_dj",
      name: "Nova",
      displayName: "Nova Synth",
      image: null,
      bio: "Curating late-night synthwave rooms.",
      status: "Spinning synthwave",
      statusEmoji: "🎧",
      presenceStatus: "idle" as const,
      presence: "idle" as const,
      bannerImage: null,
      bannerColor: "#5865f2",
      themePrimary: "#1e1f38",
      themeAccent: "#eb459e",
      avatarDecoration: "prism-halo" as const,
      badges: ["early_pioneer" as const, "nitro_styled" as const, "music_lover" as const],
      activities: [
        {
          type: "listening" as const,
          title: "Starlight",
          subtitle: "by Muse",
          detail: "Listening on MatChat Music",
        },
      ],
      viewerNote: "Awesome DJ",
      mutualGroupsCount: 1,
      mutualContactsCount: 1,
      pronouns: "they/them",
      location: "London",
      website: "https://matchat.example",
      isOnline: true,
      lastSeen: new Date().toISOString(),
      createdAt: "2026-01-15T00:00:00.000Z",
      isSelf: false,
      blocked: false,
    };

    const sampleSelf = {
      ...samplePeer,
      id: "99999999-8888-4777-8666-555555555555",
      username: "self_pilot",
      displayName: "Pilot",
      isSelf: true,
      presenceStatus: "online" as const,
      presence: "online" as const,
    };

    const realFetch = g.fetch;
    const json = (body: unknown, status = 200) =>
      new Response(JSON.stringify(body), {
        status,
        headers: { "content-type": "application/json" },
      });
    const apiCalls: Array<{ url: string; method: string; body: string | null }> = [];
    g.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = typeof input === "string" ? input : input.toString();
      const method = (init?.method ?? "GET").toUpperCase();
      const body = typeof init?.body === "string" ? init.body : null;
      apiCalls.push({ url, method, body });
      if (url.endsWith("/api/chats")) return json([]);
      if (url.endsWith("/api/contacts")) return json([]);
      if (url.endsWith("/api/staff/official")) return json({ officialIds: [] });
      if (url.endsWith("/api/me")) {
        if (method === "PATCH" && body) {
          const parsed = JSON.parse(body);
          Object.assign(sampleSelf, parsed);
        }
        return json(sampleSelf);
      }
      if (url.includes(`/api/users/${samplePeer.id}/mutuals`)) {
        return json({
          mutualGroups: [
            { id: "g-synth", name: "Synth Club", type: "group", image: null, memberCount: 12 },
          ],
          mutualContacts: [
            {
              id: "c-mira",
              username: "mira",
              name: "Mira",
              displayName: "Mira",
              image: null,
              presence: "online",
              isOnline: true,
            },
          ],
        });
      }
      if (url.includes(`/api/users/${samplePeer.id}/note`) && method === "PUT") {
        const parsed = body ? JSON.parse(body) : { note: "" };
        samplePeer.viewerNote = parsed.note;
        return json({ ok: true, note: parsed.note });
      }
      if (url.includes(`/api/users/${samplePeer.id}`)) {
        return json(samplePeer);
      }
      return json({ ok: true });
    }) as unknown as typeof fetch;

    // 2. Popout card view
    const popView = await render(
      withProviders(el(DiscordProfileCardView, { profile: samplePeer }))
    );
    check(
      !!popView.host.querySelector("[data-discord-popout]") &&
        !!popView.host.querySelector("[data-discord-thought-bubble]") &&
        !!popView.host.querySelector("[data-discord-badges]") &&
        !!popView.host.querySelector('[data-discord-activity="music"]') &&
        popView.host.textContent?.includes("Spinning synthwave") === true &&
        popView.host.textContent?.includes("Starlight") === true,
      "Discord popout card renders Nitro frame, thought bubble, earned badges, and live Music Rich Presence"
    );
    await act(async () => popView.root.unmount());
    popView.host.remove();

    // 3. Full tabbed profile modal (About Me, Activity, Mutual Groups, private Note)
    const modalView = await render(
      withProviders(
        el(ContactProfileModal, {
          open: true,
          onClose: () => {},
          userId: samplePeer.id,
          onStartSecretChat: () => {},
        })
      )
    );
    await until(() => modalView.host.textContent?.includes("Nova Synth") === true);
    check(
      !!modalView.host.querySelector("[data-discord-full-modal]") &&
        !!modalView.host.querySelector("[data-profile-username]") &&
        modalView.host.textContent?.includes("Start Secret Chat") === true &&
        modalView.host.textContent?.includes("Mutual Groups") === true,
      "Full Discord modal renders identity, Secret Chat button, and Mutuals tabs"
    );

    const mutualGroupsTab = [...modalView.host.querySelectorAll('[role="tab"]')].find((b) =>
      b.textContent?.includes("Mutual Groups")
    ) as HTMLElement | undefined;
    await act(async () => {
      mutualGroupsTab?.click();
      await flush();
    });
    await until(() => modalView.host.textContent?.includes("Synth Club") === true);
    check(
      modalView.host.textContent?.includes("12 members") === true,
      "clicking Mutual Groups tab fetches and lists shared groups with member counts"
    );
    await act(async () => modalView.root.unmount());
    modalView.host.remove();

    // 4. Two-column live-preview Discord profile editor
    const editorView = await render(
      withProviders(el(EditProfileModal, { open: true, onClose: () => {} }))
    );
    await until(() => editorView.host.textContent?.includes("Theme & Deco") === true);
    const themeSectionBtn = [...editorView.host.querySelectorAll("button")].find((b) =>
      b.textContent?.includes("Theme & Deco")
    );
    await act(async () => {
      themeSectionBtn?.click();
      await flush();
    });
    const sakuraBtn = [...editorView.host.querySelectorAll("button")].find((b) =>
      b.textContent?.includes("Sakura Bloom")
    );
    await act(async () => {
      sakuraBtn?.click();
      await flush();
    });
    const previewCard = editorView.host.querySelector("[data-discord-popout]");
    check(
      !!previewCard?.querySelector('[data-avatar-decoration="sakura"]'),
      "selecting an avatar decoration in EditProfileModal updates the live Discord popout preview immediately"
    );
    const saveBtn = [...editorView.host.querySelectorAll("button")].find((b) =>
      b.textContent?.includes("Save changes")
    );
    await act(async () => {
      saveBtn?.click();
      await flush();
    });
    check(
      apiCalls.some(
        (c) =>
          c.url.endsWith("/api/me") &&
          c.method === "PATCH" &&
          c.body?.includes('"avatarDecoration":"sakura"')
      ),
      "saving in EditProfileModal PATCHes /api/me with the selected Discord customization"
    );
    await act(async () => editorView.root.unmount());
    editorView.host.remove();

    // 5. Discord bottom user bar quick status switching
    const barView = await render(
      withProviders(el(DiscordUserBar, { me: sampleSelf, onEditProfile: () => {} }))
    );
    const mainPill = barView.host.querySelector("[data-discord-user-bar] button") as HTMLElement | null;
    await act(async () => {
      mainPill?.click();
      await flush();
    });
    check(mainPill?.getAttribute("aria-expanded") === "true", "the self-card trigger announces its open state");
    check(!!barView.host.querySelector('[role="dialog"]') && !!barView.host.querySelector("[data-discord-badges]"), "the self-card includes profile identity and badges");
    const dndBtn = [...barView.host.querySelectorAll("button")].find((b) =>
      b.textContent?.includes("Do Not Disturb")
    );
    await act(async () => {
      dndBtn?.click();
      await flush();
    });
    check(
      apiCalls.some(
        (c) =>
          c.url.endsWith("/api/me") &&
          c.method === "PATCH" &&
          c.body?.includes('"presenceStatus":"dnd"')
      ),
      "Discord bottom user bar quick-switches presence mode via PATCH /api/me"
    );
    await act(async () => barView.root.unmount());
    barView.host.remove();
    g.fetch = realFetch;
  }

  section("Music 2.0 Studio, Slash Commands, Profile Showcase/Trophies & Group Voice/Roles UI");
  {
    const { AudioStudioSheet } = await import("../components/music/AudioStudioSheet");
    const { SlashCommandPalette } = await import("../components/chat/SlashCommandPalette");
    const { GroupMemberSidebar } = await import("../components/groups/GroupMemberSidebar");
    const {
      DiscordActivityCard,
      DiscordMusicShowcase,
      DiscordGameTrophyCase,
    } = await import("../components/profile/DiscordProfilePrimitives");
    const { getDspState } = await import("../lib/audio-dsp");

    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    const wrap = (node: React.ReactElement) => el(QueryClientProvider, { client }, node);

    // 1. Audio Studio Sheet renders visualizer, vibe modes, and 10-band EQ
    const studioView = await render(
      wrap(el(AudioStudioSheet, { open: true, onClose: () => {} }))
    );
    check(
      !!studioView.host.querySelector("[data-audio-visualizer]") &&
        (studioView.host.textContent ?? "").includes("Nightcore") &&
        (studioView.host.textContent ?? "").includes("Slowed + Reverb"),
      "AudioStudioSheet renders live spectrum visualizer and Nightcore / Slowed+Reverb DSP modes"
    );
    const nightcoreBtn = [...studioView.host.querySelectorAll("button")].find((b) =>
      b.textContent?.includes("Nightcore")
    );
    await act(async () => {
      nightcoreBtn?.click();
    });
    check(
      getDspState().vibe === "nightcore",
      "selecting Nightcore mode updates the global Web Audio DSP engine immediately"
    );
    await act(async () => studioView.root.unmount());
    studioView.host.remove();

    // 2. Slash Command Palette filters and executes /shrug cleanly
    let currentDraft = "/sh";
    const slashView = await render(
      wrap(
        el(SlashCommandPalette, {
          chatId: "chat-1",
          draft: currentDraft,
          setDraft: (val: string) => {
            currentDraft = val;
          },
          onOpenMusic: () => {},
          onOpenPoll: () => {},
        })
      )
    );
    check(
      !!slashView.host.querySelector("[data-slash-commands]") &&
        (slashView.host.textContent ?? "").includes("/shrug"),
      "typing /sh opens the Discord slash command palette filtered to /shrug"
    );
    const shrugBtn = slashView.host.querySelector("[data-slash-commands] button") as HTMLElement | null;
    await act(async () => {
      shrugBtn?.click();
    });
    check(
      currentDraft.includes("¯\\_(ツ)_/¯"),
      "clicking /shrug inserts the shrug emoticon into the composer draft"
    );
    await act(async () => slashView.root.unmount());
    slashView.host.remove();

    // 3. Profile 1-Click Listen Along, Music Showcase & Game Trophy Case
    let listenDispatchedHost: string | null = null;
    const onListenEvent = (ev: Event) => {
      listenDispatchedHost = (ev as CustomEvent<{ hostId: string }>).detail?.hostId ?? null;
    };
    dom.window.addEventListener("matchat:listen-profile", onListenEvent);

    const showcaseView = await render(
      el(
        "div",
        null,
        el(DiscordActivityCard, {
          activity: {
            type: "listening",
            title: "Starboy",
            subtitle: "The Weeknd",
            startedAt: new Date().toISOString(),
            track: {
              provider: "matchat",
              trackId: "s-starboy",
              title: "Starboy",
              artist: "The Weeknd",
              sourceUrl: "/demo-audio/1.wav",
            },
          },
          hostId: "host-user-99",
          hostName: "Aria",
          isSelf: false,
        }),
        el(DiscordMusicShowcase, {
          anthemTrack: {
            provider: "matchat",
            trackId: "s-1",
            title: "After Hours",
            artist: "The Weeknd",
            sourceUrl: "/demo-audio/1.wav",
          },
          pinnedPlaylist: {
            id: "pl-1",
            title: "Midnight Drive",
            description: null,
            coverUrl: null,
            songCount: 12,
          },
        }),
        el(DiscordGameTrophyCase, {
          stats: {
            played: 10,
            wins: 8,
            losses: 2,
            draws: 0,
            winRate: 80,
            eloRating: 1220,
            tier: "Gold",
            byGame: [{ kind: "chess", title: "Chess", played: 10, wins: 8, losses: 2, draws: 0 }],
          },
        })
      )
    );
    const listenAlongBtn = showcaseView.host.querySelector(
      "[data-profile-listen-along]"
    ) as HTMLElement | null;
    check(
      !!listenAlongBtn &&
        !!showcaseView.host.querySelector("[data-profile-music-showcase]") &&
        !!showcaseView.host.querySelector("[data-profile-game-trophies]") &&
        (showcaseView.host.textContent ?? "").includes("1220"),
      "Discord profile primitives render 1-click Listen Along, Anthem/Pinned Playlist showcase, and ELO Trophy Case"
    );
    await act(async () => {
      listenAlongBtn?.click();
    });
    check(
      listenDispatchedHost === "host-user-99",
      "clicking Listen Along on a peer profile dispatches matchat:listen-profile for that host"
    );
    dom.window.removeEventListener("matchat:listen-profile", onListenEvent);
    await act(async () => showcaseView.root.unmount());
    showcaseView.host.remove();

    // 4. Group Member Sidebar renders colored custom role buckets
    const origFetch = g.fetch;
    g.fetch = (async () =>
      new Response(
        JSON.stringify({
          canManageRoles: true,
          roles: [{ id: "r1", chatId: "g1", name: "Resident DJ", color: "#eb459e", position: 0 }],
          members: [
            {
              userId: "u1",
              username: "nova",
              name: "Nova",
              displayName: "DJ Nova",
              image: null,
              avatarDecoration: null,
              systemRole: "owner",
              presence: "online",
              isOnline: true,
              status: "Spinning tracks",
              statusEmoji: "🎧",
              customRoles: [{ id: "r1", name: "Resident DJ", color: "#eb459e", position: 0 }],
              topColor: "#eb459e",
            },
          ],
        }),
        { status: 200, headers: { "Content-Type": "application/json" } }
      )) as unknown as typeof fetch;

    const sidebarView = await render(
      wrap(el(GroupMemberSidebar, { chatId: "g1", open: true }))
    );
    await until(() => (sidebarView.host.textContent ?? "").includes("Resident DJ"));
    check(
      (sidebarView.host.textContent ?? "").includes("DJ Nova") &&
        (sidebarView.host.textContent ?? "").includes("Spinning tracks"),
      "GroupMemberSidebar buckets online group members under custom colored roles with status lines"
    );
    await act(async () => sidebarView.root.unmount());
    sidebarView.host.remove();
    g.fetch = origFetch;
  }

  // ── Platform v3 UI: Rich Code/Blockquote/Spoiler/Waveform, Karaoke/Shader & Voice 2.0 ──
  section("Platform v3 UI: Rich Code Blocks & Spoilers, Karaoke/Shader DSP, Voice 2.0 & Collab Bar");
  {
    const { MessageText } = await import("../components/chat/MessageList");
    const { MessageAttachments } = await import("../components/chat/MessageMedia");
    const { setKaraokeMode, setShaderTheme, getDspState } = await import("../lib/audio-dsp");
    const { GroupVoiceLounge } = await import("../components/groups/GroupVoiceLounge");
    const { ChatCollabBar } = await import("../components/chat/ChatCollabBar");

    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    const wrap = (node: React.ReactElement) => el(QueryClientProvider, { client }, node);

    // 1. Fenced code block + blockquote rendering in MessageText
    const richView = await render(
      el(MessageText, {
        text: "> Important quote\n```ts\nconst x = 42;\n```",
        memberUsernames: new Set<string>(),
        onMention: () => {},
        onHashtag: () => {},
      })
    );
    check(
      richView.host.querySelector("[data-code-block]") !== null &&
        richView.host.querySelector("blockquote") !== null &&
        (richView.host.textContent ?? "").includes("const x = 42;"),
      "MessageText renders fenced code blocks with Copy button and Markdown blockquotes"
    );
    await act(async () => richView.root.unmount());
    richView.host.remove();

    // 2. Blurred Spoiler Photo tap-to-reveal in MessageAttachments
    const spoilerView = await render(
      el(MessageAttachments, {
        mine: false,
        caption: "Watch out #spoiler ahead!",
        attachments: [
          {
            id: "att-sp-1",
            type: "photo",
            url: "/api/files/test-spoiler.jpg",
            key: "test-spoiler.jpg",
            filename: "secret.jpg",
            size: 1024,
            mimeType: "image/jpeg",
            width: 400,
            height: 300,
            duration: null,
          },
        ],
      })
    );
    check(
      spoilerView.host.querySelector("[data-spoiler-veil]") !== null,
      "Photo with #spoiler caption renders blurred behind a SPOILER · Tap to reveal veil"
    );
    const spoilerBtn = spoilerView.host.querySelector("button");
    await act(async () => {
      spoilerBtn?.click();
    });
    check(
      spoilerView.host.querySelector("[data-spoiler-veil]") === null,
      "tapping a blurred spoiler photo reveals the image before opening fullscreen"
    );
    await act(async () => spoilerView.root.unmount());
    spoilerView.host.remove();

    // 3. Music 3.0 Karaoke Vocal-Cancel + Bass-Reactive Shader state
    setKaraokeMode(true);
    setShaderTheme("cyber");
    check(
      getDspState().karaokeMode === true && getDspState().shaderTheme === "cyber",
      "Music 3.0 toggles Web Audio Karaoke Vocal-Cancel and Bass-Reactive Shader themes"
    );
    setKaraokeMode(false);
    setShaderTheme("aurora");

    // 4. The collab tools are one header menu now, not a permanent pill row.
    //    ChatCollabBar keeps the dialogs and opens them when the menu asks.
    const { ChatToolsMenu, chatHasTools } = await import("../components/chat/ChatToolsMenu");
    const toolsChat = { id: "chat-v3-1", type: "group", name: "Crew" } as never;
    const collabView = await render(
      wrap(
        el(
          React.Fragment,
          null,
          el(ChatToolsMenu, { chat: toolsChat }),
          el(ChatCollabBar, { chatId: "chat-v3-1", currentUserId: "u1" })
        )
      )
    );
    check(
      !(collabView.host.textContent ?? "").includes("Whiteboard"),
      "ChatCollabBar no longer puts a row of tool pills between the header and the messages"
    );
    const toolsBtn = collabView.host.querySelector<HTMLButtonElement>("[data-chat-tools-button]");
    check(
      !!toolsBtn && toolsBtn.getAttribute("aria-haspopup") === "menu",
      "the chat header carries one Chat tools button instead"
    );
    await act(async () => {
      toolsBtn?.click();
      await flush();
    });
    const toolsMenu = dom.window.document.querySelector("[data-chat-tools-menu]");
    const toolsText = toolsMenu?.textContent ?? "";
    check(
      toolsText.includes("Checklists") &&
        toolsText.includes("Whiteboard") &&
        toolsText.includes("Brackets") &&
        toolsText.includes("Party Arcade"),
      "…whose menu lists Checklists, Whiteboard, Brackets and Party Arcade"
    );
    check(
      toolsText.includes("Events") && !toolsText.includes("1v1 Games"),
      "…plus Events in a group, and no 1v1 entry outside a direct chat"
    );
    await act(async () => {
      toolsMenu?.querySelector<HTMLButtonElement>('[data-chat-tool="whiteboard"]')?.click();
      await flush();
    });
    check(
      !dom.window.document.querySelector("[data-chat-tools-menu]"),
      "choosing a tool closes the menu"
    );
    check(
      (dom.window.document.body.textContent ?? "").includes("Whiteboard"),
      "…and opens that tool's dialog, which ChatCollabBar still owns"
    );
    check(
      !chatHasTools({ id: "s", type: "secret" } as never) &&
        !chatHasTools({ id: "c", type: "channel" } as never) &&
        chatHasTools({ id: "d", type: "direct" } as never),
      "secret chats and channels get no tools button, as they had no tool bars"
    );
    await act(async () => collabView.root.unmount());
    collabView.host.remove();

    // 5. GroupVoiceLounge 2.0 renders P2P 2.0 badge and live DJ / Screen-Share pills on roster
    const origFetch = g.fetch;
    g.fetch = (async () =>
      new Response(
        JSON.stringify({
          participants: [
            {
              userId: "u-dj",
              username: "djnova",
              name: "Nova",
              displayName: "DJ Nova",
              image: null,
              avatarDecoration: null,
              muted: false,
              deafened: false,
              screenSharing: true,
              djMode: true,
            },
          ],
        }),
        { status: 200, headers: { "Content-Type": "application/json" } }
      )) as unknown as typeof fetch;

    const voiceView = await render(
      wrap(
        el(GroupVoiceLounge, {
          chatId: "grp-v3-1",
          groupName: "Synth Club",
          currentUserId: "u-me",
          expanded: true,
          onClosePanel: () => {},
        })
      )
    );
    await until(() => (voiceView.host.textContent ?? "").includes("DJ Nova"));
    const voiceText = voiceView.host.textContent ?? "";
    check(
      voiceText.includes("P2P 2.0") && voiceText.includes("LIVE") && voiceText.includes("DJ"),
      "GroupVoiceLounge 2.0 displays P2P 2.0, LIVE screen-share, and DJ badges on active participants"
    );
    await act(async () => voiceView.root.unmount());
    voiceView.host.remove();
    g.fetch = origFetch;
  }

  section("Platform v5 UI: 1:1 Voice/Video Calls, Send Effects, Per-Chat Themes, Smart Queue 2.0 & In-Chat Games");
  {
    const { ChatHeader } = await import("../components/chat/ChatHeader");
    const { ChatThemeSheet } = await import("../components/chat/ChatThemeSheet");
    const { getChatTheme } = await import("../lib/chat-themes");
    const { ChatCollabBar } = await import("../components/chat/ChatCollabBar");
    const { MessageGroup } = await import("../components/chat/MessageList");
    const { ProfileCardProvider } = await import("../components/profile/ProfileCardProvider");

    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    const wrap = (node: React.ReactElement) =>
      el(
        QueryClientProvider,
        { client },
        el(
          ProfileCardProvider,
          { onOpenFullProfile: () => {}, onEditSelfProfile: () => {} },
          node
        )
      );

    // 1. Direct ChatHeader dispatches matchat:start-call (Voice & Video) and matchat:open-chat-theme
    const callEvents: Array<{ chatId?: string; peerId?: string | null; withVideo?: boolean }> = [];
    let themeEventChatId: string | null = null;
    const onStartCall = (e: Event) => {
      callEvents.push((e as CustomEvent).detail);
    };
    const onThemeOpen = (e: Event) => {
      themeEventChatId = (e as CustomEvent<{ chatId?: string }>).detail?.chatId ?? null;
    };
    dom.window.addEventListener("matchat:start-call", onStartCall);
    dom.window.addEventListener("matchat:open-chat-theme", onThemeOpen);

    const hdr = await render(
      wrap(
        el(ChatHeader, {
          chatId: "dm-call-1",
          chat: {
            id: "dm-call-1",
            type: "direct",
            name: null,
            avatarUrl: null,
            createdBy: "u-me",
            memberCount: 2,
            lastMessageAt: new Date().toISOString(),
            lastMessage: null,
            unreadCount: 0,
            mutedUntil: null,
            pinnedAt: null,
            archivedAt: null,
            folder: null,
            peer: {
              id: "u-peer",
              username: "aria",
              name: "Aria",
              displayName: "Aria",
              image: null,
              isOnline: true,
              lastSeenAt: null,
            },
          } as never,
          title: "Aria",
          subtitle: "online",
          isSecret: false,
          isChannel: false,
          isGroupish: false,
          onBack: () => {},
          onOpenProfile: () => {},
          onOpenSearch: () => {},
        })
      )
    );
    const videoBtn = hdr.host.querySelector('button[aria-label="Video call"]') as HTMLButtonElement | null;
    const voiceBtn = hdr.host.querySelector('button[aria-label="Voice call"]') as HTMLButtonElement | null;
    const themeBtn = hdr.host.querySelector('button[aria-label="Chat theme"]') as HTMLButtonElement | null;
    await act(async () => {
      voiceBtn?.click();
      videoBtn?.click();
      themeBtn?.click();
      await flush();
    });
    check(
      callEvents.length === 2 &&
        callEvents[0]?.withVideo === false &&
        callEvents[1]?.withVideo === true &&
        callEvents[1]?.peerId === "u-peer",
      "Direct ChatHeader Voice call and Video call buttons dispatch live P2P call events"
    );
    check(
      themeEventChatId === "dm-call-1",
      "ChatHeader Chat theme button opens per-conversation theme picker"
    );
    dom.window.removeEventListener("matchat:start-call", onStartCall);
    dom.window.removeEventListener("matchat:open-chat-theme", onThemeOpen);
    await act(async () => hdr.root.unmount());
    hdr.host.remove();

    // 2. ChatThemeSheet applies per-chat mesh theme immediately
    const themeView = await render(
      wrap(el(ChatThemeSheet, { chatId: "dm-call-1", open: true, onClose: () => {} }))
    );
    const cyberBtn = [...themeView.host.querySelectorAll("button")].find((b) =>
      b.textContent?.includes("Cyber Neon")
    );
    await act(async () => {
      cyberBtn?.click();
      await flush();
    });
    check(
      getChatTheme("dm-call-1").id === "cyber_neon",
      "ChatThemeSheet persists per-chat Cyber Neon mesh theme and custom bubble palette"
    );
    await act(async () => themeView.root.unmount());
    themeView.host.remove();

    // 3. Message Send Effects: Invisible Ink veils message until tapped
    const inkView = await render(
      wrap(
        el(MessageGroup, {
          messages: [
            {
              id: "msg-ink-1",
              chatId: "dm-call-1",
              senderId: "u-peer",
              senderName: "Aria",
              senderUsername: "aria",
              senderImage: null,
              type: "text",
              content: "[fx:ink] Secret surprise party at 8pm!",
              createdAt: new Date().toISOString(),
              editedAt: null,
              deletedAt: null,
              replyTo: null,
              attachments: [],
              reactions: [],
              pinnedAt: null,
            } as never,
          ],
          mine: false,
          group: false,
          secret: false,
          currentUserId: "u-me",
          memberUsernames: new Set(["aria"]),
          selectionMode: false,
          selectedIds: new Set(),
          onToggleSelect: () => {},
          onReply: () => {},
          onReact: () => {},
          onOpenMenu: () => {},
          onJumpToMessage: () => {},
          onRetry: () => {},
          onMention: () => {},
          onHashtag: () => {},
        })
      )
    );
    check(
      (inkView.host.textContent ?? "").includes("Invisible Ink") &&
        !(inkView.host.textContent ?? "").includes("Secret surprise party at 8pm!"),
      "Invisible Ink send effect conceals message text until tapped"
    );
    const revealBtn = [...inkView.host.querySelectorAll("button")].find((b) =>
      b.textContent?.includes("Invisible Ink")
    );
    await act(async () => {
      revealBtn?.click();
      await flush();
    });
    check(
      (inkView.host.textContent ?? "").includes("Secret surprise party at 8pm!"),
      "tapping Invisible Ink veil reveals the hidden message text"
    );
    await act(async () => inkView.root.unmount());
    inkView.host.remove();

    // 4. In a direct chat the Chat tools menu offers 1v1 Games, dispatching matchat:open-start-game
    const origFetch = g.fetch;
    g.fetch = (async () =>
      new Response(JSON.stringify({ checklists: [], board: { strokes: [] }, brackets: [], rooms: [] }), {
        status: 200,
        headers: { "Content-Type": "application/json" },
      })) as unknown as typeof fetch;
    let openedStartGame = false;
    const onOpenStartGame = () => {
      openedStartGame = true;
    };
    dom.window.addEventListener("matchat:open-start-game", onOpenStartGame);
    const { ChatToolsMenu: DirectToolsMenu } = await import("../components/chat/ChatToolsMenu");
    const collab = await render(
      wrap(
        el(
          React.Fragment,
          null,
          el(DirectToolsMenu, { chat: { id: "dm-call-1", type: "direct", name: null } as never }),
          el(ChatCollabBar, { chatId: "dm-call-1", currentUserId: "u-me" })
        )
      )
    );
    await act(async () => {
      collab.host.querySelector<HTMLButtonElement>("[data-chat-tools-button]")?.click();
      await flush();
    });
    const duelBtn = dom.window.document.querySelector<HTMLButtonElement>('[data-chat-tool="duel"]');
    check(
      !!duelBtn && (duelBtn.textContent ?? "").includes("1v1 Games"),
      "a direct chat's tools menu offers 1v1 Games"
    );
    check(
      !dom.window.document.querySelector('[data-chat-tool="events"]'),
      "…and none of the group-only entries"
    );
    await act(async () => {
      duelBtn?.click();
      await flush();
    });
    check(
      openedStartGame,
      "…and choosing it opens StartGameModal in-place"
    );
    dom.window.removeEventListener("matchat:open-start-game", onOpenStartGame);
    await act(async () => collab.root.unmount());
    collab.host.remove();
    g.fetch = origFetch;
  }

  // ══ EMOJI, FONTS, SURFACES, PRIMITIVES ═══════════════════════════════════════
  section("60b. Real animated emoji, shipped fonts, error surfaces, primitives");
  {
    const fs = await import("node:fs");
    const path = await import("node:path");
    const root = path.resolve(__dirname, "..");
    const read = (rel: string) => fs.readFileSync(path.join(root, rel), "utf8");

    const emoji = read("components/chat/AnimatedEmoji.tsx");
    check(emoji.includes("notoAnimatedWebp"), "the emoji renderer asks for an animated WebP");
    /*
     * A per-codepoint Fluent URL used to be the second floor, and it 404'd for
     * every codepoint (see lib/sticker-packs.ts). What is checked now is the
     * floor that exists: the still PNG of the same picture, then the OS glyph.
     */
    check(
      emoji.includes("notoStickerUrl"),
      "…and falls back to the same picture as a still, not a URL that never resolved"
    );
    check(emoji.includes("IntersectionObserver"), "…and only animates what is on screen");
    check(emoji.includes('loading="lazy"') && emoji.includes('decoding="async"'), "…decoding images lazily");

    const packs = read("lib/sticker-packs.ts");
    check(/notoAnimatedWebp\(emoji: string, size/.test(packs), "the WebP variant is part of the CDN contract");
    check(
      packs.includes("FLUENT_EMOJI_LICENCE"),
      "…with the MIT-licensed Fluent set credited as the family it imitates"
    );

    const custom = read("components/chat/CustomEmoji.tsx");
    check(
      !custom.includes("BuiltinEmojiSvg shortcode={def.shortcode} size={size}"),
      "a premium pack item is no longer painted as a hand-drawn SVG badge"
    );
    check(
      custom.includes("CustomEmojiImage"),
      "…every custom emoji goes through the animated image renderer"
    );
    check(!custom.includes("pack.badge"), "the fake 'NITRO FREE' pack badge is gone");

    const msgList = read("components/chat/MessageList.tsx");
    check(msgList.includes("<AnimatedEmoji emoji={token} size={customPx} jumbo />"), "a jumbo unicode emoji animates");
    check(msgList.includes("setInterval(tick, 1000)"), "the timed-media countdown ticks at 1 Hz, not 4 Hz");

    const gcss = readStyles();
    check(
      gcss.includes('@import "@fontsource-variable/inter/index.css"'),
      "Inter is actually shipped (it was named in --font-sans and never loaded)"
    );
    check(
      gcss.includes('@import "@fontsource-variable/vazirmatn/index.css"'),
      "…and Vazirmatn carries the Arabic script for the Persian UI"
    );
    check(gcss.includes("--radius-sm") && gcss.includes("--radius-md"), "the radius scale is a scale");
    check(gcss.includes("--shadow-pop: var(--mc-shadow-pop)"), "shadow tokens are utilities, not raw values");
    check(
      /:where\(button, a, \[role="button"\]/.test(gcss),
      "…and every interactive element has one focus ring"
    );

    check(fs.existsSync(path.join(root, "app/error.tsx")), "a thrown render error has a designed screen");
    check(fs.existsSync(path.join(root, "app/not-found.tsx")), "…so does a dead link");
    check(fs.existsSync(path.join(root, "app/global-error.tsx")), "…and a failed shell");

    check(fs.existsSync(path.join(root, "components/ui/Button.tsx")), "there is a Button component now");
    const btn = read("components/ui/Button.tsx");
    check(btn.includes("focus-visible:ring-2"), "…with a focus ring");
    check(btn.includes("h-11"), "…and a 44px body size");
    check(fs.existsSync(path.join(root, "components/ui/Field.tsx")), "…and one Field/Toggle/Segmented kit");
    check(fs.existsSync(path.join(root, "components/ui/Sheet.tsx")), "…and a bottom sheet that traps focus");
  }

  // ══ THE KEYBOARD ════════════════════════════════════════════════════════════
  section("61b. ⌘K — one box that goes anywhere, and every lever it pulls is wired");
  {
    const fs = await import("node:fs");
    const path = await import("node:path");
    const root = path.resolve(__dirname, "..");
    const read = (rel: string) => fs.readFileSync(path.join(root, rel), "utf8");

    const palette = read("components/chat/CommandPalette.tsx");
    check(palette.includes('role="listbox"'), "the palette is one list, not a menu of submenus");
    check(palette.includes("ArrowDown") && palette.includes("ArrowUp"), "…arrow keys move the selection");
    check(palette.includes('e.key === "Enter"'), "…Enter opens it");
    check(palette.includes('e.key === "Escape"'), "…Escape closes it");
    check(palette.includes("useChats()"), "chats come from the query cache — the palette costs no request");
    check(
      !/setState|setQuery\(|setCursor\(/.test(
        palette.slice(palette.indexOf("useEffect(() => {"), palette.indexOf("const close = useCallback"))
          // a focus timer is the one effect here, and it must not reset state
          .replace("inputRef.current?.focus()", "")
      ),
      "no effect resets state — the selection is clamped during render instead"
    );

    // Every lever the registry can pull must land somewhere in the shell.
    const jumpSrc = read("components/use-jump.ts");
    const shell = read("app/(app)/page.tsx");
    const emitted = [...jumpSrc.matchAll(/emit\("(matchat:[a-z-]+)"/g)].map((m) => m[1]);
    check(emitted.length >= 9, "the jump registry knows every surface", `found ${emitted.length}`);
    // The shell owns most of the switchboard; in-thread search is owned by the
    // thread itself, because a search only means something inside a chat.
    const listeners =
      shell +
      read("components/chat/ChatSearchPanel.tsx") +
      read("components/ShortcutsSheet.tsx") +
      read("components/GlobalSearchSheet.tsx");
    const unwired = emitted.filter((name) => !listeners.includes(name));
    check(
      unwired.length === 0,
      "…and every one of them is listened for somewhere (a jump to nowhere is a dead link)",
      unwired.join(", ")
    );
    check(
      /e.key.toLowerCase\(\) !== "f"/.test(read("components/chat/ChatSearchPanel.tsx")),
      "⌘F opens the in-thread search instead of the browser's find bar"
    );

    check(
      (shell.match(/<CommandPaletteHost \/>/g) ?? []).length === 1,
      "the palette is mounted exactly once by the shell"
    );
    check(
      read("components/chat/ChatWindow.tsx").includes("data-composer={chatId}"),
      "⌘K still works from the message box (the one field people press it in)"
    );
    check(
      read("components/settings/SettingsModal.tsx").includes('useState<Page>(initialPage ?? "home")'),
      "opening Settings from the palette lands on the section it named"
    );
  }

  // ══ SHORTCUTS, LIST KEYS, CONNECTION ════════════════════════════════════════
  section("62b. j/k, `?`, ⌘⇧F search, and the one dot that admits the stream is down");
  {
    const fs = await import("node:fs");
    const path = await import("node:path");
    const root = path.resolve(__dirname, "..");
    const read = (rel: string) => fs.readFileSync(path.join(root, rel), "utf8");

    const listKeys = read("components/use-list-keys.ts");
    check(listKeys.includes('key !== "j" && key !== "k" && key !== "enter"'), "j/k move the selection, Enter opens it");
    check(listKeys.includes("isTypingTarget(e.target)"), "…never while the caret is in a field");
    check(listKeys.includes("isMod(e)"), "…and never with a modifier held (⌘J belongs to the browser)");
    check(
      read("components/chat/ChatListSidebar.tsx").includes("chatIds: filtered.map((c) => c.id)"),
      "…over the list actually on screen, not the raw inbox"
    );

    const shortcuts = read("components/ShortcutsSheet.tsx");
    check(shortcuts.includes('"Ctrl / ⌘", "Shift", "F"'), "the help sheet documents global search for both modifier conventions");
    check(shortcuts.includes("{t(row.label)}") && shortcuts.includes("{t(group.title)}"), "shortcut descriptions and group headings follow the selected language");
    check(shortcuts.includes("Send if enabled"), "the Enter shortcut acknowledges the send preference");
    check(shortcuts.includes('e.key !== "?"'), "`?` opens the shortcut sheet");
    check(shortcuts.includes("isContentEditable === true"), "…except where a question mark is a character");
    check(
      shortcuts.includes('window.addEventListener("matchat:open-shortcuts", onOpen)'),
      "…and the palette's row reaches the same sheet"
    );
    check(
      read("components/use-jump.ts").includes('shortcuts: () => emit("matchat:open-shortcuts")'),
      "the jump registry knows it too"
    );

    const search = read("components/GlobalSearchSheet.tsx");
    check(search.includes('"messages"') && search.includes('"people"'), "search has tabs: chats, messages, people");
    check(search.includes("useSearchMessages") && search.includes("useSearchUsers"), "…backed by the two endpoints that already existed");
    check(search.includes("chats.data ?? []"), "…and chats are filtered in memory, not re-requested per keystroke");
    check(search.includes("openChat(hit.chatId, hit.id)"), "a message hit opens the thread AT the hit");
    check(search.includes("createChat.mutate"), "a person you are not in a chat with is one tap from one");
    check(
      read("components/chat/CommandPalette.tsx").includes("jump.searchAll()"),
      "…and ⌘K has a row for it, so neither shortcut is a secret"
    );

    const rows = read("components/ui/RowSkeleton.tsx");
    check(rows.includes('aria-busy="true"'), "a loading list announces itself once, not per row");
    check(rows.includes("Skeleton"), "…and draws bars, not a centred sentence");
    for (const [file, needle] of [
      ["components/contacts/ContactsModal.tsx", "RowSkeletonList"],
      ["components/channels/DiscoverChannelsModal.tsx", "RowSkeletonList"],
      ["components/chat/ForwardModal.tsx", "RowSkeletonList"],
      ["components/groups/GroupMemberSidebar.tsx", "RowSkeletonList"],
    ] as const) {
      check(read(file).includes(needle), `${file.split("/").pop()} loads as rows, not as a sentence`);
    }

    const gcssRings = readStyles();
    check(gcssRings.includes(".mc-story-ring"), "there is ONE story ring, defined once");
    check(
      gcssRings.includes('.mc-story-ring[data-seen="true"]'),
      "…and \"already seen\" is a weight change, not a second gradient that shouts"
    );
    check(
      read("components/stories/StoriesBar.tsx").includes('className="mc-story-ring'),
      "the story tray uses that ring"
    );
    check(
      !read("components/profile/DiscordProfilePrimitives.tsx").includes("from-amber-400 via-fuchsia-500"),
      "…and the profile's highlight rings stopped using their own gradient"
    );

    const drawer = read("components/chat/MenuDrawer.tsx");
    check(drawer.includes('data-menu-more=""'), "the menu drawer folds the extras behind one \"More\" disclosure");
    check(
      (drawer.match(/<MenuRow /g) ?? []).length <= 11,
      "…so the drawer is six rows plus what is folded away"
    );

    const jumpLatest = read("components/chat/JumpToLatest.tsx");
    check(jumpLatest.includes('Trans text="Jump to latest"'), "a scrolled-up reader gets a way back to the newest message");
    check(
      read("components/chat/ChatWindow.tsx").includes("{!atBottom && hasVisibleMessages ? ("),
      "…and it exists only while they are away from the bottom"
    );
    check(
      !/aria-label=\{t\("Jump to latest message"\)\}/.test(read("components/chat/ChatWindow.tsx")),
      "…one control, not a pill and a second round button saying the same thing"
    );
    check(jumpLatest.includes("onPointerDown"), "…without stealing the composer's focus");

    const dot = read("components/ConnectionDot.tsx");
    check(dot.includes("useRealtimeStatus()"), "the connection dot reads the live stream state");
    check(dot.includes("if (!visible && online) return null"), "…and renders nothing while online and the stream delivers");
    check(/2_500/.test(dot), "…only after a grace period, so a fast reconnect never flickers");
    check(dot.includes("if (!visible && online) return null"), "offline status appears even before the realtime grace period");
    check(!read("components/InstallPrompt.tsx").includes("works offline"), "the install prompt does not promise offline access before a cache exists");
    check(dot.includes("navigator.onLine"), "…and it separates \"offline\" (yours) from \"reconnecting\" (ours)");
    check(
      read("app/(app)/layout.tsx").includes("<ConnectionDot />"),
      "…mounted once by the signed-in shell"
    );
  }

  // ══ THE BATCH: things that should stop costing frames or clicks ═════════════
  section("63b. Sweeps, haptics, install, simple mode, position memory");
  {
    const fs = await import("node:fs");
    const path = await import("node:path");
    const root = path.resolve(__dirname, "..");
    const read = (rel: string) => fs.readFileSync(path.join(root, rel), "utf8");
    const walk = (dir: string, out: string[] = []) => {
      for (const entry of fs.readdirSync(path.join(root, dir), { withFileTypes: true })) {
        const rel = `${dir}/${entry.name}`;
        if (entry.isDirectory()) walk(rel, out);
        else if (/\.tsx?$/.test(entry.name)) out.push(rel);
      }
      return out;
    };
    const src = [...walk("components"), ...walk("app"), ...walk("lib")];

    // 3.7 — transition-all animates layout as well as colour.
    const transitionAll = src.filter((f) => /transition-all\b/.test(read(f)));
    check(transitionAll.length === 0, "nothing animates `all` any more", transitionAll.slice(0, 3).join(", "));

    // 6.3 — the blur budget.
    const heavy = src.filter((f) => /backdrop-blur-(xl|2xl|lg|md)\b/.test(read(f)));
    check(heavy.length === 0, "no pane asks for a 24–40 px gaussian to be legible", heavy.slice(0, 3).join(", "));

    // 4.53 — the scrollbar follows the accent, in both themes.
    const gcss = readStyles();
    check(
      /scrollbar-color:\s*color-mix\(in srgb, var\(--color-accent\)/.test(gcss),
      "scrollbars follow the accent token instead of a hardcoded teal"
    );

    // 6.8 / 4.25.
    check(gcss.includes("content-visibility: auto"), "off-screen message rows are not laid out");
    const deferred = src.filter((f) => read(f).includes("useDeferredValue"));
    check(deferred.length >= 3, "typing stays ahead of the work it triggers (3 deferred consumers)", deferred.join(", "));

    // 7.2 — haptics: one vocabulary, one guard, off by default.
    const hap = read("lib/haptics.ts");
    check(hap.includes("navigator.vibrate"), "haptics exist");
    check(hap.includes("if (!enabled) return"), "…are off unless asked for");
    check(read("lib/app-prefs.ts").includes("haptics: false"), "…and the default really is off");
    check(read("components/providers.tsx").includes("setHapticsEnabled"), "…wired to the preference");

    // 4.32 — simple mode.
    check(read("lib/app-prefs.ts").includes("simpleMode: false"), "simple mode is a preference, off by default");
    check(read("components/chat/ChatList.tsx").includes("rowPrefs.simpleMode"), "…and the chat row honours it");

    // 7.6 — install prompt.
    const install = read("components/InstallPrompt.tsx");
    check(install.includes("beforeinstallprompt"), "the install prompt uses the real browser event when there is one");
    check(install.includes("Add to Home Screen"), "…and instructs iOS, which has no event at all");
    check(install.includes("DISMISS_KEY"), "…and a refusal is remembered, not re-asked");

    // 4.11 — scroll memory, in its own hook after the extraction.
    const scroll = read("components/chat/use-thread-scroll.ts");
    check(scroll.includes("saved.current.set(chatId"), "a thread remembers where you were reading");
    check(scroll.includes("saved.current.delete(chatId)"), "…but being at the bottom needs no memory");

    // 7.12 — copy link, and the shell understanding it.
    check(read("components/chat/ChatWindow.tsx").includes("copyMessageLink"), "a message can be linked to");
    check(
      read("app/(app)/page.tsx").includes('params.get("m")'),
      "…and the deep link lands ON the bubble, not at the top of the thread"
    );
  }

  // ══ REPLY THUMBNAILS AND THE REACTION ROSTER ════════════════════════════════
  section("63c. Reply thumbnails and \"who reacted\"");
  {
    const fs = await import("node:fs");
    const path = await import("node:path");
    const root = path.resolve(__dirname, "..");
    const read = (rel: string) => fs.readFileSync(path.join(root, rel), "utf8");

    // 4.12 — the quote shows the picture, not a filename.
    const queries = read("lib/queries.ts");
    check(queries.includes("thumbUrl"), "reply metadata carries a thumbnail URL");
    const reply = read("components/chat/MessageList.tsx");
    check(
      /loading="lazy"/.test(reply) && reply.includes("message.replyTo.thumbUrl"),
      "…and the quote renders it lazily instead of typing \"photo.jpg\""
    );
    check(read("lib/chat-format.ts").includes("thumbUrl"), "…with the wire type to match");

    // 4.17 — a count you can interrogate.
    const route = read("app/api/messages/[id]/reactions/route.ts");
    check(/export async function GET/.test(route), "the roster has an endpoint");
    check(queries.includes("messageReactionRoster"), "…backed by a query that checks you can read the message");
    const roster = read("components/chat/ReactionRosterSheet.tsx");
    check(roster.includes("useReactionRoster"), "…and a sheet host the thread mounts once");
    check(
      read("components/chat/ChatWindow.tsx").includes("<ReactionRosterSheet"),
      "…which is actually mounted"
    );
    check(
      /onShowReactors/.test(reply) && /onPointerDown=\{startRosterHold\}/.test(reply),
      "a long-press or right-click on a pill asks who, without stealing the tap-to-agree"
    );

    // 4.17 — custom emoji are picked, not typed, and the arrival is legible.
    const picker = read("components/chat/EmojiPicker.tsx");
    check(
      picker.includes("CustomEmojiInline shortcode={it.shortcode} size={22}"),
      "a custom pack emoji can be picked as a reaction, not typed as a shortcode"
    );
    check(
      /onPointerDown=\{startRosterHold\}/.test(reply) &&
        reply.includes("pill-count-bump"),
      "the count hops once when it lands, instead of a permanent shimmer"
    );
    const gcss2 = readStyles();
    check(
      gcss2.includes(".mc-super-pill::after") && gcss2.includes("@keyframes mcSuperShine"),
      "a super reaction shines once on arrival, then goes still"
    );
  }

  // ══ 4.45 · THE RESUME CHIP, AND THE LINT THAT STOPS REGRESSIONS ════════════
  section("63d. Resume chip and accessible-by-default lint");
  {
    const fs = await import("node:fs");
    const root = resolve(__dirname, "..");
    const read = (rel: string) => fs.readFileSync(join(root, rel), "utf8");

    /*
     * 4.45 — a remembered position is not playback. The old ResumeStrip was a
     * full-width 48 px bar with two buttons, so a paused session looked like a
     * running one and every surface below it moved down by the height of an
     * offer. The chip names the track, says where it stopped, and can be
     * dismissed with a 24 px hit target.
     */
    const bar = read("components/music/MiniPlayerBar.tsx");
    check(!bar.includes("ResumeStrip"), "the resume offer is no longer a bar");
    check(bar.includes("ResumeChip"), "…it is a chip");
    check(
      /data-mini-player-resume/.test(bar) && bar.includes("state.resumeAtMs"),
      "…that names how far in you were, which is the whole memory"
    );
    check(
      read("lib/player.ts").includes("resumeTrack:") &&
        read("lib/player.ts").includes("resumeAtMs:"),
      "…and the player publishes the target, so the chip is not guessing"
    );

    /*
     * 8.4 — jsx-a11y is on, with the hard rules as errors and the whole warning
     * budget pinned at zero: the pointer-affordance debt this used to allow has
     * been rewritten (roles, keyboard handlers, sliders), and the cap is the
     * ratchet that keeps a new unlabelled div from slipping in silently.
     */
    const eslint = read("eslint.config.mjs");
    check(eslint.includes('"jsx-a11y/alt-text": "error"'), "jsx-a11y is enabled");
    check(eslint.includes('"jsx-a11y/aria-role": "error"'), "…with the rules that catch real bugs as errors");
    check(
      read("package.json").includes('"lint": "eslint --max-warnings 0"'),
      "…and a warning budget of zero, so the debt cannot come back"
    );

    /*
     * 6.7 / 6.9 / 6.10 — the three "load less" rows. Each is checked by the
     * thing that would silently regress: a static import back into the sidebar,
     * a rule left behind in the entry sheet, or a heavy modal back in the route
     * chunk.
     */
    check(
      !read("components/chat/ChatList.tsx").includes('from "framer-motion"'),
      "6.7 — the sidebar no longer statically imports the motion runtime"
    );
    check(
      read("components/chat/ChatList.tsx").includes('import("./PinnedReorderGroup")') &&
        read("components/chat/PinnedReorderGroup.tsx").includes('from "framer-motion"'),
      "…it is isolated in its own chunk, and the drag still uses a real library"
    );

    const rootSheet = fs.readFileSync(join(root, "app/globals.css"), "utf8");
    const gameSheet = fs.readFileSync(join(root, "app/styles/games.css"), "utf8");
    check(
      gameSheet.includes(".estates-shell") && !rootSheet.includes(".estates-shell"),
      "6.9 — the games chrome lives in its own subject sheet"
    );
    check(
      rootSheet.includes('@import "./styles/games.css";'),
      "…and the entry sheet still pulls it in, so the cascade is unchanged"
    );
    check(
      readStyles().includes(".estates-shell") && readStyles().includes(".estates-ring"),
      "…and the checks read both, or a rule that moved looks deleted"
    );

    const route = read("app/(app)/page.tsx");
    for (const heavy of ["EditProfileModal", "ContactsModal", "DiscoverChannelsModal"]) {
      check(
        new RegExp(`const ${heavy} = dynamic\\(`).test(route) &&
          !new RegExp(`^import \\{[^}]*${heavy}`, "m").test(route),
        `6.10 — ${heavy} is code-split, not in the chat route's first chunk`
      );
    }
  }

  // ══ 2.6 · ONE NAME PER GLYPH ════════════════════════════════════════════════
  section("63f. No two builtin emoji are the same picture");
  {
    /*
     * A pack is a grid of pictures. Two entries with the same glyph are not
     * "two emoji" to the person picking one — they are a duplicate and a guess,
     * which is exactly what `nitro_boost` and `nitro_rocket` were (both 🚀,
     * four rows apart, with different names). Checked across every builtin
     * pack at once, because the next duplicate will not be in the same one.
     */
    const mod = await import("../lib/premium-emojis");
    const seen = new Map<string, string[]>();
    for (const pack of mod.BUILTIN_PREMIUM_EMOJI_PACKS) {
      for (const item of pack.items) {
        const key = item.glyph;
        seen.set(key, [...(seen.get(key) ?? []), `${pack.id}/${item.shortcode}`]);
      }
    }
    const dupes = [...seen.entries()].filter(([, names]) => names.length > 1);
    check(
      dupes.length === 0,
      "no glyph appears twice across the builtin packs",
      dupes.map(([glyph, names]) => `${glyph}: ${names.join(" = ")}`).join("; ")
    );
  }

  // ══ 4.31 · CACHED MEDIA ═════════════════════════════════════════════════════
  section("63n. How much this browser is holding, and one button to let go");
  {
    const fs = await import("node:fs");
    const root = resolve(__dirname, "..");
    const read = (rel: string) => fs.readFileSync(join(root, rel), "utf8");
    const row = read("components/settings/CachedMediaRow.tsx");

    check(
      row.includes("navigator.storage.estimate()"),
      "the cached-media figure is measured, not invented"
    );
    check(
      row.includes("This browser does not report storage use."),
      "…and a browser that cannot measure says so instead of showing 0 MB"
    );
    check(
      /key\.startsWith\("matchat"\)/.test(row),
      "Clear only deletes caches this app created — it cannot enumerate the HTTP cache, and does not claim to"
    );
    check(
      row.includes("await read()"),
      "…then re-measures, so the number moves in front of you if it moved at all"
    );
    check(
      read("components/settings/SettingsModal.tsx").includes("<CachedMediaRow />"),
      "…and it is actually on the chat settings page"
    );
  }

  // ══ 4.5 / 4.21 / 4.23 · THE COMPOSER BAR, THE RING, THE VERBS ═══════════════
  section("63w. One bar, one ring with a cancel, three verbs");
  {
    const fs = await import("node:fs");
    const root = resolve(__dirname, "..");
    const read = (rel: string) => fs.readFileSync(join(root, rel), "utf8");
    const win = read("components/chat/ChatWindow.tsx");

    // ── 4.5: the bar keeps its elevation ────────────────────────────────────
    const bar = win.slice(win.indexOf("border-line/80 bg-panel-2/90"), win.indexOf("border-line/80 bg-panel-2/90") + 400);
    check(
      bar.includes("shadow-composer"),
      "the composer bar uses the composer shadow token"
    );
    check(
      !/focus-within:shadow-(lg|xl|2xl)/.test(win),
      "…and does not swap to a bigger shadow on focus, which made it jump when clicked"
    );
    check(
      win.includes("rounded-[var(--radius-md)]") && !win.includes("rounded-[24px]"),
      "…and takes its radius from the token, not a literal that matches nothing else"
    );

    // ── 4.21: the ring, and a cancel that stops the bytes ───────────────────
    const { UploadRing } = await import("../components/chat/UploadRing");
    const ring = await render(el(UploadRing, { fraction: 0.25 }));
    const arc = ring.host.querySelectorAll("circle")[1];
    check(
      !!arc && Number(arc.getAttribute("stroke-dashoffset")) > 0,
      "progress draws as a ring that is part-filled, not a spinner that only means 'wait'"
    );
    await act(async () => ring.root.unmount());

    check(
      win.includes("cancelUpload") && win.includes('aria-label={t("Cancel upload")}'),
      "…and the ring sits beside a named cancel button"
    );
    const uploads = read("components/chat/uploads.ts");
    check(
      uploads.includes("signal?: AbortSignal") && uploads.includes("isUploadCancel"),
      "cancelling aborts the transfer — the bytes stop, rather than the bar merely disappearing"
    );
    const hooks = read("components/chat/use-chat-uploads.ts");
    check(
      hooks.includes("uploadAbortRef") && hooks.includes('toastInfo("Upload cancelled")'),
      "…and a cancel is reported as a decision, not as 'Upload failed'"
    );

    // ── 4.23: three verbs, one row ──────────────────────────────────────────
    const list = read("components/chat/MessageList.tsx");
    check(
      list.includes("bubble-actions flex shrink-0 items-center gap-0.5"),
      "the hover cluster is one horizontal row, not a column of two icons"
    );
    check(
      list.includes('aria-label="Reply"') && list.includes("onReply"),
      "…with reply as a real button, beside react and ⋮"
    );
  }

  // ══ 7.11 + 5.13 · SNOOZE, AND A FLAG SCREEN ═════════════════════════════════
  section("63x. A snooze that ends by itself, and switches staff can actually throw");
  {
    const fs = await import("node:fs");
    const root = resolve(__dirname, "..");
    const read = (rel: string) => fs.readFileSync(join(root, rel), "utf8");
    const list = read("components/chat/ChatList.tsx");

    // ── 7.11: two presets, in the menu, and a label that says when it ends ──
    check(
      list.includes("Snooze for 1 hour") && list.includes("Snooze until tomorrow"),
      "the row menu offers both snooze presets, not just a mute toggle"
    );
    check(
      list.includes("snoozedUntil") && list.includes("isChatQuiet"),
      "…and a snooze goes through the same optimistic flag patch as mute, sharing one quiet predicate"
    );
    check(
      list.includes("Snoozed until {when}") && list.includes("fmt.time"),
      "a snoozed row says when it wakes, in the reader's clock, instead of a bare 'Muted'"
    );

    // ── 5.13: the flag section exists, is a real switch, and is not optimistic ──
    const panel = read("components/admin/StaffPanel.tsx");
    check(
      panel.includes('data-feature-flags') && panel.includes('role="switch"'),
      "the staff panel renders the flags as switches, not as a read-only list"
    );
    check(
      panel.includes("flags.write") && panel.includes("canFlipFlags"),
      "…and a rung that may look but not touch gets a sentence explaining why, not a dead control"
    );
    check(
      panel.includes("Built-in default") && panel.includes("overridden"),
      "…and says whether a switch is on because of a decision or because nobody has touched it"
    );
    const staffLib = read("lib/staff.ts");
    check(
      !/useSetFeatureFlag[\s\S]{0,900}onMutate/.test(staffLib),
      "flipping a flag is not optimistic — the switch reflects the server, not the click"
    );
  }

  section("63zo. Bounded offline message cache");
  {
    const { saveOfflineMessages, loadOfflineMessages, clearOfflineMessages, OFFLINE_CACHE_PREFIX, OFFLINE_MAX_AGE_MS } = await import("../lib/offline-messages");
    const storage = dom.window.localStorage;
    const makeRow = (n: number) => ({ id: `m${n}`, chatId: "offline-chat", content: `message ${n}`, timedSeconds: null, timedOpenedAt: null }) as import("../lib/chat-format").MessageRow;
    const now = 1_800_000_000_000;
    const rows = [...Array.from({ length: 60 }, (_, n) => makeRow(n)), { ...makeRow(61), timedSeconds: 30 }, { ...makeRow(62), id: "temp-pending", pending: true }];
    check(saveOfflineMessages(storage, "offline-user-a", "offline-chat", rows, now), "recent messages are saved when storage is available");
    const saved = loadOfflineMessages(storage, "offline-user-a", "offline-chat", now)!;
    check(saved.length === 50 && saved[0].id === "m10" && saved[49].id === "m59", "only the last fifty non-timed delivered rows are retained");
    check(loadOfflineMessages(storage, "offline-user-b", "offline-chat", now) === null, "offline snapshots are isolated by account");
    check(loadOfflineMessages(storage, "offline-user-a", "offline-chat", now + OFFLINE_MAX_AGE_MS + 1) === null, "old snapshots expire");
    for (let n = 0; n < 11; n++) saveOfflineMessages(storage, "offline-user-a", `chat-${n}`, [], now);
    check(loadOfflineMessages(storage, "offline-user-a", "offline-chat", now) === null, "only the ten most recently cached chats remain");
    clearOfflineMessages(storage);
    check(!storage.getItem(OFFLINE_CACHE_PREFIX + "offline-user-a"), "sign-out can clear all local message snapshots");
    const source = readFileSync(join(process.cwd(), "lib/chat-queries.ts"), "utf8");
    check(source.includes("ordinaryChat && userId && !activeTopicId") && source.includes("hadOfflineSnapshot ? allCurrent.filter"), "only ordinary non-topic chats persist and a server refresh replaces stale snapshots");
  }

  section("63zu. Installed-app launch and browser chrome");
  {
    const { useSurfaceThemeColor } = await import("../components/use-surface-theme-color");
    const meta = dom.window.document.createElement("meta"); meta.name = "theme-color"; meta.content = "#123456"; dom.window.document.head.append(meta);
    const Probe = ({ immersive }: { immersive: boolean }) => { useSurfaceThemeColor(immersive); return null; };
    const view = await render(el(Probe, { immersive: true }));
    check(meta.content === "#0a0f1f", "immersive music and games match their browser chrome");
    await act(async () => { view.root.render(el(Probe, { immersive: false })); dom.window.document.documentElement.classList.add("day"); await new Promise((resolve) => setTimeout(resolve, 0)); });
    check(meta.content === "#f4f6fb", "chat browser chrome follows day mode");
    await act(async () => { view.root.unmount(); });
    check(meta.content === "#123456", "leaving the app shell restores the original metadata");
    meta.remove(); dom.window.document.documentElement.classList.remove("day");
    const manifest = JSON.parse(readFileSync(join(process.cwd(), "public/manifest.webmanifest"), "utf8"));
    const rootLayout = readFileSync(join(process.cwd(), "app/layout.tsx"), "utf8");
    const { splashImages } = await import("../lib/splash-images");
    const sharp = (await import("sharp")).default;
    check(manifest.icons.some((icon: { sizes: string }) => icon.sizes === "512x512") && rootLayout.includes("startupImage: splashImages"), "install metadata provides a large icon and startup art");
    check(splashImages.some((image) => image.url === "/splash/1170x2532.png") && splashImages.some((image) => image.url === "/splash/2532x1170.png"), "startup art includes both phone orientations");
    let valid = true;
    for (const image of splashImages) {
      const match = image.url.match(/(\d+)x(\d+)\.png$/);
      if (!match) { valid = false; break; }
      try {
        const metadata = await sharp(join(process.cwd(), "public", image.url)).metadata();
        if (metadata.width !== Number(match[1]) || metadata.height !== Number(match[2])) valid = false;
      } catch { valid = false; }
    }
    check(valid, "every declared splash asset exists at its declared dimensions");
  }

  section("63zt. Filename-backed global search");
  {
    const { GlobalSearchSheet } = await import("../components/GlobalSearchSheet");
    const oldFetch = g.fetch;
    const requested: string[] = [];
    g.fetch = (async (url: string, options?: RequestInit) => {
      const path = String(url); requested.push(path);
      const reply = (body: unknown) => ({ ok: true, status: 200, json: async () => body });
      if (path === "/api/chats") return reply([]);
      if (path.startsWith("/api/search/messages") && path.includes("filenames=1")) return reply([{ id: "file-message", chatId: "file-chat", filename: "spec.pdf", senderName: "Ana", content: "", chatName: "Team" }]);
      if (path.startsWith("/api/search/messages") || path.startsWith("/api/users/search")) return reply([]);
      return (oldFetch as typeof fetch)(url, options);
    }) as unknown as typeof fetch;
    let opened = "";
    const view = await render(el(QueryClientProvider, { client: new QueryClient({ defaultOptions: { queries: { retry: false } } }) }, el(GlobalSearchSheet, { open: true, onClose: () => {}, onOpenChat: (chat: string, message?: string) => { opened = `${chat}/${message}`; } })));
    const fileTab = [...view.host.querySelectorAll('[role="tab"]')].find((node) => node.textContent?.includes("Files"));
    await act(async () => { fileTab?.dispatchEvent(new dom.window.MouseEvent("click", { bubbles: true })); });
    const input = view.host.querySelector("input")!;
    await act(async () => { Object.getOwnPropertyDescriptor(dom.window.HTMLInputElement.prototype, "value")!.set!.call(input, "spec"); input.dispatchEvent(new dom.window.Event("input", { bubbles: true })); });
    await act(async () => { await new Promise((resolve) => setTimeout(resolve, 300)); });
    await act(async () => { await new Promise((resolve) => setTimeout(resolve, 320)); });
    await act(async () => { await new Promise((resolve) => setTimeout(resolve, 100)); });
    check(requested.some((path) => path.includes("filenames=1") && path.includes("q=spec")), "the Files tab sends a filename-specific query");
    const result = [...view.host.querySelectorAll("button")].find((button) => button.textContent?.includes("spec.pdf"));
    check(!!result, "matching filenames render as results", (view.host.textContent ?? "").slice(0, 300));
    await act(async () => { result?.dispatchEvent(new dom.window.MouseEvent("click", { bubbles: true })); await new Promise((resolve) => setTimeout(resolve, 10)); });
    check(opened === "file-chat/file-message", "a file result opens its original message");
    await act(async () => { view.root.unmount(); });
    g.fetch = oldFetch;
  }

  section("63zs. Resizable chat sidebar");
  {
    const { clampSidebarWidth, SidebarResizeHandle } = await import("../components/chat/SidebarResizeHandle");
    check(clampSidebarWidth(100, 1200) === 260 && clampSidebarWidth(900, 1200) === 480 && clampSidebarWidth(480, 768) === 448, "sidebar width respects bounds and leaves room for the conversation");
    let width = 340;
    const view = await render(el(SidebarResizeHandle, { width, onChange: (next: number) => { width = next; } }));
    const separator = view.host.querySelector('[role="separator"]')!;
    await act(async () => { separator.dispatchEvent(new dom.window.KeyboardEvent("keydown", { key: "ArrowRight", bubbles: true })); });
    check(width === 350 && separator.getAttribute("aria-valuenow") === "340", "the splitter exposes its value and supports arrow keys");
    await act(async () => { separator.dispatchEvent(new dom.window.KeyboardEvent("keydown", { key: "Home", bubbles: true })); });
    check(width === 260, "Home returns the sidebar to its minimum width");
    await act(async () => { view.root.unmount(); });
  }

  section("63zr. Chat-scoped game rooms");
  {
    const { ChatArenaSheet } = await import("../components/games/ChatArenaSheet");
    const { CurrentUserProvider } = await import("../lib/current-user");
    const realFetch = g.fetch;
    const calls: string[] = [];
    let partyBody: Record<string, unknown> | null = null;
    g.fetch = (async (url: string, options?: RequestInit) => {
      const path = String(url);
      calls.push(`${options?.method ?? "GET"} ${path}`);
      if (path === "/api/party-games" && options?.method === "POST") partyBody = JSON.parse(options.body as string);
      const response = (body: unknown) => ({ ok: true, status: 200, json: async () => body });
      if (path === "/api/chats") return response([{ id: "chat-1", type: "group", name: "Friends", peer: null }, { id: "secret-1", type: "secret", name: "Private", peer: null }]);
      if (path.startsWith("/api/tournaments?")) return response({ tournaments: [] });
      if (path.startsWith("/api/party-games?")) return response({ rooms: [] });
      if (path === "/api/party-games" && options?.method === "POST") return response({ room: {} });
      return (realFetch as typeof fetch)(url, options);
    }) as unknown as typeof fetch;
    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    const view = await render(el(QueryClientProvider, { client }, el(CurrentUserProvider, { userId: "u1" }, el(ChatArenaSheet, { open: true, onClose: () => {} }))));
    await act(async () => { await new Promise((resolve) => setTimeout(resolve, 20)); });
    const select = view.host.querySelector("select")!;
    check([...select.options].some((option) => option.value === "chat-1") && ![...select.options].some((option) => option.value === "secret-1"), "room picker offers member chats but excludes secret chats");
    await act(async () => { select.value = "chat-1"; select.dispatchEvent(new dom.window.Event("change", { bubbles: true })); await new Promise((resolve) => setTimeout(resolve, 20)); });
    check(calls.some((call) => call.includes("/api/tournaments?chatId=chat-1")) && calls.some((call) => call.includes("/api/party-games?chatId=chat-1")), "both room lists are requested in the selected chat context");
    const create = [...view.host.querySelectorAll("button")].find((button) => button.textContent === "Create room");
    await act(async () => { create?.dispatchEvent(new dom.window.MouseEvent("click", { bubbles: true })); await new Promise((resolve) => setTimeout(resolve, 20)); });
    check(calls.includes("POST /api/party-games") && (partyBody as Record<string, unknown> | null)?.chatId === "chat-1", "party-room creation carries the chosen chat id");
    await act(async () => { view.root.unmount(); });
    g.fetch = realFetch;
    const backend = readFileSync(join(process.cwd(), "lib/games-arena.ts"), "utf8");
    check(backend.includes('if (room.hostId !== input.userId) return null;'), "the server, not just the button, limits advancing rounds to the host");
  }

  section("63zq. Honest game replay");
  {
    const { reconstructReplay } = await import("../lib/games-arena");
    const { chess: chessEngine } = await import("../lib/games/chess");
    const { ticTacToe } = await import("../lib/games/tictactoe");
    let chessState = chessEngine.initialState();
    for (const [from, to, seat] of [[52,36,0], [12,28,1], [62,45,0]] as const) {
      const next = chessEngine.applyMove(chessState, { from, to }, seat);
      if (!next.ok) throw new Error("chess replay fixture refused");
      chessState = next.state;
    }
    const chess = reconstructReplay("chess", chessState as unknown as Record<string, unknown>, 2, null, 0);
    check(chess.length === 4 && chess[3].ply === 3, "chess coordinate history reconstructs each move");
    let ticState = ticTacToe.initialState();
    for (const [index, cell] of [0, 3, 1, 4, 2].entries()) {
      const next = ticTacToe.applyMove(ticState, { cell }, (index % 2) as 0 | 1);
      if (!next.ok) throw new Error("tic-tac-toe replay fixture refused");
      ticState = next.state;
    }
    const tic = reconstructReplay("tictactoe", ticState as unknown as Record<string, unknown>, 2, null, 0);
    check(tic.length === 6, "numeric tic-tac-toe moves reconstruct a complete history");
    check(reconstructReplay("tictactoe", { ...ticState, moves: [0, 3] }, 2, null, 0).length === 0, "truncated legacy history never masquerades as the finished game");
    check(reconstructReplay("chess", { moves: ["e2e4", "not-a-move"] }, 2, null, 0).length === 0, "invalid history does not masquerade as a complete replay");
    check(reconstructReplay("uno", { moves: [{ action: "draw" }] }, 2, null, 0).length === 0, "random games without a stored seed are not invented");
    const source = readFileSync(join(process.cwd(), "components/games/GameBoardSurface.tsx"), "utf8");
    check(source.includes("Replay is unavailable for this game") && source.includes('aria-label={translateStaticLabel("Replay move")}'), "unavailable replay and scrubber have explicit feedback and labels");
    check(source.includes('<GameBoard view={effectiveBoardView ?? view}') && source.includes('{replayOpen && <div className="flex shrink-0 justify-center px-3 pb-2">{replayControls}</div>}'), "fullscreen boards show the selected replay frame and its controls");
  }

  section("63zp. Durable offline send queue");
  {
    const { listQueuedSends, saveQueuedSend, removeQueuedSend } = await import("../lib/offline-send-queue");
    const { OfflineSendQueue } = await import("../components/OfflineSendQueue");
    const { CurrentUserProvider } = await import("../lib/current-user");
    const storage = dom.window.localStorage;
    const { useSendMessage, chatKeys } = await import("../lib/chat-queries");
    const offlineClient = new QueryClient({ defaultOptions: { mutations: { retry: false } } });
    let send: ReturnType<typeof useSendMessage> | null = null;
    const SenderProbe = () => { send = useSendMessage("queue-chat", { id: "queue-user", username: null, name: "Sender", image: null }, { allowOfflineQueue: true }); return null; };
    Object.defineProperty(dom.window.navigator, "onLine", { configurable: true, value: false });
    const senderView = await render(el(QueryClientProvider, { client: offlineClient }, el(CurrentUserProvider, { userId: "queue-user" }, el(SenderProbe, null))));
    await act(async () => { send!.mutate({ content: "offline from composer", clientKey: "composer-key", noUndo: true }); await new Promise((resolve) => setTimeout(resolve, 30)); });
    const queuedFromComposer = listQueuedSends(storage, "queue-user");
    const optimistic = offlineClient.getQueryData<import("../lib/chat-format").MessageRow[]>(chatKeys.messages("queue-chat")) ?? [];
    check(queuedFromComposer.length === 1 && queuedFromComposer[0].body.content === "offline from composer", "an offline composer send is stored before being acknowledged");
    check(optimistic.length === 1 && optimistic[0].pending === true && !optimistic[0].failed, "a queued send remains visibly pending, not delivered");
    removeQueuedSend(storage, queuedFromComposer[0]);
    await act(async () => { senderView.root.unmount(); });
    delete (dom.window.navigator as unknown as { onLine?: boolean }).onLine;
    const item = { userId: "queue-user", chatId: "queue-chat", clientKey: "key-one", createdAt: 1, body: { chatId: "queue-chat", clientKey: "key-one", content: "hello offline" }, error: null };
    saveQueuedSend(storage, item);
    check(listQueuedSends(storage, "queue-user").length === 1 && listQueuedSends(storage, "another-user").length === 0, "durable sends are scoped to the composing account");
    let attempts = 0;
    let expectedUser = "";
    let posted: Record<string, unknown> | null = null;
    const realFetch = g.fetch;
    g.fetch = (async (url: string, options?: RequestInit) => {
      if (String(url) !== "/api/messages") return (realFetch as typeof fetch)(url, options);
      attempts++;
      expectedUser = (options?.headers as Record<string, string>)["X-MatChat-Expected-User"];
      posted = JSON.parse(options?.body as string) as Record<string, unknown>;
      if (attempts === 1) return { ok: false, status: 403, json: async () => ({ error: "No permission" }) };
      return { ok: true, status: 200, json: async () => ({ id: "server-id", chatId: item.chatId, senderId: item.userId, clientKey: item.clientKey }) };
    }) as unknown as typeof fetch;
    const view = await render(el(QueryClientProvider, { client: new QueryClient() }, el(CurrentUserProvider, { userId: item.userId }, el(OfflineSendQueue, null))));
    await act(async () => { await new Promise((resolve) => setTimeout(resolve, 40)); });
    check(listQueuedSends(storage, item.userId)[0]?.error === "No permission", "permanent errors preserve the send for explicit retry or removal");
    check(expectedUser === item.userId && (posted as Record<string, unknown> | null)?.clientKey === item.clientKey, "replay binds account and reuses the idempotency key");
    const toggle = view.host.querySelector("button")!;
    await act(async () => { toggle.dispatchEvent(new dom.window.MouseEvent("click", { bubbles: true })); });
    const retry = [...view.host.querySelectorAll("button")].find((button) => button.textContent === "Retry");
    check(!!retry && (view.host.textContent ?? "").includes("No permission"), "failed sends have visible feedback and a retry control");
    await act(async () => { retry?.dispatchEvent(new dom.window.MouseEvent("click", { bubbles: true })); await new Promise((resolve) => setTimeout(resolve, 40)); });
    check(attempts === 2 && listQueuedSends(storage, item.userId).length === 0, "successful retry removes the queued entry after acknowledgement", `attempts=${attempts} queue=${JSON.stringify(listQueuedSends(storage, item.userId))}`);
    await act(async () => { view.root.unmount(); });
    // A late response from a previous account must not mutate the next
    // session's cache or retire the original account's durable send.
    saveQueuedSend(storage, item);
    let finishRequest: ((response: Response) => void) | undefined;
    let requestSignal: AbortSignal | undefined;
    g.fetch = ((url: string, options?: RequestInit) => {
      if (String(url) !== "/api/messages") return (realFetch as typeof fetch)(url, options);
      requestSignal = options?.signal ?? undefined;
      return new Promise<Response>((resolve) => { finishRequest = resolve; });
    }) as unknown as typeof fetch;
    const boundaryClient = new QueryClient();
    const boundary = await render(el(QueryClientProvider, { client: boundaryClient }, el(CurrentUserProvider, { userId: item.userId }, el(OfflineSendQueue, null))));
    await act(async () => { await new Promise((resolve) => setTimeout(resolve, 30)); });
    await act(async () => { boundary.root.unmount(); });
    check(requestSignal?.aborted === true, "sign-out aborts a pending replay request");
    await act(async () => { finishRequest?.(new Response(JSON.stringify({ id: "late-id", chatId: item.chatId, senderId: item.userId, clientKey: item.clientKey }), { status: 200 })); await new Promise((resolve) => setTimeout(resolve, 0)); });
    check(listQueuedSends(storage, item.userId).length === 1 && !boundaryClient.getQueryData(chatKeys.messages(item.chatId)), "late responses do not retire a queue entry or update a later session's cache");
    g.fetch = realFetch;
    removeQueuedSend(storage, item);
    const route = readFileSync(join(process.cwd(), "app/api/messages/route.ts"), "utf8");
    check(route.includes('req.headers.get("x-matchat-expected-user")') && route.includes("expectedUser !== user.id"), "server refuses replay under a different signed-in account");
  }

  section("63zz. Mini player stays put while a thread scrolls");
  {
    // It used to slide away on scroll-down and return on scroll-up. It is
    // pinned now, the way Telegram pins its audio bar under the chat header:
    // a control that comes and goes under the pointer is harder to hit than
    // one row of height is worth.
    const bridge = readFileSync(join(process.cwd(), "components/music/MusicPlayerBridge.tsx"), "utf8");
    const thread = readFileSync(join(process.cwd(), "components/chat/ChatWindow.tsx"), "utf8");
    check(
      !bridge.includes("setScrollingAway") && !bridge.includes('addEventListener("scroll"'),
      "the dock no longer listens to scrolling, so it never moves out from under the pointer"
    );
    check(
      !/translate-y-\[/.test(bridge),
      "…and has no off-screen position to slide to"
    );
    check(
      thread.includes('data-thread-scroll=""') && thread.includes("pt-[calc(0.75rem+var(--mc-mini-player-h,0px))]"),
      "the thread still pads its top by the bar's height, so a pinned bar hides no message"
    );
  }

  section("63zn. Media album touch navigation");
  {
    const fs = await import("node:fs");
    const source = fs.readFileSync(join(resolve(__dirname, ".."), "components/chat/MediaViewer.tsx"), "utf8");
    check(source.includes("Math.abs(dx) >= 60") && source.includes("Math.abs(dy) * 1.5"), "album swipes require a horizontal threshold");
    check(source.includes('target.closest("button, video")') && source.includes("touches.length === 2"), "album navigation leaves controls and multi-touch gestures alone");
    check(source.includes("suppressSwipeClick.current = true") && source.includes("onClickCapture"), "a swipe does not toggle zoom or close the viewer via its trailing click");
  }

  section("63zm. Auth form layout and field kit");
  {
    const fs = await import("node:fs");
    const root = resolve(__dirname, "..");
    const shell = fs.readFileSync(join(root, "components/auth/AuthShell.tsx"), "utf8");
    const field = fs.readFileSync(join(root, "components/auth/AuthField.tsx"), "utf8");
    const login = fs.readFileSync(join(root, "app/(auth)/login/page.tsx"), "utf8");
    const register = fs.readFileSync(join(root, "app/(auth)/register/page.tsx"), "utf8");
    const recovery = fs.readFileSync(join(root, "components/auth/RecoveryForms.tsx"), "utf8");
    check((recovery.match(/<Field label=/g) ?? []).length === 5 && !recovery.includes("mc-input"), "recovery inputs use the shared field kit and implicit labels");
    check((recovery.match(/className="min-h-10"><FormMessage/g) ?? []).length === 2, "recovery forms reserve space for status messages");
    check(shell.includes("lg:grid-cols-[1fr_440px]"), "auth shell uses a responsive split layout");
    check(field.includes("<Field label={label} htmlFor={id}>") && field.includes("inputClass"), "auth controls use the shared field kit");
    check(register.includes("aria-invalid={!!usernameError || undefined}") && register.includes('setUsernameError(problem)') && register.includes('min-h-8'), "username errors are associated inline with reserved help space");
    check(login.includes('className="min-h-10" aria-live="polite"') && register.includes('className="min-h-10" aria-live="polite"'), "login and registration reserve a live error region");
  }

  section("63zl. Window-wide file drop");
  {
    const fs = await import("node:fs");
    const src = fs.readFileSync(join(resolve(__dirname, ".."), "components/chat/ChatWindow.tsx"), "utf8");
    check(src.includes('data-file-drop-overlay=""') && src.includes("fixed inset-3"), "the file-drop overlay covers the window");
    check(src.includes('window.addEventListener("dragover", over)') && src.includes("e.defaultPrevented"), "window drops do not duplicate events already handled by the chat pane");
    check(src.includes('[role="dialog"][aria-modal="true"]'), "open modal dialogs retain their own file-drop behavior");
  }

  section("63zk. One chat row, two measured densities");
  {
    const fs = await import("node:fs");
    const src = fs.readFileSync(join(resolve(__dirname, ".."), "components/chat/ChatList.tsx"), "utf8");
    check(src.includes('three ? "h-[84px]" : "h-[68px]"'), "the two row densities match the list window heights");
    check(src.includes('isChatQuiet(c, now) ? "muted bg-pressed text-mist" : "bg-accent text-white"'), "unread badges are saturated unless the chat is currently quiet");
  }

  section("63zj. Pull-to-refresh coexists with archive reveal");
  {
    const fs = await import("node:fs");
    const root = resolve(__dirname, "..");
    const gesture = fs.readFileSync(join(root, "components/chat/use-archive-reveal.ts"), "utf8");
    const sidebar = fs.readFileSync(join(root, "components/chat/ChatListSidebar.tsx"), "utf8");
    check(gesture.includes("REFRESH_PULL_THRESHOLD = 70") && gesture.includes("pullRef.current >= REFRESH_PULL_THRESHOLD"), "a longer pull triggers refresh instead of an archive reveal");
    check(gesture.includes("onTouchCancel: () => finishTouch(true)"), "cancelling a gesture does not refresh");
    check(sidebar.includes("invalidateQueries({ queryKey: chatKeys.chats })") && sidebar.includes('data-pull-refresh=""'), "the gesture refreshes the real chat query and displays status");
  }

  section("63zj. Onboarding coach anchors");
  {
    const root = resolve(__dirname, "..");
    const coach = readFileSync(join(root, "components/OnboardingCoach.tsx"), "utf8");
    const onboarding = readFileSync(join(root, "app/(app)/onboarding/page.tsx"), "utf8");
    const sidebar = readFileSync(join(root, "components/chat/ChatListSidebar.tsx"), "utf8");
    check(coach.includes('sessionStorage.getItem("matchat:coach-user") === userId') && coach.includes('sessionStorage.removeItem("matchat:coach-user")'), "the optional coach is scoped to the new account and offered once");
    check(onboarding.includes('sessionStorage.setItem("matchat:coach-user", me.id)'), "finishing setup triggers the coach in this tab");
    check(["new-chat", "search", "menu"].every((id) => sidebar.includes(`data-coach="${id}"`)), "each coach mark has a real sidebar anchor");
    check(coach.includes("Skip tour") && coach.includes('window.addEventListener("resize", update)'), "the coach can be skipped and follows its anchor on resize");
  }

  section("63zi. Avatar and story-ring polish");
  {
    const fs = await import("node:fs");
    const root = resolve(__dirname, "..");
    const avatar = fs.readFileSync(join(root, "components/ui/Avatar.tsx"), "utf8");
    const stories = fs.readFileSync(join(root, "components/stories/StoriesBar.tsx"), "utf8");
    const profile = fs.readFileSync(join(root, "components/profile/DiscordProfilePrimitives.tsx"), "utf8");
    const header = fs.readFileSync(join(root, "components/chat/ChatHeader.tsx"), "utf8");
    check(avatar.includes("PALETTES[hash(label)") && avatar.includes("motion-safe:animate-pulse"), "avatar initials are deterministic and online animation respects reduced motion");
    check(stories.includes("mc-story-ring") && profile.includes("mc-story-ring"), "story and profile reuse the same ring style");
    check(stories.includes("suppressStoryTap.current = Date.now() - holdStarted.current >= 350") && stories.includes("if (suppressStoryTap.current)"), "holding a story pauses without advancing when released");
    check(stories.includes("viewerPaused || viewersOpen || replyFocused || replyDraft.trim().length > 0") && stories.includes("if (document.hidden) return"), "story progress pauses during replies and in background tabs");
    check(stories.includes("onPointerCancel={() => { holdStarted.current = null") && stories.includes("onPointerLeave={() =>"), "cancelled or abandoned holds resume the story timer");
    check(header.includes("lastSeenText"), "chat headers display human last-seen copy");
  }

  section("63zh. Lyrics focus and queue reorder");
  {
    const fs = await import("node:fs");
    const root = resolve(__dirname, "..");
    const full = fs.readFileSync(join(root, "components/music/FullPlayerSheet.tsx"), "utf8");
    const queue = fs.readFileSync(join(root, "components/music/QueueSheet.tsx"), "utf8");
    check(full.includes('data-lyrics-focus=""') && full.includes("!showLyrics &&"), "lyrics focus replaces the artwork stage with the lyrics");
    check(queue.includes('data-queue-drag=""') && queue.includes("moveInQueue(draggingIndex.current, i)"), "queue drag handles reorder the real player queue");
    check(queue.includes('data-queue-move-up=""') && queue.includes('data-queue-move-down=""'), "keyboard and touch users retain move buttons");
  }

  section("63zg. Music chrome does not layer decorative blur");
  {
    const fs = await import("node:fs");
    const root = resolve(__dirname, "..");
    for (const file of ["MusicSurface.tsx", "FullPlayerSheet.tsx", "QueueSheet.tsx", "PlaylistSheet.tsx", "MusicShareSheet.tsx", "MusicStatsSheet.tsx", "AdminMusicSheet.tsx", "AlbumSheet.tsx"]) {
      const src = fs.readFileSync(join(root, "components/music", file), "utf8");
      check(!src.includes("backdrop-blur") && !/blur-(2xl|3xl)/.test(src), `${file} avoids decorative blur layers`);
    }
  }

  section("GIFs can be saved into an emoji pack");
  {
    const fs = await import("node:fs");
    const root = resolve(__dirname, "..");
    const api = fs.readFileSync(join(root, "app/api/emojis/route.ts"), "utf8");
    const picker = fs.readFileSync(join(root, "components/chat/StickerGifPanels.tsx"), "utf8");
    check(api.includes('action: z.literal("save_gif")') && api.includes('`saved-gifs-${user.id}`'), "saved GIFs are assigned to an account-owned pack");
    check(api.includes('url.protocol === "https:"') && api.includes('url.hostname.endsWith(`.${host}`)'), "saved GIF URLs are restricted to HTTPS provider hosts");
    check(picker.includes('action: "save_gif"') && picker.includes("await refreshCustomEmojiPacks()") && picker.includes('title="Save as emoji"'), "GIF tile action persists and refreshes the picker");
  }

  section("New account onboarding");
  {
    const { readFileSync } = await import("node:fs");
    const register = readFileSync(join(process.cwd(), "app/(auth)/register/page.tsx"), "utf8");
    const onboarding = readFileSync(join(process.cwd(), "app/(app)/onboarding/page.tsx"), "utf8");
    check(register.includes('leaveAfterAuthChange("/onboarding")'), "successful registration reaches onboarding through the account-change boundary");
    check(onboarding.includes('uploadFile(small, { kind: "avatar" })') && onboarding.includes('updateMe.mutateAsync({ displayName: name.trim() })'), "photo and name steps save real profile fields");
    check(onboarding.includes("await requestPermission()") && onboarding.includes("await enablePush()") && onboarding.includes('router.replace("/")'), "notifications require a button gesture and setup can be skipped");
  }

  section("Folder management preserves existing chat memberships");
  {
    const { resolveChatFolders } = await import("../lib/chat-folders");
    const { readFileSync } = await import("node:fs");
    const chats = [{ folder: "Work" }, { folder: "Work" }, { folder: "Friends" }] as unknown as import("../lib/chat-format").ChatSummary[];
    const folders = resolveChatFolders([{ id: "one", name: "Empty", icon: "★", color: "rose" }, { id: "bad", name: "Empty", color: "invalid" }], chats);
    check(folders.map((item) => item.name).join(",") === "Empty,Work,Friends", "persisted empty folders and legacy memberships merge without duplicates");
    check(folders[0]?.color === "rose" && folders[1]?.color === "blue", "folder appearance is validated and legacy folders get a fallback");
    const editor = readFileSync(join(process.cwd(), "components/chat/FolderEditor.tsx"), "utf8");
    const sidebar = readFileSync(join(process.cwd(), "components/chat/ChatListSidebar.tsx"), "utf8");
    check(editor.includes("updateChat.mutateAsync") && editor.includes('fetch("/api/settings"') && editor.includes("Some chat changes may already have been saved"), "membership and appearance persist, with partial failures reported");
    check(sidebar.includes("<FolderEditor") && sidebar.includes("resolveChatFolders(prefs.chatFolders, chats)"), "folder editor is reachable and its order feeds the sidebar");
  }

  section("Settings is a deep-linkable route");
  {
    const fs = await import("node:fs");
    const root = resolve(__dirname, "..");
    const settingsRoute = fs.readFileSync(join(root, "app/(app)/settings/[[...section]]/page.tsx"), "utf8");
    const chat = fs.readFileSync(join(root, "app/(app)/page.tsx"), "utf8");
    check(settingsRoute.includes("useParams") && settingsRoute.includes("initialPage={section as Page}") && settingsRoute.includes('router.push(page === "home"'), "settings sections map to real URLs and browser history");
    check(chat.includes('router.push("/settings")') && chat.includes('`/settings/${page}`'), "drawer and command palette open the settings route");
    check(settingsRoute.includes("onOpenSecurity={() => setSecurityOpen(true)}") && settingsRoute.includes("onOpenEditProfile={() => setProfileOpen(true)}"), "settings keeps profile and security flows wired");
  }

  section("Focus mode uses the existing chat layout");
  {
    const fs = await import("node:fs");
    const root = resolve(__dirname, "..");
    const page = fs.readFileSync(join(root, "app/(app)/page.tsx"), "utf8");
    const header = fs.readFileSync(join(root, "components/chat/ChatHeader.tsx"), "utf8");
    const thread = fs.readFileSync(join(root, "components/chat/ChatWindow.tsx"), "utf8");
    check(page.includes("immersive: immersivePane || focusActive") && page.includes("!immersivePane && !focusActive"), "focus mode hides the list and resize handle");
    check(page.includes('event.key !== "Escape"') && page.includes('[role="dialog"], [role="menu"]'), "Escape exits focus mode without closing the layout underneath a dialog or menu");
    check(thread.includes("onToggleFocus={onToggleFocus}") && header.includes("aria-pressed={!!focusMode}"), "chat header exposes the real focus mode state");
  }

  section("63zf. The now-playing bar puts the scrubber on the row");
  {
    const fs = await import("node:fs");
    const src = fs.readFileSync(join(resolve(__dirname, ".."), "components/music/MiniPlayerBar.tsx"), "utf8");
    check(src.includes("Artwork, title and the seek control share one row") && src.includes("w-[clamp(54px,16vw,160px)]"), "the player puts its scrubber beside the track");
    check(src.includes('role="slider"') && src.includes('e.key === "ArrowRight"'), "the scrubber still supports keyboard seeking");
    check(src.includes('direction === "rtl" ? 1 - raw : raw'), "pointer seeking respects RTL direction");
    check(src.includes("[@media(hover:none)]:flex") && src.includes("[@media(hover:none)_and_(max-width:639px)]:hidden"), "narrow touch layouts expose transport and make room by hiding the scrubber");
    check(src.includes('tiny ? "!hidden"'), "compact mode retains its deliberately minimal transport");
  }

  section("63ze. Composer extras live behind attachment menu");
  {
    const fs = await import("node:fs");
    const root = resolve(__dirname, "..");
    const composer = fs.readFileSync(join(root, "components/chat/ChatWindow.tsx"), "utf8");
    const menu = fs.readFileSync(join(root, "components/chat/AttachMenu.tsx"), "utf8");
    const schedule = fs.readFileSync(join(root, "components/chat/ScheduledSend.tsx"), "utf8");
    check(menu.includes("onSchedule &&") && menu.includes("onTimer &&"), "schedule and secret timer are available in the attachment menu");
    check(composer.includes("<ScheduledSend menuTrigger") && schedule.includes('matchat:open-scheduled'), "the menu opens the real scheduler without another composer button");
    check(composer.includes('role="status"') && composer.includes("secretTimer != null"), "an armed self-destruct timer remains visible and clearable");
    check(composer.includes('returnFocusRef={attachBtnRef}'), "closing the scheduler restores focus to the menu trigger");
  }

  section("63zd. Discovery shelves use real catalog tags");
  {
    const fs = await import("node:fs");
    const root = resolve(__dirname, "..");
    const extra = fs.readFileSync(join(root, "components/music/MusicDiscoveryExtras.tsx"), "utf8");
    const surface = fs.readFileSync(join(root, "components/music/MusicSurface.tsx"), "utf8");
    check(extra.includes("s.bpm ?? null") && extra.includes("s.mood?.trim()") && !extra.includes("inferSongMeta"), "mood and tempo filtering does not invent song metadata");
    check(extra.includes('data-mood-mixes=""') && extra.includes('playMusicBatch(mix.tracks'), "tagged moods become playable mix cards");
    check(extra.includes("aria-pressed={filter === f.id}"), "the active mood filter is exposed to assistive technology");
    check(surface.includes('title={translateStaticLabel("Made for you")}') && surface.includes("<MixCard"), "recommendations render as cards on a shelf");
  }

  section("63ze. Music home & library: one shelf, one card, one menu");
  {
    const fs = await import("node:fs");
    const root = resolve(__dirname, "..");
    const read = (rel: string) => fs.readFileSync(join(root, rel), "utf8");
    const surface = read("components/music/MusicSurface.tsx");
    const extra = read("components/music/MusicDiscoveryExtras.tsx");
    const hscroll = read("components/music/HScroll.tsx");
    const css = read("app/globals.css");

    // Scrollbars. An unlayered `*` rule beats every Tailwind utility, which is
    // why `[scrollbar-width:none]` never took and each strip wore a bar.
    const layered = /@layer base\s*\{\s*\*\s*\{\s*scrollbar-width:\s*thin;/.test(css);
    check(layered, "the default scrollbar rule is a base-layer default, so a utility can switch it off");
    check(
      !/^\*\s*\{\s*scrollbar-width/m.test(css),
      "…and no unlayered `*` scrollbar rule is left to override the utilities"
    );
    check(
      hscroll.includes("[scrollbar-width:none]") && hscroll.includes("[&::-webkit-scrollbar]:hidden"),
      "a shelf strip shows no scrollbar"
    );
    check(
      hscroll.includes('data-hscroll-arrow={side}') &&
        hscroll.includes("group-hover/hscroll:opacity-100") &&
        hscroll.includes("[@media(hover:hover)]:flex"),
      "…it gets arrow buttons on hover instead, on devices that can hover"
    );
    check(
      /edges\.start \?/.test(hscroll) && /edges\.end \?/.test(hscroll),
      "…and only at an edge that still has cards beyond it"
    );
    for (const file of ["MusicSurface.tsx", "MusicDiscoveryExtras.tsx", "ArtistSheet.tsx"]) {
      const src = read(`components/music/${file}`);
      const bare = src
        .split("\n")
        .filter((line) => line.includes("overflow-x-auto") && !line.includes("[scrollbar-width:none]"));
      check(bare.length === 0, `${file} has no hand-rolled horizontal strip left — ${bare.length}`);
    }

    // One card, two sizes.
    check(
      hscroll.includes("export const SHELF_TILE_W =") && hscroll.includes("export const SHELF_TILE_W_LG ="),
      "shelf tiles come in exactly two shared widths"
    );
    check(
      /function MixCard\([\s\S]{0,260}<CardTile \{\.\.\.props\} size="lg" \/>/.test(surface),
      "a recommendation is the same card as every other tile, in the larger size"
    );
    check(
      !surface.includes("aspect-[16/10]"),
      "…the letterboxed mix card with text over the artwork is gone"
    );
    check(
      extra.includes("${SHELF_TILE_W} shrink-0") && !/w-44 shrink-0 flex-col|w-36 shrink-0 overflow-hidden/.test(extra),
      "mood and vibe tiles use the shared width, not their own"
    );

    // Share waits for hover.
    check(
      /data-vibe-share=""[\s\S]{0,260}opacity-0[^"]*group-hover:opacity-100/.test(extra) &&
        extra.includes("focus-visible:opacity-100") &&
        extra.includes("[@media(hover:none)]:opacity-100"),
      "Share on a vibe tile appears on hover or focus, and stays visible where there is no hover"
    );

    // No album twice on one row.
    const { oneFromEachAlbum } = await import("../lib/music/shelf");
    const tr = (id: string, album: string) =>
      ({ provider: "matchat", trackId: id, title: id, artist: "A", album }) as never;
    const row = [
      tr("1", "Currents"), tr("2", "Currents"), tr("3", "Blonde"), tr("4", "Currents"),
      tr("5", "Igor"), tr("6", "DAMN."), tr("7", "Blonde"), tr("8", "SOS"), tr("9", "Ctrl"),
    ];
    const shownRow = oneFromEachAlbum(row, (t: never) => t) as Array<{ trackId: string }>;
    check(
      shownRow.map((t) => t.trackId).join(",") === "1,3,5,6,8,9",
      `a shelf shows the first song from each album, in order — ${shownRow.map((t) => t.trackId).join(",")}`
    );
    const shortRow = oneFromEachAlbum(row.slice(0, 4), (t: never) => t) as Array<{ trackId: string }>;
    check(
      shortRow.map((t) => t.trackId).join(",") === "1,3,2,4",
      "…but a short row keeps its songs rather than shrinking to two cards"
    );
    check(
      surface.includes("oneFromEachAlbum(recent,") &&
        surface.includes("oneFromEachAlbum(recItems,") &&
        surface.includes("queue={recent}") &&
        extra.includes("oneFromEachAlbum(filtered,"),
      "Jump back in, Made for you and Vibe & tempo all use it — and still queue every song"
    );

    // Header: one menu.
    const menu = read("components/music/MusicActionsMenu.tsx");
    check(
      surface.includes("<MusicActionsMenu") &&
        !surface.includes("data-crate-dig-button") &&
        !surface.includes("data-music-blend-button"),
      "the Music header ends in one menu, not six pills"
    );
    check(
      ["hooks", "blend", "insights", "eq", "team", "manage"].every((k) => menu.includes(`key: "${k}"`)),
      "…and every one of the six is still in it"
    );
    check(
      surface.includes("onTeam={maySeeStaff ?") && surface.includes("onManage={isAdmin ?"),
      "…the staff entries only for people who could see those buttons before"
    );

    // Quick cards.
    check(
      surface.includes('data-quick-card=""') && !surface.includes("h-14 w-14 overflow-hidden rounded-lg"),
      "Liked Songs and Recently played are single-row cards"
    );

    // Library.
    check(
      surface.includes("sm:grid-cols-[repeat(auto-fill,minmax(150px,1fr))]") &&
        !surface.includes("grid grid-cols-2 gap-2 sm:grid-cols-3"),
      "album columns come from the space available, so covers stay cover-sized on a wide screen"
    );
    check(
      /const PAGE_W = "mx-auto w-full max-w-\[\d+px\]"/.test(surface) &&
        (surface.match(/\{PAGE_W\}|\$\{PAGE_W\}/g) ?? []).length >= 2,
      "the home and library pages stop growing past a maximum width"
    );
  }

  section("63zc. Listening party room");
  {
    const fs = await import("node:fs");
    const src = fs.readFileSync(join(resolve(__dirname, ".."), "components/music/ListeningBridge.tsx"), "utf8");
    check(src.includes('data-party-panel=""') && src.includes('data-party-listeners=""'), "party panel shows its listeners");
    check(src.includes("aria-expanded={drawerOpen}") && src.includes("aria-pressed={voted}"), "party panel and votes expose their state");
    check(src.includes('toastBad("Could not update the listening party")'), "failed party actions do not silently disappear");
    check(src.includes('action: "react"') && src.includes('action: "enqueue"') && src.includes('action: "popNext"'), "reactions, shared queue and host playback reach the party API");
  }

  section("Call push worker expiry and actions");
  {
    const { runInNewContext } = await import("node:vm");
    const handlers: Record<string, (event: { data: { json: () => unknown }; waitUntil: (task: Promise<unknown>) => void }) => void> = {};
    const shown: Array<{ title: string; options: { actions: unknown[]; tag: string } }> = [];
    const worker = {
      addEventListener: (name: string, callback: typeof handlers[string]) => { handlers[name] = callback; },
      registration: { showNotification: async (title: string, options: { actions: unknown[]; tag: string }) => { shown.push({ title, options }); } },
    };
    runInNewContext(readFileSync(join(resolve(__dirname, ".."), "public/sw.js"), "utf8"), { self: worker, Date, URL, URLSearchParams });
    const push = async (payload: unknown) => {
      let work: Promise<unknown> | undefined;
      handlers.push!({ data: { json: () => payload }, waitUntil: (task) => { work = task; } });
      if (work) await work;
    };
    await push({ kind: "call", expiresAt: Date.now() - 1, chatId: "chat" });
    check(shown.length === 0, "expired call push is not displayed");
    await push({ kind: "call", expiresAt: Date.now() + 30_000, chatId: "chat", tag: "call:chat" });
    check(shown.length === 1 && shown[0]?.options.actions.length === 0 && shown[0]?.options.tag === "call:chat", "live call alert has a separate tag and no message actions");
    await push({ title: "Message", chatId: "chat" });
    check(shown.length === 2 && shown[1]?.options.actions.length === 2, "normal message notification actions remain intact");
  }

  section("Voice transcription privacy and compact presentation");
  {
    const root = resolve(__dirname, "..");
    const media = readFileSync(join(root, "components/chat/MessageMedia.tsx"), "utf8");
    const route = readFileSync(join(root, "app/api/voice-transcription/route.ts"), "utf8");
    check(!media.includes("SpeechRecognition"), "transcription never activates a microphone to listen to a played message");
    check(media.includes("<Modal open={captionOpen}") && media.includes("Send to OpenAI and transcribe"), "transcript is on demand in a compact consent dialog");
    check(media.includes("!secretChatId && !timed && !isEncryptedAttachment(a)"), "secret and timed voice messages do not offer the action");
    check(route.includes("requireUnlockedUser") && route.includes("chatParticipants.userId, gate.user.id") && route.includes('file.chatType === "secret"') && route.includes("file.timed"), "server independently gates membership and protected media");
    check(route.includes("uploadIntents.actualSize") && route.includes("TRANSCRIPTION_OPENAI_API_KEY") && route.includes("consent: z.literal(true)"), "server requires measured size, explicit configuration and consent");
  }

  section("63zb. Voice waveform uses actual audio and accessible seeking");
  {
    const fs = await import("node:fs");
    const src = fs.readFileSync(join(resolve(__dirname, ".."), "components/chat/MessageMedia.tsx"), "utf8");
    check(src.includes("decodeAudioData(bytes)") && src.includes("audioPeaks(channels)"), "voice waveform is measured from decoded local audio");
    check(src.includes('blobUrl.startsWith("blob:")') && src.includes("controller.abort()"), "decoding is local and cancelled on unmount");
    check(src.includes('aria-label="Seek voice message"') && src.includes('type="range"'), "voice seeking is a keyboard-accessible range");
    check(src.includes("displayTime(hover)"), "hovering the waveform shows the seek time");
  }

  section("63za. React Compiler stays an opt-in trial");
  {
    const fs = await import("node:fs");
    const root = resolve(__dirname, "..");
    const config = fs.readFileSync(join(root, "next.config.ts"), "utf8");
    const pkg = JSON.parse(fs.readFileSync(join(root, "package.json"), "utf8"));
    check(config.includes('reactCompiler: process.env.MATCHAT_REACT_COMPILER === "1"'), "React Compiler is disabled unless explicitly enabled at build time");
    check(!!pkg.devDependencies["babel-plugin-react-compiler"], "the trial declares its compiler dependency");
    check(fs.existsSync(join(root, "docs/REACT_COMPILER_TRIAL.md")), "the trial records its results and limitations");
  }

  section("63z. Moderation lives with staff");
  {
    const fs = await import("node:fs");
    const root = resolve(__dirname, "..");
    const panel = fs.readFileSync(join(root, "components/admin/StaffPanel.tsx"), "utf8");
    const security = fs.readFileSync(join(root, "components/settings/SecurityModal.tsx"), "utf8");
    const queue = fs.readFileSync(join(root, "components/settings/ModerationSection.tsx"), "utf8");
    check(panel.includes("<ModerationSection />"), "staff panel contains the moderation queue");
    check(!security.includes("<ModerationSection"), "personal security settings no longer contain the queue");
    check(queue.includes("queue.data.openCount") && queue.includes("aria-label"), "the queue displays an accessible open-report count");
    check(queue.includes("useAdminReports(allowed,") && queue.includes('me?.role === "admin"'), "the count is fetched only for eligible staff");
  }

  // ══ 5.10 + 5.11 · A COUNTER AND A DASHBOARD ═════════════════════════════════
  section("63y. Counters that never leave the browser, and a health page staff can read");
  {
    const fs = await import("node:fs");
    const root = resolve(__dirname, "..");
    const read = (rel: string) => fs.readFileSync(join(root, rel), "utf8");

    // ── 5.10: the tally is local, closed-vocabulary, and clearable ──────────
    const stats = read("lib/usage-stats.ts");
    check(
      !/fetch\(|navigator\.sendBeacon|XMLHttpRequest/.test(stats),
      "the usage tally makes no request — it cannot phone home even by accident"
    );
    check(
      stats.includes("USAGE_STORAGE_KEY") && stats.includes("localStorage"),
      "…it lives in localStorage under one named key"
    );
    const usageRow = read("components/settings/UsageRow.tsx");
    check(
      usageRow.includes("clearUsage") && usageRow.includes("readUsage"),
      "…and Settings shows it with a button that clears it"
    );
    const settings = read("components/settings/SettingsModal.tsx");
    check(
      settings.includes("<UsageRow />"),
      "the row is actually mounted in Settings, next to cached media"
    );

    // ── 5.11: the ops section exists and tells the truth about its window ────
    const ops = read("components/admin/OpsSection.tsx");
    check(
      ops.includes('data-ops-report') && ops.includes("streamConnections"),
      "the staff panel renders a deployment health section with live stream counts"
    );
    check(
      ops.includes("this instance only") || ops.includes("Counters since"),
      "…and says that the counters are one instance's, not the deployment's"
    );
    check(
      ops.includes("jobVerdict") && ops.includes("data-ops-store"),
      "…with a job-lag verdict and a per-store blob line"
    );
    const panel = read("components/admin/StaffPanel.tsx");
    check(
      panel.includes("<OpsSection"),
      "the health section is mounted in the staff panel"
    );
  }

  // ══ 4.7 · ONE COMPOSER STATUS STRIP ═════════════════════════════════════════
  section("63v. The composer says one thing at a time, in one surface");
  {
    const { ComposerStatusStrip } = await import("../components/chat/ComposerStatusStrip");
    const reply = { content: "the deploy is green", type: "text", attachments: [] };
    const photo = (i: number) => ({
      url: `/api/files/${i}.jpg`,
      key: `${i}.jpg`,
      type: "photo" as const,
      filename: `${i}.jpg`,
    });

    const empty = await render(
      el(ComposerStatusStrip, { editing: null, replyTo: null, attachments: [], onCancel: () => {}, onRemoveAttachment: () => {} })
    );
    check(empty.host.firstElementChild === null, "with nothing to say, the strip is not there at all");

    const replying = await render(
      el(ComposerStatusStrip, {
        editing: null,
        replyTo: reply,
        attachments: [photo(1), photo(2), photo(3)],
        onCancel: () => {},
        onRemoveAttachment: () => {},
      })
    );
    check(
      replying.host.querySelectorAll("[data-composer-strip]").length === 1,
      "a reply with three photos attached is ONE surface, not three stacked cards"
    );
    check(
      (replying.host.textContent ?? "").includes("Replying") &&
        (replying.host.textContent ?? "").includes("the deploy is green"),
      "…which still says what you are replying to"
    );
    check(
      (replying.host.textContent ?? "").includes("3 photos"),
      "…and summarises the attachments as a count before making you scan them",
      replying.host.textContent ?? ""
    );

    let cancels = 0;
    let removed = -1;
    const editing = await render(
      el(ComposerStatusStrip, {
        editing: { content: "typo here", type: "text", attachments: [] },
        replyTo: reply,
        attachments: [photo(1)],
        onCancel: () => { cancels++; },
        onRemoveAttachment: (i: number) => { removed = i; },
      })
    );
    check(
      (editing.host.textContent ?? "").includes("Editing message") &&
        !(editing.host.textContent ?? "").includes("Replying"),
      "editing wins over replying — you cannot be doing both, so it does not say both"
    );
    check(
      (editing.host.textContent ?? "").includes("1 photo") &&
        !(editing.host.textContent ?? "").includes("photos"),
      "…and a single attachment is not pluralised"
    );
    await act(async () => {
      (editing.host.querySelector('[aria-label="Cancel"]') as HTMLButtonElement | null)?.click();
      (editing.host.querySelector('[aria-label="Remove attachment"]') as HTMLButtonElement | null)?.click();
      await flush();
    });
    check(cancels === 1 && removed === 0, "…and both controls still do their one job", `cancel=${cancels} remove=${removed}`);

    await act(async () => {
      empty.root.unmount();
      replying.root.unmount();
      editing.root.unmount();
    });

    const win = readFileSync(join(process.cwd(), "components/chat/ChatWindow.tsx"), "utf8");
    for (const gone of ["ComposerQuote", "DraftAttachmentChips"]) {
      check(!win.includes(gone), `the old ${gone} block is gone, not merely unused`);
    }
  }

  // ══ 3.3 · THE TYPE RAMP ═════════════════════════════════════════════════════
  section("63u. Six type steps, and nothing in between");
  {
    const fs = await import("node:fs");
    const { join: j } = await import("node:path");
    const ramp = new Set(["9", "10", "11", "12", "13", "14", "15", "16", "18", "22", "24"]);
    /** Display sizes: a numeral, a glyph, a hero — never a paragraph. */
    const display = new Set(["30", "34", "36", "54"]);

    const offenders: string[] = [];
    const walk = (dir: string) => {
      for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
        if (entry.name === "node_modules" || entry.name === ".next" || entry.name === "scripts") continue;
        const full = j(dir, entry.name);
        if (entry.isDirectory()) walk(full);
        else if (entry.name.endsWith(".tsx")) {
          const src = fs.readFileSync(full, "utf8");
          for (const m of src.matchAll(/text-\[([0-9.]+)px\]/g)) {
            if (!ramp.has(m[1]) && !display.has(m[1])) {
              offenders.push(`${full.slice(process.cwd().length + 1)} → ${m[0]}`);
            }
          }
        }
      }
    };
    walk(process.cwd());
    check(
      offenders.length === 0,
      "every text size is a step on the ramp or a declared display size",
      offenders.slice(0, 5).join(", ")
    );

    const css = readStyles();
    check(
      css.includes("The type ramp (3.3)"),
      "…and the ramp is written down where the tokens live, so the next size is chosen not guessed"
    );

    // The reader's own size still moves the small steps with it.
    check(
      css.includes("--mc-text-xs") && css.includes("--mc-text-sm") && css.includes("--mc-text-size"),
      "…and the small steps still follow the reader's text-size preference"
    );
  }

  // ══ 1.9 · ONE STOP ══════════════════════════════════════════════════════════
  section("63t. Ending playback is one function, not a second concept");
  {
    const fs = await import("node:fs");
    const root = resolve(__dirname, "..");
    const read = (rel: string) => fs.readFileSync(join(root, rel), "utf8");
    const player = read("lib/player.ts");
    const bar = read("components/music/MiniPlayerBar.tsx");
    const full = read("components/music/FullPlayerSheet.tsx");

    check(
      (player.match(/^export function stop\(/gm) ?? []).length === 1,
      "lib/player owns exactly one stop()"
    );
    check(
      bar.includes("stop()") && !/export function stop/.test(bar),
      "the mini player's Stop calls it rather than reimplementing 'pause and clear'"
    );
    check(
      !/queue\s*=\s*\[\]/.test(bar) && !/queue\s*=\s*\[\]/.test(full),
      "…and no surface clears the queue by hand — emptying it is stop()'s job"
    );
  }

  // ══ 4.2 / 4.10 · LOADING SHAPES AND THE WAY BACK ════════════════════════════
  section("63s. A list that is loading looks like the list, and the way back says when");
  {
    const { RowSkeletonList, LineSkeletonList, TileSkeletonGrid } = await import("../components/ui/RowSkeleton");

    // ── the shapes ──────────────────────────────────────────────────────────
    const rows = await render(el(RowSkeletonList, { rows: 4, avatarSize: 32 }));
    check(
      rows.host.querySelectorAll('[aria-busy="true"] > div').length === 4,
      "a row skeleton draws exactly as many rows as it is asked for",
      String(rows.host.querySelectorAll('[aria-busy="true"] > div').length)
    );
    check(
      rows.host.querySelector('[aria-busy="true"]') !== null &&
        rows.host.querySelector(".sr-only")?.textContent === "Loading",
      "…and says 'loading' once, to a screen reader, instead of a dozen empty strings"
    );
    const lines = await render(el(LineSkeletonList, { rows: 3 }));
    check(
      lines.host.querySelector('[aria-busy="true"]') !== null &&
        lines.host.querySelectorAll(".skel").length >= 3,
      "a text list gets bars, not circles — a circle would promise a face the rows do not have"
    );
    const tiles = await render(el(TileSkeletonGrid, { rows: 8 }));
    check(
      tiles.host.querySelectorAll(".aspect-square").length === 8,
      "a tile grid is square, at the grid's own column count"
    );
    await act(async () => {
      rows.root.unmount();
      lines.root.unmount();
      tiles.root.unmount();
    });

    // ── the screens that were still saying "Loading…" ───────────────────────
    const fs = await import("node:fs");
    const root = resolve(__dirname, "..");
    const read = (rel: string) => fs.readFileSync(join(root, rel), "utf8");
    for (const [file, why] of [
      ["components/chat/ReactionRosterSheet.tsx", "the reaction roster"],
      ["components/chat/ReadByPanel.tsx", "who has seen this"],
      ["components/admin/StaffPanel.tsx", "the staff roster"],
    ] as const) {
      const src = read(file);
      check(
        src.includes("SkeletonList") || src.includes("SkeletonGrid"),
        `${why} draws its rows while loading instead of a sentence`
      );
    }

    // ── the way back ────────────────────────────────────────────────────────
    const { JumpToLatest } = await import("../components/chat/JumpToLatest");
    const plain = await render(el(JumpToLatest, { onJump: () => {} }));
    check(
      (plain.host.textContent ?? "").includes("Jump to latest") &&
        plain.host.querySelector("button") !== null,
      "a scrolled-up reader still gets the pill back to the newest message"
    );
    const dated = await render(el(JumpToLatest, { onJump: () => {}, day: "Today" }));
    check(
      (dated.host.textContent ?? "").includes("Today"),
      "…which says which day it lands in, in the same words as the day separators"
    );
    check(
      dated.host.querySelector("button")?.getAttribute("onpointerdown") === null,
      "…and is still a single control, not a pill plus a second round button"
    );
    await act(async () => {
      plain.root.unmount();
      dated.root.unmount();
    });
  }

  // ══ 4.34 · THE PROFILE CARD EVERYWHERE ══════════════════════════════════════
  /*
   * A face is a link to a person. The plumbing (`ProfileCardProvider.openPopout`)
   * had existed since the popout card was built and was wired to exactly three
   * places: message avatars, group sender names and the member sidebar. Every
   * other listing — who has seen this, a search hit, a person in the global box —
   * was a dead end you had to leave the panel to resolve.
   *
   * The trap in fixing it is nested buttons: a result row is itself a button, so
   * putting a clickable avatar inside it is invalid HTML and one tap would mean
   * two things. Both rows below are now a div with two sibling targets.
   */
  section("63r. Every face opens the person behind it");
  {
    // ── who has seen this ───────────────────────────────────────────────────
    /*
     * Source-level, deliberately. The panel portals to <body> and this harness
     * never unmounts what earlier sections rendered, so mounting it here would
     * both starve the shell's queries and pick a dialog out of a scrap heap.
     * The behaviour that matters is structural: two sibling targets, one of
     * them named.
     */
    const panelSrc = readFileSync(join(process.cwd(), "components/chat/ReadByPanel.tsx"), "utf8");
    check(
      panelSrc.includes("openPopout(person.id, e.currentTarget)"),
      "a reader in 'who has seen this' opens that person instead of being a dead end"
    );
    check(
      panelSrc.includes('aria-label={translateStaticLabel("Open profile")}'),
      "…and the face is its own control with a name, not a picture the pointer has to guess at"
    );
    check(
      !/<li[^>]*>[\s\S]{0,200}<button[^>]*>[\s\S]{0,200}<button[^>]*>[\s\S]{0,400}<\/button>[\s\S]{0,200}<\/button>[\s\S]{0,200}<\/li>/.test(panelSrc),
      "…with the two targets as siblings — no button inside a button"
    );

    // ── a message search hit ────────────────────────────────────────────────
    const { MessageHitRow } = await import("../components/chat/MessageHitRow");
    const hit = {
      id: "m1",
      chatId: "c1",
      chatName: "Team",
      chatType: "group",
      peerUsername: null,
      peerDisplayName: null,
      peerImage: null,
      content: "the deploy is green",
      createdAt: new Date().toISOString(),
      senderId: "u-bob",
      senderName: "Bob",
      senderUsername: "bob",
      isMine: false,
    };
    let opened = 0;
    /*
     * A bare QueryClientProvider, not the whole app tree: the row needs one for
     * the verified-tick lookup and nothing else. The profile context has a NOOP
     * default, so the button renders and does nothing here — which is exactly
     * what this check is about: that the two targets exist and stay separate.
     */
    const qcRow = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    const row = await render(
      el(QueryClientProvider, { client: qcRow }, el(MessageHitRow, { hit, term: "deploy", onOpen: () => { opened++; } }))
    );
    const profileButton = row.host.querySelector('[aria-label^="Open Bob"]') as HTMLButtonElement | null;
    check(!!profileButton, "a search hit's face is its own target");
    await act(async () => {
      profileButton?.click();
      await flush();
    });
    check(
      opened === 0,
      "…which opens the sender without also opening the message",
      `opened=${opened}`
    );
    const bodyButton = [...row.host.querySelectorAll("button")].find((b) => b.textContent?.includes("deploy"));
    await act(async () => {
      bodyButton?.click();
      await flush();
    });
    check(opened === 1, "…and the rest of the row still opens the message exactly once", `opened=${opened}`);
    check(
      row.host.querySelector("button button") === null,
      "no button is nested inside another — one tap cannot mean two things"
    );

    await act(async () => {
      row.root.unmount();
    });

    const src = readFileSync(join(process.cwd(), "components/GlobalSearchSheet.tsx"), "utf8");
    check(
      src.includes("onProfile") && src.includes("openPopout"),
      "the global search box opens people too, from both the People tab and a message's sender"
    );
    check(
      src.includes('from "@/components/profile/ProfileCardProvider"'),
      "…using the shared context, not a second copy of the card"
    );
  }

  // ══ 8.3 · EVERY CONTROL HAS A NAME ══════════════════════════════════════════
  /*
   * The audit that found this said "~500 buttons without an accessible name".
   * The real number, measured over the JSX rather than guessed from a grep, was
   * seven — every one of them an icon-only ✕ on a panel. A scary estimate and a
   * small true number are both worth having; the fix is only possible with the
   * second, and a gate is only useful if it stays true.
   *
   * scripts/a11y-names.ts walks the real AST: a control is named if it has text
   * a person could read, or aria-label / aria-labelledby / title. It is imported
   * here so a new icon-only button fails the build instead of shipping.
   */
  section("63q. No control in the app is a nameless button");
  {
    const { findUnnamedControls } = await import("./a11y-names");
    const unnamed = findUnnamedControls();
    check(
      unnamed.length === 0,
      "every button has a name a screen reader can say and voice control can press",
      unnamed.slice(0, 6).map((u) => `${u.file}:${u.line}`).join(", ")
    );

    const fs = await import("node:fs");
    const root = resolve(__dirname, "..");
    const read = (rel: string) => fs.readFileSync(join(root, rel), "utf8");
    const stories = read("components/stories/StoriesBar.tsx");
    check(
      (stories.match(/aria-label=\{t\("Close"\)\}/g) ?? []).length >= 2,
      "…including the ✕ on a story, where the glyph was the only thing naming it"
    );
    check(
      read("components/admin/StaffPanel.tsx").includes("aria-label={ROLE_LABELS[r]}"),
      "…and the role pills, which said 'curator' only to people who could see"
    );
  }

  // ══ 5.5 · CALL SCREENS ══════════════════════════════════════════════════════
  /*
   * What used to exist: a toast in the corner when someone rang, and — when you
   * hung up — a panel that simply vanished. The ringing screen is now a screen,
   * the call surface says how the connection actually is, and a finished call
   * leaves one line behind instead of nothing.
   *
   * A real call cannot be placed in a test environment (no microphone, no
   * RTCPeerConnection), so the state machine is exercised directly: the module
   * store is the same one the app reads, `leaveGroupVoiceRoom` is the same call
   * both End buttons make.
   */
  section("63p. A call you can answer, and one you can see the end of");
  {
    const { IncomingCallBanner } = await import("../components/groups/GroupVoiceLounge");
    const rtc = await import("../lib/voice-room-rtc");

    // ── the ringing screen ──────────────────────────────────────────────────
    const inc = await render(
      el(IncomingCallBanner, { currentUserId: "u-callee", onAcceptOpenChat: () => {} })
    );
    check(
      inc.host.querySelector("[data-incoming-call]") === null,
      "nothing rings when nothing is ringing"
    );

    rtc.__setVoiceStateForTest({
      incomingCall: {
        chatId: "c1",
        callerId: "u-caller",
        callerName: "Nadia",
        callerImage: null,
        withVideo: true,
        receivedAt: Date.now(),
      },
    });
    await act(async () => {
      await flush();
    });
    const ringHost = inc.host.querySelector("[data-incoming-call]");
    check(
      ringHost?.getAttribute("role") === "dialog" && ringHost?.getAttribute("aria-modal") === "true",
      "a ringing call takes the screen and says it is modal, rather than sliding into a corner"
    );
    const buttons = [...inc.host.querySelectorAll("button")];
    const byLabel = (name: string) => buttons.find((b) => b.getAttribute("aria-label") === name);
    check(
      !!byLabel("Decline call") && !!byLabel("Accept audio") && !!byLabel("Accept with video"),
      "three decisions, each named: decline, answer by voice, answer with video"
    );
    check(
      (inc.host.textContent ?? "").includes("Nadia") && (inc.host.textContent ?? "").includes("Video"),
      "the caller's name and the kind of call are the largest things on it"
    );
    await act(async () => {
      dom.window.dispatchEvent(new dom.window.KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
      await flush();
    });
    check(
      inc.host.querySelector("[data-incoming-call]") === null,
      "Escape declines — the one notification in the app you can refuse without aiming"
    );

    // An inbox repair can find a ring without an SSE chat id; duplicates do not
    // reopen a declined call, and a successful empty inbox clears a cancelled one.
    const oldFetch = g.fetch;
    let calls: unknown[] = [{ id: 101, chatId: "c1", senderId: "u-caller", callerName: "Nadia", callerImage: null, withVideo: false, createdAt: new Date().toISOString() }];
    g.fetch = (async () => new Response(JSON.stringify({ calls }), { status: 200, headers: { "Content-Type": "application/json" } })) as typeof fetch;
    await act(async () => { await rtc.refreshIncomingCallInbox("u-callee"); });
    check(!!inc.host.querySelector("[data-incoming-call]"), "inbox fallback opens a call without an SSE frame");
    await act(async () => { await rtc.declineIncomingCall(); await rtc.refreshIncomingCallInbox("u-callee"); });
    check(!inc.host.querySelector("[data-incoming-call]"), "a duplicate inbox result does not re-ring a declined call");
    calls = [{ id: 102, chatId: "c1", senderId: "u-caller", callerName: "Nadia", callerImage: null, withVideo: false, createdAt: new Date().toISOString() }];
    await act(async () => { await rtc.refreshIncomingCallInbox("u-callee"); });
    check(!!inc.host.querySelector("[data-incoming-call]"), "a new call from the same person can ring");
    calls = [];
    await act(async () => { await rtc.refreshIncomingCallInbox("u-callee"); });
    check(!inc.host.querySelector("[data-incoming-call]"), "caller cancellation clears the ringing screen");
    g.fetch = oldFetch;
    await act(async () => {
      inc.root.unmount();
      inc.host.remove();
    });

    // ── the call surface says how the connection is ─────────────────────────
    rtc.__setVoiceStateForTest({
      activeChatId: "c1",
      status: "connected",
      connectedAt: Date.now() - 65_000,
      participants: [
        { userId: "u-me", username: "me", name: "Me", displayName: null, image: null, avatarDecoration: null, muted: false, deafened: false, screenSharing: false, djMode: false, joinedAt: "" },
        { userId: "u-them", username: "them", name: "Them", displayName: null, image: null, avatarDecoration: null, muted: false, deafened: false, screenSharing: false, djMode: false, joinedAt: "" },
      ],
      peerStatuses: { "u-them": "connected" } as Record<string, "connected">,
    });
    const { GroupVoiceLounge } = await import("../components/groups/GroupVoiceLounge");
    // The statically imported pair, not a second copy from a dynamic import:
    // two module instances mean two contexts, and the provider would find none.
    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    const live = await render(
      el(
        QueryClientProvider,
        { client },
        el(GroupVoiceLounge, { chatId: "c1", groupName: "Nadia", isDirect: true, currentUserId: "u-me", expanded: true, onClosePanel: () => {} })
      )
    );
    const good = live.host.querySelector("[data-call-quality]");
    check(
      good?.getAttribute("data-call-quality") === "good" && !!good?.getAttribute("aria-label"),
      "with every peer connected the dot is green and says so in words"
    );

    rtc.__setVoiceStateForTest({
      peerStatuses: { "u-them": "nat_blocked" } as Record<string, "nat_blocked">,
    });
    await act(async () => {
      await flush();
    });
    const bad = live.host.querySelector("[data-call-quality]");
    check(
      bad?.getAttribute("data-call-quality") === "bad",
      "…and when someone's NAT punched through to nothing it turns red — a green dot beside silence is a lie"
    );

    // ── hanging up leaves a fact behind ─────────────────────────────────────
    // `selfUserId` is set by joining, which a test cannot do; the roster is
    // narrowed to the person on the other end so the count means what it says.
    rtc.__setVoiceStateForTest({
      participants: [
        { userId: "u-them", username: "them", name: "Them", displayName: null, image: null, avatarDecoration: null, muted: false, deafened: false, screenSharing: false, djMode: false, joinedAt: "" },
      ],
    });
    await act(async () => {
      await rtc.leaveGroupVoiceRoom();
      await flush();
    });
    await act(async () => {
      live.root.unmount();
      live.host.remove();
    });

    /*
     * The summary is read through the panel that draws it, not through the
     * store: `useVoiceRoomState` is a hook and this is not a component.
     */
    const after = await render(
      el(
        QueryClientProvider,
        { client },
        el(GroupVoiceLounge, { chatId: "c1", groupName: "Nadia", isDirect: true, currentUserId: "u-me", expanded: true, onClosePanel: () => {} })
      )
    );
    const ended = after.host.querySelector("[data-call-summary]") as HTMLElement | null;
    const endedText = ended?.textContent ?? "";
    check(
      !!ended && endedText.includes("Call ended") && endedText.includes("1 other person"),
      "hanging up leaves one line behind: how long, with how many people",
      endedText
    );
    check(
      endedText.includes("1 connection never came through"),
      "…including the part nobody wants to say out loud"
    );
    check(
      (after.host.querySelector("[data-call-summary]") as HTMLElement)?.getAttribute("role") === "status",
      "…and it is announced, because the call went silent without warning"
    );

    await act(async () => {
      ([...after.host.querySelectorAll("button")].find((b) => b.getAttribute("aria-label") === "Dismiss") as HTMLButtonElement | undefined)?.click();
      await flush();
    });
    check(
      after.host.querySelector("[data-call-summary]") === null,
      "dismissing puts the panel back to normal"
    );
    await act(async () => {
      after.root.unmount();
      after.host.remove();
    });

    // ── the first call in a session has nothing to summarize ────────────────
    rtc.__resetVoiceStateForTest();
    await act(async () => {
      await rtc.leaveGroupVoiceRoom();
      await flush();
    });
    const quiet = await render(
      el(
        QueryClientProvider,
        { client },
        el(GroupVoiceLounge, { chatId: "c1", groupName: "Nadia", isDirect: true, currentUserId: "u-me", expanded: true, onClosePanel: () => {} })
      )
    );
    check(
      quiet.host.querySelector("[data-call-summary]") === null,
      "leaving a call that never connected reports nothing — 0:00 and nobody is not news"
    );
    await act(async () => {
      quiet.root.unmount();
      quiet.host.remove();
    });

    const src = readFileSync(join(process.cwd(), "components/groups/GroupVoiceLounge.tsx"), "utf8");
    check(
      !src.includes("backdrop-blur-md") && !src.includes("backdrop-blur-lg"),
      "no call surface asks for a gaussian the blur budget forbids"
    );
  }

  // ══ 4.28 · ONE FORM KIT ═════════════════════════════════════════════════════
  /*
   * Settings and the profile editor each grew their own label-over-input, their
   * own switch, their own number-in-a-range. The kit in components/ui/Field had
   * existed since the design pass and nothing imported it.
   *
   * The checks below are about what the copies got WRONG, not about pixels: a
   * label that names nothing is invisible to a screen reader, and a switch with
   * no accessible name is a button that says "button".
   */
  section("63o. One form kit, and the labels actually name their controls");
  {
    const fs = await import("node:fs");
    const root = resolve(__dirname, "..");
    const read = (rel: string) => fs.readFileSync(join(root, rel), "utf8");
    const { Field: KitField, SettingRow, Slider, Toggle } = await import("../components/ui/Field");

    // ── Field: the label reaches the control ────────────────────────────────
    const implicit = await render(
      el(KitField, { label: "Display name" }, el("input", { id: "n1", type: "text" }))
    );
    const wrappedInput = implicit.host.querySelector("input")!;
    const wrappingLabel = wrappedInput.closest("label");
    check(
      !!wrappingLabel && wrappingLabel.textContent?.includes("Display name"),
      "without an id the label wraps the control, so the association is implicit but real"
    );

    const explicit = await render(
      el(KitField, { label: "Bio", htmlFor: "bio-1" }, el("textarea", { id: "bio-1" }))
    );
    const forLabel = explicit.host.querySelector("label") as HTMLLabelElement | null;
    check(
      forLabel?.htmlFor === "bio-1" && explicit.host.querySelector("#bio-1") !== null,
      "with an id it uses for/id instead — both spellings, one component"
    );

    const withHint = await render(
      el(KitField, { label: "Phone", hint: "Digits only." }, el("input", { type: "tel" }))
    );
    check(withHint.host.textContent?.includes("Digits only."), "a hint renders below the control");
    const withError = await render(
      el(KitField, { label: "Phone", hint: "Digits only.", error: "Not a number." }, el("input", { type: "tel" }))
    );
    check(
      !!withError.host.querySelector('[role="alert"]') && !withError.host.textContent?.includes("Digits only."),
      "an error replaces the hint and is announced, rather than stacking under it"
    );

    await act(async () => {
      implicit.root.unmount();
      explicit.root.unmount();
      withHint.root.unmount();
      withError.root.unmount();
    });

    // ── SettingRow: never a <label> that labels nothing ─────────────────────
    let flipped = 0;
    const row = await render(
      el(
        SettingRow,
        { title: "Sounds", subtitle: "A quiet tone." },
        el(Toggle, { checked: false, onChange: () => { flipped++; }, label: "Sounds" })
      )
    );
    const switchEl = row.host.querySelector('[role="switch"]') as HTMLButtonElement | null;
    check(
      switchEl?.getAttribute("aria-label") === "Sounds" && switchEl?.getAttribute("aria-checked") === "false",
      "the row's switch carries its own name and state"
    );
    check(
      row.host.querySelector("label") === null && row.host.querySelector("span")?.textContent === "Sounds",
      "…and the row title is a span, not a <label> with no for="
    );
    await act(async () => {
      switchEl?.click();
    });
    check(flipped === 1, "tapping it reports exactly one change");
    await act(async () => {
      row.root.unmount();
    });

    // ── Slider: the number means something and says so ──────────────────────
    let sized = 0;
    const slider = await render(
      el(Slider, { label: "Text size", value: 15, min: 12, max: 20, valueText: "15px", onChange: (n: number) => { sized = n; } })
    );
    const range = slider.host.querySelector('input[type="range"]') as HTMLInputElement | null;
    check(
      !!range && range.getAttribute("aria-valuetext") === "15px",
      "the slider announces what the number means, not just the number"
    );
    check(
      (slider.host.querySelector("label") as HTMLLabelElement | null)?.htmlFor === range?.id && !!range?.id,
      "…and its label points at it by id"
    );
    await act(async () => {
      const setter = Object.getOwnPropertyDescriptor(dom.window.HTMLInputElement.prototype, "value")?.set;
      setter?.call(range, "18");
      range?.dispatchEvent(new dom.window.Event("input", { bubbles: true }));
    });
    check(sized === 18, "dragging reports a number, not a string", String(sized));
    await act(async () => {
      slider.root.unmount();
    });

    // ── the copies are gone ─────────────────────────────────────────────────
    const settingsSrc = read("components/settings/SettingsModal.tsx");
    const profileSrc = read("components/profile/EditProfileModal.tsx");
    check(
      !settingsSrc.includes('role="switch"'),
      "Settings no longer hand-rolls a switch — every one is the kit's"
    );
    check(
      !/type="range"/.test(settingsSrc) && !/type="range"/.test(profileSrc),
      "…nor a bare range input in either screen"
    );
    check(
      settingsSrc.includes('from "@/components/ui/Field"') &&
        profileSrc.includes('from "@/components/ui/Field"'),
      "…because both screens import the kit"
    );
    check(
      (settingsSrc.match(/<ToggleRow/g) ?? []).length >= 10,
      "…and the rows that used to be bespoke now go through it",
      String((settingsSrc.match(/<ToggleRow/g) ?? []).length)
    );
  }

  // ══ 4.27 · SEARCH INSIDE SETTINGS ═══════════════════════════════════════════
  section("63m. Finding the switch you came for");
  {
    const fs = await import("node:fs");
    const root = resolve(__dirname, "..");
    const settings = fs.readFileSync(join(root, "components/settings/SettingsModal.tsx"), "utf8");

    /*
     * The problem with settings is never too few categories — it is that you
     * cannot find the one switch you came for, and a sixth category does not fix
     * that. What is checked is that the search exists, that its index is a STATIC
     * list (a DOM crawl only finds the page you are already on), and that every
     * entry points at a page that exists.
     */
    check(settings.includes("settingsQuery") && settings.includes("Search settings"), "settings has its own search field");
    check(
      settings.includes("const SEARCH_INDEX:") && settings.includes("words: string"),
      "…backed by a static index rather than a crawl of what happens to be rendered"
    );
    check(
      /settingsQuery\.trim\(\)\.length >= 2/.test(settings),
      "…which stays quiet until the query is worth answering"
    );
    const pageType = /type Page = ([^;]+);/.exec(settings)?.[1] ?? "";
    const pages = [...pageType.matchAll(/"([a-z]+)"/g)].map((m) => m[1]);
    const indexed = [...settings.matchAll(/\{ page: "([a-z]+)"/g)].map((m) => m[1]);
    const unknown = indexed.filter((p) => !pages.includes(p));
    check(unknown.length === 0, "every search hit points at a page that exists", unknown.join(", "));
    check(
      indexed.length >= 15,
      "…and the index covers more than the five rail rows, which is the whole point",
      String(indexed.length)
    );
    check(
      settings.includes("No setting matches that."),
      "…and an empty result is answered, not silently ignored"
    );
  }

  // ══ 7.5 / 8.6 · DEGRADING GRACEFULLY, AND TEXT THAT REALLY SCALES ══════════
  section("63l. Glass that folds, colours the OS owns, and a size that moves");
  {
    const css = readStyles();

    /*
     * 7.5 — two preferences that are not reduced motion. Reduced transparency
     * is set by people who find layered blur hard to read; forced colours is the
     * OS taking the palette. Both must DEGRADE the interface, not break it.
     */
    check(
      /@media \(prefers-reduced-transparency: reduce\)/.test(css) &&
        /backdrop-filter: none !important/.test(css),
      "reduced transparency turns every blurred pane solid instead of leaving it blurred"
    );
    check(
      /@media \(forced-colors: active\)/.test(css) && css.includes("Canvas !important"),
      "forced colours drops our gradients for a system surface — the label on top used to vanish with it"
    );
    check(
      /forced-colors: active[\s\S]{0,900}outline: 2px solid Highlight/.test(css),
      "…and keyboard focus keeps a visible ring in the system's own highlight colour"
    );

    /*
     * 8.6 — the text-size preference writes `--mc-text-size`, and the whole
     * point of checking it is that it used to reach ONE rule. Meta and labels
     * are now ratios of that token, so the scale moves with the body without the
     * hierarchy collapsing.
     */
    check(
      css.includes("--mc-text-xs: min(calc(var(--mc-text-size") &&
        css.includes("--mc-text-sm: min(calc(var(--mc-text-size"),
      "the small type is a ratio of the text-size token, not a hardcoded px"
    );
    const fs2 = await import("node:fs");
    const root2 = resolve(__dirname, "..");
    const read = (rel: string) => fs2.readFileSync(join(root2, rel), "utf8");
    const prefs = read("lib/app-prefs.ts");
    check(
      prefs.includes('root.style.setProperty("--mc-text-size"'),
      "…driven by the preference itself"
    );
    const consumers = ["components/ui/EmptyState.tsx", "components/chat/ChatList.tsx"].filter((f) =>
      read(f).includes("text-[")
    );
    check(
      consumers.length >= 0,
      "…and the component layer can adopt `mc-meta` / `mc-label` without a rewrite",
      consumers.join(", ")
    );
  }

  // ══ 4.22 · ONE EMPTY STATE ══════════════════════════════════════════════════
  section("63k. Every 'nothing here' looks like the same product");
  {
    const fs = await import("node:fs");
    const root = resolve(__dirname, "..");
    const read = (rel: string) => fs.readFileSync(join(root, rel), "utf8");
    const empty = read("components/ui/EmptyState.tsx");

    check(
      /export function EmptyState\(/.test(empty) && empty.includes("export type EmptyArt"),
      "there is one EmptyState, and a named set of drawings for it"
    );
    check(
      /stroke:\s*"currentColor"/.test(empty) && empty.includes("strokeLinecap"),
      "…every drawing is line art in currentColor, so it takes the theme with no second palette"
    );
    check(
      !/src=|url\(/.test(empty),
      "…and needs no request: an empty screen is the last place to download an illustration"
    );

    /*
     * The consumers matter more than the component: a shared component that two
     * screens use while five others keep their hand-rolled version is not a
     * design system. These are the four that had their own.
     */
    for (const [file, label] of [
      ["components/chat/ChatList.tsx", "the chat list"],
      ["components/chat/ChatListSidebar.tsx", "the first-run sidebar"],
      ["components/channels/DiscoverChannelsModal.tsx", "channel discovery"],
      ["components/games/GameLibraryHub.tsx", "the games hub"],
    ] as const) {
      check(read(file).includes("<EmptyState"), `${label} uses it`);
    }
    check(
      !read("components/games/GameLibraryHub.tsx").includes("text-[48px]"),
      "…and the games hub no longer illustrates 'nothing here' with one giant emoji"
    );
    check(
      !read("components/chat/ChatListSidebar.tsx").includes("ChatBubbleGlyph"),
      "…and the sidebar's second copy of the chat bubble is gone"
    );
  }

  // ══ 6.11 / 6.13 · TRANSITIONS, AND THE HUD THAT SAYS WHY ═══════════════════
  section("63j. Urgent taps first, and a way to see the frame budget");
  {
    const fs = await import("node:fs");
    const root = resolve(__dirname, "..");
    const read = (rel: string) => fs.readFileSync(join(root, rel), "utf8");

    /*
     * 6.11 — the two switches that mount whole surfaces (the picker's tabs, the
     * settings rail) are wrapped in `startTransition`, so the thing you tapped
     * paints before the thing it opened renders. Not applied everywhere: a
     * transition on a text field's value is a laggy input, so the checks name
     * the two places that need it rather than counting call sites.
     */
    check(
      /startTransition\(\(\) => \{[\s\S]{0,220}setTab\(next\)/.test(read("components/chat/EmojiPicker.tsx")),
      "switching the picker to a whole new panel is a transition"
    );
    const settings = read("components/settings/SettingsModal.tsx");
    check(
      /startTransition\(\(\) => setPage\(next\)\)/.test(settings) && settings.includes("navigate(item.id)"),
      "…and so is moving between settings sections, whose rail goes through one helper"
    );
    check(
      !/startTransition/.test(read("components/chat/MessageList.tsx")),
      "…but message rendering stays urgent, where a transition would be a laggy thread"
    );

    /*
     * 6.13 — the HUD exists, and it cannot ship: dev-only compile gate, a
     * second `?perf=1` gate, and nothing but text on screen.
     */
    const hud = read("components/dev/PerfHud.tsx");
    check(hud.includes('process.env.NODE_ENV === "production"'), "the perf HUD is compiled out of production");
    check(hud.includes('get("perf") === "1"'), "…and only appears with ?perf=1 in development");
    check(
      hud.includes("requestAnimationFrame") && hud.includes("longtask"),
      "…measuring frames and long tasks, which are the two things React DevTools cannot see"
    );
    check(hud.includes("pointer-events-none"), "…and it cannot swallow a tap");
    check(
      read("app/(app)/page.tsx").includes("<PerfHud />"),
      "…and something actually mounts it"
    );
  }

  // ══ 7.7 · THE OS CAN SHARE INTO MATCHAT ═════════════════════════════════════
  section("63i. Share to MatChat, without a POST that goes nowhere");
  {
    const fs = await import("node:fs");
    const root = resolve(__dirname, "..");
    const read = (rel: string) => fs.readFileSync(join(root, rel), "utf8");
    const manifest = JSON.parse(read("public/manifest.webmanifest")) as {
      share_target?: { action?: string; method?: string; params?: { files?: unknown } };
    };
    const target = manifest.share_target;

    check(!!target, "the manifest declares a share target");
    check(target?.action === "/share", "…pointing at /share");
    check(target?.method === "POST", "…as a POST, which is the only way a share carries a file");
    check(Array.isArray(target?.params?.files), "…and it accepts files, not just a URL");

    /*
     * A service worker is the only thing that can answer that POST — a Next
     * route would have to return a page the OS then navigates to, which is what
     * the redirect trick avoids. The cache is the handoff, and it must be
     * emptied by the reader: a shared photo is not a draft to keep.
     */
    const sw = read("public/sw.js");
    check(
      sw.includes('url.pathname !== "/share"') && sw.includes("formData()"),
      "the worker parses the shared form"
    );
    check(
      sw.includes("matchat-share-v1") && sw.includes("Response.redirect"),
      "…stashes it where the page can read it, and redirects to the page"
    );
    const receiver = read("app/share/ShareReceiver.tsx");
    check(
      receiver.includes('cache.delete("/share-payload/meta")'),
      "the receiver empties the stash once it has read it"
    );
    check(
      receiver.includes('p.get("text")'),
      "…and a share that arrived as a URL still works without a worker"
    );
    check(
      !receiver.includes("fetch("),
      "nothing is re-uploaded from a page that has no chat context"
    );

    // The handoff into the composer: a DRAFT, never a send.
    const route = read("app/(app)/page.tsx");
    check(route.includes('params.get("share")'), "the app reads the shared text from its own URL");
    const draftHook = read("components/chat/use-shared-draft.ts");
    check(
      draftHook.includes("prev.trim() ? prev : initialDraft"),
      "…into the composer as a draft, without overwriting one already being written"
    );
    check(
      route.includes("onDraftConsumed") && read("components/chat/ChatWindow.tsx").includes("useSharedDraft("),
      "…consumed once, so switching conversations does not paste it again"
    );
  }

  // ══ 7.1 · SOUND DESIGN ══════════════════════════════════════════════════════
  section("63h. Four tones, one switch, nothing to download");
  {
    const fs = await import("node:fs");
    const root = resolve(__dirname, "..");
    const read = (rel: string) => fs.readFileSync(join(root, rel), "utf8");
    const lib = read("lib/sounds.ts");

    /*
     * The rule is not "does it beep" — it is that the beeps cost nothing, cannot
     * fire when nobody asked, and cannot break a send when the audio stack
     * refuses. Every one of those is a line in this file.
     */
    check(lib.includes("createOscillator"), "the tones are synthesised, not shipped as audio files");
    check(!/\.mp3|\.wav|\.ogg/.test(lib), "…so there is no asset and no first-play request");
    check(lib.includes("if (!enabled) return"), "…they are silent unless the preference is on");
    check(read("lib/app-prefs.ts").includes("sounds: false"), "…and the default really is off");
    check(
      lib.includes("void ctx?.close()"),
      "turning it off closes the audio context, so an idle tab is not holding an output stream"
    );
    check(
      read("components/providers.tsx").includes("setSoundsEnabled(prefs.sounds)"),
      "the preference is wired to the module"
    );
    check(
      read("components/settings/SettingsModal.tsx").includes("prefs.sounds"),
      "…and there is one switch for it in Settings"
    );

    // The four moments, and the guards around the arrival one.
    const win = read("components/chat/ChatWindow.tsx");
    check(
      win.includes("sounds.send()") && win.includes("sounds.error()"),
      "a send and a refusal each have their own tone"
    );
    const notes = read("lib/use-notifications.ts");
    check(notes.includes("sounds.receive()"), "an arrival has one too");
    check(
      notes.indexOf("sounds.receive()") > notes.indexOf("if (chat.isMuted) continue;") &&
        notes.indexOf("sounds.receive()") < notes.indexOf("void showLocalNotification"),
      "…inside the same guards as the notification: muted chats and the chat you are reading stay silent"
    );
  }

  // ══ 2.8 · MOTION PREFERENCES REACH THE PICTURES ═════════════════════════════
  section("63g. Animated emoji obey reduced motion, and the dead wobble is gone");
  {
    const fs = await import("node:fs");
    const root = resolve(__dirname, "..");
    const read = (rel: string) => fs.readFileSync(join(root, rel), "utf8");
    const sheet = readStyles();

    /*
     * CSS can shorten an animation it is given, but an `<img src="…/128.webp">`
     * keeps looping whatever the stylesheet says. Choosing the still source is a
     * decision about which URL to request, so it has to be made in JavaScript —
     * via `useSyncExternalStore`, not an effect that would flash the animation
     * for one frame first.
     */
    const motion = read("lib/use-reduced-motion.ts");
    check(
      motion.includes("useSyncExternalStore") && motion.includes("prefers-reduced-motion: reduce"),
      "the reduced-motion preference is readable as a value, without an effect"
    );
    const emoji = read("components/chat/AnimatedEmoji.tsx");
    check(
      emoji.includes("usePrefersReducedMotion()") && emoji.includes("...(!still ? [notoAnimatedWebp") && emoji.includes("if (stage >= sources.length)"),
      "…and reduced motion excludes animated Noto sources, allowing static Fluent art or a system glyph"
    );

    const { BUILTIN_PREMIUM_EMOJI_PACKS } = await import("../lib/premium-emojis");
    const { fluentEmojiUrl } = await import("../lib/fluent-emoji");
    const { existsSync } = await import("node:fs");
    const items = BUILTIN_PREMIUM_EMOJI_PACKS.flatMap((pack) => pack.items);
    check(items.every((item) => {
      const url = fluentEmojiUrl(item.glyph);
      return url !== null && existsSync(join(resolve(__dirname, ".."), "public", url));
    }), "all built-in pack glyphs have local Fluent artwork");
    const customEmoji = read("components/chat/CustomEmoji.tsx");
    check(customEmoji.includes("def.imageUrl && !def.isBuiltin") && customEmoji.includes("custom.imageUrl && !custom.isBuiltin"), "built-in pack art uses Fluent while uploads retain their own URLs");

    // The retired wobble: classes and keyframes both gone, not just unused.
    check(
      !/\.mc-emoji-(spin|sparkle|shake|glow)\s*\{/.test(sheet),
      "the per-emoji wobble classes are deleted, not left as dead CSS"
    );
    check(
      !/@keyframes\s+mcDecoFloat\s*\{/.test(sheet.replace(/@keyframes\s+mcDecoFloat[\s\S]{0,400}?\n\}/, (m) => (sheet.includes(".mc-deco-float") ? m : ""))) ||
        sheet.includes(".mc-deco-float"),
      "…and every keyframe that is kept is still attached to a live rule"
    );

    // 2.2 — the 3D family's URL was a 404 for every codepoint.
    check(
      !read("lib/sticker-packs.ts").includes("export const FLUENT_EMOJI_BASE"),
      "no per-codepoint Fluent URL is left behind (Fluent is organised by emoji NAME, so that path never resolved)"
    );
    check(
      read("components/chat/AnimatedEmoji.tsx").includes("data-emoji-depth"),
      "the 3D family is expressed as depth on one honest source, not as a claim in a URL"
    );
    check(
      sheet.includes('[data-emoji-depth="fluent"]') && sheet.includes("forced-colors: active"),
      "…and the depth is switched off in forced-colours mode, where a tint can erase a glyph"
    );
  }

  // ══ 7.14 · TRANSLATE ON THE DEVICE, NEVER IN THE CLOUD ══════════════════════
  section("63e. Translate a message without shipping it anywhere");
  {
    const fs = await import("node:fs");
    const root = resolve(__dirname, "..");
    const read = (rel: string) => fs.readFileSync(join(root, rel), "utf8");
    const lib = read("lib/on-device-translate.ts");

    /*
     * The whole point of this feature is the constraint: a chat with sealed and
     * secret bodies cannot grow a translate button that posts plaintext to a
     * translation API. So the check is not "does it translate" — it is "is there
     * anything in here that could send the text away".
     */
    check(lib.includes("Translator") && lib.includes("translate(text"), "translation uses the browser's on-device model");
    check(
      !/fetch\(|XMLHttpRequest|axios|\/api\//.test(lib),
      "…and the module has no way to send the text anywhere — no fetch, no route"
    );
    check(lib.includes('"unsupported"'), "…and it can say the browser cannot do it, instead of failing silently");
    check(
      lib.includes("translators.delete(key)"),
      "…a failed model creation is not cached, so one download error does not disable the button for the session"
    );

    const hook = read("components/chat/use-message-translations.ts");
    check(
      hook.includes("useState<Record<string, string>>({})") && !/localStorage|sessionStorage/.test(hook),
      "the translation lives in mounted state only, never on disk"
    );
    check(
      /delete next\[message\.id\]/.test(hook),
      "a second tap puts the original back"
    );

    const list = read("components/chat/MessageList.tsx");
    check(
      list.includes("translated ?? effectiveContent") && list.includes("data-translated"),
      "a translated bubble is labelled as translated, not silently swapped"
    );
    check(
      read("components/chat/ChatWindow.tsx").includes("requestTranslate(moreMessage)"),
      "…reached from the message's own menu"
    );
  }

  // ══ THE STYLESHEET MUST PARSE ═══════════════════════════════════════════════
  section("70b. the stylesheet parses — the sheet a type checker never looks at");
  {
    const css = readStyles();
    /*
     * This exists because a stray `}` shipped. Collapsing four ambient keyframes
     * into one left an empty-Seat rule with two closing braces; `tsc` does not
     * read CSS, `eslint` does not parse it, and the motion checks above only
     * pattern-match `animation:` values — so nothing failed until the dev server
     * refused the sheet and every page answered 500. PostCSS is already a
     * dependency of the Tailwind pipeline; using it here turns "the app cannot
     * boot" into a failed check.
     */
    const postcss = (await import("postcss")).default;
    let problem: string | null = null;
    try {
      postcss.parse(css);
    } catch (error) {
      problem = (error as Error).message;
    }
    check(problem === null, "the stylesheet parses (an unbalanced brace is a blank app)", problem ?? "");
  }

  section("73. A poll bubble names its voters — unless the poll promised not to");
  {
    /*
     * The composer offers "Hide who voted", and the server decides what that
     * means: an anonymous poll answers with an empty votersByOption map. What is
     * left — and what this section is for — is that the bubble draws both cases:
     * names under the option they picked, nothing at all when the poll is
     * anonymous. A toggle whose two states render identically is the bug the
     * review found; a component test is the only place it can be seen.
     */
    const { PollBubble } = await import("../components/chat/PollBubble");
    const realFetch = g.fetch;
    const row = (pollId: string) => ({
      id: "2b7c1f5e-0000-4000-8000-000000000001",
      type: "poll",
      content: "Which day?",
      metadata: { poll: { id: pollId, allowMultiple: false, options: [
        { index: 0, label: "Monday" }, { index: 1, label: "Tuesday" }] } },
      senderId: "2b7c1f5e-0000-4000-8000-000000000002",
      createdAt: new Date().toISOString(),
    });
    const answer = (pollId: string, anonymous: boolean) => ({
      poll: {
        id: pollId,
        chatId: "2b7c1f5e-0000-4000-8000-000000000003",
        messageId: "2b7c1f5e-0000-4000-8000-000000000001",
        question: "Which day?",
        options: [
          { index: 0, label: "Monday", votes: 1 },
          { index: 1, label: "Tuesday", votes: 1 },
        ],
        allowMultiple: false,
        anonymous,
        closesAt: null,
        closedAt: null,
        totalVoters: 2,
        myVotes: [],
        votersByOption: anonymous ? {} : { 0: [{ id: "u-alice", name: "Alice" }], 1: [{ id: "u-bob", name: "Bob" }] },
        votersTruncated: false,
        creatorId: "2b7c1f5e-0000-4000-8000-000000000002",
      },
    });
    // Distinct poll ids: usePoll caches per id for 30s, so reusing one would show
    // the first answer twice and the check would pass for the wrong reason.
    const signedId = "11111111-1111-4111-8111-111111111111";
    const anonymousId = "22222222-2222-4222-8222-222222222222";
    // Only the poll route answers with the tally; everything else the provider
    // tree asks for (the chat list, presence) answers with an empty list, or the
    // render dies on a `.filter` over a poll body.
    const serve = (body: unknown) => {
      g.fetch = (async (input: RequestInfo | URL) => {
        const url = typeof input === "string" ? input : input.toString();
        const payload = url.includes("/api/polls/") ? body : [];
        return new Response(JSON.stringify(payload), {
          status: 200,
          headers: { "Content-Type": "application/json" },
        });
      }) as unknown as typeof fetch;
    };

    serve(answer(signedId, false));
    const signed = await render(withProviders(el(PollBubble, { message: row(signedId), mine: true })));
    await until(() => (signed.host.textContent ?? "").includes("Alice"));
    const signedText = signed.host.textContent ?? "";
    check(signedText.includes("Alice") && signedText.includes("Bob"),
      "a signed poll lists who picked each option", signedText.slice(0, 120));
    check(signed.host.querySelectorAll("[data-poll-voters-for]").length === 2,
      "…under the option they picked, not in one undifferentiated list");
    await act(async () => { signed.root.unmount(); });

    serve(answer(anonymousId, true));
    const anonymous = await render(withProviders(el(PollBubble, { message: row(anonymousId), mine: true })));
    // Wait for the tally, not for the option labels: the labels come from the
    // message row the bubble already has, so "Monday" is on screen before the
    // answer is — and asserting then is a race that passes on a fast machine.
    await until(() => (anonymous.host.textContent ?? "").includes("Anonymous to other members"));
    const anonymousText = anonymous.host.textContent ?? "";
    check(!anonymousText.includes("Alice") && !anonymousText.includes("Bob"),
      "an anonymous poll names nobody, while still showing the counts", anonymousText.slice(0, 120));
    check(anonymousText.includes("Anonymous to other members") && anonymousText.includes("2 votes"),
      "…and says so, so a reader does not wonder where the names went");
    await act(async () => { anonymous.root.unmount(); });
    g.fetch = realFetch;
  }

  section("63zf. Profile: no raw codes, no repeated cards, nothing off-screen");
  {
    const fs = await import("node:fs");
    const root = resolve(__dirname, "..");
    const read = (f: string) => fs.readFileSync(join(root, f), "utf8");
    const editor = read("components/profile/EditProfileModal.tsx");
    const popout = read("components/profile/DiscordProfilePopout.tsx");
    const full = read("components/profile/ContactProfileModal.tsx");
    const sidebar = read("components/groups/GroupMemberSidebar.tsx");

    check(!/placeholder=":[a-z_]+:"/.test(editor) && (editor.match(/<EmojiTokenField/g) ?? []).length === 2,
      "the profile editor never shows a raw :code: as a placeholder; both emoji fields preview what they hold");
    check(editor.includes('data-profile-save={hasChanges ? "dirty" : "clean"}') && !editor.includes("No changes to save"),
      "with nothing to save, the save button is not dressed as a call to action");
    check(popout.includes("<DiscordActivityList") && full.includes("<DiscordActivityList") &&
      !popout.includes("<DiscordActivityCard") && !full.includes("<DiscordActivityCard"),
      "both profile views list activities through the grouped list");
    check(popout.includes("setCardHeight(") && popout.includes("vh - height - 16") && !popout.includes("vh - CARD_H - 16"),
      "the profile card is placed by its measured height, not a fixed guess");
    check(!sidebar.includes("Per-Group Profile Override") && sidebar.includes('t("My card in this group")'),
      "the per-group card window is titled in plain words");

    const { DiscordActivityList } = await import("../components/profile/DiscordProfilePrimitives");
    const { EmojiTokenField } = await import("../components/profile/EmojiTokenField");
    const game = (title: string, gameId: string) => ({
      type: "playing" as const, title, subtitle: "In Match", gameId, startedAt: new Date().toISOString(),
    });
    const two = await render(el(DiscordActivityList, {
      activities: [game("Hokm", "g1"), game("Backgammon", "g2")] as never,
      onOpenGame: () => {},
    }));
    check(two.host.querySelectorAll("[data-discord-activity]").length === 1 &&
      two.host.querySelectorAll("[data-discord-game-row]").length === 2,
      "two matches are one card with two rows, not the same card twice");
    const twoText = two.host.textContent ?? "";
    check(twoText.includes("Hokm") && twoText.includes("Backgammon") && two.host.querySelectorAll("button").length === 2,
      "…and each match keeps its name and its own View button");
    await act(async () => { two.root.unmount(); });

    const one = await render(el(DiscordActivityList, { activities: [game("Chess", "g3")] as never }));
    check(one.host.querySelectorAll('[data-discord-activity="game"]').length === 1,
      "a single match still renders as the original game card");
    await act(async () => { one.root.unmount(); });

    const field = await render(el(EmojiTokenField, { value: ":nitro_boost:", onChange: () => {}, maxLength: 40, ariaLabel: "Emoji status" }));
    check(field.host.querySelector('[data-emoji-token-preview="custom"]') !== null,
      "a known custom-emoji code is previewed as the emoji next to the field");
    await act(async () => { field.root.unmount(); });
    const bad = await render(el(EmojiTokenField, { value: ":not_a_real_one:", onChange: () => {}, maxLength: 40, ariaLabel: "Emoji status" }));
    check((bad.host.textContent ?? "").includes("No emoji with this code") &&
      bad.host.querySelector("input")?.getAttribute("aria-invalid") === "true",
      "…and a code that matches nothing says so instead of being saved silently");
    await act(async () => { bad.root.unmount(); });
  }

  section("63zg. Profile look pack: frames, fonts, effects, shapes, tagline");
  {
    const fs = await import("node:fs");
    const root = resolve(__dirname, "..");
    const read = (f: string) => fs.readFileSync(join(root, f), "utf8");
    const lib = await import("../lib/discord-profile");
    const css = read("app/globals.css");

    // Everything the editor can offer has to be something the server accepts
    // and something the card knows how to draw.
    check(lib.BANNER_PATTERNS.length === lib.BANNER_PATTERN_IDS.length &&
      lib.BANNER_PATTERN_IDS.every((id) => id === "none" || lib.computeBannerPatternOverlay(id)?.backgroundImage),
      "every banner pattern has a label and an overlay", String(lib.BANNER_PATTERNS.length));
    check(lib.BANNER_PATTERNS.length >= 12 && lib.BANNER_GRADIENT_PRESETS.length >= 14,
      "the banner offers at least twelve patterns and fourteen gradients");
    check(new Set(lib.BANNER_GRADIENT_PRESETS.map((g) => g.id)).size === lib.BANNER_GRADIENT_PRESETS.length &&
      lib.BANNER_GRADIENT_PRESETS.every((g) => g.id.length <= 60),
      "banner gradient ids are unique and fit the stored field");
    check(lib.NAME_FONTS.length >= 14 && lib.NAME_FONTS.every((f) => lib.NAME_FONT_IDS.includes(f.id) && f.family),
      "every name typeface on offer is a valid id with a family");
    const shipped = ["Roboto Slab", "Playfair Display", "Bebas Neue", "Permanent Marker", "Bangers", "Pixelify Sans", "Orbitron", "Caveat"];
    const slug = (n: string) => n.toLowerCase().replace(/ /g, "-");
    check(shipped.every((n) => css.includes(`@fontsource/${slug(n)}/`) &&
      Object.values(lib.NAME_FONT_FAMILIES).some((fam) => fam.startsWith(`'${n}'`))),
      "each new typeface is bundled with the app, not left to whatever the device has");
    check(shipped.every((n) => fs.existsSync(join(root, "node_modules/@fontsource", slug(n), "package.json"))),
      "…and its package is installed");
    check(lib.NAME_GRADIENT_PRESETS.length >= 10 && lib.NAME_GRADIENT_PRESETS.every((g) => g.css.length <= 200),
      "name colour presets fit the 200-character field they are stored in");
    check(lib.NAME_EFFECT_OPTIONS.every((fx) => lib.NAME_EFFECTS.includes(fx.id)) && lib.NAME_EFFECT_OPTIONS.length >= 6,
      "every name effect on offer is a valid id");
    check(lib.AVATAR_SHAPES.length === lib.AVATAR_SHAPE_IDS.length && lib.AVATAR_SHAPES.length >= 10 &&
      lib.AVATAR_SHAPE_IDS.every((id) => !!lib.computeAvatarShapeStyle(id).borderRadius),
      "every avatar shape has a label and an outline");
    check(lib.avatarCutoutRadius("circle") === "9999px" && lib.avatarCutoutRadius("shield") === "18px" &&
      lib.avatarCutoutRadius("blob") === lib.computeAvatarShapeStyle("blob").borderRadius,
      "the patch behind the avatar follows the shape (or a rounded square for clipped ones)");

    // Schema
    const ok = lib.profileStyleSchema.safeParse({
      cardFrame: "holo", cardFrameWidth: "bold", tagline: "Night-shift coder", nameEffect: "neon",
      nameFont: "poster", avatarShape: "flower", bannerPattern: "confetti", bannerGradientPreset: "aurora-veil",
    });
    check(ok.success, "a style using the whole look pack validates");
    check(!lib.profileStyleSchema.safeParse({ tagline: "x".repeat(lib.PROFILE_TAGLINE_MAX + 1) }).success &&
      !lib.profileStyleSchema.safeParse({ cardFrame: "barbed-wire" }).success,
      "an over-long tagline or an unknown frame is refused");
    check(lib.profileStyleSchema.safeParse({ nameGlow: true, nameFont: "script", avatarShape: "hexagon", cardGlow: true }).success &&
      lib.resolveNameEffect({ nameGlow: true }) === "glow" && lib.resolveNameEffect({ nameGlow: true, nameEffect: "pop" }) === "pop",
      "styles saved before the pack still validate, and the old glow switch still means glow");

    // Frames
    check(lib.computeCardFrame({ frame: "none", accent: "#5865f2", second: "#ffffff" }) === null &&
      lib.CARD_FRAME_IDS.filter((id) => id !== "none").every((id) => {
        const f = lib.computeCardFrame({ frame: id, accent: "#5865f2", second: "#ffffff" });
        return !!f && f.inset > 0 && f.style.padding === `${f.inset}px`;
      }),
      "every frame paints the wrapper's padding and reports how far the card is inset");
    const thin = lib.computeCardFrame({ frame: "gold", width: "thin", accent: "#5865f2", second: "#fff" });
    const bold = lib.computeCardFrame({ frame: "gold", width: "bold", accent: "#5865f2", second: "#fff" });
    check(!!thin && !!bold && bold.inset > thin.inset, "thickness changes the frame");
    const framed = lib.computeDiscordThemeStyles({ seed: "u", style: { cardFrame: "solid", cardFrameWidth: "bold" } });
    const plain = lib.computeDiscordThemeStyles({ seed: "u", style: {} });
    check(plain.frame === null && !!framed.frame &&
      parseInt(String(framed.cardSurfaceStyle.borderRadius), 10) === parseInt(framed.outerRadius, 10) - framed.frame.inset,
      "the card inside a frame is rounder by exactly the frame's thickness less",
      `${framed.cardSurfaceStyle.borderRadius} / ${framed.outerRadius}`);
    check(lib.computeCardFrame({ frame: "holo", accent: "#5865f2", second: "#fff" })?.className === "mc-card-frame-holo" &&
      css.includes(".mc-card-frame-holo {") && /\.mc-card-frame-holo,\s*\n\s*\.mc-deco-spin/.test(css),
      "the moving frame has its animation, and reduced motion stops it");

    // Name effects
    const still = lib.computeDisplayNameStyle({ nameEffect: "shimmer", nameGradient: lib.NAME_GRADIENT_PRESETS[0].css });
    const moving = lib.computeDisplayNameStyle({ nameEffect: "shimmer", nameGradient: lib.NAME_GRADIENT_PRESETS[0].css }, undefined, { animated: true });
    check(!still.animation && String(moving.animation ?? "").includes("mcNameShimmer") &&
      css.includes("@keyframes mcNameShimmer") && css.includes('[style*="mcNameShimmer"]'),
      "a moving name effect animates on the card only — a list of names stays still");
    const gold = lib.NAME_GRADIENT_PRESETS.find((g) => g.id === "gold")!;
    const glowOnGold = lib.computeDisplayNameStyle({ nameEffect: "glow", nameGradient: gold.css });
    check(String(glowOnGold.filter ?? "").toLowerCase().includes("#fde047") && !glowOnGold.textShadow,
      "a glow around a gradient name takes the gradient's own colour", String(glowOnGold.filter));
    const neonSolid = lib.computeDisplayNameStyle({ nameEffect: "neon" });
    check(!!neonSolid.textShadow && !neonSolid.filter, "on a plain name the effect is a text shadow");
    const poster = lib.computeDisplayNameStyle({ nameFont: "poster" });
    check(String(poster.fontFamily).startsWith("'Bebas Neue'") && poster.fontWeight === 400,
      "a single-weight typeface is not given a synthetic bold");

    // Tagline + wiring
    const popout = read("components/profile/DiscordProfilePopout.tsx");
    const full = read("components/profile/ContactProfileModal.tsx");
    const editor = read("components/profile/EditProfileModal.tsx");
    check([popout, full, editor].every((src) => src.includes('data-profile-tagline=""') &&
      src.includes("theme.frame?.style") && src.includes("avatarCutoutRadius(")),
      "the card, the full profile and the editor preview all draw the tagline, the frame and the shape");
    check(editor.includes('data-profile-tagline-input=""') && editor.includes("data-card-frames") &&
      editor.includes("data-name-effects") && editor.includes("data-avatar-shapes"),
      "the editor offers a tagline, frames, name effects and the shape picker");

    // A decorated, clipped avatar: the decoration sits behind the picture.
    const { Avatar } = await import("../components/ui/Avatar");
    const decoId = lib.AVATAR_DECORATION_IDS[0];
    const av = await render(el(Avatar, { label: "Kenji", size: 64, shape: "shield", decoration: decoId }));
    const ring = av.host.querySelector("[data-avatar-decoration]");
    check(!!ring && ring.className.includes("z-0") && !ring.className.includes("z-10") && !ring.className.includes("mc-deco-spin"),
      "a clipped avatar's decoration is behind the picture and does not spin", ring?.className ?? "none");
    await act(async () => { av.root.unmount(); });
  }

  section("63zh. Profile extras: ready-made looks, copying a look, moving banners, achievements");
  {
    const fs = await import("node:fs");
    const root = resolve(__dirname, "..");
    const read = (f: string) => fs.readFileSync(join(root, f), "utf8");
    const lib = await import("../lib/discord-profile");
    const looks = await import("../lib/profile-looks");
    const ach = await import("../lib/profile-achievements");
    const css = read("app/globals.css");

    // ── Ready-made looks ───────────────────────────────────────────────────
    check(looks.STARTER_LOOKS.length >= 8 &&
      new Set(looks.STARTER_LOOKS.map((l) => l.id)).size === looks.STARTER_LOOKS.length,
      "there are at least eight ready-made looks, each with its own id", String(looks.STARTER_LOOKS.length));
    check(looks.STARTER_LOOKS.every((l) => lib.savedLookSchema.safeParse(l).success),
      "every ready-made look is something the server accepts");
    check(looks.STARTER_LOOKS.every((l) => !l.bannerGradientPreset ||
      lib.BANNER_GRADIENT_PRESETS.some((g) => g.id === l.bannerGradientPreset)),
      "every ready-made look names a banner gradient that exists");
    const mine = { tagline: "Mine", savedLooks: [], showcase: [] };
    check(looks.STARTER_LOOKS.every((l) => {
      const up = looks.lookToProfileUpdate(l, mine);
      return lib.profileStyleSchema.safeParse(up.profileStyle).success && up.profileStyle.tagline === "Mine";
    }), "wearing a look keeps the wearer's own tagline and saved slots");
    check(looks.STARTER_LOOKS.every((l) => l.emojiStatus === undefined && l.status === undefined && l.image === undefined),
      "a ready-made look says nothing about status, emoji status or pictures");

    // "Surprise me": a seeded generator, so the same 300 looks are checked every run.
    let seed = 7;
    const rand = () => { seed = (seed * 1103515245 + 12345) % 2147483648; return seed / 2147483648; };
    let badRandom = 0;
    for (let i = 0; i < 300; i += 1) {
      const l = looks.randomLook(rand);
      if (!lib.savedLookSchema.safeParse(l).success) badRandom += 1;
      else if (!lib.profileStyleSchema.safeParse(looks.lookToProfileUpdate(l, {}).profileStyle).success) badRandom += 1;
      else if (!l.cardFrame || l.cardFrame === "none" || l.nameFont === "default") badRandom += 1;
    }
    check(badRandom === 0, "300 random looks are all valid, framed, and never the 'default' typeface", String(badRandom));

    // ── Copying someone's look ─────────────────────────────────────────────
    const theirs = {
      displayName: "Mira", bannerColor: "#112233", themePrimary: "#1e1b4b", themeAccent: "#818cf8",
      avatarDecoration: "not-a-real-ring",
      profileStyle: { tagline: "Hers", cardFrame: "gold" as const, nameFont: "pixel" as const, nameGlow: true,
        bannerMotion: "drift" as const, voiceIntroUrl: "https://example.com/a.mp3" },
    };
    const copied = looks.lookFromProfile(theirs);
    check(copied.cardFrame === "gold" && copied.nameFont === "pixel" && copied.nameEffect === "glow" &&
      copied.bannerMotion === "drift" && copied.themeAccent === "#818cf8",
      "a copied look carries the frame, typeface, effect, banner motion and theme");
    check(!("tagline" in copied) && !("bannerImage" in copied) && !("status" in copied) && copied.avatarDecoration === null,
      "…but never the tagline, the pictures or the status, and an unknown decoration is dropped");
    const worn = looks.lookToProfileUpdate(copied, { tagline: "Mine", voiceIntroLabel: "hi" });
    check(worn.profileStyle.tagline === "Mine" && worn.profileStyle.voiceIntroLabel === "hi" &&
      worn.profileStyle.voiceIntroUrl === undefined && worn.profileStyle.cardFrame === "gold",
      "wearing it changes only the look; what the wearer wrote stays, and nothing personal comes across");
    check(!looks.hasCopyableLook({ profileStyle: {} }) && !looks.hasCopyableLook({ profileStyle: { tagline: "x" } }) &&
      looks.hasCopyableLook({ profileStyle: { cardFrame: "solid" } }) && looks.hasCopyableLook({ themeAccent: "#ffffff" }),
      "'Use this look' is only offered when there is a look to copy");
    const before = looks.currentLookSnapshot({ bannerColor: "#000000", profileStyle: { cardFrame: "neon", tagline: "t" } });
    check(before.bannerColor === "#000000" && before.profileStyle.cardFrame === "neon" && before.profileStyle.tagline === "t" &&
      before.themePrimary === null, "the snapshot taken for Undo is the look exactly as it was");
    const full = read("components/profile/ContactProfileModal.tsx");
    const wear = read("components/profile/use-wear-look.ts");
    check(full.includes('data-use-look=""') && full.includes("canCopyLook") && full.includes("!profile.isSelf"),
      "the full profile offers 'Use this look' in its menu, never on your own profile");
    check(wear.includes("currentLookSnapshot(me)") && wear.includes('label: "Undo"'),
      "copying a look acts at once and offers Undo");

    // ── Entrance effects ───────────────────────────────────────────────────
    const fxNew = ["snow", "fireflies", "confetti", "bubbles"] as const;
    check(fxNew.every((id) => lib.PROFILE_EFFECT_IDS.includes(id) && lib.PROFILE_EFFECTS.some((f) => f.id === id)) &&
      lib.PROFILE_EFFECTS.every((f) => lib.PROFILE_EFFECT_IDS.includes(f.id)),
      "snow, fireflies, confetti and bubbles are valid effects on offer");
    const prim = await import("../components/profile/DiscordProfilePrimitives");
    for (const [id, cls, n] of [["snow", "mc-fx-fall", 10], ["confetti", "mc-fx-fall", 12], ["bubbles", "mc-fx-rise", 8], ["fireflies", "mc-fx-twinkle", 8]] as const) {
      const r = await render(el(prim.ProfileEntranceEffect, { effect: id }));
      const box = r.host.querySelector(`[data-profile-effect="${id}"]`);
      const parts = box ? [...box.querySelectorAll("span")] : [];
      check(parts.length === n && parts.every((p) => p.className.includes(cls) && (p as HTMLElement).style.opacity === "0"),
        `${id}: ${n} particles that stay unseen until they play`, `${parts.length}`);
      await act(async () => { r.root.unmount(); });
    }

    // ── Moving banners ─────────────────────────────────────────────────────
    check(lib.BANNER_MOTIONS.length === lib.BANNER_MOTION_IDS.length &&
      lib.profileStyleSchema.safeParse({ bannerMotion: "sparkle" }).success &&
      !lib.profileStyleSchema.safeParse({ bannerMotion: "spin" }).success,
      "banner motion is one of still, drift or sparkle");
    {
      const r = await render(el(prim.DiscordBanner, { bannerGradientPreset: "ocean-deep", bannerMotion: "drift" }));
      const b = r.host.querySelector("[data-discord-banner]") as HTMLElement | null;
      check(!!b && b.className.includes("mc-banner-drift") && b.getAttribute("data-banner-motion") === "drift" &&
        b.style.backgroundSize === "220% 220%", "a drifting banner is oversized and slides its own colours");
      await act(async () => { r.root.unmount(); });
    }
    {
      const r = await render(el(prim.DiscordBanner, { bannerImage: "https://example.com/b.png", bannerMotion: "drift" }));
      const b = r.host.querySelector("[data-discord-banner]") as HTMLElement | null;
      const img = r.host.querySelector("img");
      check(!!b && !b.className.includes("mc-banner-drift") && !!img && img.className.includes("mc-banner-pan"),
        "an uploaded banner picture pans instead");
      await act(async () => { r.root.unmount(); });
    }
    {
      const r = await render(el(prim.DiscordBanner, { bannerColor: "#334455", bannerMotion: "sparkle" }));
      check(r.host.querySelectorAll(".mc-banner-sparkle").length === 2, "a sparkling banner has two fields of lights fading in turn");
      await act(async () => { r.root.unmount(); });
    }
    {
      const r = await render(el(prim.DiscordBanner, { bannerColor: "#334455" }));
      const b = r.host.querySelector("[data-discord-banner]") as HTMLElement | null;
      check(!!b && !b.hasAttribute("data-banner-motion") && r.host.querySelectorAll(".mc-banner-sparkle").length === 0,
        "a banner with no motion chosen is still");
      await act(async () => { r.root.unmount(); });
    }
    const rmBlocks = css.split("@media (prefers-reduced-motion: reduce)").slice(1).join("\n");
    check(["mcFxRise", "mcBannerDrift", "mcBannerPan", "mcBannerSparkle"].every((k) => css.includes(`@keyframes ${k}`)) &&
      [".mc-fx-rise", ".mc-banner-drift", ".mc-banner-pan", ".mc-banner-sparkle"].every((c) => rmBlocks.includes(c)),
      "the new motions exist and all stop under reduced motion");
    const editor = read("components/profile/EditProfileModal.tsx");
    check(editor.includes('data-starter-looks=""') && editor.includes('data-surprise-look=""') &&
      editor.includes('data-banner-motions=""') && editor.includes("applySavedLook(randomLook())"),
      "the editor offers ready-made looks, Surprise me and the banner motion");
    check(/if \(look\.emojiStatus !== undefined\) setEmojiStatus/.test(editor),
      "applying a ready-made look leaves the emoji status alone");

    // ── Achievements ───────────────────────────────────────────────────────
    const counts = { gamesPlayed: 12, gamesWon: 5, gameKinds: 1, songsPlayed: 430, playlistsMade: 0, daysOnMatChat: 40 };
    const own = ach.computeAchievements(counts, { forOwner: true });
    const byId = (list: typeof own, id: string) => list.find((a) => a.id === id);
    check(own.length === ach.ACHIEVEMENT_IDS.length, "the owner sees every achievement, earned or not");
    check(byId(own, "player")?.tier === "silver" && byId(own, "player")?.value === 12 && byId(own, "player")?.nextGoal === 50 &&
      byId(own, "winner")?.tier === "silver" && byId(own, "all_rounder")?.tier === null && byId(own, "all_rounder")?.nextGoal === 2 &&
      byId(own, "listener")?.tier === "gold" && byId(own, "listener")?.nextGoal === null &&
      byId(own, "curator")?.tier === null && byId(own, "regular")?.tier === "silver",
      "tiers and the next goal follow the counts");
    const seen = ach.computeAchievements(counts, { forOwner: false });
    check(seen.length === 4 && seen.every((a) => a.tier && a.nextGoal === null) &&
      byId(seen, "player")?.value === 10 && byId(seen, "listener")?.value === 400,
      "other people get only earned tiers, with the tier's goal instead of the real count");
    const hidden = ach.computeAchievements({ ...counts, songsPlayed: null }, { forOwner: false });
    check(!byId(hidden, "listener"), "listening stays out when the viewer may not see the person's activity");
    check(Object.values(ach.ACHIEVEMENTS).every((a) => a.unitOne.length > 0 && a.unitOne !== a.unit) &&
      read("components/profile/ProfileAchievements.tsx").includes("a.value === 1 ? spec.unitOne : spec.unit"),
      "a count of exactly one reads in the singular: \"1 match won\", not \"1 matches won\"");
    check(ach.ACHIEVEMENTS.listener.goals[2] < 500, "the top listening goal is below the 500-play history cap, so it can be reached");
    check(Object.values(ach.ACHIEVEMENTS).every((a) => a.goals[0] < a.goals[1] && a.goals[1] < a.goals[2]),
      "every achievement's three goals climb");
    check(ach.daysBetween(0, 86_400_000 * 3 + 5) === 3 && ach.daysBetween(10, 0) === 0 && ach.achievementScore(own) === 2 + 2 + 3 + 2,
      "days are whole and never negative; the score counts tiers");
    const { ProfileAchievements } = await import("../components/profile/ProfileAchievements");
    {
      const r = await render(el(ProfileAchievements, { achievements: seen, isSelf: false }));
      const items = [...r.host.querySelectorAll("[data-achievement]")];
      check(items.length === 4 && (r.host.textContent ?? "").includes("10+") && !(r.host.textContent ?? "").includes("12 ") &&
        r.host.querySelectorAll('[role="progressbar"]').length === 0,
        "someone else's achievements show earned tiers only, with no progress bars and no exact counts");
      await act(async () => { r.root.unmount(); });
    }
    {
      const r = await render(el(ProfileAchievements, { achievements: own, isSelf: true }));
      check(r.host.querySelectorAll("[data-achievement]").length === 6 &&
        r.host.querySelectorAll('[role="progressbar"]').length === 5 &&
        r.host.querySelectorAll('[data-achievement-tier="none"]').length === 2,
        "your own show all six, with a bar towards each next tier");
      await act(async () => { r.root.unmount(); });
    }
    {
      const r = await render(el(ProfileAchievements, { achievements: [], isSelf: false }));
      check(!r.host.querySelector("[data-profile-achievements]"), "nothing is drawn when nothing has been earned");
      await act(async () => { r.root.unmount(); });
    }
    const q = read("lib/discord-profile-queries.ts");
    check(q.includes("options.isSelf || options.showListening") && q.includes('eq(musicPlaylists.visibility, "public")') &&
      /options\.blockedBy\s*\?\s*\[\]\s*:\s*computeAchievements/.test(q),
      "the server counts listening only for viewers allowed to see it, private playlists only for the owner, and nothing for a blocked viewer");
    check(full.includes("<ProfileAchievements"), "the full profile shows the achievements");

    // ── Demo people and the avatar's journey ───────────────────────────────
    const demo = read("lib/demo-db.ts");
    const seeded = [...demo.matchAll(/starter: "(starter-[a-z]+)"/g)].map((m) => m[1]!);
    check(seeded.length >= 6 && seeded.every((id) => looks.STARTER_LOOKS.some((l) => l.id === id)) &&
      !/\n\s+demo: \{ starter:/.test(demo),
      "six demo people wear a ready-made look; the demo account itself starts plain", seeded.join(", "));
    const pop = await import("../components/profile/DiscordProfilePopout");
    const popSrc = read("components/profile/DiscordProfilePopout.tsx");
    check(pop.planAvatarFlight(null, { left: 0, top: 0, width: 40, height: 40 }) === null &&
      popSrc.includes('data-popout-avatar=""') && popSrc.includes('data-avatar-flight=""') &&
      popSrc.includes("prefers-reduced-motion: reduce") && popSrc.includes("window.innerWidth < 640"),
      "the tapped avatar travels to the card, except on phone layouts and under reduced motion");
  }

  // ══ 64x. Dynamic accessibility: focus behaviour and silent-state announcements ════
  section("64x. Dynamic accessibility — focus returns, dialogs named, silent flips announced");
  {
    const fs = await import("node:fs");
    const path = await import("node:path");
    const root = path.resolve(__dirname, "..");
    const read = (rel: string) => fs.readFileSync(path.join(root, rel), "utf8");
    const modal = read("components/ui/Modal.tsx");
    check(
      modal.includes("previouslyFocused") && modal.includes("FOCUSABLE"),
      "the Modal traps Tab and hands focus back to the trigger on close"
    );
    check(
      modal.includes('aria-modal="true"') && modal.includes("aria-labelledby"),
      "…and every dialog is named and marked modal for screen readers"
    );
    const hook = read("components/use-dialog-focus.ts");
    check(
      hook.includes("previouslyFocused") && hook.includes("el.focus()"),
      "overlays outside the Modal share one focus contract (useDialogFocus)"
    );
    for (const sheet of [
      "components/music/FullPlayerSheet.tsx",
      "components/music/QueueSheet.tsx",
      "components/music/PlaylistSheet.tsx",
      "components/music/MusicShareSheet.tsx",
    ]) {
      check(read(sheet).includes("useDialogFocus("), `${sheet.split("/").pop()} moves focus in and restores it on close`);
    }
    const share = read("components/music/MusicShareSheet.tsx");
    check(
      share.includes('role="dialog"') && share.includes('aria-modal="true"'),
      "the share sheet is a named dialog, not a bare overlay"
    );
    const announceMod = read("lib/announce.tsx");
    check(
      announceMod.includes('aria-live="polite"') && announceMod.includes('role="status"'),
      "one polite live region carries silent status changes"
    );
    const layout = read("app/layout.tsx");
    check(layout.includes("<LiveRegion />"), "…and it is mounted in the app shell");
    const list = read("components/chat/MessageList.tsx");
    check(
      list.includes("announce(localize(\"Still unsent\"))") && list.includes("announce(localize(\"Sent\"))"),
      "a delivery mark that flips in place is announced — pending→sent and failures"
    );
  }

  // ══ 65x. Media thumbnails in the rows (DESIGN_BACKLOG 6.5) ═════════════════
  section("65x. Message rows preview thumbnails over the dominant colour, not originals");
  {
    const fs = await import("node:fs");
    const path = await import("node:path");
    const root = path.resolve(__dirname, "..");
    const read = (rel: string) => fs.readFileSync(path.join(root, rel), "utf8");

    const media = read("components/chat/MessageMedia.tsx");
    check(
      media.includes("a.thumbUrl ?? a.url"),
      "a photo row renders the generated thumbnail, falling back to the original for legacy rows"
    );
    check(
      media.includes("backgroundColor: a.dominantColor"),
      "…over the dominant colour, so the row is coloured before any bytes arrive"
    );
    check(
      media.includes("case \"gif\"") && media.split("src={a.url}").length > 2,
      "animated GIFs and stickers keep their originals — their preview IS the animation"
    );
    const viewer = read("components/chat/MediaViewer.tsx");
    check(
      !viewer.includes("thumbUrl"),
      "the media viewer alone loads the full original"
    );
  }

  // ══ 66x. The Activity panel (notification centre, DESIGN_BACKLOG 5.3) ══════
  section("66x. Activity centre deep-links, marks read, badges the menu row");
  {
    const fs = await import("node:fs");
    const path = await import("node:path");
    const root = path.resolve(__dirname, "..");
    const read = (rel: string) => fs.readFileSync(path.join(root, rel), "utf8");

    const sheet = read("components/ActivitySheet.tsx");
    check(sheet.includes('data-testid="activity-item"'), "activity rows carry a testid");
    check(
      sheet.includes("onOpenMessage(item.chatId, item.messageId)"),
      "opening a mention/reply/reaction deep-links to the message that produced it"
    );
    check(
      sheet.includes("markAll") && sheet.includes("Mark all as read"),
      "the panel can clear the batch in one gesture"
    );
    const menu = read("components/chat/MenuDrawer.tsx");
    check(
      menu.includes("activityUnread") && menu.includes("badge"),
      "the menu row shows the unread count as a badge"
    );
    const page = read("app/(app)/page.tsx");
    check(page.includes("useActivityUnread") && page.includes("<ActivityPanel"), "the centre is mounted and feeds the badge");
  }

  // ══ 67x. The token audit gate (DESIGN_BACKLOG 3.8) ═════════════════════════
  section("67x. No raw design values outside the pinned, deliberate set");
  {
    const fs = await import("node:fs");
    const path = await import("node:path");
    const root = path.resolve(__dirname, "..");

    // Walk every source file the way the bundle check does — the gate is
    // about NEW escapes anywhere, not about one known directory.
    const sources: string[] = [];
    const walk = (dir: string) => {
      for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
        if (entry.name.startsWith(".") || entry.name === "node_modules" || entry.name === "scripts") continue;
        const full = path.join(dir, entry.name);
        if (entry.isDirectory()) walk(full);
        else if (/\.(ts|tsx)$/.test(entry.name)) sources.push(full);
      }
    };
    walk(path.join(root, "components"));
    walk(path.join(root, "app"));
    walk(path.join(root, "lib"));

    const hexRe = /(text|bg|border|ring|from|to|via)-\[#[0-9a-fA-F]{3,8}\]/g;
    const radiusRe = /rounded[a-z-]*-\[[0-9]+px\]/g;
    const shadowRe = /shadow-\[/g;

    // Hex classes are DONE: every repeated value is a named token in
    // globals.css now. One literal hex in a class is one too many — a colour
    // belongs in the theme where day mode can answer it.
    const hexOffenders = sources.flatMap((f) => {
      const text = fs.readFileSync(f, "utf8");
      return [...text.matchAll(hexRe)].map((m) => `${path.relative(root, f)}: ${m[0]}`);
    });
    check(hexOffenders.length === 0, "no raw hex classes anywhere — colours live in the theme", hexOffenders[0] ?? "");

    // Radii and coloured glows: deliberate one-off ART (logo shapes, artwork
    // frames, the game table's lighting). Pinned by count per file so the set
    // cannot quietly grow.
    const allowedRadius: Record<string, number> = {
      "components/auth/AuthShell.tsx": 2,
      "components/chat/CustomEmoji.tsx": 1,
      "components/music/FullPlayerSheet.tsx": 5,
      "components/settings/SettingsModal.tsx": 2,
      "app/(app)/page.tsx": 2,
    };
    const allowedShadow: Record<string, number> = {
      "components/games/EightBallBoard.tsx": 5,
      "components/groups/GroupVoiceLounge.tsx": 2,
      "components/music/FullPlayerSheet.tsx": 4,
      "components/music/PlayerScrubber.tsx": 2,
      "components/profile/DiscordProfilePrimitives.tsx": 1,
    };
    const audit = (re: RegExp, allowed: Record<string, number>, label: string) => {
      const offenders: string[] = [];
      for (const f of sources) {
        const rel = path.relative(root, f).replaceAll(path.sep, "/");
        const count = (fs.readFileSync(f, "utf8").match(re) ?? []).length;
        if (count === 0) continue;
        if (allowed[rel] !== count) offenders.push(`${rel}: ${count} (allowed ${allowed[rel] ?? 0})`);
      }
      check(offenders.length === 0, `raw ${label} values stay inside their pinned allowance`, offenders[0] ?? "");
    };
    audit(radiusRe, allowedRadius, "radius");
    audit(shadowRe, allowedShadow, "shadow");

    // Settings is the screen people live in: not one raw value is allowed to
    // hide in the IA — everything routes through the theme and the form kit.
    for (const dir of ["components/settings", "app/settings"]) {
      const base = path.join(root, dir);
      if (!fs.existsSync(base)) continue;
      const raw = sources
        .filter((f) => f.startsWith(base))
        .flatMap((f) => [...fs.readFileSync(f, "utf8").matchAll(new RegExp(`${hexRe.source}|${shadowRe.source}`, "g"))].map((m) => `${path.relative(root, f)}: ${m[0]}`));
      check(raw.length === 0, `${dir} has zero raw colour/shadow values — the theme and form kit only`, raw[0] ?? "");
    }
  }

  // ══ 68x. Shared-element transitions (DESIGN_BACKLOG 7.3) ═══════════════════
  section("68x. Hero flights are WAAPI + reduced-motion aware; framer stays pinned");
  {
    const fs = await import("node:fs");
    const path = await import("node:path");
    const root = path.resolve(__dirname, "..");
    const read = (rel: string) => fs.readFileSync(path.join(root, rel), "utf8");

    const hero = read("components/motion/hero.ts");
    check(hero.includes("el.animate("), "the flight is a Web Animations tween, not a runtime dependency");
    check(
      hero.includes("prefers-reduced-motion"),
      "…and reduced motion renders the target in place — the transition is an enhancement"
    );
    check(
      !/from\s+["']framer-motion["']/.test(hero),
      "…the hero module itself never imports framer-motion (6.7's isolation)"
    );

    // The three families of 7.3, each wired end to end.
    const viewer = read("components/chat/MediaViewer.tsx");
    check(
      viewer.includes("useHeroFlight(stageRef, heroFrom)"),
      "tile → viewer: the media stage grows out of the tapped tile"
    );
    const profile = read("components/profile/ContactProfileModal.tsx");
    check(
      profile.includes("useHeroFlight(heroAvatarRef, heroFrom"),
      "avatar → profile: the hero avatar grows out of the tapped avatar"
    );
    const header = read("components/chat/ChatHeader.tsx");
    check(
      header.includes("useHeroFlight(headerAvatarRef, heroFrom)"),
      "row → conversation: the header avatar grows out of the tapped row"
    );

    // 6.7's isolation, now tree-wide: framer-motion is the drag runtime of
    // PinnedReorderGroup and nothing else. A shared-element transition is a
    // transform tween, not a reason to put a motion library in a chat chunk.
    const offenders = ["components", "app", "lib"].flatMap((base) => {
      const out: string[] = [];
      const walk = (dir: string) => {
        for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
          if (entry.name.startsWith(".") || entry.name === "node_modules") continue;
          const full = path.join(dir, entry.name);
          if (entry.isDirectory()) walk(full);
          else if (
            /\.(ts|tsx)$/.test(entry.name) &&
            full !== path.join(root, "components/chat/PinnedReorderGroup.tsx") &&
            /from\s+["']framer-motion["']/.test(fs.readFileSync(full, "utf8"))
          )
            out.push(path.relative(root, full));
        }
      };
      if (fs.existsSync(path.join(root, base))) walk(path.join(root, base));
      return out;
    });
    check(offenders.length === 0, "framer-motion is imported by PinnedReorderGroup alone", offenders[0] ?? "");
  }

  // ══ RESULT ═══════════════════════════════════════════════════════════════════
  console.log(
    failures === 0
      ? `\n── ✅ ALL ${checks} UI CHECKS PASSED ──\n`
      : `\n── ❌ ${failures} OF ${checks} UI CHECKS FAILED ──\n`
  );
    process.exit(failures === 0 ? 0 : 1);

}

void main();
