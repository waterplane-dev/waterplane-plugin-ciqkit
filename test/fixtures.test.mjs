// The plugin against what a real ciqkit printed (test/fixtures/ciqkit.json, from tools/record-ciqkit.mjs).
// Re-record after a ciqkit change: a renamed field or flag then fails here, not on the phone.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { holdAnswer, holdLine, parseJsonLine, tileLines, jobUsers } from "../ciqkit.mjs";
import { ACTIONS, historyArgv, peekArgv, STATUS_ARGV } from "../host.mjs";
import { REPO } from "./contract.mjs";

const { runs, flags } = JSON.parse(readFileSync(join(REPO, "test/fixtures/ciqkit.json"), "utf8"));
const holdOf = (run) => parseJsonLine(run.stdout).hold;

test("every flag the plugin passes is one the recorded ciqkit accepts", () => {
  const used = [
    ["sim peek", peekArgv("f.png", "dev", { watch: true })],
    ["sim peek-history", historyArgv(0, "/d", "dev")],
    ["sim status", STATUS_ARGV],
    ...Object.values(ACTIONS).map(({ argv, argvFor }) => argv ?? argvFor({ customPause: "14:30" }))
      .map((argv) => [argv[0] === "sim" ? argv.slice(0, 2).join(" ") : argv[0], argv]),
  ];
  for (const [cmd, argv] of used) {
    for (const f of argv.filter((a) => a.startsWith("--"))) assert.ok(flags[cmd]?.includes(f), `${cmd} ${f}`);
  }
});

test("the recorded runs are the argv the buttons send", () => {
  assert.deepEqual(runs.pause15.argv, ACTIONS.pause15.argv);
  assert.deepEqual(runs.pauseIndef.argv, ACTIONS.pauseIndef.argv);
  assert.deepEqual(runs.resume.argv, ACTIONS.resume.argv);
});

test("status with no broker: the idle line, nobody using it", () => {
  const status = parseJsonLine(runs.statusIdle.stdout);
  assert.deepEqual(tileLines({ peek: null, status }), [{ text: "Simulator queue idle", tone: "dim" }]);
  assert.deepEqual(jobUsers({ peek: null, status }), []);
});

test("the hold buttons' real answers read as done; a refused hold quotes ciqkit", () => {
  assert.deepEqual(holdAnswer(runs.pause15, "Paused for 15 minutes."), { ok: true, message: "Paused for 15 minutes." });
  assert.deepEqual(holdAnswer(runs.pauseIndef, "Paused until you resume."), { ok: true, message: "Paused until you resume." });
  assert.deepEqual(holdAnswer(runs.resume, "Resumed."), { ok: true, message: "Resumed." });
  assert.deepEqual(holdAnswer(runs.resumeNotHeld, "Resumed."), { ok: true, message: "Resumed." });
  assert.deepEqual(holdAnswer(runs.holdUsage, "x"), { ok: false, message: "ciqkit said: error: bad duration '15x' (try 90s, 10m, 1h30m)" });
});

test("real holds as tile lines", () => {
  const timed = holdOf(runs.holdStatusTimed);
  assert.deepEqual(holdLine(timed, timed.since * 1000), { text: "Paused, 15 min left", tone: "warn" });
  assert.deepEqual(tileLines({ peek: { hold: timed }, status: null, now: (timed.until - 90) * 1000 }), [{ text: "Paused, 2 min left", tone: "warn" }]);
  assert.deepEqual(holdLine(holdOf(runs.pauseIndef)), { text: "Paused until you resume", tone: "warn" });
  assert.deepEqual(holdLine(holdOf(runs.holdStop)), { text: "Stopped", tone: "warn" });
  assert.equal(holdLine(parseJsonLine(runs.resume.stdout).hold), null);
});
