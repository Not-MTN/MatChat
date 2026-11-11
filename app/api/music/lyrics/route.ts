import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import { requireUser, unauthorized, gateTwoStep, readQuery } from "@/lib/api";
import { db } from "@/lib/db";
import { enforceLimit } from "@/lib/rate-limit";
import { cleanLyricTitle } from "@/lib/music/lyrics";
import { lookupLyrics } from "@/lib/music/lyrics-provider";

export const dynamic = "force-dynamic";
const schema = z.object({ title: z.string().trim().min(1).max(200), artist: z.string().trim().min(1).max(200), album: z.string().trim().max(200).optional(), duration: z.coerce.number().finite().min(1).max(86400).optional() });

export async function GET(req: NextRequest) {
  const user = await requireUser(req);
  if (!user) return unauthorized();
  const locked = await gateTwoStep(req, user.id);
  if (locked) return locked;
  const limited = await enforceLimit(db, "musicSearch", `user:${user.id}`);
  if (limited) return limited;
  const parsed = readQuery(req, schema);
  if (!parsed.ok) return parsed.response;
  if (!cleanLyricTitle(parsed.data.title)) return NextResponse.json({ error: "Invalid title" }, { status: 400 });
  try {
    return NextResponse.json(await lookupLyrics(parsed.data), { headers: { "Cache-Control": "private, no-store" } });
  } catch {
    return NextResponse.json({ error: "Lyrics service is temporarily unavailable" }, { status: 503 });
  }
}
