/**
 * Pure logic for the Garmin simulator tile: running ciqkit, and turning its
 * two answers (`sim peek`, `sim status --json`) into tile lines and a note.
 * No waterplane imports, so it tests without a host.
 */
import { execFile } from "node:child_process";

export const TIMEOUT_MS = 8000;
/**
 * `sim quit` waits for the running chunk's end (up to 30 s in ciqkit) and then
 * closes the simulator, so it gets longer than a read — but stays under the
 * core's 90 s budget for an action, so the answer is ours, in words.
 */
export const QUIT_TIMEOUT_MS = 80_000;
export const MAX_STDOUT = 256 * 1024;
export const NOT_FOUND = "ciqkit not found — set its full path in this plugin's settings.";
/** The path names something that is not a program (a folder, a file without the x bit, a path under a file, a script with no shebang): EACCES, ENOTDIR, ENOEXEC; or it is no place to run one from (`runnablePlace`). */
export const NOT_RUNNABLE = "ciqkit cannot be run from that path — set the full path of the ciqkit program in this plugin's settings.";

/** How long after the timeout's SIGTERM a program that is still there is killed outright: read and close stay inside the core's 10 s and 90 s. */
export const KILL_GRACE_MS = 1000;

/**
 * Whether a program setting says where the program is: a bare name (looked up on PATH) or a full path on
 * this machine. Not a relative path, which would run whatever lies there in the folder waterplane
 * happened to start in, and on Windows not a network share.
 */
export function runnablePlace(bin, platform = process.platform) {
  if (platform === "win32") return /^[A-Za-z]:[\\/]/.test(bin) || !/[\\/:]/.test(bin);
  return bin.startsWith("/") || !bin.includes("/");
}

/**
 * Runs a program with no shell. Resolves {code, stdout, stderr}; code is the exit status, or
 * "ENOENT" / "EACCES" / "TIMEOUT" / "ERROR" when it never ran to an exit ("EACCES" also stands for
 * ENOTDIR and ENOEXEC: not a program, and for a path `runnablePlace` refuses, which is never run).
 * "TIMEOUT" is only our own timeout; a program ended by any other signal (it crashed) is "ERROR".
 * It never rejects: execFile throws synchronously for some bad paths, and that is one more run that
 * never reached an exit. And it always resolves: a program that ignores the timeout's SIGTERM is killed
 * KILL_GRACE_MS later, since reads and taps that overlap wait for the one run.
 * A call may pass its own `{ timeoutMs }`.
 */
export function makeRun({ timeoutMs = TIMEOUT_MS, platform = process.platform } = {}) {
  return (bin, args, { timeoutMs: callMs = timeoutMs } = {}) => new Promise((resolve) => {
    // a path that is there but is not a program (EACCES, ENOTDIR, ENOEXEC) all run as "EACCES"
    const codeOf = (err) => err.code === "ENOENT" ? "ENOENT"
      : ["EACCES", "ENOTDIR", "ENOEXEC"].includes(err.code) ? "EACCES"
      : err.killed ? "TIMEOUT"
      : typeof err.code === "number" ? err.code : "ERROR";
    if (typeof bin === "string" && !runnablePlace(bin, platform)) return resolve({ code: "EACCES", stdout: "", stderr: "" });
    let deaf;
    try {
      const child = execFile(bin, args, { timeout: callMs, maxBuffer: MAX_STDOUT, windowsHide: true }, (err, stdout, stderr) => {
        clearTimeout(deaf);
        if (!err) return resolve({ code: 0, stdout: String(stdout), stderr: String(stderr) });
        resolve({ code: codeOf(err), stdout: String(stdout ?? ""), stderr: String(stderr ?? "") });
      });
      deaf = setTimeout(() => {
        child.kill("SIGKILL");
        resolve({ code: "TIMEOUT", stdout: "", stderr: "" });
      }, callMs + KILL_GRACE_MS);
    } catch (err) {
      resolve({ code: codeOf(err), stdout: "", stderr: "" });
    }
  });
}

