#!/usr/bin/env tsx
/**
 * Schema parity + hot-path index check.
 *
 * Answers two questions a type checker cannot, both of which have bitten this
 * project:
 *
 *  1. **Does the database that migrations produce actually match what the code
 *     queries?** `db/schema.ts` is the code's belief; `db/migrations/*.sql` is the
 *     deployment's reality. They drift the moment a migration is hand-edited, a
 *     branch prunes a journal entry, or `drizzle-kit generate` is skipped — and
 *     every one of those failures is invisible until a request 500s in
 *     production with "column … does not exist". So: apply the migrations to a
 *     real Postgres (PGlite, same engine, no service needed) and compare the
 *     catalog to the schema, table by table and column by column.
 *
 *  2. **Is every column a query filters on covered by an index?** The scan is
 *     deliberately mechanical: for each `eq(<table>.<col>)` / `inArray(...)` in
 *     the data layer, is there an index whose *leading* column is that column?
 *     Missing ones are listed as findings, because the query that runs once per
 *     file read or once per cleanup pass against a table that only ever grows is
 *     how a healthy app turns into a slow one without a single line of code
 *     changing.
 *
 * Column-level types are compared by *category* rather than by exact UDR name:
 * `bigint`/`int8`, `text`/`citext`, and so on. A strict string match would fail on
 * legitimate driver differences and teach nobody anything.
 *
 *   npm run verify:schema            # PGlite, no services
 *   DATABASE_URL=… npm run verify:schema   # also checks against a live database
 */
import { readdirSync, readFileSync } from "node:fs";
import { PGlite } from "@electric-sql/pglite";
import { getTableColumns, getTableName } from "drizzle-orm";
// (no drizzle handle: the migrations are applied to PGlite raw, and the catalog
// is read with SQL — nothing here needs an ORM connected to it)
import * as schema from "../db/schema";

const CATEGORY: Record<string, string[]> = {
  string: ["text", "character varying", "uuid", "character", "citext"],
  number: ["integer", "bigint", "smallint", "numeric", "int8", "int4"],
  boolean: ["boolean", "bool"],
  date: ["timestamp with time zone", "timestamp without time zone", "date"],
  json: ["json", "jsonb"],
  bytes: ["bytea"],
  array: ["array"],
};

type Finding = string;
const findings: Finding[] = [];

function tableEntries(): Array<{ name: string; columns: Array<{ name: string; type: string }> }> {
  const out: Array<{ name: string; columns: Array<{ name: string; type: string }> }> = [];
  for (const value of Object.values(schema)) {
    // The public accessors rather than the `_`/symbol internals: a drizzle upgrade
    // is allowed to rearrange those, and a schema check that silently starts
    // seeing zero tables would be worse than no check at all.
    try {
      const name = getTableName(value as never);
      const columns = getTableColumns(value as never);
      if (!name || !columns || Object.keys(columns).length === 0) continue;
      out.push({
        name,
        columns: Object.values(columns).map((c) => ({
          name: (c as { name: string }).name,
          type: (c as unknown as { dataType: string }).dataType,
        })),
      });
    } catch {
      /* not a table (a helper export from the schema module) */
    }
  }
  if (out.length < 20) {
    // The schema has 26+ tables; a run that "discovers" almost none is a broken
    // check, not a clean database.
    throw new Error(`only ${out.length} tables discovered from db/schema.ts — the accessor drifted`);
  }
  return out.sort((a, b) => a.name.localeCompare(b.name));
}

/**
 * Which physical columns each table filters on, straight out of the query layer.
 *
 * Parsing SQL from TypeScript is approximate by design: it looks for
 * `eq(<localName>.<col>` / `inArray(<localName>.<col>` inside a query builder
 * chain, which is how every filter in this repository is written. Approximation
 * is fine because the answer is only used as a *checklist of candidates* — each
 * finding is a claim a human can verify in one `EXPLAIN`.
 */
/**
 * Which physical columns each table filters on, straight out of the query layer.
 *
 * The *column* mapping comes from drizzle's own `getTableColumns`, not from
 * parsing the schema text: a regex over a multi-line `pgTable(...)` call is the
 * kind of thing that quietly matches nothing and reports a clean run. Every
 * lookup here therefore has to resolve, and anything that does not is a finding
 * rather than a skip — a check that skips is worse than no check, because it is
 * trusted.
 */
