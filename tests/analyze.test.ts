import assert from "node:assert/strict";
import { test } from "node:test";
import { autoIssues, codeOnlyLines, computeSegments, findSorries, parseAnchors, sorryIssueIds } from "../server/lean/analyze.ts";
import type { LeanDiagnostic } from "../shared/types.ts";

const CODE = `import Mathlib

/- A block comment mentioning sorry, which must be ignored. -/

-- @tex 5-6: Lemma 1
theorem lem (n : ℕ) : n + 0 = n := by
  -- @tex 8
  have h : n = n := rfl
  -- @tex 9–10: the gap
  simp -- a comment that says sorry

-- @tex 14
theorem bad (n : ℕ) : n = n + 1 := by
  sorry -- @issue I1

-- @tex 20
theorem untagged : True := by
  sorry

theorem broken : 1 = 2 := by
  -- @tex 30
  norm_num
`;

const diag = (severity: LeanDiagnostic["severity"], line: number, message: string): LeanDiagnostic => ({
  severity,
  line,
  col: 0,
  endLine: line,
  endCol: 1,
  message,
});

test("parses @tex anchors, including en-dash ranges and labels", () => {
  const anchors = parseAnchors(CODE);
  assert.deepEqual(
    anchors.map((a) => [a.line, a.texStart, a.texEnd, a.label, a.indent]),
    [
      [5, 5, 6, "Lemma 1", 0],
      [7, 8, 8, "", 2],
      [9, 9, 10, "the gap", 2],
      [12, 14, 14, "", 0],
      [16, 20, 20, "", 0],
      [21, 30, 30, "", 2],
    ],
  );
});

test("finds sorries in code only, and their issue tags", () => {
  assert.deepEqual(findSorries(CODE), [14, 18]);
  assert.deepEqual(sorryIssueIds(CODE), [
    { line: 14, issueId: "I1" },
    { line: 18, issueId: null },
  ]);
  // `--` inside a string doesn't start a comment; the string itself is blanked out.
  assert.equal(codeOnlyLines(`x := "-- s" ++ y -- comment`)[0].trimEnd(), "x :=        ++ y");
});

test("segments cover the anchored code and get a status from Lean's diagnostics", () => {
  const diagnostics = [
    diag("warning", 6, "declaration uses `sorry`"),
    diag("warning", 13, "declaration uses `sorry`"),
    diag("warning", 17, "declaration uses `sorry`"),
    diag("error", 22, "unsolved goals"),
  ];
  const segs = computeSegments(CODE, diagnostics, true);
  const byLabel = Object.fromEntries(segs.map((s) => [s.label, s]));
  assert.equal(byLabel["Lemma 1"].leanStart, 6);
  assert.equal(byLabel["Lemma 1"].leanEnd, 6, "stops at the next anchor");
  assert.equal(byLabel["Lemma 1"].status, "incomplete", "the declaration depends on a sorry");
  assert.equal(byLabel["have h"].status, "verified");
  assert.equal(byLabel["the gap"].leanEnd, 10);
  assert.equal(byLabel["the gap"].status, "verified", "a sorry in a comment doesn't count");
  assert.equal(byLabel["theorem bad"].leanEnd, 14, "a top-level segment includes its indented proof");
  assert.equal(byLabel["theorem bad"].status, "sorry");
  assert.equal(byLabel["theorem untagged"].leanEnd, 18, "and ends at the next top-level command");
  assert.equal(segs.find((s) => s.texStart === 30)!.leanStart, 22);
  assert.equal(segs.find((s) => s.texStart === 30)!.status, "error");
  assert.ok(computeSegments(CODE, [], false).every((s) => s.status === "unchecked"));
});

test("auto issues report Lean errors and untagged sorries, mapped to LaTeX lines", () => {
  const issues = autoIssues(CODE, [diag("error", 22, "unsolved goals\n⊢ False")], new Set(["I1"]));
  assert.equal(issues.length, 2);
  const [err, sorry] = issues;
  assert.equal(err.source, "lean");
  assert.equal(err.texStart, 30);
  assert.match(err.explanation, /unsolved goals/);
  assert.equal(sorry.leanLine, 18);
  assert.equal(sorry.texStart, 20);
});
