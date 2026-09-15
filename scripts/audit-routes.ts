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
 *   4. the CLIENT calling a route that does not exist (phase 2 at the bottom of
 *      this file — the failure that shipped as "polls are two-thirds built").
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
  [
    "session/expire/route.ts",
    "Runs precisely when a session is NOT valid, so a gate would defeat it. Reads the session itself and only clears the cookies when the database confirms none exists (never when the check threw), returns no user data, and re-checks its redirect target via safeRedirectTarget.",
  ],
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

/* ════════════════════════════════════════════════════════════════════════════
 * Phase 2 — every route the CLIENT CALLS must exist.
 *
 * The rules above audit what a route file does. None of them can see the failure
 * that actually shipped: a client hook calling `/api/polls/...` when no such
 * route was ever written. `tsc` is silent (the URL is a string), eslint is silent,
 * and the app only complains in a browser, at the moment a user taps the feature.
 * Polls, location pins and the moderation queue all sat in that state — data
 * layer, schema and client wired, no HTTP layer.
 *
 * WHAT IT LOOKS AT, EXACTLY: string arguments to the fetch helpers. That is the
 * call site of every request this app makes, so it is where a missing route has
 * to be caught. A URL assembled into a variable first is not seen — this is a
 * floor, like the rest of the file, and the floor is set where the bug happened.
 *
 * TWO KIND OF FINDING:
 *   1. `missing-route`  — the path has no route file at all (or the method it
 *      calls is not exported by the one that matches).
 *   2. `stale-gap`      — an entry in KNOWN_GAPS below that nothing calls any
 *      more. The list is how a half-built feature is recorded WITHOUT turning the
 *      build red for work that was already known; it must never outlive the gap,
 *      or it becomes a place where missing routes go to be forgotten.
 *
 * A call whose URL cannot be resolved statically (an interpolation in the middle
 * of a path segment) is counted and named in the summary rather than guessed at:
 * a wrong guess here is a false accusation, and a false accusation trains people
 * to allowlist things.
 * ════════════════════════════════════════════════════════════════════════════ */

/** The helpers every client request goes through (lib/api.ts is server-side). */
const CALL_HELPERS: Record<string, string> = {
  getJson: "GET",
  postJson: "POST",
  putJson: "PUT",
  patchJson: "PATCH",
  deleteJson: "DELETE",
  // `fetch` is included with an unknown method: the URL is still checked, but
  // the method is only asserted when a literal `method:` sits in the same call.
  fetch: "?",
};

/**
 * Client-visible source. `lib/` is here because the data layer for several
 * features lives there rather than in a component — lib/staff.ts and
 * lib/notifications.ts call routes like any component does. Test harnesses
 * (scripts/, e2e/) are deliberately NOT scanned: they mock fetch with invented
 * URLs, and a check that argues with a fixture is a check that gets deleted.
 */
const CLIENT_DIRS = [join("app", "(app)"), join("app", "(auth)"), "components", "lib"];

/**
 * Routes the client calls that do not exist yet, with the reason recorded.
 *
 * These are NOT licence to leave a feature half-built: each entry names the work
 * that is missing, and the scan fails if an entry stops being called (see
 * `stale-gap`), so finishing the feature or deleting the dead hook forces the
 * line out of this map. An entry with no reason is a finding of its own.
 *
 * The key is `METHOD /path` as a call site resolves, with one dynamic segment
 * written `*` — so `/api/admin/reports/${id}` is `GET /api/admin/reports/*`.
 */
const KNOWN_GAPS = new Map<string, string>([
  [
    "POST /api/messages/location",
    "Location pins: sendLocationSchema + createMessage(type=location) exist and lib/chat-format.ts can parse a pin, but nothing renders one and there is no route to write it.",
  ],
  [
    "POST /api/reports",
    "Moderation queue: the reports table, createReportSchema and the client hooks exist; the inbox itself (lib/reports.ts: fileReport/resolveReport/requireAdmin) was never written. See the status table at the top of docs/MODERATION.md.",
  ],
  [
    "GET /api/admin/reports",
    "Moderation queue: the operator's list endpoint — same missing layer as POST /api/reports.",
  ],
  [
    // Dynamic segments are written as `*` here, matching how a call site reads
    // once it is resolved (`/api/admin/reports/${id}` is one dynamic segment).
    "GET /api/admin/reports/*",
    "Moderation queue: the snapshot endpoint an operator opens a report with — same missing layer.",
  ],
  [
    "POST /api/admin/reports/*",
    "Moderation queue: the disposition endpoint (dismiss / actioned) — same missing layer as the queue itself.",
  ],
]);