/**
 * The one rule for a ciqkit run that never reached an exit, shared by the tile, the buttons and the
 * status line. Null when it exited: each command then reads its own exit code and answer. Otherwise
 * `found` (false only when there is no program to run) and the sentence: not found and not runnable
 * read the same everywhere; a timeout's consequence is the command's own (`words.timeout`); ERROR
 * (it started but ended without a status) has no sentence of its own: the command reads what it printed.
 */
export function runFailure(run, words = {}) {
  switch (run?.code) {
    case "ENOENT": return { found: false, message: NOT_FOUND };
    case "EACCES": return { found: false, message: NOT_RUNNABLE };
    case "TIMEOUT": return { found: true, message: words.timeout ?? "ciqkit did not answer in time." };
    case "ERROR": return { found: true, message: null };
    default: return null;
  }
}

/**
 * Text ciqkit passed on (a job's label, an app, a watch model, an error), made safe to show and to store:
 * one line, no control or invisible characters, at most `max` characters. Whoever submits a job picks its label.
 */
export function plainText(text, max) {
  const s = String(text ?? "").slice(0, 4096).replace(/[\p{C}\p{Z}]+/gu, " ").trim();
  return s.length > max ? `${s.slice(0, max - 1)}\u2026` : s;
}
export const LABEL_MAX = 60;
export const APP_MAX = 40;
export const ABOUT_MAX = 80;

/** ciqkit's own last word on a failure: its JSON `error`, else the last line it printed, cut to `max`. */
export function ciqkitSaid(run, json, max) {
  const why = String(json?.error ?? "").trim() || String(run?.stderr || run?.stdout || "").trim().split("\n").pop();
  return plainText(why, max);
}

/** The last line of stdout that parses as a JSON object, or null. */
export function parseJsonLine(text) {
  const lines = String(text ?? "").split("\n").map((l) => l.trim()).filter(Boolean);
  for (let i = lines.length - 1; i >= 0; i--) {
    try {
      const v = JSON.parse(lines[i]);
      if (v && typeof v === "object" && !Array.isArray(v)) return v;
    } catch { /* try the line before */ }
  }
  return null;
}

/** Most frames one `history()` answer may hold (the core asks again from the newest when it got a full 30). */
export const HISTORY_MAX = 30;

/** What a picture shows (plugin API 2.21 `about`): the app and the watch model, each only when ciqkit named it; undefined = neither. */
function aboutOf(app, device) {
  const word = (v) => (typeof v === "string" ? plainText(v, ABOUT_MAX) : "");
  const a = word(app), d = word(device);
  return a || d ? { ...(a ? { app: a } : {}), ...(d ? { device: d } : {}) } : undefined;
}

/**
 * The live picture's `about`. The app is the one ciqkit verified as loaded (status's `loaded`: `<project>::<app>`,
 * device id), never the running job's: while a job is still loading, the app before it is on screen. With no broker
 * running ciqkit cannot say, so there is none.
 */
export function peekAbout({ peek, status }) {
  const key = Array.isArray(status?.loaded) && typeof status.loaded[0] === "string" ? status.loaded[0] : "";
  return aboutOf(key.split("::").pop().split(/[\\/]/).filter(Boolean).pop(), peek?.device_name);
}

/**
 * `sim peek-history`'s one JSON line as `[{file, capturedAt (ms), label, about}]`, oldest first, at most
 * HISTORY_MAX: a frame needs a file name and a captured_at; the label is ciqkit's, else the job id, ≤ 80 chars.
 */
export function historyFrames(json) {
  if (!json || json.ok === false || !Array.isArray(json.frames)) return [];
  const out = [];
  for (const f of json.frames) {
    const at = capturedMs(f?.captured_at);
    if (!f || typeof f.file !== "string" || !f.file || !at) continue;
    const label = plainText(f.label || f.job, 80);
    const about = aboutOf(f.app, f.device_name);
    out.push({ file: f.file, capturedAt: at, ...(label ? { label } : {}), ...(about ? { about } : {}) });
  }
  return out.sort((a, b) => a.capturedAt - b.capturedAt).slice(-HISTORY_MAX);
}

