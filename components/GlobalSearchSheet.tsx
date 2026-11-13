"use client";
import { Trans, useT } from "@/lib/i18n";
import { useDeferredValue, useEffect, useMemo, useRef, useState } from "react";
import { Sheet } from "@/components/ui/Sheet";
import { Avatar } from "@/components/ui/Avatar";
import { useProfileCard } from "@/components/profile/ProfileCardProvider";
import {
  useChats,
  useCreateChat,
  useDebouncedValue,
  useSearchMessages,
  useSearchFiles,
  useSearchUsers,
} from "@/lib/chat-queries";
import { chatTitle, userLabel } from "@/lib/chat-format";
import { MIN_SEARCH_QUERY, SEARCH_DEBOUNCE_MS } from "@/lib/constants";
import { countUsage } from "@/lib/usage-stats";

/**
 * ⌘⇧F — search everything, from one box.
 *
 * ── WHY THIS IS NOT THE PALETTE ─────────────────────────────────────────────
 * ⌘K jumps to things that have a name and an id: a chat, a section, a setting.
 * This searches *content* — message text, people you are not in a chat with
 * yet — and content is a server query with filters, latency and no cache. They
 * look similar and behave nothing alike, so folding one into the other would
 * make ⌘K occasionally slow and this occasionally wrong.
 *
 * ── WHY TABS AND NOT ONE MIXED LIST ─────────────────────────────────────────
 * A single list mixing "a chat called Paris", "a message mentioning Paris" and
 * "a person called Paris" makes the ranking the whole product. Tabs make the
 * answer unambiguous, and the count next to each tab is the ranking explanation
 * for free. "All" is the default because most people do not know which one they
 * want until they see it.
 *
 * ── WHY CHATS ARE FILTERED IN MEMORY ────────────────────────────────────────
 * The chat list is already in the query cache and is small (it is one screen of
 * rows). A request per keystroke for a list the browser holds would be the most
 * expensive way to answer the cheapest question.
 */

type Tab = "all" | "chats" | "messages" | "people" | "files";

const TABS: { id: Tab; label: string }[] = [
  { id: "all", label: "All" },
  { id: "chats", label: "Chats" },
  { id: "messages", label: "Messages" },
  { id: "people", label: "People" },
  { id: "files", label: "Files" },
];

export function GlobalSearchSheet({
  open,
  onClose,
  onOpenChat,
}: {
  open: boolean;
  onClose: () => void;
  /** Opens a conversation; `messageId` scrolls to the hit inside it. */
  onOpenChat: (chatId: string, messageId?: string) => void;
}) {
  if (!open) return null;
  return <SearchBody onClose={onClose} onOpenChat={onOpenChat} />;
}

