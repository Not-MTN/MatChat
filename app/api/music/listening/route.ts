import { and, eq, gt } from "drizzle-orm";
import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import { db } from "@/lib/db";
import { chatParticipants, chats, listeningSessions, users } from "@/db/schema";
import { requireUnlockedUser, badRequest, forbidden, readBody, readQuery } from "@/lib/api";
import { enforceLimit } from "@/lib/rate-limit";
import { SECRET_CHAT_TYPE } from "@/lib/constants";
import { authoritativeTrack } from "@/lib/music/providers";
import { songById, songToTrack } from "@/lib/music/catalog";
import { notifyChat } from "@/lib/realtime";

export const dynamic = "force-dynamic";
const ref = z.object({ provider: z.enum(["itunes", "archive", "jamendo", "matchat"]), trackId: z.string().trim().min(1).max(64) });
const update = z.object({ chatId: z.uuid(), track: ref, playing: z.boolean(), positionMs: z.number().int().min(0).max(86_400_000) });
const query = z.object({ chatId: z.uuid(), hostId: z.uuid() });
const stop = z.object({ chatId: z.uuid() });
async function allowed(chatId: string, userId: string) {
  const [row] = await db.select({ type: chats.type }).from(chats).innerJoin(chatParticipants, eq(chatParticipants.chatId, chats.id))
    .where(and(eq(chats.id, chatId), eq(chatParticipants.userId, userId))).limit(1);
  return !!row && row.type !== SECRET_CHAT_TYPE;
}
export async function GET(req: NextRequest) {
  const gate = await requireUnlockedUser(req);
  if (!gate.ok) return gate.response;
  const parsed = readQuery(req, query);
  if (!parsed.ok) return parsed.response;
  if (!(await allowed(parsed.data.chatId, gate.user.id))) return forbidden();
  const [state] = await db.select().from(listeningSessions).innerJoin(chatParticipants,
    and(eq(chatParticipants.chatId, listeningSessions.chatId), eq(chatParticipants.userId, listeningSessions.hostId)))
    .innerJoin(users, eq(users.id, listeningSessions.hostId))
    .where(and(eq(listeningSessions.chatId, parsed.data.chatId), eq(listeningSessions.hostId, parsed.data.hostId), eq(users.accountStatus, "active"), gt(listeningSessions.expiresAt, new Date()))).limit(1);
  const row = state?.listening_sessions;
  return NextResponse.json({ session: row ? { track: row.track, playing: row.playing, positionMs: row.positionMs, updatedAt: row.updatedAt.getTime() } : null, serverNow: Date.now() }, { headers: { "Cache-Control": "no-store" } });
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
  // Never use a URL supplied by the host. A provider identity is re-resolved or
  // an existing catalog entry is read server-side before anyone else plays it.
  const found = track.provider === "matchat" ? await songById(db, track.trackId) : null;
  const verified = found ? songToTrack(found) : track.provider === "matchat" ? null : await authoritativeTrack(track.provider, track.trackId);
  if (!verified) return badRequest("This track cannot be shared live");
  const now = new Date();
  await db.insert(listeningSessions).values({ chatId, hostId: gate.user.id, track: verified, playing, positionMs, updatedAt: now, expiresAt: new Date(now.getTime() + 45_000) })
    .onConflictDoUpdate({ target: [listeningSessions.hostId, listeningSessions.chatId], set: { track: verified, playing, positionMs, updatedAt: now, expiresAt: new Date(now.getTime() + 45_000) } });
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
  const removed = await db.delete(listeningSessions).where(and(eq(listeningSessions.hostId, gate.user.id), eq(listeningSessions.chatId, parsed.data.chatId))).returning({ id: listeningSessions.id });
  if (removed.length && await allowed(parsed.data.chatId, gate.user.id)) await notifyChat(db, parsed.data.chatId, "music");
  return NextResponse.json({ ok: true });
}
