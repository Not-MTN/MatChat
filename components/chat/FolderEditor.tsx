"use client";
import React, { useState } from "react";
import { Modal } from "@/components/ui/Modal";
import { usePrefs } from "@/components/providers";
import { useUpdateChatFlags } from "@/lib/chat-queries";
import { chatTitle, type ChatSummary } from "@/lib/chat-format";
import { FOLDER_COLORS, resolveChatFolders, type ChatFolder, type FolderColor } from "@/lib/chat-folders";

export function FolderEditor({ chats, onClose }: { chats: ChatSummary[]; onClose: () => void }) {
  const { prefs, replacePrefs } = usePrefs();
  const updateChat = useUpdateChatFlags();
  const [folders, setFolders] = useState(() => resolveChatFolders(prefs.chatFolders, chats));
  const [assignments, setAssignments] = useState<Record<string, string>>(() => {
    const initial = resolveChatFolders(prefs.chatFolders, chats);
    return Object.fromEntries(chats.map((chat) => [chat.id, initial.find((f) => f.name === chat.folder)?.id ?? ""]));
  });
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const patch = (id: string, changes: Partial<ChatFolder>) => setFolders((old) => old.map((f) => f.id === id ? { ...f, ...changes } : f));
  const move = (index: number, direction: number) => setFolders((old) => {
    const to = index + direction;
    if (to < 0 || to >= old.length) return old;
    const next = [...old]; [next[index], next[to]] = [next[to]!, next[index]!]; return next;
  });
  const save = async () => {
    const normalized = folders.map((f) => ({ ...f, name: f.name.trim() }));
    const names = normalized.map((f) => f.name.toLowerCase());
    if (normalized.some((f) => !f.name || f.name.length > 40 || ["inbox", "archive"].includes(f.name.toLowerCase())) || new Set(names).size !== names.length) {
      setError("Choose unique folder names, other than Inbox or Archive, of up to 40 characters."); return;
    }
    setBusy(true); setError("");
    try {
      // Each membership update is independently authorized and persisted by the
      // existing chat endpoint. If one fails, keep the editor open and report it.
      for (const chat of chats.filter((item) => item.type !== "saved")) {
        const target = normalized.find((f) => f.id === assignments[chat.id])?.name ?? null;
        if (target !== (chat.folder ?? null)) await updateChat.mutateAsync({ chatId: chat.id, patch: { folder: target } });
      }
      const next = { ...prefs, chatFolders: normalized };
      const response = await fetch("/api/settings", { method: "PATCH", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ prefs: next }) });
      if (!response.ok) throw new Error("Could not save folder appearance and order");
      replacePrefs(next);
      onClose();
    } catch (e) {
      setError(`${e instanceof Error ? e.message : "Could not save folders"}. Some chat changes may already have been saved; retry to finish.`);
    } finally { setBusy(false); }
  };
  return (
    <Modal open onClose={() => { if (!busy) onClose(); }} size="xl" label="Manage folders">
      <div className="flex max-h-[80dvh] flex-col bg-panel p-4 text-ink">
        <div className="flex items-center justify-between"><h2 className="text-lg font-bold">Manage folders</h2><button type="button" disabled={busy} onClick={onClose} aria-label="Close" className="h-11 w-11 rounded-lg hover:bg-hover">✕</button></div>
        <fieldset disabled={busy} className="min-h-0 overflow-y-auto">
          <p className="mb-2 text-sm text-mist">Arrange folders and choose which conversation belongs in each one.</p>
          <div className="space-y-2">
            {folders.map((f, index) => <div key={f.id} className="flex flex-wrap items-center gap-2 rounded-xl border border-line p-2">
              <input aria-label={`Icon for ${f.name || "folder"}`} value={f.icon} maxLength={8} onChange={(e) => patch(f.id, { icon: e.target.value })} className="w-12 rounded-lg bg-inset p-2 text-center" />
              <input aria-label="Folder name" value={f.name} maxLength={40} onChange={(e) => patch(f.id, { name: e.target.value })} className="min-w-28 flex-1 rounded-lg bg-inset p-2" />
              <select aria-label={`Colour for ${f.name || "folder"}`} value={f.color} onChange={(e) => patch(f.id, { color: e.target.value as FolderColor })} className="rounded-lg bg-inset p-2">{FOLDER_COLORS.map((color) => <option key={color} value={color}>{color}</option>)}</select>
              <button type="button" aria-label={`Move ${f.name} up`} disabled={index === 0 || busy} onClick={() => move(index, -1)} className="h-11 w-11 rounded-lg hover:bg-hover disabled:opacity-40">↑</button>
              <button type="button" aria-label={`Move ${f.name} down`} disabled={index === folders.length - 1 || busy} onClick={() => move(index, 1)} className="h-11 w-11 rounded-lg hover:bg-hover disabled:opacity-40">↓</button>
              <button type="button" disabled={busy} onClick={() => setFolders((old) => old.filter((x) => x.id !== f.id))} aria-label={`Delete ${f.name}`} className="h-11 w-11 rounded-lg text-danger hover:bg-hover">✕</button>
            </div>)}
          </div>
          <button type="button" disabled={busy || folders.length >= 50} onClick={() => setFolders((old) => [...old, { id: crypto.randomUUID(), name: "", icon: "📁", color: "blue" }])} className="my-3 rounded-lg bg-hover px-3 py-2 text-sm font-semibold">Add folder</button>
          <h3 className="mb-2 font-semibold">Conversations</h3>
          <div className="space-y-1">{chats.filter((chat) => chat.type !== "saved").map((chat) => <label key={chat.id} className="flex items-center gap-2 rounded-lg p-2 hover:bg-hover"><span className="min-w-0 flex-1 truncate">{chatTitle(chat)}</span><select disabled={busy} value={assignments[chat.id] && folders.some((f) => f.id === assignments[chat.id]) ? assignments[chat.id] : ""} onChange={(e) => setAssignments((old) => ({ ...old, [chat.id]: e.target.value }))} className="max-w-[50%] rounded-lg bg-inset p-2"><option value="">Inbox</option>{folders.map((f) => <option key={f.id} value={f.id}>{f.name || "New folder"}</option>)}</select></label>)}</div>
        </fieldset>
        {error && <p role="alert" className="mt-2 text-sm text-danger">{error}</p>}
        <div className="mt-3 flex justify-end gap-2"><button type="button" disabled={busy} onClick={onClose} className="rounded-lg px-4 py-2 hover:bg-hover">Cancel</button><button type="button" disabled={busy} onClick={() => void save()} className="rounded-lg bg-accent px-4 py-2 font-semibold text-white disabled:opacity-50">{busy ? "Saving…" : "Save"}</button></div>
      </div>
    </Modal>
  );
}
