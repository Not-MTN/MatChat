/**
 * Built-in sticker packs and the "famous GIFs" fallback.
 *
 * Stickers are Google's Noto Animated Emoji — the same big, looping, animated
 * emoji style that made Telegram's animated sticker packs go viral — served
 * from Google's public CDN, so nothing needs to be uploaded or licensed.
 * Each pack is a curated set with a name and a cover, exactly like a sticker
 * pack strip in Telegram.
 *
 * URL scheme (documented on googlefonts.github.io/noto-emoji-animation):
 *   https://fonts.gstatic.com/s/e/notoemoji/latest/<codepoints>/512.gif
 * where <codepoints> is the lower-case hex sequence joined with "_"
 * (e.g. 2764_fe0f for ❤️, 1f636_200d_1f32b_fe0f for 😶‍🌫️).
 *
 * The GIF list is the "no API key configured" fallback for the GIF tab: a
 * hand-picked set of the internet's most-used reaction GIFs on GIPHY. When
 * GIPHY_API_KEY or TENOR_API_KEY is set, /api/gifs serves live trending +
 * search results instead and this list is only used if the provider is down.
 */

export interface Sticker {
  /** Stable id (the emoji codepoint string or custom id). */
  id: string;
  /** The emoji this sticker depicts — used for a11y labels and search. */
  emoji: string;
  /** Short keyword line for search. */
  label: string;
  /** Animated image URL. */
  url: string;
  width: number;
  height: number;
  packId?: string;
}

export interface StickerPack {
  id: string;
  name: string;
  /** Emoji shown on the pack tab. */
  cover: string;
  /** Optional free-premium badge shown on the pack header. */
  badge?: string;
  isCustom?: boolean;
  stickers: Sticker[];
}

export const NOTO_ANIMATED_BASE = "https://fonts.gstatic.com/s/e/notoemoji/latest";
export const STICKER_SIZE = 512;

/** Codepoint string for an emoji, in Noto's `1f600_200d_...` form. */
export function notoCode(emoji: string): string {
  return Array.from(emoji)
    .map((ch) => ch.codePointAt(0)!.toString(16))
    .join("_");
}

export function notoStickerUrl(emoji: string): string {
  return `${NOTO_ANIMATED_BASE}/${notoCode(emoji)}/${STICKER_SIZE}.gif`;
}

/**
 * The same animation as `notoStickerUrl`, in WebP.
 *
 * WebP is roughly a third of the GIF's bytes for the same loop, supports
 * transparency properly, and is supported by every browser this app targets.
 * Google publishes both variants under identical paths, so the only difference
 * is the extension — which is why the picker prefers this and keeps the GIF as
 * the fallback for the handful of codepoints that ship only one of the two
 * (there are a few, and they are old single-glyph emoji).
 *
 * `size` is a real choice, not arbitrary: 512 is the sticker sheet's size, 128
 * is what inline text needs. Asking the CDN for 512 and painting it at 20 px is
 * a 20× oversample on every message in a busy chat.
 */
export function notoAnimatedWebp(emoji: string, size: number = 128): string {
  return `${NOTO_ANIMATED_BASE}/${notoCode(emoji)}/${size}.webp`;
}

/** The two inline sizes the emoji renderer uses. */
export const INLINE_EMOJI_WEBP = 128;
export const JUMBO_EMOJI_WEBP = 512;

/*
 * ── The 3D family ──────────────────────────────────────────────────────────
 * "Telegram Premium 3D" is the glossy, rounded, softly-lit render — and the set
 * that looks like that and is legally usable is Microsoft's Fluent Emoji
 * (MIT, github.com/microsoft/fluentui-emoji). Nothing here is scraped from
 * Telegram or Discord: that is licensed artwork, and a CDN path we do not own.
 *
 * ── WHY THERE IS NO PER-EMOJI FLUENT URL ────────────────────────────────────
 * There used to be one, built as `…/assets/<codepoint>/3D/<codepoint>_3d.png`.
 * It never resolved: Fluent's repository is organised by the emoji's NAME
 * (`assets/Fire/3D/fire_3d.png`), not by codepoint, so every request 404'd and
 * every "fluent" item silently fell through to the Noto animation. The result
 * was a pack labelled 3D that was not 3D, which is worse than a pack that never
 * claimed it — the label was the only thing that lied.
 *
 * Fluent's own `metadata.json` is the map from codepoint to folder name, and it
 * is ~1 MB; shipping it to draw one inline emoji is not a trade this app should
 * make. So the third floor is one call: the same animation, asked of Google's
 * set, and the iOS-like depth comes from the CSS the renderer already applies
 * (a soft contact shadow, a touch of saturation). Honest, one request, and the
 * same picture on every platform.
 */
