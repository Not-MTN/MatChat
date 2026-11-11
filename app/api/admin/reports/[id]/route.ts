import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import { db } from "@/lib/db";
import { requireUnlockedUser, forbidden, badRequest, notFound, readBody } from "@/lib/api";
import { getPlatformRole, roleAtLeast } from "@/lib/permissions";
import { enforceLimit } from "@/lib/rate-limit";
import { resolveReportSchema } from "@/lib/validation";
import { reportDetail, resolveReport } from "@/lib/reports";
import { logger } from "@/lib/log";

async function admin(req: NextRequest) {
  const gate = await requireUnlockedUser(req);
  if (!gate.ok) return gate;
  if (!roleAtLeast(await getPlatformRole(db, gate.user.id), "admin")) return { ok: false as const, response: forbidden() };
  return gate;
}
export async function GET(req: NextRequest, ctx: { params: Promise<{ id: string }> }) {
  const gate = await admin(req);
  if (!gate.ok) return gate.response;
  const id = z.uuid().safeParse((await ctx.params).id);
  if (!id.success) return badRequest("Invalid report id");
  const detail = await reportDetail(db, id.data);
  if (!detail) return notFound("Report");
  logger.info("report target viewed", { code: "report_target_viewed", userId: gate.user.id, reportId: id.data });
  return NextResponse.json(detail);
}
export async function POST(req: NextRequest, ctx: { params: Promise<{ id: string }> }) {
  const gate = await admin(req);
  if (!gate.ok) return gate.response;
  const limited = await enforceLimit(db, "adminModeration", `user:${gate.user.id}`);
  if (limited) return limited;
  const id = z.uuid().safeParse((await ctx.params).id);
  if (!id.success) return badRequest("Invalid report id");
  const parsed = await readBody(req, resolveReportSchema);
  if (!parsed.ok) return parsed.response;
  const resolved = await resolveReport(db, id.data, gate.user.id, parsed.data.status);
  if (resolved) logger.info("report resolved", { code: "report_resolved", userId: gate.user.id, reportId: id.data, status: parsed.data.status });
  return NextResponse.json({ ok: true, resolved });
}