/** 45 s, 4 min, 2 h 5 min — compact. */
export function fmtDuration(seconds) {
  const s = Math.max(0, Math.round(Number(seconds) || 0));
  if (s < 60) return `${s} s`;
  const m = Math.round(s / 60);
  if (m < 60) return `${m} min`;
  const h = Math.floor(m / 60), r = m % 60;
  return r ? `${h} h ${r} min` : `${h} h`;
}

/** captured_at (epoch seconds, float) → ms since the epoch, or undefined. */
export function capturedMs(v) {
  const n = Number(v);
  return Number.isFinite(n) && n > 1e9 ? Math.round(n * 1000) : undefined;
}

/** The sentence for a failed peek. */
export function peekNote(peek, run, now = Date.now()) {
  const failed = runFailure(run, { timeout: "The simulator did not answer in time." });
  if (failed?.message) return failed.message;
  const code = peek?.code;
  if (code === "no_simulator") return crashNote(peek, now) ?? "The simulator is not running.";
  if (code === "no_frame") return "The simulator has no picture yet.";
  const reason = plainText(peek?.reason ?? peek?.error, 200);
  // ciqkit 1c85337 starts its broker through ciqkit.app, which holds the grant, so this is left for a Mac
  // without that app or with its grant switched off: both are fixed on the desktop, by the person.
  if (peek?.screen_recording === false || /screen recording/i.test(String(peek?.reason ?? peek?.error ?? ""))) return "ciqkit may not look at the screen: on the desktop, run `ciqkit mac-app install` and allow ciqkit.app Screen Recording.";
  return reason ? `No picture: ${reason.replace(/\.$/, "")}.` : "No picture from the simulator.";
}

/**
 * "The simulator crashed 2 min ago …": ciqkit 45789ab adds `crashed_at` (epoch s) to a not-running
 * peek when macOS filed a simulator crash report in the last 15 minutes. An age, not a clock time:
 * the phone may sit in another time zone than the desktop. Null without the field (an older ciqkit).
 */
function crashNote(peek, now) {
  const at = Number(peek?.crashed_at);
  if (!Number.isFinite(at) || at <= 0) return null;
  const min = Math.floor(Math.max(0, now / 1000 - at) / 60);
  const ago = min < 1 ? "under a minute ago" : `${min} min ago`;
  return `The simulator crashed ${ago} and is not running.`;
}

/** "watch-tests (Pulse)": a job's label and app, as the tile and the close answer name it. */
export function jobName(j) {
  const label = plainText(j?.label, LABEL_MAX), app = plainText(j?.app, APP_MAX);
  return [label, app ? `(${app})` : ""].filter(Boolean).join(" ") || "a job";
}

/**
 * Where the running job is read from, for every caller: `sim status --json`'s job in state
 * "running" first (the broker's own list), then peek's `running_job`. Objects only, in that order.
 * The tile names the first that has a label, else the first; `users` takes the first that has a pid, so both read
 * the same sources in the same order. (status's `current` is the LAST job's id, not a job: unused.)
 */
export function runningJobs({ peek, status }) {
  const jobs = Array.isArray(status?.jobs) ? status.jobs : [];
  return [jobs.find((j) => j?.state === "running"), peek?.running_job]
    .filter((j) => j && typeof j === "object" && !Array.isArray(j));
}

/**
 * The pids using the simulator (plugin API 2.15 `users`): the running job's
 * `client_pid`, the process that submitted it as the kernel saw it (ciqkit
 * 945c27f). From `sim status --json` (its running job), else peek's
 * `running_job`; both are read anyway, so this costs no call. Null on the TCP
 * transport (Windows) or an older ciqkit: then nobody is named.
 */
export function jobUsers({ peek, status }) {
  const pid = runningJobs({ peek, status }).map((j) => j.client_pid).find((p) => Number.isInteger(p) && p > 1);
  const out = pid ? [{ pid }] : [];
  // Busy build and headless lanes (newer ciqkit): their submitters use the machine too. Deduped.
  for (const l of lanesOf(status)) {
    if (l.kind === "simulator" || l.state !== "running") continue;
    const p = l.client_pid;
    if (Number.isInteger(p) && p > 1 && !out.some((u) => u.pid === p)) out.push({ pid: p });
  }
  return out;
}

