import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import { db } from "@/lib/db";
import { enforceLimit } from "@/lib/rate-limit";
import {
  badRequest,
  gateTwoStep,
  notFound,
  readBody,
  requireUser,
  unauthorized,
} from "@/lib/api";
import { deleteUserStory, listStoryViewers, markStoryViewed } from "@/lib/stories";

export const dynamic = "force-dynamic";

const viewSchema = z.object({
  reaction: z.string().trim().max(12).optional(),
});

async function storyIdParam(
  params: Record<string, string | string[] | undefined>
): Promise<string | null> {
  const raw = Array.isArray(params.id) ? params.id[0] : params.id;
  const parsed = z.uuid().safeParse(raw);
  return parsed.success ? parsed.data : null;
}

export async function GET(req: NextRequest, { params }: { params: Promise<Record<string, string | string[] | undefined>> }) {
  const user = await requireUser(req);
  if (!user) return unauthorized();
  const locked = await gateTwoStep(req, user.id);
  if (locked) return locked;
  const id = await storyIdParam(await params);
  if (!id) return badRequest("Invalid story id");
  const viewers = await listStoryViewers(db, id, user.id);
  if (!viewers) return notFound("Story");
  return NextResponse.json({ viewers }, { headers: { "Cache-Control": "private, no-store" } });
}

export async function POST(
  req: NextRequest,
  { params }: { params: Promise<Record<string, string | string[] | undefined>> }
) {
  const user = await requireUser(req);
  if (!user) return unauthorized();
  const locked = await gateTwoStep(req, user.id);
  if (locked) return locked;

  const limited = await enforceLimit(db, "storyOp", `user:${user.id}`);
  if (limited) return limited;

  const id = await storyIdParam(await params);
  if (!id) return badRequest("Invalid story id");

  const parsed = await readBody(req, viewSchema);
  if (!parsed.ok) return parsed.response;

  const ok = await markStoryViewed(db, id, user.id, parsed.data.reaction);
  if (!ok) return notFound("Story");
  return NextResponse.json({ ok: true });
}

export async function DELETE(
  req: NextRequest,
  { params }: { params: Promise<Record<string, string | string[] | undefined>> }
) {
  const user = await requireUser(req);
  if (!user) return unauthorized();
  const locked = await gateTwoStep(req, user.id);
  if (locked) return locked;

  const limited = await enforceLimit(db, "storyOp", `user:${user.id}`);
  if (limited) return limited;

  const id = await storyIdParam(await params);
  if (!id) return badRequest("Invalid story id");

  const ok = await deleteUserStory(db, id, user.id);
  if (!ok) return notFound("Story");
  return NextResponse.json({ ok: true });
}
