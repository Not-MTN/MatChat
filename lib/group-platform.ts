import { and, asc, desc, eq, gte, inArray } from "drizzle-orm";
import type { Db } from "@/lib/db";
import {
  chatParticipants,
  chats,
  groupEventRsvps,
  groupEvents,
  groupMemberRoles,
  groupTopics,
  messages,
  users,
} from "@/db/schema";

export type GroupTopicDto = {
  id: string;
  chatId: string;
  name: string;
  icon: string;
  category: string;
  position: number;
  adminOnly: boolean;
  allowedRoleIds: string[];
  canPost: boolean;
};

export type GroupEventDto = {
  id: string;
  chatId: string;
  creatorId: string;
  creatorName: string;
  title: string;
  description: string | null;
  kind: "hangout" | "voice" | "listening" | "game";
  startsAt: string;
  endsAt: string | null;
  goingCount: number;
  interestedCount: number;
  myStatus: "going" | "interested" | null;
};

export async function getGroupParticipantRole(
  db: Db,
  chatId: string,
  userId: string
): Promise<"owner" | "admin" | "member" | null> {
  const [chatRow, partRow] = await Promise.all([
    db
      .select({ type: chats.type })
      .from(chats)
      .where(eq(chats.id, chatId))
      .limit(1),
    db
      .select({ role: chatParticipants.role })
      .from(chatParticipants)
      .where(
        and(
          eq(chatParticipants.chatId, chatId),
          eq(chatParticipants.userId, userId)
        )
      )
      .limit(1),
  ]);
  if (!chatRow[0] || chatRow[0].type !== "group" || !partRow[0]) return null;
  const r = partRow[0].role;
  if (r === "owner" || r === "admin") return r;
  return "member";
}

export async function listGroupTopics(
  db: Db,
  chatId: string,
  userId: string
): Promise<{ topics: GroupTopicDto[]; canManage: boolean } | null> {
  const sysRole = await getGroupParticipantRole(db, chatId, userId);
  if (!sysRole) return null;
  const isMod = sysRole === "owner" || sysRole === "admin";

  const [rows, myRoleRows] = await Promise.all([
    db
      .select()
      .from(groupTopics)
      .where(eq(groupTopics.chatId, chatId))
      .orderBy(asc(groupTopics.position), asc(groupTopics.createdAt)),
    db
      .select({ roleId: groupMemberRoles.roleId })
      .from(groupMemberRoles)
      .where(
        and(
          eq(groupMemberRoles.chatId, chatId),
          eq(groupMemberRoles.userId, userId)
        )
      ),
  ]);

  const myRoleSet = new Set(myRoleRows.map((r) => r.roleId));
  const topics: GroupTopicDto[] = rows.map((t) => {
    const allowed = Array.isArray(t.allowedRoleIds) ? t.allowedRoleIds : [];
    const roleAllowed = allowed.length === 0 || allowed.some((rid) => myRoleSet.has(rid));
    const canPost = isMod || (!t.adminOnly && roleAllowed);
    return {
      id: t.id,
      chatId: t.chatId,
      name: t.name,
      icon: t.icon,
      category: t.category,
      position: t.position,
      adminOnly: t.adminOnly,
      allowedRoleIds: allowed,
      canPost,
    };
  });

  return { topics, canManage: isMod };
}