export const FLUENT_EMOJI_LICENCE = "MIT — github.com/microsoft/fluentui-emoji";

/** The preferred source for a premium-pack item: the animated WebP. */
export function premiumEmojiUrl(emoji: string, size: number = INLINE_EMOJI_WEBP): string {
  return notoAnimatedWebp(emoji, size);
}

function sticker(emoji: string, label: string): Sticker {
  return {
    id: notoCode(emoji),
    emoji,
    label,
    url: notoStickerUrl(emoji),
    width: STICKER_SIZE,
    height: STICKER_SIZE,
  };
}

function pack(id: string, name: string, cover: string, items: [string, string][], badge?: string): StickerPack {
  return {
    id,
    name,
    cover,
    ...(badge ? { badge } : {}),
    stickers: items.map(([e, l]) => ({ ...sticker(e, l), packId: id })),
  };
}

export const STICKER_PACKS: StickerPack[] = [
  pack("nitro-hype", "Nitro Hype", "⚡", [
    ["⚡", "nitro bolt zap hype"],
    ["🔥", "nitro fire lit"],
    ["🚀", "nitro boost rocket"],
    ["🤯", "mind blown nitro"],
    ["🥳", "nitro party"],
    ["🪩", "disco mirror ball"],
    ["💯", "hundred clutch"],
    ["👑", "royal king queen crown"],
    ["💎", "diamond nitro gem"],
    ["❤️‍🔥", "burning heart nitro"],
    ["🫡", "salute respect"],
    ["💀", "skull dead"],
  ], "NITRO FREE"),
  pack("tg-premium", "Telegram Premium", "🌟", [
    ["🌟", "telegram star premium"],
    ["🪄", "magic wand sparkle"],
    ["🦄", "unicorn rainbow"],
    ["👻", "ghost boo"],
    ["🤖", "cyber robot"],
    ["👽", "cosmic alien"],
    ["🦋", "neon butterfly"],
    ["🔮", "crystal ball"],
    ["🏆", "champion trophy"],
    ["🎧", "music dj headphones"],
    ["🎮", "gaming controller"],
    ["🎆", "fireworks"],
  ], "TG PREMIUM FREE"),
  pack("reactions", "Reactions", "😂", [
    ["😂", "joy laugh tears lol"],
    ["🤣", "rofl rolling laughing"],
    ["😍", "heart eyes love"],
    ["🥰", "smiling hearts love adore"],
    ["😭", "crying sob sad"],
    ["😱", "scream shocked fear"],
    ["🤔", "thinking hmm"],
    ["🙄", "eye roll whatever"],
    ["😎", "cool sunglasses"],
    ["🥳", "party celebrate"],
    ["😴", "sleep zzz tired"],
    ["🤯", "mind blown exploding head"],
    ["😤", "huff triumph angry"],
    ["😡", "angry rage mad"],
    ["🥺", "pleading puppy eyes please"],
    ["😏", "smirk"],
    ["🤩", "star struck wow"],
    ["😇", "angel halo innocent"],
    ["🤗", "hug"],
    ["🤫", "shh quiet secret"],
    ["🤮", "vomit sick gross"],
    ["🥴", "woozy drunk dizzy"],
    ["🤑", "money rich"],
    ["🫠", "melting"],
    ["🥹", "holding back tears touched"],
    ["😵‍💫", "dizzy spiral"],
    ["🫡", "salute yes sir"],
    ["😬", "grimace awkward"],
    ["🤡", "clown"],
    ["💀", "skull dead im dead"],
    ["👻", "ghost boo"],
    ["💩", "poop"],
    ["🤖", "robot"],
    ["👽", "alien"],
  ]),
  pack("love", "Love", "❤️", [
    ["❤️", "red heart love"],
    ["🧡", "orange heart"],
    ["💛", "yellow heart"],
    ["💚", "green heart"],
    ["💙", "blue heart"],
    ["💜", "purple heart"],
    ["🖤", "black heart"],
    ["🤍", "white heart"],
    ["🤎", "brown heart"],
    ["💔", "broken heart"],
    ["❤️‍🔥", "heart on fire passion"],
    ["❤️‍🩹", "mending heart healing"],
    ["💕", "two hearts"],
    ["💞", "revolving hearts"],
    ["💓", "beating heart"],
    ["💗", "growing heart"],
    ["💖", "sparkling heart"],
    ["💘", "heart arrow cupid"],
    ["💝", "heart gift ribbon"],
    ["😘", "kiss blow"],
    ["💋", "kiss lips"],
    ["😚", "kissing closed eyes"],
  ]),
  pack("hands", "Hands", "👍", [
    ["👍", "thumbs up like ok"],
    ["👎", "thumbs down dislike"],
    ["👏", "clap applause bravo"],
    ["🙌", "raised hands hooray"],
    ["👋", "wave hello bye"],
    ["🤝", "handshake deal"],
    ["🙏", "pray please thanks"],
    ["💪", "muscle strong flex"],
    ["✌️", "peace victory"],
    ["🤞", "fingers crossed luck"],
    ["🤟", "love you gesture"],
    ["🤘", "rock on horns"],
    ["👌", "ok perfect"],
    ["🤌", "pinched fingers italian"],
    ["✍️", "writing"],
    ["👀", "eyes looking"],
    ["🫶", "heart hands"],
    ["🤙", "call me shaka"],
    ["👐", "open hands"],
    ["🫰", "finger heart"],
  ]),
  pack("party", "Party", "🎉", [
    ["🎉", "party popper tada"],
    ["🎊", "confetti"],
    ["🥂", "cheers clink glasses"],
    ["🍾", "champagne bottle"],
    ["🎂", "birthday cake"],
    ["🎈", "balloon"],
    ["🎁", "gift present"],
    ["🪩", "mirror ball disco"],
    ["✨", "sparkles"],
    ["🔥", "fire lit"],
    ["💯", "hundred perfect"],
    ["🎶", "music notes"],
    ["💃", "dancer woman"],
    ["🕺", "dancer man"],
    ["🎆", "fireworks"],
    ["🏆", "trophy winner"],
    ["🥇", "gold medal first"],
    ["🎯", "bullseye target"],
    ["🚀", "rocket launch"],
    ["💥", "boom collision"],
    ["⚡", "lightning zap"],
    ["🌈", "rainbow"],
    ["🌟", "glowing star"],
  ]),
  pack("animals", "Animals", "🐶", [
    ["🐶", "dog puppy"],
    ["🐱", "cat kitty"],
    ["🐭", "mouse"],
    ["🐹", "hamster"],
    ["🐰", "rabbit bunny"],
    ["🦊", "fox"],
    ["🐻", "bear"],
    ["🐼", "panda"],
    ["🐨", "koala"],
    ["🐯", "tiger"],
    ["🦁", "lion"],
    ["🐮", "cow"],
    ["🐷", "pig"],
    ["🐸", "frog"],
    ["🐵", "monkey"],
    ["🙈", "see no evil monkey"],
    ["🙉", "hear no evil monkey"],
    ["🙊", "speak no evil monkey"],
    ["🐔", "chicken"],
    ["🐧", "penguin"],
    ["🦄", "unicorn"],
    ["🐝", "bee"],
    ["🦋", "butterfly"],
    ["🐢", "turtle"],
    ["🐙", "octopus"],
    ["🦀", "crab"],
    ["🐬", "dolphin"],
    ["🦖", "t-rex dinosaur"],
    ["🐍", "snake"],
    ["🐳", "whale"],
  ]),
  pack("cats", "Cats", "😹", [
    ["😺", "grinning cat"],
    ["😸", "grinning cat smiling eyes"],
    ["😹", "cat tears of joy laughing"],
    ["😻", "heart eyes cat"],
    ["😼", "cat wry smile smirk"],
    ["😽", "kissing cat"],
    ["🙀", "weary cat shocked"],
    ["😿", "crying cat"],
    ["😾", "pouting cat angry"],
    ["🐈", "cat"],
    ["🐈‍⬛", "black cat"],
  ]),
  pack("food", "Food", "🍕", [
    ["🍕", "pizza"],
    ["🍔", "burger"],
    ["🍟", "fries"],
    ["🌮", "taco"],
    ["🍣", "sushi"],
    ["🍜", "ramen noodles"],
    ["🍦", "ice cream"],
    ["🍩", "donut"],
    ["🍪", "cookie"],
    ["🍫", "chocolate"],
    ["🍿", "popcorn"],
    ["☕", "coffee"],
    ["🍺", "beer"],
    ["🍷", "wine"],
    ["🧋", "bubble tea boba"],
    ["🍉", "watermelon"],
    ["🍓", "strawberry"],
    ["🥑", "avocado"],
    ["🌶️", "hot pepper spicy"],
    ["🥐", "croissant"],
  ]),
];

