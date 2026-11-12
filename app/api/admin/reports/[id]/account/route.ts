import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import { db } from "@/lib/db";
import { requireUnlockedUser, forbidden, badRequest, notFound, readBody } from "@/lib/api";
import { getPlatformRole, roleAtLeast } from "@/lib/permissions";
import { enforceLimit } from "@/lib/rate-limit";
import { reportDetail } from "@/lib/reports";
import { changeSuspension } from "@/lib/moderation";
import { logger } from "@/lib/log";

const bodySchema = z.object({ action: z.enum(["suspend", "reinstate"]), reason: z.string().trim().min(5).max(300) });
export async function POST(req: NextRequest, ctx: { params: Promise<{ id: string }> }) {
  const gate = await requireUnlockedUser(req);
  if (!gate.ok) return gate.response;
  if (!roleAtLeast(await getPlatformRole(db, gate.user.id), "admin")) return forbidden();
  const limited = await enforceLimit(db, "adminModeration", `user:${gate.user.id}`);
  if (limited) return limited;
  const id = z.uuid().safeParse((await ctx.params).id);
  if (!id.success) return badRequest("Invalid report id");
  const body = await readBody(req, bodySchema);
  if (!body.ok) return body.response;
  const detail = await reportDetail(db, id.data);
  if (!detail) return notFound("Report");
  const target = detail.target;
  const targetId = target.kind === "user" ? target.id : target.kind === "message" ? target.senderId : null;
  const parsed = z.uuid().safeParse(targetId);
  if (!parsed.success) return badRequest("This report has no available account to moderate");
  const changed = await changeSuspension(db, gate.user.id, parsed.data, body.data.action, body.data.reason);
  if (!changed) return NextResponse.json({ error: "Cannot change this account: it may be protected, unchanged or unavailable." }, { status: 409 });
  logger.info("moderation account action", { code: "moderation_account_action", userId: gate.user.id, targetId: parsed.data, reportId: id.data, action: body.data.action });
  return NextResponse.json({ ok: true });
}