/** status's `lanes` (ciqkit's parallel work), objects only; [] for an older ciqkit that has none. */
export function lanesOf(status) {
  return Array.isArray(status?.lanes) ? status.lanes.filter((l) => l && typeof l === "object" && !Array.isArray(l)) : [];
}

const plural = (n, w) => `${n} ${w}${n === 1 ? "" : "s"}`;

/**
 * The parallel-work parts, shortest first: "2 builds (1 waiting)", "tests @wp-peer 40s". Empty when no
 * lane besides the simulator is busy or queued, so an older ciqkit (no lanes) adds nothing.
 */
export function parallelParts(status) {
  const lanes = lanesOf(status);
  const builds = lanes.filter((l) => l.kind === "build" && l.state === "running").length;
  const waiting = lanes.filter((l) => l.kind === "build" && l.state === "queued")
    .reduce((n, l) => n + (Number.isInteger(l.queued) && l.queued > 0 ? l.queued : 1), 0);
  const parts = [];
  if (builds) parts.push(`${plural(builds, "build")}${waiting ? ` (${waiting} waiting)` : ""}`);
  else if (waiting) parts.push(`${plural(waiting, "build")} waiting`);
  for (const l of lanes) {
    if (l.kind !== "headless" || l.state !== "running") continue;
    const name = plainText(l.label ?? "tests", 20);
    const where = l.where && l.where !== "local" ? ` @${plainText(l.where, 20)}` : "";
    const secs = Number(l.running_s);
    parts.push(`${name}${where}${l.running_s != null && Number.isFinite(secs) ? ` ${fmtDuration(secs)}` : ""}`);
  }
  return parts;
}

/** The totals line ("done 12 jobs · 3m build in parallel · tests 5✓ 1✗"), or null when all are zero or absent. */
export function totalsLine(status) {
  const t = status?.totals;
  if (!t || typeof t !== "object") return null;
  const n = (v) => (Number.isFinite(Number(v)) && Number(v) > 0 ? Number(v) : 0);
  const parts = [];
  if (n(t.jobs_done)) parts.push(`done ${plural(n(t.jobs_done), "job")}`);
  if (n(t.overlap_s) >= 1) parts.push(`${fmtDuration(n(t.overlap_s))} build in parallel`);
  if (n(t.headless_passed) || n(t.headless_failed)) parts.push(`tests ${n(t.headless_passed)}\u2713 ${n(t.headless_failed)}\u2717`);
  return parts.length ? parts.join(" \u00b7 ") : null;
}

/** The status-line sentence for parallel work ("Parallel: 2 builds (1 waiting) · tests @wp-peer 40s"), or "". */
export function parallelBrief(status) {
  const p = parallelParts(status);
  return p.length ? `Parallel: ${p.join(" \u00b7 ")}` : "";
}

/**
 * The words for `ciqkit sim quit [--force]`'s answer. `run` is {code, stdout,
 * stderr}: exit 0 closed or none was running, 75 refused (`in_use`), 1 failed,
 * 2 usage (a ciqkit from before `sim quit`). A refusal names the running job.
 */
