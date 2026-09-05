import { NextRequest, NextResponse } from "next/server";
import { getObject } from "@/lib/storage";
import { requireUser, unauthorized } from "@/lib/api";

/**
 * GET /api/files/[...key] — streams a stored attachment back to the browser.
 *
 * This is the route used by the local (dev/demo) and Postgres fallback stores.
 * When S3-compatible storage or Vercel Blob is configured, attachment URLs
 * point straight at the object store instead and this route is rarely hit
 * (it still works, by proxying the object, so rows written before a backend was
 * connected keep loading). Access is authenticated like every other endpoint.
 */
export async function GET(
  req: NextRequest,
  ctx: { params: Promise<{ key: string[] }> }
) {
  const user = await requireUser(req);
  if (!user) return unauthorized();

  const { key } = await ctx.params;
  const joined = key.map(decodeURIComponent).join("/");

  const obj = await getObject(joined);
  if (!obj) return NextResponse.json({ error: "File not found" }, { status: 404 });

  return new NextResponse(Buffer.from(obj.body), {
    headers: {
      "Content-Type": obj.contentType,
      "Content-Length": String(obj.body.byteLength),
      "Cache-Control": "private, max-age=31536000, immutable",
    },
  });
}
