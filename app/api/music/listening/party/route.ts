import { NextRequest, NextResponse } from "next/server";
import { and, eq, sql } from "drizzle-orm";
import { z } from "zod";
import { db } from "@/lib/db";
import { chatParticipants, chats, listeningSessions, users } from "@/db/schema";
import { SECRET_CHAT_TYPE } from "@/lib/constants";
import { getBlockRelation } from "@/lib/queries";
import {
  badRequest,
  forbidden,
  gateTwoStep,
  notFound,
  readBody,
  requireUser,
  unauthorized,
} from "@/lib/api";
import { enforceLimit } from "@/lib/rate-limit";
import { musicTrackRefSchema, type MusicTrack } from "@/lib/music/track-schema";
import { resolveVerifiedTrack } from "@/lib/music/resolve-track";
import { notifyChat } from "@/lib/realtime";
import { logger } from "@/lib/log";

/**
 * POST /api/music/listening/party
 * Interactive Listening Party Room actions:
 * - join / leave: live listener avatar roster
 * - enqueue: suggest a track to the shared party queue (server-verified!)
 * - vote: toggle upvote on a queued party track (auto-sorted by vote count)
 * - popNext: host pops the highest-voted track from the party queue
 * - react: send a floating beat-drop reaction emoji to everyone tuned in
 */
export const dynamic = "force-dynamic";

export type PartyQueueEntry = {
  id: string;
  track: MusicTrack;
  addedBy: string;
  addedByName: string;
  votes: string[];
  addedAt: string;
};

export type PartyReactionEntry = {
  id: string;
  emoji: string;
  userId: string;
  userName: string;
  createdAt: string;
};

export type PartyListenerEntry = {
  userId: string;
  name: string;
  image: string | null;
  joinedAt: string;
};

const ALLOWED_EMOJIS = ["🔥", "💜", "🪩", "⚡", "🥹", "🎧"] as const;

const partyActionSchema = z.discriminatedUnion("action", [
  z.object({
    action: z.enum(["join", "leave"]),
    chatId: z.uuid(),
    hostId: z.uuid(),
  }),
  z.object({
    action: z.literal("enqueue"),
    chatId: z.uuid(),
    hostId: z.uuid(),
    track: musicTrackRefSchema,
  }),
  z.object({
    action: z.literal("vote"),
    chatId: z.uuid(),
    hostId: z.uuid(),
    itemId: z.string().min(1).max(64),
  }),
  z.object({
    action: z.literal("popNext"),
    chatId: z.uuid(),
    hostId: z.uuid(),
  }),
  z.object({
    action: z.literal("react"),
    chatId: z.uuid(),
    hostId: z.uuid(),
    emoji: z.enum(ALLOWED_EMOJIS),
  }),
]);

