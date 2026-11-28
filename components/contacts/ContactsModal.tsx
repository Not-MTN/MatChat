"use client";
import { useT as useUiText } from "@/lib/i18n";
import { Trans as PersianText, useT as usePersianText } from "@/lib/i18n";
import React, { useMemo, useRef, useState } from "react";
import { toastInfo, toastOk } from "@/lib/ui-toast";
import {
  useAddContact,
  useContacts,
  useCreateChat,
  useImportContacts,
  type ImportPersonPayload,
  useRemoveContact,
  useSearchUsers,
  useUpdateContact,
} from "@/lib/chat-queries";
import type { ContactSummary } from "@/lib/chat-format";
import { MIN_SEARCH_QUERY } from "@/lib/constants";
import { presenceLabel, userLabel } from "@/lib/chat-format";
import { OfficialMark } from "@/components/ui/VerifiedTick";
import { Avatar } from "@/components/ui/Avatar";
import { RowSkeletonList } from "@/components/ui/RowSkeleton";
import { Modal } from "@/components/ui/Modal";

/**
 * Your Contacts — a saved address book of people on MatChat.
 *
 * Saving a person here is a quick-access bookmark, entirely separate from the
 * privacy "my contacts" rule (who you've shared a chat with). You can add people
 * by searching for their account, or import a vCard/CSV from your own device —
 * a browser can't read your phone book, so importing your address book is how
 * you "sync". Only real MatChat accounts get saved; unmatched rows are counted.
 *
 * The body mounts only while `open`, so its search/import state resets between
 * opens.
 */
export function ContactsModal({
  open,
  onClose,
  onOpenChat,
}: {
  open: boolean;
  onClose: () => void;
  onOpenChat: (chatId: string) => void;
}) {
  return (
    <Modal open={open} onClose={onClose} size="md">
      {open && <Body onClose={onClose} onOpenChat={onOpenChat} />}
    </Modal>
  );
}

