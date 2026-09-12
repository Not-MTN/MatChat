/* eslint-disable @typescript-eslint/no-explicit-any -- seeding glue needs loose casts */
import { PGlite } from "@electric-sql/pglite";
import { drizzle } from "drizzle-orm/pglite";
import { migrate } from "drizzle-orm/pglite/migrator";
import { betterAuth } from "better-auth";
import { drizzleAdapter } from "better-auth/adapters/drizzle";
import * as schema from "@/db/schema";
import { eq } from "drizzle-orm";

/**
 * Demo / local database bootstrap.
 *
 * When MATCHAT_DEMO=1 and no DATABASE_URL is set (i.e. running the app without
 * a Neon connection), instrumentation.ts boots an in-memory Postgres (PGlite,
 * Postgres compiled to WASM), applies the real drizzle migration, and seeds a
 * few people with profiles + conversations. This makes the UI fully explorable
 * in local development and in this workspace's live preview.
 *
 * Production (DATABASE_URL set) is unaffected — the Neon driver is used and
 * this module is never imported.
 */

export function isDemoMode(): boolean {
  return process.env.MATCHAT_DEMO === "1" && !process.env.DATABASE_URL;
}

const PASSWORD = "demo1234";

interface SeedUser {
  email: string;
  username: string;
  name: string;
  displayName?: string;
  bio?: string;
  status?: string;
  pronouns?: string;
  location?: string;
  website?: string;
  online?: boolean;
  lastSeenMinAgo?: number;
}

const PEOPLE: SeedUser[] = [
  { email: "demo@matchat.app", username: "demo", name: "demo", displayName: "Demo User", bio: "Your demo account — say hi and try the redesign!", status: "Building MatChat ✨", pronouns: "they/them", location: "Helsinki, Finland", website: "https://matchat.app", online: true },
  { email: "mira@example.com", username: "mira", name: "mira", displayName: "Mira Patel", bio: "Product designer ✨ Let's make the web feel friendly.", pronouns: "she/her", location: "Lisbon, Portugal", online: true },
  { email: "kenji@example.com", username: "kenji", name: "kenji", displayName: "Kenji Nakamura", bio: "Coffee, code & cameras ☕📷", location: "Tokyo, Japan" },
  { email: "lina@example.com", username: "lina", name: "lina", displayName: "Lina Haddad", bio: "Music lover 🎧 building things on the internet.", pronouns: "she/her", location: "Beirut, Lebanon", lastSeenMinAgo: 2 },
  { email: "theo@example.com", username: "theo", name: "theo", displayName: "Theo Bennett", bio: "Full-stack dev. Always shipping.", pronouns: "he/him", location: "London, UK", lastSeenMinAgo: 45 },
  { email: "nora@example.com", username: "nora", name: "nora", displayName: "Nora Almeida", bio: "Photographer 📸 Learning something new every day.", pronouns: "she/her", location: "São Paulo, Brazil", lastSeenMinAgo: 60 * 26 },
];

/** A demo conversation with its script. */
interface SeedChat {
  with: string; // username of the other person
  fromDemoFirst?: boolean;
  lines: { by: "demo" | "them"; text: string; minutesAgo: number }[];
}

const CHATS: SeedChat[] = [
  {
    with: "mira",
    lines: [
      { by: "them", text: "Hey! I just saw the new app design — it looks so clean 👀", minutesAgo: 140 },
      { by: "demo", text: "Thanks! I've been giving the chat UI the Telegram treatment.", minutesAgo: 135 },
      { by: "them", text: "The message bubbles feel way nicer now. Love the presence dots too.", minutesAgo: 134 },
      { by: "demo", text: "Tap my name up top to see the new profile view 😄", minutesAgo: 3 },
    ],
  },
  {
    with: "kenji",
    lines: [
      { by: "demo", text: "Did you get the photos from last weekend?", minutesAgo: 60 * 30 },
      { by: "them", text: "Yep, they turned out great! Editing a few now.", minutesAgo: 60 * 29 },
      { by: "demo", text: "Can't wait to see them.", minutesAgo: 60 * 28 },
    ],
  },
  {
    with: "lina",
    lines: [
      { by: "them", text: "What playlist have you been on lately?", minutesAgo: 60 * 8 },
      { by: "demo", text: "Mostly lo-fi while I redesign — you?", minutesAgo: 60 * 7 },
    ],
  },
  {
    with: "theo",
    lines: [{ by: "them", text: "Shipping v2 tonight. Ping me if anything breaks.", minutesAgo: 60 * 3 }],
  },
  {
    with: "nora",
    lines: [{ by: "demo", text: "Loved your latest photo set!", minutesAgo: 60 * 26 }],
  },
];

