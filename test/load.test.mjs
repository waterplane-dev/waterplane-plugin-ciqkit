import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const REPO = dirname(dirname(fileURLToPath(import.meta.url)));
const CONTRACT = "/Users/johannes/dev/usmc/packages/shared/dist/plugin.js";
const manifest = JSON.parse(readFileSync(join(REPO, "waterplane-plugin.json"), "utf8"));

test("waterplane-plugin.json validates against the real plugin contract", async (t) => {
  let mod;
  try { mod = await import(pathToFileURL(CONTRACT).href); } catch (err) { t.skip(`usmc's built shared package is not available: ${err.message}`); return; }
  assert.deepEqual(mod.manifestProblems(manifest), []);
  assert.equal(mod.pluginApiProblem(manifest.apiVersion), null);
});

test("the manifest declares three global actions and no answers", () => {
  assert.deepEqual(manifest.actions.map((a) => [a.id, a.scope]), [["pause15", "global"], ["pauseIndef", "global"], ["resume", "global"]]);
  assert.equal(manifest.answers, undefined);
});

test("activate() registers a tile with the three actions, an action handler, and nothing an agent can call", async () => {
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
  assert.deepEqual(calls.tile[0].actions, ["pause15", "pauseIndef", "resume"]);
  assert.deepEqual(calls.on.map((x) => x[0]), ["action"]);
  assert.deepEqual(calls.other, []);
});
