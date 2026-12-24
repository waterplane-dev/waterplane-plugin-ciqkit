/**
 * Garmin simulator — a picture tile (plugin API 2.13) on waterplane's main
 * phone view showing the Connect IQ simulator's screen, read through
 * `ciqkit sim peek` (which never raises a window or launches anything).
 *
 * The buttons — the desktop control panel's (`ciqkit panel`): pause 5 / 15 /
 * 60 min, a custom time or until resumed, +5 min, resume, stop — and two
 * closes (`ciqkit sim quit`, `sim quit --force`) — are a person's taps
 * ONLY: they are handled in `api.on("action")` and nowhere else. They are
 * deliberately NOT `api.handle` methods, routes or hook handlers, and the
 * manifest declares no `answers`, so no agent can pause, resume or close the
 * simulator through this plugin. Stop and the closes ask for two taps (`confirm`, API 2.15).
 *
 * A reading names the running job's submitter (`client_pid`) as `users` (2.15),
 * so waterplane can say which session holds the simulator.
 *
 * One file is kept: `<dataDir>/frame.png`, overwritten on each read. The tile's `history()` (2.18,
 * `ciqkit sim peek-history`, ciqkit cf0744c) writes its frames into a `<dataDir>/hist-*` folder that exists
 * only for the length of one call (removed in a finally; leftovers of a crashed call are swept at activate).
 *
 * @typedef {import("../usmc/packages/shared/dist/plugin.js").HostPluginApi} HostPluginApi
 */
import { readFile, mkdtemp, rm, readdir, realpath, stat } from "node:fs/promises";
import { join, sep } from "node:path";
import { makeRun, parseJsonLine, peekAbout, peekNote, tileLines, capturedMs, historyFrames, HISTORY_MAX, jobUsers, parallelBrief, quitAnswer, holdAnswer, runFailure, queueTrouble, customPauseArgv, CUSTOM_PAUSE_BAD, QUIT_TIMEOUT_MS, PHONE_REASON, deviceSetting, DEVICE_BAD, MAX_FRAME_BYTES } from "./ciqkit.mjs";

/**
 * Every button, in one place: the ciqkit argv it runs, its timeout, and how its answer reads. The
 * tile's actions are these keys, and the manifest's `actions` must name the same (load.test.mjs).
 * Holds: verified against `ciqkit hold --help`, `ciqkit resume --help`. Closes: `ciqkit sim quit
 * [--force]` (ciqkit 945c27f), which never starts a broker or the simulator.
 */
export const ACTIONS = {
  pause5: { argv: ["hold", "5m", "--reason", PHONE_REASON], answer: (r) => holdAnswer(r, "Paused for 5 minutes.") },
  pause15: { argv: ["hold", "15m", "--reason", PHONE_REASON], answer: (r) => holdAnswer(r, "Paused for 15 minutes.") },
  pause60: { argv: ["hold", "1h", "--reason", PHONE_REASON], answer: (r) => holdAnswer(r, "Paused for an hour.") },
  pauseIndef: { argv: ["hold", "--indefinite", "--reason", PHONE_REASON], answer: (r) => holdAnswer(r, "Paused until you resume.") },
  // The one button whose argv comes from a setting: the plugin API has no text input on a tap.
  pauseCustom: { argvFor: (settings) => customPauseArgv(settings.customPause), invalid: CUSTOM_PAUSE_BAD,
    answer: (r) => holdAnswer(r, "Paused for the custom time.") },
  extend5: { argv: ["hold", "--extend", "5m"], answer: (r) => holdAnswer(r, "Added 5 minutes.") },
  resume: { argv: ["resume"], answer: (r) => holdAnswer(r, "Resumed.") },
  stop: { argv: ["hold", "--stop", "--reason", "stopped from the phone"], answer: (r) => holdAnswer(r, "Stopped: jobs cancelled, the simulator stays off until you resume.") },
  close: { argv: ["sim", "quit"], timeoutMs: QUIT_TIMEOUT_MS, answer: (r) => quitAnswer(r) },
  forceClose: { argv: ["sim", "quit", "--force"], timeoutMs: QUIT_TIMEOUT_MS, answer: (r) => quitAnswer(r, { force: true }) },
};

