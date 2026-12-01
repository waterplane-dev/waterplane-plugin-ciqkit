import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { loadContract } from "./contract.mjs";

const REPO = dirname(dirname(fileURLToPath(import.meta.url)));
const manifest = JSON.parse(readFileSync(join(REPO, "waterplane-plugin.json"), "utf8"));

test("waterplane-plugin.json validates against the real plugin contract", async (t) => {
  let mod;
  mod = await loadContract();
  if (!mod) { t.skip("WATERPLANE_PLUGIN_CONTRACT=skip"); return; }
  assert.deepEqual(mod.manifestProblems(manifest), []);
  assert.equal(mod.pluginApiProblem(manifest.apiVersion), null);
});

test("apiVersion stays 2.13 so the plugin still loads on a 2.13 or 2.14 host (2.15 adds users and the two-tap confirm)", () => {
  // The loader refuses a newer minor than the host's; `users` and an action's `confirm` are optional, and an older host ignores them.
  assert.equal(manifest.apiVersion, "2.13");
});

test("the manifest declares five global actions, the two closes with a two-tap confirm, and no answers", () => {
  assert.deepEqual(manifest.actions.map((a) => [a.id, a.scope]),
    [["pause15", "global"], ["pauseIndef", "global"], ["resume", "global"], ["close", "global"], ["forceClose", "global"]]);
  const by = Object.fromEntries(manifest.actions.map((a) => [a.id, a]));
  assert.equal(by.close.label, "Close the simulator");
  assert.equal(by.close.confirm, "Close the Garmin simulator? A running job is refused unless you tap Force close.");
  assert.equal(by.forceClose.label, "Force close");
  assert.equal(by.forceClose.confirm, "Cancel every queued job and close the simulator?");
  assert.equal(by.resume.confirm, undefined, "pause and resume stay one tap");
  assert.equal(manifest.answers, undefined);
});

test("the manifest's actions and the host's ACTIONS table name the same buttons, in the same order", async () => {
  const { ACTIONS } = await import(pathToFileURL(join(REPO, "host.mjs")).href);
  assert.deepEqual(manifest.actions.map((a) => a.id), Object.keys(ACTIONS));
});

test("activate() registers a tile with the five actions, an action handler, and nothing an agent can call", async () => {
  const { activate } = await import(pathToFileURL(join(REPO, "host.mjs")).href);
  const calls = { tile: [], on: [], other: [] };
  const api = new Proxy({
    dataDir: "/nonexistent", settings: () => ({}), setStatus: () => {},
    tile: (d) => { calls.tile.push(d); return () => {}; },
    on: (ev, fn) => { calls.on.push([ev, fn]); return () => {}; },
  }, { get: (t, k) => k in t ? t[k] : (...a) => { calls.other.push(String(k)); return () => {}; } });
  activate(api);
  assert.equal(calls.tile.length, 1);
  assert.equal(calls.tile[0].title, "Garmin simulator");
  assert.deepEqual(calls.tile[0].actions, ["pause15", "pauseIndef", "resume", "close", "forceClose"]);
  assert.deepEqual(calls.on.map((x) => x[0]), ["action"]);
  assert.deepEqual(calls.other, []);
});

test("a tile read answers inside the host's budget for it (PLUGIN_TILE_TIMEOUT_MS), so the words are ours", async (t) => {
  let mod;
  mod = await loadContract();
  if (!mod) { t.skip("WATERPLANE_PLUGIN_CONTRACT=skip"); return; }
  const { TIMEOUT_MS } = await import(pathToFileURL(join(REPO, "ciqkit.mjs")).href);
  // read() runs peek and status side by side; a peek refused for --watch is re-run plain, but that refusal is a usage error, answered at once.
  assert.ok(TIMEOUT_MS < mod.PLUGIN_TILE_TIMEOUT_MS, `${TIMEOUT_MS} ms per ciqkit call vs the host's ${mod.PLUGIN_TILE_TIMEOUT_MS} ms`);
});

test("a missing contract fails the run instead of skipping; skipping is said on purpose", async () => {
  await assert.rejects(loadContract({ env: { WATERPLANE_PLUGIN_CONTRACT: "/nonexistent/plugin.js" } }), /not at \/nonexistent\/plugin\.js/);
  await assert.rejects(loadContract({ env: {}, repo: "/nonexistent/repo" }), /not at \/nonexistent\/usmc\/packages\/shared\/dist\/plugin\.js/);
  assert.equal(await loadContract({ env: { WATERPLANE_PLUGIN_CONTRACT: "skip" } }), null);
});
