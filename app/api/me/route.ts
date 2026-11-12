import { NextRequest, NextResponse } from "next/server";
import { db } from "@/lib/db";
import { enforceLimit } from "@/lib/rate-limit";
import { getSelfProfile, updateProfile } from "@/lib/queries";
import { updateProfileSchema } from "@/lib/validation";
import { getPremiumWriteContext } from "@/lib/premium";
import { decidePremiumAppearanceWrite } from "@/lib/premium-policy";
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

function trimOrNull(value: string | null | undefined): string | null {
  if (value === null || value === undefined) return null;
  const trimmed = value.trim();
  return trimmed ? trimmed : null;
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
  const fields: Parameters<typeof updateProfile>[2] = {};

  // MatChat Premium: decide the premium-gated appearance writes BEFORE anything is
  // written. Without Premium an account may keep what it stored (re-sending the same
  // value) or send null, which is accepted as a no-op so the stored look survives.
  // It may not set a new banner, theme or decoration. The rule is in lib/premium-policy.ts.
  const premiumContext = await getPremiumWriteContext(db, user.id);
  const premiumDecision = decidePremiumAppearanceWrite({
    entitled: premiumContext.entitled,
    stored: premiumContext.stored,
    requested: {
      bannerImage: payload.bannerImage,
      themePrimary: payload.themePrimary,
      themeAccent: payload.themeAccent,
      avatarDecoration: payload.avatarDecoration,
    },
  });
  if (!premiumDecision.ok) {
    return NextResponse.json(
      {
        error: "MatChat Premium is needed to set a profile banner, theme or avatar decoration.",
        code: premiumDecision.code,
        fields: premiumDecision.fields,
      },
      { status: 403 }
    );
  }

  if (payload.displayName !== undefined) fields.displayName = trimOrNull(payload.displayName);
  if (payload.bio !== undefined) fields.bio = trimOrNull(payload.bio);
  if (payload.image !== undefined) fields.image = payload.image ?? null;
  if (premiumDecision.apply.bannerImage !== undefined) fields.bannerImage = premiumDecision.apply.bannerImage;
  if (payload.bannerColor !== undefined) fields.bannerColor = payload.bannerColor ?? null;
  if (premiumDecision.apply.themePrimary !== undefined) fields.themePrimary = premiumDecision.apply.themePrimary;
  if (premiumDecision.apply.themeAccent !== undefined) fields.themeAccent = premiumDecision.apply.themeAccent;
  if (premiumDecision.apply.avatarDecoration !== undefined) fields.avatarDecoration = premiumDecision.apply.avatarDecoration;
  if (payload.anthemTrack !== undefined) {
    if (payload.anthemTrack === null) {
      fields.anthemTrack = null;
    } else {
      const { resolveVerifiedTrack } = await import("@/lib/music/resolve-track");
      const verified = await resolveVerifiedTrack(db, {
        provider: payload.anthemTrack.provider,
        trackId: payload.anthemTrack.trackId,
      });
      if (!verified) {
        return NextResponse.json({ error: "Could not verify anthem track" }, { status: 400 });
      }
      fields.anthemTrack = verified;
    }
  }
  if (payload.pinnedPlaylistId !== undefined) fields.pinnedPlaylistId = payload.pinnedPlaylistId ?? null;
  if (payload.presenceStatus !== undefined) fields.presenceStatus = payload.presenceStatus;
  if (payload.status !== undefined) fields.status = trimOrNull(payload.status);
  if (payload.statusEmoji !== undefined) fields.statusEmoji = trimOrNull(payload.statusEmoji);
  if (payload.statusExpiresAt !== undefined) {
    fields.statusExpiresAt = payload.statusExpiresAt ? new Date(payload.statusExpiresAt) : null;
  }
  if (payload.pronouns !== undefined) fields.pronouns = trimOrNull(payload.pronouns);
  if (payload.location !== undefined) fields.location = trimOrNull(payload.location);
  if (payload.website !== undefined) fields.website = trimOrNull(payload.website);
  if (payload.phone !== undefined) fields.phone = trimOrNull(payload.phone);
  if (payload.firstName !== undefined) fields.firstName = trimOrNull(payload.firstName);
  if (payload.lastName !== undefined) fields.lastName = trimOrNull(payload.lastName);
  if (payload.birthday !== undefined) fields.birthday = trimOrNull(payload.birthday);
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
