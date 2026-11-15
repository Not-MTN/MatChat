import { NextRequest, NextResponse } from "next/server";
import { and, desc, eq, exists, ilike, inArray, isNull, lt, ne, or, sql } from "drizzle-orm";
import { z } from "zod";
import { attachments, chatParticipants, chats, messages } from "@/db/schema";
import { badRequest, requireUnlockedUser } from "@/lib/api";
import { db } from "@/lib/db";
import { enforceLimit } from "@/lib/rate-limit";
import { containsPattern } from "@/lib/like";

const paramsSchema = z.object({ kind: z.enum(["photo", "video", "voice", "file", "link"]), q: z.string().trim().max(100).default(""),
  before: z.iso.datetime({ offset: true }).optional(), beforeId: z.uuid().optional() }).refine((v) => !!v.before === !!v.beforeId);
const kinds = { photo: ["photo"], video: ["video", "video_message"], voice: ["voice", "audio"], file: ["document", "file"], link: [] };
export async function GET(req: NextRequest, ctx: { params: Promise<{ chatId: string }> }) {
  const gate = await requireUnlockedUser(req);
  if (!gate.ok) return gate.response;
  const limited = await enforceLimit(db, "userSearch", `user:${gate.user.id}`);
  if (limited) return limited;
  const chatId = z.uuid().safeParse((await ctx.params).chatId);
  const parsed = paramsSchema.safeParse(Object.fromEntries(req.nextUrl.searchParams));
  if (!chatId.success || !parsed.success) return badRequest("Invalid library query");
  const { kind, q, before, beforeId } = parsed.data;
  const match = containsPattern(q);
  const typeCondition = kind === "link" ? sql`${messages.content} ~* 'https?://'` : exists(db.select({ one: sql`1` }).from(attachments)
    .where(and(eq(attachments.messageId, messages.id), inArray(attachments.type, kinds[kind]))));
  const nameCondition = kind === "link" ? undefined : exists(db.select({ one: sql`1` }).from(attachments)
    .where(and(eq(attachments.messageId, messages.id), inArray(attachments.type, kinds[kind]), ilike(attachments.filename, match))));
  const rows = await db.select({ id: messages.id, createdAt: sql<string>`to_char(${messages.createdAt} at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"')`, content: messages.content,
    filename: kind === "link" ? sql<string | null>`null` : sql<string | null>`(select ${attachments.filename} from ${attachments} where ${attachments.messageId} = ${messages.id} and ${attachments.type} in (${sql.join(kinds[kind].map((v) => sql`${v}`), sql`, `)}) order by ${attachments.id} limit 1)` })
    .from(messages).innerJoin(chats, eq(chats.id, messages.chatId))
    .innerJoin(chatParticipants, and(eq(chatParticipants.chatId, chats.id), eq(chatParticipants.userId, gate.user.id)))
    .where(and(eq(messages.chatId, chatId.data), ne(chats.type, "secret"), isNull(messages.deletedAt), isNull(messages.timedSeconds), typeCondition,
      q ? or(ilike(messages.content, match), nameCondition) : undefined,
      before && beforeId ? or(sql`${messages.createdAt} < ${before}::timestamptz`, and(sql`${messages.createdAt} = ${before}::timestamptz`, lt(messages.id, beforeId))) : undefined))
    .orderBy(desc(messages.createdAt), desc(messages.id)).limit(31);
  const page = rows.slice(0, 30);
  const tail = page[page.length - 1];
  return NextResponse.json({ items: page.map((r) => ({ ...r, content: r.content?.slice(0, 500) ?? "" })),
    next: rows.length > 30 && tail ? { before: tail.createdAt, beforeId: tail.id } : null }, { headers: { "Cache-Control": "no-store" } });
}
