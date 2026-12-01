/**
 * waterplane's plugin contract (usmc's built shared package), for the tests that check this plugin
 * against it. Found at WATERPLANE_PLUGIN_CONTRACT, else at ../usmc/packages/shared/dist/plugin.js
 * next to this repo. Missing is a FAILURE, not a skip: a skipped contract test reads as green while
 * checking nothing. Set WATERPLANE_PLUGIN_CONTRACT=skip to run without it on purpose.
 */
import { dirname, join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

export const REPO = dirname(dirname(fileURLToPath(import.meta.url)));

export async function loadContract({ env = process.env, repo = REPO } = {}) {
  const want = env.WATERPLANE_PLUGIN_CONTRACT;
  if (want === "skip") return null;
  const path = want || join(repo, "..", "usmc", "packages", "shared", "dist", "plugin.js");
  try {
    return await import(pathToFileURL(path).href);
  } catch (err) {
    throw new Error(`waterplane's plugin contract is not at ${path} (${err.message}). Build usmc's shared package, set WATERPLANE_PLUGIN_CONTRACT to its dist/plugin.js, or set it to "skip" to run without the contract checks.`);
  }
}
