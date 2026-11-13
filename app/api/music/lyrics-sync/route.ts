import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import { eq } from "drizzle-orm";
import { db } from "@/lib/db";
import { musicSongs } from "@/db/schema";
import { enforceLimit } from "@/lib/rate-limit";
import {
  gateTwoStep,
  notFound,
  readBody,
  readQuery,
  requireUser,
  unauthorized,
} from "@/lib/api";

export const dynamic = "force-dynamic";

const getSchema = z.object({
  trackId: z.uuid(),
});

const postSchema = z.object({
  trackId: z.uuid(),
  syncedLyrics: z.string().trim().min(1).max(24_000),
});

export async function GET(req: NextRequest) {
  const user = await requireUser(req);
  if (!user) return unauthorized();
  const locked = await gateTwoStep(req, user.id);
  if (locked) return locked;

  const parsed = readQuery(req, getSchema);
  if (!parsed.ok) return parsed.response;

  const [song] = await db
    .select({ id: musicSongs.id, syncedLyrics: musicSongs.syncedLyrics })
    .from(musicSongs)
    .where(eq(musicSongs.id, parsed.data.trackId))
    .limit(1);
  if (!song) return notFound("Song");

  return NextResponse.json({ syncedLyrics: song.syncedLyrics ?? null });
}

export async function POST(req: NextRequest) {
  const user = await requireUser(req);
  if (!user) return unauthorized();
  const locked = await gateTwoStep(req, user.id);
  if (locked) return locked;

  const limited = await enforceLimit(db, "musicLyricsOp", `user:${user.id}`);
  if (limited) return limited;

  const parsed = await readBody(req, postSchema);
  if (!parsed.ok) return parsed.response;

  const [song] = await db
    .select({ id: musicSongs.id })
    .from(musicSongs)
    .where(eq(musicSongs.id, parsed.data.trackId))
    .limit(1);
  if (!song) return notFound("Song");

  await db
    .update(musicSongs)
    .set({ syncedLyrics: parsed.data.syncedLyrics })
    .where(eq(musicSongs.id, song.id));

  return NextResponse.json({ ok: true, syncedLyrics: parsed.data.syncedLyrics });
}