function SearchBody({
  onClose,
  onOpenChat,
}: {
  onClose: () => void;
  onOpenChat: (chatId: string, messageId?: string) => void;
}) {
  const t = useT();
  const [term, setTerm] = useState("");
  const [tab, setTab] = useState<Tab>("all");
  const chats = useChats();
  const createChat = useCreateChat();

  // One debounce in front of the raw term: the hooks below debounce again, and
  // the in-memory chat filter must not lag a frame behind the rest of the list.
  const settled = useDebouncedValue(term.trim(), SEARCH_DEBOUNCE_MS);
  const messages = useSearchMessages(settled);
  const files = useSearchFiles(settled, tab === "files");
  const people = useSearchUsers(settled);

  /*
   * 5.10 — count a search once per settled term, not once per keystroke: the
   * question the counter answers is "do people use search", and a debounced term
   * is the closest thing to one search. Keyed on the string so re-rendering the
   * same result set does not inflate it.
   */
  const countedTerm = useRef<string>("");
  useEffect(() => {
    if (!settled || settled.length < MIN_SEARCH_QUERY) return;
    if (countedTerm.current === settled) return;
    countedTerm.current = settled;
    countUsage("search.run");
  }, [settled]);

  /*
   * The chat filter runs against a deferred copy of the settled term: it is a
   * pure in-memory filter over a cached list, and letting React drop an
   * intermediate value keeps the field ahead of the list while it catches up.
   */
  const deferredSettled = useDeferredValue(settled);
  const chatHits = useMemo(() => {
    const q = deferredSettled.toLowerCase();
    if (!q) return [];
    return (chats.data ?? [])
      .filter((c) => chatTitle(c).toLowerCase().includes(q) || c.peer?.username.toLowerCase().includes(q))
      .slice(0, 8);
  }, [chats.data, deferredSettled]);

  const messageHits = messages.data ?? [];
  const peopleHits = people.data ?? [];
  const fileHits = files.data ?? [];
  const longEnough = settled.length >= MIN_SEARCH_QUERY;
  const searching = longEnough && (tab === "files" ? files.isFetching : messages.isFetching || people.isFetching);

  const { openPopout } = useProfileCard();
  const openChat = (chatId: string, messageId?: string) => {
    onClose();
    // After the sheet unmounts, so closing does not steal the focus the jump
    // is about to move into the thread.
    window.setTimeout(() => onOpenChat(chatId, messageId), 0);
  };

  const counts: Record<Tab, number> = {
    all: chatHits.length + messageHits.length + peopleHits.length,
    chats: chatHits.length,
    messages: messageHits.length,
    people: peopleHits.length,
    files: fileHits.length,
  };

  const show = (which: Exclude<Tab, "all">) => tab === "all" || tab === which;

  return (
    <Sheet open onClose={onClose} label={t("Search")} maxWidth="lg" handle={false}>
      {/* The field is the first thing in the sheet, so the sheet's own header
          is replaced by the input itself — one fewer row of chrome. */}
      <div className="flex items-center gap-2 border-b border-line px-3 pt-[max(0.75rem,env(safe-area-inset-top))] pb-2">
        <svg
          width="16"
          height="16"
          viewBox="0 0 24 24"
          fill="none"
          stroke="currentColor"
          strokeWidth="2"
          strokeLinecap="round"
          className="shrink-0 text-fog"
          aria-hidden="true"
        >
          <circle cx="11" cy="11" r="7" />
          <path d="m20 20-3.5-3.5" />
        </svg>
        <input
          autoFocus
          value={term}
          onChange={(e) => setTerm(e.target.value)}
          onKeyDown={(e) => {
            if (e.key !== "Enter") return;
            if (tab === "files" && fileHits[0]) openChat(fileHits[0].chatId, fileHits[0].id);
            else if ((tab === "all" || tab === "chats") && chatHits[0]) openChat(chatHits[0].id);
          }}
          placeholder={t("Search messages, chats and people")}
          aria-label={t("Search messages, chats and people")}
          className="h-9 min-w-0 flex-1 bg-transparent text-[14px] text-ink placeholder:text-fog focus:outline-none"
        />
        {searching ? (
          <span className="h-3.5 w-3.5 shrink-0 animate-spin rounded-full border-2 border-line border-t-accent" aria-hidden="true" />
        ) : null}
        <button
          type="button"
          onClick={onClose}
          className="-me-1 flex h-9 shrink-0 items-center rounded-full px-2 text-[12px] font-semibold text-mist transition-colors hover:bg-hover-2 hover:text-ink"
        >
          <Trans text="Close" />
        </button>
      </div>

      {/* Tabs, with counts — the counts are what makes "All" readable. */}
      <div className="flex items-center gap-1 overflow-x-auto border-b border-line px-2 py-1.5" role="tablist">
        {TABS.map((item) => {
          const active = tab === item.id;
          return (
            <button
              key={item.id}
              type="button"
              role="tab"
              aria-selected={active}
              onClick={() => setTab(item.id)}
              className={`shrink-0 rounded-full px-2.5 py-1 text-[11px] font-bold transition ${
                active ? "bg-accent/15 text-accent" : "text-mist hover:bg-hover-2 hover:text-ink"
              }`}
            >
              {item.label}
              {longEnough && !searching && counts[item.id] > 0 ? (
                <span className="ms-1 font-medium opacity-70">{counts[item.id]}</span>
              ) : null}
            </button>
          );
        })}
      </div>

      <div className="max-h-[min(60vh,520px)] overflow-y-auto px-2 py-2">
        {!longEnough ? (
          <p className="px-3 py-8 text-center text-[13px] text-fog">
            <Trans text={`Type at least ${MIN_SEARCH_QUERY} characters.`} />
          </p>
        ) : tab === "files" && files.isError ? (
          <div role="alert" className="px-3 py-8 text-center text-[13px] text-danger"><p>Could not search files.</p><button type="button" className="min-h-11 font-semibold underline" onClick={() => void files.refetch()}>Try again</button></div>
        ) : (tab === "files" ? counts.files === 0 : counts.all === 0) && !searching ? (
          <p className="px-3 py-8 text-center text-[13px] text-fog">
            <Trans text="Nothing found." />
          </p>
        ) : (
          <>
            {show("chats") && chatHits.length > 0 ? (
              <Group title="Chats">
                {chatHits.map((c) => (
                  <ResultRow
                    key={c.id}
                    onClick={() => openChat(c.id)}
                    leading={<Avatar label={chatTitle(c)} src={c.peer?.image} size={34} />}
                    title={chatTitle(c)}
                  />
                ))}
              </Group>
            ) : null}

            {show("messages") && messageHits.length > 0 ? (
              <Group title="Messages">
                {messageHits.slice(0, 20).map((hit) => (
                  <ResultRow
                    key={hit.id}
                    onClick={() => openChat(hit.chatId, hit.id)}
                    leading={<Avatar label={hit.senderName ?? "?"} src={null} size={34} />}
                    title={hit.senderName ?? hit.senderUsername ?? "Someone"}
                    subtitle={hit.content}
                    meta={hit.chatName ?? undefined}
                    onProfile={
                      hit.senderId
                        ? (anchor) => openPopout(hit.senderId, anchor)
                        : undefined
                    }
                    profileLabel="Open profile"
                  />
                ))}
              </Group>
            ) : null}

            {show("people") && peopleHits.length > 0 ? (
              <Group title="People">
                {peopleHits.slice(0, 12).map((u) => (
                  <ResultRow
                    key={u.id}
                    // A person has no chat id yet, so opening one is the same
                    // "create if missing" request the contacts tab uses.
                    onClick={() =>
                      createChat.mutate(u.id, {
                        onSuccess: (chat) => openChat(chat.id),
                      })
                    }
                    leading={<Avatar label={userLabel(u)} src={u.image} size={34} />}
                    title={userLabel(u)}
                    subtitle={`@${u.username}`}
                    onProfile={(anchor) => openPopout(u.id, anchor)}
                    profileLabel="Open profile"
                  />
                ))}
              </Group>
            ) : null}

            {tab === "files" && fileHits.length > 0 ? (
              <Group title="Files">
                {fileHits.map((hit) => <ResultRow key={hit.id} onClick={() => openChat(hit.chatId, hit.id)} leading={<span aria-hidden="true" className="flex h-9 w-9 items-center justify-center rounded-lg bg-accent/15">📄</span>} title={hit.filename ?? "File"} subtitle={hit.senderName ?? hit.senderUsername ?? "Someone"} meta={hit.chatName ?? undefined} />)}
              </Group>
            ) : null}

            {show("messages") && messageHits.length === 0 && !searching ? (
              <p className="px-3 py-3 text-center text-[12px] text-fog">
                <Trans text="No messages match — the search covers text in chats you are in." />
              </p>
            ) : null}
          </>
        )}
      </div>
    </Sheet>
  );
}

