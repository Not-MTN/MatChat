import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import { and, eq } from "drizzle-orm";
import { db } from "@/lib/db";
import { chatParticipants } from "@/db/schema";
import { enforceLimit } from "@/lib/rate-limit";
import {
  forbidden,
  gateTwoStep,
  notFound,
  readBody,
  requireUser,
  unauthorized,
} from "@/lib/api";
import {
  getGroupMemberProfile,
  upsertGroupMemberProfile,
} from "@/lib/discord-profile-queries";

export const dynamic = "force-dynamic";

const safeOptionalUrl = z
  .string()
  .trim()
  .max(2000)
  .refine((val) => {
    if (!val) return true;
    if (val.startsWith("/") && !val.startsWith("//")) return true;
    try {
      const u = new URL(val);
      return u.protocol === "https:" || u.protocol === "http:";
    } catch {
      return false;
    }
  }, "Invalid URL")
  .nullable()
  .optional();

const putSchema = z.object({
  nickname: z.string().trim().max(60).nullable().optional(),
  avatarUrl: safeOptionalUrl,
  bannerUrl: safeOptionalUrl,
  bio: z.string().trim().max(240).nullable().optional(),
});

export async function GET(req: NextRequest, ctx: { params: Promise<{ chatId: string }> }) {
  const user = await requireUser(req);
  if (!user) return unauthorized();
  const locked = await gateTwoStep(req, user.id);
  if (locked) return locked;

  const { chatId: id } = await ctx.params;
  if (!z.uuid().safeParse(id).success) return notFound("Group");

  const [member] = await db
    .select({ chatId: chatParticipants.chatId })
    .from(chatParticipants)
    .where(and(eq(chatParticipants.chatId, id), eq(chatParticipants.userId, user.id)))
    .limit(1);
  if (!member) return forbidden();

  const profile = await getGroupMemberProfile(db, id, user.id);
  return NextResponse.json({ profile });
}

export async function PUT(req: NextRequest, ctx: { params: Promise<{ chatId: string }> }) {
  const user = await requireUser(req);
  if (!user) return unauthorized();
  const locked = await gateTwoStep(req, user.id);
  if (locked) return locked;

  const limited = await enforceLimit(db, "groupProfileOp", `user:${user.id}`);
  if (limited) return limited;

  const { chatId: id } = await ctx.params;
  if (!z.uuid().safeParse(id).success) return notFound("Group");

  const [member] = await db
    .select({ chatId: chatParticipants.chatId })
    .from(chatParticipants)
    .where(and(eq(chatParticipants.chatId, id), eq(chatParticipants.userId, user.id)))
    .limit(1);
  if (!member) return forbidden();

  const parsed = await readBody(req, putSchema);
  if (!parsed.ok) return parsed.response;

  const profile = await upsertGroupMemberProfile(db, {
    chatId: id,
    userId: user.id,
    ...parsed.data,
  });
  return NextResponse.json({ profile });
}
