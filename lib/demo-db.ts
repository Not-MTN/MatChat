/* eslint-disable @typescript-eslint/no-explicit-any -- seeding glue needs loose casts */
import { PGlite } from "@electric-sql/pglite";
import { drizzle } from "drizzle-orm/pglite";
import { betterAuth } from "better-auth";
import { drizzleAdapter } from "better-auth/adapters/drizzle";
import * as schema from "@/db/schema";
import { and, eq } from "drizzle-orm";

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
  online?: boolean;
  lastSeenMinAgo?: number;
}

const PEOPLE: SeedUser[] = [
  { email: "demo@matchat.app", username: "demo", name: "demo", displayName: "Demo User", bio: "Your demo account — say hi and try the redesign!" , online: true},
  { email: "mira@example.com", username: "mira", name: "mira", displayName: "Mira Patel", bio: "Product designer ✨ Let's make the web feel friendly.", online: true },
  { email: "kenji@example.com", username: "kenji", name: "kenji", displayName: "Kenji Nakamura", bio: "Coffee, code & cameras ☕📷" },
  { email: "lina@example.com", username: "lina", name: "lina", displayName: "Lina Haddad", bio: "Music lover 🎧 building things on the internet.", lastSeenMinAgo: 2 },
  { email: "theo@example.com", username: "theo", name: "theo", displayName: "Theo Bennett", bio: "Full-stack dev. Always shipping.", lastSeenMinAgo: 45 },
  { email: "nora@example.com", username: "nora", name: "nora", displayName: "Nora Almeida", bio: "Photographer 📸 Learning something new every day.", lastSeenMinAgo: 60 * 26 },
];

/** A demo conversation with its script. */
interface SeedChat {
  with: string; // username of the other person
  fromDemoFirst?: boolean;
  /** `reactions` lists the usernames who reacted with each emoji. */
  lines: {
    by: "demo" | "them";
    text: string;
    minutesAgo: number;
    reactions?: { emoji: string; by: string[] }[];
    /** Index (within this chat's lines) of the message being replied to. */
    replyTo?: number;
    edited?: boolean;
    deleted?: boolean;
  }[];
}

const CHATS: SeedChat[] = [
  {
    with: "mira",
    lines: [
      {
        by: "them",
        text: "Hey! I just saw the new app design — it looks so clean 👀",
        minutesAgo: 140,
        reactions: [{ emoji: "🔥", by: ["demo"] }],
      },
      { by: "demo", text: "Thanks! I've been giving the chat UI the full polish treatment.", minutesAgo: 135 },
      {
        by: "them",
        text: "The bubbles group properly now, and reactions finally stay inside the window 🙌",
        minutesAgo: 134,
        reactions: [
          { emoji: "❤️", by: ["demo", "kenji"] },
          { emoji: "👏", by: ["demo"] },
        ],
      },
      {
        by: "demo",
        text: "Long-press any message to react — or hover it on desktop.",
        minutesAgo: 132,
        replyTo: 2,
      },
      { by: "them", text: "Oh nice, and replies quote properly now too.", minutesAgo: 131, replyTo: 3 },
      { by: "demo", text: "You can edit within 15 minutes, or delete anytime.", minutesAgo: 131, edited: true },
      { by: "them", text: "ignore this one", minutesAgo: 130, deleted: true },
      {
        by: "them",
        text: "And the emoji picker is categorised now! Search actually works too.",
        minutesAgo: 130,
        reactions: [{ emoji: "💯", by: ["demo", "lina", "theo"] }],
      },
      { by: "demo", text: "Tap my name up top to see the profile view 😄", minutesAgo: 3 },
    ],
  },
  {
    with: "kenji",
    lines: [
      { by: "demo", text: "Did you get the photos from last weekend?", minutesAgo: 60 * 30 },
      {
        by: "them",
        text: "Yep, they turned out great! Editing a few now.",
        minutesAgo: 60 * 29,
        reactions: [{ emoji: "😍", by: ["demo"] }],
      },
      { by: "demo", text: "Can't wait to see them.", minutesAgo: 60 * 28 },
      { by: "them", text: "Sending the first batch tonight ☕", minutesAgo: 60 * 5 },
    ],
  },
  {
    with: "lina",
    lines: [
      { by: "them", text: "What playlist have you been on lately?", minutesAgo: 60 * 8 },
      { by: "demo", text: "Mostly lo-fi while I redesign — you?", minutesAgo: 60 * 7 },
      {
        by: "them",
        text: "Same! Sent you one earlier, give it a listen 🎧",
        minutesAgo: 60 * 6,
        reactions: [{ emoji: "🎉", by: ["demo"] }],
      },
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
  const migration = new URL("../db/migrations/0000_youthful_sabra.sql", import.meta.url);
  const fs = await import("node:fs/promises");
  const sql = await fs.readFile(migration, "utf8");
  for (const raw of sql.split("--> statement-breakpoint")) {
    const stmt = raw.trim();
    if (stmt) await client.exec(stmt);
  }

  const raw = drizzle(client, { schema });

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
    const lineIds: string[] = [];
    for (const line of chat.lines) {
      const ts = new Date(now - line.minutesAgo * 60_000);
      lastTs = Math.max(lastTs, ts.getTime());
      const senderId = line.by === "demo" ? demoId : otherId;
      const [msg] = await raw
        .insert(schema.messages)
        .values({
          chatId,
          senderId,
          content: line.deleted ? null : line.text,
          type: "text",
          createdAt: ts,
          replyToId: line.replyTo !== undefined ? lineIds[line.replyTo] ?? null : null,
          editedAt: line.edited ? new Date(ts.getTime() + 60_000) : null,
          deletedAt: line.deleted ? new Date(ts.getTime() + 30_000) : null,
        })
        .returning({ id: schema.messages.id });
      lineIds.push(msg.id);

      // Seeded reactions so the feature is visible the moment the demo opens.
      for (const reaction of line.reactions ?? []) {
        for (const username of reaction.by) {
          const userId = username === "demo" ? demoId : ids.get(username);
          if (!userId) continue;
          await raw
            .insert(schema.reactions)
            .values({ messageId: msg.id, userId, emoji: reaction.emoji })
            .onConflictDoNothing();
        }
      }
    }

    // Mark the demo user's read watermark just before the newest inbound
    // message, so a couple of chats show an unread badge on first load.
    const inbound = chat.lines.filter((l) => l.by === "them");
    if (inbound.length > 0) {
      const newestInbound = Math.min(...inbound.map((l) => l.minutesAgo));
      await raw
        .update(schema.chatParticipants)
        .set({ lastReadAt: new Date(now - (newestInbound + 1) * 60_000) })
        .where(
          and(
            eq(schema.chatParticipants.chatId, chatId),
            eq(schema.chatParticipants.userId, demoId)
          )
        );
    }

    if (lastTs) {
      await raw
        .update(schema.chats)
        .set({ lastMessageAt: new Date(lastTs) })
        .where(eq(schema.chats.id, chatId));
    }
  }

  return raw;
}
