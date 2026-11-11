/** Pure lyric parsing and track matching, shared by the UI and lyric lookup. */
export type LyricWord = { text: string; startMs: number; endMs: number };
export type LyricLine = { startMs: number; words: LyricWord[]; text: string; rtl: boolean };
export type LyricsResult = { syncedLyrics: string | null; plainLyrics: string | null; instrumental: boolean };

export function cleanLyricTitle(title: string): string {
  return title
    .replace(/\.(mp3|m4a|flac|wav|ogg)$/i, "")
    .replace(/\s*[\[(](?:official\s+)?(?:music\s+video|video|audio|lyrics?|visuali[sz]er|hd|4k)[^\])]*[\])]/gi, "")
    .replace(/\s*[-|–—]\s*(?:official\s+)?(?:music\s+video|video|audio|lyrics?|visuali[sz]er).*$/i, "")
    .replace(/\s+/g, " ").trim();
}
export function lyricMatchKey(value: string): string {
  return value.normalize("NFKC").toLocaleLowerCase().replace(/[\p{P}\p{S}]+/gu, " ").replace(/\s+/g, " ").trim();
}
function time(raw: string): number | null {
  const match = /^(\d{1,3}):(\d{2})(?:[.:](\d{1,3}))?$/.exec(raw);
  if (!match || Number(match[2]) >= 60) return null;
  return (Number(match[1]) * 60 + Number(match[2])) * 1000 + Number((match[3] || "").padEnd(3, "0"));
}
/** Standard LRC and enhanced <mm:ss.xx> word timestamps, in milliseconds. */
export function parseLrc(input: string): LyricLine[] {
  const raw: { startMs: number; text: string; tagged: { text: string; startMs: number; endMs?: number }[] }[] = [];
  const offset = Number(/^\[offset:([+-]?\d+)\]/im.exec(input)?.[1] || 0);
  for (const source of input.split(/\r?\n/)) {
    const head = /^(?:\[\d{1,3}:\d{2}(?:[.:]\d{1,3})?\])+/u.exec(source.trim());
    if (!head) continue;
    const line = source.trim().slice(head[0].length);
    const markers = [...line.matchAll(/<(\d{1,3}:\d{2}(?:[.:]\d{1,3})?)>/g)];
    const text = line.replace(/<\d{1,3}:\d{2}(?:[.:]\d{1,3})?>/g, "").trim();
    if (!text) continue;
    for (const stamp of head[0].matchAll(/\[([^\]]+)\]/g)) {
      const parsed = time(stamp[1]);
      if (parsed === null) continue;
      const startMs = Math.max(0, parsed + offset);
      const tagged = markers.map((marker, index) => ({
        text: line.slice((marker.index ?? 0) + marker[0].length, markers[index + 1]?.index ?? line.length),
        startMs: Math.max(0, (time(marker[1]) ?? parsed) + offset),
        endMs: markers[index + 1] ? Math.max(0, (time(markers[index + 1][1]) ?? parsed) + offset) : undefined,
      })).filter((part) => part.text.trim());
      // Untimed prefix is part of the line; avoid dropping it.
      if (markers.length && (markers[0].index ?? 0) > 0 && line.slice(0, markers[0].index).trim()) {
        tagged.unshift({ text: line.slice(0, markers[0].index), startMs, endMs: tagged[0]?.startMs });
      }
      raw.push({ startMs, text, tagged });
    }
  }
  raw.sort((a, b) => a.startMs - b.startMs);
  return raw.map((line, index) => {
    const next = raw[index + 1]?.startMs ?? line.startMs + 6000;
    const window = Math.max(0, Math.min(next - line.startMs, 6000) * 0.88);
    let words: LyricWord[];
    if (line.tagged.length) {
      words = line.tagged.map((word, i) => ({ ...word, endMs: Math.max(word.startMs + 1, word.endMs ?? line.tagged[i + 1]?.startMs ?? Math.max(next, word.startMs + 1000)) }));
    } else {
      const pieces = line.text.match(/\S+\s*/gu) ?? [line.text];
      const weights = pieces.map((w) => Math.max(1, [...w.trim()].length) + (/[,.!?،؛؟:;]$/.test(w.trim()) ? 2 : 0));
      const total = weights.reduce((a, b) => a + b, 0);
      let elapsed = 0;
      words = pieces.map((text, i) => {
        const startMs = line.startMs + window * elapsed / total;
        elapsed += weights[i];
        return { text, startMs, endMs: Math.max(startMs + 1, line.startMs + window * elapsed / total) };
      });
    }
    return { startMs: line.startMs, text: line.text, words, rtl: /[\u0600-\u06ff\u0750-\u077f\u08a0-\u08ff\ufb50-\ufdff\ufe70-\ufeff]/u.test(line.text) };
  });
}
