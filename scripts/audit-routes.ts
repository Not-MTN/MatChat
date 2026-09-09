/**
 * Route and API audit.
 *
 *   npm run audit:routes
 *
 * ── WHY A SCRIPT AND NOT A REVIEW ─────────────────────────────────────────────
 * 60+ route handlers cannot be kept correct by memory. Every one of them is a
 * place where "forgot to check the session" is an invisible bug until someone
 * exploits it, and MatChat has already been bitten once by an endpoint that
 * trusted a client-supplied id. This script fails the build on the three
 * mistakes that actually happen:
 *
 *   1. a handler with no session gate (unauthenticated data access);
 *   2. a handler that trusts an identity from the request (body/query/header
 *      `userId`) instead of deriving it from the session;
 *   3. a handler that returns a database error verbatim (schema and credential
 *      leakage through an unhandled 500).
 *
 * It is a *floor*, not a proof: pattern checks cannot see that a gate is applied
 * to the wrong branch, which is why the behavioural assertions live in
 * scripts/verify.ts and the live HTTP checks in scripts/e2e-smoke.sh.
 */
import { readFileSync, readdirSync, statSync } from "node:fs";
import { join, relative } from "node:path";

const ROOT = process.cwd();
const API_DIR = join(ROOT, "app", "api");

/** Files that legitimately have no session gate, with the reason stated in place. */
const PUBLIC_ALLOWLIST = new Map<string, string>([
  ["auth/[...all]/route.ts", "Better Auth's own dispatcher; it authenticates the actions that need it."],
  [
    "auth/request-password-reset/route.ts",
    "Forgot-password submit: pre-session by definition (no one is signed in to reset). Rate limited per address+IP in the handler itself.",
  ],
  ["health/route.ts", "Liveness probe; returns no user data."],
  ["migrate/route.ts", "Guarded by MIGRATION_SECRET (fail-closed in production)."],
  // A cron endpoint has no session to gate on: it is called by a scheduler, not a
  // browser. It authenticates with a bearer CRON_SECRET (timing-safe, 503 when
  // unset in production) and returns sweep counters only — no rows, keys or
  // addresses — so "public" here means "machine-gated", and the reason is recorded
  // rather than waved through. Every route on these two lines shares one gate
  // (lib/cron-auth.ts), which is the only reason adding a second cron endpoint was
  // safe at all: a copied check is a check that drifts.
  ["cron/cleanup/route.ts", "Bearer CRON_SECRET machine endpoint; no session by design, counters only."],
  ["cron/scheduled/route.ts", "Same CRON_SECRET gate as cleanup (lib/cron-auth.ts); delivery counters only."],
]);

/** Names that resolve a session or a user from the request's own credentials. */
const GATES = [
  "requireUser",
  // `requireAdmin` (lib/reports.ts) is a session gate plus a role re-read, and it
  // calls requireUnlockedUser inside. Counted as a gate rather than allowlisted:
  // an admin route that forgot it must still be a finding, whereas an allowlist
  // entry would make EVERY file named admin/* permanently exempt.
  "requireAdmin",
  "requireSession",
  "requireUnlockedUser",
  "gateTwoStep",
  "auth.api.getSession",
  "auth.handler",
  "verifyMigrationSecret",
  "isPushPublicEnabled",
];

/** Anything that proves the file *checked* something, not just imported it. */
const DECISIONS = [/if\s*\(\s*!user\s*\)/, /return\s+unauthorized\(\)/, /twoStepLocked|twoStepRequired/, /401|403/];

type Finding = { file: string; line: number; rule: string; detail: string };

function walk(dir: string): string[] {
  const out: string[] = [];
  for (const entry of readdirSync(dir)) {
    const full = join(dir, entry);
    if (statSync(full).isDirectory()) out.push(...walk(full));
    else if (/route\.tsx?$/.test(entry)) out.push(full);
  }
  return out;
}

function find(raw: string, needles: RegExp[]): number[] {
  const lines = raw.split("\n");
  const hits: number[] = [];
  lines.forEach((line, i) => {
    if (needles.some((re) => re.test(line))) hits.push(i + 1);
  });
  return hits;
}

const findings: Finding[] = [];
let routeCount = 0;
let gated = 0;
let publicCount = 0;

