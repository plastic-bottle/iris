import assert from "node:assert/strict";
import { test } from "node:test";
import { buildLineMap } from "../shared/linemap.ts";
import { firstMessage } from "../server/ai/prompt.ts";
import { parseDiagnostics } from "../server/latex/compile.ts";
import { renumberAnchors } from "../server/lean/analyze.ts";
import type { LeanStatus } from "../shared/types.ts";

test("parses Tectonic errors with line numbers and drops engine noise", () => {
  const output = [
    "note: Running TeX ...",
    "Fontconfig error: Cannot load default config file",
    "error: main.tex:4: Undefined control sequence",
    "error: main.tex:9: LaTeX Error: \\begin{itemize} on input line 7 ended by \\end{document}.",
    "",
    "See the LaTeX manual or LaTeX Companion for explanation.",
    "Type  H <return>  for immediate help",
    "note: Rerunning TeX because \"main.aux\" changed ...",
    "error: main.tex:4: Undefined control sequence",
    "error: chapters/intro:3: Undefined control sequence",
    "warning: errors were issued by the TeX engine, but were ignored; use --print and/or --keep-logs for details.",
  ].join("\n");
  const log = "LaTeX Warning: Reference `foo' on page 1 undefined on input line 12.\n";
  const diags = parseDiagnostics(output, log);
  assert.deepEqual(
    diags.map((d) => [d.severity, d.file ?? "main", d.line, d.message.split("\n")[0]]),
    [
      ["error", "main", 4, "Undefined control sequence"],
      ["error", "main", 9, "LaTeX Error: \\begin{itemize} on input line 7 ended by \\end{document}."],
      ["error", "chapters/intro.tex", 3, "Undefined control sequence"],
      ["warning", "main", 12, "Reference `foo' on page 1 undefined"],
    ],
  );
});

test("line maps follow insertions, deletions and edits", () => {
  const before = ["a", "b", "c", "d", "e"].join("\n");
  const after = ["intro", "a", "b", "C!", "d", "e"].join("\n");
  const map = buildLineMap(before, after);
  assert.deepEqual(map.map(1), { line: 2, changed: false });
  assert.deepEqual(map.map(3), { line: 4, changed: true, deleted: false });
  assert.deepEqual(map.map(5), { line: 6, changed: false });
  assert.deepEqual(map.mapRange(2, 4), { start: 3, end: 5, changed: true, deleted: false });
  assert.equal(buildLineMap(before, before).identity, true);
});

test("a range with lines inserted inside it counts as changed", () => {
  const map = buildLineMap(["a", "b", "c"].join("\n"), ["a", "b", "new", "c"].join("\n"));
  assert.deepEqual(map.mapRange(1, 3), { start: 1, end: 4, changed: true, deleted: false });
  assert.deepEqual(map.mapRange(1, 2), { start: 1, end: 2, changed: false, deleted: false });
});

test("lines deleted outright are told apart from edited ones", () => {
  // "b" and "c" deleted; "e" edited; "g", the last line, deleted.
  const map = buildLineMap(["a", "b", "c", "d", "e", "f", "g"].join("\n"), ["a", "d", "E!", "f"].join("\n"));
  assert.deepEqual(map.mapRange(2, 3), { start: 2, end: 2, changed: true, deleted: true });
  assert.equal(map.mapRange(5, 5).deleted, false, "edited, not deleted");
  assert.deepEqual(map.mapRange(7, 7), { start: 4, end: 4, changed: true, deleted: true });
  assert.equal(map.mapRange(3, 4).deleted, false, "partly deleted: d is still there");
  assert.equal(map.mapRange(4, 4).deleted, false);
  // Lines deleted right next to an edit can't be told apart from it, so they count as edited.
  assert.equal(buildLineMap(["a", "b", "c"].join("\n"), ["a", "B!"].join("\n")).mapRange(3, 3).deleted, false);
});

test("anchors are renumbered to the current document, and edited ones are flagged", () => {
  const before = ["l1", "l2", "l3", "l4", "l5"].join("\n");
  const after = ["intro", "l1", "l2", "L3 edited", "l4", "l5"].join("\n");
  const code = ["-- @tex 1-2: Lemma", "theorem a : True := trivial", "  -- @tex 3", "  -- @tex 4–5: tail", "-- @tex junk"].join("\n");
  const { code: out, anchors } = renumberAnchors(code, buildLineMap(before, after));
  assert.equal(out, ["-- @tex 2-3: Lemma", "theorem a : True := trivial", "  -- @tex 4", "  -- @tex 5-6: tail", "-- @tex junk"].join("\n"));
  assert.deepEqual(
    anchors.map((a) => [a.line, a.oldStart, a.texStart, a.texEnd, a.changed]),
    [
      [1, 1, 2, 3, false],
      [3, 3, 4, 4, true],
      [4, 4, 5, 6, false],
    ],
  );
});

test("the first message of a re-run carries the renumbered file, the diff, changed anchors and old issues", () => {
  const lean: LeanStatus = { available: true, projectPath: "/x", toolchain: "lean4:v4", mathlibRev: "abc", message: "" };
  const fresh = firstMessage({ source: "line one\nline two\nline three", lean, maxChecks: 12, continuation: null });
  assert.match(fresh, /budget: 12 runs/);
  assert.match(fresh, /<document name="main.tex" lines="3">\n1\| line one\n2\| line two\n3\| line three\n<\/document>/);
  assert.doesNotMatch(fresh, /previous_formalization/);

  const issue = {
    id: "I1",
    severity: "gap" as const,
    title: "Unjustified step",
    explanation: "Why it fails.",
    texStart: 3,
    texEnd: 3,
    source: "model" as const,
  };
  const text = firstMessage({
    source: "line one\nline two\nline three",
    lean,
    maxChecks: 12,
    continuation: {
      previous: { texSnapshot: "line one\nline three", leanCode: "-- @tex 2\ntheorem t : True := trivial", issues: [issue] },
      leanCode: "-- @tex 3\ntheorem t : True := trivial\n",
      changedAnchors: [{ line: 1, indent: 0, texStart: 3, texEnd: 3, label: "", oldStart: 2, oldEnd: 2, changed: true }],
      issues: [{ issue, changed: true }],
      keptIssues: [],
      hasAxioms: false,
      leanCheck: "Lean: 0 error(s), 0 warning(s), 0 sorry(s).\nNo errors.",
    },
  });
  assert.match(text, /\+line two/);
  assert.match(text, /<lean>\n1\| -- @tex 3\n2\| theorem t : True := trivial\n/);
  assert.match(text, /- Lean line 1: @tex 3, previously 2/);
  assert.match(text, /- I1 \[gap\] LaTeX lines 3 \(this text was edited since\): Unjustified step\n {2}Why it fails\./);
  assert.match(text, /did not use your budget\):\n<lean_output>\nLean: 0 error/);
});
