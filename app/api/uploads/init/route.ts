import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import { db } from "@/lib/db";
import { beginUpload, formatLimit, isUploadKind, UploadError } from "@/lib/uploads";
import { enforceLimit } from "@/lib/rate-limit";
import { gateTwoStep, readBody, requireUser, unauthorized } from "@/lib/api";
import { logger } from "@/lib/log";

/**
 * POST /api/uploads/init — ask permission to upload, and get an address.
 *
 * This is the authorization half of the direct-to-storage design: the client
 * never names a key, never states a ceiling, and never receives a URL that can
 * write anywhere but the one object this request created (see
 * lib/upload-direct.ts). The bytes then go straight from the browser to the
 * store, which is the only way a ~200 MB video survives on a platform that
 * caps a function request body at a few megabytes.
 *
 * `mode: "proxy"` means this deployment has no presign-capable store (local disk
 * or the Postgres fallback): the client posts the file to /api/uploads exactly
 * as before, passing the returned `intentId` along so the row still gets
 * completed. Declining to presign is a deployment fact, not an error.
 */
export const maxDuration = 30;
export const dynamic = "force-dynamic";

const bodySchema = z.object({
  kind: z.string().min(1).max(24),
  chatId: z.uuid().nullable().optional(),
  /** Advisory only — the real measurement happens against the stored object. */
  size: z.number().int().min(0).max(1024 * 1024 * 1024 * 4).nullable().optional(),
  type: z.string().max(120).nullable().optional(),
  filename: z.string().max(255).nullable().optional(),
  /**
   * "songs" addresses this upload to the second Vercel Blob store (new
   * catalog audio + cover art). Naming it is a REQUEST, not a grant:
   * beginUpload re-checks the caller's music.catalog capability and the kind
   * before minting a single key, and degrades to the primary chain when the
   * songs store is not configured.
   */
  store: z.enum(["songs"]).optional(),
  /**
   * The intent whose presigned PUT the store just refused (4xx/5xx from the
   * store itself). Owner-checked in beginUpload; the refused store is skipped
   * so the retry lands on the next store of the same pool.
   */
  retryOf: z.uuid().nullable().optional(),
});

export async function POST(req: NextRequest) {
  const user = await requireUser(req);
  if (!user) return unauthorized();
  const locked = await gateTwoStep(req, user.id);
  if (locked) return locked;

  // Same ceiling as the proxied endpoint: an init is one small JSON request, but
  // each one reserves storage and a signed URL, so it is not free.
  const limited = await enforceLimit(db, "upload", `user:${user.id}`);
  if (limited) return limited;

  const parsed = await readBody(req, bodySchema);
  if (!parsed.ok) return parsed.response;
  if (!isUploadKind(parsed.data.kind)) {
    return NextResponse.json({ error: `Unknown upload kind "${parsed.data.kind}"` }, { status: 400 });
  }

  try {
    const { grant, maxBytes } = await beginUpload({
      db,
      userId: user.id,
      kind: parsed.data.kind,
      filename: parsed.data.filename ?? null,
      declaredSize: parsed.data.size ?? null,
      declaredType: parsed.data.type ?? null,
      chatId: parsed.data.chatId ?? null,
      store: parsed.data.store ?? null,
      retryOf: parsed.data.retryOf ?? null,
    });
    return NextResponse.json({
      intentId: grant.intentId,
      objectKey: grant.objectKey,
      mode: grant.mode,
      maxBytes,
      maxBytesLabel: formatLimit(maxBytes),
      ...(grant.mode === "presigned"
        ? {
            url: grant.upload.url,
            method: grant.upload.method,
            headers: grant.upload.headers,
            expiresIn: grant.upload.expiresInSeconds,
            expiresAt: grant.upload.expiresAt,
            backend: grant.upload.backend,
          }
        : {}),
    });
  } catch (err) {
    return answer(err);
  }
}

/**
 * The message an init failure carries to the browser.
 *
 * An UploadError's text is ours and safe to show (limits, membership). Anything
 * else — a provider stack, a token in an endpoint URL — is not: the reason goes
 * to the log, and the client gets a generic retry hint. Presigned URLs in
 * particular are bearer credentials, so they must never be echoed into a
 * response body that a browser extension or a log can read.
 */
function answer(err: unknown): NextResponse {
  if (err instanceof UploadError) {
    return NextResponse.json({ error: err.message, code: err.code }, { status: err.status });
  }
  logger.error("upload init failed", err as Error, { code: "upload_init_failed" });
  return NextResponse.json(
    { error: "Upload could not be started. Try again.", code: "init_failed" },
    { status: 502 }
  );
}
