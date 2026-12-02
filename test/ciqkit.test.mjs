import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fmtDuration, holdLine, tileLines, peekNote, parseJsonLine, capturedMs, jobUsers, runningJobs, quitAnswer, makeRun, QUIT_TIMEOUT_MS, NOT_RUNNABLE, NOT_FOUND, runFailure, queueTrouble } from "../ciqkit.mjs";
import { activate, ACTIONS, WATCH_RETRY_MS } from "../host.mjs";

const argvOf = (...ids) => Object.fromEntries(ids.map((id) => [id, ACTIONS[id].argv]));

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
  // Time left, not the desktop's clock time: the phone may be in another time zone (as for a crash's age).
  const T = 1_800_000_000;
  assert.deepEqual(holdLine({ mode: "pause", until: T + 12 * 60, until_local: "14:35" }, T * 1000), { text: "Paused, 12 min left", tone: "warn" });
  assert.deepEqual(holdLine({ mode: "pause", until: T + 40 }, T * 1000), { text: "Paused, 40 s left", tone: "warn" });
  assert.deepEqual(holdLine({ mode: "pause", until: T - 5 }, T * 1000), { text: "Paused, ending now", tone: "warn" }, "the broker lifts it at its next step");
  assert.deepEqual(holdLine({ mode: "pause", until: "soon" }, T * 1000), { text: "Paused", tone: "warn" });
  assert.deepEqual(holdLine({ mode: "pause", until: null }), { text: "Paused until you resume", tone: "warn" });
  assert.deepEqual(holdLine({ mode: "stop" }), { text: "Stopped", tone: "warn" });
  assert.equal(holdLine(null), null);
});

test("no broker: queue idle, no picture age", () => {
  assert.deepEqual(tileLines({ peek: null, status: { ok: true, running: false, jobs: [] } }),
    [{ text: "Simulator queue idle", tone: "dim" }]);
});

test("no picture: no idle line, the note already says the simulator is not running", () => {
  assert.deepEqual(tileLines({ peek: null, status: { ok: true, running: false, jobs: [] }, framed: false }), []);
});

test("the loaded watch heads the lines, only with a picture", () => {
  const status = { ok: true, running: true, jobs: [{ id: "j1", label: "nav", app: "boulder", state: "running", running_s: 120 }] };
  assert.deepEqual(tileLines({ peek: { device_name: "Approach S62" }, status }),
    [{ text: "Approach S62" }, { text: "Running: nav (boulder) · 2 min" }, { text: "Nothing queued", tone: "dim" }]);
  assert.deepEqual(tileLines({ peek: { device_name: "Approach S62" }, status, framed: false }).map((l) => l.text),
    ["Running: nav (boulder) · 2 min", "Nothing queued"]);
  // An older ciqkit sends no name: no line, never a guess.
  assert.deepEqual(tileLines({ peek: { device_name: null }, status: { ok: true, running: false, jobs: [] } }),
    [{ text: "Simulator queue idle", tone: "dim" }]);
});

test("a running job, a queue, a hold and a stale picture", () => {
  const status = { ok: true, running: true, jobs: [
    { state: "running", label: "watch-tests", app: "Pulse", running_s: 240 },
    { state: "queued" }, { state: "queued" }] };
  const now = 1_800_000_000_000;
  const peek = { ok: true, stale: true, source: "cache", age_s: 9, hold: { mode: "pause", until: now / 1000 + 300, until_local: "14:35" } };
  assert.deepEqual(tileLines({ peek, status, now }), [
    { text: "Running: watch-tests (Pulse) · 4 min" },
    { text: "2 queued" },
    { text: "Paused, 5 min left", tone: "warn" },
  ]);
});

test("notes for failed peeks", () => {
  assert.equal(peekNote({ code: "no_simulator" }, { code: 1 }), "The simulator is not running.");
  assert.match(peekNote(null, { code: "ENOENT" }), /ciqkit not found/);
  assert.equal(peekNote({ code: "x", reason: "weird" }, { code: 1 }), "No picture: weird.");
  assert.match(peekNote({ code: "internal", error: "peek failed: x", screen_recording: false }, { code: 1 }), /ciqkit mac-app install/);
});

