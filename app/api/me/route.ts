import { NextRequest, NextResponse } from "next/server";
import { db } from "@/lib/db";
import { getSelfProfile, updateProfile } from "@/lib/queries";
import { updateProfileSchema } from "@/lib/validation";
import { notFound, readBody, requireUser, unauthorized } from "@/lib/api";

/**
 * GET /api/me — the signed-in user's full profile (including email).
 */
export async function GET(req: NextRequest) {
  const user = await requireUser(req);
  if (!user) return unauthorized();

  const profile = await getSelfProfile(db, user.id);
  if (!profile) return notFound("Profile");

  return NextResponse.json(profile);
}

/**
 * PATCH /api/me — edit the signed-in user's public profile fields.
 */
export async function PATCH(req: NextRequest) {
  const user = await requireUser(req);
  if (!user) return unauthorized();

  const parsed = await readBody(req, updateProfileSchema);
  if (!parsed.ok) return parsed.response;

  const payload = parsed.data;
  const fields: {
    displayName?: string | null;
    bio?: string | null;
    image?: string | null;
    status?: string | null;
    pronouns?: string | null;
    location?: string | null;
    website?: string | null;
  } = {};
  if (payload.displayName !== undefined) fields.displayName = payload.displayName.trim() || null;
  if (payload.bio !== undefined) fields.bio = payload.bio.trim() || null;
  if (payload.image !== undefined) fields.image = payload.image ?? null;
  if (payload.status !== undefined) fields.status = payload.status.trim() || null;
  if (payload.pronouns !== undefined) fields.pronouns = payload.pronouns.trim() || null;
  if (payload.location !== undefined) fields.location = payload.location.trim() || null;
  if (payload.website !== undefined) fields.website = payload.website ?? null;

  const profile = await updateProfile(db, user.id, fields);
  if (!profile) return notFound("Profile");

  return NextResponse.json(profile);
}
