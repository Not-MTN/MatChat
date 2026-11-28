"use client";
import { Trans as PersianText, useT as usePersianText } from "@/lib/i18n";
import React, { useState } from "react";
import { toastInfo } from "@/lib/ui-toast";
import { useCreateChannel, useSearchUsers } from "@/lib/chat-queries";
import { MAX_GROUP_MEMBERS, MAX_GROUP_NAME, MIN_SEARCH_QUERY } from "@/lib/constants";
import { userLabel } from "@/lib/chat-format";
import { Avatar } from "@/components/ui/Avatar";
import { Modal } from "@/components/ui/Modal";

/**
 * Create a broadcast channel — name it, optionally add a description and invite
 * some initial subscribers. The caller becomes the owner (and only poster);
 * subscribers can read and react.
 */
export function NewChannelModal({
  open,
  onClose,
  onCreated,
}: {
  open: boolean;
  onClose: () => void;
  onCreated: (chatId: string) => void;
}) {
  return (
    <Modal open={open} onClose={onClose} size="md">
      {open && <Body onClose={onClose} onCreated={onCreated} />}
    </Modal>
  );
}

type Pickable = { id: string; username: string; name: string | null; displayName: string | null; image: string | null };

function Body({ onClose, onCreated }: { onClose: () => void; onCreated: (chatId: string) => void }) {
  const translateStaticLabel = usePersianText();
  const [name, setName] = useState("");
  const [description, setDescription] = useState("");
  const [query, setQuery] = useState("");
  const [selected, setSelected] = useState<Map<string, Pickable>>(new Map());

  const search = useSearchUsers(query);
  const create = useCreateChannel();

  const tooShort = query.trim().length > 0 && query.trim().length < MIN_SEARCH_QUERY;
  const maxOthers = MAX_GROUP_MEMBERS - 1;

  const toggle = (u: Pickable) => {
    setSelected((prev) => {
      const next = new Map(prev);
      if (next.has(u.id)) next.delete(u.id);
      else {
        if (next.size >= maxOthers) {
          toastInfo(`This channel can hold up to ${MAX_GROUP_MEMBERS} people`);
          return prev;
        }
        next.set(u.id, u);
      }
      return next;
    });
  };

  const canCreate = name.trim().length > 0 && !create.isPending;
  const results = search.data ?? [];

  const submit = () => {
    if (!canCreate) return;
    create.mutate(
      {
        name: name.trim(),
        description: description.trim() || undefined,
        memberIds: selected.size > 0 ? Array.from(selected.keys()) : undefined,
      },
      {
        onSuccess: (chat) => {
          onClose();
          onCreated(chat.id);
        },
        onError: (err) => toastInfo((err as Error)?.message || "Couldn't create the channel"),
      }
    );
  };

  return (
    <div className="flex max-h-[84vh] flex-col overflow-hidden rounded-2xl">
      <div className="flex items-center gap-2 border-b border-line/60 px-4 py-3">
        <span className="flex h-8 w-8 items-center justify-center rounded-full bg-accent/15 text-accent">
          <ChannelGlyph />
        </span>
        <h2 className="flex-1 text-[16px] font-bold text-ink"><PersianText text={"New channel"} /></h2>
        <button onClick={onClose} aria-label={translateStaticLabel("Close")} className="rounded-full p-1.5 text-fog transition-colors hover:bg-hover-2 hover:text-ink">
          <svg width="17" height="17" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round"><path d="M18 6 6 18M6 6l12 12" /></svg>
        </button>
      </div>

      <div className="flex-1 overflow-y-auto p-4">
        <label className="mb-3 block">
          <span className="mb-1.5 block text-xs font-medium text-mist"><PersianText text={"Channel name"} /></span>
          <input value={name} onChange={(e) => setName(e.target.value.slice(0, MAX_GROUP_NAME))} dir="auto" placeholder={translateStaticLabel("e.g. Daily tech digest")} autoFocus className="mc-input" />
        </label>
        <label className="mb-4 block">
          <span className="mb-1.5 block text-xs font-medium text-mist"><PersianText text={"Description (optional)"} /></span>
          <textarea value={description} onChange={(e) => setDescription(e.target.value.slice(0, 200))} rows={2} dir="auto" placeholder={translateStaticLabel("What's this channel about?")} className="mc-textarea resize-none" />
        </label>

        <div className="mb-1 px-1 text-[11px] font-medium uppercase tracking-wide text-fog"><PersianText text={"Broadcasts — only you can post"} /></div>
        <label className="mb-2 flex items-center gap-2.5 rounded-2xl bg-panel-2 px-3.5 py-2.5 transition focus-within:ring-2 focus-within:ring-accent/60">
          <SearchGlyph />
          <input value={query} onChange={(e) => setQuery(e.target.value)} placeholder={translateStaticLabel("Add initial subscribers (optional)")} className="w-full bg-transparent text-[15px] text-ink placeholder:text-fog" />
          {query && (
            <button onClick={() => setQuery("")} aria-label="Clear" className="text-fog hover:text-ink">
              <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round"><path d="M18 6 6 18M6 6l12 12" /></svg>
            </button>
          )}
        </label>

        {selected.size > 0 && (
          <div className="mb-2 flex flex-wrap gap-2">
            {Array.from(selected.values()).map((u) => (
              <button key={u.id} onClick={() => toggle(u)} className="flex items-center gap-1.5 rounded-full border border-line/60 bg-panel-2/80 py-1 ps-1 pe-2.5 text-sm hover:border-danger/50" title={`Remove ${userLabel(u)}`}>
                <Avatar label={userLabel(u)} src={u.image} size={22} />
                <span className="max-w-[140px] truncate text-ink">{userLabel(u)}</span>
                <span className="text-fog">×</span>
              </button>
            ))}
          </div>
        )}

        <div>
          {tooShort ? (
            <p className="px-1 py-2 text-sm text-fog"><PersianText text={"Keep typing —"} /> {MIN_SEARCH_QUERY}<PersianText text={"+ characters…"} /></p>
          ) : search.isError ? (
            <p className="px-1 py-2 text-sm text-danger">{(search.error as Error)?.message ?? "Search failed"}</p>
          ) : query.trim().length === 0 ? (
            <p className="px-1 py-2 text-sm text-fog"><PersianText text={"You can invite people now or add subscribers later."} /></p>
          ) : results.length === 0 && !search.isFetching ? (
            <p className="px-1 py-2 text-sm text-fog"><PersianText text={"Nobody found for “"} />{query.trim()}”.</p>
          ) : results.length === 0 ? (
            <p className="px-1 py-2 text-sm text-fog"><PersianText text={"Searching…"} /></p>
          ) : (
            <ul className="max-h-40 overflow-y-auto">
              {results.map((u) => {
                const picked = selected.has(u.id);
                return (
                  <li key={u.id}>
                    <button onClick={() => toggle(u)} className={`flex w-full items-center gap-3 rounded-xl px-2 py-1.5 text-start transition-colors ${picked ? "bg-accent/12" : "hover:bg-hover-2"}`}>
                      <Avatar label={userLabel(u)} src={u.image} size={38} />
                      <span className="min-w-0 flex-1">
                        <span className="block truncate text-[15px] font-medium text-ink">{userLabel(u)}</span>
                        <span className="block truncate text-[13px] text-mist">@{u.username}</span>
                      </span>
                      <span className={`flex h-6 w-6 shrink-0 items-center justify-center rounded-full border transition-colors ${picked ? "border-accent bg-accent text-white" : "border-line text-transparent"}`}>
                        <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="3" strokeLinecap="round" strokeLinejoin="round"><path d="M20 6 9 17l-5-5" /></svg>
                      </span>
                    </button>
                  </li>
                );
              })}
            </ul>
          )}
        </div>
      </div>

      <div className="border-t border-line/60 px-4 py-3">
        <button onClick={submit} disabled={!canCreate} className="w-full rounded-xl bg-gradient-to-r from-accent to-accent-strong py-3 text-[15px] font-semibold text-white shadow-md transition-colors hover:shadow-lg active:scale-[0.99] disabled:opacity-50">
          {create.isPending ? "Creating…" : "Create channel"}
        </button>
      </div>
    </div>
  );
}

function ChannelGlyph() {
  return (
    <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
      <path d="M2.5 12 22 4 18 20l-6.5-5.5L6.5 20 4 12.5 2.5 12Z" />
      <path d="M11.5 14.5 22 4" />
    </svg>
  );
}
function SearchGlyph() {
  return (
    <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" className="shrink-0 text-fog">
      <circle cx="11" cy="11" r="7" />
      <path d="m21 21-4.3-4.3" />
    </svg>
  );
}
