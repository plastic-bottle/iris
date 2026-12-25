import assert from "node:assert/strict";
import { test } from "node:test";
import { reviewedAfter, reviewStatus, reviewTimes } from "../shared/reviewCoverage.ts";
import type { ReviewResult } from "../shared/types.ts";

const STATS = { apiCalls: 1, leanChecks: 0, inputTokens: 0, outputTokens: 0, cacheReadTokens: 0, cacheWriteTokens: 0, costUsd: 0, durationMs: 0 };
const review = (texSnapshot: string, extra: Partial<ReviewResult> = {}): ReviewResult => ({
  kind: "review",
  id: "r",
  createdAt: 100,
  model: "m",
  texSnapshot,
  summary: "",
  issues: [],
  stats: STATS,
  ...extra,
});
const ranges = (r: Array<{ start: number; end: number; at: number }>) => r.map((x) => [x.start, x.end, x.at]);

const DOC = ["\\section{One}", "First claim.", "", "\\section{Two}", "Second claim.", "% a comment", "More."].join("\n");

test("a review covers the part it read, and keeps earlier reviewed lines that haven't changed", () => {
  // The first review, of section One.
  const first = review(DOC, { reviewed: reviewedAfter(null, DOC, { start: 1, end: 3, label: "One" }, 100) });
  assert.deepEqual(ranges(first.reviewed!), [[1, 3, 100]]);

  // A line added at the top and "First claim." edited; then section Two is reviewed.
  const edited = ["% draft", "\\section{One}", "First claim, fixed.", "", "\\section{Two}", "Second claim.", "% a comment", "More."].join("\n");
  const second = reviewedAfter(first, edited, { start: 5, end: 8, label: "Two" }, 200);
  assert.deepEqual(ranges(second), [
    [2, 2, 100], // the heading, moved down a line
    [4, 4, 100], // the blank line
    [5, 8, 200],
  ]);

  // A review of the whole document covers everything, now.
  assert.deepEqual(ranges(reviewedAfter(first, edited, null, 300)), [[1, 8, 300]]);
});

test("a review saved before reviewed lines were recorded counts the part it read", () => {
  assert.deepEqual(ranges(reviewedAfter(review(DOC), DOC, { start: 4, end: 7, label: "Two" }, 200)), [
    [1, 3, 100],
    [4, 7, 200],
  ]);
  const partOnly = review(DOC, { scope: { start: 4, end: 7, label: "Two" } });
  assert.deepEqual(ranges(reviewedAfter(partOnly, DOC, { start: 1, end: 1, label: "x" }, 200)), [
    [1, 1, 200],
    [4, 7, 100],
  ]);
});

test("a section is up to date when all its lines with content were reviewed and haven't changed", () => {
  const r = review(DOC, { reviewed: [{ start: 1, end: 3, at: 100 }, { start: 4, end: 5, at: 200 }, { start: 7, end: 7, at: 200 }] });
  const lines = DOC.split("\n");
  const times = reviewTimes(r, DOC);
  // Section One; section Two (line 6 is only a comment, so it doesn't matter); the whole document.
  assert.deepEqual(reviewStatus(times, lines, 1, 3), { state: "reviewed", lines: 2, upToDate: 2, at: 100 });
  assert.deepEqual(reviewStatus(times, lines, 4, 7), { state: "reviewed", lines: 3, upToDate: 3, at: 200 });
  assert.equal(reviewStatus(times, lines, 1, 7).at, 100);

  // Edited since: "Second claim." changed, and a new line in section One.
  const edited = ["\\section{One}", "First claim.", "A new line.", "", "\\section{Two}", "Second claim, edited.", "% a comment", "More."].join("\n");
  const now = reviewTimes(r, edited);
  const e = edited.split("\n");
  assert.deepEqual(reviewStatus(now, e, 1, 4), { state: "outdated", lines: 3, upToDate: 2, at: 100 });
  assert.equal(reviewStatus(now, e, 5, 8).state, "outdated");
  assert.equal(reviewStatus(now, e, 3, 3).state, "none");
  assert.equal(reviewStatus(reviewTimes(null, edited), e, 1, 8).state, "none");
});
