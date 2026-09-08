#!/usr/bin/env tsx
/**
 * Migration integrity check — no database required.
 *
 * CI runs this before applying anything, because the ways a migration directory
 * goes wrong are all invisible until someone tries to deploy:
 *
 *   1. a file on disk with no journal entry → never applied, so the production
 *      schema silently lacks a column that db/schema.ts says exists;
 *   2. a journal entry with no file → every `drizzle-kit` command and every
 *      deploy fails on a missing file, usually at the worst moment;
 *   3. an idx that is not the dense 0..N-1 sequence drizzle-kit assumes (this
 *      happens when two branches each generate `0019_*` and one is pruned by
 *      hand — which this repository has actually done);
 *   4. a snapshot whose `prevId` chain does not line up, which makes the NEXT
 *      generated migration diff against the wrong state and quietly drop a column;
 *   5. a truncated or unbalanced statement, which only Postgres would find;
 *   6. destructive DDL (DROP TABLE / DROP COLUMN / TRUNCATE) without an explicit
 *      `-- allow destructive` marker, i.e. an unreviewed data loss.
 *
 * Two conventions of this repository that the checks have to respect rather than
 * assume, because getting them wrong produces 50 false alarms and a check people
 * ignore:
 *
 *   • drizzle-kit's `tag` already contains the zero-padded index
 *     ("0007_archive_two_step"), so the file for an entry is `${tag}.sql`.
 *   • snapshots exist for the generated migrations and not for the hand-written
 *     ones (0008–0016), because a snapshot is only needed by `drizzle-kit
 *     generate` to diff against — the migrator never reads it. Requiring one per
 *     entry would just be asking people to invent history.
 *
 * `npm run check:migrations`
 */
import { existsSync, readFileSync, readdirSync } from "node:fs";
import { basename, join } from "node:path";
import { getTableConfig } from "drizzle-orm/pg-core";
import * as schema from "../db/schema";

const ROOT = process.cwd();
const DIR = join(ROOT, "db", "migrations");
const META = join(DIR, "meta");
const JOURNAL = join(META, "_journal.json");
const ZERO_UUID = "00000000-0000-0000-0000-000000000000";

const problems: string[] = [];
const note = (msg: string) => problems.push(msg);

if (!existsSync(JOURNAL)) {
  console.error("::error::no migration journal at db/migrations/meta/_journal.json");
  process.exit(1);
}

const journal = JSON.parse(readFileSync(JOURNAL, "utf8")) as {
  version?: number;
  dialect?: string;
  entries?: Array<{ idx: number; version: string; when: number; tag: string; breakpoints?: boolean }>;
};
if (journal.version === undefined) note("journal is missing `version`");
if (journal.dialect !== "postgresql") note(`journal dialect is "${journal.dialect}", expected "postgresql"`);
const entries = journal.entries ?? [];
if (!Array.isArray(journal.entries) || entries.length === 0) {
  note("journal has no `entries`");
  report();
}

const sqlFiles = readdirSync(DIR)
  .filter((f) => f.endsWith(".sql"))
  .sort();

/* ── 1. files ↔ journal, one-to-one ───────────────────────────────────────── */
const tagged = new Map(entries.map((e) => [e.tag, e]));
for (const file of sqlFiles) {
  const tag = basename(file, ".sql");
  const entry = tagged.get(tag);
  if (!entry) note(`${file}: no journal entry (this migration would never be applied)`);
  const prefix = /^(\d+)_/.exec(tag)?.[1];
  if (prefix && entry && String(entry.idx).padStart(4, "0") !== prefix) {
    note(`${file}: file prefix ${prefix} does not match journal idx ${entry.idx}`);
  }
}
for (const e of entries) {
  if (!sqlFiles.includes(`${e.tag}.sql`)) note(`journal entry ${e.idx} has no file db/migrations/${e.tag}.sql`);
}
if (sqlFiles.length !== entries.length) {
  note(`${sqlFiles.length} SQL files but ${entries.length} journal entries — they must be one-to-one`);
}
for (let i = 0; i < entries.length; i++) {
  if (entries[i]!.idx !== i) note(`entry ${i} has idx=${entries[i]!.idx} — the journal must be dense and in order`);
}
// Every timestamp must at least be a plausible date (a 1970 `when` means a
// hand-written entry, which means it was not generated and may not match the
// snapshot it claims to describe).
for (const e of entries) {
  if (typeof e.when !== "number" || Number.isNaN(e.when) || e.when < 946_684_800_000) {
    note(`entry ${e.idx} has no plausible "when" timestamp`);
  }
}

