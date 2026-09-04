import { NextRequest, NextResponse } from "next/server";
import { db } from "@/lib/db";
import { getSelfProfile, updateUserSettings } from "@/lib/queries";
import { updateSettingsSchema } from "@/lib/validation";
import { notFound, readBody, requireUser, unauthorized } from "@/lib/api";

/**
 * GET /api/settings — the signed-in user's privacy + notification preferences.
 */
export async function GET(req: NextRequest) {
  const user = await requireUser(req);
  if (!user) return unauthorized();

  const profile = await getSelfProfile(db, user.id);
  if (!profile) return notFound("Profile");

  return NextResponse.json({
    privacy: profile.privacy ?? { lastSeen: "everyone", readReceipts: true },
    notificationsEnabled: profile.notificationsEnabled ?? true,
  });
}

/**
 * PATCH /api/settings — update privacy (last-seen scope, read receipts) and the
 * notifications flag. Fields are optional; only those provided are changed.
 */
export async function PATCH(req: NextRequest) {
  const user = await requireUser(req);
  if (!user) return unauthorized();

  const parsed = await readBody(req, updateSettingsSchema);
  if (!parsed.ok) return parsed.response;

  const profile = await updateUserSettings(db, user.id, parsed.data);
  if (!profile) return notFound("Profile");

  return NextResponse.json({
    privacy: profile.privacy ?? { lastSeen: "everyone", readReceipts: true },
    notificationsEnabled: profile.notificationsEnabled ?? true,
  });
}
