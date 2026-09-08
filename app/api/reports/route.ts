import { NextRequest, NextResponse } from "next/server";
import { db } from "@/lib/db";
import { readBody, requireUnlockedUser } from "@/lib/api";
import { enforceLimit } from "@/lib/rate-limit";
import { getMessageForUser, isParticipant, userExists } from "@/lib/queries";
import { createReportSchema } from "@/lib/validation";
import { fileReport } from "@/lib/reports";

/**
 * POST /api/reports — tell an operator about a message, a chat or a person.
 *
 * You may only report what you can already see. A message is looked up through the
 * viewer-scoped read the app uses everywhere else, a chat requires membership, and
 * a user must exist: so the endpoint cannot be used to probe whether a private
 * conversation contains a given id, which is the obvious way a reporting feature
 * becomes a free oracle over someone else's history.
 *
 * The answer is the same `{ ok: true }` whether this created a row or updated an
 * open one. "Thanks, we already had that one" is true and useless; and the count of
 * times a person pressed the button is not information the reporter needs.
 */
export async function POST(req: NextRequest) {
  const gate = await requireUnlockedUser(req);
  if (!gate.ok) return gate.response;
  const user = gate.user;

  const limited = await enforceLimit(db, "reportCreate", `user:${user.id}`);
  if (limited) return limited;

  const parsed = await readBody(req, createReportSchema);
  if (!parsed.ok) return parsed.response;
  const { targetType, targetId, reason, details } = parsed.data;

  if (targetType === "message") {
    const message = await getMessageForUser(db, targetId, user.id);
    if (!message) return NextResponse.json({ error: "Report target not found" }, { status: 404 });
  } else if (targetType === "chat") {
    if (!(await isParticipant(db, targetId, user.id))) {
      return NextResponse.json({ error: "Report target not found" }, { status: 404 });
    }
  } else if (!(await userExists(db, targetId))) {
    return NextResponse.json({ error: "Report target not found" }, { status: 404 });
  }

  await fileReport(db, {
    reporterId: user.id,
    targetType,
    targetId,
    reason,
    details: details ?? null,
  });

  return NextResponse.json({ ok: true }, { status: 201 });
}
