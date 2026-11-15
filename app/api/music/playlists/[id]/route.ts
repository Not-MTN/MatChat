import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import { db } from "@/lib/db";
import { enforceLimit } from "@/lib/rate-limit";
import {
  badRequest,
  forbidden,
  gateTwoStep,
  notFound,
  readBody,
  requireUser,
  unauthorized,
} from "@/lib/api";
import { hasCapability } from "@/lib/permissions";
import { isSafeMediaUrl } from "@/lib/validation";
import {
  addSongsToPlaylist,
  canCollaborateOnPlaylist,
  canViewPlaylist,
  deletePlaylist,
  playlistDetail,
  removeSongsFromPlaylist,
  movePlaylistSong,
  reorderPlaylistSongs,
  updatePlaylist,
} from "@/lib/music/catalog";

/**
 * GET    /api/music/playlists/:id — one playlist with its songs (visibility-checked).
 * PATCH  /api/music/playlists/:id — rename / re-describe / change visibility or cover.
 * PUT    /api/music/playlists/:id — {op:"add"|"remove"|"reorder", songIds}.
 * DELETE /api/music/playlists/:id — delete playlist (creator or music.playlists admin).
 */
export const dynamic = "force-dynamic";

const patchSchema = z.object({
  title: z.string().trim().min(1).max(200).optional(),
  description: z.string().trim().max(500).nullable().optional(),
  visibility: z.enum(["public", "private", "collaborative"]).optional(),
  coverUrl: z
    .string()
    .trim()
    .max(2048)
    .refine((v) => !v || isSafeMediaUrl(v), "Invalid cover image URL")
    .nullable()
    .optional(),
});

const putSchema = z.discriminatedUnion("op", [
  z.object({ op: z.enum(["add", "remove", "reorder"]), songIds: z.array(z.uuid()).min(1).max(200) }),
  z.object({ op: z.literal("move"), songId: z.uuid(), neighborId: z.uuid(), direction: z.enum(["up", "down"]) }),
]);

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

  const allowed =
    (await canViewPlaylist(db, detail, user.id)) ||
    (detail.origin !== "user" && (await hasCapability(db, user.id, "music.playlists")));
  if (!allowed) return notFound("Playlist");

  return NextResponse.json({ playlist: detail });
}

export async function PATCH(
  req: NextRequest,
  ctx: { params: Promise<{ id: string }> }
) {
  const user = await requireUser(req);
  if (!user) return unauthorized();
  const locked = await gateTwoStep(req, user.id);
  if (locked) return locked;

  const { id } = await ctx.params;
  const existing = await playlistDetail(db, id);
  if (!existing) return badRequest("Playlist not found");

  const isOwner = existing.origin === "user" && existing.createdBy === user.id;
  const isStaffAllowed =
    existing.origin !== "user" && (await hasCapability(db, user.id, "music.playlists"));
  if (!isOwner && !isStaffAllowed) return forbidden();

  const limited = await enforceLimit(
    db,
    isOwner ? "musicUserPlaylistOp" : "musicAdminOp",
    `user:${user.id}`
  );
  if (limited) return limited;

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
  const user = await requireUser(req);
  if (!user) return unauthorized();
  const locked = await gateTwoStep(req, user.id);
  if (locked) return locked;

  const { id } = await ctx.params;
  const detailBefore = await playlistDetail(db, id);
  if (!detailBefore) return badRequest("Playlist not found");

  const canCollab = await canCollaborateOnPlaylist(db, detailBefore, user.id);
  const isStaffAllowed =
    detailBefore.origin !== "user" &&
    (await hasCapability(db, user.id, "music.playlists"));
  if (!canCollab && !isStaffAllowed) return forbidden();

  const limited = await enforceLimit(
    db,
    canCollab ? "musicUserPlaylistOp" : "musicAdminOp",
    `user:${user.id}`
  );
  if (limited) return limited;

  const parsed = await readBody(req, putSchema);
  if (!parsed.ok) return parsed.response;

  if (parsed.data.op === "add") {
    await addSongsToPlaylist(db, id, parsed.data.songIds, user.id);
  } else if (parsed.data.op === "remove") {
    await removeSongsFromPlaylist(db, id, parsed.data.songIds);
  } else if (parsed.data.op === "move") {
    if (!(await movePlaylistSong(db, id, parsed.data.songId, parsed.data.neighborId, parsed.data.direction)))
      return NextResponse.json({ error: "Playlist changed. Refresh and try again.", code: "conflict" }, { status: 409 });
  } else {
    if (!(await reorderPlaylistSongs(db, id, parsed.data.songIds)))
      return NextResponse.json({ error: "Playlist changed. Refresh and try again.", code: "conflict" }, { status: 409 });
  }
  const detail = await playlistDetail(db, id);
  return NextResponse.json({ playlist: detail });
}

export async function DELETE(
  req: NextRequest,
  ctx: { params: Promise<{ id: string }> }
) {
  const user = await requireUser(req);
  if (!user) return unauthorized();
  const locked = await gateTwoStep(req, user.id);
  if (locked) return locked;

  const { id } = await ctx.params;
  const existing = await playlistDetail(db, id);
  if (!existing) return NextResponse.json({ removed: false });

  const isOwner = existing.origin === "user" && existing.createdBy === user.id;
  const isStaffAllowed =
    existing.origin !== "user" && (await hasCapability(db, user.id, "music.playlists"));
  if (!isOwner && !isStaffAllowed) return forbidden();

  const limited = await enforceLimit(
    db,
    isOwner ? "musicUserPlaylistOp" : "musicAdminOp",
    `user:${user.id}`
  );
  if (limited) return limited;

  const removed = await deletePlaylist(db, id);
  return NextResponse.json({ removed });
}
