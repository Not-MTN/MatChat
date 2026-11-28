"use client";
import { Trans as PersianText, useT as usePersianText } from "@/lib/i18n";
import React, { useState } from "react";
import { toastInfo } from "@/lib/ui-toast";
import { useCreateGroup, useSearchUsers } from "@/lib/chat-queries";
import { MAX_GROUP_MEMBERS, MAX_GROUP_NAME, MIN_SEARCH_QUERY } from "@/lib/constants";
import { userLabel } from "@/lib/chat-format";
import { Avatar } from "@/components/ui/Avatar";
import { Modal } from "@/components/ui/Modal";

/**
 * Create a group — pick the people (from search) and give it a name, then the
 * caller becomes the owner. Mirrors Telegram's "New group" flow in one screen.
 *
 * The body is mounted only while `open`, so its local state (name, query,
 * selection) is fresh every time the modal is opened.
 */
export function NewGroupModal({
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

type Pickable = {
  id: string;
  username: string;
  name: string | null;
  displayName: string | null;
  image: string | null;
};

function Body({
  onClose,
  onCreated,
}: {
  onClose: () => void;
  onCreated: (chatId: string) => void;
}) {
  const translateStaticLabel = usePersianText();
  const [name, setName] = useState("");
  const [query, setQuery] = useState("");
  const [selected, setSelected] = useState<Map<string, Pickable>>(new Map());
  const [secret, setSecret] = useState(false);

  const search = useSearchUsers(query);
  const create = useCreateGroup();

  const tooShort = query.trim().length > 0 && query.trim().length < MIN_SEARCH_QUERY;
  const maxOthers = MAX_GROUP_MEMBERS - 1;

  const toggle = (u: Pickable) => {
    setSelected((prev) => {
      const next = new Map(prev);
      if (next.has(u.id)) {
        next.delete(u.id);
      } else {
        if (next.size >= maxOthers) {
          toastInfo(`This group can hold up to ${MAX_GROUP_MEMBERS} people`);
          return prev;
        }
        next.set(u.id, u);
      }
      return next;
    });
  };

  const canCreate = name.trim().length > 0 && selected.size > 0 && !create.isPending;

  const submit = () => {
    if (!canCreate) return;
    create.mutate(
      { name: name.trim(), memberIds: Array.from(selected.keys()), secret },
      {
        onSuccess: (chat) => {
          onClose();
          onCreated(chat.id);
        },
        onError: (err) => toastInfo((err as Error)?.message || "Couldn't create the group"),
      }
    );
  };

  const results = search.data ?? [];

  return (
    <div className="flex max-h-[84vh] flex-col overflow-hidden rounded-2xl">
      <div className="flex items-center gap-2 border-b border-line/60 px-4 py-3">
        <span className="flex h-8 w-8 items-center justify-center rounded-full bg-accent/15 text-accent">
          <GroupGlyph />
        </span>
        <h2 className="flex-1 text-[16px] font-bold text-ink"><PersianText text={"New group"} /></h2>
        <button onClick={onClose} aria-label={translateStaticLabel("Close")} className="rounded-full p-1.5 text-fog transition-colors hover:bg-hover-2 hover:text-ink">
          <svg width="17" height="17" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round"><path d="M18 6 6 18M6 6l12 12" /></svg>
        </button>
      </div>

      <div className="flex-1 overflow-y-auto p-4">
        <label className="mb-4 block">
          <span className="mb-1.5 block text-xs font-medium text-mist"><PersianText text={"Group name"} /></span>
          <input dir="auto" 
            value={name}
            onChange={(e) => setName(e.target.value.slice(0, MAX_GROUP_NAME))}
            placeholder={translateStaticLabel("e.g. Weekend hiking crew")}
            autoFocus
            className="mc-input"
          />
        </label>

        {selected.size > 0 && (
          <div className="mb-4">
            <div className="mb-1.5 flex items-center justify-between">
              <span className="text-xs font-medium text-mist">
                Members ({selected.size}/{maxOthers} + you)
              </span>
              <button onClick={() => setSelected(new Map())} className="text-xs text-accent hover:underline">
                Clear
              </button>
            </div>
            <div className="flex flex-wrap gap-2">
              {Array.from(selected.values()).map((u) => (
                <button
                  key={u.id}
                  onClick={() => toggle(u)}
                  className="flex items-center gap-1.5 rounded-full border border-line/60 bg-panel-2/80 py-1 ps-1 pe-2.5 text-sm transition-colors hover:border-danger/50"
                  title={`Remove ${userLabel(u)}`}
                >
                  <Avatar label={userLabel(u)} src={u.image} size={24} />
                  <span className="max-w-[140px] truncate text-ink">{userLabel(u)}</span>
                  <span className="text-fog">×</span>
                </button>
              ))}
            </div>
          </div>
        )}

        <label className="mb-2 flex items-center gap-2.5 rounded-2xl bg-panel-2 px-3.5 py-2.5 transition focus-within:ring-2 focus-within:ring-accent/60">
          <SearchGlyph />
          <input
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder={translateStaticLabel("Add people by name or @username")}
            className="w-full bg-transparent text-[15px] text-ink placeholder:text-fog"
          />
          {query && (
            <button onClick={() => setQuery("")} aria-label="Clear" className="text-fog hover:text-ink">
              <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round"><path d="M18 6 6 18M6 6l12 12" /></svg>
            </button>
          )}
        </label>

        <div>
          {tooShort ? (
            <p className="px-1 py-3 text-sm text-fog"><PersianText text={"Keep typing —"} /> {MIN_SEARCH_QUERY}<PersianText text={"+ characters…"} /></p>
          ) : search.isError ? (
            <p className="px-1 py-3 text-sm text-danger">{(search.error as Error)?.message ?? "Search failed"}</p>
          ) : query.trim().length === 0 ? (
            <p className="px-1 py-3 text-sm text-fog"><PersianText text={"Search for people to add, then name your group."} /></p>
          ) : results.length === 0 && !search.isFetching ? (
            <p className="px-1 py-3 text-sm text-fog"><PersianText text={"Nobody found for “"} />{query.trim()}”.</p>
          ) : results.length === 0 ? (
            <p className="px-1 py-3 text-sm text-fog"><PersianText text={"Searching…"} /></p>
          ) : (
            <ul>
              {results.map((u) => {
                const picked = selected.has(u.id);
                return (
                  <li key={u.id}>
                    <button
                      onClick={() => toggle(u)}
                      className={`flex w-full items-center gap-3 rounded-xl px-2 py-2 text-start transition-colors ${
                        picked ? "bg-accent/12" : "hover:bg-hover-2"
                      }`}
                    >
                      <Avatar label={userLabel(u)} src={u.image} size={44} />
                      <span className="min-w-0 flex-1">
                        <span className="block truncate text-[15px] font-medium text-ink">{userLabel(u)}</span>
                        <span className="block truncate text-[13px] text-mist">@{u.username}</span>
                      </span>
                      <span
                        className={`flex h-6 w-6 shrink-0 items-center justify-center rounded-full border transition-colors ${
                          picked ? "border-accent bg-accent text-white" : "border-line text-transparent"
                        }`}
                      >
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
        {/*
          Off by default, and the costs are spelled out rather than hidden behind a
          lock icon: a secret group cannot be searched by the server, cannot be
          previewed in a notification, and a person who joins later cannot read what
          was sent before they arrived — the key is rotated when membership changes
          and newcomers are not handed the old ones. Those are the right properties,
          but they are surprises if nobody says so up front.
        */}
        <label className="mb-3 flex cursor-pointer items-start gap-2.5 rounded-xl border border-line/60 bg-panel-2/70 p-3">
          <input
            type="checkbox"
            checked={secret}
            onChange={(e) => setSecret(e.target.checked)}
            className="mt-0.5 h-4 w-4 shrink-0 accent-[var(--accent)]"
            data-secret-group-toggle=""
          />
          <span className="min-w-0">
            <span className="block text-[13px] font-semibold text-ink">
              <PersianText text={"End-to-end encrypted"} />
            </span>
            <span className="block text-[11px] leading-snug text-mist">
              <PersianText text={"Nobody outside the group can read it — not the server either. It cannot be searched, notifications show no preview, and anyone added later cannot read what was sent before they joined."} />
            </span>
          </span>
        </label>
        <button
          onClick={submit}
          disabled={!canCreate}
          className="w-full rounded-xl bg-gradient-to-r from-accent to-accent-strong py-3 text-[15px] font-semibold text-white shadow-md transition-colors hover:shadow-lg active:scale-[0.99] disabled:opacity-50"
        >
          {create.isPending ? "Creating…" : `Create group${selected.size > 0 ? ` (${selected.size + 1} people)` : ""}`}
        </button>
      </div>
    </div>
  );
}

function GroupGlyph() {
  return (
    <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
      <path d="M16 21v-2a4 4 0 0 0-4-4H6a4 4 0 0 0-4 4v2" />
      <circle cx="9" cy="7" r="4" />
      <path d="M22 21v-2a4 4 0 0 0-3-3.87" />
      <path d="M16 3.13a4 4 0 0 1 0 7.75" />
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
