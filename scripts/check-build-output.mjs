#!/usr/bin/env node
/**
 * Assert the production build produced a *complete, deployable* output.
 *
 * `next build` exiting 0 is necessary and not sufficient. Three failures this
 * catches that a green build happily reports as success:
 *
 *   • a route file that compiled but was never registered (a bad export name, or
 *     a dynamic segment that lost its folder), so the endpoint 404s in
 *     production while every test that imports the handler directly stays green;
 *   • a route that got prerendered at build time when it must be dynamic — an
 *     API route baked into the prerender manifest serves a snapshot of the build
 *     machine's environment to every visitor (this is exactly what
 *     `export const dynamic = "force-dynamic"` exists to prevent, and a missing
 *     line is invisible until someone reads a stale response);
 *   • a client chunk missing for a page, which surfaces as a blank screen with a
 *     404 in the network tab rather than as a build error;
 *   • a build-time secret — or the Blob SDK's API-host override — compiled into
 *     the client bundle, which no later check can undo.
 *
 * It reads only the manifests Next writes, so it works the same in CI and after a
 * local `npm run build`.
 */
import { readFileSync, existsSync, readdirSync, statSync } from "node:fs";
import { join } from "node:path";

const ROOT = process.cwd();
const NEXT = join(ROOT, ".next");
const problems = [];
const note = (m) => problems.push(m);

if (!existsSync(NEXT)) {
  console.error("::error::.next not found — run `npm run build` before checking its output");
  process.exit(1);
}

/* ── the build itself ──────────────────────────────────────────────────────── */
const buildIdPath = join(NEXT, "BUILD_ID");
if (!existsSync(buildIdPath)) note("no .next/BUILD_ID — the build did not finish");
const buildId = existsSync(buildIdPath) ? readFileSync(buildIdPath, "utf8").trim() : "";
if (buildId && buildId.length < 4) note(`suspicious BUILD_ID: "${buildId}"`);

const requiredFile = join(NEXT, "required-server-files.json");
if (!existsSync(requiredFile)) {
  note("no required-server-files.json — the output is not a deployable server bundle");
}

/* ── route manifest: every endpoint the app depends on must be registered ──── */
function readJson(...parts) {
  const p = join(NEXT, ...parts);
  if (!existsSync(p)) {
    note(`missing ${parts.join("/")} — cannot verify the build output`);
    return null;
  }
  try {
    return JSON.parse(readFileSync(p, "utf8"));
  } catch (err) {
    note(`${parts.join("/")} is not valid JSON: ${err.message}`);
    return null;
  }
}

// Next 16 with the app router: `.next/app-path-routes-manifest.json` maps each
// entry (`/(app)/api/messages/route`) to its URL, and
// `.next/server/app-paths-manifest.json` maps it to the compiled file. Both live
// where they live — guessing a path and finding nothing is how a build check
// starts failing for reasons that have nothing to do with the build.
const appRoutes = readJson("app-path-routes-manifest.json") ?? {};
const appPaths = readJson("server", "app-paths-manifest.json") ?? {};
const registered = new Set(Object.values(appRoutes).map((v) => String(v)));

/**
 * The routes whose absence means "a feature silently does not exist in
 * production". Each is load-bearing for something a user (or a cron, or a
 * recovery mail) touches, which is why they are listed explicitly instead of
 * being compared to a directory walk: the point is to notice when one goes away.
 */
const CRITICAL_ROUTES = [
  "/api/auth/[...all]", // every sign-in, sign-up, verification and reset
  "/api/me",
  "/api/chats",
  "/api/messages",
  "/api/events", // the realtime stream
  "/api/uploads",
  "/api/uploads/init", // direct-to-storage grant
  "/api/uploads/complete", // the measurement that makes an upload referenceable
  "/api/files/[...key]", // authorized object reads
  "/api/links/preview", // SSRF-guarded unfurling
  "/api/links/image", // the proxy that keeps previews from being tracking pixels
  "/api/cron/cleanup", // scheduled maintenance
  "/api/health",
  "/api/migrate",
];
for (const route of CRITICAL_ROUTES) {
  if (!registered.has(route)) note(`route ${route} is not in the build's route manifest`);
}
const CRITICAL_PAGES = ["/login", "/register", "/forgot-password", "/reset-password", "/verify-email"];
for (const page of CRITICAL_PAGES) {
  if (!registered.has(page)) note(`page ${page} is not in the build's route manifest — the app is unreachable or recovery is broken`);
}

