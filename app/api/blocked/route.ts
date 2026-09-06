import { NextRequest, NextResponse } from "next/server";
import { db } from "@/lib/db";
import { blockUser, listBlockedUsers, unblockUser } from "@/lib/queries";
import { badRequest, readBody, gateTwoStep, requireUser, unauthorized } from "@/lib/api";
import { z } from "zod";

const bodySchema = z.object({
  userId: z.uuid(),
});

export async function GET(req: NextRequest) {
  const user = await requireUser(req);
  if (!user) return unauthorized();
  const locked = await gateTwoStep(req, user.id);
  if (locked) return locked;
  const list = await listBlockedUsers(db, user.id);
  return NextResponse.json(list);
}

export async function POST(req: NextRequest) {
  const user = await requireUser(req);
  if (!user) return unauthorized();
  const locked = await gateTwoStep(req, user.id);
  if (locked) return locked;
  const parsed = await readBody(req, bodySchema);
  if (!parsed.ok) return parsed.response;
  const outcome = await blockUser(db, user.id, parsed.data.userId);
  if (outcome === "self") return badRequest("You cannot block yourself");
  return NextResponse.json({ ok: true, exists: outcome === "exists" });
}

export async function DELETE(req: NextRequest) {
  const user = await requireUser(req);
  if (!user) return unauthorized();
  const locked = await gateTwoStep(req, user.id);
  if (locked) return locked;
  const parsed = await readBody(req, bodySchema);
  if (!parsed.ok) return parsed.response;
  const removed = await unblockUser(db, user.id, parsed.data.userId);
  return NextResponse.json({ removed });
}
