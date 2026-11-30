/**
 * Pure logic for the Garmin simulator tile: running ciqkit, and turning its
 * two answers (`sim peek`, `sim status --json`) into tile lines and a note.
 * No waterplane imports, so it tests without a host.
 */
import { execFile } from "node:child_process";

export const TIMEOUT_MS = 8000;
export const MAX_STDOUT = 256 * 1024;

/**
 * Runs a program with no shell. Resolves {code, stdout, stderr}; code is the
 * exit status, or "ENOENT" / "TIMEOUT" / "ERROR" when it never ran to an exit.
 */
export function makeRun({ timeoutMs = TIMEOUT_MS } = {}) {
  return (bin, args) => new Promise((resolve) => {
    execFile(bin, args, { timeout: timeoutMs, maxBuffer: MAX_STDOUT, windowsHide: true }, (err, stdout, stderr) => {
      if (!err) return resolve({ code: 0, stdout: String(stdout), stderr: String(stderr) });
      const code = err.code === "ENOENT" ? "ENOENT"
        : err.killed || err.signal ? "TIMEOUT"
        : typeof err.code === "number" ? err.code : "ERROR";
      resolve({ code, stdout: String(stdout ?? ""), stderr: String(stderr ?? "") });
    });
  });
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
export function peekNote(peek, run) {
  if (run?.code === "ENOENT") return "ciqkit not found — set its full path in this plugin's settings.";
  if (run?.code === "TIMEOUT") return "The simulator did not answer in time.";
  const code = peek?.code;
  if (code === "no_simulator") return "The simulator is not running.";
  if (code === "no_frame") return "The simulator has no picture yet.";
  const reason = String(peek?.reason ?? peek?.error ?? "").trim();
  if (/screen recording/i.test(reason)) return "ciqkit may not look at the screen: allow Screen Recording for it in macOS settings.";
  return reason ? `No picture: ${reason.replace(/\.$/, "")}.` : "No picture from the simulator.";
}

/** The hold line, or null. */
export function holdLine(hold) {
  if (!hold || typeof hold !== "object") return null;
  if (hold.mode === "stop") return { text: "Stopped", tone: "warn" };
  if (hold.until_local) return { text: `Paused until ${hold.until_local}`, tone: "warn" };
  if (hold.until == null) return { text: "Paused until you resume", tone: "warn" };
  const d = new Date(Number(hold.until) * 1000);
  if (Number.isNaN(d.getTime())) return { text: "Paused", tone: "warn" };
  const hh = String(d.getHours()).padStart(2, "0"), mm = String(d.getMinutes()).padStart(2, "0");
  return { text: `Paused until ${hh}:${mm}`, tone: "warn" };
}

/**
 * The status lines (at most 6). `peek` is the parsed peek answer or null,
 * `status` the parsed `sim status --json` or null (failed to run).
 */
export function tileLines({ peek, status, framed }) {
  const out = [];
  const jobs = Array.isArray(status?.jobs) ? status.jobs : [];
  const running = jobs.find((j) => j?.state === "running") ?? status?.current ?? null;
  const rj = running && typeof running === "object" && running.label !== undefined ? running : peek?.running_job ?? null;
  if (rj) {
    const secs = rj.running_s ?? (rj.started ? Date.now() / 1000 - Number(rj.started) : null);
    const what = [rj.label, rj.app ? `(${rj.app})` : ""].filter(Boolean).join(" ") || "a job";
    out.push({ text: `Running: ${what}${secs != null && Number.isFinite(Number(secs)) ? ` · ${fmtDuration(secs)}` : ""}` });
  }
  if (status && status.ok !== false) {
    if (status.running === false && !jobs.length) out.push({ text: "Simulator queue idle", tone: "dim" });
    else {
      const queued = jobs.filter((j) => j?.state === "queued").length;
      out.push({ text: queued ? `${queued} queued` : "Nothing queued", tone: queued ? undefined : "dim" });
    }
  }
  const hl = holdLine(peek?.hold ?? status?.hold);
  if (hl) out.push(hl);
  if (framed && peek && (peek.stale || peek.source === "cache" || peek.source === "job") && Number.isFinite(Number(peek.age_s))) {
    out.push({ text: `Picture from ${fmtDuration(peek.age_s)} ago`, tone: "dim" });
  }
  return out.slice(0, 6).map((l) => (l.tone ? l : { text: l.text }));
}
