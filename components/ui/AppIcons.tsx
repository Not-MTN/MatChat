"use client";

import React from "react";

export type IconProps = {
  size?: number;
  className?: string;
};

/* ═══════════════════════════════════════════════════════════════════════════
   1. MUSIC, AUDIO STUDIO & DISCOVERY ICONS
   ═══════════════════════════════════════════════════════════════════════════ */

export function FlameDropIcon({ size = 14, className = "" }: IconProps) {
  return (
    <svg width={size} height={size} viewBox="0 0 24 24" fill="none" className={className} aria-hidden="true">
      <path
        d="M12.5 2.5c.4 3.4-1.8 5.4-3.2 7.1-1.6 2-2.3 3.7-2.3 5.6a5.5 5.5 0 0 0 11 0c0-3.2-1.8-5.7-3.4-7.4-.4 1.7-1.4 2.6-2.5 2.9.8-2.2 1.4-5 .4-8.2Z"
        fill="currentColor"
        fillOpacity="0.24"
        stroke="currentColor"
        strokeWidth="1.8"
        strokeLinecap="round"
        strokeLinejoin="round"
      />
      <path
        d="M12.5 18.5a2.3 2.3 0 0 0 2.3-2.3c0-1.3-1-2.2-1.9-3-.4.8-1 .9-1.5.9-.6 0-1.2.9-1.2 2.1 0 1.3 1 2.3 2.3 2.3Z"
        fill="currentColor"
      />
    </svg>
  );
}

export function MicVocalIcon({ size = 15, className = "" }: IconProps) {
  return (
    <svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.85" strokeLinecap="round" strokeLinejoin="round" className={className} aria-hidden="true">
      <rect x="9" y="2.5" width="6" height="11" rx="3" fill="currentColor" fillOpacity="0.16" />
      <path d="M5.5 10.5a6.5 6.5 0 0 0 13 0" />
      <path d="M12 17v4.5M8.5 21.5h7" />
    </svg>
  );
}

export function SlidersFxIcon({ size = 15, className = "" }: IconProps) {
  return (
    <svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.85" strokeLinecap="round" strokeLinejoin="round" className={className} aria-hidden="true">
      <path d="M4 21v-7M4 10V3M12 21v-9M12 8V3M20 21v-5M20 12V3" />
      <circle cx="4" cy="12" r="2" fill="currentColor" fillOpacity="0.25" />
      <circle cx="12" cy="10" r="2" fill="currentColor" fillOpacity="0.25" />
      <circle cx="20" cy="14" r="2" fill="currentColor" fillOpacity="0.25" />
    </svg>
  );
}

export function VinylDiscIcon({ size = 15, className = "" }: IconProps) {
  return (
    <svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" className={className} aria-hidden="true">
      <circle cx="12" cy="12" r="9.2" fill="currentColor" fillOpacity="0.12" />
      <path d="M7.5 8.5a5.8 5.8 0 0 1 4.5-2.2M16.5 15.5a5.8 5.8 0 0 1-4.5 2.2" />
      <circle cx="12" cy="12" r="2.6" fill="currentColor" />
    </svg>
  );
}

export function StaticArtworkIcon({ size = 15, className = "" }: IconProps) {
  return (
    <svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" className={className} aria-hidden="true">
      <rect x="3.5" y="3.5" width="17" height="17" rx="3.5" fill="currentColor" fillOpacity="0.12" />
      <circle cx="9" cy="9" r="1.6" fill="currentColor" />
      <path d="m20.5 15.5-4.5-4.5L6 20.5" />
    </svg>
  );
}

export function CassetteTapeIcon({ size = 15, className = "" }: IconProps) {
  return (
    <svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" className={className} aria-hidden="true">
      <rect x="2.5" y="5" width="19" height="14" rx="2.5" fill="currentColor" fillOpacity="0.12" />
      <circle cx="8" cy="11.5" r="2" />
      <circle cx="16" cy="11.5" r="2" />
      <path d="M10 11.5h4M6.5 19l1.5-3h8l1.5 3" />
    </svg>
  );
}

export function GiftEnvelopeIcon({ size = 15, className = "" }: IconProps) {
  return (
    <svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" className={className} aria-hidden="true">
      <rect x="3" y="5.5" width="18" height="13" rx="2.5" fill="currentColor" fillOpacity="0.12" />
      <path d="m3.5 7 8.5 6 8.5-6" />
      <path d="M12 10.5c-.9-1.2-2.6-1.1-2.6.4 0 1.2 2.6 2.6 2.6 2.6s2.6-1.4 2.6-2.6c0-1.5-1.7-1.6-2.6-.4Z" fill="currentColor" stroke="none" />
    </svg>
  );
}

