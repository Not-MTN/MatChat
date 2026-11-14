"use client";

/**
 * On-device message translation (7.14).
 *
 * ── WHY THE BROWSER AND NOT AN API ────────────────────────────────────────
 * The audience is bilingual English/Persian, and the single most useful thing a
 * chat can do for them is turn a message they cannot read into one they can.
 * Every hosted translation API costs money per character, and — decisively —
 * every one of them means shipping the message body to a third party. This app
 * has secret chats, sealed bodies and a documented rule that moderators cannot
 * read content; a translate button that quietly posts the plaintext to a cloud
 * service would undo all of it. The browser's built-in `Translator` API runs the
 * model ON THE DEVICE and never makes a network request with the text, so the
 * privacy story survives the feature.
 *
 * ── WHY IT CAN SAY NO ─────────────────────────────────────────────────────
 * Support is real but narrow (Chromium shipped it; Safari and Firefox have
 * not). This module therefore reports a small state machine instead of
 * pretending: `unsupported` is a normal answer, and the UI says so once rather
 * than offering a button that does nothing.
 */

export type TranslateSupport = "available" | "downloadable" | "downloading" | "unsupported";

type TranslatorLike = { translate(text: string): Promise<string> };
type TranslatorStatic = {
  availability(options: { sourceLanguage: string; targetLanguage: string }): Promise<string>;
  create(options: {
    sourceLanguage: string;
    targetLanguage: string;
    monitor?: (m: EventTarget) => void;
  }): Promise<TranslatorLike>;
};
type DetectorStatic = {
  create(options?: { monitor?: (m: EventTarget) => void }): Promise<{
    detect(text: string): Promise<{ detectedLanguage: string; confidence: number }[]>;
  }>;
};

function translatorApi(): TranslatorStatic | null {
  const api = (globalThis as { Translator?: TranslatorStatic }).Translator;
  return api && typeof api.create === "function" ? api : null;
}

/** True when this browser can translate at all. Cheap, synchronous. */
export function onDeviceTranslationSupported(): boolean {
  return translatorApi() !== null;
}

/** What the browser says about one language pair, without downloading anything. */
export async function translationSupport(source: string, target: string): Promise<TranslateSupport> {
  const api = translatorApi();
  if (!api || source === target) return "unsupported";
  try {
    const state = await api.availability({ sourceLanguage: source, targetLanguage: target });
    if (state === "available" || state === "readily") return "available";
    if (state === "downloadable" || state === "after-download") return "downloadable";
    if (state === "downloading") return "downloading";
    return "unsupported";
  } catch {
    return "unsupported";
  }
}

/** One cached translator per language pair — creating one downloads a model. */
const translators = new Map<string, Promise<TranslatorLike>>();

function translatorFor(source: string, target: string): Promise<TranslatorLike> {
  const key = `${source}→${target}`;
  const existing = translators.get(key);
  if (existing) return existing;
  const api = translatorApi();
  if (!api) return Promise.reject(new Error("unsupported"));
  const created = api.create({ sourceLanguage: source, targetLanguage: target });
  translators.set(key, created);
  // A failed creation must not be cached, or a transient download error would
  // disable the button until reload.
  created.catch(() => translators.delete(key));
  return created;
}

/**
 * Which language a message is in, as far as we can tell.
 *
 * The detector is optional, so this falls back to "the other one of the pair we
 * support": an English reader looking at a message is overwhelmingly looking at
 * Persian and vice versa. That is a guess, but it is a guess about a two-language
 * product and it is corrected by the translator itself refusing the wrong pair.
 */
export async function guessLanguage(text: string, fallback: string): Promise<string> {
  const detectorApi = (globalThis as { LanguageDetector?: DetectorStatic }).LanguageDetector;
  if (!detectorApi) return fallback;
  try {
    const detector = await detectorApi.create();
    const [best] = await detector.detect(text.slice(0, 400));
    if (best && best.confidence > 0.5) return best.detectedLanguage.split("-")[0]!;
  } catch {
    /* a detector that cannot answer is the same as no detector */
  }
  return fallback;
}

export type TranslationResult =
  | { ok: true; text: string; from: string; to: string }
  | { ok: false; reason: "unsupported" | "failed" | "empty" };

/** Translate one message into `target`. Never leaves the device. */
export async function translateMessage(
  text: string,
  target: "en" | "fa"
): Promise<TranslationResult> {
  const body = text.trim();
  if (!body) return { ok: false, reason: "empty" };
  if (!translatorApi()) return { ok: false, reason: "unsupported" };
  const from = await guessLanguage(body, target === "fa" ? "en" : "fa");
  if (from === target) return { ok: true, text: body, from, to: target };
  try {
    const translator = await translatorFor(from, target);
    const translated = await translator.translate(body);
    return { ok: true, text: translated, from, to: target };
  } catch {
    return { ok: false, reason: "failed" };
  }
}