test("a not-running peek with a recent crash says it crashed, as an age", () => {
  const at = 1796132098;
  const crashed = { code: "no_simulator", reason: "the simulator is not running", crashed_at: at };
  assert.equal(peekNote(crashed, { code: 1 }, (at + 20) * 1000), "The simulator crashed under a minute ago and is not running.");
  assert.equal(peekNote(crashed, { code: 1 }, (at + 185) * 1000), "The simulator crashed 3 min ago and is not running.");
  assert.equal(peekNote({ ...crashed, crashed_at: "x" }, { code: 1 }), "The simulator is not running.");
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
  assert.ok(seen.some((a) => a[2] === "peek" && a.includes("--watch")), "asks for the whole watch");
  assert.deepEqual(r.lines, [{ text: "Simulator queue idle", tone: "dim" }]);
});

test("read(): a ciqkit without --watch (usage, exit 2) gets the plain peek, and is not asked again", async () => {
  const { api, reg, dir } = fakeApi({ ciqkit: "/old/ciqkit" });
  const peeks = [];
  const run = async (bin, args) => {
    if (args[1] !== "peek") return { code: 0, stdout: JSON.stringify({ ok: true, running: false, jobs: [] }) };
    peeks.push(args.includes("--watch"));
    if (args.includes("--watch")) return { code: 2, stdout: "", stderr: "ciqkit sim: error: unrecognized arguments: --watch" };
    writeFileSync(join(dir, "frame.png"), Buffer.from([137, 80, 78, 71]));
    return { code: 0, stdout: JSON.stringify({ ok: true, captured_at: 1700000000, source: "live" }) };
  };
  activate(api, { run });
  assert.equal((await reg.tile.read()).frame.bytes.length, 4);
  assert.equal((await reg.tile.read()).frame.bytes.length, 4);
  assert.deepEqual(peeks, [true, false, false]);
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
  assert.deepEqual(seen, [ACTIONS.pause15.argv, ACTIONS.resume.argv]);
  assert.equal((await reg.action({ action: "nope" })).ok, false);
});

test("users: the running job's client_pid, from status, else peek; none when unknown", () => {
  const status = { ok: true, jobs: [{ id: "j1", state: "queued", client_pid: 111 }, { id: "j2", state: "running", client_pid: 4242 }] };
  assert.deepEqual(jobUsers({ status, peek: { running_job: { client_pid: 999 } } }), [{ pid: 4242 }], "status wins; a queued job's pid is not a user");
  assert.deepEqual(jobUsers({ status: null, peek: { running_job: { id: "j2", client_pid: 4242 } } }), [{ pid: 4242 }]);
  assert.deepEqual(jobUsers({ status: { jobs: [{ state: "running", client_pid: null }] }, peek: null }), [], "TCP transport: null");
  assert.deepEqual(jobUsers({ status: { jobs: [{ state: "running" }] }, peek: { running_job: null } }), [], "an older ciqkit");
  assert.deepEqual(jobUsers({ status: { jobs: [{ state: "running", client_pid: 1 }] }, peek: { running_job: { client_pid: "7" } } }), [], "pid 1 and a string are not pids");
  assert.deepEqual(jobUsers({ status: null, peek: null }), []);
});

test("read(): the running job's client_pid goes out as users, with or without a picture", async () => {
  const { api, reg } = fakeApi();
  const calls = [];
  const run = async (bin, args) => {
    calls.push(args.join(" "));
    return args[1] === "peek"
      ? { code: 1, stdout: JSON.stringify({ ok: false, code: "no_simulator", running_job: { id: "j2", label: "watch-tests", client_pid: 4242 } }) }
      : { code: 0, stdout: JSON.stringify({ ok: true, running: true, jobs: [{ id: "j2", state: "running", label: "watch-tests", client_pid: 4242 }] }) };
  };
  activate(api, { run });
  const r = await reg.tile.read();
  assert.deepEqual(r.users, [{ pid: 4242 }]);
  assert.equal(calls.length, 2, "no call beyond peek and status");
  const idle = fakeApi();
  activate(idle.api, { run: async (b, a) => ({ code: 0, stdout: JSON.stringify(a[1] === "peek" ? { ok: false, code: "no_simulator" } : { ok: true, running: false, jobs: [] }) }) });
  assert.equal("users" in await idle.reg.tile.read(), false);
});