function Body({
  onClose,
  onOpenChat,
}: {
  onClose: () => void;
  onOpenChat: (chatId: string) => void;
}) {
  const localizedUi = useUiText();
  const translateStaticLabel = usePersianText();
  const [view, setView] = useState<"list" | "find">("list");
  const [query, setQuery] = useState("");
  const fileRef = useRef<HTMLInputElement>(null);

  const contacts = useContacts();
  const list = contacts.data ?? [];

  const saved = useMemo(
    () => new Set((contacts.data ?? []).map((c) => c.userId)),
    [contacts.data]
  );

  const search = useSearchUsers(query);
  const candidates = useMemo(
    () => (search.data ?? []).filter((u) => !saved.has(u.id)),
    [search.data, saved]
  );

  const addContact = useAddContact();
  const removeContact = useRemoveContact();
  const importContacts = useImportContacts();
  const createChat = useCreateChat();
  const updateContact = useUpdateContact();

  const [editId, setEditId] = useState<string | null>(null);
  const [editNick, setEditNick] = useState("");
  const [editNote, setEditNote] = useState("");

  const beginEdit = (c: ContactSummary) => {
    setEditId(c.userId);
    setEditNick(c.nickname ?? "");
    setEditNote(c.note ?? "");
  };
  const saveEdit = () => {
    if (!editId) return;
    updateContact.mutate(
      { userId: editId, nickname: editNick || undefined, note: editNote || undefined },
      {
        onSuccess: () => {
          setEditId(null);
          toastOk("Contact updated");
        },
        onError: (err) => toastInfo((err as Error)?.message || "Couldn't update that contact"),
      }
    );
  };
  const editorContact = list.find((c) => c.userId === editId) ?? null;

  const doMessage = (userId: string) => {
    if (createChat.isPending) return;
    createChat.mutate(userId, {
      onSuccess: (chat) => {
        onClose();
        onOpenChat(chat.id);
      },
      onError: (err) => toastInfo((err as Error)?.message || "Couldn't open that chat"),
    });
  };

  const doAdd = (userId: string) => {
    addContact.mutate(userId, {
      onError: (err) => toastInfo((err as Error)?.message || "Couldn't add that person"),
    });
  };

  const doRemove = (userId: string) => {
    removeContact.mutate(userId, {
      onError: (err) => toastInfo((err as Error)?.message || "Couldn't remove that contact"),
    });
  };

  const handleFile = async (file: File | null) => {
    if (!file) return;
    const text = await file.text().catch(() => "");
    const people = file.name.toLowerCase().endsWith(".vcf")
      ? parseVcf(text)
      : parseCsv(text);

    if (people.length === 0) {
      toastInfo("No email or username entries found in that file.");
      return;
    }
    importContacts.mutate(people, {
      onSuccess: (r) => {
        if (r.added === 0 && r.already === 0) {
          toastInfo(`None of those ${r.notFound} entries matched a MatChat account.`);
          return;
        }
        const parts = [
          r.added > 0 ? `${r.added} added` : null,
          r.already > 0 ? `${r.already} already saved` : null,
          r.notFound > 0 ? `${r.notFound} not on MatChat` : null,
        ].filter(Boolean);
        toastOk(parts.join(" · "));
      },
      onError: (err) => toastInfo((err as Error)?.message || "Import failed"),
    });
  };

  return (
    <div className="flex max-h-[86vh] flex-col overflow-hidden rounded-2xl">
      <div className="flex items-center gap-2 border-b border-line px-4 py-3">
        <button
          onClick={onClose}
          aria-label={translateStaticLabel("Close contacts")}
          className="flex h-8 w-8 items-center justify-center rounded-full text-mist transition-colors hover:bg-hover-2 hover:text-ink"
        >
          <BackGlyph />
        </button>
        <h2 className="flex-1 text-[16px] font-bold text-ink"><PersianText text={"Contacts"} /></h2>

        {/* Saved / Find toggle */}
        <div className="flex items-center gap-1 rounded-full bg-panel-2 p-1">
          <TabButton active={view === "list"} onClick={() => setView("list")}>
            Saved{list.length > 0 ? ` (${list.length})` : ""}
          </TabButton>
          <TabButton active={view === "find"} onClick={() => setView("find")}>
            <PersianText text={"Find"} />
          </TabButton>
        </div>
      </div>

      {view === "find" ? (
        <FindPeople
          query={query}
          setQuery={setQuery}
          candidates={candidates}
          tooShort={query.trim().length > 0 && query.trim().length < MIN_SEARCH_QUERY}
          searching={search.isFetching}
          busyAdd={addContact.isPending}
          onAdd={doAdd}
          onImportFile={handleFile}
          importing={importContacts.isPending}
          onPickFile={() => fileRef.current?.click()}
          fileRef={fileRef}
        />
      ) : (
        <div className="flex-1 overflow-y-auto p-2">
          {contacts.isLoading ? (
            // Same geometry as the rows below, so the panel does not jump when
            // the names land.
            <RowSkeletonList rows={7} avatarSize={40} />
          ) : list.length === 0 ? (
            <div className="flex flex-col items-center px-6 py-10 text-center">
              <div className="mb-3 flex h-14 w-14 items-center justify-center rounded-2xl bg-gradient-to-br from-accent/15 to-accent/5 text-accent">
                <UserPlusGlyph />
              </div>
              <p className="text-[15px] font-medium text-ink"><PersianText text={"No saved contacts yet"} /></p>
              <p className="mt-1 text-sm text-fog">
                <PersianText text={"Find people and add them, or import your address book to match who's already on MatChat."} />
              </p>
              <button
                onClick={() => setView("find")}
                className="mc-press mt-4 rounded-full bg-gradient-to-r from-accent to-accent-strong px-5 py-2 text-sm font-semibold text-white shadow-md hover:shadow-lg"
              >
                <PersianText text={"Add contacts"} />
              </button>
            </div>
          ) : (
            <>
              {editorContact && (
                <div className="mx-2 mb-2 rounded-2xl border border-accent/40 bg-panel-2 p-3">
                  <div className="mb-2 flex items-center justify-between">
                    <p className="text-sm font-semibold text-ink"><PersianText text={"Edit"} /> {editorContact.nickname || userLabel(editorContact)}</p>
                    <button onClick={() => setEditId(null)} className="text-xs text-fog hover:text-ink"><PersianText text={"Cancel"} /></button>
                  </div>
                  <input
                    value={editNick}
                    onChange={(e) => setEditNick(e.target.value.slice(0, 64))}
                    placeholder={translateStaticLabel("Nickname (shown instead of their name)")}
                    className="mc-input mb-2"
                  />
                  <input
                    value={editNote}
                    onChange={(e) => setEditNote(e.target.value.slice(0, 500))}
                    placeholder={translateStaticLabel("Private note")}
                    className="mc-input mb-2"
                  />
                  <button
                    onClick={saveEdit}
                    disabled={updateContact.isPending}
                    className="w-full rounded-lg bg-accent py-2 text-sm font-semibold text-white disabled:opacity-50"
                  >
                    {updateContact.isPending ? localizedUi("Saving…") : "Save"}
                  </button>
                </div>
              )}
              <ul className="overflow-hidden rounded-2xl border border-line bg-panel-2">
              {list.map((c) => {
                const presence = presenceLabel({ isOnline: c.isOnline, lastSeen: c.lastSeen });
                return (
                  <li
                    key={c.userId}
                    className="flex items-center gap-3 border-b border-line/60 px-3 py-2.5 last:border-b-0"
                  >
                    <Avatar
                      label={userLabel(c)}
                      src={c.image}
                      size={40}
                      online={c.isOnline}
                      presence={c.presence}
                      decoration={c.avatarDecoration}
                    />
                    <button
                      onClick={() => doMessage(c.userId)}
                      className="min-w-0 flex-1 text-start"
                      title="Message"
                    >
                      <span className="block truncate text-[14px] font-medium text-ink">
                        {c.nickname || userLabel(c)}
                        <OfficialMark id={c.userId} size={12} />
                        {c.nickname && c.nickname !== userLabel(c) ? (
                          <span className="ms-1.5 text-xs font-normal text-fog">{userLabel(c)}</span>
                        ) : null}
                      </span>
                      <span className="block truncate text-xs text-mist">
                        @{c.username} ·{" "}
                        <span className={presence.online ? "text-online" : ""}>{presence.text}</span>
                        {!c.nickname && c.chatId ? "" : !c.nickname ? " · no chat yet" : ""}
                      </span>
                      {c.note ? (
                        <span className="mt-0.5 block truncate text-xs italic text-fog">“{c.note}”</span>
                      ) : null}
                    </button>
                    <span className="flex shrink-0 items-center gap-0.5">
                      <button
                        onClick={() => beginEdit(c)}
                        aria-label={`Edit ${userLabel(c)}`}
                        title={translateStaticLabel("Edit nickname / note")}
                        className="rounded-lg p-2 text-fog transition-colors hover:bg-hover-2 hover:text-ink"
                      >
                        <PencilGlyph />
                      </button>
                      <button
                        onClick={() => doMessage(c.userId)}
                        disabled={createChat.isPending}
                        aria-label={`Message ${userLabel(c)}`}
                        title={c.chatId ? localizedUi("Open chat") : localizedUi("Start chat")}
                        className="rounded-lg p-2 text-accent transition-colors hover:bg-accent/12 disabled:opacity-50"
                      >
                        <MessageGlyph />
                      </button>
                      <button
                        onClick={() => doRemove(c.userId)}
                        disabled={removeContact.isPending}
                        aria-label={`Remove ${userLabel(c)}`}
                        title={translateStaticLabel("Remove contact")}
                        className="rounded-lg p-2 text-fog transition-colors hover:bg-danger/12 hover:text-danger disabled:opacity-50"
                      >
                        <TrashGlyph />
                      </button>
                    </span>
                  </li>
                );
              })}
              </ul>
              </>
          )}
        </div>
      )}

      <p className="border-t border-line/60 px-4 py-2 text-center text-[11px] text-fog">
        <PersianText text={"Saved contacts are just your bookmarks — they don't change who can see your last-seen."} />
      </p>
    </div>
  );
}

