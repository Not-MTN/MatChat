/** Regenerate iOS startup art from the existing 750x1334 reference. */
import sharp from "sharp";
import { readFile } from "node:fs/promises";
import { join } from "node:path";

const sizes = JSON.parse(await readFile(new URL("../lib/splash-sizes.json", import.meta.url), "utf8"));
const mark = await sharp("public/splash/750x1334.png").extract({ left: 285, top: 577, width: 180, height: 180 }).png().toBuffer();
for (const [width, height, scale] of sizes) {
  const icon = await sharp(mark).resize(scale * 90, scale * 90).png().toBuffer();
  for (const [w, h] of [[width * scale, height * scale], [height * scale, width * scale]]) {
    const path = join("public/splash", `${w}x${h}.png`);
    // Preserve the existing original reference; it is also this generator's input.
    if (w === 750 && h === 1334) continue;
    await sharp({ create: { width: w, height: h, channels: 4, background: "#0b1220" } })
      .composite([{ input: icon, gravity: "centre" }]).png({ compressionLevel: 9 }).toFile(path);
  }
}
