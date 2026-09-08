import { NextRequest, NextResponse } from "next/server";
import { db } from "@/lib/db";
import { enforceLimit } from "@/lib/rate-limit";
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

  // One bucket per user: profileEdit. See LIMITS in lib/rate-limit.ts for why
  // this operation is metered at all.
  const limited = await enforceLimit(db, "profileEdit", `user:${user.id}`);
  if (limited) return limited;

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
    phone?: string | null;
    firstName?: string | null;
    lastName?: string | null;
    birthday?: string | null;
    username?: string;
    personalChannelId?: string | null;
  } = {};
  if (payload.displayName !== undefined) fields.displayName = payload.displayName.trim() || null;
  if (payload.bio !== undefined) fields.bio = payload.bio.trim() || null;
  if (payload.image !== undefined) fields.image = payload.image ?? null;
  if (payload.status !== undefined) fields.status = payload.status.trim() || null;
  if (payload.pronouns !== undefined) fields.pronouns = payload.pronouns.trim() || null;
  if (payload.location !== undefined) fields.location = payload.location.trim() || null;
  if (payload.website !== undefined) fields.website = payload.website ?? null;
  if (payload.phone !== undefined) fields.phone = payload.phone.trim() || null;
  if (payload.firstName !== undefined) fields.firstName = payload.firstName.trim() || null;
  if (payload.lastName !== undefined) fields.lastName = payload.lastName.trim() || null;
  if (payload.birthday !== undefined) fields.birthday = payload.birthday.trim() || null;
  if (payload.personalChannelId !== undefined) fields.personalChannelId = payload.personalChannelId;
  if (payload.username !== undefined) {
    const { usernameTaken } = await import("@/lib/queries");
    const taken = await usernameTaken(db, payload.username, user.id);
    if (taken) {
      return NextResponse.json({ error: "That username is already taken" }, { status: 409 });
    }
    fields.username = payload.username.toLowerCase();
  }

  const profile = await updateProfile(db, user.id, fields);
  if (!profile) return notFound("Profile");

  return NextResponse.json(profile);
}