const out = (o) => JSON.stringify(o);

test("quit answers: closed, none running, cancelled jobs, a hold kept", () => {
  assert.deepEqual(quitAnswer({ code: 0, stdout: out({ ok: true, was_running: true, still_running: false, cancelled: [], hold: null, via: "broker" }) }),
    { ok: true, message: "Closed the simulator." });
  assert.deepEqual(quitAnswer({ code: 0, stdout: out({ ok: true, was_running: false, still_running: false, cancelled: [], hold: null, via: "direct" }) }),
    { ok: true, message: "The simulator was not running, so there was nothing to close." });
  assert.deepEqual(quitAnswer({ code: 0, stdout: out({ ok: true, was_running: true, cancelled: ["a", "b"], hold: { mode: "pause", until: 1_800_000_600, until_local: "14:35" } }) }, { force: true, now: 1_800_000_000_000 }),
    { ok: true, message: "Closed the simulator. Cancelled 2 jobs. Paused, 10 min left." });
});

test("quit answers: a refusal names the running job and points at Force close", () => {
  const busy = { ok: false, code: "in_use", error: "the simulator is in use by job j2, watch-tests", hold: null,
    running_job: { id: "j2", label: "watch-tests", app: "Pulse", started: 1, owner: "s1", client_pid: 4242 },
    jobs: [{ id: "j2", state: "running" }, { id: "j3", state: "queued" }] };
  assert.deepEqual(quitAnswer({ code: 75, stdout: out(busy) }),
    { ok: false, message: "Not closed: the simulator is running watch-tests (Pulse), and 1 job is waiting. Tap Force close to cancel the jobs and close it." });
  assert.deepEqual(quitAnswer({ code: 75, stdout: out({ ...busy, running_job: null, jobs: [{ id: "j3" }, { id: "j4" }] }) }),
    { ok: false, message: "Not closed: 2 jobs are waiting for the simulator. Tap Force close to cancel the jobs and close it." });
  assert.deepEqual(quitAnswer({ code: 75, stdout: out({ ok: false, code: "in_use", error: "the `sim` lease is held by run.sh", lease: { who: "run.sh", pid: 9 }, via: "direct" }) }),
    { ok: false, message: "Not closed: a script holds the simulator (run.sh). Tap Force close to close it anyway." });
  assert.match(quitAnswer({ code: 75, stdout: out(busy) }, { force: true }).message,
    /^Not closed: the simulator is running watch-tests \(Pulse\), and 1 job is waiting, and it did not stop at a safe point in time\. Try Force close again/);
});

test("quit answers: failures, a missing ciqkit, an old ciqkit, a timeout", () => {
  assert.deepEqual(quitAnswer({ code: 1, stdout: out({ ok: false, code: "internal", error: "the simulator is still running after the kill", still_running: true }) }),
    { ok: false, message: "The simulator is still running after ciqkit tried to close it." });
  assert.deepEqual(quitAnswer({ code: 1, stdout: out({ ok: false, code: "internal", error: "quit needs the sim extra" }) }),
    { ok: false, message: "Not closed: ciqkit said: quit needs the sim extra" });
  assert.match(quitAnswer({ code: "ENOENT", stdout: "" }).message, /^ciqkit not found/);
  assert.match(quitAnswer({ code: 2, stdout: "", stderr: "invalid choice: 'quit'" }).message, /update ciqkit/);
  assert.match(quitAnswer({ code: "TIMEOUT", stdout: "" }).message, /did not answer within 80 s; the simulator may still close/);
  assert.equal(quitAnswer({ code: 1, stdout: "", stderr: "" }).message, "Not closed: ciqkit could not close the simulator.");
});

test("close buttons run sim quit (and --force) with the long timeout, through the configured program, and answer in words", async () => {
  const { api, reg } = fakeApi({ ciqkit: "/x/ciqkit" });
  const seen = [];
  activate(api, { run: async (b, a, o) => { seen.push([b, a, o]); return { code: 0, stdout: out({ ok: true, was_running: true, cancelled: a.includes("--force") ? ["j2"] : [], hold: null }) }; } });
  assert.deepEqual(await reg.action({ action: "close" }), { ok: true, message: "Closed the simulator." });
  assert.deepEqual(await reg.action({ action: "forceClose" }), { ok: true, message: "Closed the simulator. Cancelled 1 job." });
  assert.deepEqual(seen, [["/x/ciqkit", ACTIONS.close.argv, { timeoutMs: QUIT_TIMEOUT_MS }], ["/x/ciqkit", ACTIONS.forceClose.argv, { timeoutMs: QUIT_TIMEOUT_MS }]]);
  assert.deepEqual(argvOf("close", "forceClose"), { close: ["sim", "quit"], forceClose: ["sim", "quit", "--force"] });
  assert.ok(QUIT_TIMEOUT_MS < 90_000, "answers before the core's 90 s action budget");
});

