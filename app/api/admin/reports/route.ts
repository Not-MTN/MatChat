import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import { db } from "@/lib/db";
import { requireUnlockedUser, forbidden, badRequest } from "@/lib/api";
import { getPlatformRole, roleAtLeast } from "@/lib/permissions";
import { listReports } from "@/lib/reports";

export async function GET(req: NextRequest) {
  const gate = await requireUnlockedUser(req);
  if (!gate.ok) return gate.response;
  if (!roleAtLeast(await getPlatformRole(db, gate.user.id), "admin")) return forbidden();
  const status = z.enum(["open", "dismissed", "actioned"]).safeParse(req.nextUrl.searchParams.get("status") ?? "open");
  const limit = z.coerce.number().int().min(1).max(100).safeParse(req.nextUrl.searchParams.get("limit") ?? "50");
  const offset = z.coerce.number().int().min(0).max(100000).safeParse(req.nextUrl.searchParams.get("offset") ?? "0");
  if (!status.success || !limit.success || !offset.success) return badRequest("Invalid queue filters");
  return NextResponse.json(await listReports(db, status.data, limit.data, offset.data));
}
