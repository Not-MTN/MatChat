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

/**
 * `probe` is a line the rule MUST match and `clean` is one it must NOT.
 *
 * A scanner whose regex has a typo reports "no findings" forever and is trusted more
 * than no scanner at all, so every pattern is required to prove it can fire — and, for
 * the rules whose false positives get them silenced, that it stays quiet on correct
 * code. The assertions run on every invocation, before any file is read.
 */
type Rule = {
  id: string;
  pattern: RegExp;
  probe: string;
  clean?: string;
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
    probe: "const secret = process.env.BETTER_AUTH_SECRET || \"dev-fallback-secret-value\";",
    clean: "const secret = process.env.BETTER_AUTH_SECRET;",
    // `SECRET || "literal"` is how a deployment ends up signing sessions with a
    // value that is public on GitHub.
    pattern: /(SECRET|_KEY|TOKEN|PASSWORD|SALT)\s*(?:\|\||\?\?)\s*["'`][^"'`]{6,}["'`]/,
    why: "a hardcoded fallback for a secret; production must fail closed instead (see lib/secrets.ts)",
    allow: (f) => f.startsWith("scripts/") || f.startsWith("lib/secrets.ts"),
  },
  {
    id: "secret-in-repo",
    probe: "const rw = \"blob_AbCdEfGhIjKlMnOpQrStUvWx\";",
    clean: "const name = \"blob_service\";",
    // Long high-entropy literals that look like live credentials.
    pattern: /["'](sk-(?:live|proj|ant)[A-Za-z0-9]{18,}|blob_[A-Za-z0-9_]{20,}|ghp_[A-Za-z0-9]{20,}|AKIA[0-9A-Z]{16}|xkeysib-[a-f0-9]{16}-[A-Za-z0-9]{24})["']/,
    why: "looks like a real provider credential committed to the repository — rotate it and remove it",
    allow: (f) => f.startsWith("scripts/"),
  },
  {
    id: "token-in-log",
    probe: "logger.info(\"mail built\", token);",
    clean: "logger.info(\"mail built\", { code: \"mail_sent\", subject });",
    // The recovery flows are the one place this app handles single-use
    // credentials; a log line that includes them turns the app log into a
    // password reset. Matched on `console` AND `logger`: the second hardening pass
    // moved every server call onto the logger, and a scanner that only looked at
    // console would have been guarding a call site that no longer exists.
    pattern: /(?:console|logger)\.(?:log|info|warn|error|debug)\([^)]*,\s*(?:\w*(?:resetToken|verifyToken|verificationToken|jwt|jwtPayload|sessionToken)|token)\b/i,
    why: "passes a credential-bearing variable into a log call; logs are retained and shipped",
    allow: (f) => f.startsWith("scripts/"),
    codeOnly: true,
  },
  {
    id: "password-in-log",
    probe: "console.log(\"changed\", password);",
    clean: "console.log(\"changed\", { userId });",
    pattern: /(?:console|logger)\.(?:log|info|warn|error|debug)\([^)]*,\s*\w*(?:password|passphrase)\w*\b/i,
    why: "passes a password variable into a log call",
    allow: (f) => f.startsWith("scripts/"),
    codeOnly: true,
  },
  {
    id: "cookie-without-secure",
    probe: "res.cookies.set(TWO_STEP_COOKIE, value, { httpOnly: true, sameSite: \"lax\" });",
    clean: "res.cookies.set(TWO_STEP_COOKIE, value, { httpOnly: true, secure: production, sameSite: \"lax\" });",
    // cookies.set / Set-Cookie with an explicit attribute object but no `secure`.
    pattern: /cookies\.set\(\s*[^,]+,\s*[^,]+,\s*\{(?![^}]*secure)[^}]*httpOnly[^}]*\}/,
    why: "a cookie set without `secure` can cross the wire in clear text",
    allow: (f) => f.startsWith("lib/two-step.ts") || f.includes("AuthShell"),
  },
  {
    id: "raw-html",
    probe: "<div dangerouslySetInnerHTML={{ __html: payload.html }} />",
    clean: "<script dangerouslySetInnerHTML={{ __html: THEME_BOOT_SCRIPT }} />",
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
    probe: "const where = `id = '${params.id}'`;",
    clean: "const where = sql`id = ${viewer.id}`;",
    pattern: /\$\{[^}]*(?:req\.|body\.|params\.|query\.|searchParams\.)/,
    why: "request data interpolated into a string near SQL-adjacent code — check it is parameterised",
    allow: (f) => !/db\/|queries/.test(f),
  },
  {
    id: "eval-or-function",
    probe: "const run = new Function(\"return \" + expr);",
    clean: "const run = compiled.fn(expr);",
    pattern: /(?:^|[^.\w])(?:eval|new\s+Function)\s*\(/,
    why: "dynamic code execution",
    allow: (f) => f.startsWith("scripts/"),
  },
  {
    id: "child-process",
    probe: "execSync(`pg_dump ${table}`);",
    clean: "execSync(\"pg_dump mydb\", { cwd });",
    pattern: /(?:execSync|execFile|spawn|exec)\s*\(\s*["'`][^"'`]*\$\{/,
    why: "shell command built from interpolation",
  },
  {
    id: "math-random-id",
    probe: "const inviteCode = Math.random().toString(36).slice(2);",
    clean: "const pick = items[Math.floor(Math.random() * items.length)];",
    // Not crypto-random, so predictable: fine for a key in a list, never for a
    // token, invite code, or object key.
    // Both orders matter: `Math.random()…code`, and — far more often — the assignment
    // that names the secret first: `const inviteCode = Math.random()…`. This rule was
    // dead when the second pass audited it: its source read `\\.` (an escaped
    // backslash, then any character), so nothing in the repository could ever have
    // matched it, and "no findings" was reported for a year of clean scans. The probe
    // assertion below is what found that, and it is why every rule now carries one.
    pattern:
      /(?:const|let|var)\s+\w*(?:token|secret|invite|code|password|nonce|salt)\w*\s*=\s*Math\.random\(\)|Math\.random\(\)[^;\n]*(?:token|secret|invite|code|key|password)/i,
    why: "Math.random is not a CSPRNG; use crypto.randomBytes/randomUUID for anything security-relevant",
    allow: (f) => /components\/|app\/\(app\)\/|hooks\//.test(f),
    // Literals are stripped first, so a string or a label that *mentions* the
    // pattern (a test's own assertion text does this constantly) is not a finding.
    // The shape that matters is code minting an identifier from Math.random().
    codeOnly: true,
  },
  {
    id: "fetch-user-url",
    probe: "const res = await fetch(url, { cache: \"no-store\" });",
    clean: "const res = await fetch(`https://api.giphy.com/v1/search?${params}`);",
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
      f.startsWith("app/api/gifs/route.ts") ||
      // Music adapters talk only to fixed free hosts (itunes.apple.com,
      // archive.org, api.jamendo.com). The user's search term is a query
      // string, never the authority — same shape as the GIF proxy.
      f.startsWith("lib/music/providers.ts") ||
      // The upload PUT is a browser-side request to the presigned URL our own
      // server minted (lib/storage.ts chose the backend and signed it). A
      // client fetch has no server to forge — SSRF is a server-side failure —
      // and the authority is the storage host the server picked, never an
      // address a caller supplied.
      f === "components/chat/uploads.ts",
    skipClientComponents: true,
  },
  {
    id: "secret-in-log-fields",
    probe: "logger.warn(\"reset built\", { token: raw });",
    clean: "logger.info(\"sent\", { code: \"mail_sent\", provider });",
    // The structured logger takes an object of fields, so a leak no longer has to
    // look like a second argument — `{ token }` inside a fields literal is enough.
    // The logger redacts by key name, but a rule here keeps the line from being
    // written at all: redaction is the last line of defence, not the plan.
    pattern:
      /\blogger\.(?:debug|info|warn|error)\s*\([^)]*\{[^}]*\b(?:token|resetToken|verifyToken|verificationToken|sessionToken|password|passwd|secret|cookie|authorization|privateKey|vapidPrivateKey|databaseUrl)\b\s*:/i,
    why: "names a credential-bearing field in a logger call; the value will be redacted, but the line should not exist",
    allow: (f) => f.startsWith("scripts/"),
    codeOnly: true,
  },
  {
    id: "webpush-unvalidated-endpoint",
    probe: "await webpush.sendNotification(sub, body, opts);",
    clean: "await pushNewMessage(db, args);",
    // Web Push POSTs to a URL the *browser* chose, which makes every send an
    // outbound request on a user's say-so. The guard is `pushEndpointAllowedNow`,
    // applied in lib/push.ts; this rule exists so a second call site cannot appear
    // beside it without anyone noticing.
    pattern: /sendNotification\s*\(/,
    why: "sends to a client-supplied push endpoint; go through pushNewMessage(), which screens the endpoint",
    allow: (f) => f === "lib/push.ts",
  },
  {
    id: "redirect-to-param",
    probe: "return redirect(searchParams.get(\"next\") ?? \"/\");",
    clean: "return redirect(safeRedirectTarget(searchParams.get(\"next\")) ?? \"/\");",
    pattern: /redirect\(\s*(?:searchParams|params|query)\b|Location["']?\s*:\s*(?:searchParams|query)/,
    why: "open redirect: pass the value through safeRedirectTarget() first",
  },
];

/* ── every rule must be able to fire ──────────────────────────────────────────
 * Run first, on every invocation, so a broken pattern can never be reported as a
 * clean scan. `codeOnly` rules see the line with literals stripped, exactly as the
 * scan does; a probe that only matched inside a string literal would be worthless.
 */
{
  const blind: string[] = [];
  for (const rule of RULES) {
    if (rule.pattern.source === "$") continue; // repo-level hits carry a dummy pattern
    const probe = rule.codeOnly ? withoutStrings(rule.probe) : rule.probe;
    rule.pattern.lastIndex = 0;
    if (!rule.pattern.test(probe)) blind.push(`${rule.id}: its own probe line does not match`);
    if (rule.clean !== undefined) {
      const clean = rule.codeOnly ? withoutStrings(rule.clean) : rule.clean;
      rule.pattern.lastIndex = 0;
      if (rule.pattern.test(clean)) blind.push(`${rule.id}: matches code that is correct (${rule.clean.slice(0, 48)}…)`);
    }
  }
  if (blind.length) {
    console.error(`❌ the scanner itself is broken — ${blind.length} rule(s) misaligned:`);
    for (const b of blind) console.error(`    ${b}`);
    process.exit(1);
  }
}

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
    // This file is excluded from the per-line patterns, and it is worth being exact
    // about why: every rule's `probe` is, by construction, a copy of the bad line the
    // rule hunts, so scanning the scanner would report a finding per rule. Its own
    // correctness is guarded elsewhere — by the probe assertions below (a rule that
    // cannot fire fails the run) and by verify.ts, which asserts this file is wired
    // into `npm run check` at all.
    if (rel === "scripts/security-scan.ts") continue;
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

/* ── cookie-attribute helpers ────────────────────────────────────────────────
 * `cookies.set(name, value, { … })` is what the line rule can see. This codebase (and
 * any codebase that grows past one call site) sets attributes through a shared
 * `…CookieAttributes()` helper instead — which is better engineering and invisible to
 * a per-line pattern, because the object literal is not at the call site. So the
 * helper bodies themselves are checked: a cookie helper that never mentions `secure`
 * is how a session cookie ends up travelling in clear text.
 */
{
  const helperSources: { file: string; body: string }[] = [];
  for (const dir of SCAN_DIRS) {
    for (const file of walk(join(ROOT, dir))) {
      const rel = relative(ROOT, file).replace(/\\/g, "/");
      if (!/\.(ts|tsx)$/.test(rel) || rel.startsWith("scripts/")) continue;
      const source = readFileSync(file, "utf8");
      const finder = /function\s+(\w*CookieAttributes)\s*\([^)]*\)\s*(?::[^{]+)?\{/g;
      let m: RegExpExecArray | null;
      while ((m = finder.exec(source))) {
        let depth = 1;
        let i = m.index + m[0].length;
        while (i < source.length && depth > 0) {
          const c = source[i];
          if (c === "{") depth++;
          else if (c === "}") depth--;
          i++;
        }
        helperSources.push({ file: rel, body: source.slice(m.index + m[0].length, i) });
      }
    }
  }
  for (const helper of helperSources) {
    if (!/secure/.test(helper.body)) {
      hits.push({
        file: helper.file,
        line: 1,
        rule: {
          id: "cookie-helper-without-secure",
          pattern: /$/,
          why: "a shared cookie-attributes helper that never sets `secure`; production cookies must be Secure (see lib/two-step.ts for the shape)",
          probe: "function unlockCookieAttributes() { return { httpOnly: true }; }",
        },
        text: helper.body.replace(/\s+/g, " ").slice(0, 100),
      });
    }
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
        probe: "",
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
  // Minted per invocation by the Vercel runtime (and by `vercel env pull` for
  // local development); the Blob SDK consumes it, this code only checks for it.
  "VERCEL_OIDC_TOKEN",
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
      probe: "",
      pattern: /$/,
      why: `read by the code but absent from .env.example: ${undocumented.join(", ")}`,
    },
    text: `${undocumented.length} variable(s)`,
  });
}

console.log(`scanned ${files} files against ${RULES.length + 2} rules (every pattern in the table is proven to fire by its own probe)`);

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