// ── Pins: what the code does now, so the design rounds can move it without drifting. ──

test("pin: the running job named on the tile comes from status, else from peek; status.current (a job id) names nothing", () => {
  const now = Date.now();
  assert.deepEqual(tileLines({ peek: { running_job: { label: "from-peek" } }, status: { ok: true, jobs: [{ state: "running", label: "from-status", running_s: 60 }] } })[0],
    { text: "Running: from-status · 1 min" }, "status wins");
  assert.deepEqual(tileLines({ peek: { running_job: { label: "from-peek", app: "Pulse" } }, status: { ok: true, jobs: [{ state: "running" }] } })[0],
    { text: "Running: from-peek (Pulse)" }, "a running job without a label falls back to peek's");
  assert.deepEqual(tileLines({ peek: null, status: { ok: true, running: true, jobs: [], current: "j5" } }),
    [{ text: "Nothing queued", tone: "dim" }], "current is the last job's id, not a job");
  assert.deepEqual(tileLines({ peek: null, status: { ok: true, jobs: [{ state: "running", label: "t", started: now / 1000 - 125 }] } })[0],
    { text: "Running: t · 2 min" }, "started (epoch s) gives the running time");
  assert.deepEqual(tileLines({ peek: { running_job: { label: "p" } }, status: null }), [{ text: "Running: p" }], "status failed: peek alone, no queue line");
});

test("pin: a hold button's failure quotes ciqkit's last stderr line, then stdout's", async () => {
  const { api, reg } = fakeApi();
  const answers = [
    { code: 2, stdout: "", stderr: "usage: ...\nerror: give exactly one of DURATION\n" },
    { code: 1, stdout: "boom\n", stderr: "" },
    { code: 1, stdout: "", stderr: "" },
  ];
  activate(api, { run: async () => answers.shift() });
  assert.deepEqual(await reg.action({ action: "pause15" }), { ok: false, message: "ciqkit said: error: give exactly one of DURATION" });
  assert.deepEqual(await reg.action({ action: "pauseIndef" }), { ok: false, message: "ciqkit said: boom" });
  assert.deepEqual(await reg.action({ action: "resume" }), { ok: false, message: "ciqkit could not do that." });
});

test("pin: hold argv and the words of a done hold", async () => {
  assert.deepEqual(argvOf("pause15", "pauseIndef", "resume"), {
    pause15: ["hold", "15m", "--reason", "paused from the phone"],
    pauseIndef: ["hold", "--indefinite", "--reason", "paused from the phone"],
    resume: ["resume"],
  });
  const { api, reg } = fakeApi();
  const seen = [];
  activate(api, { run: async (b, a, o) => { seen.push([b, o]); return { code: 0, stdout: "{\"ok\":true}", stderr: "" }; } });
  assert.deepEqual(await reg.action({ action: "pauseIndef" }), { ok: true, message: "Paused until you resume." });
  assert.deepEqual(seen, [["ciqkit", undefined]], "the default program, the read timeout");
});

test("pin: peek notes for a timeout and a run that never started", () => {
  assert.equal(peekNote(null, { code: "TIMEOUT" }), "The simulator did not answer in time.");
  assert.equal(peekNote(null, { code: "ERROR" }), "No picture from the simulator.");
  assert.equal(peekNote({ code: "no_frame" }, { code: 1 }), "The simulator has no picture yet.");
});

