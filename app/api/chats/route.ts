import { NextRequest, NextResponse } from "next/server";
import { auth } from "@/lib/auth";
import { db, chats, chatParticipants } from "@/lib/db";
import { and, eq, inArray } from "drizzle-orm";

export async function GET(req: NextRequest) {
  const session = await auth.api.getSession({ headers: req.headers });
  if (!session?.user) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });

  const userChats = await db
    .select({ id: chats.id, type: chats.type, name: chats.name, lastMessageAt: chats.lastMessageAt })
    .from(chatParticipants)
    .innerJoin(chats, eq(chatParticipants.chatId, chats.id))
    .where(eq(chatParticipants.userId, session.user.id))
    .orderBy(chats.lastMessageAt);

  return NextResponse.json(userChats);
}

export async function POST(req: NextRequest) {
  const session = await auth.api.getSession({ headers: req.headers });
  if (!session?.user) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });

  const { userId: targetUserId } = await req.json();
  if (!targetUserId || targetUserId === session.user.id) {
    return NextResponse.json({ error: "Invalid user" }, { status: 400 });
  }

  const currentUserId = session.user.id;

  // Find existing direct chat with exactly these two participants
  const allDirect = await db.select({ id: chats.id }).from(chats).where(eq(chats.type, "direct"));

  for (const chat of allDirect) {
    const parts = await db.select({ userId: chatParticipants.userId })
      .from(chatParticipants)
      .where(eq(chatParticipants.chatId, chat.id));

    const ids = parts.map(p => p.userId);
    if (ids.length === 2 && ids.includes(currentUserId) && ids.includes(targetUserId)) {
      return NextResponse.json({ id: chat.id, existed: true });
    }
  }

  // Create new
  const [newChat] = await db.insert(chats).values({ type: "direct", createdBy: currentUserId }).returning();

  await db.insert(chatParticipants).values([
    { chatId: newChat.id, userId: currentUserId, role: "member" },
    { chatId: newChat.id, userId: targetUserId, role: "member" },
  ]);

  return NextResponse.json({ id: newChat.id, existed: false });
}