export function ScissorsClipIcon({ size = 15, className = "" }: IconProps) {
  return (
    <svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.85" strokeLinecap="round" strokeLinejoin="round" className={className} aria-hidden="true">
      <circle cx="6" cy="6" r="2.8" />
      <circle cx="6" cy="18" r="2.8" />
      <path d="M20 4 8.2 15.8M14.5 14.5 20 20M8.2 8.2 12 12" />
    </svg>
  );
}

export function RadioWaveIcon({ size = 15, className = "" }: IconProps) {
  return (
    <svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.85" strokeLinecap="round" strokeLinejoin="round" className={className} aria-hidden="true">
      <circle cx="12" cy="12" r="2.2" fill="currentColor" />
      <path d="M8.5 8.5a5 5 0 0 0 0 7M15.5 8.5a5 5 0 0 1 0 7" />
      <path d="M5.5 5.5a9.2 9.2 0 0 0 0 13M18.5 5.5a9.2 9.2 0 0 1 0 13" />
    </svg>
  );
}

export function PipWindowIcon({ size = 15, className = "" }: IconProps) {
  return (
    <svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.85" strokeLinecap="round" strokeLinejoin="round" className={className} aria-hidden="true">
      <rect x="3" y="4.5" width="18" height="15" rx="2.5" />
      <rect x="11.5" y="11" width="7.5" height="6.5" rx="1.3" fill="currentColor" fillOpacity="0.28" />
    </svg>
  );
}

export function DownloadCloudIcon({ size = 15, className = "" }: IconProps) {
  return (
    <svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.85" strokeLinecap="round" strokeLinejoin="round" className={className} aria-hidden="true">
      <path d="M12 4v10.5m0 0-3.8-3.8M12 14.5l3.8-3.8" />
      <path d="M5 17.5v1a2 2 0 0 0 2 2h10a2 2 0 0 0 2-2v-1" />
    </svg>
  );
}

export function QueueListIcon({ size = 16, className = "" }: IconProps) {
  return (
    <svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.85" strokeLinecap="round" strokeLinejoin="round" className={className} aria-hidden="true">
      <path d="M4 6h16M4 12h10M4 18h10" />
      <path d="M18 11v7a2 2 0 1 1-1.6-1.96" />
    </svg>
  );
}

export function LyricsQuoteIcon({ size = 16, className = "" }: IconProps) {
  return (
    <svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.85" strokeLinecap="round" strokeLinejoin="round" className={className} aria-hidden="true">
      <path d="M5 6.5h14M5 11.5h10M5 16.5h7" />
      <circle cx="17.5" cy="16.5" r="2.5" fill="currentColor" fillOpacity="0.22" />
      <path d="M20 16.5V10l-3 1" />
    </svg>
  );
}

export function HeadphonesPartyIcon({ size = 15, className = "" }: IconProps) {
  return (
    <svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.85" strokeLinecap="round" strokeLinejoin="round" className={className} aria-hidden="true">
      <path d="M4 14v-2a8 8 0 0 1 16 0v2" />
      <rect x="3" y="13" width="4" height="6.5" rx="1.8" fill="currentColor" fillOpacity="0.2" />
      <rect x="17" y="13" width="4" height="6.5" rx="1.8" fill="currentColor" fillOpacity="0.2" />
    </svg>
  );
}

export function BlendNodesIcon({ size = 15, className = "" }: IconProps) {
  return (
    <svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.85" strokeLinecap="round" strokeLinejoin="round" className={className} aria-hidden="true">
      <circle cx="9" cy="12" r="5.5" fill="currentColor" fillOpacity="0.14" />
      <circle cx="15" cy="12" r="5.5" fill="currentColor" fillOpacity="0.14" />
    </svg>
  );
}

export function SparklePrismIcon({ size = 15, className = "" }: IconProps) {
  return (
    <svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" className={className} aria-hidden="true">
      <path
        d="m12 2.5 2.1 6.1a2 2 0 0 0 1.3 1.3l6.1 2.1-6.1 2.1a2 2 0 0 0-1.3 1.3L12 21.5l-2.1-6.1a2 2 0 0 0-1.3-1.3L2.5 12l6.1-2.1a2 2 0 0 0 1.3-1.3Z"
        fill="currentColor"
        fillOpacity="0.2"
      />
    </svg>
  );
}

export function BoltZapIcon({ size = 14, className = "" }: IconProps) {
  return (
    <svg width={size} height={size} viewBox="0 0 24 24" fill="none" className={className} aria-hidden="true">
      <path
        d="M13.5 2.5 5.5 13h5.6l-1.6 8.5 9-10.5h-5.6l.6-8.5Z"
        fill="currentColor"
        fillOpacity="0.28"
        stroke="currentColor"
        strokeWidth="1.8"
        strokeLinejoin="round"
      />
    </svg>
  );
}

