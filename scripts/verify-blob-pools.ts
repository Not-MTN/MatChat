#!/usr/bin/env tsx
/**
 * verify:blob-pools — several Vercel Blob stores, filled in order.
 *
 * Runs as its own process for the same reason verify:storage does: `lib/db`
 * binds its handle at import time, so the in-memory Postgres has to be in
 * place before anything imports the storage layer. The blob SDK is replaced
 * by a stub that records which token every call used, so what is asserted is
 * the routing — which store a key is minted for, written to, read from and
 * deleted from — against the real migrations and the real ledger code, with
 * no network.
 *
 * What it guards:
 *   • with only BLOB_READ_WRITE_TOKEN set, nothing changes: `attachments/` keys,
 *     the original token, the original URLs;
 *   • uploads are filed by kind into their pool, and a pool's stores fill in
 *     order according to the usage ledger;
 *   • a store that refuses a write is skipped by the next choice, the write
 *     itself moves on to the next store, and the ledger says why;
 *   • reads and deletes find an object wherever in the pool it landed, and
 *     deletes give the room back;
 *   • reconciliation replaces the estimate with the store's own count;
 *   • the presigned-upload retry lands on the next store;
 *   • avatar keys stay public in every store.
 *
 * `npm run verify:blob-pools`
 */
import { PGlite } from "@electric-sql/pglite";
import { drizzle } from "drizzle-orm/pglite";
import { eq } from "drizzle-orm";
import { readFileSync, readdirSync } from "node:fs";
import * as schema from "../db/schema";

let checks = 0;
let failures = 0;

function check(ok: boolean, label: string, detail?: unknown): void {
  checks++;
  if (!ok) failures++;
  console.log(`  ${ok ? "✅" : "❌"} ${label}${!ok && detail !== undefined ? `\n       ${String(detail)}` : ""}`);
}

const MB = 1024 * 1024;

/** `token` is the credential the call carried: the read-write token, or `id:<storeId>` for an OIDC call (then `oidc` is the OIDC token passed with it). */
type Call = { op: string; pathname: string; token: string; oidc?: string };

