#!/usr/bin/env tsx
/**
 * Rate-limit coverage audit.
 *
 * Why this is a *scan* and not a checklist in a doc: a new endpoint is the exact
 * moment a limit gets forgotten, and it is the one moment nobody is looking at
 * the list. "Login is limited" is worth little if the endpoint added next week
 * that writes to the database is not — an unbounded mutation is an unbounded
 * amount of work per request, and on this app every mutation costs a Postgres
 * write plus a realtime fan-out.
 *
 * The rule, deliberately narrow:
 *
 *   a route file that exports a mutating handler (POST/PUT/PATCH/DELETE) must
 *   either call a limiter, or name the reason it does not need one.
 *
 * "Narrow" matters. GETs are excluded because they are covered by the read
 * limits inside the query layer and by the platform's own request budget, and a
 * check that flags 40 harmless reads to hide 3 real writes is a check people
 * switch off. It also refuses to accept a bare import: importing `enforceLimit`
 * without calling it is the shape of a half-finished hardening pass.
 *
 * Suppression is a marker in the source, so the reason lives next to the code
 * and dies with it:
 *
 *     // audit-limit: exempt — <reason>
 */
import { readFileSync, readdirSync, statSync } from "node:fs";
import { join, relative } from "node:path";

const ROOT = process.cwd();
const API_DIR = join(ROOT, "app", "api");
const MUTATORS = ["POST", "PUT", "PATCH", "DELETE"];

/** Calls that mean "this route enforces a limit". */
const LIMIT_CALLS = [/\benforceLimit\s*\(/, /\bconsume\s*\(/, /\benforceAuthRateLimit\s*\(/];
const EXEMPT = /audit-limit: exempt\s*[—-]\s*\S/;

function walk(dir: string): string[] {
  const out: string[] = [];
  for (const name of readdirSync(dir)) {
    const p = join(dir, name);
    if (statSync(p).isDirectory()) out.push(...walk(p));
    else if (/(route)\.(ts|tsx)$/.test(p)) out.push(p);
  }
  return out;
}

type Finding = { file: string; detail: string };
const findings: Finding[] = [];
let routes = 0;
let limited = 0;
let exempt = 0;
let readOnly = 0;

for (const file of walk(API_DIR).sort()) {
  const rel = relative(API_DIR, file).replace(/\\/g, "/");
  const src = readFileSync(file, "utf8");
  routes++;

  const exported = MUTATORS.filter((m) => new RegExp(`export\\s+(async\\s+)?function\\s+${m}\\b`).test(src));
  if (exported.length === 0) {
    readOnly++;
    continue;
  }
  if (LIMIT_CALLS.some((re) => re.test(src))) {
    limited++;
    continue;
  }
  if (EXEMPT.test(src)) {
    exempt++;
    continue;
  }
  findings.push({
    file: rel,
    detail: `exports ${exported.join("/")} with no enforceLimit/consume call and no "audit-limit: exempt — reason" marker`,
  });
}

/* ── named buckets must exist in LIMITS ───────────────────────────────────── */
// A route calling enforceLimit(db, "anything") that is not a key in LIMITS is a
// silently-unlimited route: the limiter has to fail open or closed on an unknown
// name, and either answer is a bug worth catching at build time.
const constants = readFileSync(join(ROOT, "lib", "rate-limit.ts"), "utf8");
const limitNames = new Set(
  [...constants.matchAll(/^  ([a-zA-Z][\w]*):\s*\{\s*windowSeconds/gm)].map((m) => m[1]!)
);
for (const file of walk(API_DIR)) {
  const src = readFileSync(file, "utf8");
  for (const m of src.matchAll(/enforceLimit\(\s*[\w.]+\s*,\s*"([\w]+)"/g)) {
    if (!limitNames.has(m[1]!)) {
      findings.push({
        file: relative(ROOT, file).replace(/\\/g, "/"),
        detail: `enforceLimit uses the bucket "${m[1]}", which is not defined in LIMITS — the request would not be limited`,
      });
    }
  }
}

/* ── the credential buckets must be the strict ones ───────────────────────── */
// lib/rate-limit.ts marks which names are credential-shaped so the middleware can
// apply IP limits to them. A new credential endpoint that is not in that set gets
// per-account limits only, which is precisely how a password spray turns into a
// wide, cheap search.
const credentialBlock = /CREDENTIAL_LIMITS[\s\S]*?\[([\s\S]*?)\]/.exec(constants);
if (credentialBlock) {
  const listed = new Set([...credentialBlock[1]!.matchAll(/"([\w]+)"/g)].map((m) => m[1]!));
  const suspicious = [...limitNames].filter(
    (n) => /password|signin|signup|verification|reset|twoStep|accountDelete/i.test(n) && !listed.has(n)
  );
  for (const name of suspicious) {
    findings.push({
      file: "lib/rate-limit.ts",
      detail: `bucket "${name}" looks credential-shaped but is not in CREDENTIAL_LIMITS`,
    });
  }
}

if (findings.length) {
  console.error(`\nrate-limit coverage: ${findings.length} finding(s)\n`);
  for (const f of findings) console.error(`  ✗ ${f.file}:1\n      ${f.detail}`);
  console.error(
    "\nAdd a limit (see LIMITS in lib/rate-limit.ts) or mark the route with\n`// audit-limit: exempt — <why this mutation needs no new bucket>`. Never\nlower a limit to make this pass.\n"
  );
  process.exit(1);
}

console.log(
  `rate-limit coverage: ${routes} routes — ${limited} mutating and limited, ${exempt} mutating and exempt with a reason, ${readOnly} read-only`
);