export function MusicNoteIcon({ size = 15, className = "" }: IconProps) {
  return (
    <svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.85" strokeLinecap="round" strokeLinejoin="round" className={className} aria-hidden="true">
      <path d="M9 18V5.5l11-2v12.5" />
      <circle cx="6.5" cy="18" r="2.5" fill="currentColor" fillOpacity="0.24" />
      <circle cx="17.5" cy="16" r="2.5" fill="currentColor" fillOpacity="0.24" />
    </svg>
  );
}

export function GlobeTranslateIcon({ size = 14, className = "" }: IconProps) {
  return (
    <svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" className={className} aria-hidden="true">
      <circle cx="12" cy="12" r="9" />
      <path d="M3.5 12h17M12 3a14 14 0 0 1 0 18M12 3a14 14 0 0 0 0 18" />
    </svg>
  );
}

export function PinNeedleIcon({ size = 14, className = "" }: IconProps) {
  return (
    <svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.85" strokeLinecap="round" strokeLinejoin="round" className={className} aria-hidden="true">
      <path d="m15 4.5 4.5 4.5-3.2 3.2.8 4.3-4.8-4.8-4.3.8 3.2-3.2L15 4.5Z" fill="currentColor" fillOpacity="0.2" />
      <path d="m9.5 14.5-5 5" />
    </svg>
  );
}

export function CommentBubbleIcon({ size = 13, className = "" }: IconProps) {
  return (
    <svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.9" strokeLinecap="round" strokeLinejoin="round" className={className} aria-hidden="true">
      <path d="M20 11.5a7.8 7.8 0 0 1-8 7.5 8.5 8.5 0 0 1-3.6-.8L4 19.5l1.4-3.9A7.4 7.4 0 0 1 4 11.5 7.8 7.8 0 0 1 12 4a7.8 7.8 0 0 1 8 7.5Z" fill="currentColor" fillOpacity="0.16" />
    </svg>
  );
}

export function WaveShaderIcon({ size = 15, className = "" }: IconProps) {
  return (
    <svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.85" strokeLinecap="round" strokeLinejoin="round" className={className} aria-hidden="true">
      <path d="M3 12c2.2-4.5 4.5-4.5 6.8 0s4.5 4.5 6.8 0 3.2-3 4.4-1" />
      <path d="M3 16.5c2.2-3 4.5-3 6.8 0s4.5 3 6.8 0 3.2-2 4.4-.5" strokeOpacity="0.55" />
    </svg>
  );
}

export function MoodGlyph({ mood, size = 14, className = "" }: { mood: string; size?: number; className?: string }) {
  const m = mood.toLowerCase();
  if (m.includes("chill") || m.includes("wave")) {
    return <WaveShaderIcon size={size} className={className} />;
  }
  if (m.includes("night") || m.includes("moon")) {
    return (
      <svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.85" strokeLinecap="round" strokeLinejoin="round" className={className} aria-hidden="true">
        <path d="M20 14.5A8.5 8.5 0 0 1 9.5 4a8.5 8.5 0 1 0 10.5 10.5Z" fill="currentColor" fillOpacity="0.2" />
      </svg>
    );
  }
  if (m.includes("workout") || m.includes("fire") || m.includes("party")) {
    return <FlameDropIcon size={size} className={className} />;
  }
  if (m.includes("hype") || m.includes("bolt")) {
    return <BoltZapIcon size={size} className={className} />;
  }
  if (m.includes("focus") || m.includes("brain")) {
    return (
      <svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.85" strokeLinecap="round" strokeLinejoin="round" className={className} aria-hidden="true">
        <circle cx="12" cy="12" r="8.5" />
        <circle cx="12" cy="12" r="4.5" />
        <circle cx="12" cy="12" r="1.4" fill="currentColor" />
      </svg>
    );
  }
  if (m.includes("dream") || m.includes("cloud")) {
    return (
      <svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.85" strokeLinecap="round" strokeLinejoin="round" className={className} aria-hidden="true">
        <path d="M6.5 18.5h11a4 4 0 0 0 .6-7.95A5.5 5.5 0 0 0 7.3 9a4.5 4.5 0 0 0-.8 9.5Z" fill="currentColor" fillOpacity="0.16" />
      </svg>
    );
  }
  if (m.includes("bpm") || m.includes("fast")) {
    return (
      <svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.85" strokeLinecap="round" strokeLinejoin="round" className={className} aria-hidden="true">
        <path d="M3 12h4l2.5-6 4 12 2.5-6H21" />
      </svg>
    );
  }
  return <SparklePrismIcon size={size} className={className} />;
}

