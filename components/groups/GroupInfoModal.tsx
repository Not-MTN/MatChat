"use client";
import React, { useState } from "react";
import { toast } from "sonner";
import {
  useAddMembers,
  useCreateInvite,
  useDeleteChat,
  useGroupDetail,
  useGroupInvites,
  useMe,
  useRemoveMember,
  useRenameGroup,
  useRevokeInvite,
  useSearchUsers,
  useSetMemberRole,
  useUpdateGroup,
} from "@/lib/chat-queries";
import {
  MAX_GROUP_DESCRIPTION,
  MAX_GROUP_MEMBERS,
  MAX_GROUP_NAME,
  MIN_SEARCH_QUERY,
} from "@/lib/constants";
import { userLabel } from "@/lib/chat-format";
import type { ChatInvite } from "@/lib/chat-format";
import { Avatar } from "@/components/ui/Avatar";
import { Modal } from "@/components/ui/Modal";

/**
 * Group info — members, roles and management. The owner can rename the group,
 * add people and remove members; anyone can leave (the owner leaving transfers
 * ownership to the longest-serving remaining member).
 *
 * The body mounts only while `open`, so its local state (rename, add-people,
 * leave confirmation) is fresh each time it's opened.
 */
export function GroupInfoModal({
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
  const { data: me } = useMe();
  const myId = me?.id ?? null;

  const detail = useGroupDetail(chatId);
  const group = detail.data ?? null;

  const removeMember = useRemoveMember(chatId);
  const addMembers = useAddMembers(chatId);
  const renameGroup = useRenameGroup(chatId);
  const setRole = useSetMemberRole(chatId);
  const deleteChat = useDeleteChat("group");
  const updateGroup = useUpdateGroup(chatId);

  const [editingName, setEditingName] = useState(false);
  const [nameDraft, setNameDraft] = useState("");
  const [nameSaving, setNameSaving] = useState(false);

  const [addOpen, setAddOpen] = useState(false);
  const [addQuery, setAddQuery] = useState("");
  const addSearch = useSearchUsers(addQuery);

  const [confirmLeave, setConfirmLeave] = useState(false);
  const [confirmDelete, setConfirmDelete] = useState(false);

  const [editingDesc, setEditingDesc] = useState(false);
  const [descDraft, setDescDraft] = useState("");
  const [descSaving, setDescSaving] = useState(false);

  const myRole = group?.myRole ?? null;
  const owner = myRole === "owner";
  const admin = myRole === "admin";
  // The owner may loosen editing to ordinary members; moderators always may.
  const canEdit = owner || admin || !!group?.allowMembersEdit;
  const canInvite = canEdit;
  const memberIds = group ? new Set(group.members.map((m) => m.userId)) : new Set<string>();
  const maxOthers = MAX_GROUP_MEMBERS - (group?.members.length ?? 1);
  const candidates = (addSearch.data ?? []).filter((u) => !memberIds.has(u.id) && u.id !== myId);

  const beginRename = () => {
    if (!group) return;
    setNameDraft(group.name);
    setEditingName(true);
  };
  const saveRename = () => {
    const name = nameDraft.trim();
    if (!group || !name) return;
    setNameSaving(true);
    renameGroup.mutate(name, {
      onSuccess: () => {
        setEditingName(false);
        setNameSaving(false);
        toast.success("Group renamed");
      },
      onError: (err) => {
        setNameSaving(false);
        toast((err as Error)?.message || "Couldn't rename the group");
      },
    });
  };

  const beginDescription = () => {
    if (!group) return;
    setDescDraft(group.description ?? "");
    setEditingDesc(true);
  };
  const saveDescription = () => {
    if (!group) return;
    const next = descDraft.trim();
    setDescSaving(true);
    updateGroup.mutate(
      { description: next ? next : null },
      {
        onSuccess: () => {
          setDescSaving(false);
          setEditingDesc(false);
          toast.success("Description updated");
        },
        onError: (err) => {
          setDescSaving(false);
          toast((err as Error)?.message || "Couldn't update the description");
        },
      }
    );
  };

  const togglePermission = (field: "onlyAdminsPost" | "allowMembersEdit", value: boolean) => {
    updateGroup.mutate(
      { [field]: value },
      { onError: (err) => toast((err as Error)?.message || "Couldn't change that setting") }
    );
  };

  const doRemove = (memberId: string, memberName: string) => {
    removeMember.mutate(memberId, {
      onSuccess: () => toast.success(`${memberName} removed`),
      onError: (err) => toast((err as Error)?.message || "Couldn't remove that member"),
    });
  };

  const doAdd = (u: { id: string; username: string; name: string | null; displayName: string | null; image: string | null }) => {
    if (maxOthers <= 0) {
      toast(`This group is full (${MAX_GROUP_MEMBERS} people)`);
      return;
    }
    addMembers.mutate([u.id], {
      onSuccess: () => toast.success(`${userLabel(u)} added`),
      onError: (err) => toast((err as Error)?.message || "Couldn't add that person"),
    });
  };

  const doLeave = () => {
    if (!myId || !group) return;
    removeMember.mutate(myId, {
      onSuccess: () => onLeft(group.id),
      onError: (err) => toast((err as Error)?.message || "Couldn't leave the group"),
    });
  };

  const doSetRole = (memberId: string, memberName: string, role: "admin" | "member") => {
    setRole.mutate(
      { memberId, role },
      {
        onSuccess: () =>
          toast.success(role === "admin" ? `${memberName} is now an admin` : `${memberName} is no longer an admin`),
        onError: (err) => toast((err as Error)?.message || "Couldn't change that role"),
      }
    );
  };

  const doDelete = () => {
    if (!group) return;
    deleteChat.mutate(group.id, {
      onSuccess: () => {
        toast.success("Group deleted");
        onLeft(group.id);
      },
      onError: (err) => toast.error((err as Error)?.message || "Couldn't delete the group"),
    });
  };

  // Only the owner can manage roles / remove admins; admins manage members.
  const canManageMember = (roleOfTarget: string) =>
    owner || (admin && roleOfTarget !== "admin" && roleOfTarget !== "owner");

  return (
    <div className="flex max-h-[86vh] flex-col overflow-hidden rounded-2xl">
      <div className="flex items-center gap-3 border-b border-line px-4 py-3">
        <button onClick={onClose} aria-label="Close" className="flex h-8 w-8 items-center justify-center rounded-full text-mist transition-colors hover:bg-white/[0.06] hover:text-ink">
          <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round"><path d="M15 18l-6-6 6-6" /></svg>
        </button>
        <h2 className="text-[16px] font-bold text-ink">Group info</h2>
      </div>

      <div className="flex-1 overflow-y-auto p-4">
        {detail.isLoading ? (
          <div className="py-10 text-center text-sm text-fog">Loading group…</div>
        ) : detail.isError || !group ? (
          <div className="py-10 text-center text-sm text-fog">This group isn&apos;t available anymore.</div>
        ) : (
          <>
            <div className="mb-5 flex flex-col items-center">
              <div className="relative">
                <Avatar label={group.name || "Group"} size={92} rounded="2xl" />
                {owner && (
                  <button
                    onClick={beginRename}
                    title="Edit name"
                    aria-label="Edit group name"
                    className="absolute -bottom-0 -right-0 flex h-8 w-8 items-center justify-center rounded-full border border-line bg-panel text-mist shadow transition-colors hover:text-ink"
                  >
                    <PencilGlyph />
                  </button>
                )}
              </div>

              {editingName ? (
                <div className="mt-3 w-full max-w-xs">
                  <input
                    value={nameDraft}
                    onChange={(e) => setNameDraft(e.target.value.slice(0, MAX_GROUP_NAME))}
                    autoFocus
                    className="mc-input text-center"
                    onKeyDown={(e) => e.key === "Enter" && saveRename()}
                  />
                  <div className="mt-2 flex justify-center gap-2">
                    <button onClick={() => setEditingName(false)} className="rounded-lg px-3 py-1.5 text-sm text-mist hover:bg-white/[0.05]">
                      Cancel
                    </button>
                    <button onClick={saveRename} disabled={nameSaving || !nameDraft.trim()} className="rounded-lg bg-accent px-4 py-1.5 text-sm font-semibold text-white disabled:opacity-50">
                      {nameSaving ? "Saving…" : "Save"}
                    </button>
                  </div>
                </div>
              ) : (
                <>
                  <h2 className="mt-3 max-w-xs truncate text-center text-xl font-bold text-ink">{group.name}</h2>
                  <p className="text-[13px] text-mist">
                    {group.members.length} {group.members.length === 1 ? "member" : "members"}
                    {owner ? " · you're the owner" : myRole === "admin" ? " · admin" : myRole === "member" ? " · member" : ""}
                  </p>
                </>
              )}
            </div>

            <section className="mb-5 rounded-2xl border border-line bg-panel-2 px-4 py-3">
              <div className="flex items-center justify-between">
                <h3 className="text-[13px] font-semibold uppercase tracking-wide text-fog">
                  Description
                </h3>
                {canEdit && !editingDesc && (
                  <button
                    onClick={beginDescription}
                    className="rounded-lg px-2 py-1 text-xs font-semibold text-accent transition-colors hover:bg-accent/12"
                  >
                    {group.description ? "Edit" : "Add"}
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
                    placeholder="What is this group about?"
                    className="mc-input w-full resize-none"
                  />
                  <div className="mt-1 flex items-center justify-between">
                    <span className="text-[11px] text-fog">
                      {descDraft.length}/{MAX_GROUP_DESCRIPTION}
                    </span>
                    <span className="flex gap-2">
                      <button
                        onClick={() => setEditingDesc(false)}
                        className="rounded-lg px-3 py-1.5 text-sm text-mist hover:bg-white/[0.05]"
                      >
                        Cancel
                      </button>
                      <button
                        onClick={saveDescription}
                        disabled={descSaving}
                        className="rounded-lg bg-accent px-4 py-1.5 text-sm font-semibold text-white disabled:opacity-50"
                      >
                        {descSaving ? "Saving…" : "Save"}
                      </button>
                    </span>
                  </div>
                </div>
              ) : (
                <p className="mt-1.5 whitespace-pre-wrap text-[14px] leading-relaxed text-mist">
                  {group.description || (
                    <span className="text-fog">No description yet.</span>
                  )}
                </p>
              )}
            </section>

            {owner && (
              <section className="mb-5 overflow-hidden rounded-2xl border border-line bg-panel-2">
                <h3 className="px-4 pt-3 text-[13px] font-semibold uppercase tracking-wide text-fog">
                  Permissions
                </h3>
                <PermissionRow
                  label="Only admins can send messages"
                  hint="Members can still read and react."
                  checked={!!group.onlyAdminsPost}
                  disabled={updateGroup.isPending}
                  onChange={(v) => togglePermission("onlyAdminsPost", v)}
                />
                <PermissionRow
                  label="Members can edit group info"
                  hint="Lets any member change the name, description and add people."
                  checked={!!group.allowMembersEdit}
                  disabled={updateGroup.isPending}
                  onChange={(v) => togglePermission("allowMembersEdit", v)}
                />
              </section>
            )}

            {(owner || admin) && <InviteLinks chatId={chatId} />}

            {canInvite && (
              <div className="mb-5 overflow-hidden rounded-2xl border border-line bg-panel-2">
                <button
                  onClick={() => setAddOpen((v) => !v)}
                  className="flex w-full items-center gap-3 px-4 py-3 text-left transition-colors hover:bg-white/[0.03]"
                >
                  <span className="flex h-9 w-9 items-center justify-center rounded-xl bg-accent/12 text-accent">
                    <AddGlyph />
                  </span>
                  <span className="flex-1">
                    <span className="block text-[15px] font-medium text-ink">Add people</span>
                    <span className="block text-xs text-fog">Invite others to this group</span>
                  </span>
                  <span className={`text-fog transition-transform ${addOpen ? "rotate-90" : ""}`}>
                    <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round"><path d="m9 18 6-6-6-6" /></svg>
                  </span>
                </button>

                {addOpen && (
                  <div className="border-t border-line/60 p-3">
                    <input
                      value={addQuery}
                      onChange={(e) => setAddQuery(e.target.value)}
                      placeholder="Search people to add"
                      autoFocus
                      className="mc-input mb-2"
                    />
                    {addQuery.trim().length > 0 && addQuery.trim().length < MIN_SEARCH_QUERY ? (
                      <p className="px-1 py-1 text-xs text-fog">Keep typing…</p>
                    ) : maxOthers <= 0 ? (
                      <p className="px-1 py-1 text-xs text-fog">Group is full.</p>
                    ) : candidates.length > 0 ? (
                      <ul className="max-h-48 overflow-y-auto">
                        {candidates.map((u) => (
                          <li key={u.id}>
                            <button onClick={() => doAdd(u)} className="flex w-full items-center gap-2.5 rounded-lg px-2 py-1.5 text-left hover:bg-white/[0.05]">
                              <Avatar label={userLabel(u)} src={u.image} size={30} />
                              <span className="min-w-0 flex-1">
                                <span className="block truncate text-sm text-ink">{userLabel(u)}</span>
                                <span className="block truncate text-xs text-mist">@{u.username}</span>
                              </span>
                              <span className="rounded-full bg-accent px-2.5 py-1 text-xs font-semibold text-white">Add</span>
                            </button>
                          </li>
                        ))}
                      </ul>
                    ) : addQuery.trim().length >= MIN_SEARCH_QUERY ? (
                      <p className="px-1 py-1 text-xs text-fog">No one new found.</p>
                    ) : (
                      <p className="px-1 py-1 text-xs text-fog">Type a name to search.</p>
                    )}
                  </div>
                )}
              </div>
            )}

            <h3 className="mb-2 px-1 text-xs font-semibold uppercase tracking-wide text-fog">Members</h3>
            <ul className="overflow-hidden rounded-2xl border border-line bg-panel-2">
              {group.members.map((m) => {
                const isMe = m.userId === myId;
                const isOwnerRow = m.role === "owner";
                const isAdminRow = m.role === "admin";
                const showRoleControls = owner && !isMe && !isOwnerRow;
                const showRemove = canManageMember(m.role) && !isMe && !isOwnerRow;
                const openable = onOpenProfile && !isMe;
                return (
                  <li key={m.userId} className="flex items-center border-b border-line/60 px-3 py-2.5 last:border-b-0">
                    <button
                      onClick={openable ? () => onOpenProfile!(m.userId) : undefined}
                      disabled={!openable}
                      aria-label={openable ? `View ${userLabel(m)}'s profile` : undefined}
                      className="group flex min-w-0 flex-1 items-center gap-3 rounded-lg text-left disabled:cursor-default"
                    >
                      <Avatar label={userLabel(m)} src={m.image} size={40} />
                      <span className="min-w-0 flex-1">
                        <span className="flex items-center gap-2">
                          <span className="truncate text-[14px] font-medium text-ink">{userLabel(m)}</span>
                          {isMe && <span className="text-xs text-mist">(you)</span>}
                          {(isOwnerRow || isAdminRow) && (
                            <span className={`rounded-md px-1.5 py-0.5 text-[10px] font-bold uppercase tracking-wide ${
                              isOwnerRow ? "bg-amber-400/15 text-amber-300" : "bg-accent/15 text-accent"
                            }`}>
                              {isOwnerRow ? "Owner" : "Admin"}
                            </span>
                          )}
                        </span>
                        <span className="block truncate text-xs text-mist">@{m.username}</span>
                      </span>
                      {openable ? (
                        <ChevronGlyph className="shrink-0 text-fog opacity-0 transition-opacity group-hover:opacity-100" />
                      ) : null}
                    </button>
                    <span className="flex shrink-0 items-center gap-0.5">
                      {showRoleControls && isAdminRow && (
                        <button
                          onClick={() => doSetRole(m.userId, userLabel(m), "member")}
                          disabled={setRole.isPending}
                          className="rounded-lg px-2 py-1 text-xs font-semibold text-accent transition-colors hover:bg-accent/12 disabled:opacity-50"
                          title="Remove admin"
                        >
                          Demote
                        </button>
                      )}
                      {showRoleControls && m.role === "member" && (
                        <button
                          onClick={() => doSetRole(m.userId, userLabel(m), "admin")}
                          disabled={setRole.isPending}
                          className="rounded-lg px-2 py-1 text-xs font-semibold text-accent transition-colors hover:bg-accent/12 disabled:opacity-50"
                          title="Make admin"
                        >
                          Make admin
                        </button>
                      )}
                      {showRemove && (
                        <button
                          onClick={() => doRemove(m.userId, userLabel(m))}
                          disabled={removeMember.isPending}
                          className="rounded-lg p-2 text-fog transition-colors hover:bg-danger/12 hover:text-danger disabled:opacity-50"
                          aria-label={`Remove ${userLabel(m)}`}
                          title="Remove from group"
                        >
                          <TrashGlyph />
                        </button>
                      )}
                    </span>
                  </li>
                );
              })}
            </ul>

            <div className="mt-4">
              <button
                onClick={() => (confirmLeave ? doLeave() : setConfirmLeave(true))}
                disabled={removeMember.isPending}
                className={`w-full rounded-xl py-2.5 text-[14px] font-semibold transition-colors disabled:opacity-50 ${
                  confirmLeave ? "bg-danger text-white" : "border border-danger/40 text-danger hover:bg-danger/10"
                }`}
              >
                {removeMember.isPending ? "Leaving…" : confirmLeave ? "Confirm — leave group?" : "Leave group"}
              </button>
              <p className="mt-1.5 px-1 text-center text-xs text-fog">
                {owner && group.members.length > 1
                  ? "Leaving hands ownership to the next member."
                  : "You'll stop seeing this group's messages."}
              </p>
            </div>

            {owner && (
              <div className="mt-4">
                <button
                  onClick={() => (confirmDelete ? doDelete() : setConfirmDelete(true))}
                  disabled={deleteChat.isPending}
                  className={`w-full rounded-xl py-2.5 text-[14px] font-semibold transition-colors disabled:opacity-50 ${
                    confirmDelete
                      ? "bg-danger text-white hover:bg-danger/90"
                      : "border border-danger/40 text-danger hover:bg-danger/10"
                  }`}
                >
                  {deleteChat.isPending ? "Deleting…" : confirmDelete ? "Confirm — delete group for everyone?" : "Delete group"}
                </button>
                <p className="mt-1.5 px-1 text-center text-xs text-fog">
                  This permanently deletes the group and all its messages.
                </p>
              </div>
            )}
          </>
        )}
      </div>
    </div>
  );
}

/** One labelled on/off group permission. */
function PermissionRow({
  label,
  hint,
  checked,
  disabled,
  onChange,
}: {
  label: string;
  hint: string;
  checked: boolean;
  disabled?: boolean;
  onChange: (value: boolean) => void;
}) {
  return (
    <label className="flex cursor-pointer items-start gap-3 px-4 py-3 transition-colors hover:bg-white/[0.03]">
      <input
        type="checkbox"
        checked={checked}
        disabled={disabled}
        onChange={(e) => onChange(e.target.checked)}
        className="mt-0.5 h-4 w-4 shrink-0 accent-accent disabled:opacity-50"
      />
      <span className="min-w-0 flex-1">
        <span className="block text-[15px] text-ink">{label}</span>
        <span className="block text-xs text-fog">{hint}</span>
      </span>
    </label>
  );
}

/** Human summary of what is left of an invite link. */
function inviteStatus(invite: ChatInvite): string {
  const bits: string[] = [];
  if (invite.maxUses === null) {
    bits.push(`${invite.uses} ${invite.uses === 1 ? "use" : "uses"}`);
  } else {
    bits.push(`${invite.uses}/${invite.maxUses} used`);
  }
  if (invite.expiresAt) {
    const ms = new Date(invite.expiresAt).getTime() - Date.now();
    bits.push(ms <= 0 ? "expired" : `expires in ${formatDuration(ms)}`);
  } else {
    bits.push("never expires");
  }
  return bits.join(" · ");
}

/** Coarse "in 3 days" / "in 2 hours" wording for an invite expiry. */
function formatDuration(ms: number): string {
  const mins = Math.round(ms / 60_000);
  if (mins < 60) return `${mins} min`;
  const hours = Math.round(mins / 60);
  if (hours < 48) return `${hours} ${hours === 1 ? "hour" : "hours"}`;
  return `${Math.round(hours / 24)} days`;
}

/** Invite-link management for a group's moderators. */
function InviteLinks({ chatId }: { chatId: string }) {
  const [open, setOpen] = useState(false);
  const invites = useGroupInvites(chatId, open);
  const createInvite = useCreateInvite(chatId);
  const revokeInvite = useRevokeInvite(chatId);

  const linkFor = (code: string) =>
    typeof window === "undefined" ? `/invite/${code}` : `${window.location.origin}/invite/${code}`;

  const copy = async (code: string) => {
    const url = linkFor(code);
    try {
      await navigator.clipboard.writeText(url);
      toast.success("Invite link copied");
    } catch {
      // Clipboard access can be denied; showing the link still lets the user
      // copy it by hand rather than leaving them with a dead button.
      toast(url);
    }
  };

  const rows = invites.data?.invites ?? [];

  return (
    <div className="mb-5 overflow-hidden rounded-2xl border border-line bg-panel-2">
      <button
        onClick={() => setOpen((v) => !v)}
        aria-expanded={open}
        className="flex w-full items-center gap-3 px-4 py-3 text-left transition-colors hover:bg-white/[0.03]"
      >
        <span className="flex h-9 w-9 items-center justify-center rounded-xl bg-accent/12 text-accent">
          <LinkGlyph />
        </span>
        <span className="flex-1">
          <span className="block text-[15px] font-medium text-ink">Invite links</span>
          <span className="block text-xs text-fog">Let people join without being added</span>
        </span>
        <span className={`text-fog transition-transform ${open ? "rotate-90" : ""}`}>
          <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round"><path d="m9 18 6-6-6-6" /></svg>
        </span>
      </button>

      {open && (
        <div className="border-t border-line px-4 py-3">
          {invites.isLoading ? (
            <p className="py-2 text-sm text-fog">Loading links…</p>
          ) : invites.isError ? (
            <p className="py-2 text-sm text-fog">Couldn&apos;t load invite links.</p>
          ) : rows.length === 0 ? (
            <p className="py-2 text-sm text-fog">No invite links yet.</p>
          ) : (
            <ul className="mb-3 space-y-2">
              {rows.map((invite) => (
                <li key={invite.id} className="rounded-xl bg-panel px-3 py-2">
                  <div className="flex items-center gap-2">
                    <code className="min-w-0 flex-1 truncate text-[12px] text-mist">
                      {linkFor(invite.code)}
                    </code>
                    <button
                      onClick={() => copy(invite.code)}
                      className="rounded-lg px-2 py-1 text-xs font-semibold text-accent transition-colors hover:bg-accent/12"
                    >
                      Copy
                    </button>
                    <button
                      onClick={() => revokeInvite.mutate(invite.id)}
                      disabled={revokeInvite.isPending}
                      className="rounded-lg px-2 py-1 text-xs font-semibold text-danger transition-colors hover:bg-danger/12 disabled:opacity-50"
                    >
                      Revoke
                    </button>
                  </div>
                  <p className="mt-0.5 text-[11px] text-fog">{inviteStatus(invite)}</p>
                </li>
              ))}
            </ul>
          )}

          <div className="flex flex-wrap gap-2">
            <button
              onClick={() => createInvite.mutate({})}
              disabled={createInvite.isPending}
              className="rounded-lg bg-accent px-3 py-1.5 text-sm font-semibold text-white disabled:opacity-50"
            >
              {createInvite.isPending ? "Creating…" : "New link"}
            </button>
            <button
              onClick={() => createInvite.mutate({ expiresInMinutes: 60 * 24, maxUses: 1 })}
              disabled={createInvite.isPending}
              className="rounded-lg border border-line px-3 py-1.5 text-sm font-medium text-mist transition-colors hover:text-ink disabled:opacity-50"
            >
              Single use, 24h
            </button>
          </div>
        </div>
      )}
    </div>
  );
}

function LinkGlyph() {
  return (
    <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
      <path d="M10 13a5 5 0 0 0 7.54.54l3-3a5 5 0 0 0-7.07-7.07l-1.72 1.71" />
      <path d="M14 11a5 5 0 0 0-7.54-.54l-3 3a5 5 0 0 0 7.07 7.07l1.71-1.71" />
    </svg>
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
    <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
      <path d="M17 3a2.85 2.83 0 1 1 4 4L7.5 20.5 2 22l1.5-5.5Z" />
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
function ChevronGlyph({ className }: { className?: string }) {
  return (
    <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round" className={className}>
      <path d="m9 18 6-6-6-6" />
    </svg>
  );
}
