"use client";
import React from "react";
import { Popover } from "@/components/ui/Popover";

export interface MessageAction {
  id: string;
  label: string;
  icon: React.ReactNode;
  onSelect: () => void;
  danger?: boolean;
}

/**
 * The per-message context menu (reply, copy, edit, delete).
 *
 * Uses the same Popover as the reaction bar, so it inherits the flip/clamp
 * behaviour and can never be clipped by the thread — the menu on the very first
 * or last message of a conversation is exactly where a naive implementation
 * goes off screen.
 */
export function MessageMenu({
  open,
  anchorRef,
  onClose,
  actions,
  align = "start",
}: {
  open: boolean;
  anchorRef: React.RefObject<HTMLElement | null>;
  onClose: () => void;
  actions: MessageAction[];
  align?: "center" | "start" | "end";
}) {
  return (
    <Popover
      open={open}
      anchorRef={anchorRef}
      onClose={onClose}
      prefer="bottom"
      align={align}
      gap={6}
      label="Message actions"
    >
      <div className="msg-menu" role="menu">
        {actions.map((action) => (
          <button
            key={action.id}
            type="button"
            role="menuitem"
            onClick={() => {
              action.onSelect();
              onClose();
            }}
            className={`msg-menu-item ${action.danger ? "is-danger" : ""}`}
          >
            <span className="msg-menu-icon">{action.icon}</span>
            {action.label}
          </button>
        ))}
      </div>
    </Popover>
  );
}

export function ReplyIcon() {
  return (
    <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden>
      <path d="M9 17 4 12l5-5" />
      <path d="M20 18v-2a4 4 0 0 0-4-4H4" />
    </svg>
  );
}
export function CopyIcon() {
  return (
    <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.9" strokeLinecap="round" strokeLinejoin="round" aria-hidden>
      <rect x="9" y="9" width="12" height="12" rx="2.5" />
      <path d="M5 15V5a2 2 0 0 1 2-2h10" />
    </svg>
  );
}
export function PencilIcon() {
  return (
    <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.9" strokeLinecap="round" strokeLinejoin="round" aria-hidden>
      <path d="M12 20h9" />
      <path d="M16.5 3.5a2.12 2.12 0 0 1 3 3L7 19l-4 1 1-4Z" />
    </svg>
  );
}
export function TrashIcon() {
  return (
    <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.9" strokeLinecap="round" strokeLinejoin="round" aria-hidden>
      <path d="M3 6h18M8 6V4a1 1 0 0 1 1-1h6a1 1 0 0 1 1 1v2M19 6l-1 14a2 2 0 0 1-2 2H8a2 2 0 0 1-2-2L5 6" />
      <path d="M10 11v6M14 11v6" />
    </svg>
  );
}