export function DaypartIcon({ hour, size = 16, className = "" }: { hour: number; size?: number; className?: string }) {
  if (hour < 5 || hour >= 20) {
    return (
      <svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.85" strokeLinecap="round" strokeLinejoin="round" className={className} aria-hidden="true">
        <path d="M20 14.5A8.5 8.5 0 0 1 9.5 4a8.5 8.5 0 1 0 10.5 10.5Z" fill="currentColor" fillOpacity="0.22" />
      </svg>
    );
  }
  return (
    <svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.85" strokeLinecap="round" strokeLinejoin="round" className={className} aria-hidden="true">
      <circle cx="12" cy="12" r="4.2" fill="currentColor" fillOpacity="0.22" />
      <path d="M12 2.5v2.2M12 19.3v2.2M4.9 4.9l1.6 1.6M17.5 17.5l1.6 1.6M2.5 12h2.2M19.3 12h2.2M4.9 19.1l1.6-1.6M17.5 6.5l1.6-1.6" />
    </svg>
  );
}

/* ═══════════════════════════════════════════════════════════════════════════
   2. EXPRESSION STUDIO (EMOJI / STICKERS / GIFS) CATEGORY & PACK ICONS
   ═══════════════════════════════════════════════════════════════════════════ */

export function PickerCategoryIcon({ id, size = 17, className = "" }: { id: string; size?: number; className?: string }) {
  switch (id) {
    case "recent":
      return (
        <svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.9" strokeLinecap="round" strokeLinejoin="round" className={className} aria-hidden="true">
          <circle cx="12" cy="12" r="8.5" />
          <path d="M12 7.5V12l3 2" />
        </svg>
      );
    case "smileys":
      return (
        <svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.9" strokeLinecap="round" strokeLinejoin="round" className={className} aria-hidden="true">
          <circle cx="12" cy="12" r="8.8" />
          <path d="M8.5 14.5c1 1.4 2.2 2 3.5 2s2.5-.6 3.5-2" />
          <circle cx="9" cy="10" r="1" fill="currentColor" stroke="none" />
          <circle cx="15" cy="10" r="1" fill="currentColor" stroke="none" />
        </svg>
      );
    case "gestures":
      return (
        <svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.9" strokeLinecap="round" strokeLinejoin="round" className={className} aria-hidden="true">
          <path d="M7 11V5.5a1.5 1.5 0 0 1 3 0V10m0-5.5a1.5 1.5 0 0 1 3 0V10m0-4.5a1.5 1.5 0 0 1 3 0V11m0-2.5a1.5 1.5 0 0 1 3 0V14a6 6 0 0 1-6 6h-2a6 6 0 0 1-5.5-3.6L4.2 13a1.5 1.5 0 0 1 2.8-1.1Z" />
        </svg>
      );
    case "hearts":
      return (
        <svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.9" strokeLinecap="round" strokeLinejoin="round" className={className} aria-hidden="true">
          <path d="M12 20s-7.5-4.6-7.5-10.2a4.3 4.3 0 0 1 7.5-2.8 4.3 4.3 0 0 1 7.5 2.8C19.5 15.4 12 20 12 20Z" fill="currentColor" fillOpacity="0.16" />
        </svg>
      );
    case "animals":
      return (
        <svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.9" strokeLinecap="round" strokeLinejoin="round" className={className} aria-hidden="true">
          <circle cx="7" cy="9.5" r="1.8" />
          <circle cx="10.5" cy="6.5" r="1.8" />
          <circle cx="14.5" cy="6.5" r="1.8" />
          <circle cx="17.5" cy="9.5" r="1.8" />
          <path d="M12 12.2c-2.6 0-5 2-5 4.3 0 1.5 1.3 2.5 2.8 2.5.9 0 1.5-.4 2.2-.4s1.3.4 2.2.4c1.5 0 2.8-1 2.8-2.5 0-2.3-2.4-4.3-5-4.3Z" />
        </svg>
      );
    case "food":
      return (
        <svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.9" strokeLinecap="round" strokeLinejoin="round" className={className} aria-hidden="true">
          <path d="M4 11h13v3a5 5 0 0 1-5 5H9a5 5 0 0 1-5-5v-3Z" />
          <path d="M17 12h1.8a2.2 2.2 0 0 1 0 4.4H17M8 4v3M12 4v3" />
        </svg>
      );
    case "activity":
      return (
        <svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.9" strokeLinecap="round" strokeLinejoin="round" className={className} aria-hidden="true">
          <path d="M8 4h8v5a4 4 0 0 1-8 0V4Z" />
          <path d="M8 6H5.5a2 2 0 0 0 0 4H8m8-4h2.5a2 2 0 0 1 0 4H16M12 13v4m-3.5 3h7" />
        </svg>
      );
    case "travel":
      return (
        <svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.9" strokeLinecap="round" strokeLinejoin="round" className={className} aria-hidden="true">
          <path d="M17.8 19.2 16 11l3.5-3.5C21 6 21.5 4 21 3c-1-.5-3 0-4.5 1.5L13 8 4.8 6.2c-.5-.1-.9.1-1.1.5l-.3.5c-.2.5-.1 1 .3 1.3L9 12l-2 3H4l-1 1 3 2 2 3 1-1v-3l3-2 3.5 5.3c.3.4.8.5 1.3.3l.5-.2c.4-.3.6-.7.5-1.2Z" />
        </svg>
      );
    case "objects":
      return (
        <svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.9" strokeLinecap="round" strokeLinejoin="round" className={className} aria-hidden="true">
          <path d="M9 18h6M10 21h4M8.5 14.5A6 6 0 1 1 15.5 14.5c-.7.6-1.2 1.5-1.4 2.5H9.9c-.2-1-.7-1.9-1.4-2.5Z" />
        </svg>
      );
    case "symbols":
      return <SparklePrismIcon size={size} className={className} />;
    case "flags":
      return (
        <svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.9" strokeLinecap="round" strokeLinejoin="round" className={className} aria-hidden="true">
          <path d="M5 21V4m0 1h12l-2.2 4L17 13H5" />
        </svg>
      );
    default:
      return <SparklePrismIcon size={size} className={className} />;
  }
}