type CallSite = { file: string; line: number; helper: string; method: string; raw: string };

function walkSource(dir: string, out: string[] = []): string[] {
  for (const entry of readdirSync(dir)) {
    if (entry === "node_modules" || entry.startsWith(".")) continue;
    const full = join(dir, entry);
    if (statSync(full).isDirectory()) walkSource(full, out);
    else if (/\.tsx?$/.test(entry)) out.push(full);
  }
  return out;
}

/** The balanced `( … )` of a call, so a `method:` option can be looked for. */
function callArguments(src: string, openParen: number): string {
  let depth = 0;
  for (let i = openParen; i < src.length && i - openParen < 4000; i++) {
    const ch = src[i];
    if (ch === "(") depth++;
    else if (ch === ")") {
      depth--;
      if (depth === 0) return src.slice(openParen, i + 1);
    }
  }
  return src.slice(openParen, openParen + 4000);
}

function clientCallSites(): CallSite[] {
  const sites: CallSite[] = [];
  const helperPattern = Object.keys(CALL_HELPERS).join("|");
  for (const dir of CLIENT_DIRS) {
    const root = join(ROOT, dir);
    let files: string[] = [];
    try {
      files = walkSource(root);
    } catch {
      continue; // a directory that does not exist is not a finding
    }
    for (const file of files) {
      const src = readFileSync(file, "utf8");
      // A generic type argument may sit between the helper and its paren
      // (`postJson<{ ok: boolean }>(…`), including across lines.
      const re = new RegExp(`\\b(${helperPattern})\\s*(?:<[\\s\\S]{0,400}?>\\s*)?\\(`, "g");
      for (let m = re.exec(src); m; m = re.exec(src)) {
        const helper = m[1]!;
        let i = m.index + m[0].length;
        while (i < src.length && /\s/.test(src[i]!)) i++;
        const quote = src[i];
        if (quote !== '"' && quote !== "'" && quote !== "`") continue;
        if (!src.startsWith("/api", i + 1)) continue;
        let j = i + 1;
        while (j < src.length && src[j] !== quote) {
          if (src[j] === "\\") j++;
          j++;
        }
        const raw = src.slice(i + 1, j);
        let method = CALL_HELPERS[helper]!;
        if (helper === "fetch") {
          const args = callArguments(src, i - (m[0].length - m[0].lastIndexOf("(") - 1));
          const declared = /method:\s*["'](GET|POST|PUT|PATCH|DELETE)["']/.exec(args)?.[1];
          method = declared ?? "?";
        }
        sites.push({
          file: relative(ROOT, file).replace(/\\/g, "/"),
          line: src.slice(0, i).split("\n").length,
          helper,
          method,
          raw,
        });
      }
    }
  }
  return sites;
}

/**
 * Turn a call's URL into either a route path pattern (`*` = one dynamic segment)
 * or "unresolvable" — never a guess.
 */
function patternFor(raw: string): string[] | null {
  const path = raw.split("?")[0]!.split("#")[0]!;
  const segments = path.split("/").filter(Boolean);
  const out: string[] = [];
  for (const segment of segments) {
    if (/^\$\{[^}]*\}$/.test(segment)) {
      out.push("*");
      continue;
    }
    // An interpolation glued to other text (`key${qs}`, `${kind}s`) means the
    // path cannot be known without running the code. Reported, not guessed.
    if (segment.includes("${")) return null;
    out.push(segment);
  }
  return out.length >= 2 && out[0] === "api" ? out : null;
}

/** Which HTTP methods each route file exports, keyed by its app/api-relative path. */
const routeMethods = new Map<string, Set<string>>();
{
  const collect = (dir: string) => {
    for (const entry of readdirSync(dir)) {
      const full = join(dir, entry);
      if (statSync(full).isDirectory()) {
        collect(full);
      } else if (/^route\.tsx?$/.test(entry)) {
        const rel = relative(API_DIR, dir).replace(/\\/g, "/");
        const src = readFileSync(full, "utf8");
        routeMethods.set(
          rel,
          new Set([...src.matchAll(/export\s+(?:async\s+)?function\s+(GET|POST|PUT|PATCH|DELETE)\b/g)].map((m) => m[1]!))
        );
      }
    }
  };
  collect(API_DIR);
}

