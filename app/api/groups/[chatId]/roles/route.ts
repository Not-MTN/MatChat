import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import { db } from "@/lib/db";
import { enforceLimit } from "@/lib/rate-limit";
import { notifyChat } from "@/lib/realtime";
import {
  badRequest,
  forbidden,
  gateTwoStep,
  notFound,
  readBody,
  requireUser,
  unauthorized,
} from "@/lib/api";
import {
  createGroupRole,
  getGroupMemberRoleLevel,
  getGroupRosterWithRoles,
} from "@/lib/group-roles";

export const dynamic = "force-dynamic";

const createRoleSchema = z.object({
  name: z.string().trim().min(1).max(40),
  color: z.string().regex(/^#[0-9a-fA-F]{6}$/, "Invalid hex color"),
});

async function chatIdParam(
  params: Record<string, string | string[] | undefined>
): Promise<string | null> {
  const raw = Array.isArray(params.chatId) ? params.chatId[0] : params.chatId;
  const parsed = z.uuid().safeParse(raw);
  return parsed.success ? parsed.data : null;
}

/**
 * GET  /api/groups/[chatId]/roles — Discord right-hand member roster + custom colored roles.
 * POST /api/groups/[chatId]/roles — Create a custom colored role (group owner/admin).
 */
export async function GET(
  req: NextRequest,
  { params }: { params: Promise<Record<string, string | string[] | undefined>> }
) {
  const user = await requireUser(req);
  if (!user) return unauthorized();
  const locked = await gateTwoStep(req, user.id);
  if (locked) return locked;

  const chatId = await chatIdParam(await params);
  if (!chatId) return badRequest("Invalid chat id");

  const roster = await getGroupRosterWithRoles(db, chatId, user.id);
  if (!roster) return notFound("Group");
  return NextResponse.json(roster);
}

export async function POST(
  req: NextRequest,
  { params }: { params: Promise<Record<string, string | string[] | undefined>> }
) {
  const user = await requireUser(req);
  if (!user) return unauthorized();
  const locked = await gateTwoStep(req, user.id);
  if (locked) return locked;

  const limited = await enforceLimit(db, "membershipOp", `user:${user.id}`);
  if (limited) return limited;

  const chatId = await chatIdParam(await params);
  if (!chatId) return badRequest("Invalid chat id");

  const myRole = await getGroupMemberRoleLevel(db, chatId, user.id);
  if (!myRole) return notFound("Group");
  if (myRole !== "owner" && myRole !== "admin") return forbidden();

  const parsed = await readBody(req, createRoleSchema);
  if (!parsed.ok) return parsed.response;

  try {
    const role = await createGroupRole(db, chatId, parsed.data);
    await notifyChat(db, chatId, "chat");
    return NextResponse.json({ role }, { status: 201 });
  } catch (err) {
    return badRequest((err as Error)?.message || "Could not create role");
  }
}
