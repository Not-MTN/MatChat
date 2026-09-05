import { NextRequest, NextResponse } from "next/server";
import { db } from "@/lib/db";
import { leaveChat, setChatMuted, setChatPinned } from "@/lib/queries";
import { requireUser, unauthorized, notFound, readBody } from "@/lib/api";
import { z } from "zod";

const patchSchema = z.object({
  pinned: z.boolean().optional(),
  muted: z.boolean().optional(),
});

export async function PATCH(
  req: NextRequest,
  ctx: { params: Promise<{ chatId: string }> }
) {
  const user = await requireUser(req);
  if (!user) return unauthorized();
  const { chatId } = await ctx.params;
  const parsed = await readBody(req, patchSchema);
  if (!parsed.ok) return parsed.response;
  if (parsed.data.pinned !== undefined) {
    const ok = await setChatPinned(db, chatId, user.id, parsed.data.pinned);
    if (!ok) return notFound("Chat");
  }
  if (parsed.data.muted !== undefined) {
    const ok = await setChatMuted(db, chatId, user.id, parsed.data.muted);
    if (!ok) return notFound("Chat");
  }
  return NextResponse.json({ ok: true });
}

export async function DELETE(
  req: NextRequest,
  ctx: { params: Promise<{ chatId: string }> }
) {
  const user = await requireUser(req);
  if (!user) return unauthorized();
  const { chatId } = await ctx.params;
  const ok = await leaveChat(db, chatId, user.id);
  if (!ok) return notFound("Chat");
  return NextResponse.json({ ok: true });
}
