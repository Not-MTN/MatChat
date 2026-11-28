"use client";

import { useT as useUiText } from "@/lib/i18n";
import { Trans as PersianText, useT as usePersianText } from "@/lib/i18n";
/** Catalog media lives under these same-origin prefixes; loose chat files don't. */
function isCatalogSource(url: string | undefined): boolean {
  return !!url && (url.startsWith("/api/music/files/") || url.startsWith("/demo-audio/"));
}
import React, { useMemo, useState } from "react";
import { toastBad, toastInfo } from "@/lib/ui-toast";
import {
  canPostInChat,
  chatTitle,
  type ChatSummary,
} from "@/lib/chat-format";
import { useChats } from "@/lib/chat-queries";
import { MAX_FORWARD_TARGETS, SECRET_CHAT_TYPE } from "@/lib/constants";
import { Avatar } from "@/components/ui/Avatar";
import { Modal } from "@/components/ui/Modal";
import type { MusicTrack } from "@/lib/player";
import { musicSharePayload, SECRET_MUSIC_REFUSE } from "@/components/music/send-music";
import { Artwork } from "./MiniPlayerBar";
import {
  CassetteTapeIcon,
  GiftEnvelopeIcon,
  ScissorsClipIcon,
  VinylDiscIcon,
} from "@/components/ui/AppIcons";

/**
 * "Share track to…" — pick chats and POST type:"music" messages through the
 * same anti-forgery path as the composer. Lives above the chat tree (player
 * bridge) so a track can be shared without the chat window being mounted.
 *
 * Secret chats are listed but disabled: hosted refs have no bytes to encrypt
 * (same policy as the composer). Matchat file tracks are refused entirely —
 * they need sealed attachment bytes, not a provider identity.
 */