export const ALL_STICKERS: Sticker[] = STICKER_PACKS.flatMap((p) => p.stickers);

export function searchStickers(query: string): Sticker[] {
  const q = query.trim().toLowerCase();
  if (!q) return [];
  const terms = q.split(/\s+/);
  return ALL_STICKERS.filter((s) => {
    if (s.emoji === q) return true;
    const hay = s.label.toLowerCase();
    return terms.every((t) => hay.includes(t));
  });
}

/** One GIF as the picker and the API route both see it. */
export interface GifItem {
  id: string;
  title: string;
  /** Small, fast-loading version for the grid. */
  previewUrl: string;
  /** Full-size version that gets sent. */
  url: string;
  width: number;
  height: number;
  provider: "giphy" | "tenor" | "curated";
}

function giphy(id: string, title: string, width = 480, height = 270): GifItem {
  return {
    id,
    title,
    previewUrl: `https://media.giphy.com/media/${id}/200w.gif`,
    url: `https://media.giphy.com/media/${id}/giphy.gif`,
    width,
    height,
    provider: "curated",
  };
}

/**
 * The internet's greatest hits — reaction GIFs that show up in every
 * "most used GIFs of the year" list. Only used when no GIF provider key is
 * configured (or the provider is unreachable); the grid hides any entry that
 * fails to load, so a retired id degrades to "one tile fewer".
 */
