/**
 * Derived image variants for attachments — the "generated thumbnails" of
 * DESIGN_BACKLOG 6.5, the biggest media-scroll win in the app. Message rows
 * used to download full originals just to paint a 40-pixel avatar-sized
 * preview; they now request a bounded WebP thumb and the viewer alone touches
 * the original.
 *
 * `deriveThumb` is the single derivation: decode (respecting EXIF rotation),
 * fit inside a 480px box without enlarging, re-encode as WebP — and take the
 * dominant colour from a 1×1 shrink, which is a weighted average of the whole
 * frame and lands closer to what an eye calls "the colour of this photo" than
 * a palette peak. The colour paints as the placeholder background before even
 * the thumb arrives.
 */
import sharp from "sharp";

/** Longest edge of a generated thumbnail. */
export const THUMB_MAX_EDGE = 480;

/** Suffix that marks a stored object as the thumbnail of another object. */
export const THUMB_SUFFIX = ".thumb.webp";

/**
 * Types that get thumbnails. GIFs are skipped: a GIF's row preview IS its
 * animation, and a static frame would be a downgrade — same for SVG, which
 * scales for free without a derived copy.
 */
export function isThumbableImage(contentType: string): boolean {
  return (
    contentType.startsWith("image/") &&
    contentType !== "image/gif" &&
    contentType !== "image/svg+xml"
  );
}

/** `attachments/photo/<uuid>.jpg` → `attachments/photo/<uuid>.jpg.thumb.webp`. */
export function thumbKeyFor(key: string): string {
  return `${key}${THUMB_SUFFIX}`;
}

/** Inverse — the parent object key of a thumbnail key, or null if not one. */
export function parentKeyOfThumb(thumbKey: string): string | null {
  return thumbKey.endsWith(THUMB_SUFFIX) ? thumbKey.slice(0, -THUMB_SUFFIX.length) : null;
}

export type DerivedThumb = {
  webp: Buffer;
  /** `#rrggbb`, safe as a CSS background. */
  dominantColor: string;
};

/**
 * Never throws for merely-bad images: a corrupt or exotic file that sharp
 * cannot decode simply has no thumbnail, and the client falls back to the
 * original. Derivation is opportunistic, not a gate on anyone's upload.
 */
export async function deriveThumb(bytes: Uint8Array): Promise<DerivedThumb | null> {
  try {
    const base = sharp(Buffer.from(bytes), { failOn: "none" }).rotate();
    const [webp, pixel] = await Promise.all([
      base
        .clone()
        .resize(THUMB_MAX_EDGE, THUMB_MAX_EDGE, { fit: "inside", withoutEnlargement: true })
        .webp({ quality: 72, effort: 4 })
        .toBuffer(),
      base.clone().resize(1, 1, { fit: "fill" }).raw().toBuffer(),
    ]);
    const dominantColor = `#${[pixel[0] ?? 0, pixel[1] ?? 0, pixel[2] ?? 0]
      .map((v) => v.toString(16).padStart(2, "0"))
      .join("")}`;
    return { webp, dominantColor };
  } catch {
    return null;
  }
}