export async function bootstrapDemo(): Promise<unknown> {
  const client = new PGlite();
  const raw = drizzle(client, { schema });

  // Replay the real drizzle migrations in order (0000 → 0001 → …) against the
  // in-memory Postgres, exactly as drizzle-kit would on a fresh Neon database.
  await migrate(raw, {
    migrationsFolder: `${process.cwd()}/db/migrations`,
  });

  const auth = betterAuth({
    baseURL: "http://localhost:3000",
    secret: "demo-secret-0123456789abcdefghijklmnopqrstuvwxyz-abcdef",
    database: drizzleAdapter(raw as any, {
      provider: "pg",
      schema: {
        user: schema.users,
        session: schema.sessions,
        account: schema.accounts,
        verification: schema.verifications,
      },
    }),
    emailAndPassword: { enabled: true, requireEmailVerification: false },
    session: { expiresIn: 60 * 60 * 24 * 30, updateAge: 60 * 60 * 24 },
    advanced: {
      database: { generateId: "uuid" },
      cookiePrefix: "matchat",
      useSecureCookies: false,
    },
    user: {
      additionalFields: {
        username: { type: "string", required: true, unique: true },
        displayName: { type: "string", required: false },
        bio: { type: "string", required: false },
        image: { type: "string", required: false },
      },
    },
  });

  const ids = new Map<string, string>(); // username -> user id
  const now = Date.now();

  for (const p of PEOPLE) {
    const res = await auth.api.signUpEmail({
      body: {
        email: p.email,
        password: PASSWORD,
        name: p.displayName || p.username,
        username: p.username,
        displayName: p.displayName ?? null,
        bio: p.bio ?? null,
      } as any,
    });
    const id = res?.user?.id;
    if (!id) throw new Error(`failed to seed user ${p.username}`);
    ids.set(p.username, id);

    await raw
      .update(schema.users)
      .set({
        isOnline: !!p.online,
        lastSeen: p.lastSeenMinAgo
          ? new Date(now - p.lastSeenMinAgo * 60_000)
          : p.online
            ? new Date(now - 30_000)
            : new Date(now - 120_000),
        status: p.status ?? null,
        pronouns: p.pronouns ?? null,
        location: p.location ?? null,
        website: p.website ?? null,
      })
      .where(eq(schema.users.id, id as any));
  }

  // Conversations between the demo user and each contact.
  const demoId = ids.get("demo")!;
  for (const chat of CHATS) {
    const otherId = ids.get(chat.with);
    if (!otherId) continue;

    const [chatRow] = await raw
      .insert(schema.chats)
      .values({ type: "direct", createdBy: demoId })
      .returning({ id: schema.chats.id });
    const chatId = chatRow.id;

    await raw.insert(schema.chatParticipants).values([
      { chatId, userId: demoId, role: "member" },
      { chatId, userId: otherId, role: "member" },
    ]);

    let lastTs = 0;
    for (const line of chat.lines) {
      const ts = new Date(now - line.minutesAgo * 60_000);
      lastTs = Math.max(lastTs, ts.getTime());
      const senderId = line.by === "demo" ? demoId : otherId;
      await raw.insert(schema.messages).values({
        chatId,
        senderId,
        content: line.text,
        type: "text",
        createdAt: ts,
      });
    }

    if (lastTs) {
      await raw
        .update(schema.chats)
        .set({ lastMessageAt: new Date(lastTs) })
        .where(eq(schema.chats.id, chatId));
    }
  }

  // Seed a few people into the demo user's saved contacts so the Contacts panel
  // isn't empty on first load. These are explicit address-book bookmarks — they
  // are deliberately a subset of the people the demo account chats with, so the
  // UI shows both "message" (already a chat) and add/remove behaviour.
  const contactOwnerId = ids.get("demo")!;
  for (const savedName of ["mira", "nora", "lina"]) {
    const otherId = ids.get(savedName);
    if (!otherId) continue;
    await raw
      .insert(schema.contacts)
      .values({ ownerUserId: contactOwnerId, contactUserId: otherId })
      .onConflictDoNothing();
  }

  // ── Music library seed ──────────────────────────────────────────────────────
  // The demo catalog is `matchat`-provider audio served from /demo-audio (see
  // scripts/make-demo-audio.mjs): same-origin files that PLAY even with no
  // outbound internet — provider catalogs (iTunes/Archive) need real egress.
  // Pre-liking and pre-playing them makes Home/Library/queue demonstrable
  // immediately; liked counts also feed the recommender's seeds.
  const DEMO_TRACKS = [
    {
      file: "neon-rain.wav",
      title: "Neon Rain",
      artist: "MatChat Demo",
      album: "Offline Loops",
      durationMs: 91_400,
    },
    {
      file: "midnight-tram.wav",
      title: "Midnight Tram",
      artist: "MatChat Demo",
      album: "Offline Loops",
      durationMs: 101_100,
    },
    {
      file: "paper-planes.wav",
      title: "Paper Planes",
      artist: "MatChat Demo",
      album: "Offline Loops",
      durationMs: 80_000,
    },
    {
      file: "slow-orbit.wav",
      title: "Slow Orbit",
      artist: "MatChat Demo",
      album: "Offline Loops",
      durationMs: 96_000,
    },
  ];

  const likedOrder = ["neon-rain.wav", "slow-orbit.wav", "paper-planes.wav"];
  for (const [i, t] of DEMO_TRACKS.entries()) {
    const track = {
      provider: "matchat" as const,
      trackId: t.file,
      title: t.title,
      artist: t.artist,
      album: t.album,
      sourceUrl: `/demo-audio/${t.file}`,
      durationMs: t.durationMs,
      attribution: "MatChat demo loop",
    };
    const snapshot = {
      title: track.title,
      artist: track.artist,
      album: track.album,
      sourceUrl: track.sourceUrl,
      durationMs: track.durationMs,
      attribution: track.attribution,
    };
    if (likedOrder.includes(t.file)) {
      await raw
        .insert(schema.musicSavedTracks)
        .values({ userId: demoId, provider: track.provider, trackId: track.trackId, snapshot })
        .onConflictDoNothing();
    }
    // Two recent plays so "Jump back in" and the recommender have material.
    if (i < 3) {
      await raw.insert(schema.musicPlayHistory).values({
        userId: demoId,
        provider: track.provider,
        trackId: track.trackId,
        snapshot,
        playedAt: new Date(now - (i + 1) * 47 * 60_000),
      });
    }
  }

  return raw;
}
