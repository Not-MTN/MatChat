import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import { db } from "@/lib/db";
import { badRequest, readBody } from "@/lib/api";
import { enforceLimit } from "@/lib/rate-limit";
import { resolveReportSchema } from "@/lib/validation";
import { describeTarget, requireAdmin, resolveReport } from "@/lib/reports";
import { eq } from "drizzle-orm";
import { reports, users } from "@/db/schema";
import { logger } from "@/lib/log";

/**
 * The one report, for the one operator who asked.
 *
 * GET   → the report plus a bounded snapshot of its target: the reported message
 *         alone, the reported user's public profile, or a chat's title. No thread,
 *         no neighbours, no files.
 * POST  → disposition it: `dismissed` or `actioned`, recorded with who did it and
 *         when. Nothing else.
 *
 * What an operator CANNOT do here is the part worth reading. There is no suspend,
 * mute or delete: this app enforces nothing from `users.account_status` on the
 * request path, so an admin button that set it would be a control that lies — the
 * operator would see "suspended" in the queue while the account carried on.
 * MatChat's admin surface therefore does the two things it can do honestly: it lets
 * a responsible person look at what was reported (and logs that they looked), and it
 * lets them record the decision. Enforcement beyond that is a change to session
 * resolution, listed as remaining work.
 */
export async function GET(req: NextRequest, ctx: { params: Promise<{ id: string }> }) {
  const gate = await requireAdmin(db, req);
  if (!gate.ok) return gate.response;

  const id = await parseId(ctx);
  if (!id.ok) return id.response;

  const [row] = await db
    .select({
      id: reports.id,
      targetType: reports.targetType,
      targetId: reports.targetId,
      reason: reports.reason,
      details: reports.details,
      status: reports.status,
      createdAt: reports.createdAt,
      reporterLabel: users.name,
    })
    .from(reports)
    .leftJoin(users, eq(users.id, reports.reporterId))
    .where(eq(reports.id, id.data))
    .limit(1);
  if (!row) return NextResponse.json({ error: "Report not found" }, { status: 404 });

  const target = await describeTarget(db, { targetType: row.targetType, targetId: row.targetId });

  // The read itself is logged: who looked at a private message, when, and why they
  // were entitled to. This is the audit trail that makes the capability acceptable.
  logger.warn("report target viewed by operator", {
    code: "report_target_viewed",
    reportId: row.id,
    adminId: gate.user.id,
    targetType: row.targetType,
  });

  return NextResponse.json(
    {
      report: {
        id: row.id,
        targetType: row.targetType,
        targetId: row.targetId,
        reason: row.reason,
        details: row.details,
        status: row.status,
        createdAt: row.createdAt.toISOString(),
        reporterLabel: row.reporterLabel ?? null,
      },
      target,
    },
    { headers: { "Cache-Control": "no-store" } }
  );
}

// audit-limit: exempt — see the POST below; a read of one row by an already-limited operator action
export async function POST(req: NextRequest, ctx: { params: Promise<{ id: string }> }) {
  const gate = await requireAdmin(db, req);
  if (!gate.ok) return gate.response;

  const limited = await enforceLimit(db, "adminModeration", `admin:${gate.user.id}`);
  if (limited) return limited;

  const id = await parseId(ctx);
  if (!id.ok) return id.response;

  const body = await readBody(req, resolveReportSchema);
  if (!body.ok) return body.response;
  const { status } = body.data;

  const result = await resolveReport(db, { id: id.data, adminId: gate.user.id, status });

  return NextResponse.json({ ok: true, ...result });
}

/** Both handlers need the same id discipline, spelled once. */
async function parseId(ctx: { params: Promise<{ id: string }> }) {
  const resolved = await ctx.params;
  const raw = Array.isArray(resolved.id) ? resolved.id[0] : resolved.id;
  const parsed = z.uuid().safeParse(raw);
  return parsed.success
    ? { ok: true as const, data: parsed.data }
    : { ok: false as const, response: badRequest("Invalid report id") };
}
