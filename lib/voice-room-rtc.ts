"use client";

import { useSyncExternalStore } from "react";
import type { VoiceParticipantSummary, VoiceSignalEnvelope } from "@/lib/voice-rooms";
import { setVoiceDuckingGain } from "@/lib/audio-dsp";

/**
 * Zero-cost ($0) Browser-to-Browser WebRTC Audio & Screen-Share Mesh (Voice Lounge 2.0):
 * - Direct P2P audio + `getDisplayMedia` screen/tab sharing via free public STUN servers.
 * - Procedural Web Audio Soundboard (6 zero-asset studio sound pads) + Floating Spatial Reactions.
 * - DJ Mode with automatic voice-activated music ducking (`setVoiceDuckingGain`).
 * - Push-to-Talk (`Space` hold) + Web Audio Studio Compressor / High-pass Noise Gate.
 */

export type PeerLinkStatus = "connecting" | "connected" | "nat_blocked";

export type SoundboardPadId =
  | "airhorn"
  | "rimshot"
  | "tada"
  | "laser"
  | "applause"
  | "chime";

export const SOUNDBOARD_PADS: readonly {
  id: SoundboardPadId;
  emoji: string;
  label: string;
}[] = [
  { id: "airhorn", emoji: "📢", label: "Hype Horn" },
  { id: "rimshot", emoji: "🥁", label: "Ba-Dum Tss" },
  { id: "tada", emoji: "🎉", label: "Victory" },
  { id: "laser", emoji: "⚡", label: "Pew Laser" },
  { id: "applause", emoji: "👏", label: "Clap" },
  { id: "chime", emoji: "✨", label: "Sparkle" },
];

export type VoiceReactionBurst = {
  id: string;
  senderId: string;
  emoji: string;
  createdAt: number;
};

export type IncomingCallAlert = {
  chatId: string;
  callerId: string;
  callerName: string;
  callerImage: string | null;
  withVideo: boolean;
  receivedAt: number;
  signalId?: number;
};

/**
 * What a call leaves behind once it is over.
 *
 * Hanging up used to empty the state and draw nothing: the panel snapped back
 * to its "Voice Call" button and the only evidence the call had happened was
 * that some minutes were gone. A call ends with a fact worth one line — how
 * long, with how many people, and roughly how it went.
 */
export type CallSummary = {
  chatId: string;
  /** Wall-clock time in the room, not time spent trying to get in. */
  durationMs: number;
  endedAt: number;
  reason: "left" | "connection-failed";
  /** People who were in the room besides you. */
  others: number;
  /** Peers whose connection never established, by the end. */
  unreachable: number;
  screenShared: boolean;
};

export type VoiceRoomClientState = {
  activeChatId: string | null;
  /** The last call in this session, until dismissed or a new one starts. */
  lastCall: CallSummary | null;
  status: "idle" | "joining" | "connected" | "error";
  error: string | null;
  muted: boolean;
  deafened: boolean;
  cameraEnabled: boolean;
  cameraFacing: "user" | "environment";
  screenSharing: boolean;
  djMode: boolean;
  pushToTalk: boolean;
  pttHolding: boolean;
  noiseGate: boolean;
  connectedAt: number | null;
  participants: VoiceParticipantSummary[];
  peerStatuses: Record<string, PeerLinkStatus>;
  speakingIds: string[];
  cameraUserIds: string[];
  reactions: VoiceReactionBurst[];
  activeScreenUserId: string | null;
  incomingCall: IncomingCallAlert | null;
  outgoingCall: { chatId: string; peerId: string; startedAt: number } | null;
};

const EMPTY_VOICE_STATE: VoiceRoomClientState = {
  activeChatId: null,
  lastCall: null,
  status: "idle",
  error: null,
  muted: false,
  deafened: false,
  cameraEnabled: false,
  cameraFacing: "user",
  screenSharing: false,
  djMode: false,
  pushToTalk: false,
  pttHolding: false,
  noiseGate: true,
  connectedAt: null,
  participants: [],
  peerStatuses: {},
  speakingIds: [],
  cameraUserIds: [],
  reactions: [],
  activeScreenUserId: null,
  incomingCall: null,
  outgoingCall: null,
};

let state: VoiceRoomClientState = { ...EMPTY_VOICE_STATE };
const listeners = new Set<() => void>();

function emit() {
  state = {
    ...state,
    participants: [...state.participants],
    peerStatuses: { ...state.peerStatuses },
    speakingIds: [...state.speakingIds],
    cameraUserIds: [...state.cameraUserIds],
    reactions: [...state.reactions],
  };
  for (const cb of listeners) cb();
}

type PeerEntry = {
  pc: RTCPeerConnection;
  audioEl: HTMLAudioElement;
  negotiationTimeout: ReturnType<typeof setTimeout> | null;
  pendingCandidates: RTCIceCandidateInit[];
  remoteDescSet: boolean;
  analyser?: AnalyserNode;
  cameraSenders: RTCRtpSender[];
  screenSenders: RTCRtpSender[];
};

let selfUserId: string | null = null;
let rawMicStream: MediaStream | null = null;
let localStream: MediaStream | null = null;
let localCameraStream: MediaStream | null = null;
let localScreenStream: MediaStream | null = null;
const remoteCameraStreams = new Map<string, MediaStream>();
const remoteCameraStreamIds = new Map<string, string>();
const remoteScreenStreams = new Map<string, MediaStream>();
let iceServers: RTCIceServer[] = [
  { urls: ["stun:stun.l.google.com:19302", "stun:stun.cloudflare.com:3478"] },
];
const peers = new Map<string, PeerEntry>();
let voiceOutputDeviceId = "";
type OutputAudio = HTMLAudioElement & { setSinkId?: (id: string) => Promise<void> };
/** Applies only to call peer audio. Browser support and device permission vary. */
export async function setVoiceOutputDevice(id: string): Promise<void> {
  if (typeof HTMLMediaElement === "undefined" || !("setSinkId" in HTMLMediaElement.prototype)) throw new Error("Speaker selection is not supported by this browser.");
  const previous = voiceOutputDeviceId;
  const entries = [...peers.values()];
  try {
    await Promise.all(entries.map((entry) => (entry.audioEl as OutputAudio).setSinkId!(id)));
    voiceOutputDeviceId = id;
  } catch (err) {
    await Promise.allSettled(entries.map((entry) => (entry.audioEl as OutputAudio).setSinkId!(previous)));
    throw err;
  }
}
let signalCursor = 0;
let heartbeatTimer: ReturnType<typeof setInterval> | null = null;
let fastSignalTimer: ReturnType<typeof setInterval> | null = null;
let vadTimer: ReturnType<typeof setInterval> | null = null;
let vadAudioCtx: AudioContext | null = null;
let localAnalyser: AnalyserNode | null = null;
let pollingInFlight = false;
let callInboxInFlight = false;
let callInboxUser: string | null = null;
const seenCallSignals = new Set<number>();
let outgoingTimer: ReturnType<typeof setTimeout> | null = null;
let outgoingPoll: ReturnType<typeof setInterval> | null = null;

