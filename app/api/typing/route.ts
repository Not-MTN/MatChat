import { NextRequest, NextResponse } from "next/server";
import { requireUnlockedUser } from "@/lib/api";
import { listTypingForUser } from "@/lib/realtime";

/**
 * GET /api/typing — who is currently typing/recording in the caller's chats.
 *
 * Reads the in-process store filled by POST /api/chats/:id/typing. Nothing is
 * persisted: a process restart (or TTL expiry) clears every indicator, which
 * is the same self-healing property as the SSE path.
 *
 * This exists so the indicator still appears when a proxy buffers the SSE
 * stream. Authorization is the store's `audience` list, which is the chat's
 * other participants at the moment the signal was published.
 */
export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET(req: NextRequest) {
  const gate = await requireUnlockedUser(req);
  if (!gate.ok) return gate.response;

  return NextResponse.json({ chats: listTypingForUser(gate.user.id) });
}
