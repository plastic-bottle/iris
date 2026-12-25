import assert from "node:assert/strict";
import { test } from "node:test";
import { flatLineOf, flattenDocument, primaryRange, resolveInput, sourceOf, sourceRanges } from "../shared/flatten.ts";
import { parseDiagnostics } from "../server/latex/compile.ts";

const FILES: Record<string, string> = {
  "main.tex": [
    String.raw`\documentclass{article}`,
    String.raw`\begin{document}`,
    "Intro.",
    String.raw`\input{chapters/one}`,
    String.raw`Between. % \input{ignored}`,
    String.raw`\include{chapters/two.tex}`,
    String.raw`\input{missing}`,
    String.raw`\end{document}`,
  ].join("\n"),
  "chapters/one.tex": ["One, line 1.", String.raw`\input{chapters/nested}`, "One, line 3."].join("\n"),
  "chapters/nested.tex": "Nested, line 1.",
  "chapters/two.tex": ["Two, line 1.", String.raw`\input{main}`].join("\n"),
};
const read = (p: string) => FILES[p] ?? null;

test("\\input files are expanded in place, with markers, and map back to their files", () => {
  const flat = flattenDocument(read);
  assert.deepEqual(flat.text.split("\n"), [
    String.raw`\documentclass{article}`,
    String.raw`\begin{document}`,
    "Intro.",
    String.raw`\input{chapters/one}`,
    String.raw`% ===== begin chapters/one.tex (included by \input) =====`,
    "One, line 1.",
    String.raw`\input{chapters/nested}`,
    String.raw`% ===== begin chapters/nested.tex (included by \input) =====`,
    "Nested, line 1.",
    "% ===== end chapters/nested.tex =====",
    "One, line 3.",
    "% ===== end chapters/one.tex =====",
    String.raw`Between. % \input{ignored}`,
    String.raw`\include{chapters/two.tex}`,
    String.raw`% ===== begin chapters/two.tex (included by \include) =====`,
    "Two, line 1.",
    String.raw`\input{main}`,
    String.raw`% [\input{main}: not expanded, it would include itself]`,
    "% ===== end chapters/two.tex =====",
    String.raw`\input{missing}`,
    String.raw`% [\input{missing}: not found among the project's .tex files]`,
    String.raw`\end{document}`,
  ]);
  assert.deepEqual(flat.files, ["main.tex", "chapters/one.tex", "chapters/nested.tex", "chapters/two.tex"]);

  assert.deepEqual(sourceOf(flat, 9), { file: "chapters/nested.tex", line: 1 });
  assert.deepEqual(sourceOf(flat, 11), { file: "chapters/one.tex", line: 3 });
  assert.deepEqual(sourceOf(flat, 13), { file: "main.tex", line: 5 });
  assert.deepEqual(sourceOf(flat, 5), { file: "main.tex", line: 4 }, "a marker stands for the \\input line");
  assert.equal(flatLineOf(flat, "chapters/one.tex", 3), 11);
  assert.equal(flatLineOf(flat, "main.tex", 8), 22);
  assert.equal(flatLineOf(flat, "chapters/unused.tex", 1), null);

  // A range across included files splits into per-file ranges, in document order.
  assert.deepEqual(sourceRanges(flat, 4, 13), [
    { file: "main.tex", start: 4, end: 4 },
    { file: "chapters/one.tex", start: 1, end: 2 },
    { file: "chapters/nested.tex", start: 1, end: 1 },
    { file: "chapters/one.tex", start: 2, end: 3 },
    { file: "main.tex", start: 4, end: 5 },
  ]);
  // The range to show skips a lone \input line in favour of the included text.
  assert.deepEqual(primaryRange(flat, 5, 6), { file: "chapters/one.tex", start: 1, end: 1 });
  assert.deepEqual(primaryRange(flat, 9, 9), { file: "chapters/nested.tex", start: 1, end: 1 });
});

test("a document without \\input is unchanged", () => {
  const flat = flattenDocument((p) => (p === "main.tex" ? "a\nb\nc" : null));
  assert.equal(flat.text, "a\nb\nc");
  assert.deepEqual(flat.segments, [{ start: 1, count: 3, file: "main.tex", line: 1 }]);
});

test("\\input names resolve like TeX: name.tex first", () => {
  const exists = (p: string) => ["a.tex", "b", "c.tikz"].includes(p);
  assert.equal(resolveInput("a", exists), "a.tex");
  assert.equal(resolveInput("./b", exists), "b");
  assert.equal(resolveInput("c.tikz", exists), "c.tikz");
  assert.equal(resolveInput("d", exists), null);
});

test("log warnings are attributed to the file TeX was reading", () => {
  // The shape of a real Tectonic log: files open with "(name" and close with ")".
  const log = [
    "(main.tex",
    "LaTeX2e <2022-11-01> patch level 1",
    "(size10.clo",
    "File: size10.clo 2021/10/04 v1.4n Standard LaTeX file (size option)",
    ") (amsmath.sty (amstext.sty))",
    "LaTeX Warning: Reference `a' on page 1 undefined on input line 4.",
    "",
    "(chapters/intro",
    "LaTeX Warning: Reference `b' on page 1 undefined on input line 2.",
    "",
    "(chapters/nested",
    "LaTeX Warning: Reference `c' on page 1 undefined on input line 1.",
    "",
    "))",
    "Package amsmath Warning: Foreign command on input line 6.",
    "",
    "LaTeX Warning: There were undefined references.",
    " )",
  ].join("\n");
  const known = new Set(["main.tex", "chapters/intro.tex", "chapters/nested.tex"]);
  const diags = parseDiagnostics("", log, (name) => resolveInput(name, (p) => known.has(p)));
  assert.deepEqual(
    diags.map((d) => [d.file ?? "main", d.line, d.message]),
    [
      ["main", 4, "Reference `a' on page 1 undefined"],
      ["chapters/intro.tex", 2, "Reference `b' on page 1 undefined"],
      ["chapters/nested.tex", 1, "Reference `c' on page 1 undefined"],
      ["main", 6, "Foreign command"],
      ["main", null, "There were undefined references"],
    ],
  );
});
