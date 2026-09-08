import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import { db } from "@/lib/db";
import { readQuery } from "@/lib/api";
import { requireAdmin, listReports } from "@/lib/reports";

/**
 * GET /api/admin/reports?status=open&limit=50 — the queue, newest first.
 *
 * Titles, reasons and the reporter's name; no message content. The content is read
 * one report at a time through /api/admin/reports/[id], which logs the read,
 * because "an operator glanced at the whole queue's private messages in one call"
 * is the shape of an incident report, not the shape of a workflow.
 */
export async function GET(req: NextRequest) {
  const gate = await requireAdmin(db, req);
  if (!gate.ok) return gate.response;

  const parsed = readQuery(
    req,
    z.object({
      status: z.enum(["open", "resolved", "all"]).default("open"),
      limit: z.coerce.number().int().min(1).max(200).default(50),
    })
  );
  if (!parsed.ok) return parsed.response;

  const result = await listReports(db, parsed.data);
  return NextResponse.json(result, { headers: { "Cache-Control": "no-store" } });
}
