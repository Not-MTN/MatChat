import { NextRequest, NextResponse } from "next/server";
import { db } from "@/lib/db";
import { gateTwoStep, requireUser, unauthorized } from "@/lib/api";
import { isAdmin } from "@/lib/queries";
import { catalogCounts } from "@/lib/music/catalog";
import { aiConfig } from "@/lib/music/ai";

/**
 * GET /api/music/access — what THIS account can do with the music library, and
 * how big it is. Replaces the old provider-availability endpoint: the catalog
 * is local now, so the only interesting configuration is "am I an admin" and
 * "is the AI wired up".
 */
export const dynamic = "force-dynamic";

export async function GET(req: NextRequest) {
  const user = await requireUser(req);
  if (!user) return unauthorized();
  const locked = await gateTwoStep(req, user.id);
  if (locked) return locked;

  const [admin, counts] = await Promise.all([isAdmin(db, user.id), catalogCounts(db)]);
  const ai = aiConfig();

  return NextResponse.json({
    admin,
    counts,
    ai: { configured: ai.configured, model: ai.configured ? ai.model : null },
  });
}