export function ShareTrackToChat({
  open,
  track,
  onClose,
  currentUserId,
  onShared,
  listenInvite = false,
}: {
  open: boolean;
  track: MusicTrack | null;
  onClose: () => void;
  currentUserId?: string | null;
  /** Called with the single target when exactly one chat was chosen (jump UX). */
  onShared?: (chatId: string) => void;
  /** Opt-in invitation; playback state is shared only with the chosen chat. */
  listenInvite?: boolean;
}) {
  const localizedUi = useUiText();
  const translateStaticLabel = usePersianText();
  const { data: chats } = useChats();
  const [selected, setSelected] = useState<Set<string>>(new Set());
  const [query, setQuery] = useState("");
  const [pending, setPending] = useState(false);

  // #2 Shareable 15–30s Hook Snippet state
  const [useSnippet, setUseSnippet] = useState(false);
  const [snippetStartSec, setSnippetStartSec] = useState(30);
  const [snippetLenSec, setSnippetLenSec] = useState(20);

  // #14 Unwrappable Song Dedication Card state
  const [useDedication, setUseDedication] = useState(false);
  const [dedicationStyle, setDedicationStyle] = useState<"vinyl" | "cassette" | "gift">("vinyl");
  const [dedicationNote, setDedicationNote] = useState("");

  const q = query.trim().toLowerCase();

  const targets = useMemo(() => {
    const list = (chats ?? []).filter((c) =>
      canPostInChat(c.type, !!currentUserId && c.createdBy === currentUserId)
    );
    if (!q) return list;
    return list.filter((c) => {
      const title = chatTitle(c).toLowerCase();
      return title.includes(q) || (c.peer?.username.toLowerCase() ?? "").includes(q);
    });
  }, [chats, currentUserId, q]);

  const close = () => {
    setSelected(new Set());
    setQuery("");
    setPending(false);
    onClose();
  };

  const toggle = (chat: ChatSummary) => {
    if (chat.type === SECRET_CHAT_TYPE) {
      toastInfo(SECRET_MUSIC_REFUSE);
      return;
    }
    setSelected((prev) => {
      const next = new Set(prev);
      if (next.has(chat.id)) next.delete(chat.id);
      else if (listenInvite) { next.clear(); next.add(chat.id); }
      else if (next.size < MAX_FORWARD_TARGETS) next.add(chat.id);
      else toastInfo(`You can share to at most ${MAX_FORWARD_TARGETS} chats at once`);
      return next;
    });
  };

  const submit = async () => {
    if (!track || selected.size === 0 || pending) return;
    // Catalog songs (admin uploads + demo loops) share fine — their snapshot
    // (title/artist/art/sourceUrl) travels with the message and any recipient
    // can play them. Loose chat files still don't: they stay with their chat.
    if (track.provider === "matchat" && !isCatalogSource(track.sourceUrl)) {
      toastInfo("Shared files stay with their chat — open that chat to forward the file");
      return;
    }
    const chatIds = [...selected];
    setPending(true);
    const body = musicSharePayload(track, {
      listenInvite,
      ...(useSnippet && !listenInvite
        ? {
            clipStartMs: snippetStartSec * 1000,
            clipEndMs: (snippetStartSec + snippetLenSec) * 1000,
          }
        : {}),
      ...(useDedication && !listenInvite && dedicationNote.trim()
        ? {
            dedication: {
              note: dedicationNote.trim(),
              style: dedicationStyle,
            },
          }
        : {}),
    });
    let ok = 0;
    const delivered: string[] = [];
    let lastError = "";
    for (const chatId of chatIds) {
      try {
        const res = await fetch("/api/messages", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ chatId, ...body }),
        });
        const data = (await res.json().catch(() => null)) as { error?: string } | null;
        if (!res.ok) {
          lastError = data?.error || `Couldn't share (${res.status})`;
          // Secret refuse from the server is expected if a stale list slipped through.
          if (res.status === 400 && lastError.toLowerCase().includes("secret")) {
            toastInfo(SECRET_MUSIC_REFUSE);
          }
          continue;
        }
        ok += 1;
        delivered.push(chatId);
      } catch (err) {
        lastError = err instanceof Error ? err.message : "Network error";
      }
    }
    setPending(false);
    if (ok === 0) {
      toastBad(lastError || "Couldn't share that track");
      return;
    }
    if (listenInvite && delivered[0]) window.dispatchEvent(new CustomEvent("matchat:listen-host", { detail: { chatId: delivered[0] } }));
    const verb = listenInvite ? "Invited" : "Shared";
    toastInfo(
      ok === chatIds.length
        ? `${verb} in ${ok} ${ok === 1 ? "chat" : "chats"}`
        : `${verb} in ${ok} of ${chatIds.length} chats`
    );
    if (ok === 1 && chatIds.length === 1) onShared?.(chatIds[0]!);
    close();
  };

  if (!open || !track) return null;

  return (
    <Modal open={open} onClose={close} size="md" abovePlayer>
      <div className="flex flex-col gap-3 p-4" data-share-track-to-chat="">
        <div className="flex items-center justify-between">
          <h2 className="text-[16px] font-bold text-ink">{listenInvite ? "Invite to listen" : "Share music"}</h2>
          <button
            type="button"
            onClick={close}
            className="rounded-full px-2 py-1 text-[12px] font-semibold text-mist hover:bg-hover hover:text-ink"
          >
            <PersianText text={"Close"} />
          </button>
        </div>
        <div className="flex items-center gap-3 rounded-xl border border-line bg-inset/40 px-3 py-2.5">
          <Artwork track={track} size={48} />
          <div className="min-w-0 flex-1">
            <p className="truncate text-[14px] font-semibold text-ink">{track.title}</p>
            <p className="truncate text-[12px] text-mist">{track.artist}</p>
            {listenInvite ? (
              <p className="mt-0.5 text-[11px] text-fog">
                <PersianText text={"Share your live playback with one chat until you stop sharing. They can choose to join."} />
              </p>
            ) : null}
          </div>
        </div>

        {track.provider === "matchat" && !isCatalogSource(track.sourceUrl) ? (
          <p className="rounded-xl border border-line bg-panel px-3 py-2 text-[12px] text-mist">
            This is a file you uploaded. Forward it from the chat it was sent in —
            a catalog share needs a provider identity, not a sealed file.
          </p>
        ) : (
          <>
            {/* #2 Hook Snippet & #14 Unwrappable Dedication Options */}
            {!listenInvite && (
              <div className="space-y-2 rounded-xl border border-line bg-inset/35 p-2.5">
                <div className="flex flex-wrap gap-2">
                  <button
                    type="button"
                    onClick={() => setUseSnippet((v) => !v)}
                    className={`inline-flex items-center gap-1.5 rounded-full border px-2.5 py-1 text-[11px] font-bold transition ${
                      useSnippet
                        ? "border-amber-400 bg-amber-500/20 text-amber-200"
                        : "border-line bg-panel text-mist hover:text-ink"
                    }`}
                  >
                    <ScissorsClipIcon size={12} />
                    <span>{useSnippet ? `Hook Snippet (${snippetLenSec}s)` : "Share 20s Hook Snippet"}</span>
                  </button>
                  <button
                    type="button"
                    onClick={() => setUseDedication((v) => !v)}
                    className={`inline-flex items-center gap-1.5 rounded-full border px-2.5 py-1 text-[11px] font-bold transition ${
                      useDedication
                        ? "border-fuchsia-400 bg-fuchsia-500/20 text-fuchsia-200"
                        : "border-line bg-panel text-mist hover:text-ink"
                    }`}
                  >
                    <GiftEnvelopeIcon size={12} />
                    <span>{useDedication ? "Dedication Wrapped" : "Wrap as Dedication"}</span>
                  </button>
                </div>

                {useSnippet && (
                  <div className="grid grid-cols-2 gap-2 pt-1 text-[11px]">
                    <label className="text-mist">
                      Start: <strong>{snippetStartSec}s</strong>
                      <input
                        type="range"
                        min={0}
                        max={Math.max(15, Math.floor((track.durationMs || 180_000) / 1000) - 20)}
                        value={snippetStartSec}
                        onChange={(e) => setSnippetStartSec(Number(e.target.value))}
                        className="mt-1 w-full accent-amber-400"
                      />
                    </label>
                    <label className="text-mist">
                      Length: <strong>{snippetLenSec}s</strong>
                      <input
                        type="range"
                        min={15}
                        max={30}
                        step={5}
                        value={snippetLenSec}
                        onChange={(e) => setSnippetLenSec(Number(e.target.value))}
                        className="mt-1 w-full accent-amber-400"
                      />
                    </label>
                  </div>
                )}

                {useDedication && (
                  <div className="space-y-1.5 pt-1">
                    <div className="flex gap-1.5">
                      {(
                        [
                          ["vinyl", "Vinyl Sleeve"],
                          ["cassette", "Retro Cassette"],
                          ["gift", "Gift Note"],
                        ] as const
                      ).map(([id, lbl]) => (
                        <button
                          key={id}
                          type="button"
                          onClick={() => setDedicationStyle(id)}
                          className={`inline-flex items-center gap-1.5 rounded-lg border px-2.5 py-1 text-[11px] font-bold ${
                            dedicationStyle === id
                              ? "border-fuchsia-400 bg-fuchsia-500/20 text-fuchsia-200"
                              : "border-line bg-panel text-mist"
                          }`}
                        >
                          {id === "vinyl" ? (
                            <VinylDiscIcon size={12} />
                          ) : id === "cassette" ? (
                            <CassetteTapeIcon size={12} />
                          ) : (
                            <GiftEnvelopeIcon size={12} />
                          )}
                          <span>{lbl}</span>
                        </button>
                      ))}
                    </div>
                    <input
                      value={dedicationNote}
                      onChange={(e) => setDedicationNote(e.target.value.slice(0, 240))}
                      placeholder="Write a personal dedication note (unwraps on tap!)…"
                      className="mc-input w-full !py-1.5 text-xs"
                    />
                  </div>
                )}
              </div>
            )}

            <input
              type="search"
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              dir="auto" placeholder={translateStaticLabel("Search chats…")}
              aria-label={translateStaticLabel("Search chats")}
              className="mc-input w-full"
              autoFocus
            />
            <ul className="max-h-[min(360px,50vh)] space-y-0.5 overflow-y-auto">
              {targets.length === 0 ? (
                <li className="px-2 py-6 text-center text-[13px] text-mist"><PersianText text={"No chats to share to"} /></li>
              ) : (
                targets.map((c) => {
                  const secret = c.type === SECRET_CHAT_TYPE;
                  const isOn = selected.has(c.id);
                  const title = chatTitle(c);
                  return (
                    <li key={c.id}>
                      <button
                        type="button"
                        onClick={() => toggle(c)}
                        disabled={secret}
                        title={secret ? SECRET_MUSIC_REFUSE : undefined}
                        className={`flex w-full items-center gap-3 rounded-xl px-2 py-2 text-start transition-colors ${
                          secret
                            ? "cursor-not-allowed opacity-50"
                            : isOn
                              ? "bg-accent/12"
                              : "hover:bg-hover"
                        }`}
                      >
                        <Avatar
                          label={title}
                          src={c.image ?? c.peer?.image ?? null}
                          size={36}
                        />
                        <span className="min-w-0 flex-1">
                          <span className="block truncate text-[14px] font-medium text-ink">
                            {title}
                          </span>
                          <span className="block truncate text-[11px] text-fog">
                            {secret
                              ? localizedUi("Secret · send the file instead")
                              : c.type === "direct"
                                ? c.peer?.username
                                  ? `@${c.peer.username}`
                                  : localizedUi("Direct")
                                : c.type}
                          </span>
                        </span>
                        <span
                          className={`flex h-5 w-5 shrink-0 items-center justify-center rounded-full border ${
                            isOn
                              ? "border-accent bg-accent text-white"
                              : "border-line bg-panel text-transparent"
                          }`}
                          aria-hidden="true"
                        >
                          ✓
                        </span>
                      </button>
                    </li>
                  );
                })
              )}
            </ul>
            <div className="flex items-center justify-end gap-2 border-t border-line pt-3">
              <button
                type="button"
                onClick={close}
                className="rounded-full px-3 py-1.5 text-[13px] font-semibold text-mist hover:bg-hover hover:text-ink"
              >
                <PersianText text={"Cancel"} />
              </button>
              <button
                type="button"
                onClick={() => void submit()}
                disabled={selected.size === 0 || pending}
                className="rounded-full bg-accent px-4 py-1.5 text-[13px] font-semibold text-white transition-opacity disabled:opacity-40"
              >
                {pending ? (listenInvite ? localizedUi("Inviting…") : localizedUi("Sharing…")) : selected.size <= 1 ? (listenInvite ? localizedUi("Invite") : "Share") : (listenInvite ? `Invite ${selected.size}` : `Share to ${selected.size}`)}
              </button>
            </div>
          </>
        )}
      </div>
    </Modal>
  );
}
