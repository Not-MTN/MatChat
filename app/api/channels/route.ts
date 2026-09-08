import { NextRequest, NextResponse } from "next/server";
import { db } from "@/lib/db";
import { enforceLimit } from "@/lib/rate-limit";
import {
  blockedUserIds,
  createGroupChat,
  existingActiveUsers,
  listDiscoverableChannels,
} from "@/lib/queries";
import { createChannelSchema } from "@/lib/validation";
import { readBody, gateTwoStep, requireUser, unauthorized } from "@/lib/api";

/**
 * GET /api/channels — public broadcast channels you're not subscribed to yet
 * (the discovery directory). `limit` caps the number returned.
 */
export async function GET(req: NextRequest) {
  const user = await requireUser(req);
  if (!user) return unauthorized();
  const locked = await gateTwoStep(req, user.id);
  if (locked) return locked;

  const params = new URL(req.url).searchParams;
  const limitRaw = params.get("limit");
  const limit = limitRaw ? Number(limitRaw) : 20;
  // Free-text filter over name and description; absent/blank means "browse".
  const q = params.get("q")?.trim() || undefined;
  const directory = await listDiscoverableChannels(
    db,
    user.id,
    Number.isFinite(limit) ? limit : 20,
    q
  );
  return NextResponse.json(directory);
}

/**
 * POST /api/channels — create a broadcast channel. The caller becomes the
 * owner (the only one who can post). A channel may start with just the owner
 * and optional initial subscribers.
 */
export async function POST(req: NextRequest) {
  const user = await requireUser(req);
  if (!user) return unauthorized();
  const locked = await gateTwoStep(req, user.id);
  if (locked) return locked;

  // One bucket per user: channelCreate. See LIMITS in lib/rate-limit.ts for why
  // this operation is metered at all.
  const limited = await enforceLimit(db, "channelCreate", `user:${user.id}`);
  if (limited) return limited;

  const parsed = await readBody(req, createChannelSchema);
  if (!parsed.ok) return parsed.response;
  const { name, description, memberIds } = parsed.data;

  const others = Array.from(new Set((memberIds ?? []).filter((id) => id !== user.id)));
  let toInvite: string[] = [];
  if (others.length > 0) {
    const valid = await existingActiveUsers(db, others);
    const barred = await blockedUserIds(db, user.id);
    toInvite = others.filter((id) => valid.has(id) && !barred.has(id));
  }

  const id = await createGroupChat(db, user.id, name, toInvite, "channel", description);
  return NextResponse.json({ id }, { status: 201 });
}