export function quitAnswer(run, { force = false, now = Date.now() } = {}) {
  const failed = runFailure(run, { timeout: `ciqkit did not answer within ${QUIT_TIMEOUT_MS / 1000} s; the simulator may still close. Refresh the tile to see.` });
  if (failed?.message) return { ok: false, message: failed.message };
  if (run?.code === 2) return { ok: false, message: "This ciqkit cannot close the simulator (it has no sim quit): update ciqkit." };
  const r = parseJsonLine(run?.stdout);
  if (run?.code === 0 && r && r.ok !== false) {
    if (!r.was_running) return { ok: true, message: "The simulator was not running, so there was nothing to close." };
    const out = ["Closed the simulator."];
    const n = Array.isArray(r.cancelled) ? r.cancelled.length : 0;
    if (n) out.push(`Cancelled ${n === 1 ? "1 job" : `${n} jobs`}.`);
    const hl = holdLine(r.hold, now);
    if (hl) out.push(`${hl.text}.`);
    return { ok: true, message: out.join(" ") };
  }
  if (run?.code === 75 || r?.code === "in_use") {
    const rj = r?.running_job && typeof r.running_job === "object" ? r.running_job : null;
    const jobs = Array.isArray(r?.jobs) ? r.jobs : [];
    const waiting = jobs.filter((j) => !rj || j?.id !== rj.id).length;
    const more = (k) => (k === 1 ? "1 job is" : `${k} jobs are`);
    let who;
    if (rj) who = `the simulator is running ${jobName(rj)}${waiting ? `, and ${more(waiting)} waiting` : ""}`;
    else if (waiting) who = `${more(waiting)} waiting for the simulator`;
    else if (r?.lease) who = `a script holds the simulator (${plainText(r.lease.who ?? "another process", 80)})`;
    else who = "the simulator is in use";
    if (force) return { ok: false, message: `Not closed: ${who}, and it did not stop at a safe point in time. Try Force close again in a moment.` };
    return { ok: false, message: `Not closed: ${who}. Tap Force close to ${rj || waiting ? "cancel the jobs and close it" : "close it anyway"}.` };
  }
  if (r?.still_running) return { ok: false, message: "The simulator is still running after ciqkit tried to close it." };
  const why = ciqkitSaid(run, r, 160);
  return { ok: false, message: why ? `Not closed: ciqkit said: ${why}` : "Not closed: ciqkit could not close the simulator." };
}

/** The `--reason` every hold from this plugin carries, so the desktop panel says where it came from. */
export const PHONE_REASON = "paused from the phone";

/**
 * The `ciqkit hold` argv for the Custom pause setting, or null when it is not one ciqkit takes: a length
 * (`20m`, `1h30m`, `90s`, or a bare number of minutes, as the desktop panel reads it) or a desktop clock
 * time (`14:30`, `--until`). Checked here, not left to ciqkit, so a value can never be read as a flag.
 */
export function customPauseArgv(value) {
  const v = String(value ?? "").trim().toLowerCase().replace(/\s+/g, "");
  let when;
  if (/^\d{1,2}:\d{2}$/.test(v)) when = ["--until", v];
  else if (/^\d+$/.test(v) && Number(v) > 0) when = [`${Number(v)}m`];
  else if (/^(\d+h)?(\d+m)?(\d+s)?$/.test(v) && v !== "") when = [v];
  else return null;
  return ["hold", ...when, "--reason", PHONE_REASON];
}

/** The answer when Custom pause holds nothing ciqkit takes. */
export const CUSTOM_PAUSE_BAD = "Set Settings › Custom pause to a length like 20m or 1h30m, or a time like 14:30.";

/**
 * The Watch model setting as a `--device` value: "" for ciqkit's default, null when it is not a device id
 * (letters, digits, `_`, `.`, `-`, not starting with `-`). Checked here so a value can never be read as a flag.
 */
export function deviceSetting(value) {
  const v = String(value ?? "").trim();
  if (!v) return "";
  return /^[A-Za-z0-9][A-Za-z0-9_.-]{0,63}$/.test(v) ? v : null;
}

/** The note when Watch model holds something that is not a device id. */
export const DEVICE_BAD = "Set Settings › Watch model to a device id like venu3, or leave it empty.";

/** The largest picture file the plugin reads (a watch PNG is well under 1 MiB). */
export const MAX_FRAME_BYTES = 8 * 1024 * 1024;

/**
 * The words for a hold button (`ciqkit hold …`, `ciqkit resume`): `done` on exit 0. A timeout may
 * still have applied the hold, so it says to look. Any other failure quotes ciqkit's last line.
 */
export function holdAnswer(run, done) {
  const failed = runFailure(run, { timeout: "ciqkit did not answer in time; refresh the tile to see whether it took." });
  if (failed?.message) return { ok: false, message: failed.message };
  if (run?.code === 0) return { ok: true, message: done };
  const why = ciqkitSaid(run, null, 120);
  return { ok: false, message: why ? `ciqkit said: ${why}` : "ciqkit could not do that." };
}

/**
 * The hold line, or null. A timed pause says the time LEFT (`until`, epoch s, against `now` in ms),
 * never the desktop's clock time (`until_local`): the phone may be in another time zone, the same
 * reason a crash is shown as an age. Past `until` the broker lifts it at its next step: "ending now".
 */
