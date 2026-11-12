"use client";

import React, { useState } from "react";
import { toast } from "sonner";
import { Modal } from "@/components/ui/Modal";
import { useT } from "@/lib/i18n";
import { useChats } from "@/lib/chat-queries";
import type { MusicTrack } from "@/lib/player";
import { Artwork } from "./MiniPlayerBar";

const CARD_THEMES = [
  { id: "emerald", label: "Aurora", bg: "linear-gradient(135deg, #064e3b 0%, #0f172a 55%, #1e1b4b 100%)", accent: "#34d399" },
  { id: "sunset", label: "Sunset", bg: "linear-gradient(135deg, #7c2d12 0%, #4c0519 55%, #1e1b4b 100%)", accent: "#fb7185" },
  { id: "blurple", label: "Blurple", bg: "linear-gradient(135deg, #312e81 0%, #5865f2 50%, #111827 100%)", accent: "#c7d2fe" },
  { id: "obsidian", label: "Noir", bg: "linear-gradient(135deg, #18181b 0%, #09090b 60%, #27272a 100%)", accent: "#f4f4f5" },
] as const;

function fmtTimestamp(ms: number): string {
  const totalSec = Math.max(0, Math.floor(ms / 1000));
  const m = Math.floor(totalSec / 60);
  const s = totalSec % 60;
  return `${m}:${String(s).padStart(2, "0")}`;
}