/** How long a ciqkit path that refused `--watch` is not asked again: ciqkit is often upgraded in place. */
export const WATCH_RETRY_MS = 30 * 60_000;

/** The `ciqkit sim peek-history` argv: the one place it is built. `crop` is "watch" or "display". */
export function historyArgv(sinceMs, outDir, device, crop = "watch") {
  return ["sim", "peek-history", "--since", String(Math.max(0, Number(sinceMs) || 0) / 1000), "--out-dir", outDir,
    "--crop", crop, "--max", String(HISTORY_MAX), ...(device ? ["--device", device] : [])];
}

/** The history call's timeout: inside the 10 s the core gives `history()`. */
export const HISTORY_TIMEOUT_MS = 8000;

/** The `ciqkit sim status` argv, the queue read beside each peek. */
export const STATUS_ARGV = ["sim", "status", "--json"];

/**
 * A picture file's bytes, or null: only a regular file of at most MAX_FRAME_BYTES, and with `inside`,
 * only one whose real path (symlinks resolved) lies in that folder. The bytes go to the phone, so a
 * file name in ciqkit's answer can never make the plugin send some other file of the desktop.
 */
export async function readPicture(file, inside) {
  try {
    const real = await realpath(file);
    if (inside && !real.startsWith((await realpath(inside)) + sep)) return null;
    const st = await stat(real);
    if (!st.isFile() || st.size === 0 || st.size > MAX_FRAME_BYTES) return null;
    const bytes = new Uint8Array(await readFile(real));
    return bytes.length ? bytes : null;
  } catch { return null; }
}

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

  // The status line's one owner: every run, a read's or a tap's, says whether ciqkit was there to run,
  // with the parallel work the last read saw (`parallel`), so the line does not flip on every run.
  let parallel = "";
  const sayFound = () => api.setStatus({ tone: "ok", text: `Working: ciqkit found.${parallel && ` ${parallel}`}` });
  function sayParallel(brief) {
    if (brief === parallel) return;
    parallel = brief;
    sayFound();
  }
  async function call(b, argv, runOpts) {
    const r = await (runOpts ? run(b, argv, runOpts) : run(b, argv));
    const failed = runFailure(r);
    if (failed && !failed.found) { parallel = ""; api.setStatus({ tone: "bad", text: failed.message }); }
    else sayFound();
    return r;
  }

  // `--watch` (ciqkit b3d4e37): the whole watch head, bezel and buttons, not only its display. A ciqkit
  // from before it refuses the flag as a usage error (exit 2): then the plain peek, and that ciqkit path
  // is not asked again for WATCH_RETRY_MS, or until the setting names another one (an upgrade in place
  // keeps the path). Remembered only when the plain peek is NOT refused too: then --watch was the
  // difference, and not some other argument (a device like "-x").
  let refusedWatch = null;
  async function peekRun(device) {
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

  // `history()` (2.18): `sim peek-history` into a folder that lives for one call. Exit 2 is either
  // `--crop watch` refused (then display) or a ciqkit without the subcommand (then []): that path is not
  // asked again for WATCH_RETRY_MS, or until the setting changes — same rule as `--watch`.
  let noHistory = null, cropRefused = null;
  const remembered = (m, b) => m?.bin === b && now() - m.at < WATCH_RETRY_MS;
  async function history(since) {
    const b = bin();
    const device = deviceSetting(api.settings().device);
    if (device === null || remembered(noHistory, b)) return [];
    let dir;
    try {
      await swept;
      dir = await mkdtemp(join(api.dataDir, "hist-"));
      let crop = remembered(cropRefused, b) ? "display" : "watch";
      let r = await call(b, historyArgv(since, dir, device, crop), { timeoutMs: HISTORY_TIMEOUT_MS });
      if (r.code === 2 && crop === "watch") {
        crop = "display";
        r = await call(b, historyArgv(since, dir, device, crop), { timeoutMs: HISTORY_TIMEOUT_MS });
        if (r.code !== 2) cropRefused = { bin: b, at: now() };
      }
      if (r.code === 2) { noHistory = { bin: b, at: now() }; return []; }
      if (r.code !== 0) return [];
      const frames = [];
      for (const f of historyFrames(parseJsonLine(r.stdout))) {
        // Only files in this call's folder; one that is gone, too big or elsewhere is skipped.
        const bytes = await readPicture(f.file, dir);
        if (bytes) frames.push({ mime: "image/png", bytes, capturedAt: f.capturedAt, ...(f.label ? { label: f.label } : {}), ...(f.about ? { about: f.about } : {}) });
      }
      return frames;
    } catch {
      return [];
    } finally {
      if (dir) await rm(dir, { recursive: true, force: true }).catch(() => {});
    }
  }

  // A crashed call's leftovers (a killed host mid-history()): nothing else writes `hist-*` here. history()
  // waits for it: a live folder swept away reads as exit 2, "no peek-history", for WATCH_RETRY_MS.
  const swept = readdir(api.dataDir).then((names) => Promise.all(names.filter((n) => n.startsWith("hist-"))
    .map((n) => rm(join(api.dataDir, n), { recursive: true, force: true })))).catch(() => {});

  // Reads that overlap share one run: they would otherwise both write frame.png, and one could read
  // the other's half-written picture.
  let reading = null;
  function read() {
    reading ??= readOnce().finally(() => { reading = null; });
    return reading;
  }

  async function readOnce() {
    const device = deviceSetting(api.settings().device);
    if (device === null) return { lines: [], frame: null, note: DEVICE_BAD };
    const [pr, sr] = await Promise.all([peekRun(device), call(bin(), STATUS_ARGV)]);
    const missing = [pr, sr].map((r) => runFailure(r)).find((f) => f && !f.found);
    if (missing) return { lines: [], frame: null, note: missing.message };
    const peek = parseJsonLine(pr.stdout);
    const status = sr.code === 0 ? parseJsonLine(sr.stdout) : null;
    let frame = null;
    if (pr.code === 0 && peek?.ok !== false) {
      const bytes = await readPicture(frameFile);
      if (bytes) frame = { mime: "image/png", bytes, ...(capturedMs(peek?.captured_at) ? { capturedAt: capturedMs(peek.captured_at) } : {}) };
    }
    const lines = tileLines({ peek, status, queueNote: queueTrouble(sr), framed: !!frame });
    const users = jobUsers({ peek, status });
    sayParallel(parallelBrief(status));
    const extra = users.length ? { users } : {};
    const about = peekAbout({ peek, status });
    if (frame) return { lines, frame, ...extra, ...(about ? { about } : {}) };
    return { lines, frame: null, note: peekNote(peek, pr), ...extra };
  }

  // A second tap of a button whose run is still going (a close waits up to 80 s) gets the first
  // tap's answer instead of starting a second ciqkit.
  const tapping = new Map();
  async function tap(a) {
    const argv = a.argvFor ? a.argvFor(api.settings()) : a.argv;
    if (!argv) return { ok: false, message: a.invalid };
    return a.answer(await call(bin(), argv, a.timeoutMs ? { timeoutMs: a.timeoutMs } : undefined));
  }
  api.on("action", (e) => {
    const a = Object.hasOwn(ACTIONS, e.action) ? ACTIONS[e.action] : null;
    if (!a) return Promise.resolve({ ok: false, message: "That button is not known." });
    if (!tapping.has(e.action)) tapping.set(e.action, tap(a).finally(() => tapping.delete(e.action)));
    return tapping.get(e.action);
  });

  api.tile({ title: "Garmin simulator", actions: Object.keys(ACTIONS), read, history });
  api.setStatus({ tone: "ok", text: "Ready: the tile checks for ciqkit when it first shows." });
}
