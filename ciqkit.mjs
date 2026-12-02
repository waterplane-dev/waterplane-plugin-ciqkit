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
/** The path names something that is not a program (a folder, a file without the x bit, a path under a file, a script with no shebang): EACCES, ENOTDIR, ENOEXEC. */
export const NOT_RUNNABLE = "ciqkit cannot be run from that path — set the full path of the ciqkit program in this plugin's settings.";

/**
 * Runs a program with no shell. Resolves {code, stdout, stderr}; code is the exit status, or
 * "ENOENT" / "EACCES" / "TIMEOUT" / "ERROR" when it never ran to an exit ("EACCES" also stands for
 * ENOTDIR and ENOEXEC: not a program). It never rejects: execFile throws synchronously for some bad
 * paths, and that is one more run that never reached an exit.
 * A call may pass its own `{ timeoutMs }`.
 */
export function makeRun({ timeoutMs = TIMEOUT_MS } = {}) {
  return (bin, args, { timeoutMs: callMs = timeoutMs } = {}) => new Promise((resolve) => {
    // a path that is there but is not a program (EACCES, ENOTDIR, ENOEXEC) all run as "EACCES"
    const codeOf = (err) => err.code === "ENOENT" ? "ENOENT"
      : ["EACCES", "ENOTDIR", "ENOEXEC"].includes(err.code) ? "EACCES"
      : err.killed || err.signal ? "TIMEOUT"
      : typeof err.code === "number" ? err.code : "ERROR";
    try {
      execFile(bin, args, { timeout: callMs, maxBuffer: MAX_STDOUT, windowsHide: true }, (err, stdout, stderr) => {
        if (!err) return resolve({ code: 0, stdout: String(stdout), stderr: String(stderr) });
        resolve({ code: codeOf(err), stdout: String(stdout ?? ""), stderr: String(stderr ?? "") });
      });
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

/** ciqkit's own last word on a failure: its JSON `error`, else the last line it printed, cut to `max`. */
export function ciqkitSaid(run, json, max) {
  const why = String(json?.error ?? "").trim() || String(run?.stderr || run?.stdout || "").trim().split("\n").pop();
  return why ? why.slice(0, max) : "";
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
  const reason = String(peek?.reason ?? peek?.error ?? "").trim();
  // ciqkit 1c85337 starts its broker through ciqkit.app, which holds the grant, so this is left for a Mac
  // without that app or with its grant switched off: both are fixed on the desktop, by the person.
  if (peek?.screen_recording === false || /screen recording/i.test(reason)) return "ciqkit may not look at the screen: on the desktop, run `ciqkit mac-app install` and allow ciqkit.app Screen Recording.";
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
  return [j?.label, j?.app ? `(${j.app})` : ""].filter(Boolean).join(" ") || "a job";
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
  return pid ? [{ pid }] : [];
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
    else if (r?.lease) who = `a script holds the simulator (${String(r.lease.who ?? "another process").slice(0, 80)})`;
    else who = "the simulator is in use";
    if (force) return { ok: false, message: `Not closed: ${who}, and it did not stop at a safe point in time. Try Force close again in a moment.` };
    return { ok: false, message: `Not closed: ${who}. Tap Force close to ${rj || waiting ? "cancel the jobs and close it" : "close it anyway"}.` };
  }
  if (r?.still_running) return { ok: false, message: "The simulator is still running after ciqkit tried to close it." };
  const why = ciqkitSaid(run, r, 160);
  return { ok: false, message: why ? `Not closed: ciqkit said: ${why}` : "Not closed: ciqkit could not close the simulator." };
}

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
  const model = typeof peek?.device_name === "string" ? peek.device_name.trim().slice(0, 60) : "";
  if (model && framed) out.push({ text: model });
  const jobs = Array.isArray(status?.jobs) ? status.jobs : [];
  const candidates = runningJobs({ peek, status });
  const rj = candidates.find((j) => j.label !== undefined) ?? candidates[0];
  if (rj) {
    const secs = rj.running_s ?? (rj.started ? now / 1000 - Number(rj.started) : null);
    const what = jobName(rj);
    out.push({ text: `Running: ${what}${secs != null && Number.isFinite(Number(secs)) ? ` · ${fmtDuration(secs)}` : ""}` });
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
  // No "picture from N s ago" line: the core shows the picture's age from `capturedAt` (`captured_at`).
  return out.slice(0, 6).map((l) => (l.tone ? l : { text: l.text }));
}