function stopOutgoingTimers() {
  if (outgoingTimer) clearTimeout(outgoingTimer);
  if (outgoingPoll) clearInterval(outgoingPoll);
  outgoingTimer = null;
  outgoingPoll = null;
}
let duckRestoreTimer: ReturnType<typeof setTimeout> | null = null;

export function getVoiceScreenStream(userId: string | null): MediaStream | null {
  if (!userId) return null;
  if (userId === selfUserId) return localScreenStream;
  return remoteScreenStreams.get(userId) ?? null;
}

export function getVoiceCameraStream(userId: string | null): MediaStream | null {
  if (!userId) return null;
  if (userId === selfUserId) return localCameraStream;
  return remoteCameraStreams.get(userId) ?? null;
}

function rebuildCameraUserIds() {
  const ids = new Set<string>();
  if (state.cameraEnabled && selfUserId && localCameraStream) ids.add(selfUserId);
  for (const uid of remoteCameraStreams.keys()) ids.add(uid);
  state.cameraUserIds = [...ids];
}

function getOrCreateAudioCtx(): AudioContext | null {
  if (typeof window === "undefined") return null;
  try {
    const Ctor =
      window.AudioContext ||
      (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
    if (!Ctor) return null;
    if (!vadAudioCtx) vadAudioCtx = new Ctor();
    if (vadAudioCtx.state === "suspended") {
      void vadAudioCtx.resume().catch(() => {});
    }
    return vadAudioCtx;
  } catch {
    return null;
  }
}

/**
 * Synthesize zero-cost Web Audio soundboard effects locally & for peers.
 */
export function playProceduralSoundPad(padId: SoundboardPadId): void {
  if (state.deafened) return;
  const ctx = getOrCreateAudioCtx();
  if (!ctx) return;
  const now = ctx.currentTime;

  try {
    if (padId === "airhorn") {
      [392, 466.16, 587.33].forEach((freq) => {
        const osc = ctx.createOscillator();
        const g = ctx.createGain();
        osc.type = "sawtooth";
        osc.frequency.setValueAtTime(freq * 0.96, now);
        osc.frequency.exponentialRampToValueAtTime(freq, now + 0.05);
        g.gain.setValueAtTime(0.09, now);
        g.gain.exponentialRampToValueAtTime(0.001, now + 0.55);
        osc.connect(g).connect(ctx.destination);
        osc.start(now);
        osc.stop(now + 0.56);
      });
    } else if (padId === "rimshot") {
      [0, 0.14].forEach((offset, idx) => {
        const osc = ctx.createOscillator();
        const g = ctx.createGain();
        osc.type = "triangle";
        osc.frequency.setValueAtTime(idx === 0 ? 150 : 195, now + offset);
        osc.frequency.exponentialRampToValueAtTime(55, now + offset + 0.11);
        g.gain.setValueAtTime(0.28, now + offset);
        g.gain.exponentialRampToValueAtTime(0.001, now + offset + 0.12);
        osc.connect(g).connect(ctx.destination);
        osc.start(now + offset);
        osc.stop(now + offset + 0.13);
      });
      // Cymbal hiss
      const buf = ctx.createBuffer(1, Math.floor(ctx.sampleRate * 0.35), ctx.sampleRate);
      const d = buf.getChannelData(0);
      for (let i = 0; i < d.length; i++) d[i] = (Math.random() * 2 - 1) * Math.pow(1 - i / d.length, 2);
      const src = ctx.createBufferSource();
      src.buffer = buf;
      const hp = ctx.createBiquadFilter();
      hp.type = "highpass";
      hp.frequency.value = 5000;
      const g = ctx.createGain();
      g.gain.value = 0.18;
      src.connect(hp).connect(g).connect(ctx.destination);
      src.start(now + 0.28);
    } else if (padId === "tada") {
      [523.25, 659.25, 783.99, 1046.5].forEach((freq, i) => {
        const osc = ctx.createOscillator();
        const g = ctx.createGain();
        osc.type = "triangle";
        osc.frequency.setValueAtTime(freq, now + i * 0.07);
        g.gain.setValueAtTime(0.14, now + i * 0.07);
        g.gain.exponentialRampToValueAtTime(0.001, now + i * 0.07 + 0.45);
        osc.connect(g).connect(ctx.destination);
        osc.start(now + i * 0.07);
        osc.stop(now + i * 0.07 + 0.46);
      });
    } else if (padId === "laser") {
      const osc = ctx.createOscillator();
      const g = ctx.createGain();
      osc.type = "sawtooth";
      osc.frequency.setValueAtTime(1350, now);
      osc.frequency.exponentialRampToValueAtTime(110, now + 0.26);
      g.gain.setValueAtTime(0.18, now);
      g.gain.exponentialRampToValueAtTime(0.001, now + 0.27);
      osc.connect(g).connect(ctx.destination);
      osc.start(now);
      osc.stop(now + 0.28);
    } else if (padId === "applause") {
      for (let b = 0; b < 5; b++) {
        const start = now + b * 0.07;
        const buf = ctx.createBuffer(1, Math.floor(ctx.sampleRate * 0.09), ctx.sampleRate);
        const d = buf.getChannelData(0);
        for (let i = 0; i < d.length; i++) d[i] = (Math.random() * 2 - 1) * (1 - i / d.length);
        const src = ctx.createBufferSource();
        src.buffer = buf;
        const bp = ctx.createBiquadFilter();
        bp.type = "bandpass";
        bp.frequency.value = 1200 + b * 140;
        const g = ctx.createGain();
        g.gain.value = 0.22;
        src.connect(bp).connect(g).connect(ctx.destination);
        src.start(start);
      }
    } else {
      [880, 1174.66, 1567.98].forEach((freq, i) => {
        const osc = ctx.createOscillator();
        const g = ctx.createGain();
        osc.type = "sine";
        osc.frequency.setValueAtTime(freq, now + i * 0.05);
        g.gain.setValueAtTime(0.14, now + i * 0.05);
        g.gain.exponentialRampToValueAtTime(0.001, now + i * 0.05 + 0.4);
        osc.connect(g).connect(ctx.destination);
        osc.start(now + i * 0.05);
        osc.stop(now + i * 0.05 + 0.42);
      });
    }
  } catch {}
}

function buildProcessedMicStream(raw: MediaStream, useGate: boolean): MediaStream {
  if (!useGate) return raw;
  const ctx = getOrCreateAudioCtx();
  if (!ctx || typeof ctx.createMediaStreamDestination !== "function") return raw;
  try {
    const src = ctx.createMediaStreamSource(raw);
    const highpass = ctx.createBiquadFilter();
    highpass.type = "highpass";
    highpass.frequency.value = 85;

    const compressor = ctx.createDynamicsCompressor();
    compressor.threshold.value = -28;
    compressor.knee.value = 22;
    compressor.ratio.value = 4;
    compressor.attack.value = 0.005;
    compressor.release.value = 0.18;

    const dest = ctx.createMediaStreamDestination();
    src.connect(highpass);
    highpass.connect(compressor);
    compressor.connect(dest);
    return dest.stream;
  } catch {
    return raw;
  }
}

function setupAnalyser(stream: MediaStream): AnalyserNode | undefined {
  const ctx = getOrCreateAudioCtx();
  if (!ctx) return undefined;
  try {
    const src = ctx.createMediaStreamSource(stream);
    const analyser = ctx.createAnalyser();
    analyser.fftSize = 256;
    src.connect(analyser);
    return analyser;
  } catch {
    return undefined;
  }
}

function isSpeakingFromAnalyser(analyser: AnalyserNode | undefined): boolean {
  if (!analyser) return false;
  const buf = new Uint8Array(analyser.frequencyBinCount);
  analyser.getByteFrequencyData(buf);
  let sum = 0;
  const bins = Math.min(36, buf.length);
  for (let i = 2; i < bins; i++) sum += buf[i] ?? 0;
  const avg = sum / Math.max(1, bins - 2);
  return avg > (state.noiseGate ? 21 : 17);
}

function applyLocalTrackMuteState() {
  const shouldTransmit =
    !state.muted &&
    !state.deafened &&
    (!state.pushToTalk || state.pttHolding);
  if (localStream) {
    for (const t of localStream.getAudioTracks()) {
      t.enabled = shouldTransmit;
    }
  }
  if (rawMicStream) {
    for (const t of rawMicStream.getAudioTracks()) {
      t.enabled = shouldTransmit;
    }
  }
}

function syncVoiceParticipantFlags() {
  if (!state.activeChatId || state.status !== "connected") return;
  void fetch(`/api/groups/${encodeURIComponent(state.activeChatId)}/voice`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      muted: state.muted || (state.pushToTalk && !state.pttHolding),
      deafened: state.deafened,
      screenSharing: state.screenSharing,
      djMode: state.djMode,
    }),
  }).catch(() => {});
}

