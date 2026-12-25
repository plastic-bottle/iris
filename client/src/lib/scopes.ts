// The parts of the document a run can be limited to: its sections, and the part the last review read.
import { MAIN_FILE, sourceRanges, type FlatDocument } from "../../../shared/flatten.ts";
import { buildLineMap } from "../../../shared/linemap.ts";
import { reviewStatus, reviewTimes, type ReviewStatus } from "../../../shared/reviewCoverage.ts";
import type { ReviewResult, ScopeRequest } from "../../../shared/types.ts";
import { lineLabel } from "../components/labels.ts";
import { findSections } from "./sections.ts";

/** A part of the document that can be formalized or reviewed on its own. */
export interface ScopeChoice {
  label: string;
  /** Where it is: "lines 12–40", "intro.tex, lines 1–30". */
  detail: string;
  /** Heading level, for indenting sections (0 = part ... 4 = subsubsection). */
  level?: number;
  /** Its lines in the combined document as now edited. */
  start: number;
  end: number;
  request: ScopeRequest;
  /** How up to date the last reviews of it are, when there are reviews. */
  review?: ReviewStatus;
}

/** "lines 4–6" in main.tex, or "intro.tex, lines 4–6". */
export const fileLines = (file: string, a: number, b: number) => (file === MAIN_FILE ? lineLabel(a, b) : `${file.split("/").pop()}, ${lineLabel(a, b)}`);

/** Where lines `start`–`end` of `doc` are in its files, or null if they're only \input lines. */
function locate(doc: FlatDocument, start: number, end: number): { detail: string; from: ScopeRequest["from"]; to: ScopeRequest["to"] } | null {
  const ranges = sourceRanges(doc, start, end).filter((r) => !r.viaInclude);
  const first = ranges[0];
  const last = ranges[ranges.length - 1];
  if (!first || !last) return null;
  // "lines 10–24", or "lines 10–14 + intro.tex" when it includes other files.
  const inFirst = ranges.filter((r) => r.file === first.file);
  const others = [...new Set(ranges.map((r) => r.file).filter((f) => f !== first.file))];
  const span = fileLines(first.file, first.start, inFirst[inFirst.length - 1].end);
  return {
    detail: others.length ? `${span} + ${others.map((f) => f.split("/").pop()).join(", ")}` : span,
    from: { file: first.file, line: first.start },
    to: { file: last.file, line: last.end },
  };
}

/** The sections of `doc` (a combined document) as parts to work on; with `review`, how up to date their reviews are. */
export function sectionChoices(doc: FlatDocument, review: ReviewResult | null): ScopeChoice[] {
  const times = review && reviewTimes(review, doc.text);
  const lines = doc.text.split(/\r?\n/);
  return findSections(doc.text).flatMap((s): ScopeChoice[] => {
    const at = locate(doc, s.start, s.end);
    if (!at) return [];
    return [
      {
        label: s.title,
        detail: at.detail,
        level: s.level,
        start: s.start,
        end: s.end,
        request: { from: at.from, to: at.to, label: `${s.kind.toLowerCase()} “${s.title}”` },
        review: times ? reviewStatus(times, lines, s.start, s.end) : undefined,
      },
    ];
  });
}

const SECTION_LABEL = /^(part|chapter|section|subsection|subsubsection) “/;

/**
 * The part the last review read, in `doc` as now edited, to review it again: the same section (by its
 * heading; by where it was if the heading was edited), or the same lines. `sections` are `doc`'s, from
 * `sectionChoices`. Null when the last review read the whole document, or the part is gone.
 */
export function lastReviewedPart(doc: FlatDocument, review: ReviewResult | null, sections: ScopeChoice[]): ScopeChoice | null {
  const scope = review?.scope;
  if (!review || !scope) return null;
  const now = buildLineMap(review.texSnapshot, doc.text).mapRange(scope.start, scope.end);
  if (SECTION_LABEL.test(scope.label)) {
    // Of the sections with that heading (there may be several "Proofs"), the one nearest where it was.
    const named = sections.filter((s) => s.request.label === scope.label);
    const near = (a: ScopeChoice, b: ScopeChoice) => (Math.abs(b.start - now.start) < Math.abs(a.start - now.start) ? b : a);
    return named.length ? named.reduce(near) : (sections.find((s) => s.start === now.start && !now.deleted) ?? null);
  }
  if (now.deleted) return null;
  const at = locate(doc, now.start, now.end);
  if (!at) return null;
  return {
    label: `Selected text (${at.detail})`,
    detail: at.detail,
    start: now.start,
    end: now.end,
    request: { from: at.from, to: at.to, label: `selected text (${at.detail})` },
    review: reviewStatus(reviewTimes(review, doc.text), doc.text.split(/\r?\n/), now.start, now.end),
  };
}