export function holdLine(hold, now = Date.now()) {
  if (!hold || typeof hold !== "object") return null;
  if (hold.mode === "stop") return { text: "Stopped", tone: "warn" };
  if (hold.until == null) return { text: "Paused until you resume", tone: "warn" };
  const left = Number(hold.until) - now / 1000;
  if (!Number.isFinite(left)) return { text: "Paused", tone: "warn" };
  // Rounded as fmtDuration shows it, so under half a second is "ending now", not "0 s left".
  return { text: Math.round(left) > 0 ? `Paused, ${fmtDuration(left)} left` : "Paused, ending now", tone: "warn" };
}

/**
 * The queue line for a `sim status --json` that did not answer, or null when it did (exit 0 and a
 * JSON object without ok:false; with no broker ciqkit answers that too, as an idle queue). Says
 * why, so a failure is not read as "nothing queued". A missing ciqkit never gets here (the tile's
 * read answers that first).
 */
export function queueTrouble(run) {
  const failed = runFailure(run, { timeout: "ciqkit did not answer in time" });
  if (failed?.message) return `Queue unknown: ${failed.message.replace(/\.$/, "")}`;
  const json = parseJsonLine(run?.stdout);
  if (run?.code === 0 && json && json.ok !== false) return null;
  const why = ciqkitSaid(run, json, 80);
  return why ? `Queue unknown: ciqkit said: ${why}` : "Queue unknown";
}

/**
 * The status lines (at most 6). `peek` is the parsed peek answer or null,
 * `status` the parsed `sim status --json` or null (failed to run). `framed`: a picture was read
 * (false: the idle line is left out, the note says it). `queueNote`: the line for a status that
 * did not answer (`queueTrouble`). `now` in ms.
 */
export function tileLines({ peek, status, queueNote = null, framed = true, now = Date.now() }) {
  const out = [];
  // The watch the simulator has loaded, as its window title names it (ciqkit's peek `device_name`).
  // Only with a picture: without one the name may be a closed simulator's.
  const model = typeof peek?.device_name === "string" ? plainText(peek.device_name, 60) : "";
  if (model && framed) out.push({ text: model });
  const jobs = Array.isArray(status?.jobs) ? status.jobs : [];
  const candidates = runningJobs({ peek, status });
  const rj = candidates.find((j) => j.label !== undefined) ?? candidates[0];
  if (rj) {
    const secs = rj.running_s ?? (rj.started ? now / 1000 - Number(rj.started) : null);
    const what = jobName(rj);
    const pr = rj.progress;
    const prog = pr && Number.isInteger(pr.done) && Number.isInteger(pr.total) && pr.total > 0 ? ` \u00b7 ${pr.done}/${pr.total}` : "";
    out.push({ text: `Running: ${what}${secs != null && Number.isFinite(Number(secs)) ? ` · ${fmtDuration(secs)}` : ""}${prog}` });
  }
  if (status && status.ok !== false) {
    // Without a picture the note already says the simulator is not running: "queue idle" would only repeat it.
    if (status.running === false && !jobs.length) { if (framed) out.push({ text: "Simulator queue idle", tone: "dim" }); }
    else {
      const queued = jobs.filter((j) => j?.state === "queued").length;
      out.push({ text: queued ? `${queued} queued` : "Nothing queued", tone: queued ? undefined : "dim" });
    }
  } else if (queueNote) out.push({ text: queueNote, tone: "dim" });
  const hl = holdLine(peek?.hold ?? status?.hold, now);
  if (hl) out.push(hl);
  // Parallel work (ciqkit's `lanes`/`totals`); nothing for an older ciqkit that has neither.
  const par = parallelParts(status);
  if (par.length) out.push({ text: `parallel: ${par.join(" \u00b7 ")}`, tone: "dim" });
  const tl = totalsLine(status);
  if (tl) out.push({ text: tl, tone: "dim" });
  // No "picture from N s ago" line: the core shows the picture's age from `capturedAt` (`captured_at`).
  return out.slice(0, 6).map((l) => (l.tone ? l : { text: l.text }));
}
