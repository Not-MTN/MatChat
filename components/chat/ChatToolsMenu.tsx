"use client";

import React, { useCallback, useEffect, useRef, useState } from "react";
import type { ChatSummary } from "@/lib/chat-format";
import { useT } from "@/lib/i18n";
import { openChatTool, useGroupEvents, useGroupTopics, type ChatToolId } from "@/lib/chat-tools";
import { Popover, type RectLike } from "./Popover";
import {
  ArcadePadIcon,
  CalendarEventIcon,
  ChecklistSquareIcon,
  PaletteBoardIcon,
  ShieldModIcon,
  TrophyCupIcon,
} from "@/components/ui/AppIcons";

/**
 * One header button for everything a chat can do besides talk.
 *
 * It replaces two permanent bars that used to sit between the header and the
 * messages — the collab pills (Checklists · Whiteboard · Brackets · Party
 * Arcade · 1v1 Games) and the right-hand end of the topics row (Events · Mod).
 * Those were always on screen, each in its own accent colour, competing with
 * the conversation for the top of every chat. A menu keeps every one of them
 * one click away and gives the vertical space back.
 *
 * The menu only *asks* for a tool (lib/chat-tools.ts); the dialogs stay with
 * the components that own them.
 */

type Item = {
  key: string;
  label: string;
  hint?: string;
  icon: React.ReactNode;
  onSelect: () => void;
  /** Extra classes on the row (used to hide the phone-only entry on desktop). */
  className?: string;
};

type Group = { key: string; title: string; items: Item[]; className?: string };

/** Chat kinds that have tools at all — the same set the old bars covered. */
export function chatHasTools(chat: ChatSummary | null | undefined): chat is ChatSummary {
  return !!chat && chat.type !== "secret" && chat.type !== "channel";
}