function updateFastSignalPolling() {
  const anyNegotiating = [...peers.keys()].some(
    (uid) => state.peerStatuses[uid] === "connecting"
  );
  if (anyNegotiating && !fastSignalTimer && state.activeChatId) {
    fastSignalTimer = setInterval(() => {
      void pumpSignals();
    }, 950);
  } else if (!anyNegotiating && fastSignalTimer) {
    clearInterval(fastSignalTimer);
    fastSignalTimer = null;
  }
}

async function postSignal(
  chatId: string,
  recipientId: string | undefined,
  kind:
    | "offer"
    | "answer"
    | "ice"
    | "soundboard"
    | "reaction"
    | "ring"
    | "decline"
    | "camera",
  payload: Record<string, unknown>
): Promise<boolean> {
  try {
    const response = await fetch(`/api/groups/${encodeURIComponent(chatId)}/voice/signals`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        ...(recipientId ? { recipientId } : {}),
        kind,
        payload,
      }),
    });
    return response.ok;
  } catch { return false; }
}

/** Call from a user gesture so browsers can allow later incoming audio. */
export function unlockCallAudio(): void {
  getOrCreateAudioCtx();
}

export function playIncomingRingtone(): void {
  if (state.deafened) return;
  const ctx = getOrCreateAudioCtx();
  if (!ctx) return;
  const now = ctx.currentTime;
  try {
    [587.33, 880, 1174.66].forEach((freq, i) => {
      const osc = ctx.createOscillator();
      const g = ctx.createGain();
      osc.type = "sine";
      osc.frequency.setValueAtTime(freq, now + i * 0.11);
      g.gain.setValueAtTime(0.09, now + i * 0.11);
      g.gain.exponentialRampToValueAtTime(0.001, now + i * 0.11 + 0.55);
      osc.connect(g).connect(ctx.destination);
      osc.start(now + i * 0.11);
      osc.stop(now + i * 0.11 + 0.57);
    });
  } catch {}
}

/** Ringback only means the request was sent, not that the other device rang. */
export function playOutgoingRingback(): void {
  const ctx = getOrCreateAudioCtx();
  if (!ctx) return;
  try {
    const now = ctx.currentTime;
    const osc = ctx.createOscillator();
    const gain = ctx.createGain();
    osc.type = "sine";
    osc.frequency.setValueAtTime(440, now);
    gain.gain.setValueAtTime(0.035, now);
    gain.gain.exponentialRampToValueAtTime(0.001, now + 0.8);
    osc.connect(gain).connect(ctx.destination);
    osc.start(now);
    osc.stop(now + 0.81);
  } catch { /* Audio may be unavailable or blocked by the browser. */ }
}

function destroyPeer(remoteUserId: string) {
  const entry = peers.get(remoteUserId);
  if (!entry) return;
  if (entry.negotiationTimeout) clearTimeout(entry.negotiationTimeout);
  try {
    entry.pc.onicecandidate = null;
    entry.pc.ontrack = null;
    entry.pc.onconnectionstatechange = null;
    entry.pc.oniceconnectionstatechange = null;
    entry.pc.close();
  } catch {}
  try {
    entry.audioEl.pause();
    entry.audioEl.srcObject = null;
  } catch {}
  peers.delete(remoteUserId);
  remoteCameraStreams.delete(remoteUserId);
  remoteCameraStreamIds.delete(remoteUserId);
  remoteScreenStreams.delete(remoteUserId);
  rebuildCameraUserIds();
  if (state.activeScreenUserId === remoteUserId) {
    state.activeScreenUserId = state.screenSharing ? selfUserId : null;
  }
  delete state.peerStatuses[remoteUserId];
  updateFastSignalPolling();
}

