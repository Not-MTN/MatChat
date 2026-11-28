/**
 * Browser side of file introspection: decode a staged audio file through an
 * OfflineAudioContext (mono, 22050 Hz, first ~120s for analysis) and hand the
 * PCM to the pure analyzer in `analyze.ts`, plus real amplitude peaks for the
 * scrubber and a cheap SHA-256 fingerprint so the server can refuse identical
 * re-uploads. Decoding failures (unusual codecs, corrupt bytes) return null —
 * introspection is a bonus, never a blocker.
 */
import { analyzeAudio, computeWaveformPeaks, type AudioAnalysis } from "./analyze";

export type AudioIntrospection = {
  analysis: AudioAnalysis;
  /** Whole-file amplitude peaks for the scrubber (normalized 0..1). */
  peaks: number[];
};

/** SHA-256 of the file's bytes as lowercase hex; null when unavailable. */
export async function sha256Hex(file: File): Promise<string | null> {
  try {
    const digest = await crypto.subtle.digest("SHA-256", await file.arrayBuffer());
    return Array.from(new Uint8Array(digest)).map((b) => b.toString(16).padStart(2, "0")).join("");
  } catch {
    return null;
  }
}

export async function analyzeAudioFile(file: File, maxSeconds = 120): Promise<AudioIntrospection | null> {
  try {
    const bytes = await file.arrayBuffer();
    const oac = new OfflineAudioContext(1, 22050 * maxSeconds, 22050);
    // decodeAudioData resamples to the context rate, so the analyzer's 22050
    // assumption holds regardless of the file's native rate.
    const decoded = await oac.decodeAudioData(bytes);
    const channel = decoded.getChannelData(0);
    const n = Math.min(channel.length, 22050 * maxSeconds);
    const samples = n === channel.length ? channel : channel.slice(0, n);
    const analysis = analyzeAudio(samples, 22050);
    // Peaks describe the whole file, so the scrubber stays honest past the
    // 120s analysis window.
    const peaks = computeWaveformPeaks(channel);
    return { analysis, peaks };
  } catch {
    return null;
  }
}
