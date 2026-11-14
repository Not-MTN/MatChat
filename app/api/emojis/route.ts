import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import { and, asc, desc, eq, inArray } from "drizzle-orm";
import { db } from "@/lib/db";
import {
  customEmojiItems,
  customEmojiPacks,
  userSavedEmojiPacks,
  uploadIntents,
} from "@/db/schema";
import { enforceLimit } from "@/lib/rate-limit";
import {
  badRequest,
  forbidden,
  gateTwoStep,
  notFound,
  readBody,
  readQuery,
  requireUser,
  unauthorized,
} from "@/lib/api";
import { notoStickerUrl } from "@/lib/sticker-packs";
import { isValidObjectKey, objectKeyUploader } from "@/lib/storage";
import type { CustomEmojiAnim } from "@/lib/premium-emojis";

export const dynamic = "force-dynamic";

const safeMediaUrl = z
  .string()
  .trim()
  .max(2000)
  .refine((val) => {
    if (!val) return true;
    if (val.startsWith("/") && !val.startsWith("//")) return true;
    try {
      const u = new URL(val);
      return u.protocol === "https:" || u.protocol === "http:";
    } catch {
      return false;
    }
  }, "Unsafe URL");

const postActionSchema = z.discriminatedUnion("action", [
  z.object({
    action: z.literal("create_pack"),
    title: z.string().trim().min(1).max(60),
    kind: z.enum(["emoji", "sticker"]).default("emoji"),
    iconEmoji: z.string().trim().max(16).default("✨"),
    isPublic: z.boolean().default(true),
    items: z
      .array(
        z.object({
          shortcode: z
            .string()
            .trim()
            .min(2)
            .max(32)
            .regex(/^[a-z0-9_]+$/i, "Shortcode must be letters, numbers, or underscores"),
          label: z.string().trim().min(1).max(60),
          glyph: z.string().trim().max(16).optional(),
          imageUrl: safeMediaUrl.optional(),
          animStyle: z
            .enum(["float", "pulse", "spin", "sparkle", "shake", "glow"])
            .default("pulse"),
          bgGradient: z.string().trim().max(120).optional(),
        })
      )
      .min(1)
      .max(24),
  }),
  z.object({
    action: z.literal("save_gif"),
    url: z.string().url().max(2000).refine((value) => {
      try {
        const url = new URL(value);
        const hosts = ["giphy.com", "tenor.com", "tenor.googleapis.com", "gstatic.com"];
        return url.protocol === "https:" && !url.username && !url.password && !url.hash &&
          hosts.some((host) => url.hostname === host || url.hostname.endsWith(`.${host}`));
      } catch { return false; }
    }, "Unsupported GIF provider"),
    title: z.string().trim().min(1).max(60),
  }),
  z.object({
    action: z.literal("toggle_save"),
    packId: z.uuid(),
  }),
]);

const deleteQuerySchema = z.object({
  packId: z.uuid(),
});

function slugify(title: string): string {
  const base = title
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 32);
  const rand = Math.random().toString(36).slice(2, 7);
  return `${base || "pack"}-${rand}`;
}

function encodeItemUrl(input: {
  imageUrl?: string;
  glyph?: string;
  animStyle: CustomEmojiAnim;
  bgGradient?: string;
}): string {
  const glyph = input.glyph || "✨";
  const base = input.imageUrl?.trim() || notoStickerUrl(glyph);
  const params = new URLSearchParams();
  params.set("anim", input.animStyle);
  params.set("glyph", glyph);
  if (input.bgGradient) params.set("bg", input.bgGradient);
  if (!input.imageUrl?.trim()) params.set("glyphOnly", "1");
  return `${base}#${params.toString()}`;
}

function decodeItemUrl(storedUrl: string): {
  imageUrl: string | null;
  glyph: string;
  animStyle: CustomEmojiAnim;
  bgGradient: string;
} {
  const hashIdx = storedUrl.indexOf("#");
  if (hashIdx === -1) {
    return {
      imageUrl: storedUrl,
      glyph: "✨",
      animStyle: "pulse",
      bgGradient: "linear-gradient(135deg, #6366f1 0%, #ec4899 100%)",
    };
  }
  const base = storedUrl.slice(0, hashIdx);
  const params = new URLSearchParams(storedUrl.slice(hashIdx + 1));
  const rawAnim = params.get("anim");
  const animStyle: CustomEmojiAnim =
    rawAnim === "float" ||
    rawAnim === "spin" ||
    rawAnim === "sparkle" ||
    rawAnim === "shake" ||
    rawAnim === "glow"
      ? rawAnim
      : "pulse";
  const glyph = params.get("glyph") || "✨";
  const bgGradient =
    params.get("bg") || "linear-gradient(135deg, #6366f1 0%, #ec4899 100%)";
  const glyphOnly = params.get("glyphOnly") === "1";
  return {
    imageUrl: glyphOnly ? null : base,
    glyph,
    animStyle,
    bgGradient,
  };
}