test("pin: a read with a picture sets the found status and carries capturedAt only when known", async () => {
  const { api, reg, dir, s } = fakeApi();
  activate(api, { run: async (b, a) => {
    if (a[1] === "peek") { writeFileSync(join(dir, "frame.png"), Buffer.from([1])); return { code: 0, stdout: "{\"ok\":true}" }; }
    return { code: "TIMEOUT", stdout: "" };
  } });
  const r = await reg.tile.read();
  assert.deepEqual(r, { lines: [{ text: "Queue unknown: ciqkit did not answer in time", tone: "dim" }], frame: { mime: "image/png", bytes: new Uint8Array([1]) } },
    "status timed out: the queue line says so; no note");
  assert.deepEqual(s, { tone: "ok", text: "Working: ciqkit found." });
});

test("fix: execFile's synchronous throws (a path under a file, a script with no shebang) are runs that never ran, not rejections", async () => {
  const dir = mkdtempSync(join(tmpdir(), "ciq-"));
  const file = join(dir, "plain");
  writeFileSync(file, "x");
  const noShebang = join(dir, "noshebang");
  writeFileSync(noShebang, "echo hi\n", { mode: 0o755 });
  const real = makeRun();
  assert.equal((await real(join(file, "ciqkit"), [])).code, "EACCES", "a path under a regular file (ENOTDIR)");
  // macOS refuses it (ENOEXEC); libuv on Linux runs it through /bin/sh instead.
  if (process.platform === "darwin") assert.equal((await real(noShebang, [])).code, "EACCES", "an executable script with no shebang (ENOEXEC)");
  assert.equal((await real(undefined, [])).code, "ERROR", "any other synchronous throw");
  const { api, reg, s } = fakeApi({ ciqkit: join(file, "ciqkit") });
  activate(api, { run: real });
  const r = await reg.tile.read();
  assert.equal(r.note, NOT_RUNNABLE);
  assert.deepEqual(s, { tone: "bad", text: NOT_RUNNABLE });
  assert.deepEqual(await reg.action({ action: "pause15" }), { ok: false, message: NOT_RUNNABLE });
});

test("makeRun: a real exit status is the number, a real timeout is TIMEOUT, a spawned child's stdout is kept", async () => {
  const real = makeRun();
  const node = process.execPath;
  for (const n of [1, 2, 75]) assert.equal((await real(node, ["-e", `process.exit(${n})`])).code, n, `exit ${n}`);
  const ok = await real(node, ["-e", "console.log('hi')"]);
  assert.equal(ok.code, 0);
  assert.equal(ok.stdout.trim(), "hi");
  const refused = await real(node, ["-e", "console.error('no'); process.exit(3)"]);
  assert.equal(refused.code, 3);
  assert.equal(refused.stderr.trim(), "no", "stderr of a non-zero exit is kept");
  const slow = await real(node, ["-e", "setTimeout(() => {}, 10000)"], { timeoutMs: 100 });
  assert.equal(slow.code, "TIMEOUT", "a per-call timeout kills the child");
  assert.equal((await makeRun({ timeoutMs: 100 })(node, ["-e", "setTimeout(() => {}, 10000)"])).code, "TIMEOUT", "the factory's timeout too");
});

test("runFailure: one answer per kind of run that never reached an exit", () => {
  assert.deepEqual(runFailure({ code: "ENOENT" }), { found: false, message: NOT_FOUND });
  assert.deepEqual(runFailure({ code: "EACCES" }), { found: false, message: NOT_RUNNABLE });
  assert.deepEqual(runFailure({ code: "TIMEOUT" }), { found: true, message: "ciqkit did not answer in time." });
  assert.deepEqual(runFailure({ code: "TIMEOUT" }, { timeout: "slow" }), { found: true, message: "slow" });
  assert.deepEqual(runFailure({ code: "ERROR" }), { found: true, message: null }, "it started: ciqkit is found, and the command reads what it printed");
  for (const run of [{ code: 0 }, { code: 1 }, { code: 2 }, null, undefined]) assert.equal(runFailure(run), null, JSON.stringify(run));
});