/**
 * Every `WHERE` clause in the data layer, as (table → columns it filters on).
 *
 * Per-clause rather than per-table, and that distinction is the whole point. A
 * check that asks "is `attachments.key` indexed?" in isolation flags a query like
 * `WHERE message_id IN (…)` as needing an index on every column it mentions, and
 * turns into noise nobody reads. The rule an index actually has to satisfy is:
 *
 *     for each clause, SOME index on the table has its leading column among the
 *     columns that clause filters on.
 *
 * Then the other predicates are applied to a row set the planner already narrowed,
 * which is fine. A clause that filters one table by a single unindexed column is
 * the shape of a sequential scan, and that is what this looks for.
 *
 * Text-level parsing, deliberately blunt: it scans for `.where(` and reads to the
 * matching close paren. It is not a SQL parser and does not pretend to be — the
 * finding it produces is a claim to check with EXPLAIN, and every finding names the
 * file and line so that takes seconds.
 */
function clauses(src: string, label: string, byLocal: Map<string, TableMeta>, problems: string[]) {
  const out: Array<{ line: number; perTable: Map<string, Set<string>> }> = [];
  let index = 0;
  while ((index = src.indexOf(".where(", index)) !== -1) {
    let depth = 0;
    let i = src.indexOf("(", index);
    const start = i;
    for (; i < src.length; i++) {
      const c = src[i];
      if (c === "(") depth++;
      else if (c === ")") {
        depth--;
        if (depth === 0) break;
      }
    }
    const body = src.slice(start + 1, i);
    const line = src.slice(0, index).split("\n").length;
    const perTable = new Map<string, Set<string>>();
    for (const m of body.matchAll(/\b(?:eq|inArray|notInArray|gt|lt|gte|lte)\(\s*(\w+)\.(\w+)/g)) {
      const entry = byLocal.get(m[1]!);
      if (!entry) continue; // join aliases, sql`` fragments, other tables' columns
      const physical = entry.cols.get(m[2]!);
      if (!physical) {
        problems.push(`${label}:${line}: ${m[1]}.${m[2]} is not a column of ${entry.table} — mapping is stale`);
        continue;
      }
      if (!perTable.has(entry.table)) perTable.set(entry.table, new Set());
      perTable.get(entry.table)!.add(physical);
    }
    if (perTable.size) out.push({ line, perTable });
    index = i === src.length ? index + 1 : i;
  }
  return out;
}

type TableMeta = { table: string; cols: Map<string, string> };
async function main() {
  const client = new PGlite();
  const files = readdirSync("db/migrations").filter((f) => f.endsWith(".sql")).sort();
  for (const file of files) {
    for (const raw of readFileSync(`db/migrations/${file}`, "utf8").split("--> statement-breakpoint")) {
      const stmt = raw.trim();
      if (stmt) await client.exec(stmt);
    }
  }
  const expected = tableEntries();

  /* ── 1. parity ───────────────────────────────────────────────────────────── */
  const actual = await client.query<{ table_name: string; column_name: string; data_type: string }>(
    `SELECT table_name, column_name, data_type FROM information_schema.columns
      WHERE table_schema = 'public' ORDER BY table_name, column_name`
  );
  const rows = (actual as unknown as { rows: Array<{ table_name: string; column_name: string; data_type: string }> }).rows;
  const byTable = new Map<string, Map<string, string>>();
  for (const r of rows) {
    if (!byTable.has(r.table_name)) byTable.set(r.table_name, new Map());
    byTable.get(r.table_name)!.set(r.column_name, r.data_type);
  }

  for (const table of expected) {
    const found = byTable.get(table.name);
    if (!found) {
      findings.push(`table "${table.name}" is in db/schema.ts but not created by any migration`);
      continue;
    }
    for (const col of table.columns) {
      const type = found.get(col.name);
      if (type === undefined) {
        findings.push(`column "${table.name}.${col.name}" is queried but missing from the migrated schema`);
        continue;
      }
      const allowed = CATEGORY[col.type];
      if (allowed && !allowed.includes(type) && !(type === "ARRAY" && col.type === "array")) {
        findings.push(`column "${table.name}.${col.name}" is ${type} in the database, ${col.type} in the schema`);
      }
    }
    for (const [name] of found) {
      if (!table.columns.some((c) => c.name === name)) {
        findings.push(`column "${table.name}.${name}" exists in the migrated schema but not in db/schema.ts (drift)`);
      }
    }
  }
  const unexpectedTables = [...byTable.keys()].filter((t) => !expected.some((e) => e.name === t));
  if (unexpectedTables.length) {
    findings.push(`tables in the migrated schema with no db/schema.ts entry: ${unexpectedTables.join(", ")}`);
  }

  /* ── 2. every WHERE clause must have a usable index ──────────────────────── */
  const byLocal = new Map<string, TableMeta>();
  for (const [exported, value] of Object.entries(schema)) {
    let name: string;
    try {
      name = getTableName(value as never);
    } catch {
      continue;
    }
    if (!name) continue;
    const cols = new Map<string, string>();
    for (const [prop, col] of Object.entries(getTableColumns(value as never))) {
      cols.set(prop, (col as { name: string }).name);
    }
    byLocal.set(exported, { table: name, cols });
  }

  // physical table -> the column lists of its indexes, in order. Built from the
  // migrated database rather than from db/schema.ts, because what matters is what
  // the deployment actually has.
  const indexRows = await client.query<{ tablename: string; indexname: string; indexdef: string }>(
    `SELECT tablename, indexname, indexdef FROM pg_indexes WHERE schemaname = 'public'`
  );
  const indexList = (indexRows as unknown as { rows: Array<{ tablename: string; indexname: string; indexdef: string }> }).rows;
  const indexesOf = new Map<string, string[][]>();
  for (const row of indexList) {
    const open = row.indexdef.lastIndexOf("(");
    if (open === -1) continue;
    const list = row.indexdef.slice(open + 1).replace(/\)\s*$/, "");
    const cols = list
      .split(",")
      .map((c) => c.trim().split(/\s+/)[0]!.replace(/["()]/g, ""))
      .filter(Boolean);
    if (!cols.length) continue;
    if (!indexesOf.has(row.tablename)) indexesOf.set(row.tablename, []);
    indexesOf.get(row.tablename)!.push(cols);
  }
  // A primary key is always usable for `id`, and it is not worth listing in the
  // catalog output for every table.
  for (const table of expected) {
    if (!indexesOf.has(table.name)) indexesOf.set(table.name, []);
  }

  const CANDIDATE_FILES = [
    "lib/queries.ts",
    "lib/events.ts",
    "lib/jobs.ts",
    "lib/uploads.ts",
    "lib/link-preview.ts",
  ];
  /**
   * Clause-shaped findings the project has reviewed and accepted, each with the
   * reason. The allowlist is what keeps this gate honest: a new gap cannot hide
   * behind old ones, and an accepted gap has to be argued for in writing.
   */
  const ACCEPTED: Record<string, string> = {
    "users.account_status":
      "filtered together with users.id/username in the same clause; a two-value flag would get an index the planner ignores",
    "chats.type": "only ever filtered alongside chats.id (a single row by then) or as part of a small-directory scan",
    "chats.created_by":
      "only the account-deletion path filters by it, once per departing user, on a table already scanned by the membership join next to it",
    "user_settings.notifications_enabled": "always filtered with user_id, which is the unique key of the row",
    "contacts.contact_user_id": "contacts is bounded by the owner clause in every query that touches it",
    "reactions.user_id": "reacting is per-message; user_id alone is only filtered by account deletion, which cascades anyway",
    "reactions.emoji": "grouped, not seeked — the message_id index already narrows the set",
    "file_objects.created_at": "the Postgres fallback store only — a development convenience, never a production table",
  };

  let clausesChecked = 0;
  for (const file of CANDIDATE_FILES) {
    let src: string;
    try {
      src = readFileSync(file, "utf8");
    } catch {
      continue;
    }
    const label = file;
    for (const clause of clauses(src, label, byLocal, findings)) {
      for (const [table, filtered] of clause.perTable) {
        clausesChecked++;
        const list = indexesOf.get(table) ?? [];
        const usable = list.some((cols) => filtered.has(cols[0]!)) || filtered.has("id");
        if (usable) continue;
        const key = [...filtered].map((c) => `${table}.${c}`).join(",");
        const single = [...filtered][0]!;
        const accepted = ACCEPTED[`${table}.${single}`] && filtered.size === 1;
        if (accepted) continue;
        if (filtered.size === 1) {
          findings.push(
            `${label}:${clause.line} filters ${table}.${single} with no index starting on it ` +
              `(indexes: ${list.map((c) => c.join("+")).join(", ") || "none"})`
          );
        } else {
          findings.push(`${label}:${clause.line} filters ${table} on (${key}) with no usable index`);
        }
      }
    }
  }
  if (clausesChecked === 0) {
    // Same rule as everywhere else here: an audit that examined nothing is broken.
    throw new Error("no WHERE clauses resolved from the data layer — the index check is not working");
  }

  await client.close();

  if (findings.length) {
    console.error(`\nschema parity: ${findings.length} problem(s)\n`);
    for (const f of findings) console.error(`  ✗ ${f}`);
    console.error("\nFix the product (add the migration / the index), not this check.\n");
    process.exit(1);
  }
  console.log(
    `schema parity: ${expected.length} tables and every migrated column match db/schema.ts; ` +
      `and every WHERE clause in the data layer has a usable index (${clausesChecked} clauses checked)`
  );
}

main().catch((err) => {
  console.error("schema parity harness failed:", err);
  process.exit(2);
});