export async function GET(req: NextRequest) {
  const user = await requireUser(req);
  if (!user) return unauthorized();
  const locked = await gateTwoStep(req, user.id);
  if (locked) return locked;

  const [publicPacks, ownPacks, savedRows] = await Promise.all([
    db
      .select()
      .from(customEmojiPacks)
      .where(eq(customEmojiPacks.isPublic, true))
      .orderBy(desc(customEmojiPacks.createdAt))
      .limit(40),
    db
      .select()
      .from(customEmojiPacks)
      .where(eq(customEmojiPacks.creatorId, user.id))
      .orderBy(desc(customEmojiPacks.createdAt))
      .limit(20),
    db
      .select({ packId: userSavedEmojiPacks.packId })
      .from(userSavedEmojiPacks)
      .where(eq(userSavedEmojiPacks.userId, user.id)),
  ]);

  const savedSet = new Set(savedRows.map((r) => r.packId));
  const savedMissingIds = Array.from(savedSet).filter(
    (id) => !publicPacks.some((p) => p.id === id) && !ownPacks.some((p) => p.id === id)
  );
  const extraSavedPacks =
    savedMissingIds.length > 0
      ? await db
          .select()
          .from(customEmojiPacks)
          .where(inArray(customEmojiPacks.id, savedMissingIds))
      : [];

  const mergedMap = new Map<string, typeof customEmojiPacks.$inferSelect>();
  for (const p of [...ownPacks, ...extraSavedPacks, ...publicPacks]) {
    mergedMap.set(p.id, p);
  }
  const allPacks = Array.from(mergedMap.values());
  if (allPacks.length === 0) {
    return NextResponse.json({ packs: [], savedPackIds: [] });
  }

  const itemRows = await db
    .select()
    .from(customEmojiItems)
    .where(
      inArray(
        customEmojiItems.packId,
        allPacks.map((p) => p.id)
      )
    )
    .orderBy(asc(customEmojiItems.position));

  const itemsByPack = new Map<string, typeof itemRows>();
  for (const it of itemRows) {
    const arr = itemsByPack.get(it.packId) ?? [];
    arr.push(it);
    itemsByPack.set(it.packId, arr);
  }

  const formatted = allPacks.map((p) => ({
    id: p.id,
    slug: p.slug,
    name: p.name,
    title: p.name,
    icon: p.coverUrl && p.coverUrl.length <= 16 ? p.coverUrl : "✨",
    cover: p.coverUrl && p.coverUrl.length <= 16 ? p.coverUrl : "✨",
    badge: p.kind === "sticker" ? "COMMUNITY STICKERS" : "CUSTOM PACK · FREE",
    kind: p.kind as "emoji" | "sticker",
    creatorId: p.creatorId,
    isBuiltin: false,
    isBuiltIn: false,
    isSaved: savedSet.has(p.id) || p.creatorId === user.id,
    savedByMe: savedSet.has(p.id) || p.creatorId === user.id,
    items: (itemsByPack.get(p.id) ?? []).map((it) => {
      const decoded = decodeItemUrl(it.imageUrl);
      return {
        id: it.id,
        shortcode: it.shortcode,
        label: it.label,
        glyph: decoded.glyph,
        imageUrl: decoded.imageUrl,
        animated: it.animated,
        animStyle: decoded.animStyle,
        bgGradient: decoded.bgGradient,
        packId: p.id,
        packName: p.name,
        packTitle: p.name,
      };
    }),
  }));

  return NextResponse.json({
    packs: formatted,
    savedPackIds: Array.from(savedSet),
  });
}