// Count, not just presence: an `app/api/**\/route.ts` that Next did not register
// (a bad export name, a file outside the app router's view) is otherwise silent.
function countRouteFiles(dir, base = "") {
  let n = 0;
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const rel = `${base}/${entry.name}`;
    if (entry.isDirectory()) n += countRouteFiles(join(dir, entry.name), rel);
    else if (entry.name === "route.ts" || entry.name === "route.tsx") n++;
  }
  return n;
}
const apiRoutesBuilt = [...registered].filter((r) => r.startsWith("/api/")).length;
const apiRoutesInRepo = existsSync(join(ROOT, "app", "api")) ? countRouteFiles(join(ROOT, "app", "api")) : -1;
if (apiRoutesInRepo >= 0 && apiRoutesBuilt !== apiRoutesInRepo) {
  note(
    `the repository has ${apiRoutesInRepo} app/api/**/route.ts files but the build registered ${apiRoutesBuilt} — a route silently dropped out`
  );
}

// The compiled file must exist for every route we consider critical, since a
// manifest entry with no bundle is a runtime 404.
for (const [entry, url] of Object.entries(appRoutes)) {
  if (!CRITICAL_ROUTES.includes(String(url)) && !CRITICAL_PAGES.includes(String(url))) continue;
  const file = appPaths[entry];
  if (!file) {
    note(`${url}: no compiled entry in server/app-paths-manifest.json`);
    continue;
  }
  if (!existsSync(join(NEXT, "server", file))) note(`${url}: ${file} is missing from .next/server`);
}

/* ── nothing dynamic may be prerendered ───────────────────────────────────── */
const prerender = readJson("prerender-manifest.json");
if (prerender) {
  const prerenderedPaths = new Set(Object.keys(prerender.routes ?? {}));
  // /api/* that must never be a static snapshot: a prerendered API route returns
  // build-time data (or build-time emptiness) forever, to everyone.
  const mustNotBeStatic = [
    "/api/health",
    "/api/me",
    "/api/chats",
    "/api/messages",
    "/api/uploads",
    "/api/uploads/init",
    "/api/links/preview",
    "/api/links/image",
    "/api/cron/cleanup",
    "/api/events",
  ];
  for (const path of mustNotBeStatic) {
    if (prerenderedPaths.has(path)) {
      note(`${path} was PRERENDERED — it must be dynamic (add export const dynamic = "force-dynamic")`);
    }
  }
  // The logged-in shell has to be per-session. If `/` ever becomes static the
  // first visitor's redirect is served to everyone.
  if (prerenderedPaths.has("/")) note("/ was prerendered — the app root must resolve the session per request");
}

/* ── the SSE route must be real, not a stub ────────────────────────────────── */
{
  const eventsEntry = Object.entries(appRoutes).find(([, url]) => url === "/api/events");
  const compiled = eventsEntry ? appPaths[eventsEntry[0]] : null;
  const file = compiled ? join(NEXT, "server", compiled) : null;
  if (!file || !existsSync(file)) {
    note("/api/events has no compiled bundle — the realtime stream would not exist");
  } else if (statSync(file).size < 500) {
    note(`/api/events compiled to ${statSync(file).size} bytes — suspiciously small, did the handler tree-shake away?`);
  }
}

/* ── client assets ─────────────────────────────────────────────────────────── */
{
  // Next serves client assets from /_next/static/…; the build id directory and the
  // chunk pool are both required, and either being empty is a blank page with a
  // 404 in the network tab rather than a build failure.
  const staticDir = join(NEXT, "static");
  if (!existsSync(join(staticDir, buildId))) {
    note(`.next/static/${buildId} is missing — every browser request for a chunk would 404`);
  }

  // The chunk pool is NOT at a fixed path. `static/chunks` is the webpack
  // layout; Turbopack may emit per-build-id, and on Vercel the builder hoists
  // `_next/static` into its own CDN output during `onBuildComplete`, which runs
  // before this script — so a build that is entirely correct can legitimately
  // have no `.next/static/chunks` here. Asserting that one path is what turned
  // every deployment red while `next build` stayed green.
  //
  // So ask the question the check actually cares about — did a client bundle get
  // produced at all — across every place the chunks could plausibly live, and only
  // fail when none of them hold real client JavaScript.
  const CLIENT_DIRS = [
    join(staticDir, "chunks"),
    join(staticDir, buildId),
    join(ROOT, ".vercel", "output", "static", "_next", "static"),
  ];
  // The build-id directory also holds manifests, which are not the bundle;
  // counting them would let an empty client build pass this check.
  const isClientChunk = (f) => String(f).endsWith(".js") && !/(^|[\\/])_[a-zA-Z]*[Mm]anifest.*\.js$/.test(String(f));

  let clientJs = 0;
  let foundIn = null;
  for (const dir of CLIENT_DIRS) {
    if (!existsSync(dir)) continue;
    const n = readdirSync(dir, { recursive: true }).filter(isClientChunk).length;
    if (n > 0 && clientJs === 0) {
      clientJs = n;
      foundIn = dir.slice(ROOT.length + 1);
    } else if (n > 0) {
      clientJs += n;
    }
  }
  if (clientJs === 0) {
    if (process.env.VERCEL === "1" && existsSync(join(staticDir, buildId))) {
      // Vercel's builder moves `_next/static` into its own CDN output during
      // onBuildComplete, which runs before this script. The build id directory is
      // still in place, which is the part a genuinely broken build loses, so the
      // hoist is accepted rather than guessed at — but it is reported, so a real
      // client-bundle failure on Vercel is never silently un-witnessed here.
      process.stdout.write(
        "client bundle: hoisted by the Vercel builder — asset presence is Vercel's job, not this script's\n"
      );
    } else {
      note(
        "no client JavaScript under .next/static or the hoisted Vercel static output — " +
          "the client bundle did not build (checked: " +
          CLIENT_DIRS.map((d) => d.slice(ROOT.length + 1)).join(", ") +
          ")"
      );
    }
  } else if (clientJs < 3) {
    note(`only ${clientJs} client chunk(s) found in ${foundIn} — a real app bundles more than this`);
  } else {
    process.stdout.write(`client bundle: ${clientJs} chunk(s) in ${foundIn}\n`);
  }
}

