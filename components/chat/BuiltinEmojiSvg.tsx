"use client";

import React from "react";

type Palette = {
  bg1: string;
  bg2: string;
  fg1: string;
  fg2: string;
  accent: string;
};

const PALETTES: Record<string, Palette> = {
  fire: { bg1: "#450a0a", bg2: "#9a3412", fg1: "#fb923c", fg2: "#fde047", accent: "#ef4444" },
  cyber: { bg1: "#1e1b4b", bg2: "#4c1d95", fg1: "#38bdf8", fg2: "#c084fc", accent: "#f472b6" },
  gold: { bg1: "#422006", bg2: "#78350f", fg1: "#fde047", fg2: "#f59e0b", accent: "#fffbeb" },
  gem: { bg1: "#082f49", bg2: "#1e3a8a", fg1: "#67e8f9", fg2: "#38bdf8", accent: "#e0f2fe" },
  rose: { bg1: "#4c0519", bg2: "#831843", fg1: "#fb7185", fg2: "#f472b6", accent: "#ffe4e6" },
  mint: { bg1: "#022c22", bg2: "#065f46", fg1: "#34d399", fg2: "#a7f3d0", accent: "#ecfdf5" },
  violet: { bg1: "#2e1065", bg2: "#581c87", fg1: "#e879f9", fg2: "#a855f7", accent: "#fae8ff" },
};

function pickPalette(code: string): Palette {
  if (/fire|boom|heart_fire|bolt|100/.test(code)) return PALETTES.fire!;
  if (/star|crown|trophy|medal|magic/.test(code)) return PALETTES.gold!;
  if (/diamond|disco|sob|eyes|robot/.test(code)) return PALETTES.gem!;
  if (/heart|unicorn|finger_heart|heart_hands|party/.test(code)) return PALETTES.rose!;
  if (/alien|fox|coffee|bullseye/.test(code)) return PALETTES.mint!;
  if (/ghost|devil|mindblown|fireworks|rainbow/.test(code)) return PALETTES.violet!;
  return PALETTES.cyber!;
}

/**
 * Multi-layered vector SVG art for built-in MatChat Nitro & Telegram 3D Gems custom emojis.
 * Scales crisply from 16px inline status badges up to 44px Jumboji with zero OS font variance.
 */
export function BuiltinEmojiSvg({
  shortcode,
  size = 24,
}: {
  shortcode: string;
  size?: number;
}) {
  const code = shortcode.toLowerCase();
  const pal = pickPalette(code);
  const uid = `ce-${code.replace(/[^a-z0-9]/g, "")}`;

  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 32 32"
      fill="none"
      aria-hidden="true"
      className=" block shrink-0 select-none overflow-visible"
    >
      <defs>
        <linearGradient id={`${uid}-bg`} x1="0" y1="0" x2="32" y2="32" gradientUnits="userSpaceOnUse">
          <stop offset="0%" stopColor={pal.bg1} />
          <stop offset="100%" stopColor={pal.bg2} />
        </linearGradient>
        <linearGradient id={`${uid}-fg`} x1="6" y1="5" x2="26" y2="28" gradientUnits="userSpaceOnUse">
          <stop offset="0%" stopColor={pal.fg2} />
          <stop offset="100%" stopColor={pal.fg1} />
        </linearGradient>
      </defs>

      {/* Glossy squircle tile */}
      <rect x="1.5" y="1.5" width="29" height="29" rx="8.5" fill={`url(#${uid}-bg)`} stroke={pal.fg1} strokeOpacity="0.42" strokeWidth="1.2" />
      <path d="M5 5.5C9.5 3.4 22.5 3.4 27 5.5" stroke="#ffffff" strokeOpacity="0.22" strokeWidth="1.4" strokeLinecap="round" />

      {renderMotif(code, `url(#${uid}-fg)`, pal)}
    </svg>
  );
}