export function StickerTabIcon({ size = 15, className = "" }: IconProps) {
  return (
    <svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.9" strokeLinecap="round" strokeLinejoin="round" className={className} aria-hidden="true">
      <path d="M14.5 3.5H7.8A4.3 4.3 0 0 0 3.5 7.8v8.4a4.3 4.3 0 0 0 4.3 4.3h5.7l7-7V7.8a4.3 4.3 0 0 0-4.3-4.3h-1.7Z" />
      <path d="M13.5 20.5v-5.2a1.8 1.8 0 0 1 1.8-1.8h5.2" />
    </svg>
  );
}

export function GifTabIcon({ size = 16, className = "" }: IconProps) {
  return (
    <svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.9" strokeLinecap="round" strokeLinejoin="round" className={className} aria-hidden="true">
      <rect x="2.5" y="5" width="19" height="14" rx="3.2" />
      <path d="M9.5 10H7.3a1.5 1.5 0 0 0-1.5 1.5v1a1.5 1.5 0 0 0 1.5 1.5h2.2v-2H8.2M12.5 10v4M15.5 14v-4h3M15.5 12h2.2" />
    </svg>
  );
}

export function PackEmblemIcon({ packId, size = 16, className = "" }: { packId: string; size?: number; className?: string }) {
  if (packId.includes("nitro")) {
    return <BoltZapIcon size={size} className={className} />;
  }
  if (packId.includes("gem") || packId.includes("telegram")) {
    return (
      <svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.85" strokeLinecap="round" strokeLinejoin="round" className={className} aria-hidden="true">
        <path d="M6.5 4h11L21 9.5 12 20.5 3 9.5 6.5 4Z" fill="currentColor" fillOpacity="0.2" />
        <path d="M3 9.5h18M12 20.5 8.5 9.5 12 4l3.5 5.5-3.5 11Z" />
      </svg>
    );
  }
  if (packId.includes("vibe") || packId.includes("music")) {
    return <HeadphonesPartyIcon size={size} className={className} />;
  }
  return <SparklePrismIcon size={size} className={className} />;
}

export function SearchEmptyGraphic({ size = 36, className = "" }: IconProps) {
  return (
    <svg width={size} height={size} viewBox="0 0 48 48" fill="none" className={className} aria-hidden="true">
      <circle cx="22" cy="22" r="14" stroke="currentColor" strokeOpacity="0.35" strokeWidth="2.6" fill="currentColor" fillOpacity="0.06" />
      <path d="m32.5 32.5 9 9" stroke="currentColor" strokeWidth="3" strokeLinecap="round" />
      <path d="M18 20h8M19.5 25h5" stroke="currentColor" strokeOpacity="0.5" strokeWidth="2.2" strokeLinecap="round" />
    </svg>
  );
}