export function ChatToolsMenu({ chat }: { chat: ChatSummary }) {
  const t = useT();
  const [open, setOpen] = useState(false);
  const [anchor, setAnchor] = useState<RectLike | null>(null);
  const buttonRef = useRef<HTMLButtonElement>(null);
  const menuRef = useRef<HTMLDivElement>(null);

  const isGroup = chat.type === "group";
  const isDirect = chat.type === "direct";
  const chatId = chat.id;

  // Same cache entries the topics row reads; nothing is fetched twice.
  const topicsQ = useGroupTopics(chatId, isGroup);
  const eventsQ = useGroupEvents(chatId, isGroup);
  const canManage = isGroup && Boolean(topicsQ.data?.canManage);
  const eventCount = isGroup ? (eventsQ.data?.events.length ?? 0) : 0;

  const close = useCallback(() => setOpen(false), []);

  const toggle = () => {
    if (open) {
      setOpen(false);
      return;
    }
    const rect = buttonRef.current?.getBoundingClientRect();
    if (!rect) return;
    setAnchor({
      top: rect.top,
      left: rect.left,
      right: rect.right,
      bottom: rect.bottom,
      width: rect.width,
      height: rect.height,
    });
    setOpen(true);
  };

  // Focus the first entry on open so the menu is usable from the keyboard.
  useEffect(() => {
    if (!open) return;
    const raf = requestAnimationFrame(() => {
      menuRef.current?.querySelector<HTMLElement>('[role="menuitem"]')?.focus();
    });
    return () => cancelAnimationFrame(raf);
  }, [open]);

  const tool = (id: ChatToolId) => () => openChatTool(chatId, id);

  const groups: Group[] = [
    {
      key: "together",
      title: t("Together"),
      items: [
        {
          key: "checklists",
          label: t("Checklists"),
          hint: t("Shared to-do lists"),
          icon: <ChecklistSquareIcon size={16} />,
          onSelect: tool("checklists"),
        },
        {
          key: "whiteboard",
          label: t("Whiteboard"),
          hint: t("Draw together"),
          icon: <PaletteBoardIcon size={16} />,
          onSelect: tool("whiteboard"),
        },
      ],
    },
    {
      key: "play",
      title: t("Games"),
      items: [
        ...(isDirect
          ? [
              {
                key: "duel",
                label: t("1v1 Games"),
                hint: t("Challenge to a match"),
                icon: <ArcadePadIcon size={16} />,
                onSelect: () => {
                  window.dispatchEvent(
                    new window.CustomEvent("matchat:open-start-game", { detail: { chatId } })
                  );
                },
              },
            ]
          : []),
        {
          key: "party",
          label: t("Party Arcade"),
          hint: t("Quick party games"),
          icon: <ArcadePadIcon size={16} />,
          onSelect: tool("party"),
        },
        {
          key: "brackets",
          label: t("Brackets"),
          hint: t("Run a tournament"),
          icon: <TrophyCupIcon size={16} />,
          onSelect: tool("brackets"),
        },
      ],
    },
    ...(isGroup
      ? [
          {
            key: "group",
            title: t("Group"),
            items: [
              {
                key: "events",
                label: eventCount > 0 ? `${t("Events")} (${eventCount})` : t("Events"),
                hint: t("Scheduled hangouts"),
                icon: <CalendarEventIcon size={16} />,
                onSelect: tool("events"),
              },
              ...(canManage
                ? [
                    {
                      key: "topics",
                      label: t("Topics"),
                      hint: t("Split the chat into channels"),
                      icon: <HashGlyph />,
                      onSelect: tool("new-topic"),
                    },
                    {
                      key: "moderation",
                      label: t("Group moderation"),
                      hint: t("Slowmode & AutoMod"),
                      icon: <ShieldModIcon size={16} />,
                      onSelect: tool("moderation"),
                    },
                  ]
                : []),
            ],
          },
        ]
      : []),
    /*
     * Phones only: the header hides its palette button below `sm` to leave the
     * title some room, so the theme is reachable here instead.
     */
    {
      key: "appearance",
      title: t("Appearance"),
      className: "sm:hidden",
      items: [
        {
          key: "theme",
          label: t("Chat theme"),
          icon: <PaletteBoardIcon size={16} />,
          onSelect: () => {
            window.dispatchEvent(
              new window.CustomEvent("matchat:open-chat-theme", { detail: { chatId } })
            );
          },
        },
      ],
    },
  ];

  const onMenuKeyDown = (e: React.KeyboardEvent<HTMLDivElement>) => {
    if (e.key === "Escape") {
      e.preventDefault();
      e.stopPropagation();
      close();
      buttonRef.current?.focus();
      return;
    }
    if (e.key !== "ArrowDown" && e.key !== "ArrowUp" && e.key !== "Home" && e.key !== "End") return;
    const items = Array.from(
      menuRef.current?.querySelectorAll<HTMLElement>('[role="menuitem"]') ?? []
    ).filter((el) => el.offsetParent !== null || el === document.activeElement);
    if (items.length === 0) return;
    e.preventDefault();
    const at = items.indexOf(document.activeElement as HTMLElement);
    const next =
      e.key === "Home"
        ? 0
        : e.key === "End"
          ? items.length - 1
          : e.key === "ArrowDown"
            ? (at + 1) % items.length
            : (at - 1 + items.length) % items.length;
    items[next]?.focus();
  };

  return (
    <>
      <button
        ref={buttonRef}
        type="button"
        onClick={toggle}
        aria-label={t("Chat tools")}
        title={t("Chat tools")}
        aria-haspopup="menu"
        aria-expanded={open}
        data-chat-tools-button=""
        className={`relative flex h-11 w-11 shrink-0 items-center justify-center rounded-xl transition-colors hover:bg-hover-2 hover:text-ink hover:shadow-sm active:scale-95 ${
          open ? "bg-accent/15 text-accent" : "text-mist"
        }`}
      >
        <ToolsGlyph />
        {eventCount > 0 && (
          <span
            aria-hidden="true"
            className="absolute end-2 top-2 h-2 w-2 rounded-full bg-accent ring-2 ring-panel"
          />
        )}
      </button>

      <Popover
        open={open}
        anchor={anchor}
        onClose={close}
        alignX="end"
        preferY="below"
        gap={6}
        width={248}
        triggerRef={buttonRef}
      >
        <div
          ref={menuRef}
          role="menu"
          aria-label={t("Chat tools")}
          data-chat-tools-menu=""
          onKeyDown={onMenuKeyDown}
          className="max-h-[min(70dvh,520px)] overflow-y-auto rounded-2xl border border-line bg-pop py-1.5 shadow-pop"
        >
          {groups.map((group, gi) => (
            <div
              key={group.key}
              role="group"
              aria-label={group.title}
              className={`${gi > 0 ? "mt-1 border-t border-line/60 pt-1" : ""} ${group.className ?? ""}`}
            >
              <div className="px-3.5 pb-0.5 pt-1.5 text-[10px] font-bold uppercase tracking-wider text-fog">
                {group.title}
              </div>
              {group.items.map((item) => (
                <button
                  key={item.key}
                  type="button"
                  role="menuitem"
                  data-chat-tool={item.key}
                  onClick={() => {
                    close();
                    item.onSelect();
                  }}
                  className={`flex w-full items-center gap-3 px-3.5 py-2 text-start outline-none transition-colors hover:bg-hover focus-visible:bg-hover ${item.className ?? ""}`}
                >
                  <span className="flex h-8 w-8 shrink-0 items-center justify-center rounded-lg bg-inset/70 text-mist">
                    {item.icon}
                  </span>
                  <span className="min-w-0 flex-1">
                    <span className="block truncate text-[13px] font-semibold leading-tight text-ink">
                      {item.label}
                    </span>
                    {item.hint && (
                      <span className="block truncate text-[11px] leading-tight text-fog">
                        {item.hint}
                      </span>
                    )}
                  </span>
                </button>
              ))}
            </div>
          ))}
        </div>
      </Popover>
    </>
  );
}

/** Four tiles, one lifted: "more things live here". */
function ToolsGlyph() {
  return (
    <svg width="19" height="19" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <rect x="3.5" y="3.5" width="7" height="7" rx="1.8" />
      <rect x="13.5" y="13.5" width="7" height="7" rx="1.8" />
      <rect x="3.5" y="13.5" width="7" height="7" rx="1.8" />
      <path d="M17 4v6M14 7h6" />
    </svg>
  );
}

function HashGlyph() {
  return (
    <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <path d="M5 9h14M5 15h14M10 4 8 20M16 4l-2 16" />
    </svg>
  );
}