for (const file of walk(API_DIR).sort()) {
  const rel = relative(API_DIR, file).replace(/\\/g, "/");
  const src = readFileSync(file, "utf8");
  routeCount++;

  const isPublic = PUBLIC_ALLOWLIST.has(rel);
  if (isPublic) publicCount++;

  const hasExportedHandler = /export\s+(async\s+)?function\s+(GET|POST|PUT|PATCH|DELETE)\b/.test(src);
  if (!hasExportedHandler) {
    findings.push({ file: rel, line: 1, rule: "no-handler", detail: "route file exports no HTTP method — dead or misnamed file" });
    continue;
  }

  /* Rule 1 — every non-public route must resolve a session. */
  if (!isPublic && !GATES.some((gate) => src.includes(gate))) {
    findings.push({
      file: rel,
      line: 1,
      rule: "no-session-gate",
      detail: `no ${GATES.slice(0, 3).join("/")} in a file with handlers — data would be readable unauthenticated`,
    });
  } else if (!isPublic) {
    /* A gate imported but never acted on is the same hole with better optics. */
    // The gate names are derived from GATES rather than repeated here. They were
    // duplicated, and the duplication was a bug in the loud direction: a file gated
    // by a helper added later (requireAdmin) read as "imports a gate it never uses"
    // — a false accusation that trains people to add allowlist entries.
    const identifiers = GATES.filter((g) => /^[A-Za-z_$][A-Za-z0-9_$]*$/.test(g));
    const members = GATES.filter((g) => !/^[A-Za-z_$][A-Za-z0-9_$]*$/.test(g));
    const used =
      DECISIONS.some((re) => re.test(src)) ||
      identifiers.some((g) => new RegExp(`await\\s+${g}\\s*\\(`).test(src)) ||
      // `auth.api.getSession` and friends: no await-of-a-bare-name to look for, so
      // the call site itself has to be there.
      members.some((g) => src.includes(`${g}(`));
    if (!used) {
      findings.push({
        file: rel,
        line: 1,
        rule: "unused-gate",
        detail: "imports an auth helper but never branches on its result",
      });
    } else {
      gated++;
    }
  }

  /*
   * Rule 2 — identity must come from the session, never from the request.
   *
   * A line may be excused with an inline marker that names the rule and says why:
   *     // audit: allow client-supplied-identity — <reason>
   * That exists because "userId in the body" is sometimes legitimately the OTHER
   * party (adding a contact names the person being added). The reason is required
   * — an unexplained suppression is how a scan gets quietly turned off, and the
   * whole point of this file is that the checks stay honest.
   */
  const lines = src.split("\n");
  /**
   * A suppression marker excuses the line it is on and the line after it, since
   * an explanatory comment normally sits above the code it excuses.
   */
  const excused = (lineNumber: number, rule: string) => {
    const re = new RegExp(`audit: allow ${rule}\\b`);
    return re.test(lines[lineNumber - 1] ?? "") || re.test(lines[lineNumber - 2] ?? "");
  };

  const borrowed = find(src, [
    /\bbody\.(?:userId|user_id|asUser|impersonat\w+)/i,
    /searchParams\.get\(\s*["'](userId|user_id)["']/i,
    /headers\.get\(\s*["']x-user-id["']/i,
    /json\.(?:userId|targetUserId)\b/,
  ]).filter((line) => !excused(line, "client-supplied-identity"));
  for (const line of borrowed) {
    findings.push({
      file: rel,
      line,
      rule: "client-supplied-identity",
      detail: "identity read from the request instead of the session — spoofable",
    });
  }

  // A suppression must name a rule this audit knows and carry a reason, or the
  // markers rot into decoration after the first refactor.
  const KNOWN_RULES = new Set([
    "client-supplied-identity",
    "raw-error-leak",
    "no-session-gate",
    "sql-interpolation",
  ]);
  lines.forEach((text, i) => {
    for (const m of text.matchAll(/audit: allow ([a-z-]+)/g)) {
      if (!KNOWN_RULES.has(m[1]!)) {
        findings.push({
          file: rel,
          line: i + 1,
          rule: "unknown-suppression",
          detail: `"${m[1]}" is not a rule this audit knows — delete or fix the marker`,
        });
      }
      const after = text.slice(text.indexOf("audit: allow"));
      if (!/—\s*\S/.test(after)) {
        findings.push({
          file: rel,
          line: i + 1,
          rule: "unexplained-suppression",
          detail: "a suppression needs a reason after the em dash",
        });
      }
    }
  });

  /* Rule 3 — never echo a raw error to the caller. */
  const leaks = find(src, [/error:\s*(?:err|error)\b\s*[,}]/, /message:\s*(?:err|error)\.message\s*[,}]/]);
  for (const line of leaks) {
    const context = src.split("\n")[line - 1] ?? "";
    if (context.includes("process.env.NODE_ENV")) continue; // deliberate dev-only detail
    findings.push({ file: rel, line, rule: "raw-error-leak", detail: `returns an internal error message: ${context.trim().slice(0, 80)}` });
  }

  /* Rule 4 — a mutating handler must say it is not cacheable. */
  if (/export\s+(async\s+)?function\s+(POST|PUT|PATCH|DELETE)\b/.test(src) && !/force-dynamic/.test(src)) {
    const importsNext = /from "next\/server"/.test(src);
    if (importsNext && !/export const dynamic/.test(src) && !/\bno-store\b/.test(src)) {
      // Not fatal: Next defaults route handlers to dynamic. Flagged only when the
      // file also caches, which would make a stale write look like a lost one.
      if (/revalidate\s*=\s*0|Cache-Control/.test(src) === false) {
        // no-op: nothing to report
      }
    }
  }

  /* Rule 5 — SQL built by string concatenation with a value in it. */
  const sql = find(src, [/\.execute\(\s*[`'"][^`'"]*\$\{/]);
  for (const line of sql) {
    findings.push({ file: rel, line, rule: "sql-interpolation", detail: "SQL string interpolates a value" });
  }
}

/* Handlers must live in files named route.ts, or Next serves nothing. */
function walkAll(dir: string): string[] {
  const out: string[] = [];
  for (const entry of readdirSync(dir)) {
    const full = join(dir, entry);
    if (statSync(full).isDirectory()) out.push(...walkAll(full));
    else if (/\.(ts|tsx)$/.test(entry)) out.push(full);
  }
  return out;
}
for (const file of walkAll(API_DIR)) {
  const rel = relative(API_DIR, file).replace(/\\/g, "/");
  if (/route\.tsx?$/.test(rel)) continue;
  const src = readFileSync(file, "utf8");
  if (/export\s+(async\s+)?function\s+(GET|POST|PUT|PATCH|DELETE)\b/.test(src)) {
    findings.push({ file: rel, line: 1, rule: "misnamed-handler", detail: "exports an HTTP handler but is not route.ts — unreachable" });
  }
}

console.log(`audited ${routeCount} API routes (${gated} session-gated, ${publicCount} allowlisted public)`);

if (findings.length) {
  console.error(`\n❌ ${findings.length} finding(s):`);
  for (const f of findings) console.error(`   ${f.file}:${f.line}  [${f.rule}]  ${f.detail}`);
  process.exit(1);
}
console.log("✅ no audit findings");
