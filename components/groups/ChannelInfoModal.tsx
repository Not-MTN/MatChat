"use client";
import { useT as useUiText } from "@/lib/i18n";
import { Trans as PersianText, useT as usePersianText } from "@/lib/i18n";
import React, { useState } from "react";
import { toastBad, toastInfo, toastOk } from "@/lib/ui-toast";
import {
  useAddChannelMembers,
  useChannelDetail,
  useDeleteChat,
  useRestoreChatToList,
  useMe,
  useRemoveChannelMember,
  useRenameChannel,
  useSearchUsers,
  useSetChannelMemberRole,
  useUpdateChannel,
} from "@/lib/chat-queries";
import {
  MAX_CHANNEL_MEMBERS,
  MAX_GROUP_DESCRIPTION,
  MAX_GROUP_NAME,
  MIN_SEARCH_QUERY,
} from "@/lib/constants";
import { InviteLinks } from "@/components/groups/InviteLinks";
import { userLabel } from "@/lib/chat-format";
import { Avatar } from "@/components/ui/Avatar";
import { Modal } from "@/components/ui/Modal";

/**
 * Channel info — subscribers, roles and management. The owner (the only person
 * who can post) can rename the channel, add subscribers and remove them; a
 * subscriber can unsubscribe.
 */
export function ChannelInfoModal({
  open,
  chatId,
  onClose,
  onLeft,
  onOpenProfile,
}: {
  open: boolean;
  chatId: string | null;
  onClose: () => void;
  onLeft: (chatId: string) => void;
  onOpenProfile?: (userId: string) => void;
}) {
  return (
    <Modal open={open} onClose={onClose} size="md">
      {open && chatId && (
        <Body chatId={chatId} onClose={onClose} onLeft={onLeft} onOpenProfile={onOpenProfile} />
      )}
    </Modal>
  );
}

