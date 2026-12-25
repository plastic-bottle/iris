// Which parts of the document have an up-to-date review: each review records the lines it read, and
// keeps the lines earlier reviews read that haven't changed since.
import { stripComment } from "./flatten.ts";
import { buildLineMap } from "./linemap.ts";
import type { FormalScope, ReviewedLines, ReviewResult } from "./types.ts";

/** A review's reviewed lines; a review saved before they were recorded counts the part it read. */
export function reviewedLines(review: ReviewResult): ReviewedLines[] {
  return review.reviewed ?? [{ start: review.scope?.start ?? 1, end: review.scope?.end ?? review.texSnapshot.split(/\r?\n/).length, at: review.createdAt }];
}

/**
 * For each line of `text` (1-based; index 0 unused): when it was last reviewed, if it hasn't changed
 * since, or 0 (new, edited, or never reviewed). Reviewed lines follow the edits made since the review.
 */
export function reviewTimes(review: ReviewResult | null, text: string): number[] {
  const times = new Array<number>(text.split(/\r?\n/).length + 1).fill(0);
  if (!review) return times;
  const map = buildLineMap(review.texSnapshot, text);
  for (const r of reviewedLines(review)) {
    for (let l = r.start; l <= r.end; l++) {
      const m = map.map(l);
      if (!m.changed) times[m.line] = Math.max(times[m.line], r.at);
    }
  }
  return times;
}

/** Runs of consecutive lines with the same time, without the unreviewed ones. */
function toRanges(times: number[]): ReviewedLines[] {
  const out: ReviewedLines[] = [];
  for (let l = 1; l < times.length; l++) {
    if (!times[l]) continue;
    const last = out[out.length - 1];
    if (last && last.end === l - 1 && last.at === times[l]) last.end = l;
    else out.push({ start: l, end: l, at: times[l] });
  }
  return out;
}

/** The lines reviewed once a review of `scope` (or the whole document) of `source` finishes `at` then. */
export function reviewedAfter(previous: ReviewResult | null, source: string, scope: FormalScope | null, at: number): ReviewedLines[] {
  const times = reviewTimes(previous, source);
  for (let l = scope?.start ?? 1; l <= (scope?.end ?? times.length - 1); l++) times[l] = at;
  return toRanges(times);
}

export type ReviewState = "reviewed" | "outdated" | "none";

export interface ReviewStatus {
  /** "reviewed": all of it was reviewed and hasn't changed since. "outdated": only some of it. */
  state: ReviewState;
  /** Lines with content (not blank or only a comment): how many, and how many are reviewed and unchanged. */
  lines: number;
  upToDate: number;
  /** When the oldest of its up-to-date lines was reviewed. */
  at: number | null;
}

/** How much of lines `start`–`end` of `lines` (the document now) is reviewed, given `reviewTimes` of it. */
export function reviewStatus(times: number[], lines: string[], start: number, end: number): ReviewStatus {
  let count = 0;
  let upToDate = 0;
  let at: number | null = null;
  for (let l = start; l <= end && l <= lines.length; l++) {
    if (!stripComment(lines[l - 1]).trim()) continue;
    count++;
    if (!times[l]) continue;
    upToDate++;
    at = at === null ? times[l] : Math.min(at, times[l]);
  }
  const state: ReviewState = count > 0 && upToDate === count ? "reviewed" : upToDate > 0 ? "outdated" : "none";
  return { state, lines: count, upToDate, at };
}
