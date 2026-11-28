"use client";
import React, { useState } from "react";
import { useInfiniteQuery } from "@tanstack/react-query";
import { Trans, useFormat, useT } from "@/lib/i18n";
import { useDebouncedValue } from "@/lib/chat-queries";

type Kind = "photo" | "video" | "voice" | "file" | "link";
type Cursor = { before: string; beforeId: string } | null;
type Page = { items: { id: string; createdAt: string; content: string; filename: string | null }[]; next: Cursor };
export function MediaLibrary({ chatId, onJump }: { chatId: string; onJump: (id: string) => void }) {
  const t = useT();
  const fmt = useFormat();
  const [kind, setKind] = useState<Kind>("photo");
  const [text, setText] = useState("");
  const q = useDebouncedValue(text.trim(), 300);
  const query = useInfiniteQuery({ queryKey: ["chat-library", chatId, kind, q], initialPageParam: null as Cursor,
    queryFn: async ({ pageParam }) => {
      const params = new URLSearchParams({ kind, q, ...(pageParam ?? {}) });
      const res = await fetch(`/api/chats/${encodeURIComponent(chatId)}/library?${params}`, { cache: "no-store" });
      if (!res.ok) throw new Error("Could not load library");
      return res.json() as Promise<Page>;
    }, getNextPageParam: (page) => page.next ?? undefined,
  });
  return <div className="flex min-h-0 flex-col">
    <div className="flex gap-1 overflow-x-auto px-2 pb-2" role="group" aria-label={t("Media type")}>
      {([ ["photo", "Photos"], ["video", "Videos"], ["voice", "Audio"], ["file", "Files"], ["link", "Links"] ] as const).map(([value, label]) =>
        <button type="button" key={value} onClick={() => setKind(value)} aria-pressed={kind === value} className={`min-h-11 shrink-0 rounded-lg px-3 text-sm ${kind === value ? "bg-accent text-white" : "bg-panel-2 text-mist"}`}>{t(label)}</button>)}
    </div>
    <label className="px-2 text-xs text-mist">{t("Search captions and filenames")}
      <input value={text} onChange={(e) => setText(e.target.value)} className="mc-input mt-1" aria-label={t("Search captions and filenames")} />
    </label>
    <div className="min-h-0 overflow-y-auto p-2">
      {query.isError && <button type="button" className="min-h-11 text-danger" onClick={() => void query.refetch()}><Trans text="Could not load media. Try again." /></button>}
      {query.isLoading && <p className="py-3 text-sm text-mist"><Trans text="Loading…" /></p>}
      {query.data && query.data.pages[0]?.items.length === 0 && <p className="py-3 text-sm text-mist"><Trans text="No matching items." /></p>}
      {query.data?.pages.flatMap((page) => page.items).map((item) => <button type="button" key={item.id} onClick={() => onJump(item.id)} className="block min-h-11 w-full border-b border-line py-2 text-start hover:bg-hover">
        <span className="block truncate text-sm text-ink" dir="auto">{item.filename || item.content || t("Open message")}</span>
        <span className="text-xs text-mist">{fmt.dateTime(item.createdAt)}</span>
      </button>)}
      {query.hasNextPage && <button type="button" disabled={query.isFetchingNextPage} onClick={() => void query.fetchNextPage()} className="min-h-11 px-2 text-sm text-accent"><Trans text="Load more" /></button>}
    </div>
  </div>;
}
