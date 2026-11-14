import { NextRequest, NextResponse } from "next/server";
import sharp from "sharp";
import { requireUser, unauthorized, gateTwoStep } from "@/lib/api";
import { enforceLimit } from "@/lib/rate-limit";
import { db } from "@/lib/db";
import { sniffContentType } from "@/lib/storage";

export const runtime = "nodejs";
const MAX_INPUT = 2 * 1024 * 1024;
const MAX_OUTPUT = 256 * 1024;

/** Normalize animation without trusting the supplied MIME type or filename. */
export async function POST(req: NextRequest) {
  const user = await requireUser(req);
  if (!user) return unauthorized();
  const locked = await gateTwoStep(req, user.id);
  if (locked) return locked;
  const limited = await enforceLimit(db, "upload", `user:${user.id}`);
  if (limited) return limited;
  const declared = Number(req.headers.get("content-length") || 0);
  if (declared > MAX_INPUT + 65536) return NextResponse.json({ error: "Image exceeds 2 MB" }, { status: 413 });
  let form: FormData;
  try { form = await req.formData(); } catch { return NextResponse.json({ error: "Invalid upload" }, { status: 400 }); }
  const file = form.get("file");
  if (!(file instanceof File) || !file.size || file.size > MAX_INPUT) return NextResponse.json({ error: "Choose an image under 2 MB" }, { status: 400 });
  const bytes = Buffer.from(await file.arrayBuffer());
  const type = sniffContentType(bytes);
  if (type !== "image/gif" && type !== "image/webp" && type !== "image/png") {
    return NextResponse.json({ error: "Use a GIF, WebP or PNG image" }, { status: 415 });
  }
  try {
    const image = sharp(bytes, { animated: true, limitInputPixels: 50_000_000, failOn: "error" });
    const metadata = await image.metadata();
    const pages = metadata.pages ?? 1;
    if (pages > 120 || (metadata.width ?? 0) > 2048 || (metadata.pageHeight ?? metadata.height ?? 0) > 2048) {
      return NextResponse.json({ error: "Image has too many frames or dimensions are too large" }, { status: 400 });
    }
    // libvips may decode only the first frame of APNG; never silently destroy it.
    if (type === "image/png" && bytes.includes(Buffer.from("acTL")) && pages === 1) {
      return NextResponse.json({ error: "Animated PNG is not supported by this server; use GIF or animated WebP" }, { status: 415 });
    }
    const result = await image.resize(128, 128, { fit: "inside", withoutEnlargement: true }).webp({ quality: 72, effort: 4 }).toBuffer();
    if (result.length > MAX_OUTPUT) return NextResponse.json({ error: "Animation is too large after conversion (256 KB maximum); try fewer frames" }, { status: 413 });
    return new NextResponse(new Uint8Array(result), { headers: { "Content-Type": "image/webp", "Cache-Control": "no-store", "X-Content-Type-Options": "nosniff" } });
  } catch {
    return NextResponse.json({ error: "Could not decode this image" }, { status: 400 });
  }
}
