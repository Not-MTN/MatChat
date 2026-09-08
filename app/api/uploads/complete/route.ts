import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import { db } from "@/lib/db";
import { completeUpload, UploadError } from "@/lib/uploads";
import { enforceLimit } from "@/lib/rate-limit";
import { gateTwoStep, readBody, requireUser, unauthorized } from "@/lib/api";
import { logger } from "@/lib/log";

/**
 * POST /api/uploads/complete — turn "bytes are in the bucket" into "there is an
 * attachment".
 *
 * Between init and this call the browser PUT to the store. This endpoint does not
 * take the client's word for any of it: it measures the object (size) and reads
 * its first bytes (type), applies the ceiling that was recorded on the intent,
 * and only then marks the upload `completed` and hands back the metadata a
 * message may reference.
 *
 * Retrying this request is safe and returns the same metadata — the transfer may
 * well have finished behind a lost response, and telling the user to re-pick a
 * 200 MB file because our ack went missing would be its own bug.
 */
export const maxDuration = 30;
export const dynamic = "force-dynamic";

const bodySchema = z.object({ intentId: z.uuid() });

export async function POST(req: NextRequest) {
  const user = await requireUser(req);
  if (!user) return unauthorized();
  const locked = await gateTwoStep(req, user.id);
  if (locked) return locked;

  const limited = await enforceLimit(db, "upload", `user:${user.id}`);
  if (limited) return limited;

  const parsed = await readBody(req, bodySchema);
  if (!parsed.ok) return parsed.response;

  try {
    const meta = await completeUpload({ db, userId: user.id, intentId: parsed.data.intentId });
    return NextResponse.json(meta);
  } catch (err) {
    if (err instanceof UploadError) {
      return NextResponse.json({ error: err.message, code: err.code }, { status: err.status });
    }
    // A store that will not answer (rate limit, outage, DNS) must not be
    // reported as the user's bad file — and its message, which can carry an
    // endpoint URL, stays in the log.
    logger.error("upload completion failed", err as Error, { code: "upload_complete_failed" });
    return NextResponse.json(
      { error: "Could not verify the upload. Try again.", code: "verify_failed" },
      { status: 502 }
    );
  }
}
