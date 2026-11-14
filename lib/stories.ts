import { and, asc, desc, eq, gt, inArray, ne } from "drizzle-orm";
import type { Db } from "@/lib/db";
import {
  chatParticipants,
  chats,
  contacts,
  userStories,
  userStoryViews,
  users,
} from "@/db/schema";
import { blockedUserIds } from "@/lib/privacy-queries";
import type { MusicTrack } from "@/lib/player";
import { musicTrackSchema } from "@/lib/music/track-schema";

export const STORY_TTL_MS = 24 * 60 * 60_000;
export const STORY_ARCHIVE_MS = 30 * 24 * 60 * 60_000;

export function isSafeStoryGradient(value: string | null | undefined): boolean {
  if (!value) return true;
  if (value.length > 180) return false;
  const lower = value.toLowerCase();
  if (
    lower.includes("url(") ||
    lower.includes("expression(") ||
    lower.includes("javascript:") ||
    lower.includes(";") ||
    lower.includes("<") ||
    lower.includes(">")
  ) {
    return false;
  }
  return /^(linear-gradient|radial-gradient)\([#a-z0-9%,.\s-]+\)$/i.test(value.trim()) ||
    /^#[0-9a-f]{3,8}$/i.test(value.trim());
}

export async function allowedStoryAuthorIdsForViewer(
  db: Db,
  viewerId: string
): Promise<Set<string>> {
  const [myContacts, myChatRows, barred] = await Promise.all([
    db
      .select({ contactUserId: contacts.contactUserId })
      .from(contacts)
      .where(eq(contacts.ownerUserId, viewerId))
      .limit(200),
    db
      .select({ chatId: chatParticipants.chatId })
      .from(chatParticipants)
      .innerJoin(chats, eq(chats.id, chatParticipants.chatId))
      .where(
        and(
          eq(chatParticipants.userId, viewerId),
          ne(chats.type, "channel")
        )
      )
      .limit(100),
    blockedUserIds(db, viewerId),
  ]);

  let peerIds: string[] = [];
  if (myChatRows.length > 0) {
    const shared = await db
      .select({ userId: chatParticipants.userId })
      .from(chatParticipants)
      .where(
        inArray(
          chatParticipants.chatId,
          myChatRows.map((c) => c.chatId)
        )
      )
      .limit(400);
    peerIds = shared.map((s) => s.userId);
  }

  return new Set(
    [viewerId, ...myContacts.map((c) => c.contactUserId), ...peerIds].filter(
      (uid) => uid === viewerId || !barred.has(uid)
    )
  );
}

export type StoryItemDto = {
  id: string;
  userId: string;
  kind: "text" | "photo" | "music";
  caption: string | null;
  mediaUrl: string | null;
  bgGradient: string | null;
  musicTrack: MusicTrack | null;
  createdAt: string;
  expiresAt: string;
  viewed: boolean;
  myReaction: string | null;
  viewCount: number;
  reactions: { emoji: string; count: number }[];
};

export type StoryRingDto = {
  userId: string;
  username: string;
  displayName: string | null;
  name: string | null;
  image: string | null;
  avatarDecoration: string | null;
  isSelf: boolean;
  hasUnseen: boolean;
  stories: StoryItemDto[];
};

export async function listFeedStories(
  db: Db,
  viewerId: string
): Promise<StoryRingDto[]> {
  const now = new Date();
  const allowedSet = await allowedStoryAuthorIdsForViewer(db, viewerId);
  const allowedUserIds = Array.from(allowedSet);

  if (allowedUserIds.length === 0) return [];

  const storyRows = await db
    .select({
      story: userStories,
      username: users.username,
      displayName: users.displayName,
      name: users.name,
      image: users.image,
      avatarDecoration: users.avatarDecoration,
      accountStatus: users.accountStatus,
    })
    .from(userStories)
    .innerJoin(users, eq(users.id, userStories.userId))
    .where(
      and(
        inArray(userStories.userId, allowedUserIds),
        gt(userStories.expiresAt, now)
      )
    )
    .orderBy(asc(userStories.createdAt))
    .limit(200);

  const activeRows = storyRows.filter((r) => r.accountStatus === "active");
  if (activeRows.length === 0) return [];

  const viewRows = await db
    .select()
    .from(userStoryViews)
    .where(
      inArray(
        userStoryViews.storyId,
        activeRows.map((r) => r.story.id)
      )
    );

  const byAuthor = new Map<string, StoryRingDto>();
  for (const r of activeRows) {
    const s = r.story;
    const viewsForStory = viewRows.filter((v) => v.storyId === s.id);
    const myView = viewsForStory.find((v) => v.viewerId === viewerId);
    const parsedTrack = s.musicTrack ? musicTrackSchema.safeParse(s.musicTrack) : null;

    const reactionCounts = new Map<string, number>();
    for (const v of viewsForStory) {
      if (v.reaction) {
        reactionCounts.set(v.reaction, (reactionCounts.get(v.reaction) ?? 0) + 1);
      }
    }

    const isAuthor = s.userId === viewerId;
    const item: StoryItemDto = {
      id: s.id,
      userId: s.userId,
      kind: (s.kind as StoryItemDto["kind"]) || "text",
      caption: s.caption,
      mediaUrl: s.mediaUrl,
      bgGradient: isSafeStoryGradient(s.bgGradient) ? s.bgGradient : null,
      musicTrack: parsedTrack?.success ? parsedTrack.data : null,
      createdAt: s.createdAt.toISOString(),
      expiresAt: s.expiresAt.toISOString(),
      viewed: isAuthor || Boolean(myView),
      myReaction: myView?.reaction ?? null,
      viewCount: isAuthor
        ? viewsForStory.filter((v) => v.viewerId !== s.userId).length
        : 0,
      reactions: isAuthor
        ? [...reactionCounts.entries()].map(([emoji, count]) => ({
            emoji,
            count,
          }))
        : [],
    };

    const existing = byAuthor.get(s.userId) ?? {
      userId: s.userId,
      username: r.username,
      displayName: r.displayName,
      name: r.name,
      image: r.image,
      avatarDecoration: r.avatarDecoration,
      isSelf: s.userId === viewerId,
      hasUnseen: false,
      stories: [],
    };
    existing.stories.push(item);
    if (!item.viewed) existing.hasUnseen = true;
    byAuthor.set(s.userId, existing);
  }

  return [...byAuthor.values()].sort((a, b) => {
    if (a.isSelf !== b.isSelf) return a.isSelf ? -1 : 1;
    if (a.hasUnseen !== b.hasUnseen) return a.hasUnseen ? -1 : 1;
    return 0;
  });
}

/** Own stories remain private after the feed expires, for 30 days. */
export async function listStoryArchive(db: Db, userId: string) {
  const rows = await db.select().from(userStories).where(and(eq(userStories.userId, userId),
    gt(userStories.createdAt, new Date(Date.now() - STORY_ARCHIVE_MS))))
    .orderBy(desc(userStories.createdAt)).limit(200);
  return rows.map((s) => ({ id: s.id, kind: s.kind, caption: s.caption, mediaUrl: s.mediaUrl,
    bgGradient: isSafeStoryGradient(s.bgGradient) ? s.bgGradient : null,
    createdAt: s.createdAt.toISOString(), expiresAt: s.expiresAt.toISOString() }));
}

export async function createUserStory(
  db: Db,
  userId: string,
  input: {
    kind: "text" | "photo" | "music";
    caption?: string | null;
    mediaUrl?: string | null;
    bgGradient?: string | null;
    musicTrack?: MusicTrack | null;
  }
) {
  const now = new Date();
  const activeMine = await db
    .select({ id: userStories.id })
    .from(userStories)
    .where(and(eq(userStories.userId, userId), gt(userStories.expiresAt, now)));
  if (activeMine.length >= 15) {
    throw new Error("Maximum 15 active stories per 24 hours");
  }

  const [created] = await db
    .insert(userStories)
    .values({
      userId,
      kind: input.kind,
      caption: input.caption?.trim().slice(0, 280) || null,
      mediaUrl: input.mediaUrl || null,
      bgGradient:
        input.bgGradient && isSafeStoryGradient(input.bgGradient)
          ? input.bgGradient.trim()
          : "linear-gradient(135deg, #5865f2 0%, #eb459e 55%, #f59e0b 100%)",
      musicTrack: input.musicTrack ?? null,
      createdAt: now,
      expiresAt: new Date(now.getTime() + STORY_TTL_MS),
    })
    .returning();

  return created!;
}

export async function markStoryViewed(
  db: Db,
  storyId: string,
  viewerId: string,
  reaction?: string | null
): Promise<boolean> {
  const [story] = await db
    .select({ userId: userStories.userId, expiresAt: userStories.expiresAt })
    .from(userStories)
    .where(eq(userStories.id, storyId))
    .limit(1);
  if (!story || story.expiresAt <= new Date()) return false;

  const allowedAuthors = await allowedStoryAuthorIdsForViewer(db, viewerId);
  if (!allowedAuthors.has(story.userId)) return false;

  const cleanReaction = reaction ? reaction.trim().slice(0, 12) : undefined;
  await db
    .insert(userStoryViews)
    .values({
      storyId,
      viewerId,
      reaction: cleanReaction ?? null,
      viewedAt: new Date(),
    })
    .onConflictDoUpdate({
      target: [userStoryViews.storyId, userStoryViews.viewerId],
      set: {
        viewedAt: new Date(),
        ...(cleanReaction !== undefined ? { reaction: cleanReaction } : {}),
      },
    });
  return true;
}

/** Viewer identities are visible only to the author of an unexpired story. */
export async function listStoryViewers(db: Db, storyId: string, authorId: string) {
  const [story] = await db.select({ id: userStories.id }).from(userStories).where(and(
    eq(userStories.id, storyId), eq(userStories.userId, authorId), gt(userStories.expiresAt, new Date())
  )).limit(1);
  if (!story) return null;
  const rows = await db.select({ id: users.id, username: users.username, name: users.name,
    displayName: users.displayName, image: users.image, reaction: userStoryViews.reaction, viewedAt: userStoryViews.viewedAt,
  }).from(userStoryViews).innerJoin(users, eq(users.id, userStoryViews.viewerId)).where(and(
    eq(userStoryViews.storyId, storyId), ne(userStoryViews.viewerId, authorId), eq(users.accountStatus, "active")
  )).orderBy(desc(userStoryViews.viewedAt));
  return rows.map((row) => ({ ...row, viewedAt: row.viewedAt.toISOString() }));
}

export async function deleteUserStory(
  db: Db,
  storyId: string,
  userId: string
): Promise<boolean> {
  const deleted = await db
    .delete(userStories)
    .where(and(eq(userStories.id, storyId), eq(userStories.userId, userId)))
    .returning({ id: userStories.id });
  return deleted.length > 0;
}