export const FAMOUS_GIFS: GifItem[] = [
  giphy("g9582DNuQppxC", "Leonardo DiCaprio cheers"),
  giphy("OkJat1YNdoD3W", "Michael Scott — no, God, please no"),
  giphy("111ebonMs90YLu", "Thumbs up"),
  giphy("kEKcOWl8RMLde", "Homer backs into the bushes"),
  giphy("4pMX5rJ4PYAEM", "Mind blown"),
  giphy("JIX9t2j0ZTN9S", "Cat typing"),
  giphy("hEc4k5pN17GIQ", "Confused Travolta"),
  giphy("3o7abKhOpu0NwenH3O", "Michael Jackson popcorn"),
  giphy("13CoXDiaCcCoyk", "Deal with it"),
  giphy("26ufdipQqU2lhNA4g", "You get a car!"),
  giphy("3oz8xAFtqoOUUrsh7W", "Sipping tea"),
  giphy("l0MYt5jPR6QX5pnqM", "Blinking guy"),
  giphy("26tPplGWjN0xLybiU", "Yes!"),
  giphy("QMHoU66sBXqqLqYvGO", "Chef's kiss"),
  giphy("xT5LMHxhOfscxPfIfm", "Applause"),
  giphy("l3q2K5jinAlChoCLS", "Facepalm"),
  giphy("3o6Zt6KHxJTbXCnSvu", "Awkward"),
  giphy("5GoVLqeAOo6PK", "Dancing"),
  giphy("xT0xeJpnrWC4XWblEk", "Excited"),
  giphy("3ohzdIuqJoo8QdKlnW", "Excited clapping"),
  giphy("26BRBKqUiq586bRVm", "Shocked"),
  giphy("3oEjI6SIIHBdRxXI40", "Crying"),
  giphy("26FPJGjhefSJuaRhu", "Facepalm Picard"),
  giphy("l4pTfx2qLszoacZRS", "Laughing"),
  giphy("3o7btPCcdNniyf0ArS", "Thank you"),
  giphy("Ju7l5y9osyymQ", "Bye"),
  giphy("26gsjCZpPolPr3sBy", "Happy dance"),
  giphy("3o7aD2saalBwwftBIY", "Good job"),
  giphy("yoJC2GnSClbPOkV0eA", "Hello wave"),
  giphy("ZXKZWB13D6gFO", "Wow"),
];
