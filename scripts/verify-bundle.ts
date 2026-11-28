/**
 * Bundle-size budget:
 *
 *   npm run verify:bundle
 *
 * Runs a production build and measures the client JavaScript it ships in
 * .next/static/chunks — everything a browser can download. Two ceilings from
 * scripts/bundle-budget.json are enforced:
 *
 *   - totalClientJsKb: the whole client bundle. New imports that drag in a
 *     heavy library show up here first.
 *   - maxChunkKb: the largest single chunk, which bounds what one route can
 *     pull over the wire at once.
 *
 * (Next 16's Turbopack build prints no per-route size table, so per-route
 * First Load JS is not measurable from public output; chunk files are the
 * ground truth of what ships.)
 *
 * Budgets are ceilings, not targets: they are set from a measured baseline
 * with headroom. When a build legitimately needs more, raise the numbers in
 * the same change that adds the weight, and say why in the commit message.
 */
import { execFileSync } from "node:child_process";
import { readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";

const BUDGET_PATH = "scripts/bundle-budget.json";
const budget = JSON.parse(readFileSync(BUDGET_PATH, "utf8")) as {
  totalClientJsKb: number;
  maxChunkKb: number;
};

try {
  execFileSync("npx", ["next", "build"], {
    encoding: "utf8",
    stdio: ["ignore", "pipe", "pipe"],
    env: { ...process.env, NEXT_TELEMETRY_DISABLED: "1" },
    timeout: 15 * 60 * 1000,
  });
} catch (error) {
  const e = error as { stdout?: string; stderr?: string };
  process.stderr.write(e.stdout ?? "");
  process.stderr.write(e.stderr ?? "");
  console.error("not ok - next build failed — no bundle measurement possible");
  process.exit(1);
}

function jsFiles(dir: string): string[] {
  const out: string[] = [];
  for (const name of readdirSync(dir, { withFileTypes: true })) {
    const p = join(dir, name.name);
    if (name.isDirectory()) out.push(...jsFiles(p));
    else if (p.endsWith(".js")) out.push(p);
  }
  return out;
}

const chunkDir = ".next/static/chunks";
let files: string[];
try {
  files = jsFiles(chunkDir);
} catch {
  console.error(`not ok - ${chunkDir} missing after build — format change?`);
  process.exit(1);
}

let totalBytes = 0;
let largest = { file: "(none)", bytes: 0 };
for (const file of files) {
  const bytes = statSync(file).size;
  totalBytes += bytes;
  if (bytes > largest.bytes) largest = { file: file.replace(chunkDir + "/", ""), bytes };
}

const totalKb = Math.round(totalBytes / 102.4) / 10;
const largestKb = Math.round(largest.bytes / 102.4) / 10;

const failures: string[] = [];
if (totalKb > budget.totalClientJsKb) {
  failures.push(`client JS totals ${totalKb} kB — over the ${budget.totalClientJsKb} kB budget`);
}
if (largestKb > budget.maxChunkKb) {
  failures.push(`largest chunk ${largest.file} is ${largestKb} kB — over the ${budget.maxChunkKb} kB budget`);
}

if (failures.length > 0) {
  for (const failure of failures) console.error(`not ok - ${failure}`);
  console.error(`\n${failures.length} bundle budget check(s) failed`);
  process.exit(1);
}

console.log(
  `Bundle budget: ${files.length} client chunks — total ${totalKb} kB (budget ${budget.totalClientJsKb} kB), ` +
    `largest ${largest.file} at ${largestKb} kB (budget ${budget.maxChunkKb} kB).`,
);
