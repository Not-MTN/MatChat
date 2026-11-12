import { NextRequest, NextResponse } from "next/server";
import { eq } from "drizzle-orm";
import { z } from "zod";
import { db } from "@/lib/db";
import { users } from "@/db/schema";
import {
  areContacts,
  getBlockRelation,
  parsePrivacySettings,
  revealActivity,
} from "@/lib/queries";
import { normalizePresenceMode } from "@/lib/discord-profile";
import { badRequest, gateTwoStep, notFound, readBody, requireUser, unauthorized } from "@/lib/api";
import { enforceLimit } from "@/lib/rate-limit";
import { musicTrackRefSchema, musicTrackSchema } from "@/lib/music/track-schema";
import { resolveVerifiedTrack } from "@/lib/music/resolve-track";

/**
 * Profile-wide "Listening to MatChat Music" live activity:
 * - GET    ?hostId=<uuid> — read a host's live playback state (respects block + privacy + invisible).
 * - POST   { track: {provider, trackId}, playing, positionMs } — publish own live playback state.
 * - DELETE — stop broadcasting own live playback state.
 */
export const dynamic = "force-dynamic";

const SESSION_TTL_MS = 60_000;

const publishSchema = z.object({
  track: musicTrackRefSchema,
  playing: z.boolean(),
  positionMs: z.number().int().min(0).max(86_400_000),
});

export async function GET(req: NextRequest) {
  const viewer = await requireUser(req);
  if (!viewer) return unauthorized();
  const locked = await gateTwoStep(req, viewer.id);
  if (locked) return locked;

  const targetId = req.nextUrl.searchParams.get("hostId")?.trim() ?? "";
  if (!/^[0-9a-f-]{36}$/i.test(targetId)) {
    return badRequest("Valid hostId is required");
  }

  const [row] = await db
    .select({
      id: users.id,
      username: users.username,
      displayName: users.displayName,
      name: users.name,
      presenceStatus: users.presenceStatus,
      privacySettings: users.privacySettings,
      activeListening: users.activeListening,
      accountStatus: users.accountStatus,
    })
    .from(users)
    .where(eq(users.id, targetId))
    .limit(1);

  if (!row || row.accountStatus !== "active") return notFound("User");

  const isSelf = viewer.id === targetId;
  if (!isSelf) {
    const { blocked, blockedBy } = await getBlockRelation(db, viewer.id, targetId);
    if (blocked || blockedBy) {
      return NextResponse.json({ session: null, serverNow: Date.now() });
    }
    const mode = normalizePresenceMode(row.presenceStatus);
    if (mode === "invisible") {
      return NextResponse.json({ session: null, serverNow: Date.now() });
    }
    const contact = await areContacts(db, targetId, viewer.id);
    const privacy = parsePrivacySettings(row.privacySettings);
    if (!revealActivity(privacy.lastSeen, contact)) {
      return NextResponse.json({ session: null, serverNow: Date.now() });
    }
  }

  const raw = row.activeListening as Record<string, unknown> | null;
  if (!raw || typeof raw !== "object") {
    return NextResponse.json({ session: null, serverNow: Date.now() });
  }
  const expiresAtMs = typeof raw.expiresAt === "string" ? Date.parse(raw.expiresAt) : 0;
  if (!expiresAtMs || expiresAtMs <= Date.now()) {
    return NextResponse.json({ session: null, serverNow: Date.now() });
  }
  const parsedTrack = musicTrackSchema.safeParse(raw.track);
  if (!parsedTrack.success) {
    return NextResponse.json({ session: null, serverNow: Date.now() });
  }

  const updatedAtMs =
    typeof raw.updatedAt === "string" ? Date.parse(raw.updatedAt) : Date.now();

  return NextResponse.json({
    session: {
      hostId: row.id,
      hostName: row.displayName || row.name || row.username,
      track: parsedTrack.data,
      playing: Boolean(raw.playing),
      positionMs: typeof raw.positionMs === "number" ? raw.positionMs : 0,
      updatedAt: Number.isNaN(updatedAtMs) ? Date.now() : updatedAtMs,
    },
    serverNow: Date.now(),
  });
}

export async function POST(req: NextRequest) {
  const user = await requireUser(req);
  if (!user) return unauthorized();
  const locked = await gateTwoStep(req, user.id);
  if (locked) return locked;

  const limited = await enforceLimit(db, "musicListening", `user:${user.id}`);
  if (limited) return limited;

  const parsed = await readBody(req, publishSchema);
  if (!parsed.ok) return parsed.response;

  const verified = await resolveVerifiedTrack(db, parsed.data.track);
  if (!verified) return badRequest("This track cannot be shared live");

  const now = new Date();
  const activeListening = {
    track: verified,
    playing: parsed.data.playing,
    positionMs: parsed.data.positionMs,
    updatedAt: now.toISOString(),
    expiresAt: new Date(now.getTime() + SESSION_TTL_MS).toISOString(),
  };

  await db
    .update(users)
    .set({ activeListening })
    .where(eq(users.id, user.id));

  return NextResponse.json({ ok: true });
}

export async function DELETE(req: NextRequest) {
  const user = await requireUser(req);
  if (!user) return unauthorized();
  const locked = await gateTwoStep(req, user.id);
  if (locked) return locked;

  const limited = await enforceLimit(db, "musicListening", `user:${user.id}`);
  if (limited) return limited;

  await db
    .update(users)
    .set({ activeListening: null })
    .where(eq(users.id, user.id));

  return NextResponse.json({ ok: true });
}
