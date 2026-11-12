import { NextRequest, NextResponse } from "next/server";
import { db } from "@/lib/db";
import { requireUnlockedUser, readBody, notFound } from "@/lib/api";
import { enforceLimit } from "@/lib/rate-limit";
import { createReportSchema } from "@/lib/validation";
import { fileReport } from "@/lib/reports";

export async function POST(req: NextRequest) {
  const gate = await requireUnlockedUser(req);
  if (!gate.ok) return gate.response;
  const limited = await enforceLimit(db, "reportCreate", `user:${gate.user.id}`);
  if (limited) return limited;
  const parsed = await readBody(req, createReportSchema);
  if (!parsed.ok) return parsed.response;
  // audit: allow client-supplied-identity — targetId identifies the reported object; reporter is the session user.
  if (!(await fileReport(db, gate.user.id, parsed.data))) return notFound("Target");
  return NextResponse.json({ ok: true });
}
