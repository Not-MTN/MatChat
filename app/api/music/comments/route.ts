import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import { and, asc, eq } from "drizzle-orm";
import { db } from "@/lib/db";
import { musicTimedComments, users } from "@/db/schema";
import { enforceLimit } from "@/lib/rate-limit";
import {
  forbidden,
  gateTwoStep,
  notFound,
  readBody,
  readQuery,
  requireUser,
  unauthorized,
} from "@/lib/api";

export const dynamic = "force-dynamic";

const getSchema = z.object({
  provider: z.enum(["itunes", "archive", "jamendo", "matchat"]),
  trackId: z.string().trim().min(1).max(120),
});

const postSchema = z.object({
  provider: z.enum(["itunes", "archive", "jamendo", "matchat"]),
  trackId: z.string().trim().min(1).max(120),
  timestampMs: z.number().int().min(0).max(86_400_000),
  emoji: z.string().trim().max(40).nullable().optional(),
  comment: z.string().trim().max(140).nullable().optional(),
});

const deleteSchema = z.object({
  id: z.uuid(),
});

export async function GET(req: NextRequest) {
  const user = await requireUser(req);
  if (!user) return unauthorized();
  const locked = await gateTwoStep(req, user.id);
  if (locked) return locked;

  const parsed = readQuery(req, getSchema);
  if (!parsed.ok) return parsed.response;

  const rows = await db
    .select({
      id: musicTimedComments.id,
      userId: musicTimedComments.userId,
      timestampMs: musicTimedComments.timestampMs,
      emoji: musicTimedComments.emoji,
      body: musicTimedComments.body,
      createdAt: musicTimedComments.createdAt,
      username: users.username,
      displayName: users.displayName,
      name: users.name,
      image: users.image,
    })
    .from(musicTimedComments)
    .innerJoin(users, eq(users.id, musicTimedComments.userId))
    .where(
      and(
        eq(musicTimedComments.provider, parsed.data.provider),
        eq(musicTimedComments.trackId, parsed.data.trackId)
      )
    )
    .orderBy(asc(musicTimedComments.timestampMs))
    .limit(80);

  return NextResponse.json({
    items: rows.map((r) => ({
      id: r.id,
      userId: r.userId,
      authorName: r.displayName || r.name || r.username || "Listener",
      authorImage: r.image,
      timestampMs: r.timestampMs,
      emoji: r.emoji,
      comment: r.body,
      createdAt: r.createdAt.toISOString(),
    })),
  });
}

export async function POST(req: NextRequest) {
  const user = await requireUser(req);
  if (!user) return unauthorized();
  const locked = await gateTwoStep(req, user.id);
  if (locked) return locked;

  const limited = await enforceLimit(db, "musicCommentOp", `user:${user.id}`);
  if (limited) return limited;

  const parsed = await readBody(req, postSchema);
  if (!parsed.ok) return parsed.response;

  const d = parsed.data;
  const [inserted] = await db
    .insert(musicTimedComments)
    .values({
      provider: d.provider,
      trackId: d.trackId,
      userId: user.id,
      timestampMs: d.timestampMs,
      emoji: d.emoji || "🔥",
      body: d.comment || null,
    })
    .returning();

  return NextResponse.json(
    {
      item: {
        id: inserted!.id,
        userId: user.id,
        authorName: user.name || user.username || "You",
        authorImage: user.image ?? null,
        timestampMs: inserted!.timestampMs,
        emoji: inserted!.emoji,
        comment: inserted!.body,
        createdAt: inserted!.createdAt.toISOString(),
      },
    },
    { status: 201 }
  );
}

export async function DELETE(req: NextRequest) {
  const user = await requireUser(req);
  if (!user) return unauthorized();
  const locked = await gateTwoStep(req, user.id);
  if (locked) return locked;

  const limited = await enforceLimit(db, "musicCommentOp", `user:${user.id}`);
  if (limited) return limited;

  const parsed = readQuery(req, deleteSchema);
  if (!parsed.ok) return parsed.response;

  const [existing] = await db
    .select({ id: musicTimedComments.id, userId: musicTimedComments.userId })
    .from(musicTimedComments)
    .where(eq(musicTimedComments.id, parsed.data.id))
    .limit(1);
  if (!existing) return notFound("Comment");
  if (existing.userId !== user.id) return forbidden();

  await db.delete(musicTimedComments).where(eq(musicTimedComments.id, existing.id));
  return NextResponse.json({ ok: true });
}