function FindPeople({
  query,
  setQuery,
  candidates,
  tooShort,
  searching,
  busyAdd,
  onAdd,
  onImportFile,
  importing,
  onPickFile,
  fileRef,
}: {
  query: string;
  setQuery: (q: string) => void;
  candidates: { id: string; username: string; name: string | null; displayName: string | null; image: string | null }[];
  tooShort: boolean;
  searching: boolean;
  busyAdd: boolean;
  onAdd: (userId: string) => void;
  onImportFile: (file: File | null) => void;
  importing: boolean;
  onPickFile: () => void;
  fileRef: React.RefObject<HTMLInputElement | null>;
}) {
  const localizedUi = useUiText();
  const translateStaticLabel = usePersianText();
  const term = query.trim();
  return (
    <div className="flex min-h-[260px] flex-1 flex-col p-2">
      <div className="p-1">
        <label className="flex items-center gap-2.5 rounded-2xl bg-panel-2 px-3.5 py-2.5 transition focus-within:ring-2 focus-within:ring-accent/60">
          <SearchGlyph />
          <input
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            dir="auto" placeholder={translateStaticLabel("Search by name or @username")}
            autoFocus
            className="w-full bg-transparent text-[15px] text-ink placeholder:text-fog"
            aria-label={translateStaticLabel("Search people to add")}
          />
        </label>
      </div>

      <div className="max-h-56 flex-1 overflow-y-auto">
        {tooShort ? (
          <p className="px-3 py-3 text-sm text-fog"><PersianText text={"Keep typing —"} /> {MIN_SEARCH_QUERY}<PersianText text={"+ characters…"} /></p>
        ) : candidates.length > 0 ? (
          <ul>
            {candidates.map((u) => (
              <li key={u.id}>
                <button
                  onClick={() => onAdd(u.id)}
                  disabled={busyAdd}
                  className="flex w-full items-center gap-2.5 rounded-xl px-2 py-1.5 text-start transition-colors hover:bg-hover-2 disabled:opacity-60"
                >
                  <Avatar label={userLabel(u)} src={u.image} size={36} />
                  <span className="min-w-0 flex-1">
                    <span className="flex items-center gap-1 truncate text-[14px] text-ink">
                      {userLabel(u)}
                      <OfficialMark id={u.id} size={12} />
                    </span>
                    <span className="block truncate text-xs text-mist">@{u.username}</span>
                  </span>
                  <span className="rounded-full bg-accent px-3 py-1 text-xs font-semibold text-white shadow-sm transition-transform hover:scale-105">
                    <PersianText text={"Add"} />
                  </span>
                </button>
              </li>
            ))}
          </ul>
        ) : term.length >= MIN_SEARCH_QUERY ? (
          searching ? (
            <p className="px-3 py-3 text-sm text-fog"><PersianText text={"Searching…"} /></p>
          ) : (
            <p className="px-3 py-3 text-sm text-fog"><PersianText text={"No one else found. Everyone on MatChat already saved?"} /></p>
          )
        ) : term.length === 0 ? (
          <p className="px-3 py-4 text-center text-sm text-fog">
            <PersianText text={"Search for a MatChat account to add, or import your address book below."} />
          </p>
        ) : null}
      </div>

      {/* Import */}
      <div className="mt-2 border-t border-line p-3">
        <button
          onClick={onPickFile}
          disabled={importing}
          className="flex w-full items-center gap-3 rounded-xl border border-line bg-panel-2 px-3 py-2.5 text-start transition-colors hover:bg-hover disabled:opacity-60"
        >
          <span className="flex h-9 w-9 items-center justify-center rounded-xl bg-accent/12 text-accent">
            {importing ? <Spinner /> : <UploadGlyph />}
          </span>
          <span className="min-w-0 flex-1">
            <span className="block text-[14px] font-medium text-ink">
              {importing ? localizedUi("Importing…") : localizedUi("Sync address book")}
            </span>
            <span className="block text-xs text-fog"><PersianText text={"Import a .vcf or .csv — we match the people on MatChat"} /></span>
          </span>
        </button>
        <input
          ref={fileRef}
          type="file"
          accept=".vcf,.csv,text/vcard,text/csv"
          className="hidden"
          onChange={(e) => {
            onImportFile(e.target.files?.[0] ?? null);
            e.target.value = "";
          }}
        />
      </div>
    </div>
  );
}

