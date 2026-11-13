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
  readQuery,
  requireUser,
  unauthorized,
} from "@/lib/api";
import {
  addProfileGuestbookEntry,
  deleteProfileGuestbookEntry,
  listProfileGuestbookEntries,
} from "@/lib/discord-profile-queries";
import { eq } from "drizzle-orm";
import { users } from "@/db/schema";
import { parseProfileStyle } from "@/lib/discord-profile";
import { blockedUserIds } from "@/lib/privacy-queries";

export const dynamic = "force-dynamic";

const postSchema = z.object({
  message: z.string().trim().max(180).optional().default(""),
  vibeEmoji: z.string().trim().max(40).nullable().optional(),
  doodleSvg: z
    .string()
    .trim()
    .max(4000)
    .refine(
      (val) => !val || (/^[\s0-9MLCQZ.,-]+$/i.test(val) && !/[<>]/.test(val)),
      "Invalid doodle path"
    )
    .nullable()
    .optional(),
});

const deleteQuerySchema = z.object({
  entryId: z.uuid(),
});

export async function GET(req: NextRequest, ctx: { params: Promise<{ id: string }> }) {
  const user = await requireUser(req);
  if (!user) return unauthorized();
  const locked = await gateTwoStep(req, user.id);
  if (locked) return locked;

  const { id } = await ctx.params;
  if (!z.uuid().safeParse(id).success) return notFound("User");

  const entries = await listProfileGuestbookEntries(db, id, 24);
  return NextResponse.json({ entries });
}

export async function POST(req: NextRequest, ctx: { params: Promise<{ id: string }> }) {
  const user = await requireUser(req);
  if (!user) return unauthorized();
  const locked = await gateTwoStep(req, user.id);
  if (locked) return locked;

  const limited = await enforceLimit(db, "guestbookOp", `user:${user.id}`);
  if (limited) return limited;

  const { id } = await ctx.params;
  if (!z.uuid().safeParse(id).success) return notFound("User");

  const [target] = await db
    .select({ id: users.id, profileStyle: users.profileStyle })
    .from(users)
    .where(eq(users.id, id))
    .limit(1);
  if (!target) return notFound("User");

  const style = parseProfileStyle(target.profileStyle);
  if (style.guestbookEnabled === false && target.id !== user.id) {
    return forbidden();
  }

  // Check block list
  const barred = await blockedUserIds(db, user.id);
  if (barred.has(id)) {
    return forbidden();
  }

  const parsed = await readBody(req, postSchema);
  if (!parsed.ok) return parsed.response;

  if (!parsed.data.message && !parsed.data.vibeEmoji && !parsed.data.doodleSvg) {
    return badRequest("Write a note, pick a vibe reaction, or draw a signature");
  }

  const entry = await addProfileGuestbookEntry(db, {
    profileUserId: id,
    authorId: user.id,
    message: parsed.data.message,
    vibeEmoji: parsed.data.vibeEmoji ?? null,
    doodleSvg: parsed.data.doodleSvg ?? null,
  });

  return NextResponse.json({ entry }, { status: 201 });
}

export async function DELETE(req: NextRequest, ctx: { params: Promise<{ id: string }> }) {
  const user = await requireUser(req);
  if (!user) return unauthorized();
  const locked = await gateTwoStep(req, user.id);
  if (locked) return locked;

  const limited = await enforceLimit(db, "guestbookOp", `user:${user.id}`);
  if (limited) return limited;

  const { id } = await ctx.params;
  if (!z.uuid().safeParse(id).success) return notFound("User");

  const parsed = readQuery(req, deleteQuerySchema);
  if (!parsed.ok) return parsed.response;

  const ok = await deleteProfileGuestbookEntry(db, parsed.data.entryId, user.id);
  if (!ok) return notFound("Entry");
  return NextResponse.json({ ok: true });
}