export async function POST(req: NextRequest) {
  const user = await requireUser(req);
  if (!user) return unauthorized();
  const locked = await gateTwoStep(req, user.id);
  if (locked) return locked;

  const limited = await enforceLimit(db, "musicListening", `user:${user.id}`);
  if (limited) return limited;

  const parsed = await readBody(req, partyActionSchema);
  if (!parsed.ok) return parsed.response;
  const body = parsed.data;

  const [chatRow] = await db
    .select({ type: chats.type })
    .from(chats)
    .innerJoin(chatParticipants, eq(chatParticipants.chatId, chats.id))
    .where(and(eq(chats.id, body.chatId), eq(chatParticipants.userId, user.id)))
    .limit(1);
  if (!chatRow || chatRow.type === SECRET_CHAT_TYPE) {
    return forbidden();
  }

  if (body.hostId !== user.id) {
    const { blocked, blockedBy } = await getBlockRelation(db, user.id, body.hostId);
    if (blocked || blockedBy) {
      return forbidden();
    }
  }

  const [callerRow] = await db
    .select({
      username: users.username,
      name: users.name,
      displayName: users.displayName,
      image: users.image,
    })
    .from(users)
    .where(eq(users.id, user.id))
    .limit(1);

  // Resolve externally supplied references before the retry loop; only the
  // authoritative catalog/provider track may be stored.
  const verified = body.action === "enqueue" ? await resolveVerifiedTrack(db, body.track) : null;
  if (body.action === "enqueue" && !verified) return badRequest("This track cannot be queued live");
  if (body.action === "popNext" && body.hostId !== user.id) return forbidden();

  // Neon HTTP does not support interactive transactions. Compare-and-swap the
  // three JSON columns instead: a conflict means another action won, so re-read
  // and reapply to its state. Host heartbeat updates do not overwrite these fields.
  for (let attempt = 0; attempt < 8; attempt++) {
    const now = new Date();
    const [row] = await db
      .select({ session: listeningSessions })
      .from(listeningSessions)
      .innerJoin(chatParticipants, and(eq(chatParticipants.chatId, listeningSessions.chatId), eq(chatParticipants.userId, listeningSessions.hostId)))
      .where(and(eq(listeningSessions.hostId, body.hostId), eq(listeningSessions.chatId, body.chatId), sql`${listeningSessions.expiresAt} > clock_timestamp()`))
      .limit(1);
    if (!row) return notFound("Listening session");
    const session = row.session;
    const originalQueue = JSON.stringify(session.partyQueue);
    const originalReactions = JSON.stringify(session.reactions);
    const originalListeners = JSON.stringify(session.listeners);
    const partyQueue: PartyQueueEntry[] = Array.isArray(session.partyQueue)
      ? JSON.parse(originalQueue) as PartyQueueEntry[]
      : [];
    const reactions: PartyReactionEntry[] = Array.isArray(session.reactions)
      ? JSON.parse(originalReactions) as PartyReactionEntry[]
      : [];
    const listeners: PartyListenerEntry[] = Array.isArray(session.listeners)
      ? JSON.parse(originalListeners) as PartyListenerEntry[]
      : [];

    const callerName =
      callerRow?.displayName || callerRow?.name || callerRow?.username || "Member";
    let poppedTrack: MusicTrack | null = null;

    if (body.action === "join") {
      const idx = listeners.findIndex((l) => l.userId === user.id);
      const entry: PartyListenerEntry = {
        userId: user.id,
        name: callerName,
        image: callerRow?.image ?? null,
        joinedAt: now.toISOString(),
      };
      if (idx >= 0) listeners[idx] = entry;
      else if (listeners.length < 50) listeners.push(entry);
    } else if (body.action === "leave") {
      const idx = listeners.findIndex((l) => l.userId === user.id);
      if (idx >= 0) listeners.splice(idx, 1);
    } else if (body.action === "enqueue") {
      if (partyQueue.length >= 40) {
        return badRequest("Party queue is full (max 40 tracks)");
      }
      if (!verified) return badRequest("This track cannot be queued live");
      const existing = partyQueue.find(
        (q) =>
          q.track.provider === verified.provider &&
          q.track.trackId === verified.trackId
      );
      if (existing) {
        if (!existing.votes.includes(user.id)) existing.votes.push(user.id);
      } else {
        partyQueue.push({
          id: crypto.randomUUID(),
          track: verified,
          addedBy: user.id,
          addedByName: callerName,
          votes: [user.id],
          addedAt: now.toISOString(),
        });
      }
      partyQueue.sort((a, b) => b.votes.length - a.votes.length);
    } else if (body.action === "vote") {
      const item = partyQueue.find((q) => q.id === body.itemId);
      if (!item) return badRequest("Queue item not found");
      const vIdx = item.votes.indexOf(user.id);
      if (vIdx >= 0) item.votes.splice(vIdx, 1);
      else item.votes.push(user.id);
      partyQueue.sort((a, b) => b.votes.length - a.votes.length);
    } else if (body.action === "popNext") {
      if (body.hostId !== user.id) {
        return forbidden();
      }
      const nextItem = partyQueue.shift();
      poppedTrack = nextItem?.track ?? null;
    } else if (body.action === "react") {
      const cutoffMs = now.getTime() - 20_000;
      const fresh = reactions.filter((r) => Date.parse(r.createdAt) > cutoffMs);
      fresh.push({
        id: crypto.randomUUID(),
        emoji: body.emoji,
        userId: user.id,
        userName: callerName,
        createdAt: now.toISOString(),
      });
      reactions.splice(0, reactions.length, ...fresh.slice(-16));
    }

    const [updated] = await db
      .update(listeningSessions)
      .set({
        partyQueue,
        reactions,
        listeners,
      })
      .where(and(
        eq(listeningSessions.id, session.id),
        sql`${listeningSessions.expiresAt} > clock_timestamp()`,
        sql`exists (select 1 from ${chatParticipants} where ${chatParticipants.chatId} = ${listeningSessions.chatId} and ${chatParticipants.userId} = ${user.id})`,
        sql`exists (select 1 from ${chatParticipants} where ${chatParticipants.chatId} = ${listeningSessions.chatId} and ${chatParticipants.userId} = ${listeningSessions.hostId})`,
        sql`${listeningSessions.partyQueue} = ${originalQueue}::jsonb`,
        sql`${listeningSessions.reactions} = ${originalReactions}::jsonb`,
        sql`${listeningSessions.listeners} = ${originalListeners}::jsonb`
      ))
      .returning();

    if (!updated) continue;
    // Notification failure cannot turn an already committed vote into an error:
    // retrying a toggle after a false failure would undo it.
    try { await notifyChat(db, body.chatId, "music"); }
    catch (err) { logger.warn("listening party notification failed", { code: "party_notify_failed", error: err instanceof Error ? err.name : "unknown" }); }

    return NextResponse.json({
      poppedTrack,
      session: {
        chatId: updated!.chatId,
        hostId: updated!.hostId,
        track: updated!.track,
        playing: updated!.playing,
        positionMs: updated!.positionMs,
        partyQueue,
        reactions,
        listeners,
        updatedAt: updated!.updatedAt.getTime(),
      },
    });
  }
  return NextResponse.json({ error: "The party is busy. Try again.", code: "conflict" }, { status: 409 });
}
