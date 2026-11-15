/**
 * Whole looks for the profile card.
 *
 * A "look" is every visual choice the card offers, set together: the theme
 * colours, the banner, the name's typeface / fill / effect, the frame, the
 * avatar shape and the entrance effect. This file holds three sources of them:
 *
 *   - `STARTER_LOOKS`  — ready-made ones offered in the editor;
 *   - `randomLook()`   — "Surprise me";
 *   - `lookFromProfile()` — the look somebody else is wearing.
 *
 * and one consumer, `lookToProfileUpdate()`, which turns a look into the
 * fields `PATCH /api/me` takes.
 *
 * A look never carries anything personal: no pictures, no tagline, no status,
 * no saved slots. Copying someone's look copies how their card is dressed, not
 * what it says.
 */
import {
  AVATAR_DECORATION_IDS,
  AVATAR_SHAPE_IDS,
  BANNER_GRADIENT_PRESETS,
  BANNER_MOTION_IDS,
  BANNER_PATTERN_IDS,
  CARD_FRAME_IDS,
  CARD_FRAME_WIDTH_IDS,
  NAME_FONT_IDS,
  NAME_GRADIENT_PRESETS,
  PROFILE_EFFECT_IDS,
  isAvatarDecorationId,
  resolveNameEffect,
  type AvatarDecorationId,
  type NameEffectId,
  type ProfileStyle,
  type SavedProfileLook,
} from "@/lib/discord-profile";

export type StarterLook = SavedProfileLook & { blurb: string };

function nameFill(id: (typeof NAME_GRADIENT_PRESETS)[number]["id"]): string {
  return NAME_GRADIENT_PRESETS.find((g) => g.id === id)!.css;
}

export const STARTER_LOOKS: readonly StarterLook[] = [
  {
    id: "starter-midnight",
    name: "Midnight",
    blurb: "Starry glow",
    themePrimary: "#1e1b4b",
    themeAccent: "#818cf8",
    bannerColor: null,
    bannerGradientPreset: "midnight-city",
    bannerPattern: "stars",
    bannerMotion: "sparkle",
    nameFont: "elegant",
    nameGradient: nameFill("candy"),
    nameEffect: "glow",
    cardFrame: "neon",
    cardFrameWidth: "thin",
    avatarShape: "circle",
    avatarDecoration: "starlight",
    profileEffect: "starlight",
    nameplateStyle: "aurora",
  },
  {
    id: "starter-arcade",
    name: "Arcade",
    blurb: "Pixels, neon",
    themePrimary: "#052e16",
    themeAccent: "#22d3ee",
    bannerColor: null,
    bannerGradientPreset: "cyber-matrix",
    bannerPattern: "checker",
    bannerMotion: "drift",
    nameFont: "pixel",
    nameGradient: nameFill("cyber"),
    // No glow: a small pixel face under a neon blur is hard to read.
    nameEffect: "none",
    cardFrame: "neon",
    cardFrameWidth: "regular",
    avatarShape: "octagon",
    avatarDecoration: "cyberpunk",
    profileEffect: "crt",
    nameplateStyle: "cyber",
  },
  {
    id: "starter-sakura",
    name: "Sakura",
    blurb: "Soft petals",
    themePrimary: "#4a1d3a",
    themeAccent: "#f9a8d4",
    bannerColor: null,
    bannerGradientPreset: "rose-gold",
    bannerPattern: "none",
    bannerMotion: "none",
    nameFont: "script",
    nameGradient: nameFill("sakura"),
    nameEffect: "none",
    cardFrame: "stitched",
    cardFrameWidth: "regular",
    avatarShape: "flower",
    avatarDecoration: "sakura",
    profileEffect: "sakura",
    nameplateStyle: "none",
  },
  {
    id: "starter-gold",
    name: "Gold Foil",
    blurb: "Gold on dark",
    themePrimary: "#1c1917",
    themeAccent: "#fbbf24",
    bannerColor: null,
    bannerGradientPreset: "graphite",
    bannerPattern: "sunburst",
    bannerMotion: "none",
    nameFont: "elegant",
    nameGradient: nameFill("gold"),
    nameEffect: "shimmer",
    cardFrame: "gold",
    cardFrameWidth: "regular",
    avatarShape: "shield",
    avatarDecoration: "royal-crown",
    profileEffect: "none",
    nameplateStyle: "gradient",
  },
  {
    id: "starter-ocean",
    name: "Deep Blue",
    blurb: "Drifting waves",
    themePrimary: "#0c2a4a",
    themeAccent: "#38bdf8",
    bannerColor: null,
    bannerGradientPreset: "ocean-deep",
    bannerPattern: "waves",
    bannerMotion: "drift",
    nameFont: "rounded",
    nameGradient: nameFill("ocean"),
    nameEffect: "none",
    cardFrame: "duo",
    cardFrameWidth: "thin",
    avatarShape: "blob",
    avatarDecoration: null,
    profileEffect: "bubbles",
    nameplateStyle: "none",
  },
  {
    id: "starter-comic",
    name: "Comic Book",
    blurb: "Loud, bright",
    themePrimary: "#3b0d0d",
    themeAccent: "#fb923c",
    bannerColor: null,
    bannerGradientPreset: "lava-flow",
    bannerPattern: "dots",
    bannerMotion: "none",
    nameFont: "comic",
    nameGradient: nameFill("fire"),
    nameEffect: "pop",
    cardFrame: "solid",
    cardFrameWidth: "bold",
    avatarShape: "rounded",
    avatarDecoration: "solar-flare",
    profileEffect: "confetti",
    nameplateStyle: "dots",
  },
  {
    id: "starter-holo",
    name: "Hologram",
    blurb: "Shifting foil",
    themePrimary: "#1e1b3a",
    themeAccent: "#a78bfa",
    bannerColor: null,
    bannerGradientPreset: "holo-foil",
    bannerPattern: "none",
    bannerMotion: "drift",
    nameFont: "future",
    nameGradient: nameFill("chrome"),
    nameEffect: "shimmer",
    cardFrame: "holo",
    cardFrameWidth: "regular",
    avatarShape: "hexagon",
    avatarDecoration: "prism-halo",
    profileEffect: "none",
    nameplateStyle: "aurora",
  },
  {
    id: "starter-plain",
    name: "Plain",
    blurb: "All off",
    themePrimary: null,
    themeAccent: null,
    bannerColor: null,
    bannerGradientPreset: null,
    bannerPattern: "none",
    bannerMotion: "none",
    nameFont: "sans",
    nameGradient: null,
    nameEffect: "none",
    cardFrame: "none",
    cardFrameWidth: "regular",
    avatarShape: "circle",
    avatarDecoration: null,
    profileEffect: "none",
    nameplateStyle: "none",
  },
];

