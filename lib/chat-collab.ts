import { randomUUID } from "node:crypto";
import { and, desc, eq } from "drizzle-orm";
import type { Db } from "@/lib/db";
import { chatChecklists, chatWhiteboards, users } from "@/db/schema";

export type ChecklistItem = {
  id: string;
  text: string;
  done: boolean;
  completedBy?: string | null;
};

export type ChatChecklistDto = {
  id: string;
  chatId: string;
  creatorId: string;
  creatorName: string;
  title: string;
  items: ChecklistItem[];
  createdAt: string;
  updatedAt: string;
};

export type WhiteboardStroke = {
  id: string;
  authorId: string;
  color: string;
  width: number;
  points: [number, number][];
};

export async function listChatChecklists(
  db: Db,
  chatId: string
): Promise<ChatChecklistDto[]> {
  const rows = await db
    .select({
      row: chatChecklists,
      displayName: users.displayName,
      username: users.username,
    })
    .from(chatChecklists)
    .innerJoin(users, eq(users.id, chatChecklists.creatorId))
    .where(eq(chatChecklists.chatId, chatId))
    .orderBy(desc(chatChecklists.createdAt))
    .limit(30);

  return rows.map((r) => ({
    id: r.row.id,
    chatId: r.row.chatId,
    creatorId: r.row.creatorId,
    creatorName: r.displayName || `@${r.username}`,
    title: r.row.title,
    items: Array.isArray(r.row.items) ? (r.row.items as ChecklistItem[]) : [],
    createdAt: r.row.createdAt.toISOString(),
    updatedAt: r.row.updatedAt.toISOString(),
  }));
}

export async function createChatChecklist(
  db: Db,
  input: {
    chatId: string;
    creatorId: string;
    title: string;
    items: string[];
  }
) {
  const normalized: ChecklistItem[] = input.items
    .map((t) => t.trim())
    .filter(Boolean)
    .slice(0, 30)
    .map((text) => ({
      id: randomUUID(),
      text: text.slice(0, 160),
      done: false,
      completedBy: null,
    }));

  const [created] = await db
    .insert(chatChecklists)
    .values({
      chatId: input.chatId,
      creatorId: input.creatorId,
      title: input.title.trim().slice(0, 120),
      items: normalized,
    })
    .returning();
  return created!;
}

export async function mutateChatChecklist(
  db: Db,
  input: {
    chatId: string;
    checklistId: string;
    actorName: string;
    action: "toggle" | "add" | "remove";
    itemId?: string;
    text?: string;
  }
) {
  const [existing] = await db
    .select()
    .from(chatChecklists)
    .where(
      and(
        eq(chatChecklists.id, input.checklistId),
        eq(chatChecklists.chatId, input.chatId)
      )
    )
    .limit(1);
  if (!existing) return null;

  let items: ChecklistItem[] = Array.isArray(existing.items)
    ? [...(existing.items as ChecklistItem[])]
    : [];

  if (input.action === "toggle" && input.itemId) {
    items = items.map((it) =>
      it.id === input.itemId
        ? {
            ...it,
            done: !it.done,
            completedBy: !it.done ? input.actorName : null,
          }
        : it
    );
  } else if (input.action === "add" && input.text?.trim()) {
    if (items.length < 40) {
      items.push({
        id: randomUUID(),
        text: input.text.trim().slice(0, 160),
        done: false,
        completedBy: null,
      });
    }
  } else if (input.action === "remove" && input.itemId) {
    items = items.filter((it) => it.id !== input.itemId);
  }

  const [updated] = await db
    .update(chatChecklists)
    .set({ items, updatedAt: new Date() })
    .where(eq(chatChecklists.id, existing.id))
    .returning();
  return updated ?? null;
}

export async function deleteChatChecklist(
  db: Db,
  chatId: string,
  checklistId: string
): Promise<boolean> {
  const deleted = await db
    .delete(chatChecklists)
    .where(
      and(eq(chatChecklists.id, checklistId), eq(chatChecklists.chatId, chatId))
    )
    .returning({ id: chatChecklists.id });
  return deleted.length > 0;
}

export async function getChatWhiteboard(db: Db, chatId: string) {
  const [row] = await db
    .select()
    .from(chatWhiteboards)
    .where(eq(chatWhiteboards.chatId, chatId))
    .limit(1);

  return {
    chatId,
    strokes: Array.isArray(row?.strokes)
      ? (row!.strokes as WhiteboardStroke[])
      : [],
    updatedAt: row?.updatedAt ? row.updatedAt.toISOString() : null,
  };
}

export async function mutateChatWhiteboard(
  db: Db,
  input: {
    chatId: string;
    userId: string;
    action: "stroke" | "undo" | "clear";
    stroke?: { color: string; width: number; points: [number, number][] };
  }
) {
  const current = await getChatWhiteboard(db, input.chatId);
  let strokes = [...current.strokes];

  if (input.action === "clear") {
    strokes = [];
  } else if (input.action === "undo") {
    for (let i = strokes.length - 1; i >= 0; i--) {
      if (strokes[i]?.authorId === input.userId) {
        strokes.splice(i, 1);
        break;
      }
    }
  } else if (input.action === "stroke" && input.stroke) {
    const pts = input.stroke.points
      .slice(0, 240)
      .map(
        ([x, y]) =>
          [
            Math.round(Math.max(0, Math.min(1000, x)) * 10) / 10,
            Math.round(Math.max(0, Math.min(1000, y)) * 10) / 10,
          ] as [number, number]
      );
    if (pts.length >= 1) {
      strokes.push({
        id: randomUUID(),
        authorId: input.userId,
        color: input.stroke.color.slice(0, 24),
        width: Math.max(1, Math.min(24, input.stroke.width)),
        points: pts,
      });
      if (strokes.length > 350) {
        strokes = strokes.slice(strokes.length - 350);
      }
    }
  }

  const now = new Date();
  await db
    .insert(chatWhiteboards)
    .values({
      chatId: input.chatId,
      strokes,
      updatedBy: input.userId,
      updatedAt: now,
    })
    .onConflictDoUpdate({
      target: chatWhiteboards.chatId,
      set: {
        strokes,
        updatedBy: input.userId,
        updatedAt: now,
      },
    });

  return { chatId: input.chatId, strokes, updatedAt: now.toISOString() };
}