export function OfflineSignalGraphic({ size = 36, className = "" }: IconProps) {
  return (
    <svg width={size} height={size} viewBox="0 0 48 48" fill="none" className={className} aria-hidden="true">
      <path d="M10 22a20 20 0 0 1 28 0M16 28a12 12 0 0 1 16 0" stroke="currentColor" strokeOpacity="0.45" strokeWidth="2.8" strokeLinecap="round" />
      <circle cx="24" cy="35" r="2.6" fill="currentColor" />
      <path d="M9 9l30 30" stroke="currentColor" strokeWidth="2.6" strokeLinecap="round" />
    </svg>
  );
}

/* ═══════════════════════════════════════════════════════════════════════════
   3. CHAT, COLLAB BAR, VOICE LOUNGE, GROUPS, PROFILES & STORIES ICONS
   ═══════════════════════════════════════════════════════════════════════════ */

export function ChecklistSquareIcon({ size = 14, className = "" }: IconProps) {
  return (
    <svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.9" strokeLinecap="round" strokeLinejoin="round" className={className} aria-hidden="true">
      <rect x="3.5" y="3.5" width="17" height="17" rx="4" fill="currentColor" fillOpacity="0.14" />
      <path d="m8.5 12.2 2.4 2.4 4.8-5" />
    </svg>
  );
}

export function PaletteBoardIcon({ size = 14, className = "" }: IconProps) {
  return (
    <svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.85" strokeLinecap="round" strokeLinejoin="round" className={className} aria-hidden="true">
      <path d="M12 3a9 9 0 0 0 0 18c1.5 0 2.5-1 2.5-2.3 0-.6-.2-1.1-.6-1.5-.4-.4-.5-1-.5-1.5 0-1.2 1-2.2 2.2-2.2H17a4 4 0 0 0 4-4c0-3.6-4-6.5-9-6.5Z" fill="currentColor" fillOpacity="0.14" />
      <circle cx="8" cy="10.5" r="1" fill="currentColor" />
      <circle cx="11.5" cy="7.5" r="1" fill="currentColor" />
      <circle cx="15.5" cy="9.5" r="1" fill="currentColor" />
    </svg>
  );
}

export function TrophyCupIcon({ size = 14, className = "" }: IconProps) {
  return (
    <svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.85" strokeLinecap="round" strokeLinejoin="round" className={className} aria-hidden="true">
      <path d="M7.5 4h9v5.2a4.5 4.5 0 0 1-9 0V4Z" fill="currentColor" fillOpacity="0.16" />
      <path d="M7.5 6H5a2 2 0 0 0 0 4h2.5m9-4H19a2 2 0 0 1 0 4h-2.5M12 13.7V18m-3.8 2h7.6" />
    </svg>
  );
}

export function ArcadePadIcon({ size = 14, className = "" }: IconProps) {
  return (
    <svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.85" strokeLinecap="round" strokeLinejoin="round" className={className} aria-hidden="true">
      <rect x="2.5" y="6.5" width="19" height="11" rx="5.5" fill="currentColor" fillOpacity="0.14" />
      <path d="M7 12h4M9 10v4" />
      <circle cx="15.2" cy="11" r="1" fill="currentColor" />
      <circle cx="17.5" cy="13" r="1" fill="currentColor" />
    </svg>
  );
}

export function CloseXIcon({ size = 14, className = "" }: IconProps) {
  return (
    <svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round" className={className} aria-hidden="true">
      <path d="M18 6 6 18M6 6l12 12" />
    </svg>
  );
}

export function CheckMarkIcon({ size = 13, className = "" }: IconProps) {
  return (
    <svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.4" strokeLinecap="round" strokeLinejoin="round" className={className} aria-hidden="true">
      <path d="M20 6 9 17l-5-5" />
    </svg>
  );
}

export function LockClosedIcon({ size = 14, className = "" }: IconProps) {
  return (
    <svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.9" strokeLinecap="round" strokeLinejoin="round" className={className} aria-hidden="true">
      <rect x="4.5" y="11" width="15" height="10" rx="2.5" fill="currentColor" fillOpacity="0.16" />
      <path d="M8 11V7.5a4 4 0 0 1 8 0V11" />
    </svg>
  );
}

export function ShieldModIcon({ size = 14, className = "" }: IconProps) {
  return (
    <svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.9" strokeLinecap="round" strokeLinejoin="round" className={className} aria-hidden="true">
      <path d="M12 3 4.5 6.2v5.3c0 5 3.2 8.4 7.5 9.8 4.3-1.4 7.5-4.8 7.5-9.8V6.2L12 3Z" fill="currentColor" fillOpacity="0.15" />
    </svg>
  );
}