function Group({ title, children }: { title: string; children: React.ReactNode }) {
  return (
    <section className="mb-1">
      <h3 className="px-2 pb-1 pt-2 text-[10px] font-bold uppercase tracking-wider text-fog">{title}</h3>
      {children}
    </section>
  );
}

function ResultRow({
  onClick,
  leading,
  title,
  subtitle,
  meta,
  onProfile,
  profileLabel,
}: {
  onClick: () => void;
  leading: React.ReactNode;
  title: string;
  subtitle?: string;
  meta?: string;
  /**
   * Open this person's card (4.34). Absent for chat results, where the face is
   * the conversation's, not a person's.
   */
  onProfile?: (anchor: HTMLElement) => void;
  profileLabel?: string;
}) {
  const body = (
    <button
      type="button"
      onClick={onClick}
      className="flex min-w-0 flex-1 items-center gap-2.5 py-2 pe-2 text-start focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent/40"
    >
      {onProfile ? null : <span className="shrink-0">{leading}</span>}
      <span className="min-w-0 flex-1">
        <span className="block truncate text-[13px] font-medium text-ink">{title}</span>
        {subtitle ? <span className="block truncate text-[12px] text-fog">{subtitle}</span> : null}
      </span>
      {meta ? <span className="max-w-[35%] shrink-0 truncate text-[11px] text-fog">{meta}</span> : null}
    </button>
  );

  if (!onProfile) return <div className="flex w-full items-center ps-2">{body}</div>;

  /*
   * Two targets, side by side: the face opens the person, the rest opens the
   * result. They cannot be nested — a button inside a button is invalid HTML
   * and a single tap cannot mean both things.
   */
  return (
    <div className="flex w-full items-center gap-0.5 rounded-[var(--radius-sm)] ps-2 transition-colors hover:bg-hover-2">
      <button
        type="button"
        onClick={(e) => onProfile(e.currentTarget)}
        aria-label={profileLabel}
        className="shrink-0 rounded-full focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent/50"
      >
        {leading}
      </button>
      {body}
    </div>
  );
}

/**
 * Owns the shortcut and the state. Mounted once by the shell, next to the
 * palette — ⌘K finds names, ⌘⇧F finds words.
 */
export function GlobalSearchHost({
  onOpenChat,
}: {
  onOpenChat: (chatId: string, messageId?: string) => void;
}) {
  const [open, setOpen] = useState(false);
  useEffect(() => {
    const onOpen = () => setOpen(true);
    const onKey = (e: KeyboardEvent) => {
      // Shift+mod+F: ordinary mod+F is the in-thread box, which is the thing
      // people press while reading a conversation.
      if (!(e.metaKey || e.ctrlKey) || !e.shiftKey || e.key.toLowerCase() !== "f") return;
      e.preventDefault();
      setOpen(true);
    };
    window.addEventListener("matchat:open-search", onOpen);
    window.addEventListener("keydown", onKey);
    return () => {
      window.removeEventListener("matchat:open-search", onOpen);
      window.removeEventListener("keydown", onKey);
    };
  }, []);
  return <GlobalSearchSheet open={open} onClose={() => setOpen(false)} onOpenChat={onOpenChat} />;
}
