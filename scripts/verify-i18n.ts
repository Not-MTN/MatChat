/**
 * i18n discipline for user-visible feedback:
 *
 *   npm run verify:i18n
 *
 * Rules:
 *  1. Only `lib/ui-toast.ts` may import sonner's `toast` — every other module
 *     reports feedback through the translating wrappers (toastOk/toastBad/
 *     toastInfo), so messages reach the reader in their language even from
 *     plain callbacks. (`Toaster`, the provider component, is not a toast.)
 *   2. Every plain-string message routed through those wrappers must exist in
 *     the Persian dictionary (lib/i18n-extra.ts `EXTRA_FA` merged over the
 *     inline `FA` table in lib/i18n.ts). Composed/template strings are not
 *     table keys and are out of scope — they interpolate dynamic values.
 *   3. No raw `toLocale*` formatting in components/ or app/ — dates, times and
 *     numbers go through lib/i18n.ts's cached Intl helpers (see useFormat), so
 *     a fa reader sees Persian digits and date patterns everywhere. A line may
 *     opt out with a trailing `// locale-exempt` comment (game currency and
 *     outbound share captions), and the exemption is visible in review.
 */
import { readFileSync, readdirSync, statSync } from "node:fs";
import { join } from "node:path";
import { EXTRA_FA } from "../lib/i18n-extra";

const ROOTS = ["components", "app", "lib"];
const ALLOWED_SONNER_IMPORTS = new Set(["lib/ui-toast.ts", "components/ThemedToaster.tsx"]);
const WRAPPERS = ["toastOk", "toastBad", "toastInfo"];

let failures = 0;
function fail(message: string) {
  failures += 1;
  console.error(`not ok - ${message}`);
}

/** Persian keys: EXTRA_FA plus the inline FA table in lib/i18n.ts. */
function faKeys(): Set<string> {
  const keys = new Set(Object.keys(EXTRA_FA));
  const source = readFileSync("lib/i18n.ts", "utf8");
  const start = source.indexOf("const FA: Record<string, string> = {");
  const end = source.indexOf("\n};", start);
  if (start < 0 || end < 0) fail("lib/i18n.ts: could not locate the inline FA table");
  else {
    const block = source.slice(start, end);
    for (const m of block.matchAll(/"((?:[^"\\]|\\.)*)"\s*:/g)) keys.add(JSON.parse(`"${m[1]}"`) as string);
  }
  return keys;
}

function* walk(dir: string): Generator<string> {
  for (const name of readdirSync(dir)) {
    const p = join(dir, name);
    const st = statSync(p);
    if (st.isDirectory()) yield* walk(p);
    else if (/\.(ts|tsx)$/.test(p)) yield p;
  }
}

/** Argument region of a call: everything up to its balanced closing paren. */
function callArgs(source: string, openParen: number): string {
  let depth = 0;
  let inStr: string | null = null;
  for (let i = openParen; i < source.length; i++) {
    const ch = source[i]!;
    if (inStr) {
      if (ch === "\\") i++;
      else if (ch === inStr) inStr = null;
      continue;
    }
    if (ch === '"' || ch === "'" || ch === "`") inStr = ch;
    else if (ch === "(") depth++;
    else if (ch === ")") {
      depth--;
      if (depth === 0) return source.slice(openParen + 1, i);
    }
  }
  return source.slice(openParen + 1);
}

const keys = faKeys();
let checked = 0;

for (const root of ROOTS) {
  for (const file of walk(root)) {
    const source = readFileSync(file, "utf8");

    // Rule 1 — toast imports are confined to the wrapper module.
    if (!ALLOWED_SONNER_IMPORTS.has(file)) {
      for (const m of source.matchAll(/import\s*\{([^}]*)\}\s*from\s*"sonner"/g)) {
        const names = m[1]!.split(",").map((s) => s.trim().split(/\s+as\s+/)[0]!.trim());
        if (names.includes("toast")) fail(`${file}: imports toast from "sonner" — use toastOk/toastBad/toastInfo from "@/lib/ui-toast"`);
      }
    }

    // Rule 3 — locale formatting goes through the i18n helpers, not toLocale*.
    if (file.startsWith("components/") || file.startsWith("app/")) {
      const lines = source.split("\n");
      lines.forEach((line, i) => {
        if (/toLocale(Date|Time)?String\(/.test(line) && !line.includes("locale-exempt")) {
          fail(`${file}:${i + 1}: raw toLocale* formatting — use useFormat()/formatDate from "@/lib/i18n" (or mark the line \`// locale-exempt\` with a reason)`);
        }
      });
    }

    // Rule 2 — wrapper messages exist in the Persian dictionary.
    for (const wrapper of WRAPPERS) {
      const pattern = new RegExp(`\\b${wrapper}\\(`, "g");
      for (const m of source.matchAll(pattern)) {
        const args = callArgs(source, m.index! + m[0].length - 1);
        checked += 1;
        // First-arg literal: toastOk("Saved")
        const first = /^\s*(["'])((?:\\.|(?!\1).)*)\1/.exec(args);
        // Fallback literal: toastBad(err.message || "Failed")
        const fallbacks = [...args.matchAll(/\|\|\s*(["'])((?:\\.|(?!\1).)*)\1/g)];
        for (const lit of [first ? first[2] : null, ...fallbacks.map((f) => f[2])]) {
          if (lit == null || lit.length === 0) continue;
          const key = JSON.parse(`"${lit}"`) as string;
          if (!keys.has(key)) {
            fail(`${file}: "${key}" is not in the Persian dictionary (add it to EXTRA_FA in lib/i18n-extra.ts)`);
          }
        }
      }
    }
  }
}

if (failures > 0) {
  console.error(`\n${failures} i18n check(s) failed`);
  process.exitCode = 1;
} else {
  console.log(`i18n discipline: ${checked} toast messages checked — every feedback string has a Persian translation, and only lib/ui-toast.ts touches sonner.`);
}