export async function POST(req: NextRequest) {
  const user = await requireUser(req);
  if (!user) return unauthorized();
  const locked = await gateTwoStep(req, user.id);
  if (locked) return locked;

  const limited = await enforceLimit(db, "emojiPackOp", `user:${user.id}`);
  if (limited) return limited;

  const parsed = await readBody(req, postActionSchema);
  if (!parsed.ok) return parsed.response;

  const data = parsed.data;
  if (data.action === "save_gif") {
    // One deterministic, public pack per account lets other participants resolve
    // the shortcode when a saved GIF is sent. The provider URL remains remote;
    // it is never fetched by our server (avoids an SSRF path).
    const slug = `saved-gifs-${user.id}`;
    await db.insert(customEmojiPacks).values({
      slug, name: "Saved GIFs", creatorId: user.id, kind: "emoji", coverUrl: "🎞️", isPublic: true,
    }).onConflictDoNothing({ target: customEmojiPacks.slug });
    const [pack] = await db.select().from(customEmojiPacks)
      .where(and(eq(customEmojiPacks.slug, slug), eq(customEmojiPacks.creatorId, user.id))).limit(1);
    if (!pack) return forbidden();
    const items = await db.select().from(customEmojiItems).where(eq(customEmojiItems.packId, pack.id));
    const existing = items.find((item) => decodeItemUrl(item.imageUrl).imageUrl === data.url);
    if (existing) return NextResponse.json({ shortcode: existing.shortcode, saved: false });
    if (items.length >= 200) return badRequest("Saved GIFs pack is full (200 items)");
    const shortcode = `gif_${crypto.randomUUID().replace(/-/g, "").slice(0, 20)}`;
    await db.insert(customEmojiItems).values({
      packId: pack.id, shortcode, label: data.title,
      imageUrl: encodeItemUrl({ imageUrl: data.url, glyph: "🎞️", animStyle: "pulse" }),
      animated: true, position: items.length,
    });
    await db.insert(userSavedEmojiPacks).values({ userId: user.id, packId: pack.id }).onConflictDoNothing();
    return NextResponse.json({ shortcode, saved: true }, { status: 201 });
  }

  if (data.action === "toggle_save") {
    const [existing] = await db
      .select({ packId: userSavedEmojiPacks.packId })
      .from(userSavedEmojiPacks)
      .where(
        and(
          eq(userSavedEmojiPacks.userId, user.id),
          eq(userSavedEmojiPacks.packId, data.packId)
        )
      )
      .limit(1);

    if (existing) {
      await db
        .delete(userSavedEmojiPacks)
        .where(
          and(
            eq(userSavedEmojiPacks.userId, user.id),
            eq(userSavedEmojiPacks.packId, data.packId)
          )
        );
      return NextResponse.json({ saved: false });
    }

    const [pack] = await db
      .select({ id: customEmojiPacks.id })
      .from(customEmojiPacks)
      .where(eq(customEmojiPacks.id, data.packId))
      .limit(1);
    if (!pack) return notFound("Pack");

    await db
      .insert(userSavedEmojiPacks)
      .values({ userId: user.id, packId: data.packId })
      .onConflictDoNothing();
    return NextResponse.json({ saved: true });
  }

  // Only the uploader can publish a local object through a pack. In particular,
  // a guessed private chat attachment must never become publicly readable.
  const uploadedKeys: string[] = [];
  for (const item of data.items) {
    if (!item.imageUrl?.startsWith("/api/files/")) continue;
    const key = item.imageUrl.slice("/api/files/".length);
    if (!isValidObjectKey(key) || objectKeyUploader(key) !== user.id) return forbidden();
    const [intent] = await db.select({ id: uploadIntents.id }).from(uploadIntents).where(and(
      eq(uploadIntents.objectKey, key), eq(uploadIntents.userId, user.id), eq(uploadIntents.status, "completed")
    )).limit(1);
    if (!intent) return badRequest("Uploaded emoji is no longer available; upload it again");
    uploadedKeys.push(key);
  }

  const slug = slugify(data.title);
  const [pack] = await db
    .insert(customEmojiPacks)
    .values({
      slug,
      name: data.title,
      creatorId: user.id,
      kind: data.kind,
      coverUrl: data.iconEmoji || "✨",
      isPublic: data.isPublic,
    })
    .returning();

  if (!pack) return badRequest("Could not create pack");

  const values = data.items.map((it, idx) => ({
    packId: pack.id,
    shortcode: `${it.shortcode.toLowerCase().slice(0, 24)}_${slug.slice(-4).replace(/[^a-z0-9]/g, "")}`,
    label: it.label,
    imageUrl: encodeItemUrl({
      imageUrl: it.imageUrl,
      glyph: it.glyph,
      animStyle: it.animStyle,
      bgGradient: it.bgGradient,
    }),
    animated: true,
    position: idx,
  }));

  await db.insert(customEmojiItems).values(values);
  if (uploadedKeys.length) {
    await db.update(uploadIntents).set({ attachedAt: new Date(), updatedAt: new Date() }).where(and(
      eq(uploadIntents.userId, user.id), inArray(uploadIntents.objectKey, uploadedKeys)
    ));
  }
  await db
    .insert(userSavedEmojiPacks)
    .values({ userId: user.id, packId: pack.id })
    .onConflictDoNothing();

  return NextResponse.json({ packId: pack.id, slug: pack.slug }, { status: 201 });
}

export async function DELETE(req: NextRequest) {
  const user = await requireUser(req);
  if (!user) return unauthorized();
  const locked = await gateTwoStep(req, user.id);
  if (locked) return locked;

  const limited = await enforceLimit(db, "emojiPackOp", `user:${user.id}`);
  if (limited) return limited;

  const parsed = readQuery(req, deleteQuerySchema);
  if (!parsed.ok) return parsed.response;

  const [pack] = await db
    .select({ id: customEmojiPacks.id, creatorId: customEmojiPacks.creatorId })
    .from(customEmojiPacks)
    .where(eq(customEmojiPacks.id, parsed.data.packId))
    .limit(1);
  if (!pack) return notFound("Pack");
  if (pack.creatorId !== user.id) return forbidden();

  await db.delete(customEmojiPacks).where(eq(customEmojiPacks.id, pack.id));
  return NextResponse.json({ ok: true });
}
