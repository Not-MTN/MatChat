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
import { existsSync, readFileSync } from "node:fs";
import { JSDOM } from "jsdom";
import type { MessageRow } from "../lib/chat-format";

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

async function main() {
  const React = (await import("react")).default;
  const { act } = await import("react");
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

    const windowSrc = readFileSync(
      new URL("../components/chat/ChatWindow.tsx", import.meta.url),
      "utf8"
    );
    check(
      windowSrc.includes("<TypingIndicator") && windowSrc.includes("activityText"),
      "the open thread mounts the typing row while the other person is typing"
    );

    const css = readFileSync(new URL("../app/globals.css", import.meta.url), "utf8");
    check(
      css.includes("var(--color-bubble-in)") &&
        css.includes("--color-bubble-in: #ffffff") &&
        !/\.bubble-in\s*\{[^}]*#181b26/.test(css),
      "incoming bubbles follow the theme tokens so day mode is not dark-on-dark"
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
    const windowSrc = readFileSync(
      new URL("../components/chat/ChatWindow.tsx", import.meta.url),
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
    check(
      windowSrc.includes('chat?.type !== "channel") return'),
      "views are reported for channels only, never for groups or DMs"
    );
    check(
      windowSrc.includes("viewedIds") && windowSrc.includes("seen.has(m.id)"),
      "already-reported posts are not re-reported on every poll"
    );
    check(
      windowSrc.includes('document.visibilityState !== "visible"'),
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
      src.includes('aria-label="Search channels"'),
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

    // Phase 13 concluded that 1:1 WebRTC cannot be delivered honestly on this
    // stack yet: signalling has no cross-instance payload path, and there is no
    // TURN relay (15-30% of consumer connections need one). The controls must
    // therefore not imply the feature exists or is imminent.
    check(
      !/description:\s*"[^"]*coming soon/i.test(windowSrc),
      "no user-facing copy promises the feature is 'coming soon'"
    );
    check(
      windowSrc.includes("aren't available") &&
        windowSrc.includes("no calling infrastructure"),
      "…they state plainly that calling is unavailable in this build"
    );
    check(
      windowSrc.includes('label="Voice call (unavailable)"') &&
        windowSrc.includes('label="Video call (unavailable)"'),
      "the unavailability is in the accessible name, not only the toast"
    );
    check(
      windowSrc.includes('{chat?.type === "direct" && ('),
      "call buttons appear only in direct chats, never in groups or channels"
    );

    // No half-built calling surface may creep in without the infrastructure.
    check(
      !existsSync(new URL("../app/api/calls", import.meta.url)),
      "no calling API exists while its prerequisites are unmet"
    );
    // getUserMedia here is the voice/video-note recorder, not a call. Any
    // WebRTC *call* must still be absent.
    check(
      !/new RTCPeerConnection|RTCPeerConnection\(/.test(windowSrc),
      "no WebRTC call media code is wired into the chat window"
    );

    // The decision has to be written down, or it reads as an oversight.
    const spec = readFileSync(new URL("../docs/CALLS.md", import.meta.url), "utf8");
    check(
      spec.includes("Status: not implemented"),
      "docs/CALLS.md records the status unambiguously"
    );
    check(
      spec.includes("TURN") && spec.includes("call_signals"),
      "…and specifies both blockers: the TURN relay and the signalling design"
    );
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
      path: { from: [number, number]; to: [number, number] }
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

      const { host } = await render(
        el(Providers, null, el(ChatList, { chats: [chat], onSelect: () => {}, onOpen: () => {} }))
      );
      const row = host.querySelector("[title]") as HTMLElement;
      const surface = row.querySelector("div") as HTMLElement;
      await touch(surface, "touchstart", path.from[0], path.from[1]);
      await touch(surface, "touchmove", path.to[0], path.to[1]);
      await touch(surface, "touchend", path.to[0], path.to[1]);
      await act(async () => {
        await new Promise((r) => setTimeout(r, 10));
      });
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

    // The remaining two actions in the SwipeAction enum both go through a
    // window prompt/confirm, so they are exercised with those stubbed.
    {
      // ChatList calls the bare global `confirm`, so that is what must be
      // stubbed — dom.window.confirm is a different binding here.
      const realConfirm = g.confirm;
      g.confirm = () => true;
      const del = await runSwipe("delete", { ...base, id: "s9" }, left);
      check(
        del.some((c) => c.method === "DELETE" && c.url.includes("/api/chats/s9")),
        "the Delete swipe priority removes the chat once confirmed"
      );
      g.confirm = () => false;
      const cancelled = await runSwipe("delete", { ...base, id: "s10" }, left);
      check(
        cancelled.length === 0,
        "…and declining the confirmation performs no request"
      );
      g.confirm = realConfirm;
    }
    {
      const realPrompt = dom.window.prompt;
      (dom.window as unknown as { prompt: unknown }).prompt = () => "Work";
      const foldered = await runSwipe("folder", { ...base, id: "s11" }, left);
      check(
        foldered.some((c) => c.method === "PATCH" && (c.body as any)?.folder === "Work"),
        "the Folder swipe priority files the chat into the named folder"
      );
      (dom.window as unknown as { prompt: unknown }).prompt = () => null;
      const abandoned = await runSwipe("folder", { ...base, id: "s12" }, left);
      check(abandoned.length === 0, "…and cancelling the prompt performs no request");
      (dom.window as unknown as { prompt: unknown }).prompt = realPrompt;
    }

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
    check(items.length === 6, `…exposing the four actions plus the export pair — ${items.length}`);
    check(
      items.slice(0, 4).map((i) => i.textContent).join(",") === "Archive,Mute,Pin,Delete",
      "…labelled for the chat's current state"
    );
    check(
      items.slice(4).map((i) => i.textContent).join(",") === "Export chat (JSON),Export chat (text)",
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
      flippedItems.slice(0, 4).join(",") === "Unarchive,Unmute,Unpin,Delete" &&
        flippedItems.slice(4).join(",") === "Export chat (JSON),Export chat (text)",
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
    check(
      windowSrc.includes("ref={recorderBarRef}") &&
        windowSrc.includes("cancelArmed={cancelArmed}") &&
        windowSrc.includes("onPointerDown={holdStart}") &&
        windowSrc.includes("onPointerUp={holdEnd}") &&
        windowSrc.includes("onLostPointerCapture={holdEnd}"),
      "ChatWindow drives the recorder bar from a press-and-hold gesture",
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
  section("31. Poll and location bubbles render with no server at all");
  {
    const { MessageGroup } = await import("../components/chat/MessageList");

    const pollRow = {
      id: "poll-1",
      chatId: "c1",
      senderId: "me",
      content: "Where should we eat?",
      type: "poll",
      createdAt: new Date(Date.UTC(2026, 0, 1, 12, 0, 0)).toISOString(),
      editedAt: null,
      deletedAt: null,
      pinnedAt: null,
      replyToId: null,
      replyTo: null,
      reactions: [],
      attachments: [],
      senderName: "Me",
      senderUsername: "me",
      senderImage: null,
      forwardedFrom: null,
      forwardedFromName: null,
      isForwarded: false,
      viewCount: null,
      metadata: {
        poll: {
          id: "poll-1",
          options: [
            { index: 0, label: "Ramen" },
            { index: 1, label: "Curry" },
          ],
          allowMultiple: false,
        },
      },
    };
    const pinRow = {
      ...pollRow,
      id: "pin-1",
      type: "location",
      content: null,
      metadata: { location: { latitude: 60.1699, longitude: 24.9384, label: "Café" } },
    };

    const noop = () => {};
    const props = (messages: unknown[]) =>
      ({
        messages,
        currentUserId: "me",
        group: true,
        showAvatars: true,
        avatarLabel: "Me",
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
        othersReadAt: null,
        receiptsVisible: false,
      }) as unknown as Parameters<typeof MessageGroup>[0];

    // There is no API in this harness: react-query's fetch fails, so what renders
    // here is exactly and only what the message row carried. That is the property
    // the design promised — a thread paints its polls from the snapshot in
    // `metadata`, and the tally arrives afterwards as an enhancement.
    const poll = await render(withProviders(React.createElement(MessageGroup, props([pollRow]))));
    const pollText = poll.host.textContent ?? "";
    check(pollText.includes("Where should we eat?"), "the question is on screen with no network response");
    check(pollText.includes("Ramen") && pollText.includes("Curry"), "…and both options, in order");
    check(pollText.includes("Poll"), "…labelled so it is not mistaken for a plain message");
    check(
      poll.host.querySelectorAll('button[aria-pressed]').length === 2,
      "…as two real vote controls, not text",
      String(poll.host.querySelectorAll('button[aria-pressed]').length)
    );

    const pin = await render(withProviders(React.createElement(MessageGroup, props([pinRow]))));
    const link = pin.host.querySelector("a") as HTMLAnchorElement | null;
    check(!!link, "the pin renders as a link");
    check(
      (link?.getAttribute("href") ?? "").startsWith("https://www.openstreetmap.org/?mlat=60.169900"),
      "…to the map site, at the stored coordinate",
      link?.getAttribute("href") ?? ""
    );
    check(
      /noopener/.test(link?.getAttribute("rel") ?? "") && /noreferrer/.test(link?.getAttribute("rel") ?? ""),
      "…with the popup and referrer guards on, because the URL carries the coordinates out of the app",
      link?.getAttribute("rel") ?? "(no rel)"
    );
    check((pin.host.textContent ?? "").includes("Café"), "…and the place label the sender typed is what it says");

    // A row whose metadata is garbage must degrade to ordinary text, not throw and
    // take the whole thread with it.
    const junk = await render(
      withProviders(
        React.createElement(
          MessageGroup,
          props([{ ...pollRow, content: "half a poll", metadata: { poll: { options: "nope" } } }])
        )
      )
    );
    check(
      (junk.host.textContent ?? "").includes("half a poll"),
      "a malformed poll falls back to a text bubble rather than emptying the thread"
    );
  }

  // ══ 32. REPORTING AND THE MODERATION QUEUE (Phase 18) ════════════════════════
  section("32. Filing a report and reading it (Phase 18)");

  {
    const { ReportModal } = await import("../components/chat/ReportModal");
    const { ModerationSection } = await import("../components/settings/ModerationSection");
    const { REPORT_REASONS } = await import("../lib/chat-queries");

    /*
     * One stub for both sides of the feature. The reporter's POST is asserted on its
     * body — the label it files under is the whole point of the form — and the
     * operator's reads are answered with fixed rows so the panel's decisions
     * (what it refuses to show, what it refuses to offer) are visible in a render.
     */
    const prevFetch = g.fetch as unknown;
    const sent: Array<{ url: string; method: string; body: Record<string, unknown> | null }> = [];
    let meRole: string = "member";
    let queueEmpty = false;
    g.fetch = (async (input: RequestInfo | URL, init?: { method?: string; body?: BodyInit | null }) => {
      const url = typeof input === "string" ? input : input.toString();
      const method = init?.method ?? "GET";
      const body =
        typeof init?.body === "string" ? (JSON.parse(init.body) as Record<string, unknown>) : null;
      sent.push({ url, method, body });
      const json = (data: unknown, status = 200) =>
        new Response(JSON.stringify(data), {
          status,
          headers: { "Content-Type": "application/json" },
        });
      if (url.startsWith("/api/me")) return json({ id: "u1", username: "reporter", role: meRole });
      if (url.startsWith("/api/reports") && method === "POST") return json({ ok: true }, 201);
      if (url.startsWith("/api/admin/reports?")) {
        return json(
          queueEmpty
            ? { reports: [], openCount: 0 }
            : {
                reports: [
                  {
                    id: "r1",
                    targetType: "message",
                    targetId: "m9",
                    reason: "harassment",
                    details: "he will not stop",
                    status: "open",
                    createdAt: "2026-09-08T10:00:00.000Z",
                    reporter: { label: "Ada", username: "ada" },
                  },
                ],
                openCount: 1,
              }
        );
      }
      if (url.startsWith("/api/admin/reports/") && method === "POST") return json({ ok: true, resolved: true });
      if (url.startsWith("/api/admin/reports/")) {
        return json({
          report: { id: "r1", reason: "harassment", details: "he will not stop", status: "open" },
          target: { kind: "message", exists: true, content: "you are worthless", deletedAt: null },
        });
      }
      return json({});
    }) as unknown as typeof fetch;

    // ── the reporter's side ───────────────────────────────────────────────────
    let closed = 0;
    const modal = await render(
      withProviders(
        React.createElement(ReportModal, {
          open: true,
          onClose: () => {
            closed++;
          },
          target: { kind: "message", id: "m9", label: "a message from Bob" },
        })
      )
    );
    const text = () => modal.host.textContent ?? "";
    const q = (sel: string) => modal.host.querySelector(sel) as HTMLElement | null;
    const all = (sel: string) => Array.from(modal.host.querySelectorAll(sel)) as HTMLElement[];

    check(
      text().includes("About this message") && text().includes("a message from Bob"),
      "the sheet says what is being reported, so the id cannot silently belong to something else"
    );
    const radios = all('input[type="radio"]');
    check(
      radios.length === REPORT_REASONS.length,
      `the fixed reason list is the product's list, not a second copy in the UI`,
      `${radios.length} vs ${REPORT_REASONS.length}`
    );
    check(
      REPORT_REASONS.every(([, label]) => text().includes(label)),
      "…every reason the API will accept is offered, so nothing can be filed as a value the UI never showed"
    );
    /** Radios are matched by the words on screen, the way a person finds them. */
    const radioFor = (value: string) => {
      const [, label] = REPORT_REASONS.find(([v]) => v === value)!;
      const el = (Array.from(modal.host.querySelectorAll("label")) as HTMLLabelElement[]).find((l) =>
        (l.textContent ?? "").includes(label)
      );
      return el?.querySelector("input") as HTMLInputElement | undefined;
    };
    check(
      radios.every((r) => !(r as HTMLInputElement).checked),
      "no reason arrives pre-selected: a report under a category nobody read is how a queue loses its meaning"
    );
    const send = () => all("button").find((b) => (b.textContent ?? "").includes("Send report")) as HTMLButtonElement;
    check(send().disabled, "and Send is inert until one is picked");
    check(text().includes("Pick a reason"), "…with a line saying what is missing rather than a dead button");

    await act(async () => {
      radioFor("harassment")!.click();
    });
    const ta = q('textarea[aria-label="Details for the operator"]') as HTMLTextAreaElement;
    await act(async () => {
      // React tracks the value through the prototype's own setter: assigning to
      // `.value` directly is invisible to it, and the field would post as empty —
      // which would have looked like a bug in the modal rather than in the harness.
      const setter = Object.getOwnPropertyDescriptor(dom.window.HTMLTextAreaElement.prototype, "value")!.set!;
      setter.call(ta, "  he will not stop  ");
      ta.dispatchEvent(new dom.window.Event("input", { bubbles: true }));
    });
    check(!send().disabled, "picking a reason arms the button");
    await act(async () => {
      send().click();
    });
    const filing = sent.find((r) => r.url === "/api/reports" && r.method === "POST");
    check(
      !!filing &&
        filing.body?.reason === "harassment" &&
        filing.body?.targetType === "message" &&
        filing.body?.targetId === "m9",
      "the report is filed with the chosen reason and the exact target id",
      JSON.stringify(filing?.body ?? null)
    );
    check(
      !!filing && filing.body?.details === "he will not stop",
      "…and the note is trimmed but not otherwise rewritten — the operator reads what was typed"
    );
    check(closed === 1, "the sheet closes itself on success; it does not linger on a receipt", `closed=${closed}`);
    check(
      !/open count|queue depth|resolved|dismissed|actioned/i.test(text()),
      "nothing on the reporter's screen tells them where the report got to — that is information about somebody else's account"
    );

    // A report about a person reads differently, and the wording is the only thing
    // telling the reporter who will (and will not) see it.
    const person = await render(
      withProviders(
        React.createElement(ReportModal, {
          open: true,
          onClose: () => {},
          target: { kind: "user", id: "u2", label: "bob" },
        })
      )
    );
    check(
      (person.host.textContent ?? "").includes("this person") &&
        (person.host.textContent ?? "").includes("not by the account you are"),
      "reporting a person says it is about that person and that they will not be told"
    );
    person.root.unmount();

    // ── the operator's side ───────────────────────────────────────────────────
    meRole = "member";
    /** `me` gates the queue, so two chained reads have to land before asserting. */
    const settle = async () => {
      for (let i = 0; i < 6; i++) {
        await act(async () => {
          await new Promise<void>((r) => setTimeout(r, 0));
        });
      }
    };
    const notAdmin = await render(withProviders(React.createElement(ModerationSection, null)));
    await settle();
    check(
      (notAdmin.host.textContent ?? "").length === 0,
      "for a member the panel renders nothing at all — not an empty queue, not a disabled button",
      JSON.stringify(notAdmin.host.textContent ?? "")
    );
    check(
      !sent.some((r) => r.url.startsWith("/api/admin/reports")),
      "…and being a member never even asks the admin endpoint; the queue is hidden by not fetching, which is what keeps the route's own 403 honest"
    );
    notAdmin.root.unmount();

    meRole = "admin";
    const admin = await render(withProviders(React.createElement(ModerationSection, null)));
    await settle();
    const aText = () => admin.host.textContent ?? "";
    check(aText().includes("Moderation") && aText().includes("1 open"), "an operator sees the queue and its depth");
    check(aText().includes("harassment"), "…by reason, in the shape the triage list is sorted by");
    check(aText().includes("from Ada"), "…with who filed it, because a report with no reporter cannot be followed up");
    check(
      !aText().includes("he will not stop"),
      "…but the reporter's prose is not sprayed across the list: 500 characters per row is how a queue stops being scannable"
    );
    check(
      !aText().includes("you are worthless"),
      "the reported text is not in the list — it is behind opening the row, which is the logged step"
    );

    const row = admin.host.querySelector("li button") as HTMLElement;
    await act(async () => {
      row.click();
    });
    await settle();
    check(
      aText().includes("Reported message") &&
        aText().includes("you are worthless") &&
        aText().includes("he will not stop"),
      "opening the row is what pulls the bounded snapshot and the note that goes with it",
      aText().slice(0, 80)
    );
    const buttons = () =>
      Array.from(admin.host.querySelectorAll("button")) as HTMLButtonElement[];
    check(
      buttons().some((b) => b.textContent === "Dismiss") &&
        buttons().some((b) => b.textContent === "Mark actioned"),
      "the only two dispositions are the two the product can actually perform"
    );
    check(
      !buttons().some((b) => /suspend|delete|mute|block|remove account/i.test(b.textContent ?? "")),
      "…and there is no suspend button: a control that lies about an outcome is worse than no control"
    );
    const dismiss = buttons().find((b) => b.textContent === "Dismiss")!;
    await act(async () => {
      dismiss.click();
    });
    const acted = sent.find((r) => r.method === "POST" && r.url === "/api/admin/reports/r1");
    check(!!acted && acted.body?.status === "dismissed", "Dismiss sends the disposition, nothing else", JSON.stringify(acted?.body ?? null));
    check(
      !(acted?.body && "targetId" in (acted.body as Record<string, unknown>)),
      "…the route derives whose report it is from the row, so the body cannot point it at another id"
    );

    queueEmpty = true;
    meRole = "admin";
    const empty = await render(withProviders(React.createElement(ModerationSection, null)));
    await settle();
    check(
      (empty.host.textContent ?? "").includes("Nothing open"),
      "an empty queue says so instead of rendering a header with no rows"
    );
    await act(async () => {
      empty.root.unmount();
    });

    /*
     * Where these two are mounted is a decision, so it is asserted rather than
     * trusted: a report affordance that is reachable from nowhere is the same as one
     * that was never built, and the moderation panel living outside the signed-in
     * security screen would put the queue on a page anyone can bookmark.
     */
    const chatWindow = readFileSync("components/chat/ChatWindow.tsx", "utf8");
    check(
      /report\.reportMessage\(moreMessage\)/.test(chatWindow) &&
        /<ReportModal open={report\.open}/.test(chatWindow),
      "a message's menu opens the sheet, and the one hook owns the target on both sides"
    );
    const profileSheet = readFileSync("components/profile/ContactProfileModal.tsx", "utf8");
    check(
      /reportPerson|ReportModal/.test(profileSheet),
      "a person can be reported from their profile, which is where a complaint actually starts"
    );
    const security = readFileSync("components/settings/SecurityModal.tsx", "utf8");
    check(
      /<ModerationSection \/>/.test(security),
      "the queue is mounted inside the security panel exactly once"
    );

    admin.root.unmount();
    modal.root.unmount();
    g.fetch = prevFetch as typeof fetch;
  }

  // ══ 33. THREADS IN THE BUBBLE AND THE PANEL (Phase 18) ══════════════════════
  section("33. The thread chip and the thread panel (Phase 18)");

  {
    const { Bubble } = await import("../components/chat/MessageList");
    const { ThreadPanel } = await import("../components/chat/ThreadPanel");

    const mk = (over: Record<string, unknown> = {}) => ({
      id: "m1",
      chatId: "c1",
      senderId: "u1",
      content: "which date works for everyone?",
      type: "text",
      replyToId: null,
      replyTo: null,
      parentMessageId: null,
      threadReplyCount: 0,
      reactions: [],
      attachments: [],
      editedAt: null,
      deletedAt: null,
      pinnedAt: null,
      forwardedFrom: null,
      forwardedFromName: null,
      isForwarded: false,
      createdAt: "2026-09-08T10:00:00.000Z",
      senderUsername: "ann",
      senderName: "Ann",
      senderImage: null,
      timedSeconds: null,
      timedOpenedAt: null,
      pending: undefined,
      ...over,
    });
    const bubble = (over: Record<string, unknown> = {}, extra: Record<string, unknown> = {}) =>
      React.createElement(Bubble, {
        message: mk(over),
        mine: false,
        group: true,
        createdAt: "2026-09-08T10:00:00.000Z",
        editedAt: null,
        top: true,
        continuesBelow: false,
        reactActive: false,
        moreActive: false,
        onToggleReactionPicker: () => {},
        onToggleMoreMenu: () => {},
        onReact: () => {},
        onJumpToMessage: () => {},
        onRetry: () => {},
        memberUsernames: new Set(["ann", "bo"]),
        onMention: () => {},
        onHashtag: () => {},
        selectable: false,
        selected: false,
        onToggleSelect: () => {},
        ...extra,
      });

    const opened: string[] = [];
    const withChip = await render(
      withProviders(bubble({ threadReplyCount: 3 }, { onOpenThread: (id: string) => opened.push(id) }))
    );
    const chipText = withChip.host.textContent ?? "";
    check(
      chipText.includes("3 replies") && chipText.includes("View thread"),
      "a root with replies says how many there are, in the page where they are not shown"
    );
    const chip = Array.from(withChip.host.querySelectorAll("button")).find((b) =>
      (b.textContent ?? "").includes("View thread")
    ) as HTMLButtonElement | undefined;
    check(!!chip, "…as a real control, not a decoration");
    await act(async () => {
      chip!.click();
    });
    check(opened.join(",") === "m1", "…and it asks for THIS message's thread", opened.join(","));
    withChip.root.unmount();

    const singular = await render(
      withProviders(bubble({ threadReplyCount: 1 }, { onOpenThread: () => {} }))
    );
    check(
      (singular.host.textContent ?? "").includes("1 reply") &&
        !(singular.host.textContent ?? "").includes("1 replies"),
      "one reply is '1 reply', because a chat app that can't count in English cannot be trusted to count anything"
    );
    singular.root.unmount();

    const none = await render(withProviders(bubble({})));
    check(
      !(none.host.textContent ?? "").includes("View thread"),
      "no replies means no chip — an empty thread you can open is an invitation to a dead end"
    );
    none.root.unmount();

    const replyRow = await render(
      withProviders(bubble({ parentMessageId: "m1", threadReplyCount: 0, content: "friday" }))
    );
    check(
      (replyRow.host.textContent ?? "").includes("friday") &&
        !(replyRow.host.textContent ?? "").includes("View thread"),
      "a reply inside a thread offers no thread of its own — threads are one level deep, and the bubble says so by being quiet"
    );
    replyRow.root.unmount();

    const noActions = await render(withProviders(bubble({}, { showActions: false })));
    check(
      !noActions.host.querySelector("[data-more-trigger], [data-react-trigger]"),
      "showActions=false removes the id-anchored trigger buttons entirely (the panel needs this: two copies of one id cannot share a popover anchor)"
    );
    noActions.root.unmount();

    // ── the panel ──────────────────────────────────────────────────────────────
    const prevFetch = g.fetch as unknown;
    const urls: string[] = [];
    const rootRow = mk({ id: "root1" });
    const r1 = mk({
      id: "rep1",
      senderId: "u2",
      senderName: "Bo",
      senderUsername: "bo",
      parentMessageId: "root1",
      content: "friday",
      createdAt: "2026-09-08T10:01:00.000Z",
    });
    const r2 = mk({
      id: "rep2",
      content: "friday works, saturday not",
      parentMessageId: "root1",
      createdAt: "2026-09-08T10:02:00.000Z",
      replyToId: "rep1",
      replyTo: { id: "rep1", senderName: "Bo", senderUsername: "bo", content: "friday", deletedAt: null },
    });
    const older = mk({
      id: "rep0",
      senderId: "u2",
      senderName: "Bo",
      senderUsername: "bo",
      parentMessageId: "root1",
      content: "thursday?",
      createdAt: "2026-09-08T09:59:00.000Z",
    });
    g.fetch = (async (input: RequestInfo | URL) => {
      const url = typeof input === "string" ? input : input.toString();
      urls.push(url);
      const json = (data: unknown) =>
        new Response(JSON.stringify(data), {
          status: 200,
          headers: { "Content-Type": "application/json" },
        });
      if (url.startsWith("/api/messages/thread")) {
        if (url.includes("before=")) {
          return json({ root: rootRow, replies: [older], total: 5 });
        }
        return json({ root: rootRow, replies: [r1, r2], total: 5 });
      }
      return json([]);
    }) as unknown as typeof fetch;

    const sent: Array<{ content: string; replyToId: string | null }> = [];
    const reacted: string[] = [];
    const openedInChat: string[] = [];
    const deleted: string[] = [];
    const panel = await render(
      withProviders(
        React.createElement(ThreadPanel, {
          chatId: "c1",
          rootId: "root1",
          focusMessageId: null,
          currentUserId: "u1",
          memberUsernames: new Set(["ann", "bo"]),
          group: true,
          onClose: () => {},
          onSend: (content: string, replyToId: string | null) => sent.push({ content, replyToId }),
          onReact: (id: string, emoji: string) => reacted.push(`${id}:${emoji}`),
          onOpenInChat: (id: string) => openedInChat.push(id),
          onRequestDelete: (message: MessageRow) => {
            deleted.push(message.id);
          },
        })
      )
    );
    const settle = async () => {
      for (let i = 0; i < 6; i++) {
        await act(async () => {
          await new Promise<void>((r) => setTimeout(r, 0));
        });
      }
    };
    await settle();
    const ptext = () => panel.host.textContent ?? "";
    const pbuttons = () => Array.from(panel.host.querySelectorAll("button")) as HTMLButtonElement[];

    check(
      urls.some((u) => u.startsWith("/api/messages/thread?rootId=root1")),
      "opening a thread asks the thread endpoint for the root, not the whole chat",
      urls[0]
    );
    check(ptext().includes("5 replies"), "the header states the size of the thread");
    check(ptext().includes("which date works"), "…and the root is on screen, above everything");
    check(
      ptext().includes("Thread started by Ann"),
      "…labelled as the thing it is, so a reader never mistakes it for another reply"
    );
    check(
      ptext().includes("friday") && ptext().includes("friday works, saturday not"),
      "…and the replies, with their own text"
    );
    check(ptext().includes("3 earlier"), "and the count of what is NOT loaded, since 5 ≠ 2")
    ;
    const earlier = pbuttons().find((b) => (b.textContent ?? "").includes("earlier"))!;
    await act(async () => {
      earlier.click();
    });
    await settle();
    check(
      urls.some((u) => u.includes("before=") && u.includes("beforeId=rep1")),
      "loading earlier replies pages by cursor inside the thread",
      urls[urls.length - 1]
    );
    check(ptext().includes("thursday?"), "…and the older reply appears above the newer ones");

    // Quoting a reply. The rows are the panel's own wrappers, and the quote is taken
    // from a specific one: the root is quotable too, and clicking "the first button
    // that matches" would have asserted the root's row while reading it as a reply's.
    const rowsAt = () =>
      Array.from(panel.host.querySelectorAll("[data-thread-row]")) as HTMLElement[];
    const rowButtons = (row: HTMLElement) =>
      Array.from(row.querySelectorAll("button")) as HTMLButtonElement[];
    check(rowsAt().length === 4, "the root, the earlier page and the two newest replies are four distinct rows", `rows=${rowsAt().length}`);
    const lastRow = () => rowsAt()[rowsAt().length - 1]!;
    const quote = rowButtons(lastRow()).find((b) =>
      (b.getAttribute("aria-label") ?? "").includes("Reply to this")
    )!;
    await act(async () => {
      quote.click();
    });
    check(ptext().includes("Replying to"), "quoting a reply says who is being quoted, inside the panel");

    const ta = panel.host.querySelector("textarea") as HTMLTextAreaElement;
    await act(async () => {
      const setter = Object.getOwnPropertyDescriptor(dom.window.HTMLTextAreaElement.prototype, "value")!.set!;
      setter.call(ta, "friday then");
      ta.dispatchEvent(new dom.window.Event("input", { bubbles: true }));
    });
    const sendBtn = pbuttons().find((b) => b.textContent === "Send")!;
    await act(async () => {
      sendBtn.click();
    });
    check(
      sent.length === 1 && sent[0].content === "friday then" && sent[0].replyToId === "rep2",
      "the panel sends with the quote it is holding, and nothing else",
      JSON.stringify(sent[0] ?? null)
    );
    check(
      (panel.host.querySelector("textarea") as HTMLTextAreaElement).value === "",
      "…and the composer is empty afterwards, because a leftover draft sends twice"
    );

    const reactBtn = rowButtons(lastRow()).find((b) => (b.getAttribute("aria-label") ?? "") === "React 👍")!;
    await act(async () => {
      reactBtn.click();
    });
    check(
      reacted.join(",") === "rep2:👍",
      "a quick reaction on a reply is one mutation from the panel — no popover to anchor, no chat to leave, and it names the row that was clicked",
      reacted.join(",")
    );

    const openInChat = pbuttons().find((b) => b.textContent?.trim() === "Open in chat")!;
    await act(async () => {
      openInChat.click();
    });
    check(
      openedInChat.includes("root1"),
      "and the way out to the full message menu is explicit, not hidden behind a long press"
    );

    // The delete affordance only exists where it is allowed.
    const mine = pbuttons().filter((b) => (b.getAttribute("aria-label") ?? "") === "Delete this message");
    check(mine.length === 2, "your own replies offer delete; Bo's do not", `count=${mine.length}`);
    await act(async () => {
      mine[0].click();
    });
    check(deleted.length === 1, "…and it goes through the chat's own delete path (with its undo toast)", deleted.join(","));

    panel.root.unmount();
    g.fetch = prevFetch as typeof fetch;

    /*
     * Wiring that cannot be observed in a single component's render: where the line
     * asks for root-only pages, and that a reply's optimistic row, its failure state
     * and its retry all follow the thread link. Those are cache-routing rules, and the
     * bug they prevent — a reply visible only to its author — is invisible in any one
     * component's DOM.
     */
    const queries = readFileSync(new URL("../lib/chat-queries.ts", import.meta.url), "utf8");
    const lineCalls = queries.match(/\/api\/messages\?chatId=\$\{encodeURIComponent\(chatId\)\}(&amp;)?/g) ?? [];
    check(
      lineCalls.length >= 1 && (queries.match(/&rootOnly=1/g) ?? []).length >= 2,
      "both chat-line reads — the page and the older-page walk — ask for root-only",
      `urls=${lineCalls.length} rootOnly=${(queries.match(/&rootOnly=1/g) ?? []).length}`
    );
    check(
      /mutateSendPage\(queryClient, chatId, draft\.parentMessageId/.test(queries) &&
        /const parent =\s*\n?\s*message\.parentMessageId/.test(queries),
      "the optimistic row and the delivered row are both routed by the thread link, not by guesswork"
    );
    check(
      /if \(!page\) return;/.test(queries),
      "…and a closed panel is left alone rather than given a cache entry that looks complete"
    );

    const realtime = readFileSync(new URL("../lib/realtime-client.ts", import.meta.url), "utf8");
    check(
      /if \(incoming\.parentMessageId\) \{[\s\S]*?\} else \{\s*queryClient\.setQueryData<MessageRow\[\]>\(\["messages", frame\.chatId\]/.test(
        realtime
      ),
      "a threaded reply is merged into its thread page and NOT into the line — otherwise the sender sees a bubble nobody else will"
    );

    const windowSrc = readFileSync(
      new URL("../components/chat/ChatWindow.tsx", import.meta.url),
      "utf8"
    );
    check(
      /parentMessageId: message\.parentMessageId/.test(windowSrc),
      "retrying a failed thread reply keeps it in the thread instead of re-sending it to the line"
    );
    check(
      /useThreadNav\(\{/.test(windowSrc) && /onOpenThread=\{openThread\}/.test(windowSrc),
      "the line, the chip and the jump share one thread-state owner"
    );
  }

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

    // ── the gate, on real timers: 40 ms is long enough to observe and short
    //    enough that the suite does not wait on a human-scale window ──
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
    const probe = await render(React.createElement(Probe, { ms: 40 }));
    const tap = async (sel: string) => {
      await act(async () => {
        (probe.host.querySelector(sel) as HTMLButtonElement).click();
      });
    };
    const held = () => probe.host.querySelector("[data-held]")?.textContent ?? "";
    const settle = (ms = 140) => act(async () => { await new Promise((r) => setTimeout(r, ms)); });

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
      /const mutate = useCallback\(\s*\(input: SendMessageInput, options\?: HeldSend\["options"\]\) => arm\(\{ input, options \}\)/.test(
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
    const panel = readFileSync("components/chat/ThreadPanel.tsx", "utf8");
    check(
      panel.includes("<UndoSendBar pending={undo ?? null}") && panel.includes("border-t border-line px-3 py-2.5"),
      "the thread panel shows the strip too, in its own footer",
      "the chat's copy is behind the modal, and a reply waiting in silence cannot be undone"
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

  // ══ RESULT ═══════════════════════════════════════════════════════════════════
  console.log(
    failures === 0
      ? `\n── ✅ ALL ${checks} UI CHECKS PASSED ──\n`
      : `\n── ❌ ${failures} OF ${checks} UI CHECKS FAILED ──\n`
  );
    process.exit(failures === 0 ? 0 : 1);

}

void main();
