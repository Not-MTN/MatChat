"use client";

import React from "react";
import { Modal } from "@/components/ui/Modal";
import { useT } from "@/lib/i18n";
import {
  CHAT_THEMES,
  setChatTheme,
  useChatTheme,
} from "@/lib/chat-themes";
import {
  CheckMarkIcon,
  CloseXIcon,
  SparklePrismIcon,
} from "@/components/ui/AppIcons";

export function ChatThemeSheet({
  chatId,
  open,
  onClose,
}: {
  chatId: string | null;
  open: boolean;
  onClose: () => void;
}) {
  const t = useT();
  const activeTheme = useChatTheme(chatId);

  if (!open || !chatId) return null;

  return (
    <Modal
      open={open}
      onClose={onClose}
      label={t("Conversation Theme")}
      abovePlayer
      size="md"
    >
      <div className="max-h-[86dvh] space-y-4 overflow-y-auto p-4 sm:p-5">
        <div className="flex items-center justify-between gap-2">
          <div>
            <h3 className="inline-flex items-center gap-2 text-base font-extrabold text-ink">
              <SparklePrismIcon size={16} className="text-accent" />
              <span>{t("Conversation Theme")}</span>
            </h3>
            <p className="text-xs text-fog">
              {t("Pick a custom ambient wallpaper & bubble palette for this chat")}
            </p>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label={t("Close")}
            className="flex h-7 w-7 items-center justify-center rounded-full text-mist hover:bg-hover hover:text-ink"
          >
            <CloseXIcon size={15} />
          </button>
        </div>

        {/* Live Mini Preview */}
        <div
          className="relative overflow-hidden rounded-2xl border border-line bg-bg p-3.5"
          style={
            activeTheme.wallpaperCss
              ? { backgroundImage: activeTheme.wallpaperCss }
              : undefined
          }
        >
          <div className="space-y-2">
            <div className="max-w-[75%] rounded-2xl rounded-bl-sm bg-in-bubble px-3 py-2 text-xs text-ink shadow-sm">
              {t("How does this vibe look in our chat?")}
            </div>
            <div
              className="ms-auto max-w-[75%] rounded-2xl rounded-br-sm px-3 py-2 text-xs font-medium text-white shadow-sm"
              style={{
                backgroundColor: activeTheme.outBubbleHex ?? "var(--color-out-bubble)",
              }}
            >
              {t("Crisp mesh backdrop + custom bubble tint!")}
            </div>
          </div>
        </div>

        {/* Theme Grid */}
        <div className="grid grid-cols-2 gap-2.5 sm:grid-cols-2">
          {CHAT_THEMES.map((theme) => {
            const selected = activeTheme.id === theme.id;
            return (
              <button
                key={theme.id}
                type="button"
                onClick={() => setChatTheme(chatId, theme.id)}
                className={`group relative flex flex-col items-start gap-2 rounded-2xl border p-2.5 text-start transition ${
                  selected
                    ? "border-accent bg-accent/10 ring-1 ring-accent/40"
                    : "border-line bg-inset/30 hover:border-line-2 hover:bg-hover"
                }`}
              >
                <div
                  className="flex h-12 w-full items-end justify-between rounded-xl p-2 shadow-inner"
                  style={{ background: theme.swatch }}
                >
                  <span className="rounded-full bg-black/45 px-2 py-0.5 text-[10px] font-bold text-white backdrop-blur-sm">
                    {theme.name}
                  </span>
                  {selected && (
                    <span className="flex h-5 w-5 items-center justify-center rounded-full bg-white text-slate-900 shadow">
                      <CheckMarkIcon size={12} />
                    </span>
                  )}
                </div>
                <p className="line-clamp-1 text-[11px] text-mist">{theme.subtitle}</p>
              </button>
            );
          })}
        </div>
      </div>
    </Modal>
  );
}
