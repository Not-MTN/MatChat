import { and, asc, eq, sql } from "drizzle-orm";
import type { Db } from "@/lib/db";
import {
  chatParticipants,
  chats,
  contacts,
  groupMemberProfiles,
  groupMemberRoles,
  groupRoles,
  users,
} from "@/db/schema";
import {
  isValidHexColor,
  parseProfileStyle,
  type ProfileStyle,
  type ResolvedPresence,
} from "@/lib/discord-profile";
import {
  resolveActiveCustomStatus,
  resolveEffectivePresence,
} from "@/lib/discord-profile-queries";
import {
  blockedUserIds,
  fieldVisible,
  parsePrivacySettings,
  revealActivity,
} from "@/lib/privacy-queries";

export type GroupCustomRole = {
  id: string;
  chatId: string;
  name: string;
  color: string;
  position: number;
};

export type GroupSidebarMember = {
  userId: string;
  username: string;
  name: string | null;
  displayName: string | null;
  image: string | null;
  avatarDecoration: string | null;
  emojiStatus?: string | null;
  themePrimary?: string | null;
  themeAccent?: string | null;
  profileStyle?: ProfileStyle | null;
  groupNickname?: string | null;
  groupAvatar?: string | null;
  groupRole: string;
  customRoles: GroupCustomRole[];
  topColor: string | null;
  presence: ResolvedPresence;
  isOnline: boolean;
  status: string | null;
  statusEmoji: string | null;
};

export type GroupRosterPayload = {
  chatId: string;
  myGroupRole: string;
  canManageRoles: boolean;
  roles: GroupCustomRole[];
  members: GroupSidebarMember[];
};

export async function getGroupMemberRoleLevel(
  db: Db,
  chatId: string,
  userId: string
): Promise<string | null> {
  const [chatRow] = await db
    .select({ type: chats.type })
    .from(chats)
    .where(eq(chats.id, chatId))
    .limit(1);
  if (!chatRow || chatRow.type !== "group") return null;

  const [part] = await db
    .select({ role: chatParticipants.role })
    .from(chatParticipants)
    .where(
      and(eq(chatParticipants.chatId, chatId), eq(chatParticipants.userId, userId))
    )
    .limit(1);
  return part?.role ?? null;
}

export async function getGroupRosterWithRoles(
  db: Db,
  chatId: string,
  viewerId: string
): Promise<GroupRosterPayload | null> {
  const myGroupRole = await getGroupMemberRoleLevel(db, chatId, viewerId);
  if (!myGroupRole) return null;

  const [roleRows, assignRows, memberRows, viewerContactRows, barred, groupProfileRows] =
    await Promise.all([
      db
        .select()
        .from(groupRoles)
        .where(eq(groupRoles.chatId, chatId))
        .orderBy(asc(groupRoles.position), asc(groupRoles.createdAt)),
      db
        .select()
        .from(groupMemberRoles)
        .where(eq(groupMemberRoles.chatId, chatId)),
      db
        .select({
          userId: chatParticipants.userId,
          partRole: chatParticipants.role,
          username: users.username,
          name: users.name,
          displayName: users.displayName,
          image: users.image,
          avatarDecoration: users.avatarDecoration,
          emojiStatus: users.emojiStatus,
          themePrimary: users.themePrimary,
          themeAccent: users.themeAccent,
          profileStyle: users.profileStyle,
          presenceStatus: users.presenceStatus,
          lastSeen: users.lastSeen,
          status: users.status,
          statusEmoji: users.statusEmoji,
          statusExpiresAt: users.statusExpiresAt,
          privacySettings: users.privacySettings,
        })
        .from(chatParticipants)
        .innerJoin(users, eq(users.id, chatParticipants.userId))
        .where(eq(chatParticipants.chatId, chatId)),
      db
        .select({ contactUserId: contacts.contactUserId })
        .from(contacts)
        .where(eq(contacts.ownerUserId, viewerId)),
      blockedUserIds(db, viewerId),
      db
        .select()
        .from(groupMemberProfiles)
        .where(eq(groupMemberProfiles.chatId, chatId)),
    ]);

  const groupProfileByUser = new Map(groupProfileRows.map((p) => [p.userId, p]));

  const roles: GroupCustomRole[] = roleRows.map((r) => ({
    id: r.id,
    chatId: r.chatId,
    name: r.name,
    color: r.color,
    position: r.position,
  }));
  const roleMap = new Map(roles.map((r) => [r.id, r]));

  const memberRoleMap = new Map<string, GroupCustomRole[]>();
  for (const a of assignRows) {
    const r = roleMap.get(a.roleId);
    if (!r) continue;
    const list = memberRoleMap.get(a.userId) ?? [];
    list.push(r);
    memberRoleMap.set(a.userId, list);
  }
  for (const list of memberRoleMap.values()) {
    list.sort((a, b) => a.position - b.position);
  }

  const contactSet = new Set(viewerContactRows.map((c) => c.contactUserId));

  const members: GroupSidebarMember[] = memberRows.map((m) => {
    const isSelf = m.userId === viewerId;
    const isBlocked = !isSelf && barred.has(m.userId);
    const isContact = isSelf || (!isBlocked && contactSet.has(m.userId));
    const privacy = parsePrivacySettings(m.privacySettings);
    const showPhoto = fieldVisible(
      privacy,
      "photo",
      { isSelf, isContact, blockedBy: isBlocked },
      "everyone"
    );
    const revealed =
      isSelf || (!isBlocked && revealActivity(privacy.lastSeen, isContact));
    const eff = resolveEffectivePresence({
      presenceStatus: m.presenceStatus,
      lastSeen: m.lastSeen,
      revealed,
      isSelf,
    });
    const activeStatus = isBlocked
      ? { status: null, statusEmoji: null }
      : resolveActiveCustomStatus(m);
    const customRoles = memberRoleMap.get(m.userId) ?? [];

    const ov = groupProfileByUser.get(m.userId);
    return {
      userId: m.userId,
      username: m.username,
      name: m.name,
      displayName: m.displayName,
      image: showPhoto ? (ov?.avatarUrl || m.image) : null,
      avatarDecoration: showPhoto ? m.avatarDecoration : null,
      emojiStatus: isBlocked ? null : m.emojiStatus,
      themePrimary: isBlocked ? null : m.themePrimary,
      themeAccent: isBlocked ? null : m.themeAccent,
      profileStyle: isBlocked ? null : parseProfileStyle(m.profileStyle),
      groupNickname: isBlocked ? null : (ov?.nickname ?? null),
      groupAvatar: showPhoto ? (ov?.avatarUrl ?? null) : null,
      groupRole: m.partRole,
      customRoles,
      topColor: customRoles[0]?.color ?? null,
      presence: eff.presence,
      isOnline: eff.isOnline,
      status: activeStatus.status,
      statusEmoji: activeStatus.statusEmoji,
    };
  });

  members.sort((a, b) => {
    if (a.isOnline !== b.isOnline) return a.isOnline ? -1 : 1;
    const aPos = a.customRoles[0]?.position ?? 9999;
    const bPos = b.customRoles[0]?.position ?? 9999;
    if (aPos !== bPos) return aPos - bPos;
    const aLabel = (a.displayName || a.name || a.username).toLowerCase();
    const bLabel = (b.displayName || b.name || b.username).toLowerCase();
    return aLabel.localeCompare(bLabel);
  });

  return {
    chatId,
    myGroupRole,
    canManageRoles: myGroupRole === "owner" || myGroupRole === "admin",
    roles,
    members,
  };
}

