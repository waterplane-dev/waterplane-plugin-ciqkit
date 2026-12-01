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
import { makeRun, parseJsonLine, peekNote, tileLines, capturedMs, jobUsers, quitAnswer, holdAnswer, runFailure, queueTrouble, QUIT_TIMEOUT_MS } from "./ciqkit.mjs";

/**
 * Every button, in one place: the ciqkit argv it runs, its timeout, and how its answer reads. The
 * tile's actions are these keys, and the manifest's `actions` must name the same (load.test.mjs).
 * Holds: verified against `ciqkit hold --help`, `ciqkit resume --help`. Closes: `ciqkit sim quit
 * [--force]` (ciqkit 945c27f), which never starts a broker or the simulator.
 */
export const ACTIONS = {
  pause15: { argv: ["hold", "15m", "--reason", "paused from the phone"], answer: (r) => holdAnswer(r, "Paused for 15 minutes.") },
  pauseIndef: { argv: ["hold", "--indefinite", "--reason", "paused from the phone"], answer: (r) => holdAnswer(r, "Paused until you resume.") },
  resume: { argv: ["resume"], answer: (r) => holdAnswer(r, "Resumed.") },
  close: { argv: ["sim", "quit"], timeoutMs: QUIT_TIMEOUT_MS, answer: (r) => quitAnswer(r) },
  forceClose: { argv: ["sim", "quit", "--force"], timeoutMs: QUIT_TIMEOUT_MS, answer: (r) => quitAnswer(r, { force: true }) },
};

/** How long a ciqkit path that refused `--watch` is not asked again: ciqkit is often upgraded in place. */
export const WATCH_RETRY_MS = 30 * 60_000;

/** The `ciqkit sim status` argv, the queue read beside each peek. */
export const STATUS_ARGV = ["sim", "status", "--json"];

/** The `ciqkit sim peek` argv: the one place it is built, so the flag test reads what the plugin sends. */
export function peekArgv(frameFile, device, { watch = false } = {}) {
  return ["sim", "peek", "--out", frameFile, ...(device ? ["--device", device] : []), ...(watch ? ["--watch"] : [])];
}

/** @param {HostPluginApi} api @param {{run?: Function, now?: () => number}} [opts] */
export function activate(api, opts = {}) {
  const run = opts.run ?? makeRun();
  const now = opts.now ?? Date.now;
  const bin = () => String(api.settings().ciqkit ?? "").trim() || "ciqkit";
  const frameFile = join(api.dataDir, "frame.png");

  // The status line's one owner: every run, a read's or a tap's, says whether ciqkit was there to run.
  async function call(b, argv, runOpts) {
    const r = await (runOpts ? run(b, argv, runOpts) : run(b, argv));
    const failed = runFailure(r);
    api.setStatus(failed && !failed.found ? { tone: "bad", text: failed.message } : { tone: "ok", text: "Working: ciqkit found." });
    return r;
  }

  // `--watch` (ciqkit b3d4e37): the whole watch head, bezel and buttons, not only its display. A ciqkit
  // from before it refuses the flag as a usage error (exit 2): then the plain peek, and that ciqkit path
  // is not asked again for WATCH_RETRY_MS, or until the setting names another one (an upgrade in place
  // keeps the path). Remembered only when the plain peek is NOT refused too: then --watch was the
  // difference, and not some other argument (a device like "-x").
  let refusedWatch = null;
  async function peekRun() {
    const device = String(api.settings().device ?? "").trim();
    const b = bin();
    if (refusedWatch?.bin !== b || now() - refusedWatch.at >= WATCH_RETRY_MS) {
      const r = await call(b, peekArgv(frameFile, device, { watch: true }));
      if (r.code !== 2) return r;
      const plain = await call(b, peekArgv(frameFile, device));
      if (plain.code !== 2) refusedWatch = { bin: b, at: now() };
      return plain;
    }
    return call(b, peekArgv(frameFile, device));
  }

  async function read() {
    const [pr, sr] = await Promise.all([peekRun(), call(bin(), STATUS_ARGV)]);
    const missing = [pr, sr].map((r) => runFailure(r)).find((f) => f && !f.found);
    if (missing) return { lines: [], frame: null, note: missing.message };
    const peek = parseJsonLine(pr.stdout);
    const status = sr.code === 0 ? parseJsonLine(sr.stdout) : null;
    let frame = null;
    if (pr.code === 0 && peek?.ok !== false) {
      try {
        const bytes = new Uint8Array(await readFile(frameFile));
        if (bytes.length) frame = { mime: "image/png", bytes, ...(capturedMs(peek?.captured_at) ? { capturedAt: capturedMs(peek.captured_at) } : {}) };
      } catch { /* falls through to the note */ }
    }
    const lines = tileLines({ peek, status, queueNote: queueTrouble(sr), framed: !!frame });
    const users = jobUsers({ peek, status });
    const extra = users.length ? { users } : {};
    if (frame) return { lines, frame, ...extra };
    return { lines, frame: null, note: peekNote(peek, pr), ...extra };
  }

  api.on("action", async (e) => {
    const a = Object.hasOwn(ACTIONS, e.action) ? ACTIONS[e.action] : null;
    if (!a) return { ok: false, message: "That button is not known." };
    return a.answer(await call(bin(), a.argv, a.timeoutMs ? { timeoutMs: a.timeoutMs } : undefined));
  });

  api.tile({ title: "Garmin simulator", actions: Object.keys(ACTIONS), read });
  api.setStatus({ tone: "ok", text: "Ready: the tile checks for ciqkit when it first shows." });
}