/** Colour pairs a random look draws its theme from: a dark base and a bright accent. */
const RANDOM_THEMES: readonly (readonly [string, string])[] = [
  ["#1e1b4b", "#818cf8"],
  ["#052e16", "#34d399"],
  ["#3b0764", "#e879f9"],
  ["#0c2a4a", "#38bdf8"],
  ["#431407", "#fb923c"],
  ["#4a1d3a", "#f9a8d4"],
  ["#1c1917", "#fbbf24"],
  ["#083344", "#22d3ee"],
];

/** Effects a random look may put on the name (the legacy "gradient" id is never offered). */
const RANDOM_NAME_EFFECTS: readonly NameEffectId[] = ["none", "glow", "neon", "pop", "shimmer", "pulse"];

function pick<T>(list: readonly T[], rand: () => number): T {
  return list[Math.min(list.length - 1, Math.floor(rand() * list.length))]!;
}

/**
 * A look assembled at random from the same lists the editor offers, so every
 * value is one the server accepts. `rand` is injectable for tests.
 */
export function randomLook(rand: () => number = Math.random): SavedProfileLook {
  const [themePrimary, themeAccent] = pick(RANDOM_THEMES, rand);
  // Half the time no decoration: a ring on every roll makes the rolls alike.
  const decoration: AvatarDecorationId | null = rand() < 0.5 ? pick(AVATAR_DECORATION_IDS, rand) : null;
  return {
    id: "random",
    name: "Surprise",
    themePrimary,
    themeAccent,
    bannerColor: null,
    bannerGradientPreset: pick(BANNER_GRADIENT_PRESETS, rand).id,
    bannerPattern: pick(BANNER_PATTERN_IDS, rand),
    bannerMotion: pick(BANNER_MOTION_IDS, rand),
    nameFont: pick(
      NAME_FONT_IDS.filter((f) => f !== "default"),
      rand
    ),
    nameGradient: pick(NAME_GRADIENT_PRESETS, rand).css,
    nameEffect: pick(RANDOM_NAME_EFFECTS, rand),
    // A random look always has a frame; "none" is what people start from.
    cardFrame: pick(
      CARD_FRAME_IDS.filter((f) => f !== "none"),
      rand
    ),
    cardFrameWidth: pick(CARD_FRAME_WIDTH_IDS, rand),
    avatarShape: pick(AVATAR_SHAPE_IDS, rand),
    avatarDecoration: decoration,
    profileEffect: pick(
      PROFILE_EFFECT_IDS.filter((e) => e !== "scanlines"),
      rand
    ),
    nameplateStyle: "none",
  };
}