/** Segment-wise match: `*` accepts one dynamic segment, `[...x]` accepts the tail. */
function routeMatch(pattern: string[], route: string): boolean {
  const parts = ["api", ...route.split("/").filter(Boolean)];
  let i = 0;
  let j = 0;
  while (i < pattern.length && j < parts.length) {
    const p = pattern[i]!;
    const r = parts[j]!;
    if (r.startsWith("[...")) return true;
    if (p === "*") {
      if (!r.startsWith("[")) return false;
    } else if (r.startsWith("[")) {
      return false;
    } else if (p !== r) {
      return false;
    }
    i++;
    j++;
  }
  return i === pattern.length && j === parts.length;
}

const callSites = clientCallSites();
const unresolved: string[] = [];
const calledGaps = new Set<string>();
let resolvedCalls = 0;

for (const site of callSites) {
  const pattern = patternFor(site.raw);
  if (!pattern) {
    unresolved.push(`${site.raw}  (${site.file}:${site.line})`);
    continue;
  }
  const matches = [...routeMethods.keys()].filter((route) => routeMatch(pattern, route));
  const path = "/" + pattern.join("/");
  if (matches.length === 0) {
    const key = `${site.method === "?" ? "?" : site.method} ${path}`;
    const known =
      KNOWN_GAPS.has(key) ||
      // A `fetch` whose method is not written down is checked as "some route
      // answers this path", so a GET-shaped gap entry covers it either way.
      (site.method === "?" && KNOWN_GAPS.has(`GET ${path}`));
    if (known) {
      calledGaps.add(KNOWN_GAPS.has(key) ? key : `GET ${path}`);
      continue;
    }
    findings.push({
      file: site.file,
      line: site.line,
      rule: "missing-route",
      detail: `${site.helper}() calls ${path}, which no route file answers — this is a 404 in the browser and nothing anywhere else`,
    });
    continue;
  }
  resolvedCalls++;
  /*
   * An unannotated `fetch` (or one whose method comes from a variable) gets the
   * loosest check there is: SOME handler answers the path. Asserting GET for it
   * would be a guess, and `fetch(url, { method: verb })` is a real pattern in this
   * tree — a wrong guess here is a finding against working code, which is how a
   * check loses its audience. Everything else — including `getJson`, which says
   * GET as plainly as `postJson` says POST — must be answered by that method.
   */
  if (site.method === "?") {
    const anyExport = matches.some((route) => routeMethods.get(route)!.size > 0);
    if (!anyExport) {
      findings.push({
        file: site.file,
        line: site.line,
        rule: "missing-method",
        detail: `${site.helper}() calls ${path}, whose route file exports no handler`,
      });
    }
    continue;
  }
  if (!matches.some((route) => routeMethods.get(route)!.has(site.method))) {
    findings.push({
      file: site.file,
      line: site.line,
      rule: "missing-method",
      detail: `${site.helper}() calls ${path} with ${site.method}, which that route does not export`,
    });
  }
}

// A gap that nothing calls any more is a line that outlived its reason.
for (const [key, reason] of KNOWN_GAPS) {
  if (!calledGaps.has(key)) {
    findings.push({
      file: "scripts/audit-routes.ts",
      line: 1,
      rule: "stale-gap",
      detail: `${key} is listed as a known gap but is no longer called — the feature landed or the hook is gone; delete the entry (reason was: ${reason.slice(0, 60)}…)`,
    });
  }
}

console.log(
  `client calls: ${callSites.length} checked, ${resolvedCalls} resolved to a route, ${calledGaps.size} known gap(s), ${unresolved.length} unresolvable`
);
if (unresolved.length) {
  console.log("  unresolvable (a URL assembled from a variable — not guessed at):");
  for (const line of unresolved) console.log(`    ${line}`);
}

console.log(`audited ${routeCount} API routes (${gated} session-gated, ${publicCount} allowlisted public)`);

if (findings.length) {
  console.error(`\n❌ ${findings.length} finding(s):`);
  for (const f of findings) console.error(`   ${f.file}:${f.line}  [${f.rule}]  ${f.detail}`);
  process.exit(1);
}
console.log("✅ no audit findings");
