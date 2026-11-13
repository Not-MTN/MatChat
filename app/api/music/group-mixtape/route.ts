import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import { and, desc, eq, inArray, isNull } from "drizzle-orm";
import { db } from "@/lib/db";
import { chatParticipants, chats, messages, users } from "@/db/schema";
import { gateTwoStep, readQuery, requireUser, unauthorized } from "@/lib/api";
import { musicFromMessage } from "@/lib/chat-format";

export const dynamic = "force-dynamic";

const querySchema = z.object({
  chatId: z.uuid().optional(),
});

/**
 * GET /api/music/group-mixtape — auto-collected "Group Mixtape" playlists
 * gathering every song shared across the user's group chats!
 */
export async function GET(req: NextRequest) {
  const user = await requireUser(req);
  if (!user) return unauthorized();
  const locked = await gateTwoStep(req, user.id);
  if (locked) return locked;

  const parsed = readQuery(req, querySchema);
  if (!parsed.ok) return parsed.response;

  const memberships = await db
    .select({
      chatId: chats.id,
      name: chats.name,
      image: chats.image,
      type: chats.type,
    })
    .from(chatParticipants)
    .innerJoin(chats, eq(chats.id, chatParticipants.chatId))
    .where(eq(chatParticipants.userId, user.id));

  const groupChats = memberships.filter(
    (c) =>
      (c.type === "group" || c.type === "channel") &&
      (!parsed.data.chatId || c.chatId === parsed.data.chatId)
  );
  if (groupChats.length === 0) {
    return NextResponse.json({ groups: [], mixtapes: [] });
  }

  const chatIds = groupChats.map((g) => g.chatId);
  const musicMsgs = await db
    .select({
      id: messages.id,
      chatId: messages.chatId,
      senderId: messages.senderId,
      type: messages.type,
      metadata: messages.metadata,
      createdAt: messages.createdAt,
      senderName: users.displayName,
      senderUsername: users.username,
    })
    .from(messages)
    .innerJoin(users, eq(users.id, messages.senderId))
    .where(
      and(
        inArray(messages.chatId, chatIds),
        eq(messages.type, "music"),
        isNull(messages.deletedAt)
      )
    )
    .orderBy(desc(messages.createdAt))
    .limit(200);

  const byChat = new Map<
    string,
    {
      chatId: string;
      title: string;
      image: string | null;
      tracks: Array<{
        provider: "itunes" | "archive" | "jamendo" | "matchat";
        trackId: string;
        title: string;
        artist: string;
        album?: string;
        artworkUrl?: string;
        previewUrl?: string;
        sourceUrl?: string;
        durationMs?: number;
        sharedById: string;
        sharedBy: string;
        sharedAt: string;
      }>;
    }
  >();

  for (const g of groupChats) {
    byChat.set(g.chatId, {
      chatId: g.chatId,
      title: `${g.name || "Group"} Mixtape`,
      image: g.image,
      tracks: [],
    });
  }

  for (const m of musicMsgs) {
    const share = musicFromMessage({ type: m.type, metadata: m.metadata });
    if (!share) continue;
    const bucket = byChat.get(m.chatId);
    if (!bucket) continue;
    if (
      bucket.tracks.some(
        (t) => t.provider === share.provider && t.trackId === share.trackId
      )
    ) {
      continue;
    }
    bucket.tracks.push({
      provider: share.provider,
      trackId: share.trackId,
      title: share.title,
      artist: share.artist,
      album: share.album,
      artworkUrl: share.artworkUrl,
      previewUrl: share.previewUrl,
      sourceUrl: share.sourceUrl,
      durationMs: share.durationMs,
      sharedById: m.senderId,
      sharedBy: m.senderName || m.senderUsername || "Member",
      sharedAt: m.createdAt.toISOString(),
    });
  }

  const groups = Array.from(byChat.values())
    .filter((m) => m.tracks.length > 0)
    .map((g) => ({
      ...g,
      trackCount: g.tracks.length,
    }));

  return NextResponse.json({ groups, mixtapes: groups });
}