test("fix: a ciqkit path that exists but cannot be run is named, on the tile, the status line and the buttons", async () => {
  const notExec = join(mkdtempSync(join(tmpdir(), "ciq-")), "ciqkit");
  writeFileSync(notExec, "#!/bin/sh\n");
  const real = makeRun();
  assert.equal((await real(notExec, [])).code, "EACCES", "a file without the x bit");
  assert.equal((await real(tmpdir(), [])).code, "EACCES", "a folder");
  const { api, reg, s } = fakeApi({ ciqkit: notExec });
  activate(api, { run: real });
  const r = await reg.tile.read();
  assert.equal(r.note, NOT_RUNNABLE);
  assert.equal(s.tone, "bad");
  assert.equal(s.text, NOT_RUNNABLE);
  assert.deepEqual(await reg.action({ action: "pause15" }), { ok: false, message: NOT_RUNNABLE });
  assert.deepEqual(await reg.action({ action: "close" }), { ok: false, message: NOT_RUNNABLE });
});

test("fix: a hold button that times out says so, since the hold may still have applied", async () => {
  const { api, reg } = fakeApi();
  activate(api, { run: async () => ({ code: "TIMEOUT", stdout: "", stderr: "" }) });
  assert.deepEqual(await reg.action({ action: "pause15" }),
    { ok: false, message: "ciqkit did not answer in time; refresh the tile to see whether it took." });
});

test("fix: a button tells the status line whether ciqkit was found, as the tile's read does", async () => {
  const { api, reg, s } = fakeApi();
  let code = "ENOENT";
  activate(api, { run: async () => ({ code, stdout: "", stderr: "" }) });
  await reg.action({ action: "resume" });
  assert.deepEqual(s, { tone: "bad", text: NOT_FOUND }, "not found on a tap");
  code = 0;
  await reg.action({ action: "resume" });
  assert.deepEqual(s, { tone: "ok", text: "Working: ciqkit found." }, "found again once it ran");
  code = "ENOENT";
  await reg.action({ action: "close" });
  assert.equal(s.tone, "bad", "the close buttons too");
});

test("fix: a usage error that is not about --watch (both peeks refused) does not stop asking for the whole watch", async () => {
  const settings = { ciqkit: "/new/ciqkit", device: "-venu3" };
  const { api, reg, dir } = fakeApi(settings);
  const peeks = [];
  activate(api, { run: async (bin, args) => {
    if (args[1] !== "peek") return { code: 0, stdout: JSON.stringify({ ok: true, running: false, jobs: [] }) };
    peeks.push(args.includes("--watch"));
    if (args.includes("-venu3")) return { code: 2, stdout: "", stderr: "ciqkit sim peek: error: argument --device: expected one argument" };
    writeFileSync(join(dir, "frame.png"), Buffer.from([1]));
    return { code: 0, stdout: JSON.stringify({ ok: true }) };
  } });
  await reg.tile.read();
  settings.device = "venu3";
  await reg.tile.read();
  assert.deepEqual(peeks, [true, false, true], "the next read asks for --watch again");
});

test("the tile and users read the running job from the same sources, in the same order", () => {
  const status = { ok: true, jobs: [{ id: "j2", state: "running", label: "watch-tests", client_pid: null }] };
  const peek = { running_job: { id: "j2", label: "watch-tests", client_pid: 4242 } };
  assert.deepEqual(runningJobs({ peek, status }).map((j) => j.client_pid), [null, 4242], "status first, then peek");
  assert.deepEqual(jobUsers({ peek, status }), [{ pid: 4242 }], "TCP status: the pid comes from peek's copy of the same job");
  assert.equal(tileLines({ peek, status })[0].text, "Running: watch-tests");
  assert.deepEqual(runningJobs({ peek: { running_job: "j2" }, status: { jobs: "x" } }), [], "only objects are jobs");
});

test("a running job without a label is still named, as \"a job\"; time comes from the now seam", () => {
  assert.deepEqual(tileLines({ peek: null, status: { ok: true, jobs: [{ state: "running", started: 1000 }] }, now: 1_000_000 + 1000 * 1000 })[0],
    { text: "Running: a job · 17 min" });
});

test("fix: a ciqkit upgraded in place (same path) gets asked for --watch again after a while", async () => {
  const { api, reg, dir } = fakeApi({ ciqkit: "/venv/bin/ciqkit" });
  let t = 1_000_000, upgraded = false;
  const peeks = [];
  activate(api, { now: () => t, run: async (bin, args) => {
    if (args[1] !== "peek") return { code: 0, stdout: JSON.stringify({ ok: true, running: false, jobs: [] }) };
    peeks.push(args.includes("--watch"));
    if (args.includes("--watch") && !upgraded) return { code: 2, stdout: "", stderr: "error: unrecognized arguments: --watch" };
    writeFileSync(join(dir, "frame.png"), Buffer.from([1]));
    return { code: 0, stdout: JSON.stringify({ ok: true }) };
  } });
  await reg.tile.read();
  upgraded = true;
  t += 10 * 60_000;
  await reg.tile.read();
  t += 21 * 60_000;
  await reg.tile.read();
  assert.deepEqual(peeks, [true, false, false, true], "plain for a while, then --watch again");
});