export function CalendarEventIcon({ size = 14, className = "" }: IconProps) {
  return (
    <svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.9" strokeLinecap="round" strokeLinejoin="round" className={className} aria-hidden="true">
      <rect x="3.5" y="5" width="17" height="15.5" rx="2.8" fill="currentColor" fillOpacity="0.12" />
      <path d="M8 3v3.5M16 3v3.5M3.5 9.5h17" />
    </svg>
  );
}

export function MicMutedIcon({ size = 14, className = "" }: IconProps) {
  return (
    <svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.9" strokeLinecap="round" strokeLinejoin="round" className={className} aria-hidden="true">
      <path d="m3 3 18 18M9 9v2a3 3 0 0 0 5.1 2.1M15 9.3V5.5a3 3 0 0 0-5.7-1.3" />
      <path d="M5.5 10.5a6.5 6.5 0 0 0 11.4 4.2M12 17v4.5M8.5 21.5h7" />
    </svg>
  );
}

export function DeafenOffIcon({ size = 14, className = "" }: IconProps) {
  return (
    <svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.9" strokeLinecap="round" strokeLinejoin="round" className={className} aria-hidden="true">
      <path d="M4 14v-2a8 8 0 0 1 13.5-5.8M20 14v-2a8 8 0 0 0-.8-3.5" />
      <rect x="3" y="13" width="4" height="6.5" rx="1.8" />
      <rect x="17" y="13" width="4" height="6.5" rx="1.8" />
      <path d="m3 3 18 18" />
    </svg>
  );
}

export function ScreenShareIcon({ size = 14, className = "" }: IconProps) {
  return (
    <svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.9" strokeLinecap="round" strokeLinejoin="round" className={className} aria-hidden="true">
      <rect x="3" y="4" width="18" height="12.5" rx="2.3" fill="currentColor" fillOpacity="0.14" />
      <path d="M8.5 20h7M12 16.5V20M12 13V8m0 0-2.5 2.5M12 8l2.5 2.5" />
    </svg>
  );
}

export function SoundSfxIcon({ size = 14, className = "" }: IconProps) {
  return (
    <svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.9" strokeLinecap="round" strokeLinejoin="round" className={className} aria-hidden="true">
      <path d="M11 5 6 9H2.5v6H6l5 4V5Z" fill="currentColor" fillOpacity="0.16" />
      <path d="M15.5 8.8a4.8 4.8 0 0 1 0 6.4M18.8 6a8.8 8.8 0 0 1 0 12" />
    </svg>
  );
}

export function CrownOwnerIcon({ size = 13, className = "" }: IconProps) {
  return (
    <svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.9" strokeLinecap="round" strokeLinejoin="round" className={className} aria-hidden="true">
      <path d="m3.5 18 1.5-10 5 4 2-6 2 6 5-4 1.5 10h-17Z" fill="currentColor" fillOpacity="0.28" />
    </svg>
  );
}

export function StarBadgeIcon({ size = 13, className = "" }: IconProps) {
  return (
    <svg width={size} height={size} viewBox="0 0 24 24" fill="currentColor" className={className} aria-hidden="true">
      <path d="m12 2.8 2.8 5.7 6.3.9-4.55 4.44 1.07 6.26L12 17.15 6.38 20.1l1.07-6.26L2.9 9.4l6.3-.9L12 2.8Z" />
    </svg>
  );
}

export function EyeViewsIcon({ size = 14, className = "" }: IconProps) {
  return (
    <svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.9" strokeLinecap="round" strokeLinejoin="round" className={className} aria-hidden="true">
      <path d="M2.5 12S6 5.5 12 5.5 21.5 12 21.5 12 18 18.5 12 18.5 2.5 12 2.5 12Z" />
      <circle cx="12" cy="12" r="2.8" fill="currentColor" fillOpacity="0.25" />
    </svg>
  );
}

export function CameraStoryIcon({ size = 14, className = "" }: IconProps) {
  return (
    <svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.9" strokeLinecap="round" strokeLinejoin="round" className={className} aria-hidden="true">
      <path d="M4 7.5h3l1.6-2h6.8l1.6 2h3A1.8 1.8 0 0 1 21.8 9.3v8.9A1.8 1.8 0 0 1 20 20H4a1.8 1.8 0 0 1-1.8-1.8V9.3A1.8 1.8 0 0 1 4 7.5Z" />
      <circle cx="12" cy="13.5" r="3.4" fill="currentColor" fillOpacity="0.2" />
    </svg>
  );
}

export function PenComposeIcon({ size = 14, className = "" }: IconProps) {
  return (
    <svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.9" strokeLinecap="round" strokeLinejoin="round" className={className} aria-hidden="true">
      <path d="M16.5 3.5a2.1 2.1 0 0 1 3 3L8 18l-4 1 1-4L16.5 3.5Z" />
    </svg>
  );
}

