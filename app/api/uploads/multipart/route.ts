import { and, eq } from "drizzle-orm";
import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import { uploadIntents } from "@/db/schema";
import { badRequest, notFound, readBody, requireUnlockedUser } from "@/lib/api";
import { storeAccessEnv, storeRefForKey } from "@/lib/blob-stores";
import { db } from "@/lib/db";
import { logger } from "@/lib/log";
import { isParticipant } from "@/lib/queries";
import { hasCapability } from "@/lib/permissions";
import { enforceLimit } from "@/lib/rate-limit";
import { blobAuthFor } from "@/lib/storage";
import { directUploadAvailable } from "@/lib/upload-direct";

const schema = z.object({ intentId: z.uuid(), chatId: z.uuid().nullable(), kind: z.string().min(1).max(24),
  size: z.number().int().positive().max(4 * 1024 * 1024 * 1024), type: z.string().max(120).nullable() });

/** Issue only a short-lived, key-scoped Blob client credential for an existing intent. */
export async function POST(req: NextRequest) {
  const gate = await requireUnlockedUser(req);
  if (!gate.ok) return gate.response;
  const limited = await enforceLimit(db, "upload", `user:${gate.user.id}`);
  if (limited) return limited;
  const parsed = await readBody(req, schema);
  if (!parsed.ok) return parsed.response;
  const input = parsed.data;
  const [intent] = await db.select().from(uploadIntents).where(and(eq(uploadIntents.id, input.intentId), eq(uploadIntents.userId, gate.user.id))).limit(1);
  if (!intent || intent.chatId !== input.chatId) return notFound("Upload");
  if (intent.chatId && !(await isParticipant(db, intent.chatId, gate.user.id))) return notFound("Upload");
  if (intent.objectKey.startsWith("songs/") && !(await hasCapability(db, gate.user.id, "music.catalog"))) return notFound("Upload");
  if (intent.status !== "pending" || intent.expiresAt.getTime() <= Date.now()) return NextResponse.json({ error: "This upload has expired.", code: "expired" }, { status: 410 });
  const contentType = (input.type || "").split(";")[0].trim().toLowerCase() || "application/octet-stream";
  if (input.size > intent.maxSize || contentType !== (intent.expectedType || "application/octet-stream") || intent.objectKey.split("/")[1] !== input.kind) return badRequest("File does not match the upload.");
  const auth = blobAuthFor(intent.objectKey);
  // Client-token multipart requires a read-write token. OIDC-only stores, S3,
  // local and database backends keep their existing transfer path.
  // Do not guess: an unset mode may be a public store, and the SDK refuses a
  // private multipart operation against one (and vice versa).
  const access = storeAccessEnv(storeRefForKey(intent.objectKey));
  if (directUploadAvailable(intent.objectKey) !== "blob" || !auth?.token || !access) return NextResponse.json({ error: "Multipart upload is not available for this store.", code: "unsupported" }, { status: 409 });
  try {
    const { generateClientTokenFromReadWriteToken } = await import("@vercel/blob/client");
    const validUntil = Math.min(intent.expiresAt.getTime(), Date.now() + 15 * 60_000);
    const token = await generateClientTokenFromReadWriteToken({ token: auth.token, pathname: intent.objectKey,
      maximumSizeInBytes: intent.maxSize, allowedContentTypes: [contentType], validUntil, addRandomSuffix: false, allowOverwrite: false });
    return NextResponse.json({ intentId: intent.id, objectKey: intent.objectKey, token, validUntil, intentExpiresAt: intent.expiresAt.getTime(),
      access }, { headers: { "Cache-Control": "no-store" } });
  } catch (error) {
    logger.warn("multipart credential failed", { code: "multipart_credential_failed", error: error instanceof Error ? error.message : String(error) });
    return NextResponse.json({ error: "Could not start resumable upload. Try again.", code: "unavailable" }, { status: 503 });
  }
}
