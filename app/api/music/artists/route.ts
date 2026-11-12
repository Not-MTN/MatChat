import { NextRequest, NextResponse } from "next/server";
import { db } from "@/lib/db";
import { badRequest, gateTwoStep, notFound, requireUser, unauthorized } from "@/lib/api";
import { getArtistProfile, getSmartRadioTracks } from "@/lib/music/insights";

/**
 * GET /api/music/artists?name=<artist> — Artist page detail (top songs, albums, related).
 * GET /api/music/artists?radio=1&artist=...&genre=...&exclude=id1,id2 — Smart Autoplay Radio.
 */
export const dynamic = "force-dynamic";

export async function GET(req: NextRequest) {
  const user = await requireUser(req);
  if (!user) return unauthorized();
  const locked = await gateTwoStep(req, user.id);
  if (locked) return locked;

  const isRadio = req.nextUrl.searchParams.get("radio") === "1";
  if (isRadio) {
    const artist = req.nextUrl.searchParams.get("artist");
    const genre = req.nextUrl.searchParams.get("genre");
    const excludeRaw = req.nextUrl.searchParams.get("exclude") ?? "";
    const excludeTrackIds = excludeRaw
      .split(",")
      .map((s) => s.trim())
      .filter(Boolean)
      .slice(0, 100);
    const tracks = await getSmartRadioTracks(db, {
      artist,
      genre,
      excludeTrackIds,
      limit: 15,
    });
    return NextResponse.json({ tracks });
  }

  const name = req.nextUrl.searchParams.get("name")?.trim() ?? "";
  if (!name) return badRequest("Artist name is required");

  const profile = await getArtistProfile(db, name);
  if (!profile) return notFound("Artist");
  return NextResponse.json({ artist: profile });
}
