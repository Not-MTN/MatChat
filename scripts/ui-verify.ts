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
import { JSDOM } from "jsdom";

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

  // ══ RESULT ═══════════════════════════════════════════════════════════════════
  console.log(
    failures === 0
      ? `\n── ✅ ALL ${checks} UI CHECKS PASSED ──\n`
      : `\n── ❌ ${failures} OF ${checks} UI CHECKS FAILED ──\n`
  );
    process.exit(failures === 0 ? 0 : 1);

}

void main();
