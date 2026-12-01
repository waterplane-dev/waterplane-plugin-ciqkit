// Places that decide, each on its own, what a ciqkit run that never reached an exit means
// (not found, not runnable, timed out, could not start): the functions outside the one shared
// rule (`runFailure` in ciqkit.mjs) that compare a run's `code` to one of those four. Each such
// place is a second policy that can drift from the first: a timeout worded differently, a missing
// program that leaves the status line saying "found". `makeRun`, which PRODUCES the codes from
// Node's error (`err.code`), is not counted. Prints the count; `--list` names them.
import { readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";

const ROOT = join(import.meta.dirname, "..", "..");
const RULE = "runFailure";
const UNFINISHED = /\b(?!err\b)[\w$]+\??\.code\s*[!=]==\s*"(ENOENT|EACCES|TIMEOUT|ERROR)"/;
const OWNER = /(?:function\s+([\w$]+)\s*\(|(?:const|let)\s+([\w$]+)\s*=\s*(?:async\s*)?\(|api\.on\(\s*"([\w$]+)")/;

const hits = new Set();
for (const f of readdirSync(ROOT).filter((n) => n.endsWith(".mjs"))) {
  const lines = readFileSync(join(ROOT, f), "utf8").split("\n");
  lines.forEach((l, i) => {
    if (!UNFINISHED.test(l)) return;
    let owner = "(top level)";
    for (let j = i; j >= 0; j--) {
      const m = OWNER.exec(lines[j]);
      if (m) { owner = m[1] ?? m[2] ?? `api.on("${m[3]}")`; break; }
    }
    if (owner !== RULE) hits.add(`${f}#${owner}`);
  });
}
console.log(process.argv.includes("--list") ? [...hits].join("\n") : hits.size);
