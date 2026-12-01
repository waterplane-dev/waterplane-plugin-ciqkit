// Places that decide, each on its own, what a ciqkit run that never reached an exit means
// (not found, not runnable, timed out, could not start): the top-level functions outside the one
// shared rule (`runFailure` in ciqkit.mjs) that name one of those four codes. Each such place is a
// second policy that can drift from the first: a timeout worded differently, a missing program that
// leaves the status line saying "found". `makeRun`, which PRODUCES the codes from Node's error, is
// not counted.
//
// It looks for the code as a string literal in any quote or as an unquoted property key (a table of
// words indexed by `r.code`), and for a type test on a code (`typeof x.code === "string"`,
// `Number.isInteger(x.code)`), not for one way of comparing it, so `===`, `==`, `switch`/`case`,
// `includes`, a reversed operand, a destructured `code` and a split line are all caught. Comments are
// blanked first (a `//` inside a regex literal is not a comment). A place is the nearest top-level (column 0) declaration
// above the literal, so a rule written right after `runFailure` is not mistaken for it; two rules
// inside one top-level function count once. Prints the count; `--list` names them.
import { readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";

const ROOT = join(import.meta.dirname, "..", "..");
const EXEMPT = new Set(["runFailure", "makeRun"]);
const CODE = new RegExp([
  String.raw`(["'\x60])(?:ENOENT|EACCES|TIMEOUT|ERROR)\1`,                  // the code as a string
  String.raw`(?<![\w$.])(?:ENOENT|EACCES|TIMEOUT)\s*:`,                      // ... or as an unquoted key
  String.raw`typeof\s+(?:[\w$]+\??\.)*code\s*[!=]==?\s*(["'])(?:string|number)\2`, // typeof x.code === "string"
  String.raw`isInteger\(\s*(?:[\w$]+\??\.)*code\b`,                         // Number.isInteger(x.code)
].join("|"));
// what may stand right before a regex literal (after these, a `/` starts a regex, not a division)
const BEFORE_REGEX = /(?:^|[(,=:[!&|?{};+\-*%<>~^]|\b(?:return|typeof|case|in|of|void|delete|throw|new|else|do))\s*$/;
const DECL = /^(?:export\s+)?(?:default\s+)?(?:async\s+)?(?:function\s*\*?|const|let|var|class)\s+([\w$]+)/;

/** The source with every comment replaced by spaces (newlines kept, strings left alone). */
export function blankComments(src) {
  let out = "";
  for (let i = 0; i < src.length;) {
    const c = src[i], n = src[i + 1];
    if (c === "/" && n === "/") {
      while (i < src.length && src[i] !== "\n") { out += " "; i++; }
    } else if (c === "/" && n === "*") {
      const end = src.indexOf("*/", i + 2);
      const stop = end < 0 ? src.length : end + 2;
      out += src.slice(i, stop).replace(/[^\n]/g, " ");
      i = stop;
    } else if (c === "/" && BEFORE_REGEX.test(out)) {
      let j = i + 1, cls = false;
      while (j < src.length && src[j] !== "\n" && (cls || src[j] !== "/")) {
        if (src[j] === "\\") j++;
        else if (src[j] === "[") cls = true;
        else if (src[j] === "]") cls = false;
        j++;
      }
      out += src.slice(i, j + 1);
      i = j + 1;
    } else if (c === '"' || c === "'" || c === "`") {
      let j = i + 1;
      while (j < src.length && src[j] !== c && !(c !== "`" && src[j] === "\n")) j += src[j] === "\\" ? 2 : 1;
      out += src.slice(i, j + 1);
      i = j + 1;
    } else { out += c; i++; }
  }
  return out;
}

const hits = new Set();
for (const f of readdirSync(ROOT).filter((n) => /\.(?:mjs|cjs|js)$/.test(n))) {
  const lines = blankComments(readFileSync(join(ROOT, f), "utf8")).split("\n");
  let owner = "(top level)";
  lines.forEach((l) => {
    const d = DECL.exec(l);
    if (d) owner = d[1];
    if (CODE.test(l) && !EXEMPT.has(owner)) hits.add(`${f}#${owner}`);
  });
}
console.log(process.argv.includes("--list") ? [...hits].join("\n") : hits.size);