function TabButton({
  active,
  onClick,
  children,
}: {
  active: boolean;
  onClick: () => void;
  children: React.ReactNode;
}) {
  return (
    <button
      onClick={onClick}
      className={`rounded-full px-3 py-1 text-xs font-semibold transition-colors ${
        active ? "bg-accent text-white shadow-sm" : "text-mist hover:text-ink hover:bg-hover"
      }`}
    >
      {children}
    </button>
  );
}

/**
 * Pull email + username out of a vCard. vCards don't carry usernames, so most
 * rows yield an email only — matched against account emails. Handles the many
 * line-ending quirks by normalising first.
 */
export function parseVcf(text: string): ImportPersonPayload[] {
  const people: ImportPersonPayload[] = [];
  const norm = text.replace(/\r\n/g, "\n").replace(/\r/g, "\n");

  const cards = norm.split(/^END:VCARD/im);
  for (const card of cards) {
    if (!/BEGIN:VCARD/i.test(card)) continue;
    const emails = card
      .split("\n")
      .filter((l) => /^EMAIL/i.test(l.trim()))
      .map((l) => l.trim().replace(/^EMAIL[^:]*:/i, "").trim())
      .filter(Boolean);
    if (emails.length === 0) continue;
    people.push({ email: emails[0] });
  }
  return people;
}

