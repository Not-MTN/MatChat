import { NextRequest, NextResponse } from "next/server";
import { db } from "@/lib/db";
import { getSelfProfile, updateUserSettings } from "@/lib/queries";
import { updateSettingsSchema } from "@/lib/validation";
import { notFound, readBody, gateTwoStep, requireUser, unauthorized } from "@/lib/api";

export async function GET(req: NextRequest) {
  const user = await requireUser(req);
  if (!user) return unauthorized();
  const locked = await gateTwoStep(req, user.id);
  if (locked) return locked;

  const profile = await getSelfProfile(db, user.id);
  if (!profile) return notFound("Profile");

  return NextResponse.json({
    privacy: profile.privacy ?? { lastSeen: "everyone", readReceipts: true },
    notificationsEnabled: profile.notificationsEnabled ?? true,
    prefs: profile.prefs ?? null,
  });
}

export async function PATCH(req: NextRequest) {
  const user = await requireUser(req);
  if (!user) return unauthorized();
  const locked = await gateTwoStep(req, user.id);
  if (locked) return locked;

  const parsed = await readBody(req, updateSettingsSchema);
  if (!parsed.ok) return parsed.response;

  const profile = await updateUserSettings(db, user.id, parsed.data);
  if (!profile) return notFound("Profile");

  return NextResponse.json({
    privacy: profile.privacy ?? { lastSeen: "everyone", readReceipts: true },
    notificationsEnabled: profile.notificationsEnabled ?? true,
    prefs: profile.prefs ?? null,
  });
}