export async function createGroupTopic(
  db: Db,
  chatId: string,
  input: {
    name: string;
    icon?: string;
    category?: string;
    adminOnly?: boolean;
    allowedRoleIds?: string[];
  }
) {
  const existing = await db
    .select({ id: groupTopics.id })
    .from(groupTopics)
    .where(eq(groupTopics.chatId, chatId));
  if (existing.length >= 25) {
    throw new Error("Maximum 25 topics per group");
  }
  const cleanName = input.name
    .trim()
    .toLowerCase()
    .replace(/^#+/, "")
    .replace(/\s+/g, "-")
    .slice(0, 36);
  const [created] = await db
    .insert(groupTopics)
    .values({
      chatId,
      name: cleanName || "channel",
      icon: (input.icon || "#").slice(0, 6),
      category: (input.category || "Text Channels").trim().slice(0, 32),
      position: existing.length,
      adminOnly: Boolean(input.adminOnly),
      allowedRoleIds: (input.allowedRoleIds ?? []).slice(0, 10),
    })
    .returning();
  return created!;
}

export async function deleteGroupTopic(
  db: Db,
  chatId: string,
  topicId: string
): Promise<boolean> {
  const deleted = await db
    .delete(groupTopics)
    .where(and(eq(groupTopics.id, topicId), eq(groupTopics.chatId, chatId)))
    .returning({ id: groupTopics.id });
  return deleted.length > 0;
}

export async function getGroupModerationConfig(db: Db, chatId: string) {
  const [row] = await db
    .select({
      slowmodeSeconds: chats.slowmodeSeconds,
      automodWords: chats.automodWords,
    })
    .from(chats)
    .where(eq(chats.id, chatId))
    .limit(1);
  if (!row) return null;
  return {
    slowmodeSeconds: row.slowmodeSeconds ?? 0,
    automodWords: Array.isArray(row.automodWords) ? row.automodWords : [],
  };
}

export async function updateGroupModerationConfig(
  db: Db,
  chatId: string,
  input: { slowmodeSeconds?: number; automodWords?: string[] }
) {
  const patch: Partial<typeof chats.$inferInsert> = { updatedAt: new Date() };
  if (typeof input.slowmodeSeconds === "number") {
    patch.slowmodeSeconds = Math.max(0, Math.min(3600, Math.floor(input.slowmodeSeconds)));
  }
  if (Array.isArray(input.automodWords)) {
    patch.automodWords = Array.from(
      new Set(
        input.automodWords
          .map((w) => w.trim().toLowerCase())
          .filter((w) => w.length >= 2 && w.length <= 40)
      )
    ).slice(0, 50);
  }
  await db.update(chats).set(patch).where(eq(chats.id, chatId));
  return getGroupModerationConfig(db, chatId);
}

/**
 * Enforces group sub-channel topic permissions, Auto-Moderation word filters,
 * and per-member Slowmode cooldowns before creating a message.
 */
export async function enforceChatModerationAndSlowmode(
  db: Db,
  input: {
    chatId: string;
    senderId: string;
    content?: string | null;
    topicId?: string | null;
  }
): Promise<{ ok: true } | { ok: false; status: 403 | 422 | 429; error: string }> {
  const [chatRow] = await db
    .select({
      type: chats.type,
      slowmodeSeconds: chats.slowmodeSeconds,
      automodWords: chats.automodWords,
    })
    .from(chats)
    .where(eq(chats.id, input.chatId))
    .limit(1);

  if (!chatRow || chatRow.type !== "group") {
    return { ok: true };
  }

  const [part] = await db
    .select({ role: chatParticipants.role })
    .from(chatParticipants)
    .where(
      and(
        eq(chatParticipants.chatId, input.chatId),
        eq(chatParticipants.userId, input.senderId)
      )
    )
    .limit(1);
  const isMod = part?.role === "owner" || part?.role === "admin";

  // 1. Sub-channel topic permission check
  if (input.topicId) {
    const [topic] = await db
      .select()
      .from(groupTopics)
      .where(
        and(
          eq(groupTopics.id, input.topicId),
          eq(groupTopics.chatId, input.chatId)
        )
      )
      .limit(1);
    if (!topic) {
      return { ok: false, status: 422, error: "Topic does not exist in this group" };
    }
    if (!isMod) {
      if (topic.adminOnly) {
        return { ok: false, status: 403, error: "Only group admins can post in this channel" };
      }
      const allowed = Array.isArray(topic.allowedRoleIds) ? topic.allowedRoleIds : [];
      if (allowed.length > 0) {
        const myRoles = await db
          .select({ roleId: groupMemberRoles.roleId })
          .from(groupMemberRoles)
          .where(
            and(
              eq(groupMemberRoles.chatId, input.chatId),
              eq(groupMemberRoles.userId, input.senderId)
            )
          );
        const set = new Set(myRoles.map((r) => r.roleId));
        if (!allowed.some((rid) => set.has(rid))) {
          return { ok: false, status: 403, error: "Your role cannot post in this channel" };
        }
      }
    }
  }

  // Moderators bypass slowmode and automod keyword blocks
  if (isMod) return { ok: true };

  // 2. Auto-moderation keyword check
  const blockedWords = Array.isArray(chatRow.automodWords) ? chatRow.automodWords : [];
  if (blockedWords.length > 0 && input.content) {
    const lower = input.content.toLowerCase();
    for (const word of blockedWords) {
      if (word && lower.includes(word.toLowerCase())) {
        return {
          ok: false,
          status: 422,
          error: `Message blocked by group AutoMod filter ("${word}")`,
        };
      }
    }
  }

  // 3. Per-member Slowmode check (uses messages_unread_idx: chatId, senderId, createdAt)
  const slowSec = chatRow.slowmodeSeconds ?? 0;
  if (slowSec > 0) {
    const since = new Date(Date.now() - slowSec * 1000);
    const [recent] = await db
      .select({ createdAt: messages.createdAt })
      .from(messages)
      .where(
        and(
          eq(messages.chatId, input.chatId),
          eq(messages.senderId, input.senderId),
          gte(messages.createdAt, since)
        )
      )
      .orderBy(desc(messages.createdAt))
      .limit(1);
    if (recent) {
      const waitSec = Math.max(
        1,
        Math.ceil((recent.createdAt.getTime() + slowSec * 1000 - Date.now()) / 1000)
      );
      return {
        ok: false,
        status: 429,
        error: `Slowmode active — wait ${waitSec}s before sending another message`,
      };
    }
  }

  return { ok: true };
}

export async function listGroupEvents(
  db: Db,
  chatId: string,
  viewerId: string
): Promise<GroupEventDto[]> {
  const cutoff = new Date(Date.now() - 6 * 60 * 60_000);
  const events = await db
    .select({
      id: groupEvents.id,
      chatId: groupEvents.chatId,
      creatorId: groupEvents.creatorId,
      title: groupEvents.title,
      description: groupEvents.description,
      kind: groupEvents.kind,
      startsAt: groupEvents.startsAt,
      endsAt: groupEvents.endsAt,
      creatorName: users.displayName,
      creatorUsername: users.username,
    })
    .from(groupEvents)
    .innerJoin(users, eq(users.id, groupEvents.creatorId))
    .where(and(eq(groupEvents.chatId, chatId), gte(groupEvents.startsAt, cutoff)))
    .orderBy(asc(groupEvents.startsAt))
    .limit(30);

  if (events.length === 0) return [];
  const rsvpRows = await db
    .select()
    .from(groupEventRsvps)
    .where(
      inArray(
        groupEventRsvps.eventId,
        events.map((e) => e.id)
      )
    );

  return events.map((ev) => {
    const forEv = rsvpRows.filter((r) => r.eventId === ev.id);
    const goingCount = forEv.filter((r) => r.status === "going").length;
    const interestedCount = forEv.filter((r) => r.status === "interested").length;
    const mine = forEv.find((r) => r.userId === viewerId)?.status ?? null;
    return {
      id: ev.id,
      chatId: ev.chatId,
      creatorId: ev.creatorId,
      creatorName: ev.creatorName || `@${ev.creatorUsername}`,
      title: ev.title,
      description: ev.description,
      kind: (ev.kind as GroupEventDto["kind"]) || "hangout",
      startsAt: ev.startsAt.toISOString(),
      endsAt: ev.endsAt ? ev.endsAt.toISOString() : null,
      goingCount,
      interestedCount,
      myStatus: mine === "going" || mine === "interested" ? mine : null,
    };
  });
}

export async function createGroupEvent(
  db: Db,
  input: {
    chatId: string;
    creatorId: string;
    title: string;
    description?: string | null;
    kind: "hangout" | "voice" | "listening" | "game";
    startsAt: Date;
    endsAt?: Date | null;
  }
) {
  const [ev] = await db
    .insert(groupEvents)
    .values({
      chatId: input.chatId,
      creatorId: input.creatorId,
      title: input.title.trim().slice(0, 100),
      description: input.description?.trim().slice(0, 400) || null,
      kind: input.kind,
      startsAt: input.startsAt,
      endsAt: input.endsAt ?? null,
    })
    .returning();

  await db
    .insert(groupEventRsvps)
    .values({
      eventId: ev!.id,
      userId: input.creatorId,
      status: "going",
    })
    .onConflictDoNothing();

  return ev!;
}

export async function setGroupEventRsvp(
  db: Db,
  eventId: string,
  userId: string,
  status: "going" | "interested" | "none",
  chatId?: string
): Promise<boolean> {
  const [ev] = await db
    .select({ id: groupEvents.id })
    .from(groupEvents)
    .where(
      chatId
        ? and(eq(groupEvents.id, eventId), eq(groupEvents.chatId, chatId))
        : eq(groupEvents.id, eventId)
    )
    .limit(1);
  if (!ev) return false;

  if (status === "none") {
    await db
      .delete(groupEventRsvps)
      .where(
        and(eq(groupEventRsvps.eventId, eventId), eq(groupEventRsvps.userId, userId))
      );
    return true;
  }
  await db
    .insert(groupEventRsvps)
    .values({ eventId, userId, status, updatedAt: new Date() })
    .onConflictDoUpdate({
      target: [groupEventRsvps.eventId, groupEventRsvps.userId],
      set: { status, updatedAt: new Date() },
    });
  return true;
}

export async function deleteGroupEvent(
  db: Db,
  chatId: string,
  eventId: string,
  actorId: string,
  isMod: boolean
): Promise<boolean> {
  const [ev] = await db
    .select({ creatorId: groupEvents.creatorId })
    .from(groupEvents)
    .where(and(eq(groupEvents.id, eventId), eq(groupEvents.chatId, chatId)))
    .limit(1);
  if (!ev) return false;
  if (!isMod && ev.creatorId !== actorId) return false;
  await db.delete(groupEvents).where(eq(groupEvents.id, eventId));
  return true;
}
