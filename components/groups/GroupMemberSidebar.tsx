"use client";

import React, { useEffect, useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { toastBad, toastInfo, toastOk } from "@/lib/ui-toast";
import { useT } from "@/lib/i18n";
import { Avatar } from "@/components/ui/Avatar";
import { RowSkeletonList } from "@/components/ui/RowSkeleton";
import { Modal } from "@/components/ui/Modal";
import { useProfileCard } from "@/components/profile/ProfileCardProvider";
import { EmojiStatusBadge, StatusLine } from "@/components/chat/CustomEmoji";
import {
  computeDisplayNameStyle,
  computeNameplateStyle,
} from "@/lib/discord-profile";
import { subscribeRealtime } from "@/lib/realtime-client";
import type { GroupCustomRole, GroupRosterPayload, GroupSidebarMember } from "@/lib/group-roles";
import { CloseXIcon, CrownOwnerIcon } from "@/components/ui/AppIcons";

const ROLE_SWATCHES = [
  "#5865f2",
  "#10b981",
  "#eb459e",
  "#f59e0b",
  "#ef4444",
  "#06b6d4",
  "#a855f7",
  "#eab308",
];

export function GroupMemberSidebar({
  chatId,
  open,
  onClose,
}: {
  chatId: string;
  open: boolean;
  onClose: () => void;
}) {
  const t = useT();
  const qc = useQueryClient();
  const { openPopout } = useProfileCard();
  const [manageOpen, setManageOpen] = useState(false);
  const [myGroupProfileOpen, setMyGroupProfileOpen] = useState(false);

  const queryKey = ["group-roster", chatId];
  const { data, isLoading } = useQuery({
    queryKey,
    enabled: open && !!chatId,
    staleTime: 15_000,
    queryFn: async () => {
      const res = await fetch(`/api/groups/${encodeURIComponent(chatId)}/roles`);
      if (!res.ok) throw new Error("Failed to load members");
      return (await res.json()) as GroupRosterPayload;
    },
  });

  useEffect(() => {
    if (!open || !chatId) return;
    return subscribeRealtime((ev) => {
      if (ev.chatId === chatId && ev.type === "chat") {
        void qc.invalidateQueries({ queryKey: ["group-roster", chatId] });
      }
    });
  }, [open, chatId, qc]);

  if (!open) return null;

  const members = data?.members ?? [];
  const roles = data?.roles ?? [];
  const onlineMembers = members.filter((m) => m.isOnline);
  const offlineMembers = members.filter((m) => !m.isOnline);

  // Bucket online members by their highest custom role (Discord style)
  const roleBuckets: { role: GroupCustomRole; items: GroupSidebarMember[] }[] = [];
  const assignedOnlineIds = new Set<string>();
  for (const r of roles) {
    const inRole = onlineMembers.filter(
      (m) => !assignedOnlineIds.has(m.userId) && m.customRoles[0]?.id === r.id
    );
    if (inRole.length > 0) {
      for (const m of inRole) assignedOnlineIds.add(m.userId);
      roleBuckets.push({ role: r, items: inRole });
    }
  }
  const regularOnline = onlineMembers.filter((m) => !assignedOnlineIds.has(m.userId));

  return (
    <>
      <aside
        className="flex h-full w-64 shrink-0 flex-col border-s border-line bg-panel/80 backdrop-blur-sm"
        aria-label={t("Group Members")}
        data-group-member-sidebar=""
      >
        {/*
          The header carries the title and the close button, nothing else. The
          panel is 256px wide: with "My Card" and "Roles" on the same row the
          title was cut to "MEMBERS …" and "My Card" wrapped onto two lines.
        */}
        <div className="flex h-14 shrink-0 items-center justify-between gap-2 border-b border-line ps-3.5 pe-2 sm:h-16">
          <div className="min-w-0">
            <h3 className="truncate text-xs font-bold uppercase tracking-wider text-ink">
              {t("Members")} · {members.length}
            </h3>
            <p className="truncate text-[11px] text-fog">
              {onlineMembers.length} {t("online")}
            </p>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label={t("Close member list")}
            title={t("Close member list")}
            className="flex h-9 w-9 shrink-0 items-center justify-center rounded-lg text-mist hover:bg-hover hover:text-ink"
          >
            <CloseXIcon size={15} />
          </button>
        </div>

        {/* Actions get their own row, each button wide enough for its label. */}
        <div
          className="flex shrink-0 items-center gap-1.5 border-b border-line/60 px-2.5 py-2"
          data-member-sidebar-actions=""
        >
          <button
            type="button"
            onClick={() => setMyGroupProfileOpen(true)}
            title="Customize your nickname, avatar & bio in this group"
            className="min-w-0 flex-1 truncate whitespace-nowrap rounded-lg border border-line bg-inset/60 px-2 py-1.5 text-[11px] font-semibold text-ink hover:bg-hover"
          >
            My Card
          </button>
          {data?.canManageRoles && (
            <button
              type="button"
              onClick={() => setManageOpen(true)}
              className="min-w-0 flex-1 truncate whitespace-nowrap rounded-lg border border-line bg-inset/60 px-2 py-1.5 text-[11px] font-semibold text-ink hover:bg-hover"
            >
              {t("Roles")}
            </button>
          )}
        </div>

        <div className="min-h-0 flex-1 space-y-4 overflow-y-auto px-2.5 py-3">
          {isLoading ? (
            <RowSkeletonList rows={5} avatarSize={38} className="px-0" />
          ) : (
            <>
              {roleBuckets.map(({ role, items }) => (
                <div key={role.id}>
                  <div
                    className="mb-1 flex items-center gap-1.5 px-2 text-[11px] font-extrabold uppercase tracking-wider"
                    style={{ color: role.color }}
                  >
                    <span
                      className="h-2 w-2 rounded-full"
                      style={{ backgroundColor: role.color }}
                    />
                    <span className="truncate">
                      {role.name} — {items.length}
                    </span>
                  </div>
                  <div className="space-y-0.5">
                    {items.map((m) => (
                      <MemberRow
                        key={m.userId}
                        member={m}
                        onSelect={(el) => openPopout(m.userId, el, chatId)}
                      />
                    ))}
                  </div>
                </div>
              ))}

              {regularOnline.length > 0 && (
                <div>
                  <div className="mb-1 px-2 text-[11px] font-bold uppercase tracking-wider text-mist">
                    {t("Online")} — {regularOnline.length}
                  </div>
                  <div className="space-y-0.5">
                    {regularOnline.map((m) => (
                      <MemberRow
                        key={m.userId}
                        member={m}
                        onSelect={(el) => openPopout(m.userId, el, chatId)}
                      />
                    ))}
                  </div>
                </div>
              )}

              {offlineMembers.length > 0 && (
                <div>
                  <div className="mb-1 px-2 text-[11px] font-bold uppercase tracking-wider text-fog">
                    {t("Offline")} — {offlineMembers.length}
                  </div>
                  <div className="space-y-0.5 opacity-65">
                    {offlineMembers.map((m) => (
                      <MemberRow
                        key={m.userId}
                        member={m}
                        onSelect={(el) => openPopout(m.userId, el, chatId)}
                      />
                    ))}
                  </div>
                </div>
              )}
            </>
          )}
        </div>
      </aside>

      {myGroupProfileOpen && (
        <EditMyGroupProfileModal
          chatId={chatId}
          onClose={() => setMyGroupProfileOpen(false)}
          onSaved={() => {
            void qc.invalidateQueries({ queryKey: ["group-roster", chatId] });
            void qc.invalidateQueries({ queryKey: ["user-profile"] });
          }}
        />
      )}

      {manageOpen && data ? (
        <ManageGroupRolesModal
          chatId={chatId}
          roles={roles}
          members={members}
          onClose={() => setManageOpen(false)}
          onChanged={() =>
            void qc.invalidateQueries({ queryKey: ["group-roster", chatId] })
          }
        />
      ) : null}
    </>
  );
}

function MemberRow({
  member,
  onSelect,
}: {
  member: GroupSidebarMember;
  onSelect: (el: HTMLElement) => void;
}) {
  const label = member.groupNickname || member.displayName || member.name || member.username;
  const nameplate = computeNameplateStyle(
    member.profileStyle?.nameplateStyle,
    member.themePrimary,
    member.themeAccent
  );
  return (
    <button
      type="button"
      onClick={(e) => onSelect(e.currentTarget)}
      style={nameplate}
      className="flex w-full items-center gap-2.5 rounded-xl border border-transparent px-2 py-1.5 text-start transition hover:bg-hover"
    >
      <Avatar
        label={label}
        src={member.image}
        size={34}
        online={member.isOnline}
        presence={member.presence}
        decoration={member.avatarDecoration}
        shape={member.profileStyle?.avatarShape}
        animateDecoration={member.profileStyle?.animateDecoration !== false}
      />
      <div className="min-w-0 flex-1">
        <div className="flex items-center gap-1">
          <span
            className="truncate text-[13px] font-semibold leading-tight"
            style={{
              color: member.topColor ?? "var(--color-ink)",
              ...computeDisplayNameStyle(member.profileStyle),
            }}
          >
            {label}
          </span>
          <EmojiStatusBadge emojiStatus={member.emojiStatus} size={13} />
          {member.groupRole === "owner" && (
            <span title="Group Owner" className="inline-flex text-amber-400">
              <CrownOwnerIcon size={13} />
            </span>
          )}
        </div>
        {(member.statusEmoji || member.status) && (
          <div className="truncate text-[11px] text-fog">
            <StatusLine emoji={member.statusEmoji} text={member.status} size={12} />
          </div>
        )}
      </div>
    </button>
  );
}

function EditMyGroupProfileModal({
  chatId,
  onClose,
  onSaved,
}: {
  chatId: string;
  onClose: () => void;
  onSaved: () => void;
}) {
  const [nickname, setNickname] = useState("");
  const [avatarUrl, setAvatarUrl] = useState("");
  const [bannerUrl, setBannerUrl] = useState("");
  const [bio, setBio] = useState("");
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const t = useT();

  useEffect(() => {
    let cancelled = false;
    void fetch(`/api/groups/${encodeURIComponent(chatId)}/my-profile`)
      .then((r) => (r.ok ? r.json() : null))
      .then((d: { profile?: { nickname?: string | null; avatarUrl?: string | null; bannerUrl?: string | null; bio?: string | null } } | null) => {
        if (cancelled) return;
        if (d?.profile) {
          setNickname(d.profile.nickname ?? "");
          setAvatarUrl(d.profile.avatarUrl ?? "");
          setBannerUrl(d.profile.bannerUrl ?? "");
          setBio(d.profile.bio ?? "");
        }
        setLoading(false);
      })
      .catch(() => {
        if (!cancelled) setLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [chatId]);

  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    setSaving(true);
    try {
      const res = await fetch(`/api/groups/${encodeURIComponent(chatId)}/my-profile`, {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          nickname: nickname.trim() || null,
          avatarUrl: avatarUrl.trim() || null,
          bannerUrl: bannerUrl.trim() || null,
          bio: bio.trim() || null,
        }),
      });
      if (!res.ok) throw new Error(t("Could not save your card for this group"));
      toastOk("Saved for this group");
      onSaved();
      onClose();
    } catch (err) {
      toastBad((err as Error)?.message || t("Could not save"));
    } finally {
      setSaving(false);
    }
  };

  return (
    <Modal open onClose={onClose} size="md">
      <form onSubmit={submit} className="space-y-3.5 p-5">
        {/*
          Plain words. This was titled as a "profile override" with fields
          called "Group Avatar URL" — the vocabulary of the database table, not
          of someone who pressed a button that says "My card".
        */}
        <div>
          <h3 className="text-base font-bold text-ink">{t("My card in this group")}</h3>
          <p className="text-xs text-fog">
            {t("Only people in this group see these. Your main profile stays as it is.")}
          </p>
        </div>
        {loading ? (
          <div className="space-y-3 py-1" aria-busy="true" aria-label={t("Loading…")}>
            <div className="h-9 animate-pulse rounded-lg bg-white/[0.06]" />
            <div className="grid grid-cols-2 gap-2.5">
              <div className="h-9 animate-pulse rounded-lg bg-white/[0.06]" />
              <div className="h-9 animate-pulse rounded-lg bg-white/[0.06]" />
            </div>
            <div className="h-14 animate-pulse rounded-lg bg-white/[0.06]" />
          </div>
        ) : (
          <>
            <div>
              <label htmlFor="group-card-nickname" className="block text-xs font-medium text-mist">
                {t("Name in this group")}
              </label>
              <input
                id="group-card-nickname"
                value={nickname}
                onChange={(e) => setNickname(e.target.value.slice(0, 60))}
                placeholder={t("Leave empty to use your usual name")}
                className="mc-input mt-1"
              />
            </div>
            <div className="grid grid-cols-2 gap-2.5">
              <div>
                <label htmlFor="group-card-avatar" className="block text-xs font-medium text-mist">
                  {t("Photo link")}
                </label>
                <input
                  id="group-card-avatar"
                  value={avatarUrl}
                  onChange={(e) => setAvatarUrl(e.target.value.slice(0, 1000))}
                  placeholder="https://…"
                  inputMode="url"
                  className="mc-input mt-1 text-xs"
                />
              </div>
              <div>
                <label htmlFor="group-card-banner" className="block text-xs font-medium text-mist">
                  {t("Banner link")}
                </label>
                <input
                  id="group-card-banner"
                  value={bannerUrl}
                  onChange={(e) => setBannerUrl(e.target.value.slice(0, 1000))}
                  placeholder="https://…"
                  inputMode="url"
                  className="mc-input mt-1 text-xs"
                />
              </div>
            </div>
            <div>
              <label htmlFor="group-card-bio" className="block text-xs font-medium text-mist">
                {t("About you in this group")}
              </label>
              <textarea
                id="group-card-bio"
                rows={2}
                value={bio}
                onChange={(e) => setBio(e.target.value.slice(0, 240))}
                placeholder={t("Your role here, or a short intro…")}
                className="mc-textarea mt-1 resize-none text-xs"
              />
            </div>
          </>
        )}
        <div className="flex justify-end gap-2 pt-2">
          <button
            type="button"
            onClick={onClose}
            className="rounded-xl border border-line px-3.5 py-2 text-xs font-semibold text-mist hover:text-ink"
          >
            {t("Cancel")}
          </button>
          <button
            type="submit"
            disabled={saving || loading}
            className="rounded-xl bg-accent px-4 py-2 text-xs font-bold text-white hover:brightness-110 disabled:opacity-50"
          >
            {saving ? t("Saving…") : t("Save")}
          </button>
        </div>
      </form>
    </Modal>
  );
}

function ManageGroupRolesModal({
  chatId,
  roles,
  members,
  onClose,
  onChanged,
}: {
  chatId: string;
  roles: GroupCustomRole[];
  members: GroupSidebarMember[];
  onClose: () => void;
  onChanged: () => void;
}) {
  const t = useT();
  const [name, setName] = useState("");
  const [color, setColor] = useState(ROLE_SWATCHES[0]!);
  const [selectedRoleId, setSelectedRoleId] = useState<string | null>(
    roles[0]?.id ?? null
  );
  const [busy, setBusy] = useState(false);

  const createRole = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!name.trim()) return;
    setBusy(true);
    try {
      const res = await fetch(`/api/groups/${encodeURIComponent(chatId)}/roles`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ name: name.trim(), color }),
      });
      if (!res.ok) {
        const b = (await res.json().catch(() => null)) as { error?: string } | null;
        throw new Error(b?.error || "Failed");
      }
      const created = (await res.json()) as { role: GroupCustomRole };
      setName("");
      setSelectedRoleId(created.role.id);
      onChanged();
      toastOk("Role created");
    } catch (err) {
      toastBad((err as Error)?.message || t("Could not create role"));
    } finally {
      setBusy(false);
    }
  };

  const deleteRole = async (roleId: string) => {
    setBusy(true);
    try {
      await fetch(
        `/api/groups/${encodeURIComponent(chatId)}/roles/${encodeURIComponent(roleId)}`,
        { method: "DELETE" }
      );
      if (selectedRoleId === roleId) setSelectedRoleId(null);
      onChanged();
      toastInfo("Role deleted");
    } finally {
      setBusy(false);
    }
  };

  const toggleMember = async (roleId: string, userId: string, assign: boolean) => {
    await fetch(
      `/api/groups/${encodeURIComponent(chatId)}/roles/${encodeURIComponent(roleId)}`,
      {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ userId, assign }),
      }
    );
    onChanged();
  };

  const activeRole = roles.find((r) => r.id === selectedRoleId) ?? roles[0] ?? null;

  return (
    <Modal open={true} onClose={onClose} label={t("Group Colored Roles")} size="md">
      <div className="space-y-4 p-5">
        <div className="flex items-center justify-between gap-2">
          <h3 className="text-base font-bold text-ink">{t("Group Colored Roles")}</h3>
          <button
            type="button"
            onClick={onClose}
            aria-label={t("Close")}
            className="flex h-7 w-7 items-center justify-center rounded-full text-mist hover:bg-hover hover:text-ink"
          >
            ✕
          </button>
        </div>
        <form onSubmit={createRole} className="space-y-2.5 rounded-2xl border border-line bg-inset/40 p-3">
          <div className="text-xs font-bold text-ink">{t("Create New Role")}</div>
          <div className="flex gap-2">
            <input
              type="text"
              value={name}
              onChange={(e) => setName(e.target.value)}
              placeholder={t("e.g. DJ, Moderator, VIP…")}
              maxLength={40}
              className="min-w-0 flex-1 rounded-xl border border-line bg-panel px-3 py-2 text-xs text-ink outline-none focus:border-accent"
            />
            <button
              type="submit"
              disabled={busy || !name.trim()}
              className="rounded-xl bg-accent px-3.5 py-2 text-xs font-bold text-white disabled:opacity-50"
            >
              + {t("Add")}
            </button>
          </div>
          <div className="flex flex-wrap items-center gap-1.5">
            {ROLE_SWATCHES.map((sw) => (
              <button
                key={sw}
                type="button"
                onClick={() => setColor(sw)}
                className={`h-6 w-6 rounded-full transition ${
                  color === sw ? "scale-110 ring-2 ring-white" : "opacity-80"
                }`}
                style={{ backgroundColor: sw }}
                aria-label={sw}
              />
            ))}
          </div>
        </form>

        {roles.length > 0 && (
          <div className="space-y-3">
            <div className="flex flex-wrap gap-1.5">
              {roles.map((r) => (
                <button
                  key={r.id}
                  type="button"
                  onClick={() => setSelectedRoleId(r.id)}
                  className={`inline-flex items-center gap-1.5 rounded-full border px-3 py-1 text-xs font-bold transition ${
                    activeRole?.id === r.id
                      ? "border-white/40 bg-white/10"
                      : "border-line bg-inset/30 opacity-75 hover:opacity-100"
                  }`}
                  style={{ color: r.color }}
                >
                  <span
                    className="h-2.5 w-2.5 rounded-full"
                    style={{ backgroundColor: r.color }}
                  />
                  {r.name}
                </button>
              ))}
            </div>

            {activeRole && (
              <div className="rounded-2xl border border-line bg-inset/30 p-3">
                <div className="mb-2 flex items-center justify-between">
                  <span className="text-xs font-bold" style={{ color: activeRole.color }}>
                    {t("Assign")} “{activeRole.name}”
                  </span>
                  <button
                    type="button"
                    onClick={() => void deleteRole(activeRole.id)}
                    className="text-[11px] font-semibold text-danger hover:underline"
                  >
                    {t("Delete role")}
                  </button>
                </div>
                <div className="max-h-48 space-y-1 overflow-y-auto">
                  {members.map((m) => {
                    const hasRole = m.customRoles.some((cr) => cr.id === activeRole.id);
                    const label = m.displayName || m.name || m.username;
                    return (
                      <label
                        key={m.userId}
                        className="flex cursor-pointer items-center justify-between rounded-lg px-2 py-1.5 text-xs hover:bg-hover"
                      >
                        <span className="truncate font-medium text-ink">{label}</span>
                        <input
                          type="checkbox"
                          checked={hasRole}
                          onChange={(e) =>
                            void toggleMember(activeRole.id, m.userId, e.target.checked)
                          }
                          className="h-4 w-4 accent-emerald-500"
                        />
                      </label>
                    );
                  })}
                </div>
              </div>
            )}
          </div>
        )}
      </div>
    </Modal>
  );
}
