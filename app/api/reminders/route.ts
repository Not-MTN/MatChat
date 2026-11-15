import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import { db } from "@/lib/db";
import { badRequest, notFound, readBody, requireUnlockedUser } from "@/lib/api";
import { enforceLimit } from "@/lib/rate-limit";
import { createReminder, deleteReminder, listReminders } from "@/lib/reminders";

const createSchema = z.object({ messageId: z.uuid(), remindAt: z.iso.datetime({ offset: true }) });
const deleteSchema = z.object({ id: z.uuid() });

export async function GET(req: NextRequest) {
  const gate = await requireUnlockedUser(req);
  if (!gate.ok) return gate.response;
  return NextResponse.json({ reminders: await listReminders(db, gate.user.id) }, { headers: { "Cache-Control": "no-store" } });
}

export async function POST(req: NextRequest) {
  const gate = await requireUnlockedUser(req);
  if (!gate.ok) return gate.response;
  const limited = await enforceLimit(db, "messageReminder", `user:${gate.user.id}`);
  if (limited) return limited;
  const body = await readBody(req, createSchema);
  if (!body.ok) return body.response;
  const at = new Date(body.data.remindAt);
  const delta = at.getTime() - Date.now();
  if (!Number.isFinite(delta) || delta < 30_000 || delta > 366 * 86400_000) return badRequest("Choose a time between 30 seconds and one year from now.");
  const row = await createReminder(db, gate.user.id, body.data.messageId, at);
  if (!row) return notFound("Message");
  return NextResponse.json({ reminder: { id: row.id, chatId: row.chatId, messageId: row.messageId, remindAt: row.remindAt } }, { status: 201 });
}

export async function DELETE(req: NextRequest) {
  const gate = await requireUnlockedUser(req);
  if (!gate.ok) return gate.response;
  const limited = await enforceLimit(db, "messageReminder", `user:${gate.user.id}`);
  if (limited) return limited;
  const body = await readBody(req, deleteSchema);
  if (!body.ok) return body.response;
  if (!(await deleteReminder(db, gate.user.id, body.data.id))) return notFound("Reminder");
  return NextResponse.json({ ok: true });
}