export async function createGroupRole(
  db: Db,
  chatId: string,
  input: { name: string; color: string }
): Promise<GroupCustomRole> {
  const name = input.name.trim().slice(0, 40);
  if (!name) throw new Error("Role name is required");
  const color = isValidHexColor(input.color) ? input.color : "#5865f2";

  const [countRow] = await db
    .select({
      count: sql<number>`count(*)::int`,
      maxPos: sql<number>`coalesce(max(${groupRoles.position}), -1)::int`,
    })
    .from(groupRoles)
    .where(eq(groupRoles.chatId, chatId));

  if (Number(countRow?.count ?? 0) >= 20) {
    throw new Error("A group can have at most 20 custom roles");
  }

  const [row] = await db
    .insert(groupRoles)
    .values({
      chatId,
      name,
      color,
      position: Number(countRow?.maxPos ?? -1) + 1,
    })
    .returning();

  return {
    id: row!.id,
    chatId: row!.chatId,
    name: row!.name,
    color: row!.color,
    position: row!.position,
  };
}

export async function updateGroupRole(
  db: Db,
  chatId: string,
  roleId: string,
  patch: { name?: string; color?: string; position?: number }
): Promise<boolean> {
  const set: Record<string, unknown> = {};
  if (patch.name !== undefined) {
    const cleanName = patch.name.trim().slice(0, 40);
    if (!cleanName) throw new Error("Role name cannot be empty");
    set.name = cleanName;
  }
  if (patch.color !== undefined) {
    if (!isValidHexColor(patch.color)) throw new Error("Invalid hex color");
    set.color = patch.color;
  }
  if (patch.position !== undefined) {
    set.position = Math.max(0, Math.min(100, Math.floor(patch.position)));
  }
  if (Object.keys(set).length === 0) return true;

  const updated = await db
    .update(groupRoles)
    .set(set)
    .where(and(eq(groupRoles.chatId, chatId), eq(groupRoles.id, roleId)))
    .returning({ id: groupRoles.id });
  return updated.length > 0;
}

export async function deleteGroupRole(
  db: Db,
  chatId: string,
  roleId: string
): Promise<boolean> {
  const deleted = await db
    .delete(groupRoles)
    .where(and(eq(groupRoles.chatId, chatId), eq(groupRoles.id, roleId)))
    .returning({ id: groupRoles.id });
  return deleted.length > 0;
}

export async function setMemberRoleAssignment(
  db: Db,
  chatId: string,
  targetUserId: string,
  roleId: string,
  assign: boolean
): Promise<boolean> {
  const [role] = await db
    .select({ id: groupRoles.id })
    .from(groupRoles)
    .where(and(eq(groupRoles.chatId, chatId), eq(groupRoles.id, roleId)))
    .limit(1);
  if (!role) return false;

  const [member] = await db
    .select({ userId: chatParticipants.userId })
    .from(chatParticipants)
    .where(
      and(
        eq(chatParticipants.chatId, chatId),
        eq(chatParticipants.userId, targetUserId)
      )
    )
    .limit(1);
  if (!member) return false;

  if (assign) {
    await db
      .insert(groupMemberRoles)
      .values({ chatId, userId: targetUserId, roleId })
      .onConflictDoNothing();
  } else {
    await db
      .delete(groupMemberRoles)
      .where(
        and(
          eq(groupMemberRoles.chatId, chatId),
          eq(groupMemberRoles.userId, targetUserId),
          eq(groupMemberRoles.roleId, roleId)
        )
      );
  }
  return true;
}