export function LyricQuoteModal({
  open,
  onClose,
  track,
  lines,
  timestampMs,
}: {
  open: boolean;
  onClose: () => void;
  track: MusicTrack;
  lines: string[];
  timestampMs?: number;
}) {
  const t = useT();
  const { data: chats } = useChats();
  const [themeId, setThemeId] = useState<(typeof CARD_THEMES)[number]["id"]>("emerald");
  const [sendingChatId, setSendingChatId] = useState<string | null>(null);

  if (!open) return null;

  const theme = CARD_THEMES.find((c) => c.id === themeId) ?? CARD_THEMES[0];
  const cleanLines = lines.map((l) => l.trim()).filter(Boolean).slice(0, 4);
  const stamp = typeof timestampMs === "number" ? fmtTimestamp(timestampMs) : null;

  const downloadPngCard = async () => {
    try {
      const canvas = document.createElement("canvas");
      canvas.width = 1080;
      canvas.height = 1080;
      const ctx = canvas.getContext("2d");
      if (!ctx) return;

      const grad = ctx.createLinearGradient(0, 0, 1080, 1080);
      if (theme.id === "emerald") {
        grad.addColorStop(0, "#064e3b");
        grad.addColorStop(0.55, "#0f172a");
        grad.addColorStop(1, "#1e1b4b");
      } else if (theme.id === "sunset") {
        grad.addColorStop(0, "#7c2d12");
        grad.addColorStop(0.55, "#4c0519");
        grad.addColorStop(1, "#1e1b4b");
      } else if (theme.id === "blurple") {
        grad.addColorStop(0, "#312e81");
        grad.addColorStop(0.5, "#5865f2");
        grad.addColorStop(1, "#111827");
      } else {
        grad.addColorStop(0, "#18181b");
        grad.addColorStop(1, "#09090b");
      }
      ctx.fillStyle = grad;
      ctx.fillRect(0, 0, 1080, 1080);

      ctx.fillStyle = "rgba(255,255,255,0.08)";
      ctx.beginPath();
      ctx.roundRect(72, 72, 936, 936, 48);
      ctx.fill();

      ctx.fillStyle = theme.accent;
      ctx.font = "bold 32px system-ui, -apple-system, sans-serif";
      ctx.fillText(
        stamp ? `MATCHAT LYRICS · ${stamp}` : "MATCHAT LYRICS",
        132,
        168
      );

      ctx.fillStyle = "#ffffff";
      ctx.font = "bold 52px system-ui, -apple-system, sans-serif";
      let y = 300;
      for (const line of cleanLines) {
        const words = line.split(/\s+/);
        let row = "";
        for (const w of words) {
          const test = row ? `${row} ${w}` : w;
          if (ctx.measureText(test).width > 800 && row) {
            ctx.fillText(`“${row}`, 132, y);
            row = w;
            y += 72;
          } else {
            row = test;
          }
        }
        if (row) {
          ctx.fillText(row, 132, y);
          y += 84;
        }
      }

      ctx.fillStyle = "rgba(255,255,255,0.9)";
      ctx.font = "bold 38px system-ui, -apple-system, sans-serif";
      ctx.fillText(track.title.slice(0, 42), 132, 880);

      ctx.fillStyle = "rgba(255,255,255,0.68)";
      ctx.font = "30px system-ui, -apple-system, sans-serif";
      ctx.fillText(track.artist.slice(0, 48), 132, 932);

      const url = canvas.toDataURL("image/png");
      const a = document.createElement("a");
      a.href = url;
      a.download = `${track.title.replace(/[^a-z0-9]+/gi, "-").toLowerCase()}-lyric.png`;
      a.click();
      toast.success(t("Lyric card saved as PNG"));
    } catch {
      toast.error(t("Could not export lyric card"));
    }
  };

  const shareToChat = async (chatId: string) => {
    setSendingChatId(chatId);
    try {
      const quoteBody = cleanLines.map((l) => `“${l}”`).join("\n");
      const content = `🎵 ${quoteBody}\n— ${track.title} · ${track.artist}${stamp ? ` [${stamp}]` : ""}`;
      const res = await fetch("/api/messages", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          chatId,
          content,
          musicTrack: track,
        }),
      });
      if (!res.ok) throw new Error("Failed");
      toast.success(t("Shared lyric quote to chat"));
      onClose();
    } catch {
      toast.error(t("Could not share lyric quote"));
    } finally {
      setSendingChatId(null);
    }
  };

  return (
    <Modal open={open} onClose={onClose} label={t("Share Lyric Quote Card")} abovePlayer size="md">
      <div className="space-y-4 p-5">
        <div className="flex items-center justify-between gap-2">
          <h3 className="text-base font-bold text-ink">{t("Share Lyric Quote Card")}</h3>
          <button
            type="button"
            onClick={onClose}
            aria-label={t("Close")}
            className="flex h-7 w-7 items-center justify-center rounded-full text-mist hover:bg-hover hover:text-ink"
          >
            ✕
          </button>
        </div>
        {/* Live Card Preview */}
        <div
          className="relative overflow-hidden rounded-3xl border border-white/15 p-6 text-white shadow-xl"
          style={{ background: theme.bg }}
        >
          <div className="mb-4 flex items-center justify-between text-[11px] font-bold uppercase tracking-widest opacity-80">
            <span style={{ color: theme.accent }}>
              MatChat Music {stamp ? `· ${stamp}` : ""}
            </span>
          </div>
          <div className="space-y-2 py-2 text-xl font-extrabold leading-snug">
            {cleanLines.map((line, idx) => (
              <p key={idx} dir="auto">
                “{line}”
              </p>
            ))}
          </div>
          <div className="mt-6 flex items-center gap-3 border-t border-white/15 pt-4">
            {track.artworkUrl ? (
              <Artwork track={track} size={44} className="rounded-xl shadow" />
            ) : null}
            <div className="min-w-0">
              <div className="truncate text-sm font-bold">{track.title}</div>
              <div className="truncate text-xs text-white/75">{track.artist}</div>
            </div>
          </div>
        </div>

        {/* Theme Picker + PNG Export */}
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex items-center gap-1.5">
            {CARD_THEMES.map((c) => (
              <button
                key={c.id}
                type="button"
                onClick={() => setThemeId(c.id)}
                className={`rounded-full px-3 py-1 text-xs font-semibold transition ${
                  themeId === c.id
                    ? "bg-accent text-white"
                    : "border border-line bg-inset/50 text-mist hover:text-ink"
                }`}
              >
                {t(c.label)}
              </button>
            ))}
          </div>
          <button
            type="button"
            onClick={() => void downloadPngCard()}
            className="rounded-xl border border-accent/40 bg-accent/15 px-3.5 py-1.5 text-xs font-bold text-accent hover:bg-accent/25"
          >
            {t("Download PNG")}
          </button>
        </div>

        {/* Send directly to a Chat */}
        <div>
          <div className="mb-1.5 text-xs font-semibold uppercase tracking-wider text-mist">
            {t("Send Quote + Song to Chat")}
          </div>
          <div className="max-h-40 space-y-1 overflow-y-auto rounded-xl border border-line bg-inset/30 p-1.5">
            {(chats ?? [])
              .filter((c) => c.type !== "secret")
              .slice(0, 15)
              .map((c) => {
                const label =
                  c.name ||
                  c.peer?.displayName ||
                  c.peer?.name ||
                  c.peer?.username ||
                  "Chat";
                return (
                  <button
                    key={c.id}
                    type="button"
                    disabled={sendingChatId === c.id}
                    onClick={() => void shareToChat(c.id)}
                    className="flex w-full items-center justify-between rounded-lg px-3 py-2 text-start text-xs font-medium text-ink hover:bg-hover disabled:opacity-50"
                  >
                    <span className="truncate">{label}</span>
                    <span className="text-[11px] font-bold text-accent">
                      {sendingChatId === c.id ? t("Sending…") : t("Send")}
                    </span>
                  </button>
                );
              })}
          </div>
        </div>
      </div>
    </Modal>
  );
}
