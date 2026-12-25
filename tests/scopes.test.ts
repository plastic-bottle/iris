import assert from "node:assert/strict";
import { test } from "node:test";
import { lastReviewedPart, sectionChoices } from "../client/src/lib/scopes.ts";
import { flattenDocument } from "../shared/flatten.ts";
import type { FormalScope, ReviewResult } from "../shared/types.ts";

const STATS = { apiCalls: 1, leanChecks: 0, inputTokens: 0, outputTokens: 0, cacheReadTokens: 0, cacheWriteTokens: 0, costUsd: 0, durationMs: 0 };
const DOC = [
  String.raw`\documentclass{article}`,
  String.raw`\begin{document}`,
  String.raw`\section{Intro}`,
  "Hello.",
  String.raw`\section{Limits}`,
  "A limit.",
  "More.",
  String.raw`\section{Proofs}`,
  "First.",
  String.raw`\section{Proofs}`,
  "Second.",
  String.raw`\end{document}`,
];
const review = (scope: FormalScope | null): ReviewResult => ({
  kind: "review",
  id: "r",
  createdAt: 1,
  model: "m",
  texSnapshot: DOC.join("\n"),
  summary: "",
  issues: [],
  stats: STATS,
  scope,
});
/** The part the last review (of `scope`) read, after `edit` changed the document's lines. */
const again = (scope: FormalScope | null, edit: (lines: string[]) => void) => {
  const lines = [...DOC];
  edit(lines);
  const doc = flattenDocument((p) => (p === "main.tex" ? lines.join("\n") : null));
  const r = review(scope);
  return lastReviewedPart(doc, r, sectionChoices(doc, r));
};
const LIMITS = { start: 5, end: 7, label: "section “Limits”" };

test("the last reviewed section is found again after edits, by its heading", () => {
  const part = again(LIMITS, (l) => {
    l.splice(4, 0, "New paragraph.", "");
    l[7] = "A limit, edited.";
  });
  assert.equal(part?.label, "Limits");
  assert.equal(part?.start, 7);
  assert.deepEqual(part?.request, { from: { file: "main.tex", line: 7 }, to: { file: "main.tex", line: 9 }, label: "section “Limits”" });
  assert.equal(part?.review?.state, "outdated", "an edited line is out of date");
  assert.equal(again(LIMITS, () => {})?.review?.state, "reviewed");
});

test("of two sections with the same heading, the one that was reviewed", () => {
  const second = { start: 10, end: 11, label: "section “Proofs”" };
  assert.equal(again(second, (l) => l.splice(2, 0, "%", "%"))?.start, 12);
  assert.equal(again({ ...second, start: 8, end: 9 }, (l) => l.splice(2, 0, "%", "%"))?.start, 10);
});

test("a section whose heading was edited is found where it was; a deleted one is gone", () => {
  const renamed = again(LIMITS, (l) => (l[4] = String.raw`\section{Limits and continuity}`));
  assert.equal(renamed?.label, "Limits and continuity");
  assert.equal(renamed?.request.label, "section “Limits and continuity”");
  assert.equal(again(LIMITS, (l) => l.splice(4, 3)), null);
  assert.equal(again(LIMITS, (l) => l.splice(4, 1)), null, "without its heading it's no longer a section");
});

test("reviewed selected text is found again by its lines", () => {
  const sel = { start: 6, end: 7, label: "selected text (lines 6–7)" };
  const part = again(sel, (l) => l.splice(1, 0, "% a comment"));
  assert.equal(part?.label, "Selected text (lines 7–8)");
  assert.deepEqual(part?.request, { from: { file: "main.tex", line: 7 }, to: { file: "main.tex", line: 8 }, label: "selected text (lines 7–8)" });
  assert.equal(again(sel, (l) => l.splice(5, 2)), null);
});

test("nothing to find again after a review of the whole document, or none", () => {
  assert.equal(again(null, () => {}), null);
  const doc = flattenDocument((p) => (p === "main.tex" ? DOC.join("\n") : null));
  assert.equal(lastReviewedPart(doc, null, sectionChoices(doc, null)), null);
});

test("a section in an included file is asked for by its own file's lines", () => {
  const files: Record<string, string> = {
    "main.tex": [String.raw`\documentclass{article}`, String.raw`\begin{document}`, String.raw`\section{Main}`, "Text.", String.raw`\input{intro}`, String.raw`\end{document}`].join("\n"),
    "intro.tex": [String.raw`\section{Extra}`, "Body."].join("\n"),
  };
  const doc = flattenDocument((p) => files[p] ?? null);
  const extra = sectionChoices(doc, null).find((s) => s.label === "Extra");
  assert.deepEqual(extra?.request.from, { file: "intro.tex", line: 1 });
  assert.match(extra?.detail ?? "", /^intro\.tex, lines 1–2/);
});
