/**
 * verify:storage — range reads must not move whole rows.
 *
 * Runs as its OWN process, and that is not a stylistic choice. `lib/db` binds
 * its handle once, at import time (`export const db = createDb()`), so the
 * demo-database seam only works if it is in place before anything imports that
 * module. By the time scripts/verify.ts reaches a section in the middle of a
 * 12,000-line run, something has already imported it and the seam is inert —
 * which makes it impossible to drive a real storage read from there. A fresh
 * process is the only honest way to exercise the shipped function against a
 * real Postgres.
 *
 * What it guards, concretely: both media routes used to answer a byte-range
 * request by calling getObject() — a SELECT * — and slicing the result in
 * memory. An audio player issues a fresh range request on every seek, so a
 * 2 MB song played once and seeked five times moved about 12 MB out of the
 * database to deliver 2 MB of audio. On a host that meters public network
 * transfer that is the difference between a music library that costs nothing
 * and one that exhausts its monthly allowance and switches the database off.
 */
import { PGlite } from "@electric-sql/pglite";
import { drizzle } from "drizzle-orm/pglite";
import { mkdtempSync, readFileSync, readdirSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import * as schema from "../db/schema";

let checks = 0;
let failures = 0;

function check(ok: boolean, label: string): void {
  checks++;
  if (!ok) failures++;
  console.log(`  ${ok ? "✅" : "❌"} ${label}`);
}

async function main(): Promise<void> {
  console.log("\n── verify:storage — range reads move only the requested bytes ──\n");

  // Replay the real migrations so file_objects is the production shape rather
  // than DDL this script made up.
  const client = new PGlite();
  const migrations = readdirSync(new URL("../db/migrations", import.meta.url))
    .filter((f) => f.endsWith(".sql"))
    .sort();
  for (const file of migrations) {
    const text = readFileSync(new URL(`../db/migrations/${file}`, import.meta.url), "utf8");
    for (const raw of text.split("--> statement-breakpoint")) {
      const stmt = raw.trim();
      if (stmt) await client.exec(stmt);
    }
  }

  // Every query the storage layer issues, captured verbatim.
  const queries: string[] = [];
  const db = drizzle(client, {
    schema,
    logger: { logQuery: (q: string) => queries.push(q) } as never,
  });

  // Must happen before `@/lib/storage` (and therefore `./db`) is first imported.
  (globalThis as Record<string, unknown>)["__MATCHAT_DEMO_DB__"] = db;

  const storage = await import("../lib/storage");
  const uploadDir = mkdtempSync(join(tmpdir(), "matchat-storage-"));
  process.env.STORAGE_BACKEND = "db";
  process.env.STORAGE_UPLOAD_DIR = uploadDir;

  const KEY = "attachments/audio/range-probe.mp3";
  const payload = new Uint8Array(1024);
  for (let i = 0; i < payload.length; i++) payload[i] = i % 251;
  await storage.putObject({ key: KEY, body: payload, contentType: "audio/mpeg" });

  // ── The window is exactly what was asked for ────────────────────────────
  queries.length = 0;
  const win = await storage.getObjectSlice(KEY, 100, 50);
  check(!!win && win.body.byteLength === 50, "a 50-byte range comes back as 50 bytes, not the whole file");
  check(!!win && win.total === 1024, "…and reports the object's full length, for a correct Content-Range");
  check(
    !!win && win.body[0] === 100 % 251 && win.body[49] === 149 % 251,
    "…and the bytes are the requested window, not an off-by-one neighbour"
  );
  check(
    !!win && win.contentType === "audio/mpeg",
    "…and the stored content type survives the partial read"
  );

  const tail = await storage.getObjectSlice(KEY, 900, null);
  check(
    !!tail && tail.body.byteLength === 124 && tail.total === 1024,
    "an open-ended range reads to the end of the object"
  );

  const past = await storage.getObjectSlice(KEY, 5000, 10);
  check(
    !!past && past.body.byteLength === 0 && past.total === 1024,
    "a range starting past the end is empty with an honest total — the 416 case"
  );

  check(
    (await storage.getObjectSlice("attachments/audio/does-not-exist.mp3", 0, null)) === null,
    "a missing key reads as null, not as an empty file"
  );
  check(
    (await storage.getObjectSlice("../etc/passwd", 0, null)) === null,
    "…and a path-traversal key is refused before any query runs"
  );

  // ── The load-bearing half: the SQL itself ───────────────────────────────
  /*
   * Correct windows could still be produced by reading everything and slicing
   * in JavaScript — which is exactly the bug. So assert on the query the real
   * function issued: the select list may name "data" only from inside a
   * function (octet_length / substring), never as a column that gets shipped
   * back over the wire.
   */
  const sliceSql = queries.join(" ");
  const selectList = sliceSql.slice(sliceSql.indexOf("SELECT"), sliceSql.indexOf("FROM"));
  check(/substring\("data"/i.test(selectList), "the range read asks Postgres for a substring of the blob");
  check(
    /octet_length\("data"\)/i.test(selectList),
    "…and gets the total from octet_length(), which never moves the bytes"
  );
  /*
   * The precise rule: a column that is SELECTed appears as `, "data"` or
   * `select "data"`; a column passed to a function appears as `("data"`. So
   * every mention of the blob in the select list must be preceded by an open
   * paren. (Stripping `fn("data")` and looking for leftovers does NOT work —
   * `substring("data" FROM … FOR …)` has its closing paren far away, so it
   * survives the strip and the check fails on correct SQL. Found by mutation.)
   */
  const everyDataIsAnArgument = (list: string): boolean =>
    [...list.matchAll(/"data"/g)].every((m) => list[(m.index ?? 0) - 1] === "(");
  check(
    everyDataIsAnArgument(selectList),
    "…and never selects the blob column itself, so the whole row cannot cross the wire"
  );

  // Contrast, so the check above cannot pass vacuously: the full read this
  // replaced really does ship the column as a column.
  queries.length = 0;
  await storage.getObject(KEY);
  const fullSql = queries.join(" ");
  const fullSelect = fullSql.slice(fullSql.indexOf("select"), fullSql.indexOf("from"));
  check(
    fullSelect.includes('"data"') && !everyDataIsAnArgument(fullSelect),
    "(control) the whole-object read does select the blob as a column — so the assertion above is not vacuous"
  );

  rmSync(uploadDir, { recursive: true, force: true });
  await client.close();

  console.log(
    `\n── ${failures === 0 ? `✅ ALL ${checks} STORAGE CHECKS PASSED` : `❌ ${failures} OF ${checks} STORAGE CHECKS FAILED`} ──\n`
  );
  process.exit(failures === 0 ? 0 : 1);
}

main().catch((e) => {
  console.error("harness error:", e);
  process.exit(2);
});
