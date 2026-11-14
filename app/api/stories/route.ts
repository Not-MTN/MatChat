import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import { db } from "@/lib/db";
import { enforceLimit } from "@/lib/rate-limit";
import {
  badRequest,
  gateTwoStep,
  readBody,
  requireUser,
  unauthorized,
} from "@/lib/api";
import { createUserStory, isSafeStoryGradient, listFeedStories } from "@/lib/stories";
import { musicTrackRefSchema } from "@/lib/music/track-schema";
import { consumableIntents, markIntentsAttached } from "@/lib/uploads";
import { resolveVerifiedTrack } from "@/lib/music/resolve-track";

export const dynamic = "force-dynamic";

const createStorySchema = z.object({
  kind: z.enum(["text", "photo", "music"]),
  caption: z.string().trim().max(280).optional(),
  mediaUrl: z
    .string()
    .trim()
    .max(500)
    .refine(
      (u) => u.startsWith("/api/files/") || u.startsWith("/demo-audio/"),
      "Invalid story media URL"
    )
    .optional(),
  bgGradient: z
    .string()
    .trim()
    .max(180)
    .refine((g) => isSafeStoryGradient(g), "Invalid story background gradient")
    .optional(),
  trackRef: musicTrackRefSchema.optional(),
});

export async function GET(req: NextRequest) {
  const user = await requireUser(req);
  if (!user) return unauthorized();
  const locked = await gateTwoStep(req, user.id);
  if (locked) return locked;

  const rings = await listFeedStories(db, user.id);
  return NextResponse.json(
    { rings },
    { headers: { "Cache-Control": "private, no-store" } }
  );
}

export async function POST(req: NextRequest) {
  const user = await requireUser(req);
  if (!user) return unauthorized();
  const locked = await gateTwoStep(req, user.id);
  if (locked) return locked;

  const limited = await enforceLimit(db, "storyOp", `user:${user.id}`);
  if (limited) return limited;

  const parsed = await readBody(req, createStorySchema);
  if (!parsed.ok) return parsed.response;

  let musicTrack = null;
  if (parsed.data.kind === "music") {
    if (!parsed.data.trackRef) {
      return badRequest("Select a song for a Music Story");
    }
    musicTrack = await resolveVerifiedTrack(db, parsed.data.trackRef);
    if (!musicTrack) {
      return badRequest("Could not verify selected song");
    }
  } else if (parsed.data.kind === "photo" && !parsed.data.mediaUrl) {
    return badRequest("Photo story requires an uploaded image");
  } else if (parsed.data.kind === "text" && !parsed.data.caption?.trim()) {
    return badRequest("Write a message for your text story");
  }

  const mediaKey = parsed.data.mediaUrl?.startsWith("/api/files/") ? parsed.data.mediaUrl.slice("/api/files/".length) : null;
  if (mediaKey && (await consumableIntents(db, user.id, [mediaKey])).rejected.length) return badRequest("Photo upload is not available");
  try {
    const story = await createUserStory(db, user.id, {
      kind: parsed.data.kind,
      caption: parsed.data.caption ?? null,
      mediaUrl: parsed.data.mediaUrl ?? null,
      bgGradient: parsed.data.bgGradient ?? null,
      musicTrack,
    });
    if (mediaKey) await markIntentsAttached(db, user.id, [mediaKey]);
    return NextResponse.json({ story }, { status: 201 });
  } catch (err) {
    return badRequest((err as Error).message || "Could not post story");
  }
}
