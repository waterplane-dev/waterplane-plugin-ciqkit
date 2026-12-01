import { test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const REPO = dirname(dirname(fileURLToPath(import.meta.url)));

test("each declared reading runs from the repo root and prints one number", () => {
  const { readings } = JSON.parse(readFileSync(join(REPO, ".waterplane-shared/health.json"), "utf8"));
  for (const r of readings) {
    const out = execFileSync(r.run[0], r.run.slice(1), { cwd: REPO, encoding: "utf8" }).trim();
    assert.match(out, /^\d+$/, `${r.key} printed ${JSON.stringify(out)}`);
  }
});
