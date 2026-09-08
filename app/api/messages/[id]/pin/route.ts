import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import { db } from "@/lib/db";
import { enforceLimit } from "@/lib/rate-limit";
import { setMessagePin } from "@/lib/queries";
import { badRequest, forbidden, notFound, readBody, gateTwoStep, requireUser, unauthorized } from "@/lib/api";
import { notifyChat } from "@/lib/realtime";

const pinSchema = z.object({ pinned: z.boolean() });

/**
 * POST /api/messages/[id]/pin — pin or unpin a message. Anyone who may post in
 * the chat can pin (any member of a group, the owner of a channel). Returns the
 * updated message so the UI can reflect the new pinned state immediately.
 */
export async function POST(
  req: NextRequest,
  { params }: { params: Promise<Record<string, string | string[] | undefined>> }
) {
  const user = await requireUser(req);
  if (!user) return unauthorized();
  const locked = await gateTwoStep(req, user.id);
  if (locked) return locked;

  // One bucket per user: messageMutate. See LIMITS in lib/rate-limit.ts for why
  // this operation is metered at all.
  const limited = await enforceLimit(db, "messageMutate", `user:${user.id}`);
  if (limited) return limited;

  const resolved = await params;
  const raw = Array.isArray(resolved.id) ? resolved.id[0] : resolved.id;
  const parsed = z.uuid().safeParse(raw);
  if (!parsed.success) return badRequest("Invalid message id");

  const body = await readBody(req, pinSchema);
  if (!body.ok) return body.response;

  const { outcome, message } = await setMessagePin(db, parsed.data, user.id, body.data.pinned);
  if (outcome === "not-found") return notFound("Message");
  if (outcome === "no-member") return forbidden();
  if (outcome === "forbidden") return forbidden();
  if (message) await notifyChat(db, message.chatId, "message-update", { message });
  return NextResponse.json({ message });
}
