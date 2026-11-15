import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import { badRequest, requireUnlockedUser } from "@/lib/api";
import { listCallHistory } from "@/lib/call-history";
import { db } from "@/lib/db";
export async function GET(req: NextRequest) {
  const gate = await requireUnlockedUser(req);
  if (!gate.ok) return gate.response;
  const chatId = req.nextUrl.searchParams.get("chatId") || undefined;
  if (chatId && !z.uuid().safeParse(chatId).success) return badRequest("Invalid chat id");
  const calls = await listCallHistory(db, gate.user.id, chatId);
  return NextResponse.json({ calls }, { headers: { "Cache-Control": "no-store" } });
}
