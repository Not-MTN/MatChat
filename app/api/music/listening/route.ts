import { and, desc, eq, gt } from "drizzle-orm";
import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import { db } from "@/lib/db";
import { chatParticipants, chats, listeningSessions, users } from "@/db/schema";
import { requireUnlockedUser, badRequest, forbidden, readBody } from "@/lib/api";
import { enforceLimit } from "@/lib/rate-limit";
import { SECRET_CHAT_TYPE } from "@/lib/constants";
import { musicTrackRefSchema } from "@/lib/music/track-schema";
import { resolveVerifiedTrack } from "@/lib/music/resolve-track";
import { notifyChat } from "@/lib/realtime";

export const dynamic = "force-dynamic";

const SESSION_TTL_MS = 45_000;

const update = z.object({
  chatId: z.uuid(),
  track: musicTrackRefSchema,
  playing: z.boolean(),
  positionMs: z.number().int().min(0).max(86_400_000),
});

const query = z.object({
  chatId: z.uuid(),
  hostId: z.uuid().optional(),
});

const stop = z.object({ chatId: z.uuid() });

async function allowed(chatId: string, userId: string) {
  const [row] = await db
    .select({ type: chats.type })
    .from(chats)
    .innerJoin(chatParticipants, eq(chatParticipants.chatId, chats.id))
    .where(and(eq(chats.id, chatId), eq(chatParticipants.userId, userId)))
    .limit(1);
  return !!row && row.type !== SECRET_CHAT_TYPE;
}

export async function GET(req: NextRequest) {
  const gate = await requireUnlockedUser(req);
  if (!gate.ok) return gate.response;

  const parsed = query.safeParse({
    chatId: req.nextUrl.searchParams.get("chatId"),
    hostId: req.nextUrl.searchParams.get("hostId") || undefined,
  });
  if (!parsed.success) return badRequest("Invalid listening session query");

  if (!(await allowed(parsed.data.chatId, gate.user.id))) return forbidden();

  const now = new Date();

  if (parsed.data.hostId) {
    const [state] = await db
      .select()
      .from(listeningSessions)
      .innerJoin(
        chatParticipants,
        and(
          eq(chatParticipants.chatId, listeningSessions.chatId),
          eq(chatParticipants.userId, listeningSessions.hostId)
        )
      )
      .innerJoin(users, eq(users.id, listeningSessions.hostId))
      .where(
        and(
          eq(listeningSessions.chatId, parsed.data.chatId),
          eq(listeningSessions.hostId, parsed.data.hostId),
          eq(users.accountStatus, "active"),
          gt(listeningSessions.expiresAt, now)
        )
      )
      .limit(1);

    const row = state?.listening_sessions;
    return NextResponse.json(
      {
        session: row
          ? {
              hostId: row.hostId,
              chatId: row.chatId,
              track: row.track,
              playing: row.playing,
              positionMs: row.positionMs,
              partyQueue: Array.isArray(row.partyQueue) ? row.partyQueue : [],
              reactions: Array.isArray(row.reactions) ? row.reactions : [],
              listeners: Array.isArray(row.listeners) ? row.listeners : [],
              updatedAt: row.updatedAt.getTime(),
            }
          : null,
        serverNow: Date.now(),
      },
      { headers: { "Cache-Control": "no-store" } }
    );
  }

  // List active listening party rooms in this chat
  const states = await db
    .select()
    .from(listeningSessions)
    .innerJoin(
      chatParticipants,
      and(
        eq(chatParticipants.chatId, listeningSessions.chatId),
        eq(chatParticipants.userId, listeningSessions.hostId)
      )
    )
    .innerJoin(users, eq(users.id, listeningSessions.hostId))
    .where(
      and(
        eq(listeningSessions.chatId, parsed.data.chatId),
        eq(users.accountStatus, "active"),
        gt(listeningSessions.expiresAt, now)
      )
    )
    .orderBy(desc(listeningSessions.updatedAt))
    .limit(10);

  const sessions = states.map((s) => {
    const row = s.listening_sessions;
    const u = s.users;
    return {
      hostId: row.hostId,
      hostName: u.displayName || u.name || u.username,
      hostImage: u.image,
      chatId: row.chatId,
      track: row.track,
      playing: row.playing,
      positionMs: row.positionMs,
      partyQueue: Array.isArray(row.partyQueue) ? row.partyQueue : [],
      reactions: Array.isArray(row.reactions) ? row.reactions : [],
      listeners: Array.isArray(row.listeners) ? row.listeners : [],
      updatedAt: row.updatedAt.getTime(),
    };
  });

  return NextResponse.json(
    {
      sessions,
      session: sessions[0] ?? null,
      serverNow: Date.now(),
    },
    { headers: { "Cache-Control": "no-store" } }
  );
}

export async function POST(req: NextRequest) {
  const gate = await requireUnlockedUser(req);
  if (!gate.ok) return gate.response;
  const limited = await enforceLimit(db, "musicListening", `user:${gate.user.id}`);
  if (limited) return limited;

  const parsed = await readBody(req, update);
  if (!parsed.ok) return parsed.response;
  const { chatId, track, positionMs, playing } = parsed.data;
  if (!(await allowed(chatId, gate.user.id))) return forbidden();

  // Never use a URL supplied by the host — resolve server-side.
  const verified = await resolveVerifiedTrack(db, track);
  if (!verified) return badRequest("This track cannot be shared live");

  const now = new Date();
  const expiresAt = new Date(now.getTime() + SESSION_TTL_MS);

  await Promise.all([
    db
      .insert(listeningSessions)
      .values({
        chatId,
        hostId: gate.user.id,
        track: verified,
        playing,
        positionMs,
        updatedAt: now,
        expiresAt,
      })
      .onConflictDoUpdate({
        target: [listeningSessions.hostId, listeningSessions.chatId],
        set: {
          track: verified,
          playing,
          positionMs,
          updatedAt: now,
          expiresAt,
        },
      }),
    db
      .update(users)
      .set({
        activeListening: {
          track: verified,
          playing,
          positionMs,
          updatedAt: now.toISOString(),
          expiresAt: expiresAt.toISOString(),
        },
      })
      .where(eq(users.id, gate.user.id)),
  ]);

  await notifyChat(db, chatId, "music");
  return NextResponse.json({ ok: true });
}

export async function DELETE(req: NextRequest) {
  const gate = await requireUnlockedUser(req);
  if (!gate.ok) return gate.response;
  const limited = await enforceLimit(db, "musicListening", `user:${gate.user.id}`);
  if (limited) return limited;

  const parsed = await readBody(req, stop);
  if (!parsed.ok) return parsed.response;

  const [removed] = await Promise.all([
    db
      .delete(listeningSessions)
      .where(
        and(
          eq(listeningSessions.hostId, gate.user.id),
          eq(listeningSessions.chatId, parsed.data.chatId)
        )
      )
      .returning({ id: listeningSessions.id }),
    db
      .update(users)
      .set({ activeListening: null })
      .where(eq(users.id, gate.user.id)),
  ]);

  if (removed.length && (await allowed(parsed.data.chatId, gate.user.id))) {
    await notifyChat(db, parsed.data.chatId, "music");
  }
  return NextResponse.json({ ok: true });
}
