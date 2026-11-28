"use client";

import React from "react";
import { useQueryClient } from "@tanstack/react-query";
import { toastBad, toastInfo, toastOk } from "@/lib/ui-toast";
import { useT } from "@/lib/i18n";
import { getPlayerState, isVoiceMessageTrack } from "@/lib/player";
import { sendPayload } from "@/lib/chat-queries";
import { musicSharePayload } from "@/components/music/send-music";

export type SlashCommandItem = {
  cmd: string;
  usage: string;
  desc: string;
  run: () => void | Promise<void>;
};

export function SlashCommandPalette({
  chatId,
  draft,
  setDraft,
  onOpenMusic,
  onOpenPoll,
  onOpenGame,
}: {
  chatId: string;
  draft: string;
  setDraft: (val: string) => void;
  onOpenMusic: () => void;
  onOpenPoll?: () => void;
  onOpenGame?: () => void;
}) {
  const t = useT();
  const qc = useQueryClient();

  if (!draft.startsWith("/")) return null;
  const rawToken = draft.slice(1).split(/\s+/)[0]?.toLowerCase() ?? "";
  const argText = draft.replace(/^\/\S+\s*/, "").trim();

  const commands: SlashCommandItem[] = [
    {
      cmd: "music",
      usage: "/music",
      desc: t("Search & share a song or start a Listening Party"),
      run: () => {
        setDraft("");
        onOpenMusic();
      },
    },
    {
      cmd: "nowplaying",
      usage: "/nowplaying",
      desc: t("Share the song you are currently listening to"),
      run: async () => {
        const st = getPlayerState();
        if (!st.current || isVoiceMessageTrack(st.current)) {
          toastBad("Play a song first to share Now Playing");
          return;
        }
        setDraft("");
        try {
          await sendPayload(chatId, musicSharePayload(st.current));
        } catch {
          toastBad("Could not share current song");
        }
      },
    },
    ...(onOpenPoll
      ? [
          {
            cmd: "poll",
            usage: "/poll",
            desc: t("Create an interactive poll in this chat"),
            run: () => {
              setDraft("");
              onOpenPoll();
            },
          },
        ]
      : []),
    ...(onOpenGame
      ? [
          {
            cmd: "game",
            usage: "/game",
            desc: t("Challenge to Chess, 8-Ball Pool, UNO, or Estates"),
            run: () => {
              setDraft("");
              onOpenGame();
            },
          },
        ]
      : []),
    {
      cmd: "status",
      usage: "/status <message>",
      desc: t("Set your Discord custom status bubble"),
      run: async () => {
        if (!argText) {
          setDraft("/status ");
          toastInfo("Type your status after /status and tap to apply");
          return;
        }
        setDraft("");
        try {
          const res = await fetch("/api/me", {
            method: "PATCH",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ status: argText.slice(0, 80) }),
          });
          if (!res.ok) throw new Error("Failed");
          void qc.invalidateQueries({ queryKey: ["me"] });
          toastOk("Custom status updated");
        } catch {
          toastBad("Could not update status");
        }
      },
    },
    {
      cmd: "shrug",
      usage: "/shrug [message]",
      desc: t("Append ¯\\_(ツ)_/¯ to your message"),
      run: () => {
        setDraft(argText ? `${argText} ¯\\_(ツ)_/¯` : "¯\\_(ツ)_/¯");
      },
    },
    {
      cmd: "tableflip",
      usage: "/tableflip",
      desc: t("Insert (╯°□°）╯︵ ┻━┻"),
      run: () => {
        setDraft(argText ? `${argText} (╯°□°）╯︵ ┻━┻` : "(╯°□°）╯︵ ┻━┻");
      },
    },
  ];

  const filtered = commands.filter((c) => c.cmd.startsWith(rawToken));
  if (filtered.length === 0) return null;

  return (
    <div
      className="mb-2 overflow-hidden rounded-2xl border border-line bg-panel/95 p-1.5 shadow-xl backdrop-blur-sm"
      role="listbox"
      aria-label={t("Slash commands")}
      data-slash-commands=""
    >
      <div className="px-2.5 py-1 text-[10px] font-bold uppercase tracking-wider text-fog">
        {t("Slash Commands")}
      </div>
      <div className="max-h-48 overflow-y-auto">
        {filtered.map((item) => (
          <button
            key={item.cmd}
            type="button"
            onClick={() => void item.run()}
            className="flex w-full items-center justify-between gap-3 rounded-xl px-2.5 py-2 text-start text-xs transition hover:bg-hover"
          >
            <span className="font-mono font-bold text-accent">{item.usage}</span>
            <span className="truncate text-[11px] text-mist">{item.desc}</span>
          </button>
        ))}
      </div>
    </div>
  );
}
