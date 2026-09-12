import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import { db } from "@/lib/db";
import { enforceLimit } from "@/lib/rate-limit";
import { badRequest, forbidden, gateTwoStep, readBody, requireUser, unauthorized } from "@/lib/api";
import { hasCapability } from "@/lib/permissions";
import { createPlaylist } from "@/lib/music/catalog";
import { aiConfig, planPlaylist } from "@/lib/music/ai";

/**
 * POST /api/music/ai/playlist { prompt } — admins only.
 *
 * Asks the configured AI (OpenAI-compatible; OPENAI_API_KEY) to pick songs from
 * the real catalog for a mood/occasion, or falls back to the deterministic
 * smart engine when no key is set (or the model misbehaves). Either way the
 * response honestly reports which engine ran, and the created playlist carries
 * origin "ai" | "manual" accordingly.
 */
export const dynamic = "force-dynamic";

const bodySchema = z.object({
  prompt: z.string().trim().min(2).max(300),
});

export async function POST(req: NextRequest) {
  const user = await requireUser(req);
  if (!user) return unauthorized();
  const locked = await gateTwoStep(req, user.id);
  if (locked) return locked;

  if (!(await hasCapability(db, user.id, "music.ai"))) return forbidden();

  const limited = await enforceLimit(db, "musicAiOp", `user:${user.id}`);
  if (limited) return limited;

  const parsed = await readBody(req, bodySchema);
  if (!parsed.ok) return parsed.response;

  const plan = await planPlaylist(db, user.id, parsed.data.prompt);
  if (plan.songIds.length === 0) {
    return badRequest("The catalog is empty — upload some songs first");
  }

  const playlist = await createPlaylist(db, user.id, {
    title: plan.title,
    description: plan.description,
    songIds: plan.songIds,
    origin: plan.mode === "ai" ? "ai" : "manual",
  });

  const { configured, model } = aiConfig();
  return NextResponse.json(
    { playlist, mode: plan.mode, ...(configured ? { model } : {}) },
    { status: 201 }
  );
}
