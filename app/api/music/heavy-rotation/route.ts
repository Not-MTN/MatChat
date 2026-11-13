import { NextRequest, NextResponse } from "next/server";
import { desc, eq, inArray } from "drizzle-orm";
import { db } from "@/lib/db";
import { contacts, musicPlayHistory, users } from "@/db/schema";
import { gateTwoStep, requireUser, unauthorized } from "@/lib/api";
import { parseProfileStyle } from "@/lib/discord-profile";
import { blockedUserIds } from "@/lib/privacy-queries";
import { musicTrackSchema, type MusicTrack } from "@/lib/music/track-schema";

export const dynamic = "force-dynamic";

/**
 * GET /api/music/heavy-rotation — "Contacts' Heavy Rotation" shelf on Music Home.
 * Respects both user blocklists and per-section `activity` privacy (`contacts` vs `everyone`).
 */
export async function GET(req: NextRequest) {
  const user = await requireUser(req);
  if (!user) return unauthorized();
  const locked = await gateTwoStep(req, user.id);
  if (locked) return locked;

  const contactRows = await db
    .select({ contactUserId: contacts.contactUserId })
    .from(contacts)
    .where(eq(contacts.ownerUserId, user.id));

  const friendIds = Array.from(
    new Set(contactRows.map((c) => c.contactUserId).filter((id) => id !== user.id))
  );
  if (friendIds.length === 0) {
    return NextResponse.json({ items: [] });
  }

  const [friendUsers, reverseContacts, barred, historyRows] = await Promise.all([
    db
      .select({
        id: users.id,
        username: users.username,
        name: users.name,
        displayName: users.displayName,
        image: users.image,
        privacySettings: users.privacySettings,
        profileStyle: users.profileStyle,
      })
      .from(users)
      .where(inArray(users.id, friendIds)),
    db
      .select({
        ownerUserId: contacts.ownerUserId,
        contactUserId: contacts.contactUserId,
      })
      .from(contacts)
      .where(inArray(contacts.ownerUserId, friendIds)),
    blockedUserIds(db, user.id),
    db
      .select()
      .from(musicPlayHistory)
      .where(inArray(musicPlayHistory.userId, friendIds))
      .orderBy(desc(musicPlayHistory.playedAt))
      .limit(160),
  ]);

  const hasMeAsContact = new Set(
    reverseContacts
      .filter((c) => c.contactUserId === user.id)
      .map((c) => c.ownerUserId)
  );

  const allowedUsers = new Map<
    string,
    { id: string; name: string; username: string; image: string | null }
  >();
  for (const u of friendUsers) {
    if (barred.has(u.id)) continue;
    const style = parseProfileStyle(u.profileStyle);
    if (
      style.sectionVisibility?.activity === "contacts" &&
      !hasMeAsContact.has(u.id)
    ) {
      continue;
    }
    try {
      const priv = u.privacySettings ? JSON.parse(u.privacySettings) : null;
      if (priv?.lastSeen === "nobody") continue;
      if (priv?.lastSeen === "contacts" && !hasMeAsContact.has(u.id)) continue;
    } catch {}
    allowedUsers.set(u.id, {
      id: u.id,
      name: u.displayName || u.name || u.username || "Friend",
      username: u.username || "friend",
      image: u.image,
    });
  }

  const byFriend = new Map<
    string,
    {
      contact: { id: string; name: string; username: string; image: string | null };
      track: MusicTrack;
      playsLast7d: number;
      lastPlayedAt: string;
    }
  >();

  for (const h of historyRows) {
    const contact = allowedUsers.get(h.userId);
    if (!contact) continue;
    const parsedSnap = musicTrackSchema.safeParse(h.snapshot);
    if (!parsedSnap.success) continue;

    const existing = byFriend.get(h.userId);
    if (!existing) {
      byFriend.set(h.userId, {
        contact,
        track: parsedSnap.data,
        playsLast7d: 1,
        lastPlayedAt: h.playedAt.toISOString(),
      });
    } else if (existing.track.trackId === h.trackId) {
      existing.playsLast7d += 1;
    }
  }

  return NextResponse.json({ items: Array.from(byFriend.values()).slice(0, 12) });
}