/* ── 2. snapshots: chain + agreement with db/schema.ts ─────────────────────── */
/**
 * What the code believes, straight from drizzle rather than from a regex over
 * schema.ts: a text scan of nested `pgTable(...)` calls is the sort of thing that
 * quietly attributes one table's columns to another and reports a clean run.
 */
const declared = new Map<string, { columns: Set<string>; indexes: Set<string> }>();
for (const value of Object.values(schema)) {
  try {
    const cfg = getTableConfig(value as never);
    if (!cfg?.name) continue;
    declared.set(cfg.name, {
      columns: new Set(cfg.columns.map((c: { name: string }) => c.name)),
      indexes: new Set<string>([
        ...(cfg.indexes ?? []).map((i: { config?: { name?: string } }) => i.config?.name).filter(Boolean) as string[],
        ...(cfg.uniqueConstraints ?? []).map((u: { name?: string }) => u.name).filter(Boolean) as string[],
      ]),
    });
  } catch {
    /* not a table export */
  }
}
if (declared.size < 20) {
  throw new Error(`only ${declared.size} tables read from db/schema.ts — the accessor drifted, fix this check`);
}

const snapshotAt = (i: number) => join(META, `${String(i).padStart(4, "0")}_snapshot.json`);
const haveSnapshot = entries.map((_, i) => existsSync(snapshotAt(i)));
const firstSnapshot = haveSnapshot.findIndex(Boolean);
let previousId: string | undefined;
let latest: { file: string; parsed: Record<string, never> } | null = null;

for (let i = 0; i < entries.length; i++) {
  if (!haveSnapshot[i]) continue;
  const file = snapshotAt(i);
  let parsed: { id?: string; prevId?: string; tables?: Record<string, { columns?: Record<string, unknown> }> };
  try {
    parsed = JSON.parse(readFileSync(file, "utf8"));
  } catch (err) {
    note(`${basename(file)} is not valid JSON: ${(err as Error).message}`);
    continue;
  }
  // `id`/`prevId` are random UUIDs, not positions; the invariant is that each
  // snapshot's prevId is the id of the previous snapshot that EXISTS (gaps are
  // normal here), and that the first one starts from the zero UUID.
  if (i === firstSnapshot) {
    if (parsed.prevId !== ZERO_UUID) note(`${basename(file)} is the first snapshot but prevId is not the zero UUID`);
  } else if (previousId !== undefined && parsed.prevId !== previousId) {
    note(
      `${basename(file)} prevId=${parsed.prevId} does not match the previous snapshot id=${previousId} — ` +
        `the chain is broken, so the next generated migration will diff against the wrong state`
    );
  }
  previousId = parsed.id;
  latest = { file: basename(file), parsed: parsed as never };
}

