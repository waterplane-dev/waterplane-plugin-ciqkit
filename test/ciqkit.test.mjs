import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fmtDuration, holdLine, tileLines, peekNote, parseJsonLine, capturedMs } from "../ciqkit.mjs";
import { activate, HOLD_ARGV } from "../host.mjs";

test("durations are compact", () => {
  assert.equal(fmtDuration(9), "9 s");
  assert.equal(fmtDuration(240), "4 min");
  assert.equal(fmtDuration(7500), "2 h 5 min");
  assert.equal(fmtDuration(7200), "2 h");
});

test("parseJsonLine takes the last JSON object line", () => {
  assert.deepEqual(parseJsonLine("simulator not held\n{\"ok\":true}\n"), { ok: true });
  assert.equal(parseJsonLine("nope"), null);
});

test("capturedMs reads epoch seconds", () => {
  assert.equal(capturedMs(1700000000.5), 1700000000500);
  assert.equal(capturedMs("x"), undefined);
});

test("hold lines", () => {
  assert.deepEqual(holdLine({ mode: "pause", until_local: "14:35" }), { text: "Paused until 14:35", tone: "warn" });
  assert.deepEqual(holdLine({ mode: "pause", until: null }), { text: "Paused until you resume", tone: "warn" });
  assert.deepEqual(holdLine({ mode: "stop" }), { text: "Stopped", tone: "warn" });
  assert.equal(holdLine(null), null);
});

test("no broker: queue idle, no picture age", () => {
  assert.deepEqual(tileLines({ peek: null, status: { ok: true, running: false, jobs: [] }, framed: false }),
    [{ text: "Simulator queue idle", tone: "dim" }]);
});

test("a running job, a queue, a hold and a stale picture", () => {
  const status = { ok: true, running: true, jobs: [
    { state: "running", label: "watch-tests", app: "Pulse", running_s: 240 },
    { state: "queued" }, { state: "queued" }] };
  const peek = { ok: true, stale: true, source: "cache", age_s: 9, hold: { mode: "pause", until_local: "14:35" } };
  assert.deepEqual(tileLines({ peek, status, framed: true }), [
    { text: "Running: watch-tests (Pulse) · 4 min" },
    { text: "2 queued" },
    { text: "Paused until 14:35", tone: "warn" },
    { text: "Picture from 9 s ago", tone: "dim" },
  ]);
});

test("notes for failed peeks", () => {
  assert.equal(peekNote({ code: "no_simulator" }, { code: 1 }), "The simulator is not running.");
  assert.match(peekNote(null, { code: "ENOENT" }), /ciqkit not found/);
  assert.equal(peekNote({ code: "x", reason: "weird" }, { code: 1 }), "No picture: weird.");
});

function fakeApi(settings = {}) {
  const dir = mkdtempSync(join(tmpdir(), "ciq-"));
  const s = { tone: null, text: "" };
  const reg = {};
  return { reg, s, dir, api: {
    dataDir: dir, settings: () => settings, setStatus: (x) => { s.tone = x?.tone; s.text = x?.text; },
    tile: (d) => { reg.tile = d; return () => {}; }, on: (ev, fn) => { reg[ev] = fn; return () => {}; } } };
}

test("read(): frame, lines and device argument", async () => {
  const { api, reg, dir } = fakeApi({ ciqkit: "/x/ciqkit", device: "venu3" });
  const seen = [];
  const run = async (bin, args) => {
    seen.push([bin, ...args]);
    if (args[1] === "peek") { writeFileSync(join(dir, "frame.png"), Buffer.from([137, 80, 78, 71])); return { code: 0, stdout: JSON.stringify({ ok: true, captured_at: 1700000000, age_s: 0.4, stale: false, source: "live" }) }; }
    return { code: 0, stdout: JSON.stringify({ ok: true, running: false, jobs: [] }) };
  };
  activate(api, { run });
  const r = await reg.tile.read();
  assert.equal(r.frame.bytes.length, 4);
  assert.equal(r.frame.capturedAt, 1700000000000);
  assert.ok(seen.some((a) => a.includes("--device") && a.includes("venu3")));
  assert.deepEqual(r.lines, [{ text: "Simulator queue idle", tone: "dim" }]);
});

test("read(): sim off gives a note, not a throw", async () => {
  const { api, reg } = fakeApi();
  const run = async (bin, args) => args[1] === "peek"
    ? { code: 1, stdout: JSON.stringify({ ok: false, code: "no_simulator", reason: "the simulator is not running", hold: null }) }
    : { code: 0, stdout: JSON.stringify({ ok: true, running: false, jobs: [] }) };
  activate(api, { run });
  const r = await reg.tile.read();
  assert.equal(r.frame, null);
  assert.equal(r.note, "The simulator is not running.");
});

test("read(): ENOENT says ciqkit is missing and sets a bad status", async () => {
  const { api, reg, s } = fakeApi();
  activate(api, { run: async () => ({ code: "ENOENT", stdout: "", stderr: "" }) });
  const r = await reg.tile.read();
  assert.match(r.note, /ciqkit not found — set its full path/);
  assert.equal(s.tone, "bad");
});

test("actions run the right argv and answer in words", async () => {
  const { api, reg } = fakeApi({ ciqkit: "/x/ciqkit" });
  const seen = [];
  activate(api, { run: async (b, a) => { seen.push(a); return { code: 0, stdout: "", stderr: "" }; } });
  assert.deepEqual(await reg.action({ action: "pause15" }), { ok: true, message: "Paused for 15 minutes." });
  assert.deepEqual(await reg.action({ action: "resume" }), { ok: true, message: "Resumed." });
  assert.deepEqual(seen, [HOLD_ARGV.pause15, HOLD_ARGV.resume]);
  assert.equal((await reg.action({ action: "nope" })).ok, false);
});