function ensurePeerConnection(
  chatId: string,
  remoteUserId: string,
  initiateOffer: boolean
): PeerEntry {
  const existing = peers.get(remoteUserId);
  if (existing) return existing;

  const pc = new RTCPeerConnection({ iceServers });
  const audioEl = new Audio();
  audioEl.autoplay = true;
  audioEl.setAttribute("playsinline", "true");
  audioEl.muted = state.deafened;
  if (voiceOutputDeviceId && (audioEl as OutputAudio).setSinkId) {
    void (audioEl as OutputAudio).setSinkId!(voiceOutputDeviceId).catch(() => {
      state.error = "Could not use the selected speaker. Check browser permissions."; emit();
    });
  }

  const entry: PeerEntry = {
    pc,
    audioEl,
    negotiationTimeout: setTimeout(() => {
      if (state.peerStatuses[remoteUserId] === "connecting") {
        state.peerStatuses[remoteUserId] = "nat_blocked";
        updateFastSignalPolling();
        emit();
      }
    }, 15_000),
    pendingCandidates: [],
    remoteDescSet: false,
    cameraSenders: [],
    screenSenders: [],
  };

  if (localStream) {
    for (const track of localStream.getAudioTracks()) {
      pc.addTrack(track, localStream);
    }
  }
  if (localCameraStream) {
    for (const track of localCameraStream.getVideoTracks()) {
      entry.cameraSenders.push(pc.addTrack(track, localCameraStream));
    }
  }
  if (localScreenStream) {
    for (const track of localScreenStream.getTracks()) {
      entry.screenSenders.push(pc.addTrack(track, localScreenStream));
    }
  }

  pc.onicecandidate = (ev) => {
    if (ev.candidate && state.activeChatId === chatId) {
      void postSignal(chatId, remoteUserId, "ice", {
        candidate: ev.candidate.toJSON(),
      });
    }
  };

  pc.ontrack = (ev) => {
    const stream = ev.streams[0];
    if (!stream) return;
    if (ev.track.kind === "video") {
      const peerInfo = state.participants.find((p) => p.userId === remoteUserId);
      const knownCamStreamId = remoteCameraStreamIds.get(remoteUserId);
      const isCamera =
        (knownCamStreamId && stream.id === knownCamStreamId) ||
        !peerInfo?.screenSharing;
      if (isCamera) {
        remoteCameraStreams.set(remoteUserId, stream);
        rebuildCameraUserIds();
        ev.track.onended = () => {
          if (remoteCameraStreams.get(remoteUserId)?.id === stream.id) {
            remoteCameraStreams.delete(remoteUserId);
            rebuildCameraUserIds();
            emit();
          }
        };
        emit();
        return;
      }
      remoteScreenStreams.set(remoteUserId, stream);
      state.activeScreenUserId = remoteUserId;
      ev.track.onended = () => {
        remoteScreenStreams.delete(remoteUserId);
        if (state.activeScreenUserId === remoteUserId) {
          state.activeScreenUserId = state.screenSharing ? selfUserId : null;
        }
        emit();
      };
      emit();
      return;
    }
    audioEl.srcObject = stream;
    audioEl.muted = state.deafened;
    void audioEl.play().catch(() => {});
    entry.analyser = setupAnalyser(stream);
  };

  const handleStateUpdate = () => {
    const cs = pc.connectionState;
    const ics = pc.iceConnectionState;
    if (cs === "connected" || ics === "connected" || ics === "completed") {
      if (entry.negotiationTimeout) {
        clearTimeout(entry.negotiationTimeout);
        entry.negotiationTimeout = null;
      }
      state.peerStatuses[remoteUserId] = "connected";
      updateFastSignalPolling();
      emit();
    } else if (cs === "failed" || ics === "failed") {
      if (entry.negotiationTimeout) {
        clearTimeout(entry.negotiationTimeout);
        entry.negotiationTimeout = null;
      }
      state.peerStatuses[remoteUserId] = "nat_blocked";
      updateFastSignalPolling();
      emit();
    }
  };

  pc.onconnectionstatechange = handleStateUpdate;
  pc.oniceconnectionstatechange = handleStateUpdate;

  state.peerStatuses[remoteUserId] = "connecting";
  peers.set(remoteUserId, entry);
  updateFastSignalPolling();
  emit();

  if (initiateOffer) {
    void (async () => {
      try {
        const offer = await pc.createOffer({
          offerToReceiveAudio: true,
          offerToReceiveVideo: true,
        });
        await pc.setLocalDescription(offer);
        await postSignal(chatId, remoteUserId, "offer", {
          sdp: pc.localDescription?.toJSON() ?? offer,
        });
      } catch {}
    })();
  }

  return entry;
}

