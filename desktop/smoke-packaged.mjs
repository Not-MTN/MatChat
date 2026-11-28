#!/usr/bin/env node
// Packaged-app smoke harness. The packaged Windows exe is a GUI-subsystem
// binary — its output does not reliably reach an npm script's pipes — so
// this spawns it with explicit pipes, checks every signal of life, and
// prints a self-contained ::error:: annotation on failure.
const { spawnSync } = require("child_process");
const fs = require("fs");

const EXE = "dist/win-unpacked/MatChat.exe";
const annotate = (msg) => console.log(`::error::packaged smoke failed — ${msg}`);

try { fs.unlinkSync("smoke-result.txt"); } catch {}

console.log("cwd:", process.cwd());
console.log("exe exists:", fs.existsSync(EXE));
if (!fs.existsSync(EXE)) {
  annotate(`binary missing at ${EXE}`);
  process.exit(1);
}

const r = spawnSync(EXE, ["--smoke-test"], {
  encoding: "utf8",
  timeout: 120_000,
  windowsHide: true,
});
console.log("spawn status:", r.status, "signal:", r.signal, "error:", r.error?.message ?? "none");
console.log("child stdout:", JSON.stringify(r.stdout ?? ""));
console.log("child stderr:", JSON.stringify(r.stderr ?? ""));

let result = "";
try { result = fs.readFileSync("smoke-result.txt", "utf8"); } catch (e) { console.log("no result file:", e.message); }
console.log("smoke-result:", JSON.stringify(result));

if (r.status === 0 && result.startsWith("SMOKE-OK")) {
  console.log("PACKAGED-SMOKE-OK");
  process.exit(0);
}
annotate(
  `status=${r.status} signal=${r.signal ?? "-"} ` +
  `stdout=${JSON.stringify((r.stdout ?? "").slice(0, 1200))} ` +
  `stderr=${JSON.stringify((r.stderr ?? "").slice(0, 1200))} ` +
  `result=${JSON.stringify(result.slice(0, 1200))}`
);
process.exit(1);
