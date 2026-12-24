// Records what a real ciqkit prints, into test/fixtures/ciqkit.json, so the tests read ciqkit's own
// answers rather than JSON written by hand: a field ciqkit renames then fails here.
//
//   node tools/record-ciqkit.mjs /path/to/ciqkit
//
// Safe on a desktop in use: ciqkit's state (hold file, broker socket) goes to a fresh temp folder
// (XDG_RUNTIME_DIR), so the holds set here reach no real broker, and `sim status` finds no broker
// there. It never runs `sim peek` (it reads the screen) or `sim quit` (it closes the real simulator).
// Each subcommand's --help is recorded as the list of flags it accepts. `who` and temp paths are
// blanked: the fixture is committed.
import { execFileSync, spawnSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { ACTIONS } from "../host.mjs";

const bin = process.argv[2];
if (!bin) { console.error("usage: node tools/record-ciqkit.mjs /path/to/ciqkit"); process.exit(2); }
const runtime = mkdtempSync(join(tmpdir(), "ciqkit-record-"));
const env = { PATH: process.env.PATH, HOME: process.env.HOME, XDG_RUNTIME_DIR: runtime, LANG: "C" };

const blank = (text) => text.split(runtime).join("<runtime>");
const scrub = (stdout) => blank(stdout).split("\n").map((l) => {
  try {
    const v = JSON.parse(l);
    const walk = (o) => { if (o && typeof o === "object") for (const k of Object.keys(o)) { if (k === "who") o[k] = "<who>"; else walk(o[k]); } };
    walk(v);
    return JSON.stringify(v);
  } catch { return l; }
}).join("\n");
const once = (argv) => {
  const r = spawnSync(bin, argv, { env, encoding: "utf8", timeout: 20_000 });
  if (r.error) throw r.error;
  return { argv, code: r.status, stdout: scrub(r.stdout), stderr: blank(r.stderr) };
};

const SIM_STATUS = ["sim", "status", "--json"];
const runs = {};
try {
  runs.statusIdle = once(SIM_STATUS);
  runs.pause15 = once(ACTIONS.pause15.argv);
  runs.holdStatusTimed = once(["hold", "status"]);
  runs.pauseIndef = once(ACTIONS.pauseIndef.argv);
  runs.resume = once(ACTIONS.resume.argv);
  runs.resumeNotHeld = once(ACTIONS.resume.argv);
  runs.holdStop = once(["hold", "--stop"]);
  runs.holdUsage = once(["hold", "15x"]);
  once(["resume"]);
} finally {
  rmSync(runtime, { recursive: true, force: true });
}

const flagsOf = (argv) => [...new Set(spawnSync(bin, [...argv, "--help"], { env, encoding: "utf8" }).stdout.match(/--[a-z][\w-]*/g) ?? [])].sort();
const flags = Object.fromEntries([["sim", "peek"], ["sim", "peek-history"], ["sim", "status"], ["sim", "quit"], ["hold"], ["resume"]].map((a) => [a.join(" "), flagsOf(a)]));
const version = (() => { try { return execFileSync(bin, ["--version"], { env, encoding: "utf8" }).trim(); } catch { return null; } })();

writeFileSync(join(import.meta.dirname, "..", "test", "fixtures", "ciqkit.json"), JSON.stringify({ recordedWith: version, runs, flags }, null, 2) + "\n");
console.log(`recorded ${Object.keys(runs).length} runs and ${Object.keys(flags).length} flag lists (${version ?? "version unknown"})`);