export function FlagReportIcon({ size = 14, className = "" }: IconProps) {
  return (
    <svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.9" strokeLinecap="round" strokeLinejoin="round" className={className} aria-hidden="true">
      <path d="M5 21V4m0 1h12l-2 4 2 4H5" />
    </svg>
  );
}

export function CakeBirthdayIcon({ size = 13, className = "" }: IconProps) {
  return (
    <svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.9" strokeLinecap="round" strokeLinejoin="round" className={className} aria-hidden="true">
      <rect x="3.5" y="11" width="17" height="9.5" rx="2.2" fill="currentColor" fillOpacity="0.16" />
      <path d="M3.5 15.5c2 1.2 4-1.2 6 0s3 1.2 5 0 4-1.2 6 0M12 6.5V11M12 3.5c.8 1 .8 2 0 2.5-.8-.5-.8-1.5 0-2.5Z" />
    </svg>
  );
}

export function ThoughtStatusIcon({ size = 14, className = "" }: IconProps) {
  return (
    <svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.85" strokeLinecap="round" strokeLinejoin="round" className={className} aria-hidden="true">
      <path d="M7.5 16.5h9a4 4 0 0 0 .5-7.96A5.2 5.2 0 0 0 7.2 7.5a3.8 3.8 0 0 0 .3 9Z" fill="currentColor" fillOpacity="0.16" />
      <circle cx="6" cy="19.5" r="1.1" fill="currentColor" stroke="none" />
      <circle cx="3.8" cy="21.2" r="0.75" fill="currentColor" stroke="none" />
    </svg>
  );
}

/* ═══════════════════════════════════════════════════════════════════════════
   4. VECTOR BURST & AMBIENT PARTICLES (replaces text glyphs in animations)
   ═══════════════════════════════════════════════════════════════════════════ */

export function ClockTimerIcon({ size = 14, className = "" }: IconProps) {
  return (
    <svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.9" strokeLinecap="round" strokeLinejoin="round" className={className} aria-hidden="true">
      <circle cx="12" cy="12" r="9" fill="currentColor" fillOpacity="0.14" />
      <path d="M12 7v5l3.5 2" />
    </svg>
  );
}

export function VectorParticleShape({
  variant,
  size = 13,
  color,
  className = "",
}: {
  variant: "star" | "bolt" | "heart" | "petal" | "droplet" | "diamond";
  size?: number;
  color?: string;
  className?: string;
}) {
  switch (variant) {
    case "bolt":
      return (
        <svg width={size} height={size} viewBox="0 0 24 24" fill={color ?? "#fbbf24"} className={className} aria-hidden="true">
          <path d="M13.5 2 5 13h6l-1.5 9L19 11h-6l.5-9Z" />
        </svg>
      );
    case "heart":
      return (
        <svg width={size} height={size} viewBox="0 0 24 24" fill={color ?? "#f472b6"} className={className} aria-hidden="true">
          <path d="M12 20.5s-8-4.8-8-10.8a4.5 4.5 0 0 1 8-2.9 4.5 4.5 0 0 1 8 2.9c0 6-8 10.8-8 10.8Z" />
        </svg>
      );
    case "petal":
      return (
        <svg width={size} height={size} viewBox="0 0 24 24" fill={color ?? "#fbcfe8"} className={className} aria-hidden="true">
          <path d="M12 3c4.5 3.2 6.5 7.8 4.8 12.2-1.2 3-3.2 4.8-4.8 3.3-1.6 1.5-3.6-.3-4.8-3.3C5.5 10.8 7.5 6.2 12 3Z" />
        </svg>
      );
    case "droplet":
      return (
        <svg width={size} height={size} viewBox="0 0 24 24" fill={color ?? "#38bdf8"} className={className} aria-hidden="true">
          <path d="M12 3c3.5 5 6 8.2 6 11.5a6 6 0 0 1-12 0C6 11.2 8.5 8 12 3Z" />
        </svg>
      );
    case "diamond":
      return (
        <svg width={size} height={size} viewBox="0 0 24 24" fill={color ?? "#c084fc"} className={className} aria-hidden="true">
          <path d="M12 2.5 20.5 12 12 21.5 3.5 12 12 2.5Z" />
        </svg>
      );
    case "star":
    default:
      return (
        <svg width={size} height={size} viewBox="0 0 24 24" fill={color ?? "#fde047"} className={className} aria-hidden="true">
          <path d="m12 2 2.4 6.8L21.2 12l-6.8 3.2L12 22l-2.4-6.8L2.8 12l6.8-3.2L12 2Z" />
        </svg>
      );
  }
}
