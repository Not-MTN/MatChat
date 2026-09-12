import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import { db } from "@/lib/db";
import { enforceLimit } from "@/lib/rate-limit";
import { badRequest, forbidden, gateTwoStep, readBody, requireUser, unauthorized } from "@/lib/api";
import { hasCapability } from "@/lib/permissions";
import {
  addSongsToPlaylist,
  deletePlaylist,
  playlistDetail,
  removeSongFromPlaylist,
  updatePlaylist,
} from "@/lib/music/catalog";

/**
 * GET    /api/music/playlists/:id — one playlist with its songs, in order.
 * PATCH  /api/music/playlists/:id — rename / re-describe (admins).
 * PUT    /api/music/playlists/:id — {op:"add"|"remove", songIds} (admins).
 * DELETE /api/music/playlists/:id — drop the playlist (admins).
 */
export const dynamic = "force-dynamic";

const patchSchema = z.object({
  title: z.string().trim().min(1).max(200).optional(),
  description: z.string().trim().max(500).nullable().optional(),
});

const putSchema = z.object({
  op: z.enum(["add", "remove"]),
  songIds: z.array(z.string().trim().min(1).max(64)).min(1).max(100),
});

async function adminGate(req: NextRequest): Promise<{ ok: true; userId: string } | { ok: false; response: NextResponse }> {
  const user = await requireUser(req);
  if (!user) return { ok: false, response: unauthorized() };
  const locked = await gateTwoStep(req, user.id);
  if (locked) return { ok: false, response: locked };
  if (!(await hasCapability(db, user.id, "music.playlists"))) return { ok: false, response: forbidden() };
  const limited = await enforceLimit(db, "musicAdminOp", `user:${user.id}`);
  if (limited) return { ok: false, response: limited };
  return { ok: true, userId: user.id };
}

export async function GET(
  req: NextRequest,
  ctx: { params: Promise<{ id: string }> }
) {
  const user = await requireUser(req);
  if (!user) return unauthorized();
  const locked = await gateTwoStep(req, user.id);
  if (locked) return locked;

  const { id } = await ctx.params;
  const detail = await playlistDetail(db, id);
  if (!detail) return badRequest("Playlist not found");
  return NextResponse.json({ playlist: detail });
}

export async function PATCH(
  req: NextRequest,
  ctx: { params: Promise<{ id: string }> }
) {
  const gate = await adminGate(req);
  if (!gate.ok) return gate.response;
  const { id } = await ctx.params;

  const parsed = await readBody(req, patchSchema);
  if (!parsed.ok) return parsed.response;
  try {
    const updated = await updatePlaylist(db, id, parsed.data);
    if (!updated) return badRequest("Playlist not found");
    const detail = await playlistDetail(db, id);
    return NextResponse.json({ playlist: detail });
  } catch (err) {
    return badRequest((err as Error)?.message || "Couldn't update the playlist");
  }
}

export async function PUT(
  req: NextRequest,
  ctx: { params: Promise<{ id: string }> }
) {
  const gate = await adminGate(req);
  if (!gate.ok) return gate.response;
  const { userId } = gate;
  const { id } = await ctx.params;

  const parsed = await readBody(req, putSchema);
  if (!parsed.ok) return parsed.response;

  const detailBefore = await playlistDetail(db, id);
  if (!detailBefore) return badRequest("Playlist not found");

  if (parsed.data.op === "add") {
    await addSongsToPlaylist(db, id, parsed.data.songIds, userId);
  } else {
    for (const songId of parsed.data.songIds) {
      await removeSongFromPlaylist(db, id, songId);
    }
  }
  const detail = await playlistDetail(db, id);
  return NextResponse.json({ playlist: detail });
}

export async function DELETE(
  req: NextRequest,
  ctx: { params: Promise<{ id: string }> }
) {
  const gate = await adminGate(req);
  if (!gate.ok) return gate.response;
  const { id } = await ctx.params;

  const removed = await deletePlaylist(db, id);
  return NextResponse.json({ removed });
}
