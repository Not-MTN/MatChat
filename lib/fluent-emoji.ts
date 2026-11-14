/** Self-hosted Microsoft Fluent Emoji 3D artwork, MIT licensed. */
const names: Record<string, string> = {
  "🔥": "fire",
  "🚀": "rocket",
  "🥳": "partying-face",
  "🤯": "exploding-head",
  "✨": "sparkles",
  "❤️‍🔥": "heart-on-fire",
  "🛸": "flying-saucer",
  "⚡": "high-voltage",
  "💀": "skull",
  "👀": "eyes",
  "💯": "hundred-points",
  "🫡": "saluting-face",
  "🫠": "melting-face",
  "🤩": "star-struck",
  "🪩": "mirror-ball",
  "😭": "loudly-crying-face",
  "🌟": "glowing-star",
  "👑": "crown",
  "💎": "gem-stone",
  "💖": "sparkling-heart",
  "👻": "ghost",
  "👽": "alien",
  "🤖": "robot",
  "🦄": "unicorn",
  "🪄": "magic-wand",
  "🏆": "trophy",
  "😎": "smiling-face-with-sunglasses",
  "😈": "smiling-face-with-horns",
  "🎶": "musical-notes",
  "🕺": "man-dancing",
  "🎯": "bullseye",
  "🥇": "1st-place-medal",
  "☕": "hot-beverage",
  "🌈": "rainbow",
  "💥": "collision",
  "🫶": "heart-hands",
  "🫰": "hand-with-index-finger-and-thumb-crossed",
  "🐱": "cat-face",
  "🦊": "fox",
  "🎆": "fireworks"
};

export function fluentEmojiUrl(emoji: string): string | null {
  const name = names[emoji];
  return name ? `/emoji/fluent/${name}.svg` : null;
}
