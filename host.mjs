/**
 * Garmin simulator — a picture tile (plugin API 2.13) on waterplane's main
 * phone view showing the Connect IQ simulator's screen, read through
 * `ciqkit sim peek` (which never raises a window or launches anything).
 *
 * The buttons — three holds (pause 15 min, pause until resumed, resume) and
 * two closes (`ciqkit sim quit`, `sim quit --force`) — are a person's taps
 * ONLY: they are handled in `api.on("action")` and nowhere else. They are
 * deliberately NOT `api.handle` methods, routes or hook handlers, and the
 * manifest declares no `answers`, so no agent can pause, resume or close the
 * simulator through this plugin. The closes ask for two taps (`confirm`, API 2.15).
 *
 * A reading names the running job's submitter (`client_pid`) as `users` (2.15),
 * so waterplane can say which session holds the simulator.
 *
 * Only one file is kept: `<dataDir>/frame.png`, overwritten on each read.
 *
 * @typedef {import("/Users/johannes/dev/usmc/packages/shared/dist/plugin.js").HostPluginApi} HostPluginApi
 */
import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { makeRun, parseJsonLine, peekNote, tileLines, capturedMs, jobUsers, quitAnswer, NOT_FOUND, NOT_RUNNABLE, QUIT_TIMEOUT_MS } from "./ciqkit.mjs";

/** Hold buttons → ciqkit argv (verified against `ciqkit hold --help`, `ciqkit resume --help`). */
export const HOLD_ARGV = {
  pause15: ["hold", "15m", "--reason", "paused from the phone"],
  pauseIndef: ["hold", "--indefinite", "--reason", "paused from the phone"],
  resume: ["resume"],
};
/** Close buttons → ciqkit argv (`ciqkit sim quit [--force]`, ciqkit 945c27f). It never starts a broker or the simulator. */
export const QUIT_ARGV = {
  close: ["sim", "quit"],
  forceClose: ["sim", "quit", "--force"],
};
const HOLD_DONE = {
  pause15: "Paused for 15 minutes.",
  pauseIndef: "Paused until you resume.",
  resume: "Resumed.",
};

/** @param {HostPluginApi} api @param {{run?: Function}} [opts] */
export function activate(api, opts = {}) {
  const run = opts.run ?? makeRun();
  const bin = () => String(api.settings().ciqkit ?? "").trim() || "ciqkit";
  const frameFile = join(api.dataDir, "frame.png");

  const setFound = (ok, text = NOT_FOUND) => api.setStatus(ok
    ? { tone: "ok", text: "Working: ciqkit found." }
    : { tone: "bad", text });

  // `--watch` (ciqkit b3d4e37): the whole watch head, bezel and buttons, not only its display. A ciqkit
  // from before it refuses the flag as a usage error (exit 2): then the plain peek, and that ciqkit path
  // is not asked again until the setting names another one. Remembered only when the plain peek is NOT
  // refused too: then --watch was the difference, and not some other argument (a device like "-x").
  let refusedWatch = null;
  async function peekRun() {
    const device = String(api.settings().device ?? "").trim();
    const args = ["sim", "peek", "--out", frameFile, ...(device ? ["--device", device] : [])];
    const b = bin();
    if (refusedWatch !== b) {
      const r = await run(b, [...args, "--watch"]);
      if (r.code !== 2) return r;
      const plain = await run(b, args);
      if (plain.code !== 2) refusedWatch = b;
      return plain;
    }
    return run(b, args);
  }

  async function read() {
    const [pr, sr] = await Promise.all([peekRun(), run(bin(), ["sim", "status", "--json"])]);
    if (pr.code === "ENOENT" || sr.code === "ENOENT") {
      setFound(false);
      return { lines: [], frame: null, note: NOT_FOUND };
    }
    if (pr.code === "EACCES" || sr.code === "EACCES") {
      setFound(false, NOT_RUNNABLE);
      return { lines: [], frame: null, note: NOT_RUNNABLE };
    }
    setFound(true);
    const peek = parseJsonLine(pr.stdout);
    const status = sr.code === 0 ? parseJsonLine(sr.stdout) : null;
    let frame = null;
    if (pr.code === 0 && peek?.ok !== false) {
      try {
        const bytes = new Uint8Array(await readFile(frameFile));
        if (bytes.length) frame = { mime: "image/png", bytes, ...(capturedMs(peek?.captured_at) ? { capturedAt: capturedMs(peek.captured_at) } : {}) };
      } catch { /* falls through to the note */ }
    }
    const lines = tileLines({ peek, status, framed: !!frame });
    const users = jobUsers({ peek, status });
    const extra = users.length ? { users } : {};
    if (frame) return { lines, frame, ...extra };
    return { lines, frame: null, note: peekNote(peek, pr), ...extra };
  }

  // A tap reaches ciqkit as a read does, so it says on the status line whether ciqkit was found.
  const noteReach = (r) => {
    if (r.code === "ENOENT") setFound(false);
    else if (r.code === "EACCES") setFound(false, NOT_RUNNABLE);
    else setFound(true);
  };

  api.on("action", async (e) => {
    if (QUIT_ARGV[e.action]) {
      const r = await run(bin(), QUIT_ARGV[e.action], { timeoutMs: QUIT_TIMEOUT_MS });
      noteReach(r);
      return quitAnswer(r, { force: e.action === "forceClose" });
    }
    const argv = HOLD_ARGV[e.action];
    if (!argv) return { ok: false, message: "That button is not known." };
    const r = await run(bin(), argv);
    noteReach(r);
    if (r.code === "ENOENT") return { ok: false, message: NOT_FOUND };
    if (r.code === "EACCES") return { ok: false, message: NOT_RUNNABLE };
    if (r.code === "TIMEOUT") return { ok: false, message: "ciqkit did not answer in time; refresh the tile to see whether it took." };
    if (r.code !== 0) {
      const why = (r.stderr || r.stdout).trim().split("\n").pop();
      return { ok: false, message: why ? `ciqkit said: ${why.slice(0, 120)}` : "ciqkit could not do that." };
    }
    return { ok: true, message: HOLD_DONE[e.action] };
  });

  api.tile({ title: "Garmin simulator", actions: [...Object.keys(HOLD_ARGV), ...Object.keys(QUIT_ARGV)], read });
  api.setStatus({ tone: "ok", text: "Ready: the tile checks for ciqkit when it first shows." });
}