function pushReactionBurst(senderId: string, emoji: string) {
  const burst: VoiceReactionBurst = {
    id: `${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
    senderId,
    emoji,
    createdAt: Date.now(),
  };
  state.reactions = [...state.reactions.slice(-14), burst];
  emit();
  setTimeout(() => {
    state.reactions = state.reactions.filter((r) => r.id !== burst.id);
    emit();
  }, 3600);
}

async function handleIncomingSignal(chatId: string, sig: VoiceSignalEnvelope) {
  if (state.activeChatId !== chatId) return;

  if (sig.kind === "decline") {
    state.outgoingCall = null;
    stopOutgoingTimers();
    state.error = "Call declined";
    emit();
    if (state.participants.length <= 1) {
      setTimeout(() => {
        if (state.activeChatId === chatId && state.participants.length <= 1) {
          void leaveGroupVoiceRoom();
        }
      }, 1600);
    }
    return;
  }

  if (sig.kind === "camera") {
    const enabled = Boolean(sig.payload.enabled);
    const streamId = typeof sig.payload.streamId === "string" ? sig.payload.streamId : "";
    if (enabled && streamId) {
      remoteCameraStreamIds.set(sig.senderId, streamId);
    } else if (!enabled) {
      remoteCameraStreamIds.delete(sig.senderId);
      remoteCameraStreams.delete(sig.senderId);
      rebuildCameraUserIds();
      emit();
    }
    return;
  }

  if (sig.kind === "soundboard") {
    const padId = sig.payload.padId as SoundboardPadId | undefined;
    if (padId && SOUNDBOARD_PADS.some((p) => p.id === padId)) {
      playProceduralSoundPad(padId);
      const pad = SOUNDBOARD_PADS.find((p) => p.id === padId);
      if (pad) pushReactionBurst(sig.senderId, pad.emoji);
    }
    return;
  }

  if (sig.kind === "reaction") {
    const emoji = typeof sig.payload.emoji === "string" ? sig.payload.emoji.slice(0, 8) : "🔥";
    pushReactionBurst(sig.senderId, emoji);
    return;
  }

  if (sig.kind === "offer") {
    const sdp = sig.payload.sdp as RTCSessionDescriptionInit | undefined;
    if (!sdp) return;
    let entry = peers.get(sig.senderId);
    if (!entry || entry.pc.signalingState !== "stable") {
      if (entry) destroyPeer(sig.senderId);
      entry = ensurePeerConnection(chatId, sig.senderId, false);
    }
    try {
      await entry.pc.setRemoteDescription(new RTCSessionDescription(sdp));
      entry.remoteDescSet = true;
      for (const cand of entry.pendingCandidates.splice(0)) {
        await entry.pc.addIceCandidate(new RTCIceCandidate(cand)).catch(() => {});
      }
      const answer = await entry.pc.createAnswer();
      await entry.pc.setLocalDescription(answer);
      await postSignal(chatId, sig.senderId, "answer", {
        sdp: entry.pc.localDescription?.toJSON() ?? answer,
      });
    } catch {}
  } else if (sig.kind === "answer") {
    const entry = peers.get(sig.senderId);
    const sdp = sig.payload.sdp as RTCSessionDescriptionInit | undefined;
    if (!entry || !sdp) return;
    try {
      if (entry.pc.signalingState === "have-local-offer") {
        await entry.pc.setRemoteDescription(new RTCSessionDescription(sdp));
        entry.remoteDescSet = true;
        for (const cand of entry.pendingCandidates.splice(0)) {
          await entry.pc.addIceCandidate(new RTCIceCandidate(cand)).catch(() => {});
        }
      }
    } catch {}
  } else if (sig.kind === "ice") {
    const cand = sig.payload.candidate as RTCIceCandidateInit | undefined;
    if (!cand) return;
    const entry = peers.get(sig.senderId);
    if (!entry) return;
    if (entry.remoteDescSet) {
      await entry.pc.addIceCandidate(new RTCIceCandidate(cand)).catch(() => {});
    } else {
      entry.pendingCandidates.push(cand);
    }
  }
}

function reconcileMeshPeers(chatId: string, participants: VoiceParticipantSummary[]) {
  if (!selfUserId || state.activeChatId !== chatId) return;
  if (state.outgoingCall && participants.some((p) => p.userId === state.outgoingCall?.peerId)) {
    state.outgoingCall = null;
    stopOutgoingTimers();
  }
  const activeIds = new Set(participants.map((p) => p.userId));

  for (const existingId of [...peers.keys()]) {
    if (!activeIds.has(existingId)) {
      destroyPeer(existingId);
    }
  }

  for (const p of participants) {
    if (p.userId === selfUserId) continue;
    if (!p.screenSharing && remoteScreenStreams.has(p.userId)) {
      remoteScreenStreams.delete(p.userId);
      if (state.activeScreenUserId === p.userId) {
        state.activeScreenUserId = state.screenSharing ? selfUserId : null;
      }
    }
    if (!peers.has(p.userId)) {
      const shouldInitiate = selfUserId < p.userId;
      ensurePeerConnection(chatId, p.userId, shouldInitiate);
    }
  }
}

export async function pumpSignals(): Promise<void> {
  const chatId = state.activeChatId;
  if (!chatId || state.status !== "connected" || pollingInFlight) return;
  pollingInFlight = true;
  try {
    const res = await fetch(
      `/api/groups/${encodeURIComponent(chatId)}/voice/signals?after=${signalCursor}`,
      { cache: "no-store" }
    );
    if (!res.ok) return;
    const data = (await res.json()) as {
      signals?: VoiceSignalEnvelope[];
      cursor?: number;
    };
    if (typeof data.cursor === "number" && data.cursor > signalCursor) {
      signalCursor = data.cursor;
    }
    for (const sig of data.signals ?? []) {
      await handleIncomingSignal(chatId, sig);
    }
  } catch {
  } finally {
    pollingInFlight = false;
  }
}

export async function refreshActiveVoiceRoster(): Promise<void> {
  const chatId = state.activeChatId;
  if (!chatId || state.status !== "connected") return;
  try {
    const res = await fetch(`/api/groups/${encodeURIComponent(chatId)}/voice`, {
      cache: "no-store",
    });
    if (!res.ok) return;
    const data = (await res.json()) as {
      participants?: VoiceParticipantSummary[];
    };
    if (Array.isArray(data.participants)) {
      state.participants = data.participants;
      reconcileMeshPeers(chatId, data.participants);
      emit();
    }
    await pumpSignals();
  } catch {}
}

export async function joinGroupVoiceRoom(
  chatId: string,
  currentUserId: string,
  options?: { withVideo?: boolean }
): Promise<boolean> {
  if (state.activeChatId && state.activeChatId !== chatId) {
    await leaveGroupVoiceRoom();
  }
  if (state.activeChatId === chatId && state.status === "connected") {
    if (options?.withVideo && !state.cameraEnabled) {
      await startVoiceCamera();
    }
    return true;
  }

  selfUserId = currentUserId;
  state = {
    ...EMPTY_VOICE_STATE,
    // A call that is starting replaces the one that just ended; a summary left
    // on screen while someone is already being rung is a stale number.
    lastCall: null,
    activeChatId: chatId,
    status: "joining",
  };
  emit();

  try {
    if (!navigator.mediaDevices?.getUserMedia) {
      throw new Error("Microphone access is not supported in this browser");
    }
    rawMicStream = await navigator.mediaDevices.getUserMedia({
      audio: {
        echoCancellation: true,
        noiseSuppression: true,
        autoGainControl: true,
      },
      video: false,
    });
    localStream = buildProcessedMicStream(rawMicStream, state.noiseGate);
    localAnalyser = setupAnalyser(localStream) ?? null;

    if (options?.withVideo) {
      try {
        localCameraStream = await navigator.mediaDevices.getUserMedia({
          audio: false,
          video: {
            facingMode: "user",
            width: { ideal: 640 },
            height: { ideal: 480 },
          },
        });
        state.cameraEnabled = true;
        state.cameraFacing = "user";
      } catch {
        // Fall back gracefully to audio-only if webcam is unavailable
        localCameraStream = null;
        state.cameraEnabled = false;
      }
    }

    const res = await fetch(`/api/groups/${encodeURIComponent(chatId)}/voice`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        muted: false,
        deafened: false,
        screenSharing: false,
        djMode: false,
      }),
    });
    if (!res.ok) {
      const errBody = (await res.json().catch(() => null)) as { error?: string } | null;
      throw new Error(errBody?.error || "Could not join voice lounge");
    }

    const data = (await res.json()) as {
      participants: VoiceParticipantSummary[];
      iceServers?: RTCIceServer[];
    };
    if (Array.isArray(data.iceServers) && data.iceServers.length > 0) {
      iceServers = data.iceServers;
    }

    signalCursor = 0;
    state.status = "connected";
    state.connectedAt = Date.now();
    state.incomingCall = null;
    state.participants = data.participants ?? [];
    rebuildCameraUserIds();
    emit();

    if (state.cameraEnabled && localCameraStream) {
      void postSignal(chatId, undefined, "camera", {
        enabled: true,
        streamId: localCameraStream.id,
      });
    }

    reconcileMeshPeers(chatId, state.participants);
    void pumpSignals();

    heartbeatTimer = setInterval(() => {
      if (!state.activeChatId) return;
      void fetch(`/api/groups/${encodeURIComponent(state.activeChatId)}/voice`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          muted: state.muted || (state.pushToTalk && !state.pttHolding),
          deafened: state.deafened,
          screenSharing: state.screenSharing,
          djMode: state.djMode,
        }),
      })
        .then((r) => (r.ok ? r.json() : null))
        .then((d: { participants?: VoiceParticipantSummary[] } | null) => {
          if (d?.participants && state.activeChatId) {
            state.participants = d.participants;
            reconcileMeshPeers(state.activeChatId, d.participants);
            emit();
          }
        })
        .catch(() => {});
      void pumpSignals();
    }, 15_000);

    vadTimer = setInterval(() => {
      const speaking: string[] = [];
      const localActive =
        !state.muted &&
        !state.deafened &&
        (!state.pushToTalk || state.pttHolding);
      if (selfUserId && localActive && isSpeakingFromAnalyser(localAnalyser ?? undefined)) {
        speaking.push(selfUserId);
      }
      for (const [uid, entry] of peers.entries()) {
        const pInfo = state.participants.find((p) => p.userId === uid);
        if (!pInfo?.muted && isSpeakingFromAnalyser(entry.analyser)) {
          speaking.push(uid);
        }
      }

      // DJ Mode auto-ducking: smoothly lower music volume when anyone speaks
      const anyDjInRoom =
        state.djMode || state.participants.some((p) => p.djMode);
      if (anyDjInRoom) {
        if (speaking.length > 0) {
          if (duckRestoreTimer) {
            clearTimeout(duckRestoreTimer);
            duckRestoreTimer = null;
          }
          setVoiceDuckingGain(true);
        } else if (!duckRestoreTimer) {
          duckRestoreTimer = setTimeout(() => {
            setVoiceDuckingGain(false);
            duckRestoreTimer = null;
          }, 420);
        }
      }

      const prevKey = state.speakingIds.join(",");
      const nextKey = speaking.join(",");
      if (prevKey !== nextKey) {
        state.speakingIds = speaking;
        emit();
      }
    }, 180);

    return true;
  } catch (err) {
    const message =
      err instanceof Error && err.name === "NotAllowedError"
        ? "Microphone permission was denied"
        : (err as Error)?.message || "Could not start voice lounge";
    // Only worth summarizing if there was ever a room: a microphone the
    // browser refused never became a call, and "0:00 · 0 people" is not news.
    const failed = summarizeCall(state, "connection-failed");
    await cleanupVoiceResources(null);
    state = {
      ...EMPTY_VOICE_STATE,
      status: "error",
      error: message,
      lastCall: failed,
    };
    emit();
    return false;
  }
}

export async function startVoiceCamera(
  facing: "user" | "environment" = state.cameraFacing
): Promise<boolean> {
  if (state.status !== "connected" || !state.activeChatId) return false;
  try {
    if (!navigator.mediaDevices?.getUserMedia) {
      throw new Error("Camera is not supported in this browser");
    }
    if (localCameraStream) {
      for (const t of localCameraStream.getTracks()) {
        try {
          t.stop();
        } catch {}
      }
    }
    const stream = await navigator.mediaDevices.getUserMedia({
      audio: false,
      video: {
        facingMode: facing,
        width: { ideal: 640 },
        height: { ideal: 480 },
      },
    });
    localCameraStream = stream;
    state.cameraEnabled = true;
    state.cameraFacing = facing;
    rebuildCameraUserIds();
    emit();

    const chatId = state.activeChatId;
    await postSignal(chatId, undefined, "camera", {
      enabled: true,
      streamId: stream.id,
    });

    const videoTrack = stream.getVideoTracks()[0];
    if (videoTrack) {
      videoTrack.onended = () => {
        void stopVoiceCamera();
      };
    }

    for (const [remoteUid, entry] of peers.entries()) {
      for (const sender of entry.cameraSenders.splice(0)) {
        try {
          entry.pc.removeTrack(sender);
        } catch {}
      }
      for (const t of stream.getVideoTracks()) {
        entry.cameraSenders.push(entry.pc.addTrack(t, stream));
      }
      try {
        const offer = await entry.pc.createOffer({
          offerToReceiveAudio: true,
          offerToReceiveVideo: true,
        });
        await entry.pc.setLocalDescription(offer);
        await postSignal(chatId, remoteUid, "offer", {
          sdp: entry.pc.localDescription?.toJSON() ?? offer,
        });
      } catch {}
    }
    return true;
  } catch {
    return false;
  }
}

export async function stopVoiceCamera(): Promise<void> {
  if (localCameraStream) {
    for (const t of localCameraStream.getTracks()) {
      try {
        t.stop();
      } catch {}
    }
    localCameraStream = null;
  }
  state.cameraEnabled = false;
  rebuildCameraUserIds();
  const chatId = state.activeChatId;
  if (chatId) {
    void postSignal(chatId, undefined, "camera", { enabled: false });
  }
  for (const [remoteUid, entry] of peers.entries()) {
    for (const sender of entry.cameraSenders.splice(0)) {
      try {
        entry.pc.removeTrack(sender);
      } catch {}
    }
    if (chatId) {
      try {
        const offer = await entry.pc.createOffer({
          offerToReceiveAudio: true,
          offerToReceiveVideo: true,
        });
        await entry.pc.setLocalDescription(offer);
        await postSignal(chatId, remoteUid, "offer", {
          sdp: entry.pc.localDescription?.toJSON() ?? offer,
        });
      } catch {}
    }
  }
  emit();
}

export async function flipVoiceCamera(): Promise<void> {
  const next = state.cameraFacing === "user" ? "environment" : "user";
  if (state.cameraEnabled) {
    await startVoiceCamera(next);
  } else {
    state.cameraFacing = next;
    emit();
  }
}

export async function startDirectCall(input: {
  chatId: string;
  currentUserId: string;
  peerUserId: string;
  callerName: string;
  callerImage?: string | null;
  withVideo: boolean;
}): Promise<boolean> {
  const joined = await joinGroupVoiceRoom(input.chatId, input.currentUserId, {
    withVideo: input.withVideo,
  });
  if (!joined || state.activeChatId !== input.chatId || state.status !== "connected") return false;
  const sent = await postSignal(input.chatId, input.peerUserId, "ring", {
    callerName: input.callerName,
    callerImage: input.callerImage ?? null,
    withVideo: input.withVideo,
  });
  if (state.activeChatId !== input.chatId || state.status !== "connected") return false;
  if (!sent) {
    await leaveGroupVoiceRoom();
    state.error = "Could not reach the other person. Check your connection and try again.";
    state.status = "error";
    emit();
    return false;
  }
  state.outgoingCall = { chatId: input.chatId, peerId: input.peerUserId, startedAt: Date.now() };
  emit();
  outgoingTimer = setTimeout(() => {
    void (async () => {
      if (!state.outgoingCall || state.outgoingCall.chatId !== input.chatId) return;
      await refreshActiveVoiceRoster();
      if (!state.outgoingCall || state.outgoingCall.chatId !== input.chatId) return;
      await leaveGroupVoiceRoom();
      state.error = "No answer. Try calling again later.";
      state.status = "error";
      emit();
    })();
  }, 40_000);
  outgoingPoll = setInterval(() => { void refreshActiveVoiceRoster(); }, 3_000);
  void refreshActiveVoiceRoster();
  return true;
}

/** Discover live calls on initial load, wake and as a repair path for lost SSE. */
export async function refreshIncomingCallInbox(currentUserId: string): Promise<void> {
  if (callInboxUser !== currentUserId) {
    callInboxUser = currentUserId;
    seenCallSignals.clear();
    if (state.incomingCall) { state.incomingCall = null; emit(); }
  }
  if (callInboxInFlight) return;
  callInboxInFlight = true;
  try {
    const res = await fetch("/api/calls/incoming", { cache: "no-store" });
    if (!res.ok || callInboxUser !== currentUserId) return;
    const data = await res.json() as { calls?: Array<{ id: number; chatId: string; senderId: string; callerName: string; callerImage: string | null; withVideo: boolean; createdAt: string }> };
    if (callInboxUser !== currentUserId || !Array.isArray(data.calls)) return;
    const current = state.incomingCall;
    if (current?.signalId && !data.calls.some((call) => call.id === current.signalId)) {
      state.incomingCall = null;
      emit();
    }
    for (const call of data.calls) {
      if (seenCallSignals.has(call.id)) continue;
      seenCallSignals.add(call.id);
      if (state.incomingCall || state.activeChatId || state.status === "joining") continue;
      const receivedAt = Date.parse(call.createdAt);
      if (!Number.isFinite(receivedAt) || Date.now() - receivedAt >= 40_000) continue;
      state.incomingCall = {
        signalId: call.id, chatId: call.chatId, callerId: call.senderId,
        callerName: typeof call.callerName === "string" ? call.callerName : "Incoming call",
        callerImage: typeof call.callerImage === "string" ? call.callerImage : null,
        withVideo: Boolean(call.withVideo), receivedAt,
      };
      emit();
    }
    // Inbox rows live for at most 40 seconds; cap memory in long-lived tabs.
    if (seenCallSignals.size > 500) {
      const live = new Set(data.calls.map((call) => call.id));
      for (const id of seenCallSignals) if (!live.has(id)) seenCallSignals.delete(id);
    }
  } catch { /* Keep the current screen on transient network failures. */ }
  finally { callInboxInFlight = false; }
}

export async function acceptIncomingCall(
  currentUserId: string,
  withVideo?: boolean
): Promise<string | null> {
  const inc = state.incomingCall;
  if (!inc) return null;
  state.incomingCall = null;
  emit();
  const ok = await joinGroupVoiceRoom(inc.chatId, currentUserId, {
    withVideo: withVideo ?? inc.withVideo,
  });
  if (!ok) void postSignal(inc.chatId, inc.callerId, "decline", {});
  return ok ? inc.chatId : null;
}

export async function declineIncomingCall(): Promise<void> {
  const inc = state.incomingCall;
  if (!inc) return;
  state.incomingCall = null;
  emit();
  await postSignal(inc.chatId, inc.callerId, "decline", {});
}

export async function startVoiceScreenShare(): Promise<boolean> {
  if (state.status !== "connected" || !state.activeChatId) return false;
  if (state.screenSharing) return true;
  try {
    if (!navigator.mediaDevices?.getDisplayMedia) {
      throw new Error("Screen sharing is not supported in this browser");
    }
    const stream = await navigator.mediaDevices.getDisplayMedia({
      video: { frameRate: { ideal: 24, max: 30 } },
      audio: true,
    });
    localScreenStream = stream;
    state.screenSharing = true;
    state.activeScreenUserId = selfUserId;
    emit();

    const videoTrack = stream.getVideoTracks()[0];
    if (videoTrack) {
      videoTrack.onended = () => {
        void stopVoiceScreenShare();
      };
    }

    const chatId = state.activeChatId;
    for (const [remoteUid, entry] of peers.entries()) {
      for (const t of stream.getTracks()) {
        entry.screenSenders.push(entry.pc.addTrack(t, stream));
      }
      try {
        const offer = await entry.pc.createOffer({
          offerToReceiveAudio: true,
          offerToReceiveVideo: true,
        });
        await entry.pc.setLocalDescription(offer);
        await postSignal(chatId, remoteUid, "offer", {
          sdp: entry.pc.localDescription?.toJSON() ?? offer,
        });
      } catch {}
    }

    syncVoiceParticipantFlags();
    return true;
  } catch {
    return false;
  }
}

export async function stopVoiceScreenShare(): Promise<void> {
  if (localScreenStream) {
    for (const t of localScreenStream.getTracks()) {
      try {
        t.stop();
      } catch {}
    }
    localScreenStream = null;
  }
  state.screenSharing = false;
  if (state.activeScreenUserId === selfUserId) {
    const firstRemote = [...remoteScreenStreams.keys()][0] ?? null;
    state.activeScreenUserId = firstRemote;
  }
  const chatId = state.activeChatId;
  for (const [remoteUid, entry] of peers.entries()) {
    for (const sender of entry.screenSenders.splice(0)) {
      try {
        entry.pc.removeTrack(sender);
      } catch {}
    }
    if (chatId) {
      try {
        const offer = await entry.pc.createOffer({
          offerToReceiveAudio: true,
          offerToReceiveVideo: true,
        });
        await entry.pc.setLocalDescription(offer);
        await postSignal(chatId, remoteUid, "offer", {
          sdp: entry.pc.localDescription?.toJSON() ?? offer,
        });
      } catch {}
    }
  }
  emit();
  syncVoiceParticipantFlags();
}

export function sendVoiceSoundboardEffect(padId: SoundboardPadId): void {
  if (state.status !== "connected" || !state.activeChatId || !selfUserId) return;
  playProceduralSoundPad(padId);
  const pad = SOUNDBOARD_PADS.find((p) => p.id === padId);
  if (pad) pushReactionBurst(selfUserId, pad.emoji);
  void postSignal(state.activeChatId, undefined, "soundboard", { padId });
}

export function sendVoiceFloatingReaction(emoji: string): void {
  if (state.status !== "connected" || !state.activeChatId || !selfUserId) return;
  const clean = emoji.trim().slice(0, 8) || "🔥";
  pushReactionBurst(selfUserId, clean);
  void postSignal(state.activeChatId, undefined, "reaction", { emoji: clean });
}

export function toggleVoiceDjMode(): void {
  if (state.status !== "connected") return;
  state.djMode = !state.djMode;
  if (!state.djMode) setVoiceDuckingGain(false);
  emit();
  syncVoiceParticipantFlags();
}

export function togglePushToTalkMode(): void {
  if (state.status !== "connected") return;
  state.pushToTalk = !state.pushToTalk;
  state.pttHolding = false;
  applyLocalTrackMuteState();
  emit();
  syncVoiceParticipantFlags();
}

export function setPushToTalkPressed(pressed: boolean): void {
  if (state.status !== "connected" || !state.pushToTalk) return;
  if (state.pttHolding === pressed) return;
  state.pttHolding = pressed;
  applyLocalTrackMuteState();
  emit();
}

export function toggleNoiseGate(): void {
  state.noiseGate = !state.noiseGate;
  if (rawMicStream && state.status === "connected") {
    localStream = buildProcessedMicStream(rawMicStream, state.noiseGate);
    localAnalyser = setupAnalyser(localStream) ?? null;
    applyLocalTrackMuteState();
    const newTrack = localStream.getAudioTracks()[0] ?? null;
    if (newTrack) {
      for (const entry of peers.values()) {
        const audioSender = entry.pc
          .getSenders()
          .find((s) => s.track?.kind === "audio" && !entry.screenSenders.includes(s));
        if (audioSender && typeof audioSender.replaceTrack === "function") {
          void audioSender.replaceTrack(newTrack).catch(() => {});
        }
      }
    }
  }
  emit();
}

async function cleanupVoiceResources(chatIdToLeave: string | null) {
  if (heartbeatTimer) {
    clearInterval(heartbeatTimer);
    heartbeatTimer = null;
  }
  if (fastSignalTimer) {
    clearInterval(fastSignalTimer);
    fastSignalTimer = null;
  }
  if (vadTimer) {
    clearInterval(vadTimer);
    vadTimer = null;
  }
  if (duckRestoreTimer) {
    clearTimeout(duckRestoreTimer);
    duckRestoreTimer = null;
  }
  setVoiceDuckingGain(false);

  for (const uid of [...peers.keys()]) {
    destroyPeer(uid);
  }
  remoteCameraStreams.clear();
  remoteCameraStreamIds.clear();
  remoteScreenStreams.clear();
  if (localCameraStream) {
    for (const t of localCameraStream.getTracks()) {
      try {
        t.stop();
      } catch {}
    }
    localCameraStream = null;
  }
  if (localScreenStream) {
    for (const t of localScreenStream.getTracks()) {
      try {
        t.stop();
      } catch {}
    }
    localScreenStream = null;
  }
  if (localStream) {
    for (const t of localStream.getTracks()) {
      try {
        t.stop();
      } catch {}
    }
    localStream = null;
  }
  if (rawMicStream) {
    for (const t of rawMicStream.getTracks()) {
      try {
        t.stop();
      } catch {}
    }
    rawMicStream = null;
  }
  localAnalyser = null;

  if (chatIdToLeave) {
    try {
      await fetch(`/api/groups/${encodeURIComponent(chatIdToLeave)}/voice`, {
        method: "DELETE",
        keepalive: true,
      });
    } catch {}
  }
}

export async function leaveGroupVoiceRoom(): Promise<void> {
  stopOutgoingTimers();
  const prevChatId = state.activeChatId;
  const summary = state.outgoingCall ? null : summarizeCall(state, "left");
  state = { ...EMPTY_VOICE_STATE, lastCall: summary ?? state.lastCall };
  emit();
  await cleanupVoiceResources(prevChatId);
}

/** The one line a finished call is worth. Null when nothing ever connected. */
function summarizeCall(
  prev: VoiceRoomClientState,
  reason: CallSummary["reason"]
): CallSummary | null {
  if (!prev.activeChatId || !prev.connectedAt) return null;
  return {
    chatId: prev.activeChatId,
    durationMs: Math.max(0, Date.now() - prev.connectedAt),
    endedAt: Date.now(),
    reason,
    others: prev.participants.filter((p) => p.userId !== selfUserId).length,
    unreachable: Object.values(prev.peerStatuses).filter((s) => s !== "connected").length,
    screenShared: prev.screenSharing || !!prev.activeScreenUserId,
  };
}

/** Close the call summary. The panel returns to its normal state; nothing else changes. */
export function dismissCallSummary(): void {
  if (!state.lastCall) return;
  state = { ...state, lastCall: null };
  emit();
}

export function toggleVoiceMute(): void {
  if (state.status !== "connected") return;
  state.muted = !state.muted;
  applyLocalTrackMuteState();
  emit();
  syncVoiceParticipantFlags();
}

export function toggleVoiceDeafen(): void {
  if (state.status !== "connected") return;
  state.deafened = !state.deafened;
  if (state.deafened) state.muted = true;
  applyLocalTrackMuteState();
  for (const entry of peers.values()) {
    entry.audioEl.muted = state.deafened;
  }
  emit();
  syncVoiceParticipantFlags();
}

if (typeof window !== "undefined") {
  window.addEventListener("pagehide", () => {
    if (state.activeChatId) {
      void fetch(`/api/groups/${encodeURIComponent(state.activeChatId)}/voice`, {
        method: "DELETE",
        keepalive: true,
      }).catch(() => {});
    }
  });
}

function getSnapshot(): VoiceRoomClientState {
  return state;
}

function subscribe(cb: () => void): () => void {
  listeners.add(cb);
  return () => {
    listeners.delete(cb);
  };
}

/**
 * Test seam. A ringing screen and a call surface cannot be reached in a test
 * environment — there is no microphone, no peer and no room to join — so the
 * checks drive the same store the app reads. Same convention as
 * `__setBlobSdk` and `__resetStallTimeout`: nothing in the app calls these.
 */
export function __setVoiceStateForTest(patch: Partial<VoiceRoomClientState>): void {
  state = { ...state, ...patch };
  emit();
}

export function __resetVoiceStateForTest(): void {
  stopOutgoingTimers();
  seenCallSignals.clear();
  callInboxUser = null;
  state = { ...EMPTY_VOICE_STATE };
  emit();
}

export function useVoiceRoomState(): VoiceRoomClientState {
  return useSyncExternalStore(subscribe, getSnapshot, () => EMPTY_VOICE_STATE);
}
