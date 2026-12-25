import type { ReviewStatus } from "../../../shared/reviewCoverage.ts";

const LABEL: Record<ReviewStatus["state"], string> = { reviewed: "Up to date", outdated: "Out of date", none: "Not reviewed" };

const when = (at: number) => new Date(at).toLocaleString(undefined, { month: "short", day: "numeric", hour: "numeric", minute: "2-digit" });

/** What a review status means, for a tooltip. */
export function reviewTitle(s: ReviewStatus): string {
  if (s.state === "reviewed") return `Reviewed ${when(s.at!)}; unchanged since`;
  if (s.state === "outdated") return `${s.upToDate} of ${s.lines} lines reviewed and unchanged since; the rest is new, edited, or wasn't reviewed`;
  return "Not reviewed yet, or all of it has changed since its review";
}

/** "Up to date", "Out of date" or "Not reviewed": how up to date the review of a part of the document is. */
export function ReviewMark({ status }: { status: ReviewStatus }) {
  return (
    <span className={`review-mark review-${status.state}`} title={reviewTitle(status)}>
      {LABEL[status.state]}
    </span>
  );
}
