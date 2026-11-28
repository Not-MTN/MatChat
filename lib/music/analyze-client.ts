/**
 * Browser side of file introspection: decode a staged audio file through an
 * OfflineAudioContext (mono, 22050 Hz, first ~120s) and hand the PCM to the
 * pure analyzer in `analyze.ts`, plus a cheap SHA-256 fingerprint so the
 * server can refuse identical re-uploads. Decoding failures (unusual codecs,
 * corrupt bytes) return null — analysis is a bonus, never a blocker.
 */
import { analyzeAudio, type AudioAnalysis } from "./analyze";

/** SHA-256 of the file's bytes as lowercase hex; null when unavailable. */
export async function sha256Hex(file: File): Promise<string | null> {
  try {
    const digest = await crypto.subtle.digest("SHA-256", await file.arrayBuffer());
    return Array.from(new Uint8Array(digest)).map((b) => b.toString(16).padStart(2, "0")).join("");
  } catch {
    return null;
  }
}

export async function analyzeAudioFile(file: File, maxSeconds = 120): Promise<AudioAnalysis | null> {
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
    return analysis.bpm > 0 || analysis.musicalKey ? analysis : null;
  } catch {
    return null;
  }
}
