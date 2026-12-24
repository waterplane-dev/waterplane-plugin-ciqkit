import { test, after } from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { readFileSync, readdirSync, mkdtempSync, mkdirSync, copyFileSync, writeFileSync, appendFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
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

// The failureRules reading must count a second rule however it is written, and must not count
// comments or the one shared rule. Each case runs the script in a scratch copy of the repo's root files.
const TMP_ROOT = mkdtempSync(join(tmpdir(), "health-"));
after(() => rmSync(TMP_ROOT, { recursive: true, force: true }));
const SCRIPT = join(REPO, "tools/health/failure-rules.mjs");
function reading(extra, { args = [], append = "" } = {}) {
  const dir = mkdtempSync(join(TMP_ROOT, "d-"));
  mkdirSync(join(dir, "tools/health"), { recursive: true });
  copyFileSync(SCRIPT, join(dir, "tools/health/failure-rules.mjs"));
  for (const f of readdirSync(REPO).filter((n) => n.endsWith(".mjs"))) copyFileSync(join(REPO, f), join(dir, f));
  if (append) appendFileSync(join(dir, "ciqkit.mjs"), append);
  if (extra) writeFileSync(join(dir, "extra.mjs"), extra);
  return execFileSync("node", ["tools/health/failure-rules.mjs", ...args], { cwd: dir, encoding: "utf8" }).trim();
}

test("failureRules: the repo as it is has no second rule", () => {
  assert.equal(reading(""), "0");
});

test("failureRules: a second rule is counted however it is written", () => {
  const forms = {
    "=== double quotes": 'function a(r) { if (r.code === "TIMEOUT") return 1; }',
    "switch/case": 'function a(r) { switch (r.code) { case "ENOENT": return 1; } }',
    "destructured": 'function a(r) { const { code } = r; if (code === "EACCES") return 1; }',
    "loose ==": 'function a(r) { return r.code == "ERROR"; }',
    "optional chain, single quotes": "function a(r) { return r?.code === 'TIMEOUT'; }",
    "reversed operands": 'function a(r) { return "TIMEOUT" === r.code; }',
    "includes": 'function a(r) { return ["ENOENT", "EACCES"].includes(r.code); }',
    "through a variable": 'function a(r) { const k = r.code; return k === "ENOENT"; }',
    "operator on the next line": 'function a(r) { return r.code\n === "TIMEOUT"; }',
    "paren-less arrow": 'export const a = (r) => r.code === "TIMEOUT";\nexport const b = r => r.code === "TIMEOUT";',
    "object method": 'export const o = { m(r) { return r.code === "TIMEOUT"; } };',
  };
  for (const [name, src] of Object.entries(forms)) {
    assert.match(reading(src), /^[1-9]\d*$/, name);
    assert.match(reading(src, { args: ["--list"] }), /^extra\.mjs#/, `${name}: --list names the place`);
  }
});

test("failureRules: a second rule is counted without a quoted code, and a regex's // is not a comment", () => {
  const forms = {
    "unquoted keys (a table of words by r.code)": 'export const MSG = { ENOENT: "x", TIMEOUT: "y" };',
    "typeof code === string": 'export const f = (r) => typeof r.code === "string";',
    "typeof code !== number": 'export const f = (r) => typeof r?.code !== "number";',
    "Number.isInteger(code)": "export const f = (r) => !Number.isInteger(r.code);",
    "a regex literal with // before the code": 'export const f = (u) => /https?:\\/\\//.test(u) && u === "ENOENT";',
    "a regex literal with // in a class": 'export const f = (u) => /[//]/.test(u) && u === "TIMEOUT";',
  };
  for (const [name, src] of Object.entries(forms)) assert.match(reading(src), /^[1-9]\d*$/, name);
  // a division and a regex are told apart: a real comment after a division is still a comment
  assert.equal(reading("export const a = (x / 2) / 3; // r.code === \"TIMEOUT\"\n"), "0");
  // a key that is a property access, not a key, is not a rule
  assert.equal(reading("export const a = o.TIMEOUT;\nexport const b = { retry: 1 };\n"), "0");
});

test("failureRules: a rule written right after runFailure is its own place, not runFailure", () => {
  const out = reading("", { append: '\nexport const timedOut = r => r.code === "TIMEOUT";\n', args: ["--list"] });
  assert.equal(out, "ciqkit.mjs#timedOut");
});

test("failureRules: comments are not rules", () => {
  assert.equal(reading("", { append: '\n// was: r.code === "TIMEOUT" before\n/* r.code == "ENOENT" */\n' }), "0");
  assert.equal(reading('// r.code === "TIMEOUT"\nexport const a = 1; // r.code === "ERROR"\n'), "0");
});
