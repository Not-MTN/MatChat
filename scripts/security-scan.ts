/**
 * Static security scan.
 *
 *   npm run audit:security
 *
 * Cheap, boring, and worth having in CI because it fails on the classes of
 * mistakes that a review stops catching after the third refactor: a fallback
 * secret, a token in a log line, `dangerouslySetInnerHTML` fed by user content,
 * a cookie without `secure`, an URL fetched without validating where it points.
 *
 * Each rule reports the file and line so the fix is obvious; every rule also
 * states WHY, because a scan nobody understands gets silenced within a month.
 */
import { readFileSync, readdirSync, statSync } from "node:fs";
import { join, relative } from "node:path";

const ROOT = process.cwd();
const SCAN_DIRS = ["app", "lib", "components", "scripts", "db"];
const IGNORE = /(node_modules|\.next|dist|\.data|_dbg)/;

/**
 * Remove quoted string literals from a line, so pattern rules can match on the
 * CODE rather than on prose that happens to contain the word "password" or a
 * variable name inside a log message. Without this, every honest log line that
 * says "password" is a finding and the real ones drown.
 */
function withoutStrings(line: string): string {
  return line
    .replace(/"(?:[^"\\]|\\.)*"/g, '""')
    .replace(/'(?:[^'\\]|\\.)*'/g, "''")
    .replace(/`(?:[^`\\]|\\.)*`/g, "``");
}

type Rule = {
  id: string;
  pattern: RegExp;
  why: string;
  /** Files where the pattern is legitimate (self-documenting allowlist). */
  allow?: (file: string) => boolean;
  /** Match against the line with string literals removed (log-content rules). */
  codeOnly?: boolean;
  /** Skip client components: they can only reach same-origin endpoints. */
  skipClientComponents?: boolean;
};

const RULES: Rule[] = [
  {
    id: "fallback-secret",
    // `SECRET || "literal"` is how a deployment ends up signing sessions with a
    // value that is public on GitHub.
    pattern: /(SECRET|_KEY|TOKEN|PASSWORD|SALT)\s*(?:\|\||\?\?)\s*["'`][^"'`]{6,}["'`]/,
    why: "a hardcoded fallback for a secret; production must fail closed instead (see lib/secrets.ts)",
    allow: (f) => f.startsWith("scripts/") || f.startsWith("lib/secrets.ts"),
  },
  {
    id: "secret-in-repo",
    // Long high-entropy literals that look like live credentials.
    pattern: /["'](sk-(?:live|proj|ant)[A-Za-z0-9]{18,}|blob_[A-Za-z0-9_]{20,}|ghp_[A-Za-z0-9]{20,}|AKIA[0-9A-Z]{16}|xkeysib-[a-f0-9]{16}-[A-Za-z0-9]{24})["']/,
    why: "looks like a real provider credential committed to the repository — rotate it and remove it",
    allow: (f) => f.startsWith("scripts/"),
  },
  {
    id: "token-in-log",
    // The recovery flows are the one place this app handles single-use
    // credentials; a console.log that includes them turns the app log into a
    // password reset.
    pattern: /console\.(?:log|info|warn|error)\([^)]*,\s*(?:\w*(?:resetToken|verifyToken|verificationToken|jwt|jwtPayload|sessionToken)|token)\b/i,
    why: "passes a credential-bearing variable into a log call; logs are retained and shipped",
    allow: (f) => f.startsWith("scripts/"),
    codeOnly: true,
  },
  {
    id: "password-in-log",
    pattern: /console\.(?:log|info|warn|error)\([^)]*,\s*\w*(?:password|passphrase)\w*\b/i,
    why: "passes a password variable into a log call",
    allow: (f) => f.startsWith("scripts/"),
    codeOnly: true,
  },
  {
    id: "cookie-without-secure",
    // cookies.set / Set-Cookie with an explicit attribute object but no `secure`.
    pattern: /cookies\.set\(\s*[^,]+,\s*[^,]+,\s*\{(?![^}]*secure)[^}]*httpOnly[^}]*\}/,
    why: "a cookie set without `secure` can cross the wire in clear text",
    allow: (f) => f.startsWith("lib/two-step.ts") || f.includes("AuthShell"),
  },
  {
    id: "raw-html",
    // Flags the shapes that carry data — a camelCase identifier, a member
    // expression, a template literal, a string — and not an ALL-CAPS module
    // constant, which is a boot script or a style block written by hand. The
    // casing convention is the signal; it is also why the sanitizer functions are
    // named in lowercase and pass through this same gate.
    pattern: /dangerouslySetInnerHTML\s*=\s*\{\{\s*__html:\s*(?:[a-z_$][\w$]*\s*[.([]|[`"'])/,
    why: "unescaped, data-derived HTML into the DOM; route it through lib/sanitize-html.ts first",
  },
  {
    id: "sql-concat",
    pattern: /\$\{[^}]*(?:req\.|body\.|params\.|query\.|searchParams\.)/,
    why: "request data interpolated into a string near SQL-adjacent code — check it is parameterised",
    allow: (f) => !/db\/|queries/.test(f),
  },
  {
    id: "eval-or-function",
    pattern: /(?:^|[^.\w])(?:eval|new\s+Function)\s*\(/,
    why: "dynamic code execution",
    allow: (f) => f.startsWith("scripts/"),
  },
  {
    id: "child-process",
    pattern: /(?:execSync|execFile|spawn|exec)\s*\(\s*["'`][^"'`]*\$\{/,
    why: "shell command built from interpolation",
  },
  {
    id: "math-random-id",
    // Not crypto-random, so predictable: fine for a key in a list, never for a
    // token, invite code, or object key.
    pattern: /Math\.random\(\)[^;\n]*(?:token|secret|invite|code|key|password)/i,
    why: "Math.random is not a CSPRNG; use crypto.randomBytes/randomUUID for anything security-relevant",
    allow: (f) => /components\/|app\/\(app\)\/|hooks\//.test(f),
  },
  {
    id: "fetch-user-url",
    // SSRF: a server-side fetch of an address somebody else chose. The fix is not
    // "never fetch" — it is fetching through a helper that resolves and screens
    // the address (lib/link-preview.ts) or to a host the code itself picked
    // (the provider APIs in lib/storage.ts and lib/email.ts, whose *paths* may
    // carry user data but whose authority never does).
    pattern: /fetch\(\s*(?:url|target|href|input\.url|data\.url)\b/,
    why: "fetching a caller-supplied URL without a validated, private-address-filtered helper",
    allow: (f) =>
      f.startsWith("lib/link-preview.ts") ||
      f.startsWith("lib/storage.ts") ||
      // The mail transport POSTs to the provider endpoint it built from a fixed
      // table of hosts (lib/email.ts); nothing caller-supplied reaches the URL.
      f.startsWith("lib/email.ts") ||
      // The GIF proxy talks to api.giphy.com / tenor.googleapis.com only; the
      // user's query is a *path component*, never the authority.
      f.startsWith("app/api/gifs/route.ts"),
    skipClientComponents: true,
  },
  {
    id: "redirect-to-param",
    pattern: /redirect\(\s*(?:searchParams|params|query)\b|Location["']?\s*:\s*(?:searchParams|query)/,
    why: "open redirect: pass the value through safeRedirectTarget() first",
  },
];

function walk(dir: string): string[] {
  const out: string[] = [];
  let entries: string[] = [];
  try {
    entries = readdirSync(dir);
  } catch {
    return out;
  }
  for (const entry of entries) {
    const full = join(dir, entry);
    if (IGNORE.test(full)) continue;
    const st = statSync(full);
    if (st.isDirectory()) out.push(...walk(full));
    else if (/\.(ts|tsx|js|mjs)$/.test(entry)) out.push(full);
  }
  return out;
}

type Hit = { file: string; line: number; rule: Rule; text: string };
const hits: Hit[] = [];
let files = 0;

for (const dir of SCAN_DIRS) {
  for (const file of walk(join(ROOT, dir))) {
    files++;
    const rel = relative(ROOT, file).replace(/\\/g, "/");
    const source = readFileSync(file, "utf8");
    const isClientComponent = /^\s*["']use client["']/.test(source);
    const lines = source.split("\n");
    lines.forEach((text, i) => {
      if (text.trimStart().startsWith("*") || text.trimStart().startsWith("//")) return; // prose
      const suppressed = /audit: allow ([a-z-]+)/.exec(text);
      for (const rule of RULES) {
        if (rule.allow?.(rel)) continue;
        if (rule.skipClientComponents && isClientComponent) continue;
        if (suppressed && suppressed[1] === rule.id) continue;
        const subject = rule.codeOnly ? withoutStrings(text) : text;
        rule.pattern.lastIndex = 0;
        if (rule.pattern.test(subject)) hits.push({ file: rel, line: i + 1, rule, text: text.trim().slice(0, 120) });
      }
    });
  }
}

/* Repository-level checks that are not per-line patterns. */
const pkg = JSON.parse(readFileSync(join(ROOT, "package.json"), "utf8")) as { scripts?: Record<string, string> };
for (const [name, command] of Object.entries(pkg.scripts ?? {})) {
  if (/(SECRET|TOKEN|KEY)\s*=\s*["']?[A-Za-z0-9+/_-]{16,}/.test(command)) {
    hits.push({
      file: "package.json",
      line: 1,
      rule: {
        id: "secret-in-script",
        pattern: /$/,
        why: `"${name}" embeds a credential in a committed script; development must fall back to an ephemeral key instead`,
      },
      text: `${name}: ${command.slice(0, 100)}`,
    });
  }
}

// .env.example must document every variable the code reads, or a deploy silently
// runs with the feature off.
const envExample = (() => {
  try {
    return readFileSync(join(ROOT, ".env.example"), "utf8");
  } catch {
    return "";
  }
})();
const documented = new Set([...envExample.matchAll(/^([A-Z0-9_]+)=/gm)].map((m) => m[1]!));
/**
 * Set by the runtime, never by the operator — documenting them in .env.example
 * would invite someone to override a value the platform owns.
 */
const PLATFORM_VARS = new Set([
  "NODE_ENV",
  "NEXT_PHASE",
  "VERCEL",
  "VERCEL_URL",
  "VERCEL_BRANCH_URL",
  "VERCEL_PROJECT_PRODUCTION_URL",
  "VERCEL_ENV",
  "VERCEL_REGION",
  "PORT",
  "HOSTNAME",
]);
const referenced = new Set<string>();
for (const dir of ["app", "lib", "db", "scripts", "components"]) {
  for (const file of walk(join(ROOT, dir))) {
    const src = readFileSync(file, "utf8");
    for (const m of src.matchAll(/process\.env\.([A-Z0-9_]+)/g)) referenced.add(m[1]!);
  }
}
const optionalInExample = new Set(
  [...envExample.matchAll(/^#\s*([A-Z0-9_]+)=/gm)].map((m) => m[1]!)
);
const undocumented = [...referenced]
  .filter((name) => !documented.has(name) && !optionalInExample.has(name) && !PLATFORM_VARS.has(name))
  .sort();
if (envExample && undocumented.length) {
  hits.push({
    file: ".env.example",
    line: 1,
    rule: {
      id: "undocumented-env",
      pattern: /$/,
      why: `read by the code but absent from .env.example: ${undocumented.join(", ")}`,
    },
    text: `${undocumented.length} variable(s)`,
  });
}

console.log(`scanned ${files} files against ${RULES.length + 2} rules`);

if (hits.length) {
  console.error(`\n❌ ${hits.length} finding(s):`);
  const byRule = new Map<string, Hit[]>();
  for (const h of hits) byRule.set(h.rule.id, [...(byRule.get(h.rule.id) ?? []), h]);
  for (const [rule, list] of byRule) {
    console.error(`\n  ${rule}:`);
    for (const h of list) console.error(`    ${h.file}:${h.line}  ${h.text}\n        ↳ ${h.rule.why}`);
  }
  process.exit(1);
}
console.log("✅ no security scan findings");