function renderMotif(code: string, grad: string, pal: Palette) {
  if (code.includes("fire") && !code.includes("heart") && !code.includes("fireworks")) {
    return (
      <g>
        <path
          d="M16.5 5.5c.6 4.4-2.4 6.8-4.2 9.1-2 2.5-2.8 4.6-2.8 7a6.8 6.8 0 0 0 13.6 0c0-4-2.2-7.1-4.2-9.2-.5 2.1-1.7 3.2-3 3.6 1-2.8 1.8-6.3.6-10.5Z"
          fill={grad}
        />
        <path
          d="M16.3 25.2a3.1 3.1 0 0 0 3.1-3.1c0-1.7-1.3-2.9-2.5-4-.5 1.1-1.3 1.2-2 1.2-.8 0-1.7 1.2-1.7 2.8 0 1.7 1.4 3.1 3.1 3.1Z"
          fill="#fffbeb"
        />
      </g>
    );
  }

  if (code.includes("boost") || code.includes("rocket")) {
    return (
      <g>
        <path d="M23.5 8.5c-4.5-.6-8.8 1.6-11.5 4.8l-3.2.7-2.3 2.5 3.8 1.2 3.2 3.2 1.2 3.8 2.5-2.3.7-3.2c3.2-2.7 5.4-7 4.6-10.7Z" fill={grad} />
        <circle cx="18.2" cy="13.8" r="2.1" fill={pal.bg1} stroke="#fff" strokeWidth="1.2" />
        <path d="M9.5 22.5c-1.8.4-3.2 1.8-3.5 3.5 1.7-.3 3.1-1.7 3.5-3.5Z" fill="#fde047" />
      </g>
    );
  }

  if (code.includes("bolt")) {
    return (
      <path d="M18.2 5 8.8 17h6.4l-1.8 10 9.8-12h-6.4L18.2 5Z" fill={grad} stroke="#fffbeb" strokeWidth="0.9" strokeLinejoin="round" />
    );
  }

  if (code.includes("diamond")) {
    return (
      <g>
        <path d="M10 7.5h12l4.5 6.2L16 25.5 5.5 13.7 10 7.5Z" fill={grad} stroke="#e0f2fe" strokeWidth="1" strokeLinejoin="round" />
        <path d="M5.5 13.7h21M16 25.5l-3.8-11.8L16 7.5l3.8 6.2L16 25.5Z" stroke="#ffffff" strokeOpacity="0.55" strokeWidth="1" strokeLinejoin="round" />
      </g>
    );
  }

  if (code.includes("crown")) {
    return (
      <g>
        <path d="m6 22.5 1.8-11.5 5.4 4.6L16 8.5l2.8 7.1 5.4-4.6L26 22.5H6Z" fill={grad} stroke="#fffbeb" strokeWidth="1" strokeLinejoin="round" />
        <circle cx="16" cy="18.5" r="1.4" fill="#ef4444" />
        <circle cx="11" cy="19" r="1.1" fill="#38bdf8" />
        <circle cx="21" cy="19" r="1.1" fill="#38bdf8" />
      </g>
    );
  }

  if (code.includes("trophy") || code.includes("medal")) {
    return (
      <g>
        <path d="M10.5 7.5h11v6.2a5.5 5.5 0 0 1-11 0V7.5Z" fill={grad} />
        <path d="M10.5 9.5H7.8a2.2 2.2 0 0 0 0 4.4h2.7m11-4.4h2.7a2.2 2.2 0 0 1 0 4.4h-2.7M16 19.2v4.3M11.8 24h8.4" stroke={pal.fg2} strokeWidth="1.8" strokeLinecap="round" />
        <path d="m16 10.2.9 1.9 2.1.3-1.5 1.4.4 2.1-1.9-1-1.9 1 .4-2.1-1.5-1.4 2.1-.3.9-1.9Z" fill="#fffbeb" />
      </g>
    );
  }

  if (code.includes("heart")) {
    return (
      <g>
        <path d="M16 24.8s-9.2-5.4-9.2-11.8a5 5 0 0 1 9.2-2.8 5 5 0 0 1 9.2 2.8c0 6.4-9.2 11.8-9.2 11.8Z" fill={grad} />
        <path d="M11.2 11.2a2.6 2.6 0 0 1 2.4-1.5" stroke="#fff" strokeOpacity="0.65" strokeWidth="1.4" strokeLinecap="round" />
        {code.includes("fire") && (
          <path d="M16 5.2c1.4 2 2.2 3.5 1.2 5.2-1-.6-1.8-.4-2.4.4-.6-1.8-.1-3.8 1.2-5.6Z" fill="#fde047" />
        )}
      </g>
    );
  }

  if (code.includes("star") || code.includes("sparkle") || code.includes("magic") || code.includes("fireworks")) {
    return (
      <g>
        <path d="m16 5.5 2.7 6.8 6.8 2.7-6.8 2.7L16 24.5l-2.7-6.8-6.8-2.7 6.8-2.7L16 5.5Z" fill={grad} />
        <circle cx="23.5" cy="8.5" r="1.5" fill="#fffbeb" />
        <circle cx="8.5" cy="22.5" r="1.2" fill={pal.accent} />
      </g>
    );
  }

  if (code.includes("100")) {
    return (
      <g>
        <text x="16" y="19.5" textAnchor="middle" fill={grad} fontSize="11.5" fontWeight="900" fontFamily="system-ui, sans-serif">
          100
        </text>
        <path d="M7.5 23.2c5.2-1.6 11.8-1.6 17 0" stroke="#fde047" strokeWidth="2" strokeLinecap="round" />
      </g>
    );
  }

  if (code.includes("eyes")) {
    return (
      <g>
        <ellipse cx="11.5" cy="16" rx="4.2" ry="6" fill="#f8fafc" />
        <ellipse cx="20.5" cy="16" rx="4.2" ry="6" fill="#f8fafc" />
        <circle cx="10" cy="16.2" r="2.3" fill="#0f172a" />
        <circle cx="19" cy="16.2" r="2.3" fill="#0f172a" />
        <circle cx="9.3" cy="15.2" r="0.8" fill="#ffffff" />
        <circle cx="18.3" cy="15.2" r="0.8" fill="#ffffff" />
      </g>
    );
  }

  if (code.includes("notes") || code.includes("dancer") || code.includes("disco")) {
    return (
      <g>
        <path d="M12.5 22V9.5l10-2.2V19.8" stroke={grad} strokeWidth="2.4" strokeLinecap="round" strokeLinejoin="round" />
        <circle cx="10" cy="22" r="3" fill={grad} />
        <circle cx="20" cy="19.8" r="3" fill={grad} />
        <circle cx="23.5" cy="24" r="1.1" fill="#fff" fillOpacity="0.7" />
      </g>
    );
  }

  if (code.includes("ghost") || code.includes("skull") || code.includes("alien") || code.includes("robot")) {
    return (
      <g>
        <path d="M9 15a7 7 0 0 1 14 0v9l-2.3-1.8-2.4 1.8-2.3-1.8-2.3 1.8-2.4-1.8L9 24v-9Z" fill={grad} />
        <circle cx="13.3" cy="14.8" r="1.6" fill="#0f172a" />
        <circle cx="18.7" cy="14.8" r="1.6" fill="#0f172a" />
        <path d="M13.8 18.8c1.4 1 3 .9 4.4 0" stroke="#0f172a" strokeWidth="1.5" strokeLinecap="round" />
      </g>
    );
  }

  if (code.includes("cat") || code.includes("fox") || code.includes("unicorn")) {
    return (
      <g>
        <path d="M8.5 13.5 7.5 7l5.2 3.2h6.6L24.5 7l-1 6.5a7.8 7.8 0 1 1-15 0Z" fill={grad} />
        <circle cx="13" cy="16" r="1.4" fill="#0f172a" />
        <circle cx="19" cy="16" r="1.4" fill="#0f172a" />
        <path d="M14.5 19c.9.9 2.1.9 3 0" stroke="#0f172a" strokeWidth="1.5" strokeLinecap="round" />
      </g>
    );
  }

  if (code.includes("coffee")) {
    return (
      <g>
        <path d="M8.5 13h11.5v4.5a5.5 5.5 0 0 1-5.5 5.5h-.5a5.5 5.5 0 0 1-5.5-5.5V13Z" fill={grad} />
        <path d="M20 14.5h1.8a2.2 2.2 0 0 1 0 4.4H20M11.8 7.5c0 1.5 1.2 1.8 1.2 3.2M16.2 7.5c0 1.5 1.2 1.8 1.2 3.2" stroke={pal.fg2} strokeWidth="1.7" strokeLinecap="round" />
      </g>
    );
  }

  if (code.includes("bullseye")) {
    return (
      <g>
        <circle cx="16" cy="16" r="8.5" stroke={grad} strokeWidth="2.2" />
        <circle cx="16" cy="16" r="4.8" stroke="#fff" strokeOpacity="0.8" strokeWidth="2" />
        <circle cx="16" cy="16" r="2" fill={pal.fg2} />
      </g>
    );
  }

  if (code.includes("rainbow")) {
    return (
      <g>
        <path d="M6.5 22a9.5 9.5 0 0 1 19 0" stroke="#f43f5e" strokeWidth="2.4" strokeLinecap="round" />
        <path d="M9.2 22a6.8 6.8 0 0 1 13.6 0" stroke="#fbbf24" strokeWidth="2.4" strokeLinecap="round" />
        <path d="M11.9 22a4.1 4.1 0 0 1 8.2 0" stroke="#38bdf8" strokeWidth="2.4" strokeLinecap="round" />
      </g>
    );
  }

  // Expressive Nitro / Gem character orb default (party, cool, mindblown, sob, devil, salute, melting)
  return (
    <g>
      <circle cx="16" cy="16.5" r="8.5" fill={grad} />
      {code.includes("cool") ? (
        <path d="M9.5 14.2h5.5l1-1 1 1h5.5v2.4a2.6 2.6 0 0 1-2.6 2.6h-1.8a2.2 2.2 0 0 1-2.1-1.6 2.2 2.2 0 0 1-2.1 1.6h-1.8a2.6 2.6 0 0 1-2.6-2.6v-2.4Z" fill="#0f172a" />
      ) : (
        <>
          <circle cx="13" cy="15" r="1.4" fill="#0f172a" />
          <circle cx="19" cy="15" r="1.4" fill="#0f172a" />
        </>
      )}
      {code.includes("sob") ? (
        <>
          <path d="M13 17v5.5M19 17v5.5" stroke="#38bdf8" strokeWidth="2" strokeLinecap="round" />
          <path d="M13.5 20.5c1.5-1.2 3.5-1.2 5 0" stroke="#0f172a" strokeWidth="1.5" strokeLinecap="round" />
        </>
      ) : (
        <path d="M12.8 19.2c1.8 1.6 4.6 1.6 6.4 0" stroke="#0f172a" strokeWidth="1.6" strokeLinecap="round" />
      )}
    </g>
  );
}