test("the --watch refusal lasts exactly WATCH_RETRY_MS: not asked a millisecond before, asked at it", async () => {
  const { api, reg, dir } = fakeApi({ ciqkit: "/venv/bin/ciqkit" });
  let t = 5_000_000;
  const peeks = [];
  activate(api, { now: () => t, run: async (bin, args) => {
    if (args[1] !== "peek") return { code: 0, stdout: JSON.stringify({ ok: true, running: false, jobs: [] }) };
    peeks.push(args.includes("--watch"));
    if (args.includes("--watch")) return { code: 2, stdout: "", stderr: "error: unrecognized arguments: --watch" };
    writeFileSync(join(dir, "frame.png"), Buffer.from([1]));
    return { code: 0, stdout: JSON.stringify({ ok: true }) };
  } });
  await reg.tile.read();
  t += WATCH_RETRY_MS - 1;
  await reg.tile.read();
  t += 1;
  await reg.tile.read();
  assert.deepEqual(peeks, [true, false, false, true, false]);
  assert.equal(WATCH_RETRY_MS, 30 * 60_000);
});

test("a failed sim status says the queue is unknown, and why, instead of dropping the queue line", async () => {
  const { api, reg } = fakeApi();
  let status;
  activate(api, { run: async (b, a) => a[1] === "peek"
    ? { code: 1, stdout: JSON.stringify({ ok: false, code: "no_simulator" }) }
    : status });
  status = { code: 1, stdout: "", stderr: "Traceback ...\nOSError: socket refused\n" };
  assert.deepEqual((await reg.tile.read()).lines, [{ text: "Queue unknown: ciqkit said: OSError: socket refused", tone: "dim" }]);
  status = { code: 0, stdout: JSON.stringify({ ok: false, error: "broker restarting" }) };
  assert.deepEqual((await reg.tile.read()).lines, [{ text: "Queue unknown: ciqkit said: broker restarting", tone: "dim" }], "ok:false on exit 0");
  status = { code: 0, stdout: "not json" };
  assert.deepEqual((await reg.tile.read()).lines, [{ text: "Queue unknown: ciqkit said: not json", tone: "dim" }]);
  status = { code: "ERROR", stdout: "", stderr: "" };
  assert.deepEqual((await reg.tile.read()).lines, [{ text: "Queue unknown", tone: "dim" }]);
  status = { code: 0, stdout: JSON.stringify({ ok: true, running: false, jobs: [] }) };
  assert.deepEqual((await reg.tile.read()).lines, [], "a good status: no such line (and no idle line without a picture, 9fbd6a2)");
});

test("fix: under half a second left is \"ending now\", never \"0 s left\"; the boundaries", () => {
  const T = 1_800_000_000;
  assert.equal(holdLine({ mode: "pause", until: T + 0.4 }, T * 1000).text, "Paused, ending now");
  assert.equal(holdLine({ mode: "pause", until: T }, T * 1000).text, "Paused, ending now", "at until");
  assert.equal(holdLine({ mode: "pause", until: T + 0.6 }, T * 1000).text, "Paused, 1 s left");
  assert.equal(holdLine({ mode: "pause", until: T + 59.4 }, T * 1000).text, "Paused, 59 s left");
  assert.equal(holdLine({ mode: "pause", until: T + 59.6 }, T * 1000).text, "Paused, 1 min left");
});

test("a status that exits non-zero is unknown even when it printed an ok:true line", () => {
  assert.equal(queueTrouble({ code: 1, stdout: "{\"ok\":true,\"jobs\":[]}\n", stderr: "error: lost the broker\n" }), "Queue unknown: ciqkit said: error: lost the broker");
  assert.equal(queueTrouble({ code: 0, stdout: "{\"ok\":true,\"jobs\":[]}\n" }), null);
});