/* ── the build machine's own settings must not travel to the browser ───────── */
{
  /*
   * The Blob SDK reads NEXT_PUBLIC_VERCEL_BLOB_API_URL at *build* time in the
   * browser bundle, and Next inlines every NEXT_PUBLIC_ value it finds. That
   * makes this variable the one host override the server-side guard in
   * lib/blob-sdk-host.ts cannot take back: once a chunk carries a custom host,
   * every client upload token in every browser is POSTed there. Refusing the
   * build is the only place left to refuse it.
   */
  const overrideVars = ["NEXT_PUBLIC_VERCEL_BLOB_API_URL"];
  for (const name of overrideVars) {
    if ((process.env[name] ?? "").trim()) {
      note(
        `${name} is set at build time — it is compiled into the client bundle and decides where ` +
          `upload credentials are sent. Unset it for the build and use BLOB_API_URL instead.`
      );
    }
  }

  /*
   * "Build output must not leak secrets" was a claim in the CI step's name with
   * nothing behind it. This is the something: every secret-shaped variable the
   * build process can see is searched for, verbatim, in the client chunks. A
   * value that only exists on the server cannot be leaked by this build; a value
   * that was pasted into a NEXT_PUBLIC_ variable would have been.
   *
   * Short values are skipped: a five-character "secret" would match ordinary
   * JavaScript and turn the check into noise.
   */
  const secretVars = [
    "BETTER_AUTH_SECRET",
    "DATABASE_URL",
    "BLOB_READ_WRITE_TOKEN",
    "BLOB_STORE_ID",
    "S3_SECRET_ACCESS_KEY",
    "TRANSCRIPTION_OPENAI_API_KEY",
    "TURN_SHARED_SECRET",
    "CRON_SECRET",
    "VAPID_PRIVATE_KEY",
    "RESEND_API_KEY",
    "SMTP_PASSWORD",
  ];
  const live = secretVars
    .map((name) => [name, (process.env[name] ?? "").trim()])
    .filter(([, value]) => value.length >= 8);
  if (live.length) {
    const staticDir = join(NEXT, "static");
    const files = existsSync(staticDir)
      ? readdirSync(staticDir, { recursive: true })
          .map((f) => join(staticDir, String(f)))
          .filter((f) => f.endsWith(".js") && statSync(f).isFile())
      : [];
    const leaked = [];
    for (const file of files) {
      const text = readFileSync(file, "utf8");
      for (const [name, value] of live) {
        if (text.includes(value)) leaked.push(`${name} → ${file.slice(ROOT.length + 1)}`);
      }
    }
    if (leaked.length) {
      for (const hit of leaked.slice(0, 5)) note(`a build-time secret is in a client chunk: ${hit}`);
      note("rotate the leaked value; it is in the shipped JavaScript, not just in the repository");
    } else {
      process.stdout.write(`secret scan: ${live.length} variable(s) checked against ${files.length} client chunk(s)\n`);
    }
  }
}

if (problems.length) {
  console.error(`\nbuild output: ${problems.length} problem(s)\n`);
  for (const p of problems) console.error(`  ✗ ${p}`);
  console.error("");
  process.exit(1);
}
console.log(
  `build output: BUILD_ID ${buildId}, ${registered.size} routes (${apiRoutesBuilt} API) — every critical route and page registered, nothing dynamic prerendered, client assets accounted for`
);
