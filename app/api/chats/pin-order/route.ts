import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import { db } from "@/lib/db";
import { reorderPinnedChats } from "@/lib/queries";
import { readBody, requireUnlockedUser } from "@/lib/api";

const reorderSchema = z.object({
  // The caller's pinned chats in their new 1..n order. reorderPinnedChats
  // validates that this is EXACTLY the set currently pinned for the caller (no
  // missing, foreign, duplicate or over-the-limit ids), so a client can neither
  // smuggle an unpinned chat into the pinned section, drop one silently, nor
  // reorder someone else's list.
  chatIds: z.array(z.string().uuid()).max(100),
});

/**
 * PUT /api/chats/pin-order — persist a new pinned-chat arrangement.
 *
 * A static segment: Next.js matches `pin-order` over the dynamic [chatId]
 * route, which is exactly why this is a PUT on the collection rather than
 * another PATCH on one chat — reordering is a whole-list operation.
 */
export async function PUT(req: NextRequest) {
  const gate = await requireUnlockedUser(req);
  if (!gate.ok) return gate.response;
  const user = gate.user;

  const parsed = await readBody(req, reorderSchema);
  if (!parsed.ok) return parsed.response;

  const result = await reorderPinnedChats(db, user.id, parsed.data.chatIds);
  if (result === "mismatch") {
    return NextResponse.json({ error: "Pinned chat list does not match" }, { status: 409 });
  }
  return NextResponse.json({ ok: true });
}