function Body({
  chatId,
  onClose,
  onLeft,
  onOpenProfile,
}: {
  chatId: string;
  onClose: () => void;
  onLeft: (chatId: string) => void;
  onOpenProfile?: (userId: string) => void;
}) {
  const localizedUi = useUiText();
  const translateStaticLabel = usePersianText();
  const { data: me } = useMe();
  const myId = me?.id ?? null;

  const detail = useChannelDetail(chatId);
  const channel = detail.data ?? null;

  const remove = useRemoveChannelMember(chatId);
  const rejoin = useRestoreChatToList();
  const add = useAddChannelMembers(chatId);
  const rename = useRenameChannel(chatId);
  const deleteChannel = useDeleteChat("channel");
  const updateChannel = useUpdateChannel(chatId);
  const setRole = useSetChannelMemberRole(chatId);

  const [editingDesc, setEditingDesc] = useState(false);
  const [descDraft, setDescDraft] = useState("");
  const [descSaving, setDescSaving] = useState(false);

  const [confirmDelete, setConfirmDelete] = useState(false);

  const [editingName, setEditingName] = useState(false);
  const [nameDraft, setNameDraft] = useState("");
  const [nameSaving, setNameSaving] = useState(false);

  const [addOpen, setAddOpen] = useState(false);
  const [addQuery, setAddQuery] = useState("");
  const addSearch = useSearchUsers(addQuery);

  const myRole = channel?.myRole ?? null;
  const owner = myRole === "owner";
  const memberIds = channel ? new Set(channel.members.map((m) => m.userId)) : new Set<string>();
  const maxOthers = MAX_CHANNEL_MEMBERS - (channel?.members.length ?? 1);
  const candidates = (addSearch.data ?? []).filter((u) => !memberIds.has(u.id) && u.id !== myId);

  const beginRename = () => {
    if (!channel) return;
    setNameDraft(channel.name);
    setEditingName(true);
  };
  const saveRename = () => {
    const name = nameDraft.trim();
    if (!channel || !name) return;
    setNameSaving(true);
    rename.mutate(name, {
      onSuccess: () => {
        setEditingName(false);
        setNameSaving(false);
        toastOk("Channel renamed");
      },
      onError: (err) => {
        setNameSaving(false);
        toastInfo((err as Error)?.message || "Couldn't rename the channel");
      },
    });
  };

  const doRemove = (userId: string, label: string) => {
    remove.mutate(userId, {
      onSuccess: () => toastOk(`${label} removed`),
      onError: (err) => toastInfo((err as Error)?.message || "Couldn't remove that subscriber"),
    });
  };

  const doAdd = (u: { id: string; username: string; name: string | null; displayName: string | null; image: string | null }) => {
    if (maxOthers <= 0) {
      toastInfo(`This channel is full (${MAX_CHANNEL_MEMBERS} people)`);
      return;
    }
    add.mutate([u.id], {
      onSuccess: () => toastOk(`${userLabel(u)} added`),
      onError: (err) => toastInfo((err as Error)?.message || "Couldn't add that person"),
    });
  };

  const beginDescription = () => {
    if (!channel) return;
    setDescDraft(channel.description ?? "");
    setEditingDesc(true);
  };
  const saveDescription = () => {
    const next = descDraft.trim();
    setDescSaving(true);
    updateChannel.mutate(
      { description: next ? next : null },
      {
        onSuccess: () => {
          setDescSaving(false);
          setEditingDesc(false);
          toastOk("Description updated");
        },
        onError: (err) => {
          setDescSaving(false);
          toastInfo((err as Error)?.message || "Couldn't update the description");
        },
      }
    );
  };
  const toggleVisibility = (isPublic: boolean) => {
    updateChannel.mutate(
      { isPublic },
      {
        onSuccess: () =>
          toastOk(isPublic ? "Channel is now public" : "Channel is now private"),
        onError: (err) => toastInfo((err as Error)?.message || "Couldn't change visibility"),
      }
    );
  };

  const doSetRole = (userId: string, role: "admin" | "member") => {
    setRole.mutate(
      { userId, role },
      {
        onSuccess: () =>
          toastOk(role === "admin" ? "Now an admin — they can post" : "Posting rights removed"),
        onError: (err) => toastInfo((err as Error)?.message || "Couldn't change that role"),
      }
    );
  };

  const doLeave = () => {
    if (!myId || !channel) return;
    const name = channel.name || "the channel";
    remove.mutate(myId, {
      onSuccess: () => {
        onLeft(channel.id);
        toastInfo(`Unsubscribed from ${name}`, {
          description: "Its posts will stop arriving.",
          action: { label: "Undo", onClick: () => rejoin.mutate(channel.id) },
        });
      },
      onError: (err) => toastInfo((err as Error)?.message || "Couldn't unsubscribe"),
    });
  };

  const doDelete = () => {
    if (!channel) return;
    deleteChannel.mutate(channel.id, {
      onSuccess: () => {
        toastOk("Channel deleted");
        onLeft(channel.id);
      },
      onError: (err) => toastBad((err as Error)?.message || "Couldn't delete the channel"),
    });
  };

  return (
    <div className="flex max-h-[86vh] flex-col overflow-hidden rounded-2xl">
      <div className="flex items-center gap-3 border-b border-line/60 px-4 py-3">
        <button onClick={onClose} aria-label={translateStaticLabel("Close")} className="flex h-8 w-8 items-center justify-center rounded-full text-mist transition-colors hover:bg-hover-2 hover:text-ink">
          <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round"><path d="M15 18l-6-6 6-6" /></svg>
        </button>
        <h2 className="text-[16px] font-bold text-ink"><PersianText text={"Channel info"} /></h2>
      </div>

      <div className="flex-1 overflow-y-auto p-4">
        {detail.isLoading ? (
          <div className="py-10 text-center text-sm text-fog"><PersianText text={"Loading channel…"} /></div>
        ) : detail.isError || !channel ? (
          <div className="py-10 text-center text-sm text-fog"><PersianText text={"This channel isn't available anymore."} /></div>
        ) : (
          <>
            <div className="mb-5 flex flex-col items-center">
              <div className="relative">
                <Avatar label={channel.name || "Channel"} size={92} rounded="2xl" />
                {owner && (
                  <button onClick={beginRename} title={translateStaticLabel("Edit name")} aria-label={translateStaticLabel("Edit channel name")} className="absolute -bottom-0 -end-0 flex h-8 w-8 items-center justify-center rounded-full border border-line bg-panel text-mist shadow transition-colors hover:text-ink">
                    <PencilGlyph />
                  </button>
                )}
              </div>

              {editingName ? (
                <div className="mt-3 w-full max-w-xs">
                  <input value={nameDraft} onChange={(e) => setNameDraft(e.target.value.slice(0, MAX_GROUP_NAME))} autoFocus className="mc-input text-center" onKeyDown={(e) => e.key === "Enter" && saveRename()} />
                  <div className="mt-2 flex justify-center gap-2">
                    <button onClick={() => setEditingName(false)} className="rounded-lg px-3 py-1.5 text-sm text-mist hover:bg-hover-2"><PersianText text={"Cancel"} /></button>
                    <button onClick={saveRename} disabled={nameSaving || !nameDraft.trim()} className="rounded-lg bg-accent px-4 py-1.5 text-sm font-semibold text-white disabled:opacity-50">{nameSaving ? localizedUi("Saving…") : "Save"}</button>
                  </div>
                </div>
              ) : (
                <>
                  <h2 className="mt-3 max-w-xs truncate text-center text-xl font-bold text-ink">{channel.name}</h2>
                  <p className="text-[13px] text-mist">
                    {channel.members.length} {channel.members.length === 1 ? "subscriber" : "subscribers"}
                    {owner ? " · you broadcast" : " · subscriber"}
                  </p>
                  {channel.description ? (
                    <p className="mt-2 max-w-sm whitespace-pre-wrap text-center text-sm leading-relaxed text-mist">{channel.description}</p>
                  ) : null}
                </>
              )}
            </div>

            <section className="mb-5 rounded-2xl border border-line/60 bg-panel-2/80 px-4 py-3">
              <div className="flex items-center justify-between">
                <h3 className="text-[13px] font-semibold uppercase tracking-wide text-fog"><PersianText text={"About"} /></h3>
                {owner && !editingDesc && (
                  <button
                    onClick={beginDescription}
                    className="rounded-lg px-2 py-1 text-xs font-semibold text-accent transition-colors hover:bg-accent/12"
                  >
                    {channel.description ? "Edit" : "Add"}
                  </button>
                )}
              </div>
              {editingDesc ? (
                <div className="mt-2">
                  <textarea
                    value={descDraft}
                    onChange={(e) => setDescDraft(e.target.value.slice(0, MAX_GROUP_DESCRIPTION))}
                    rows={3}
                    autoFocus
                    placeholder={translateStaticLabel("What do you broadcast here?")}
                    className="mc-input w-full resize-none"
                  />
                  <div className="mt-1 flex items-center justify-between">
                    <span className="text-[11px] text-fog">
                      {descDraft.length}/{MAX_GROUP_DESCRIPTION}
                    </span>
                    <span className="flex gap-2">
                      <button
                        onClick={() => setEditingDesc(false)}
                        className="rounded-lg px-3 py-1.5 text-sm text-mist hover:bg-hover-2"
                      >
                        <PersianText text={"Cancel"} />
                      </button>
                      <button
                        onClick={saveDescription}
                        disabled={descSaving}
                        className="rounded-lg bg-accent px-4 py-1.5 text-sm font-semibold text-white disabled:opacity-50"
                      >
                        {descSaving ? localizedUi("Saving…") : "Save"}
                      </button>
                    </span>
                  </div>
                </div>
              ) : (
                <p className="mt-1.5 whitespace-pre-wrap text-[14px] leading-relaxed text-mist">
                  {channel.description || <span className="text-fog"><PersianText text={"No description yet."} /></span>}
                </p>
              )}
            </section>

            {owner && (
              <section className="mb-5 overflow-hidden rounded-2xl border border-line/60 bg-panel-2/80">
                <h3 className="px-4 pt-3 text-[13px] font-semibold uppercase tracking-wide text-fog">
                  <PersianText text={"Visibility"} />
                </h3>
                <label className="flex cursor-pointer items-start gap-3 px-4 py-3 transition-colors hover:bg-hover">
                  <input
                    type="checkbox"
                    checked={channel.isPublic !== false}
                    disabled={updateChannel.isPending}
                    onChange={(e) => toggleVisibility(e.target.checked)}
                    className="mt-0.5 h-4 w-4 shrink-0 accent-accent disabled:opacity-50"
                  />
                  <span className="min-w-0 flex-1">
                    <span className="block text-[15px] text-ink"><PersianText text={"Public channel"} /></span>
                    <span className="block text-xs text-fog">
                      {channel.isPublic !== false
                        ? localizedUi("Listed in Discover — anyone can find and join it.")
                        : localizedUi("Hidden from Discover — reachable by invite link only.")}
                    </span>
                  </span>
                </label>
              </section>
            )}

            {owner && <InviteLinks chatId={chatId} kind="channel" />}

            {owner && (
              <div className="mb-5 overflow-hidden rounded-2xl border border-line/60 bg-panel-2/80">
                <button onClick={() => setAddOpen((v) => !v)} className="flex w-full items-center gap-3 px-4 py-3 text-start transition-colors hover:bg-hover">
                  <span className="flex h-9 w-9 items-center justify-center rounded-xl bg-accent/12 text-accent"><AddGlyph /></span>
                  <span className="flex-1">
                    <span className="block text-[15px] font-medium text-ink"><PersianText text={"Add subscribers"} /></span>
                    <span className="block text-xs text-fog"><PersianText text={"Grow your audience"} /></span>
                  </span>
                  <span className={`text-fog transition-transform ${addOpen ? "rotate-90" : ""}`}>
                    <svg className="rtl-mirror" width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round"><path d="m9 18 6-6-6-6" /></svg>
                  </span>
                </button>
                {addOpen && (
                  <div className="border-t border-line/60 p-3">
                    <input value={addQuery} onChange={(e) => setAddQuery(e.target.value)} dir="auto" placeholder={translateStaticLabel("Search people to add")} autoFocus className="mc-input mb-2" />
                    {addQuery.trim().length > 0 && addQuery.trim().length < MIN_SEARCH_QUERY ? (
                      <p className="px-1 py-1 text-xs text-fog"><PersianText text={"Keep typing…"} /></p>
                    ) : maxOthers <= 0 ? (
                      <p className="px-1 py-1 text-xs text-fog"><PersianText text={"Channel is full."} /></p>
                    ) : candidates.length > 0 ? (
                      <ul className="max-h-48 overflow-y-auto">
                        {candidates.map((u) => (
                          <li key={u.id}>
                            <button onClick={() => doAdd(u)} className="flex w-full items-center gap-2.5 rounded-lg px-2 py-1.5 text-start hover:bg-hover-2">
                              <Avatar label={userLabel(u)} src={u.image} size={30} />
                              <span className="min-w-0 flex-1">
                                <span className="block truncate text-sm text-ink">{userLabel(u)}</span>
                                <span className="block truncate text-xs text-mist">@{u.username}</span>
                              </span>
                              <span className="rounded-full bg-accent px-2.5 py-1 text-xs font-semibold text-white"><PersianText text={"Add"} /></span>
                            </button>
                          </li>
                        ))}
                      </ul>
                    ) : addQuery.trim().length >= MIN_SEARCH_QUERY ? (
                      <p className="px-1 py-1 text-xs text-fog"><PersianText text={"No one new found."} /></p>
                    ) : (
                      <p className="px-1 py-1 text-xs text-fog"><PersianText text={"Type a name to search."} /></p>
                    )}
                  </div>
                )}
              </div>
            )}

            <h3 className="mb-2 px-1 text-xs font-semibold uppercase tracking-wide text-fog"><PersianText text={"Subscribers"} /></h3>
            <ul className="overflow-hidden rounded-2xl border border-line/60 bg-panel-2/80">
              {channel.members.map((m) => {
                const isMe = m.userId === myId;
                const isOwnerRow = m.role === "owner";
                const openable = onOpenProfile && !isMe;
                return (
                  <li key={m.userId} className="flex items-center border-b border-line/60 px-3 py-2.5 last:border-b-0">
                    <button
                      onClick={openable ? () => onOpenProfile!(m.userId) : undefined}
                      disabled={!openable}
                      aria-label={openable ? `View ${userLabel(m)}'s profile` : undefined}
                      className="group flex min-w-0 flex-1 items-center gap-3 rounded-lg text-start disabled:cursor-default"
                    >
                      <Avatar label={userLabel(m)} src={m.image} size={40} />
                      <span className="min-w-0 flex-1">
                        <span className="flex items-center gap-2">
                          <span className="truncate text-[14px] font-medium text-ink">{userLabel(m)}</span>
                          {isMe && <span className="text-xs text-mist"><PersianText text={"(you)"} /></span>}
                          {isOwnerRow && (
                            <span className="rounded-md bg-amber-400/15 px-1.5 py-0.5 text-[10px] font-bold uppercase tracking-wide text-amber-300"><PersianText text={"Owner"} /></span>
                          )}
                          {m.role === "admin" && (
                            <span className="rounded-md bg-accent/15 px-1.5 py-0.5 text-[10px] font-bold uppercase tracking-wide text-accent"><PersianText text={"Admin"} /></span>
                          )}
                        </span>
                        <span className="block truncate text-xs text-mist">@{m.username}</span>
                      </span>
                      {openable ? (
                        <ChevronGlyph className="shrink-0 text-fog opacity-0 transition-opacity group-hover:opacity-100" />
                      ) : null}
                    </button>
                    <span className="flex shrink-0 items-center gap-1.5">
                      {owner && !isMe && !isOwnerRow && (
                        <button
                          onClick={() => doSetRole(m.userId, m.role === "admin" ? "member" : "admin")}
                          disabled={setRole.isPending}
                          className="rounded-lg px-2 py-1 text-xs font-semibold text-accent transition-colors hover:bg-accent/12 disabled:opacity-50"
                          title={
                            m.role === "admin"
                              ? localizedUi("Remove posting rights")
                              : localizedUi("Let this person broadcast too")
                          }
                        >
                          {m.role === "admin" ? "Demote" : "Make admin"}
                        </button>
                      )}
                      {owner && !isMe && !isOwnerRow && (
                        <button onClick={() => doRemove(m.userId, userLabel(m))} disabled={remove.isPending} className="rounded-lg p-2 text-fog transition-colors hover:bg-danger/12 hover:text-danger disabled:opacity-50" aria-label={`Remove ${userLabel(m)}`} title={translateStaticLabel("Remove from channel")}>
                          <TrashGlyph />
                        </button>
                      )}
                    </span>
                  </li>
                );
              })}
            </ul>

            {myRole === "member" && (
              <div className="mt-4">
                {/*
                 * 7.9 — unsubscribing is reversible, so it does not get a
                 * dialog: the sheet closes, and the toast offers the one thing
                 * the user might want next, for as long as they might want it.
                 */}
                <button onClick={doLeave} disabled={remove.isPending} className="w-full rounded-xl border border-danger/40 py-2.5 text-[14px] font-semibold text-danger transition-colors hover:bg-danger/10 disabled:opacity-50">
                  {remove.isPending ? localizedUi("Unsubscribing…") : localizedUi("Unsubscribe")}
                </button>
              </div>
            )}

            {owner && (
              <div className="mt-4">
                <button
                  onClick={() => (confirmDelete ? doDelete() : setConfirmDelete(true))}
                  disabled={deleteChannel.isPending}
                  className={`w-full rounded-xl py-2.5 text-[14px] font-semibold transition-colors disabled:opacity-50 ${
                    confirmDelete
                      ? "bg-danger text-white hover:bg-danger/90"
                      : "border border-danger/40 text-danger hover:bg-danger/10"
                  }`}
                >
                  {deleteChannel.isPending ? localizedUi("Deleting…") : confirmDelete ? localizedUi("Confirm — delete channel?") : localizedUi("Delete channel")}
                </button>
                <p className="mt-1.5 px-1 text-center text-xs text-fog">
                  <PersianText text={"Removes the channel and all its posts for every subscriber."} />
                </p>
              </div>
            )}
          </>
        )}
      </div>
    </div>
  );
}

function AddGlyph() {
  return (
    <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
      <path d="M16 21v-2a4 4 0 0 0-4-4H6a4 4 0 0 0-4 4v2" />
      <circle cx="9" cy="7" r="4" />
      <path d="M19 8v6M22 11h-6" />
    </svg>
  );
}
function PencilGlyph() {
  return (
    <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round"><path d="M17 3a2.85 2.83 0 1 1 4 4L7.5 20.5 2 22l1.5-5.5Z" /></svg>
  );
}
function TrashGlyph() {
  return (
    <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round"><path d="M3 6h18" /><path d="M8 6V4h8v2" /><path d="M19 6l-1 14H6L5 6" /></svg>
  );
}
function ChevronGlyph({ className }: { className?: string }) {
  return (
    <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round" className={`${className ?? ""} rtl-mirror`}>
      <path d="m9 18 6-6-6-6" />
    </svg>
  );
}