/** The slice of a profile a look is read from. */
export type LookSource = {
  displayName?: string | null;
  name?: string | null;
  username?: string | null;
  bannerColor?: string | null;
  themePrimary?: string | null;
  themeAccent?: string | null;
  avatarDecoration?: string | null;
  profileStyle?: ProfileStyle | null;
};

/** The look a profile is wearing — only how it is dressed, nothing it says. */
export function lookFromProfile(profile: LookSource): SavedProfileLook {
  const style = profile.profileStyle ?? {};
  const owner = profile.displayName || profile.name || profile.username || "them";
  return {
    id: "copied",
    name: `${owner}`.slice(0, 32),
    themePrimary: profile.themePrimary ?? null,
    themeAccent: profile.themeAccent ?? null,
    bannerColor: profile.bannerColor ?? null,
    bannerGradientPreset: style.bannerGradientPreset ?? null,
    bannerPattern: style.bannerPattern ?? "none",
    bannerMotion: style.bannerMotion ?? "none",
    nameFont: style.nameFont ?? "sans",
    nameGradient: style.nameGradient ?? null,
    nameEffect: resolveNameEffect(style),
    cardFrame: style.cardFrame ?? "none",
    cardFrameWidth: style.cardFrameWidth ?? "regular",
    avatarShape: style.avatarShape ?? "circle",
    avatarDecoration: isAvatarDecorationId(profile.avatarDecoration) ? profile.avatarDecoration : null,
    profileEffect: style.profileEffect ?? "none",
    nameplateStyle: style.nameplateStyle ?? "none",
  };
}

/** True when a profile has any styling worth copying. */
export function hasCopyableLook(profile: LookSource): boolean {
  const look = lookFromProfile(profile);
  return Boolean(
    look.themePrimary ||
      look.themeAccent ||
      look.bannerColor ||
      look.bannerGradientPreset ||
      look.avatarDecoration ||
      look.nameGradient ||
      (look.bannerPattern && look.bannerPattern !== "none") ||
      (look.bannerMotion && look.bannerMotion !== "none") ||
      (look.nameFont && look.nameFont !== "sans" && look.nameFont !== "default") ||
      (look.nameEffect && look.nameEffect !== "none") ||
      (look.cardFrame && look.cardFrame !== "none") ||
      (look.avatarShape && look.avatarShape !== "circle") ||
      (look.profileEffect && look.profileEffect !== "none")
  );
}

/** The style keys a look owns. Everything else in a person's style is left alone. */
export function lookStylePatch(look: SavedProfileLook): Partial<ProfileStyle> {
  const effect = look.nameEffect ?? "none";
  return {
    bannerGradientPreset: look.bannerGradientPreset ?? null,
    bannerPattern: look.bannerPattern ?? "none",
    bannerMotion: look.bannerMotion ?? "none",
    nameFont: look.nameFont ?? "sans",
    nameGradient: look.nameGradient ?? null,
    nameEffect: effect,
    nameGlow: effect === "glow",
    cardFrame: look.cardFrame ?? "none",
    cardFrameWidth: look.cardFrameWidth ?? "regular",
    avatarShape: look.avatarShape ?? "circle",
    profileEffect: look.profileEffect ?? "none",
    nameplateStyle: look.nameplateStyle ?? "none",
  };
}

/** The four profile columns a look sets, beside the style object. */
export type LookProfileUpdate = {
  bannerColor: string | null;
  themePrimary: string | null;
  themeAccent: string | null;
  avatarDecoration: AvatarDecorationId | null;
  profileStyle: ProfileStyle;
};

/**
 * What to send to `PATCH /api/me` to wear `look`. `currentStyle` is the
 * wearer's own style: its tagline, showcase, saved slots and so on survive.
 */
export function lookToProfileUpdate(
  look: SavedProfileLook,
  currentStyle: ProfileStyle | null | undefined
): LookProfileUpdate {
  return {
    bannerColor: look.bannerColor ?? null,
    themePrimary: look.themePrimary ?? null,
    themeAccent: look.themeAccent ?? null,
    avatarDecoration: isAvatarDecorationId(look.avatarDecoration) ? look.avatarDecoration : null,
    profileStyle: { ...(currentStyle ?? {}), ...lookStylePatch(look) },
  };
}

/** The same four columns and style as they are now, so a copy can be undone. */
export function currentLookSnapshot(profile: LookSource): LookProfileUpdate {
  return {
    bannerColor: profile.bannerColor ?? null,
    themePrimary: profile.themePrimary ?? null,
    themeAccent: profile.themeAccent ?? null,
    avatarDecoration: isAvatarDecorationId(profile.avatarDecoration) ? profile.avatarDecoration : null,
    profileStyle: { ...(profile.profileStyle ?? {}) },
  };
}