/**
 * Parse a CSV with email and/or username columns. Header is auto-detected (a
 * first row whose cells mention email/username). Google-Contacts-style headers
 * (e.g. "E-mail 1 - Value") are matched loosely.
 */
export function parseCsv(text: string): ImportPersonPayload[] {
  const rows = text
    .replace(/\r\n/g, "\n")
    .replace(/\r/g, "\n")
    .split("\n")
    .map((l) => parseCsvLine(l))
    .filter((r) => r.length > 0);
  if (rows.length === 0) return [];

  const norm = (s: string) => s.toLowerCase().replace(/['"–-]/g, " ").replace(/\s+/g, " ").trim();

  const headerLooksLike = rows[0].some((c) => {
    const h = norm(c);
    return h.includes("email") || h.includes("e mail") || h.includes("username") || h.includes("user name") || h.includes("handle");
  });

  const people: ImportPersonPayload[] = [];
  const dataRows = headerLooksLike ? rows.slice(1) : rows;

  for (const row of dataRows) {
    const entry: ImportPersonPayload = {};
    const emailCol = row.find((cell) => norm(cell).includes("email"));
    if (emailCol) entry.email = emailCol.trim();
    else {
      // No email-looking value: fall back to a bare username / email heuristic.
      const cell = row[0]?.trim();
      if (!cell) continue;
      if (cell.includes("@") && cell.includes(".")) entry.email = cell;
      else entry.username = cell.replace(/^@/, "");
    }
    if (entry.email || entry.username) people.push(entry);
  }
  return people;
}

/** Minimal CSV line splitter that respects double-quoted fields. */
function parseCsvLine(line: string): string[] {
  const out: string[] = [];
  let cur = "";
  let inQuotes = false;
  for (let i = 0; i < line.length; i++) {
    const ch = line[i];
    if (ch === '"') {
      if (inQuotes && line[i + 1] === '"') {
        cur += '"';
        i++;
      } else {
        inQuotes = !inQuotes;
      }
    } else if (ch === "," && !inQuotes) {
      out.push(cur);
      cur = "";
    } else {
      cur += ch;
    }
  }
  out.push(cur);
  return out;
}

function Spinner() {
  return <span className="h-4 w-4 animate-spin rounded-full border-2 border-accent border-t-transparent" />;
}
function BackGlyph() {
  return (
    <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round">
      <path d="M15 18l-6-6 6-6" />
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
function UploadGlyph() {
  return (
    <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
      <path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4" />
      <path d="m17 8-5-5-5 5M12 3v12" />
    </svg>
  );
}
function UserPlusGlyph() {
  return (
    <svg width="26" height="26" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
      <path d="M16 21v-2a4 4 0 0 0-4-4H6a4 4 0 0 0-4 4v2" />
      <circle cx="9" cy="7" r="4" />
      <path d="M19 8v6M22 11h-6" />
    </svg>
  );
}
function MessageGlyph() {
  return (
    <svg width="17" height="17" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
      <path d="M21 15a2 2 0 0 1-2 2H7l-4 4V5a2 2 0 0 1 2-2h14a2 2 0 0 1 2 2z" />
    </svg>
  );
}
function TrashGlyph() {
  return (
    <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
      <path d="M3 6h18" />
      <path d="M8 6V4h8v2" />
      <path d="M19 6l-1 14H6L5 6" />
    </svg>
  );
}

function PencilGlyph() {
  return (
    <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
      <path d="M17 3a2.85 2.83 0 1 1 4 4L7.5 20.5 2 22l1.5-5.5Z" />
    </svg>
  );
}
