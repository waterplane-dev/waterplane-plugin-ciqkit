/**
 * Garmin simulator — a picture tile (plugin API 2.13) on waterplane's main
 * phone view showing the Connect IQ simulator's screen, read through
 * `ciqkit sim peek` (which never raises a window or launches anything).
 *
 * The three hold buttons are a person's taps ONLY: they are handled in
 * `api.on("action")` and nowhere else. They are deliberately NOT `api.handle`
 * methods, routes or hook handlers, and the manifest declares no `answers`, so
 * no agent can pause or resume the simulator through this plugin.
 *
 * Only one file is kept: `<dataDir>/frame.png`, overwritten on each read.
 *
 * @typedef {import("/Users/johannes/dev/usmc/packages/shared/dist/plugin.js").HostPluginApi} HostPluginApi
 */
import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { makeRun, parseJsonLine, peekNote, tileLines, capturedMs } from "./ciqkit.mjs";

const NOT_FOUND = "ciqkit not found — set its full path in this plugin's settings.";

/** Hold buttons → ciqkit argv (verified against `ciqkit hold --help`, `ciqkit resume --help`). */
export const HOLD_ARGV = {
  pause15: ["hold", "15m", "--reason", "paused from the phone"],
  pauseIndef: ["hold", "--indefinite", "--reason", "paused from the phone"],
  resume: ["resume"],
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

  const setFound = (ok) => api.setStatus(ok
    ? { tone: "ok", text: "Working: ciqkit found." }
    : { tone: "bad", text: NOT_FOUND });

  async function read() {
    const device = String(api.settings().device ?? "").trim();
    const peekArgs = ["sim", "peek", "--out", frameFile, ...(device ? ["--device", device] : [])];
    const [pr, sr] = await Promise.all([run(bin(), peekArgs), run(bin(), ["sim", "status", "--json"])]);
    if (pr.code === "ENOENT" || sr.code === "ENOENT") {
      setFound(false);
      return { lines: [], frame: null, note: NOT_FOUND };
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
    if (frame) return { lines, frame };
    return { lines, frame: null, note: peekNote(peek, pr) };
  }

  api.on("action", async (e) => {
    const argv = HOLD_ARGV[e.action];
    if (!argv) return { ok: false, message: "That button is not known." };
    const r = await run(bin(), argv);
    if (r.code === "ENOENT") return { ok: false, message: NOT_FOUND };
    if (r.code !== 0) {
      const why = (r.stderr || r.stdout).trim().split("\n").pop();
      return { ok: false, message: why ? `ciqkit said: ${why.slice(0, 120)}` : "ciqkit could not do that." };
    }
    return { ok: true, message: HOLD_DONE[e.action] };
  });

  api.tile({ title: "Garmin simulator", actions: Object.keys(HOLD_ARGV), read });
  api.setStatus({ tone: "ok", text: "Ready: the tile checks for ciqkit when it first shows." });
}