if (latest) {
  // The newest snapshot is what `drizzle-kit generate` diffs against. If it is
  // behind db/schema.ts, the next "generate" emits a migration that adds a column
  // that already exists (a deploy-time error), or drops one (data loss).
  const tables = new Map<string, { columns: Set<string>; indexes: Set<string> }>();
  for (const [key, value] of Object.entries(latest.parsed.tables ?? {})) {
    const name = key.replace(/^public\./, "");
    tables.set(name, {
      columns: new Set(Object.keys((value as { columns?: Record<string, unknown> }).columns ?? {})),
      indexes: new Set(Object.keys((value as { indexes?: Record<string, unknown> }).indexes ?? {})),
    });
  }
  for (const [name, want] of declared) {
    const got = tables.get(name);
    if (!got) {
      note(`${latest.file} (latest snapshot) has no table "${name}" that db/schema.ts declares — generate a migration`);
      continue;
    }
    for (const col of want.columns) {
      if (!got.columns.has(col)) note(`${latest.file} is missing column "${name}.${col}" — the next migration would re-add it`);
    }
    for (const idx of want.indexes) {
      if (!got.indexes.has(idx)) note(`${latest.file} is missing index "${idx}" declared in db/schema.ts — the next migration would re-create it`);
    }
  }
  for (const name of tables.keys()) {
    if (!declared.has(name)) note(`db/schema.ts has no table "${name}" that the latest snapshot declares (dropped without a migration?)`);
  }
}

/* ── 3. statement sanity ───────────────────────────────────────────────────── */
for (const file of sqlFiles) {
  const raw = readFileSync(join(DIR, file), "utf8");
  const entry = tagged.get(basename(file, ".sql"));
  const fragments = raw
    .split("--> statement-breakpoint")
    .map((x) => x.trim())
    .filter(Boolean);
  if (entry?.breakpoints && fragments.length === 1 && (raw.match(/;/g) ?? []).length > 1) {
    note(`${file}: the journal says breakpoints are used, but several statements share one fragment`);
  }
  fragments.forEach((stmt, i) => {
    // Strip comments and string literals, then check the bracket balance: a
    // truncated tail (the classic bad merge) is a syntax error only the server
    // would find, at deploy time.
    let clean = stmt;
    for (const re of [/--.*$/gm, /"(?:[^"\\]|\\.)*"/g, /'(?:[^'\\]|\\.)*'/g]) clean = clean.replace(re, "");
    const open = (clean.match(/\(/g) ?? []).length;
    const close = (clean.match(/\)/g) ?? []).length;
    if (open !== close) note(`${file} statement ${i}: unbalanced parentheses (${open} "(" vs ${close} ")")`);
    for (const quote of ['"', "'"]) {
      if ((clean.split(quote).length - 1) % 2 !== 0) note(`${file} statement ${i}: unterminated ${quote} string`);
    }
    if (!/;\s*$/.test(stmt)) note(`${file} statement ${i}: does not end with a semicolon`);
  });

  // Destructive DDL has to be explicitly marked, so it cannot arrive by accident
  // in a generated diff of a hand-edited schema.
  if (/drop\s+table\s/i.test(raw) && !/-- allow destructive/.test(raw)) {
    note(`${file}: DROP TABLE without an "-- allow destructive" marker`);
  }
  if (/drop\s+column/i.test(raw) && !/-- allow destructive/.test(raw)) {
    note(`${file}: DROP COLUMN without an "-- allow destructive" marker`);
  }
  if (/\btruncate\s+/i.test(raw)) {
    note(`${file}: TRUNCATE in a migration (destroys data and is not replay-safe)`);
  }
}

report();

function report(): never {
  if (problems.length) {
    console.error(`\nmigrations: ${problems.length} problem(s)\n`);
    for (const p of problems) console.error(`  ✗ ${p}`);
    console.error(
      "\nFix by regenerating (`npx drizzle-kit generate`) rather than editing a migration\nthat has already been applied somewhere. Add an `-- allow destructive` marker only\nwhen dropping data is the actual decision.\n"
    );
    process.exit(1);
  }
  console.log(
    `migrations: ${entries.length} entries and ${sqlFiles.length} files agree, snapshots chain to the current schema, ${
      sqlFiles.length
    } files parse with balanced statements`
  );
  process.exit(0);
}
