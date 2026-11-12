import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import { db } from "@/lib/db";
import { enforceLimit } from "@/lib/rate-limit";
import { badRequest, forbidden, gateTwoStep, readBody, requireUser, unauthorized } from "@/lib/api";
import { hasCapability } from "@/lib/permissions";
import { isSafeMediaUrl } from "@/lib/validation";
import {
  catalogCounts,
  createPlaylist,
  listPlaylists,
  listUserPlaylists,
} from "@/lib/music/catalog";

/**
 * GET  /api/music/playlists — public playlists (`items`) + caller's personal &
 *      collaborative playlists (`myPlaylists`).
 * POST /api/music/playlists — create a personal/collaborative playlist (any
 *      unlocked user, origin="user") or a curated global playlist (staff with
 *      `music.playlists`, origin="manual"|"ai").
 */
export const dynamic = "force-dynamic";

const createSchema = z.object({
  title: z.string().trim().min(1).max(200),
  description: z.string().trim().max(500).optional(),
  songIds: z.array(z.string().trim().min(1).max(64)).max(100).optional(),
  origin: z.enum(["manual", "ai", "user"]).optional(),
  visibility: z.enum(["public", "private", "collaborative"]).optional(),
  chatId: z.uuid().nullable().optional(),
  coverUrl: z
    .string()
    .trim()
    .max(2048)
    .refine((v) => !v || isSafeMediaUrl(v), "Invalid cover image URL")
    .nullable()
    .optional(),
});

export async function GET(req: NextRequest) {
  const user = await requireUser(req);
  if (!user) return unauthorized();
  const locked = await gateTwoStep(req, user.id);
  if (locked) return locked;

  const [playlists, myPlaylists, counts] = await Promise.all([
    listPlaylists(db, 50),
    listUserPlaylists(db, user.id),
    catalogCounts(db),
  ]);
  return NextResponse.json({ items: playlists, myPlaylists, counts });
}

export async function POST(req: NextRequest) {
  const user = await requireUser(req);
  if (!user) return unauthorized();
  const locked = await gateTwoStep(req, user.id);
  if (locked) return locked;

  const parsed = await readBody(req, createSchema);
  if (!parsed.ok) return parsed.response;

  const isStaffPlaylist =
    parsed.data.origin === "manual" || parsed.data.origin === "ai";

  if (isStaffPlaylist) {
    if (!(await hasCapability(db, user.id, "music.playlists"))) {
      return forbidden();
    }
    const limited = await enforceLimit(db, "musicAdminOp", `user:${user.id}`);
    if (limited) return limited;
  } else {
    const canCurate =
      parsed.data.origin === undefined &&
      parsed.data.visibility === undefined &&
      !parsed.data.chatId &&
      (await hasCapability(db, user.id, "music.playlists"));
    const bucket = canCurate ? "musicAdminOp" : "musicUserPlaylistOp";
    const limited = await enforceLimit(db, bucket, `user:${user.id}`);
    if (limited) return limited;
    if (!canCurate) {
      parsed.data.origin = "user";
    }
  }

  try {
    const playlist = await createPlaylist(db, user.id, parsed.data);
    return NextResponse.json({ playlist }, { status: 201 });
  } catch (err) {
    return badRequest((err as Error)?.message || "Couldn't create that playlist");
  }
}
