import { NextRequest, NextResponse } from "next/server";
import { auth } from "@/lib/auth";
import { db, messages, chatParticipants, chats } from "@/lib/db";
import { and, eq, desc } from "drizzle-orm";

export async function GET(req: NextRequest) {
  const session = await auth.api.getSession({ headers: req.headers });
  if (!session?.user) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });

  const chatId = req.nextUrl.searchParams.get("chatId");
  if (!chatId) return NextResponse.json({ error: "chatId required" }, { status: 400 });

  const participant = await db.query.chatParticipants.findFirst({
    where: and(eq(chatParticipants.chatId, chatId), eq(chatParticipants.userId, session.user.id)),
  });
  if (!participant) return NextResponse.json({ error: "Forbidden" }, { status: 403 });

  const msgs = await db.select().from(messages).where(eq(messages.chatId, chatId)).orderBy(desc(messages.createdAt)).limit(50);
  return NextResponse.json(msgs.reverse());
}

export async function POST(req: NextRequest) {
  const session = await auth.api.getSession({ headers: req.headers });
  if (!session?.user) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });

  const { chatId, content } = await req.json();
  if (!chatId || !content?.trim()) return NextResponse.json({ error: "chatId and content required" }, { status: 400 });

  const participant = await db.query.chatParticipants.findFirst({
    where: and(eq(chatParticipants.chatId, chatId), eq(chatParticipants.userId, session.user.id)),
  });
  if (!participant) return NextResponse.json({ error: "Forbidden" }, { status: 403 });

  const [newMsg] = await db.insert(messages).values({ chatId, senderId: session.user.id, content: content.trim() }).returning();
  await db.update(chats).set({ lastMessageAt: new Date() }).where(eq(chats.id, chatId));
  return NextResponse.json(newMsg);
}