async function main(): Promise<void> {
  console.log("\n── verify:blob-pools — stores grouped by purpose, filled in order ──\n");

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
  const db = drizzle(client, { schema });
  // Must happen before `@/lib/storage` (and therefore `./db`) is first imported.
  (globalThis as Record<string, unknown>)["__MATCHAT_DEMO_DB__"] = db;

  const storage = await import("../lib/storage");
  const pools = await import("../lib/blob-stores");
  const uploads = await import("../lib/uploads");
  type Db = Parameters<typeof uploads.beginUpload>[0]["db"];
  const dbh = db as unknown as Db;

  // ── An SDK stub: per-token object maps, a switch to make a store refuse ──
  const objects = new Map<string, Map<string, { size: number; contentType: string }>>();
  const calls: Call[] = [];
  const refusing = new Map<string, string>(); // token → error message
  const bucket = (token: string) => {
    let m = objects.get(token);
    if (!m) objects.set(token, (m = new Map()));
    return m;
  };
  // What the real SDK does: an explicit token wins; otherwise the store id
  // selects the store for the runtime's OIDC token. A call with neither would
  // fall back to the process-wide BLOB_READ_WRITE_TOKEN — never wanted here.
  const credOf = (options: { token?: string; storeId?: string; oidcToken?: string } | undefined) => {
    if (options?.token) return String(options.token);
    if (options?.storeId) {
      // The real SDK would fall back to BLOB_READ_WRITE_TOKEN here — the very
      // thing lib/blob-stores.ts refuses to let happen.
      if (!options.oidcToken) throw new Error("stub SDK: storeId without an oidcToken");
      lastOidc = options.oidcToken;
      return `id:${options.storeId}`;
    }
    throw new Error("stub SDK: call carried neither token nor storeId");
  };
  let lastOidc: string | undefined;
  const record = (call: Call) => {
    if (call.token.startsWith("id:")) call.oidc = lastOidc;
    calls.push(call);
  };
  const sdk: NonNullable<Parameters<typeof storage.__setBlobSdk>[0]> = {
    put: async (pathname, body, options) => {
      const token = credOf(options);
      record({ op: "put", pathname, token });
      const refusal = refusing.get(token);
      if (refusal) throw new Error(refusal);
      bucket(token).set(pathname, { size: body.byteLength, contentType: String(options.contentType) });
      // The service answers with the store id as the host: the id named by the
      // call, or the 4th `_` segment of a real token (fake tokens stay as-is).
      const host = options.storeId ?? (token.split("_")[3] || token);
      return {
        url: `https://${host}.public.blob.vercel-storage.com/${pathname}`,
        downloadUrl: "",
        pathname,
        contentType: String(options.contentType),
        contentDisposition: "inline",
        etag: '"stub"',
      };
    },
    get: async (pathname, options) => {
      const token = credOf(options);
      record({ op: "get", pathname, token });
      const found = bucket(token).get(pathname);
      if (!found) return { statusCode: 404, stream: null, headers: new Headers(), blob: null } as never;
      return {
        statusCode: 200,
        stream: new Response(new Uint8Array(found.size)).body!,
        headers: new Headers({ "content-type": found.contentType }),
        blob: {
          url: "",
          downloadUrl: "",
          pathname,
          contentDisposition: "inline",
          cacheControl: "",
          uploadedAt: new Date(),
          etag: '"stub"',
          contentType: found.contentType,
          size: found.size,
        },
      } as never;
    },
    del: async (urls, options) => {
      const token = credOf(options);
      for (const url of urls) {
        const pathname = url.replace(/^https?:\/\/[^/]+\//, "");
        record({ op: "del", pathname, token });
        bucket(token).delete(pathname);
      }
    },
    head: async (pathname, options) => {
      const token = credOf(options);
      record({ op: "head", pathname, token });
      const found = bucket(token).get(pathname);
      if (!found) throw new Error("Vercel Blob: The requested blob does not exist");
      return { size: found.size };
    },
    list: async (options) => {
      const token = credOf(options);
      record({ op: "list", pathname: "", token });
      const all = [...bucket(token).values()];
      return { blobs: all.map((o) => ({ size: o.size })) as never, cursor: undefined, hasMore: false } as never;
    },
  };
  storage.__setBlobSdk(sdk);

  const saved: Record<string, string | undefined> = {};
  const setEnv = (name: string, value: string | undefined) => {
    if (!(name in saved)) saved[name] = process.env[name];
    if (value === undefined) delete process.env[name];
    else process.env[name] = value;
  };
  const resetEnv = () => {
    for (const [k, v] of Object.entries(saved)) {
      if (v === undefined) delete process.env[k];
      else process.env[k] = v;
    }
    storage.__resetStorageCache();
  };
  for (const name of Object.keys(process.env)) {
    if (/BLOB_(READ_WRITE_TOKEN|ACCESS|STORE_ID|CAPACITY_MB)/.test(name) || name === "STORAGE_BACKEND") setEnv(name, undefined);
  }
  setEnv("BLOB_STORE_CAPACITY_MB", undefined);
  setEnv("VERCEL", undefined); // section 8 flips these to simulate the Vercel runtime
  setEnv("VERCEL_OIDC_TOKEN", undefined);
  setEnv("STORAGE_BACKEND", "blob"); // isolate the blob family: no local/db/s3 noise
  const uploader = "11111111-2222-4333-8444-555555555555";
  const bytes = (n: number) => new Uint8Array(n);

  // ══ 1. Nothing configured but the original token: nothing changes ═════════
  console.log("1. One store, as before");
  setEnv("BLOB_READ_WRITE_TOKEN", "tok_primary");
  setEnv("BLOB_ACCESS", "private");
  storage.__resetStorageCache();

  check(storage.poolForKind("photo") === "photos" && storage.poolForKind("video_message") === "videos", "kinds map to pools");
  check(
    (await uploads.authorizeUploadStore({ db: dbh, userId: uploader, kind: "photo", requested: null })) === "primary",
    "a photo upload is addressed to the primary chain while the photos pool has no store"
  );
  const legacyKey = storage.newObjectKey("image/png", "photo", uploader, "primary");
  check(legacyKey.startsWith("attachments/photo/"), "…so keys keep the attachments/ shape", legacyKey);
  check(
    JSON.stringify(await storage.chooseBlobStore("photos", 10 * MB)) === JSON.stringify({ pool: "primary", index: 1 }),
    "…and the only store there is takes it"
  );
  calls.length = 0;
  await storage.putObject({ key: legacyKey, body: bytes(1000), contentType: "image/png" });
  check(calls.length === 1 && calls[0].op === "put" && calls[0].token === "tok_primary", "a legacy write uses the original token, once");
  check(storage.objectUrl(legacyKey) === `/api/files/${encodeURIComponent(legacyKey)}`, "a private original store still serves through /api/files");

  // ══ 2. A photos pool with two stores, filled in order ════════════════════
  console.log("2. A pool of two stores, filled in order");
  setEnv("PHOTOS_BLOB_READ_WRITE_TOKEN", "tok_photos1");
  setEnv("PHOTOS_BLOB_READ_WRITE_TOKEN_2", "tok_photos2");
  setEnv("PHOTOS_BLOB_ACCESS", "private");
  setEnv("PHOTOS_BLOB_ACCESS_2", "private");
  setEnv("PHOTOS_BLOB_CAPACITY_MB", "100");
  setEnv("PHOTOS_BLOB_CAPACITY_MB_2", "100");
  storage.__resetStorageCache();

  check(
    (await uploads.authorizeUploadStore({ db: dbh, userId: uploader, kind: "photo", requested: null })) === "photos",
    "with a photos store connected, a photo upload is addressed to the photos pool"
  );
  check(
    (await uploads.authorizeUploadStore({ db: dbh, userId: uploader, kind: "video", requested: null })) === "primary",
    "…while a video (no videos store) still goes to the primary chain"
  );
  check(
    JSON.stringify(storage.poolStores("photos").map(storage.storeId)) === JSON.stringify(["photos#1", "photos#2"]),
    "both photos stores are known, in order"
  );
  const first = await storage.chooseBlobStore("photos", 30 * MB, { db: dbh });
  check(first?.index === 1, "an empty ledger sends the first upload to store #1", JSON.stringify(first));

  const k1 = storage.newObjectKey("image/png", "photo", uploader, first!);
  check(k1.startsWith("photos/photo/") && storage.objectKeyUploader(k1) === uploader, "a photos#1 key: photos/<kind>/<uploader>/…", k1);
  calls.length = 0;
  const w1 = await storage.putObject({ key: k1, body: bytes(30 * MB), contentType: "image/png", db: dbh });
  check(calls.length === 1 && calls[0].token === "tok_photos1", "…written with the photos#1 token", JSON.stringify(calls));
  check(w1.backend === "blob" && w1.url === `/api/files/${encodeURIComponent(k1)}`, "…and handed back an app-served URL (private store)");
  await new Promise((r) => setTimeout(r, 50)); // the ledger write is fire-and-forget
  const [row1] = await db.select().from(schema.blobStoreUsage).where(eq(schema.blobStoreUsage.store, "photos#1"));
  check(row1?.bytes === 30 * MB && row1?.objects === 1, "the ledger recorded 30 MB in photos#1", JSON.stringify(row1));

  // Push #1 to 90 MB: a 20 MB upload no longer fits, a 5 MB one still does.
  await storage.recordBlobWrite({ pool: "photos", index: 1 }, 60 * MB, dbh);
  storage.__resetStorageCache();
  const big = await storage.chooseBlobStore("photos", 20 * MB, { db: dbh });
  check(big?.index === 2, "a 20 MB upload skips a store with 10 MB left and goes to #2", JSON.stringify(big));
  const small = await storage.chooseBlobStore("photos", 5 * MB, { db: dbh });
  check(small?.index === 1, "…while a 5 MB upload still fits in #1 (first store first)", JSON.stringify(small));
  const k2 = storage.newObjectKey("image/png", "photo", uploader, big!);
  check(k2.startsWith("photos2/photo/") && storage.objectKeyUploader(k2) === uploader, "a photos#2 key: photos2/<kind>/<uploader>/…", k2);
  check(JSON.stringify(storage.storeRefForKey(k2)) === JSON.stringify({ pool: "photos", index: 2 }), "…that parses back to photos#2");
  calls.length = 0;
  await storage.putObject({ key: k2, body: bytes(20 * MB), contentType: "image/png", db: dbh });
  check(calls.length === 1 && calls[0].token === "tok_photos2", "…and is written with the photos#2 token", JSON.stringify(calls));

  // Reads: the key's own store first, no wasted probe.
  calls.length = 0;
  const r2 = await storage.getObject(k2);
  check(!!r2 && r2.body.byteLength === 20 * MB, "a photos2/ key reads back its bytes");
  check(calls.length === 1 && calls[0].op === "get" && calls[0].token === "tok_photos2", "…from photos#2 directly, no probe of #1 or the original store", JSON.stringify(calls));

  // ══ 3. A store that refuses: the write moves on, the ledger remembers ═════
  console.log("3. A full store");
  storage.__resetStorageCache();
  refusing.set("tok_photos1", "Vercel Blob: This store has exceeded its storage quota");
  const k3 = storage.newObjectKey("image/png", "photo", uploader, { pool: "photos", index: 1 });
  calls.length = 0;
  const w3 = await storage.putObject({ key: k3, body: bytes(1 * MB), contentType: "image/png", db: dbh });
  const putTokens = calls.filter((c) => c.op === "put").map((c) => c.token);
  check(
    JSON.stringify(putTokens) === JSON.stringify(["tok_photos1", "tok_photos2"]) && w3.backend === "blob",
    "a write refused by photos#1 lands in photos#2 (same pool) instead of failing",
    JSON.stringify(putTokens)
  );
  await new Promise((r) => setTimeout(r, 50));
  const [full1] = await db.select().from(schema.blobStoreUsage).where(eq(schema.blobStoreUsage.store, "photos#1"));
  check(!!full1?.fullAt, "…and the ledger marks photos#1 full", JSON.stringify(full1));
  storage.__resetStorageCache(); // forget the process cooldown: the ledger alone must carry it
  const afterFull = await storage.chooseBlobStore("photos", 1 * MB, { db: dbh });
  check(afterFull?.index === 2, "…so the next choice skips #1 even in a fresh process", JSON.stringify(afterFull));
  calls.length = 0;
  const r3 = await storage.getObject(k3);
  check(!!r3, "a key addressed to #1 whose bytes overflowed to #2 still reads back");
  check(
    calls.filter((c) => c.op === "get").map((c) => c.token).join(",") === "tok_photos1,tok_photos2",
    "…by walking the pool after the miss on its own store",
    JSON.stringify(calls)
  );
  refusing.delete("tok_photos1");

  // ══ 4. Deletes give the room back; reconciliation restores the truth ═════
  console.log("4. Deletes and reconciliation");
  calls.length = 0;
  await storage.deleteObject(k2);
  check(
    calls.some((c) => c.op === "del" && c.token === "tok_photos2" && c.pathname === k2),
    "deleting a photos2/ key deletes from photos#2",
    JSON.stringify(calls)
  );
  await new Promise((r) => setTimeout(r, 50));
  const [after2] = await db.select().from(schema.blobStoreUsage).where(eq(schema.blobStoreUsage.store, "photos#2"));
  check(after2?.bytes === 1 * MB && after2?.objects === 1, "…and the ledger gives the 20 MB back (1 MB, 1 object remain)", JSON.stringify(after2));

  const stats = await storage.reconcileBlobStores(dbh);
  check(stats.blob_stores_reconciled === 3, "reconciliation visits every configured store", JSON.stringify(stats));
  const [rec1] = await db.select().from(schema.blobStoreUsage).where(eq(schema.blobStoreUsage.store, "photos#1"));
  check(rec1?.bytes === 30 * MB && rec1?.objects === 1 && rec1?.fullAt === null, "…replaces the estimate with the store's count and clears a stale full mark", JSON.stringify(rec1));
  storage.__resetStorageCache();
  const healed = await storage.chooseBlobStore("photos", 20 * MB, { db: dbh });
  check(healed?.index === 1, "…so photos#1 (30 of 100 MB) takes uploads again", JSON.stringify(healed));

  // ══ 5. The upload path: init files by kind, the retry moves to the next store
  console.log("5. Upload intents");
  setEnv("STORAGE_BACKEND", "db"); // no presign in the harness: init answers in proxy mode
  storage.__resetStorageCache();
  const [user] = await db
    .insert(schema.users)
    .values({ email: "pools@example.com", username: "pools", displayName: "Pools", name: "Pools" } as never)
    .returning();
  const begun = await uploads.beginUpload({ db: dbh, userId: user.id, kind: "photo", declaredType: "image/png", declaredSize: 5 * MB });
  check(begun.grant.objectKey.startsWith("photos/photo/"), "init addresses a photo to the photos pool's first store", begun.grant.objectKey);
  check(begun.maxBytes > 4 * MB, "…with the product ceiling, not the 4 MB Postgres cap", String(begun.maxBytes));
  const [intentRow] = await db.select().from(schema.uploadIntents).where(eq(schema.uploadIntents.id, begun.grant.intentId));
  check(intentRow?.storage === "blob", "…and the intent row records a blob store", intentRow?.storage);

  const retried = await uploads.beginUpload({
    db: dbh,
    userId: user.id,
    kind: "photo",
    declaredType: "image/png",
    declaredSize: 5 * MB,
    retryOf: begun.grant.intentId,
  });
  check(retried.grant.objectKey.startsWith("photos2/photo/"), "a retry after a refused PUT is addressed to the next store", retried.grant.objectKey);
  const [failedRow] = await db.select().from(schema.uploadIntents).where(eq(schema.uploadIntents.id, begun.grant.intentId));
  check(failedRow?.status === "expired", "…and the refused intent is retired (so the sweep does not wait for it)", failedRow?.status);
  const stranger = await db
    .insert(schema.users)
    .values({ email: "stranger@example.com", username: "stranger", displayName: "S", name: "S" } as never)
    .returning();
  storage.__resetStorageCache();
  const notMine = await uploads.beginUpload({
    db: dbh,
    userId: stranger[0].id,
    kind: "photo",
    declaredType: "image/png",
    declaredSize: 5 * MB,
    retryOf: retried.grant.intentId,
  });
  check(notMine.grant.objectKey.startsWith("photos/photo/"), "someone else's intent id changes nothing", notMine.grant.objectKey);
  const [untouched] = await db.select().from(schema.uploadIntents).where(eq(schema.uploadIntents.id, retried.grant.intentId));
  check(untouched?.status === "pending", "…and is not retired by a stranger", untouched?.status);

  const songs = await uploads.authorizeUploadStore({ db: dbh, userId: user.id, kind: "audio", requested: "songs" }).catch((e) => e);
  check(songs instanceof Error && (songs as { code?: string }).code === "store_forbidden", "the songs pool still needs the music.catalog capability");

  // ══ 6. Avatars are public in every store ═════════════════════════════════
  console.log("6. Avatars");
  check(pools.isAvatarKey("attachments/avatar/x.png") && pools.isAvatarKey("photos2/avatar/x.png"), "an avatar key is recognised in the original and in a pool store");
  check(!pools.isAvatarKey("photos/photo/x.png") && !pools.isAvatarKey("avatar/x.png"), "…and nothing else is");
  check(pools.objectKeyKind("videos3/video_message/x.mp4") === "video_message", "the kind folder is read from any store's key");

  // ══ 7. Env grammar ═══════════════════════════════════════════════════════
  console.log("7. Env grammar");
  check(pools.blobEnvName({ pool: "primary", index: 1 }, "READ_WRITE_TOKEN") === "BLOB_READ_WRITE_TOKEN", "primary#1 is BLOB_READ_WRITE_TOKEN");
  check(pools.blobEnvName({ pool: "songs", index: 1 }, "ACCESS") === "SONGS_BLOB_ACCESS", "songs#1 access is SONGS_BLOB_ACCESS");
  check(pools.blobEnvName({ pool: "videos", index: 3 }, "READ_WRITE_TOKEN") === "VIDEOS_BLOB_READ_WRITE_TOKEN_3", "videos#3 is VIDEOS_BLOB_READ_WRITE_TOKEN_3");
  check(pools.storeCapacityBytes({ pool: "photos", index: 1 }) === 100 * MB, "a per-store capacity is honoured");
  setEnv("BLOB_STORE_CAPACITY_MB", "0");
  check(pools.storeCapacityBytes({ pool: "primary", index: 1 }) === Number.POSITIVE_INFINITY, "0 means unlimited (a Pro store)");
  setEnv("BLOB_STORE_CAPACITY_MB", undefined);
  check(pools.storeCapacityBytes({ pool: "primary", index: 1 }) === 950 * MB, "the default budget is 950 MB");

  // ══ 8. Stores held by id: what "Connect Project" sets up today (no token) ══
  console.log("8. Stores held by id (OIDC) and Vercel's prefix spelling");
  setEnv("STORAGE_BACKEND", "blob");
  const v1 = { pool: "videos", index: 1 } as const;
  const v2 = { pool: "videos", index: 2 } as const;
  setEnv("VIDEOS_BLOB_STORE_ID", "store_vid1abc"); // the canonical spelling, id as the dashboard shows it
  setEnv("VIDEOS2_BLOB_STORE_ID", "vid2def"); // the dashboard's prefix spelling for a second store
  setEnv("VIDEOS2_BLOB_ACCESS", "public");
  setEnv("VIDEOS_BLOB_ACCESS", "public");
  setEnv("VIDEOS_BLOB_CAPACITY_MB", "100");
  setEnv("VIDEOS2_BLOB_CAPACITY_MB", "100");
  storage.__resetStorageCache();
  check(pools.poolStores("videos").length === 0, "off Vercel, a store id alone is not a credential (no OIDC token can exist)");
  check(
    (await uploads.authorizeUploadStore({ db: dbh, userId: uploader, kind: "video", requested: null })) === "primary",
    "…so a video upload still goes to the primary chain"
  );

  setEnv("VERCEL", "1"); // the Vercel runtime: every invocation carries an OIDC token
  storage.__resetStorageCache();
  check(
    JSON.stringify(pools.poolStores("videos").map((r) => r.index)) === "[1,2]",
    "on Vercel, both id-held stores are members — including the VIDEOS2_ spelling",
    JSON.stringify(pools.poolStores("videos"))
  );
  check(JSON.stringify(pools.storeAuth(v1)) === JSON.stringify({ storeId: "vid1abc" }), "the credential is the bare store id (store_ prefix dropped)", JSON.stringify(pools.storeAuth(v1)));
  check(pools.storeAuthKind(v1) === "oidc" && pools.storeEnvSource(v2) === "VIDEOS2_BLOB_STORE_ID", "diagnostics name the credential kind and the variable that set it", `${pools.storeAuthKind(v1)} ${pools.storeEnvSource(v2)}`);
  check(pools.storeCapacityBytes(v2) === 100 * MB && pools.storeAccessEnv(v2) === "public", "the companion variables are read under the prefix spelling too");
  check(
    (await uploads.authorizeUploadStore({ db: dbh, userId: uploader, kind: "video", requested: null })) === "videos",
    "a video upload is now addressed to the videos pool"
  );

  // The runtime says OIDC exists, but this invocation carries no token (OIDC
  // federation switched off for the project). Left to itself the SDK would
  // quietly sign with BLOB_READ_WRITE_TOKEN — the bytes in the primary store,
  // the ledger charging videos#1. The app must refuse the store before the SDK
  // is called, and the ordinary overflow chain then carries the write to the
  // primary store OPENLY: accounted to primary, found again by the read walk.
  const k8 = storage.newObjectKey("video/mp4", "video", uploader, v1);
  calls.length = 0;
  const wNoToken = await storage.putObject({ key: k8, body: bytes(2 * MB), contentType: "video/mp4", db: dbh });
  const putsNoToken = calls.filter((c) => c.op === "put").map((c) => c.token);
  check(
    JSON.stringify(putsNoToken) === JSON.stringify(["tok_primary"]) && wNoToken.backend === "blob",
    "with no OIDC token in hand, both id-held stores are refused before the SDK sees them; the write overflows to the primary store in the open",
    JSON.stringify(calls)
  );
  await new Promise((r) => setTimeout(r, 50));
  const [primaryAfter] = await db.select().from(schema.blobStoreUsage).where(eq(schema.blobStoreUsage.store, "primary#1"));
  const [v1After] = await db.select().from(schema.blobStoreUsage).where(eq(schema.blobStoreUsage.store, "videos#1"));
  check((primaryAfter?.bytes ?? 0) >= 2 * MB && (v1After?.bytes ?? 0) === 0, "…and the ledger charges the store that really holds the bytes", JSON.stringify({ primaryAfter, v1After }));
  calls.length = 0;
  check(!!(await storage.getObject(k8)) && calls.some((c) => c.op === "get" && c.token === "tok_primary"), "…and the key still reads back through the chain");
  await storage.deleteObject(k8);
  await new Promise((r) => setTimeout(r, 50));
  storage.__resetStorageCache();

  // What a Vercel function invocation actually carries: the token in the
  // request context, read the way @vercel/oidc reads it.
  const REQ_CTX = Symbol.for("@vercel/request-context");
  (globalThis as unknown as Record<symbol, unknown>)[REQ_CTX] = { get: () => ({ headers: { "x-vercel-oidc-token": "hdr.oidc.token" } }) };
  check(pools.currentOidcToken() === "hdr.oidc.token", "the invocation's OIDC token is found in the request context");
  calls.length = 0;
  const w8 = await storage.putObject({ key: k8, body: bytes(2 * MB), contentType: "video/mp4", db: dbh });
  check(
    w8.backend === "blob" && calls.length === 1 && calls[0].op === "put" && calls[0].token === "id:vid1abc" && calls[0].oidc === "hdr.oidc.token",
    "a write to videos#1 goes to the SDK with the store id and that OIDC token, no read-write token",
    JSON.stringify(calls)
  );
  check(w8.url === `https://vid1abc.public.blob.vercel-storage.com/${k8}`, "…and the store answers with its own public URL", w8.url);
  check(pools.storePublicId(v1) === "vid1abc" && pools.storePublicId(v2) === "vid2def", "the store's public id (the URL host) comes from the id variable");
  const k8b = storage.newObjectKey("video/mp4", "video", uploader, v2);
  calls.length = 0;
  await storage.putObject({ key: k8b, body: bytes(1 * MB), contentType: "video/mp4", db: dbh });
  check(calls[0]?.token === "id:vid2def", "a videos2/ key goes to the second store by its id", JSON.stringify(calls));
  calls.length = 0;
  check(!!(await storage.getObject(k8)) && calls[0]?.token === "id:vid1abc", "reads use the same credential", JSON.stringify(calls));
  calls.length = 0;
  await storage.deleteObject(k8b);
  check(
    calls.some((c) => c.op === "del" && c.token === "id:vid2def" && c.pathname === k8b),
    "deletes do too",
    JSON.stringify(calls)
  );
  calls.length = 0;
  const stats8 = await storage.reconcileBlobStores(dbh);
  const listed = calls.filter((c) => c.op === "list").map((c) => c.token);
  const [recV1] = await db.select().from(schema.blobStoreUsage).where(eq(schema.blobStoreUsage.store, "videos#1"));
  check(
    stats8.blob_store_reconcile_failed === 0 && listed.includes("id:vid1abc") && listed.includes("id:vid2def") && recV1?.bytes === 2 * MB && recV1?.objects === 1,
    "reconciliation lists an id-held store with its id",
    JSON.stringify({ stats8, listed, recV1 })
  );
  const report8 = await storage.blobUsageReport(dbh);
  const lineV2 = report8.find((r) => r.store === "videos#2");
  check(lineV2?.configured === true && lineV2.auth === "oidc", "the usage report shows the store as configured over OIDC", JSON.stringify(lineV2));

  setEnv("VIDEOS_BLOB_READ_WRITE_TOKEN", "vercel_blob_rw_vid1abc_secret");
  storage.__resetStorageCache();
  check(
    JSON.stringify(pools.storeAuth(v1)) === JSON.stringify({ token: "vercel_blob_rw_vid1abc_secret" }) && pools.storeAuthKind(v1) === "token",
    "a read-write token, when present, is preferred over the id"
  );
  check(pools.storePublicId(v1) === "vid1abc", "…and the public id is then parsed from the token");
  setEnv("VIDEOS_BLOB_READ_WRITE_TOKEN", undefined);

  delete (globalThis as unknown as Record<symbol, unknown>)[REQ_CTX];
  setEnv("VERCEL", undefined);
  setEnv("VERCEL_OIDC_TOKEN", "eyJ.dev.token"); // `vercel env pull` on a developer machine
  storage.__resetStorageCache();
  check(pools.poolStores("videos").length === 2, "a pulled development OIDC token also makes id-held stores usable");
  calls.length = 0;
  check(!!(await storage.getObject(k8)) && calls[0]?.oidc === "eyJ.dev.token", "…and it is the token the SDK is handed", JSON.stringify(calls));

  resetEnv();
  storage.__setBlobSdk(null);
  await client.close();

  console.log(
    `\n── ${failures === 0 ? `✅ ALL ${checks} BLOB POOL CHECKS PASSED` : `❌ ${failures} OF ${checks} BLOB POOL CHECKS FAILED`} ──\n`
  );
  process.exit(failures === 0 ? 0 : 1);
}

main().catch((e) => {
  console.error("harness error:", e);
  process.exit(2);
});
