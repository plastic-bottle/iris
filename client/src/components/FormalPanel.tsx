import { useEffect, useMemo, useRef, useState } from "react";
import { checkNote } from "../../../shared/aiCheck.ts";
import type { FormalIssue, FormalSegment, JobEvent, JobInfo, RunKind, RunResult, RunStats } from "../../../shared/types.ts";
import { formatCost, formatDuration, formatTokens, SEVERITY_LABEL, SEVERITY_ORDER, STATUS_LABEL } from "./labels.ts";
import { ReviewMark } from "./ReviewMark.tsx";
import { RichText } from "./RichText.tsx";
import type { ScopeChoice } from "./TopBar.tsx";

export interface IssueView extends FormalIssue {
  /** Range in the current combined document (main.tex with its \input files), or null if the issue has no location. */
  cur: { start: number; end: number; changed: boolean } | null;
  /** Where it is, for display: "lines 4–6", or "intro.tex, line 3" in another file. */
  where: string;
}

interface Props {
  /** Which results the panel shows: the Lean formalization's or the quick review's. */
  view: RunKind;
  onView: (view: RunKind) => void;
  /** Whether the issues are highlighted in the editor and the PDF (when off, the one selected afterwards still is). */
  showIssues: boolean;
  onShowIssues: (show: boolean) => void;
  /** The results of the shown kind. */
  result: RunResult | null;
  issues: IssueView[];
  job: { info: JobInfo; events: JobEvent[] } | null;
  /** Why the last run of the shown kind did not finish. */
  jobError: string | null;
  stale: boolean;
  selectedIssue: string | null;
  open: boolean;
  onToggle: () => void;
  onSelectIssue: (id: string) => void;
  /** Ignores an issue (it moves to the Ignored list and loses its highlights), or stops ignoring it. */
  onIgnoreIssue: (id: string, ignored: boolean) => void;
  /** Deletes ignored issues for good. */
  onDeleteIssues: (ids: string[]) => void;
  onShowSource: (issue: IssueView) => void;
  onShowPdf: (texStart: number, texEnd: number) => void;
  onShowLean: (line: number) => void;
  onShowSegment: (s: FormalSegment) => void;
  onCancel: () => void;
  /** Describes a LaTeX line range of the result ("lines 4–6", "intro.tex, line 3"). */
  describeTex: (start: number, end: number) => string;
  /** The project's conventions, which every AI run follows. */
  conventions: string[];
  onEditConventions: () => void;
  /** Adopts `answer` to a convention question the AI raised in `issue`. */
  onAnswerConvention: (issue: IssueView, answer: string) => void;
  /** In the Review view: the document's sections, with how up to date their reviews are. */
  sections: ScopeChoice[];
  onShowSection: (s: ScopeChoice) => void;
  onReviewSection: (s: ScopeChoice) => void;
  /** Reviews again what the last review read (the same section, found again after edits). */
  onReviewAgain: () => void;
  /** Show the AI's suggested fixes (off for reviews when the author turned review suggestions off). */
  showSuggestions: boolean;
}

const VIEW_LABEL: Record<RunKind, string> = { formalize: "Formalization", review: "Review" };

export function FormalPanel(props: Props) {
  const { result, issues, job, open, view } = props;
  const running = job?.info.state === "running";
  /** The job whose progress belongs in this view. */
  const jobHere = job && job.info.kind === view ? job : null;
  const runningHere = running && jobHere !== null;
  const latestStats = useMemo(() => {
    let s: RunStats | null = null;
    for (const e of jobHere?.events ?? []) if (e.type === "stats") s = e.stats;
    return s ?? (runningHere ? null : result?.stats ?? null);
  }, [jobHere, result, runningHere]);

  const counts = useMemo(() => {
    const c = { error: 0, gap: 0, note: 0, ignored: 0 };
    for (const i of issues) {
      if (i.ignored) c.ignored++;
      else c[i.severity]++;
    }
    return c;
  }, [issues]);
  const what = view === "review" ? "review" : "formalization";
  /** The convention just adopted, shown for a while. */
  const [adopted, setAdopted] = useState<string | null>(null);
  useEffect(() => {
    if (!adopted) return;
    const t = window.setTimeout(() => setAdopted(null), 12000);
    return () => window.clearTimeout(t);
  }, [adopted]);
  // New results have the convention applied, so the notice no longer applies.
  useEffect(() => setAdopted(null), [result?.id]);
  const answerConvention = (issue: IssueView, answer: string) => {
    props.onAnswerConvention(issue, answer);
    setAdopted(answer);
  };

  return (
    <div className={`formal-panel ${open ? "open" : "closed"}`}>
      <div className="formal-header" onClick={props.onToggle}>
        <svg className={`chevron ${open ? "down" : ""}`} width="12" height="12" viewBox="0 0 12 12" aria-hidden="true">
          <path d="M4 2.5 7.5 6 4 9.5" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round" />
        </svg>
        <div className="panel-tabs" role="tablist">
          {(["formalize", "review"] as const).map((k) => (
            <button
              key={k}
              role="tab"
              aria-selected={view === k}
              className={`panel-tab ${view === k ? "active" : ""}`}
              onClick={(e) => {
                e.stopPropagation();
                props.onView(k);
              }}
            >
              {VIEW_LABEL[k]}
              {running && job.info.kind === k && k !== view && <span className="spinner small" />}
            </button>
          ))}
        </div>
        {runningHere && (
          <span className="chip running">
            <span className="spinner small" /> Running
          </span>
        )}
        {!runningHere && result && (
          <>
            {counts.error > 0 && <span className="chip sev-error">{counts.error} error{counts.error === 1 ? "" : "s"}</span>}
            {counts.gap > 0 && <span className="chip sev-gap">{counts.gap} gap{counts.gap === 1 ? "" : "s"}</span>}
            {counts.note > 0 && <span className="chip sev-note">{counts.note} note{counts.note === 1 ? "" : "s"}</span>}
            {counts.ignored > 0 && <span className="chip muted-chip">{counts.ignored} ignored</span>}
            {issues.length === 0 && result.kind !== "review" && result.verified && result.leanOk && <span className="chip ok">All verified</span>}
            {issues.length === 0 && result.kind === "review" && <span className="chip ok">No problems found</span>}
            {props.stale && <span className="chip muted-chip" title={`The document changed after this ${what}`}>Outdated</span>}
          </>
        )}
        {!runningHere && props.jobError && <span className="chip sev-error">Run failed</span>}
        <span className="spacer" />
        {issues.length > 0 && (
          <label
            className="toggle"
            title="Highlight the issues in the editor and the PDF. When off, only an issue you then select in the list is shown."
            onClick={(e) => e.stopPropagation()}
          >
            <input type="checkbox" checked={props.showIssues} onChange={(e) => props.onShowIssues(e.target.checked)} /> Highlights
          </label>
        )}
        {latestStats && (
          <span className="stats" title={`${latestStats.inputTokens + latestStats.cacheReadTokens + latestStats.cacheWriteTokens} input tokens (${latestStats.cacheReadTokens} cached), ${latestStats.outputTokens} output tokens`}>
            {view === "formalize" && `${latestStats.leanChecks} Lean check${latestStats.leanChecks === 1 ? "" : "s"} · `}
            {formatDuration(latestStats.durationMs)} ·{" "}
            {formatCost(latestStats.costUsd)}
          </span>
        )}
        {running && (
          <button
            className="btn small danger"
            onClick={(e) => {
              e.stopPropagation();
              props.onCancel();
            }}
          >
            Cancel
          </button>
        )}
      </div>
      {open && (
        <div className="formal-body">
          {runningHere && <Progress events={jobHere.events} />}
          {!runningHere && props.jobError && (
            <div className="banner error">
              <b>The last run did not finish:</b> {props.jobError}
            </div>
          )}
          {adopted && (
            <div className="banner ok adopted">
              <span>
                Added <RichText className="inline-rich" text={adopted} /> to your conventions. It applies from the next run.
              </span>
              <span className="spacer" />
              <button className="btn small ghost" onClick={props.onEditConventions}>
                Edit conventions
              </button>
              <button className="btn small ghost" title="Dismiss" onClick={() => setAdopted(null)}>
                ✕
              </button>
            </div>
          )}
          {result ? (
            <ResultView {...props} onAnswerConvention={answerConvention} result={result} dimmed={runningHere} />
          ) : (
            !runningHere &&
            !props.jobError && (
              <div className="empty-state small">
                {view === "review" ? (
                  <p>
                    For quick feedback on a draft, press <b>Review</b>. The AI reads the document, or the part you choose with ▾, as a referee would, and
                    comments on errors and gaps here, in the source, and in the PDF. It's much quicker than a formalization, but nothing is checked by Lean.
                  </p>
                ) : (
                  <p>
                    When your document is ready, press <b>Formalize in Lean</b>. The AI translates it into Lean 4 with Mathlib and checks each statement and
                    proof step with the Lean compiler. Steps that are wrong or skip too much are highlighted here, in the source, and in the PDF.
                  </p>
                )}
              </div>
            )
          )}
        </div>
      )}
    </div>
  );
}

function Progress({ events }: { events: JobEvent[] }) {
  const listRef = useRef<HTMLDivElement>(null);
  const items = events.filter((e) => e.type === "status" || e.type === "note" || e.type === "lean");
  const lastStatus = [...events].reverse().find((e) => e.type === "status");
  const started = events[0]?.at ?? Date.now();
  const [now, setNow] = useState(Date.now());
  useEffect(() => {
    const t = window.setInterval(() => setNow(Date.now()), 1000);
    return () => window.clearInterval(t);
  }, []);
  useEffect(() => {
    listRef.current?.scrollTo({ top: listRef.current.scrollHeight });
  }, [items.length]);

  return (
    <div className="progress">
      <div className="progress-head">
        <span className="spinner" />
        <span>{lastStatus && lastStatus.type === "status" ? lastStatus.message : "Working…"}</span>
        <span className="muted small">{formatDuration(now - started)}</span>
      </div>
      <div className="progress-log" ref={listRef}>
        {items.map((e, i) => {
          if (e.type === "note")
            return (
              <div key={i} className="log-note">
                <RichText text={e.text} />
              </div>
            );
          if (e.type === "lean")
            return (
              <div key={i} className={`log-lean ${e.errors ? "bad" : "good"}`}>
                {e.initial ? "Lean check of the previous file" : `Lean check ${e.check || "(final)"}`}:{" "}
                {e.errors ? `${e.errors} error${e.errors === 1 ? "" : "s"}` : "no errors"}
                {e.sorries ? `, ${e.sorries} sorry` : ""} <span className="muted">({(e.durationMs / 1000).toFixed(1)}s)</span>
              </div>
            );
          if (e.type === "status")
            return (
              <div key={i} className="log-status">
                {e.message}
              </div>
            );
          return null;
        })}
      </div>
    </div>
  );
}

function ResultView(props: Props & { result: RunResult; dimmed: boolean }) {
  const { result, issues } = props;
  const [showParts, setShowParts] = useState(false);
  const sorted = useMemo(
    () => [...issues].sort((a, b) => SEVERITY_ORDER[a.severity] - SEVERITY_ORDER[b.severity] || (a.texStart || 1e9) - (b.texStart || 1e9)),
    [issues],
  );
  const segCounts = useMemo(() => {
    const c: Record<string, number> = {};
    if (result.kind !== "review") for (const s of result.segments) c[s.status] = (c[s.status] ?? 0) + 1;
    return c;
  }, [result]);

  if (result.kind === "review") {
    return (
      <div className={`result ${props.dimmed ? "dimmed" : ""}`}>
        {props.dimmed && <div className="muted small">Results of the previous review:</div>}
        {props.stale && <div className="banner info">The document changed after this review. Highlights follow your edits; review again to re-check.</div>}
        {result.scope && (
          <div className="scope-note">
            The last review covered <b>{result.scope.label}</b> ({props.describeTex(result.scope.start, result.scope.end)}); comments on other parts from
            earlier reviews are kept.{" "}
            <button
              className="btn small review-again"
              disabled={props.job?.info.state === "running"}
              title="Review the same part again, as it is now (Ctrl+Shift+Enter)"
              onClick={props.onReviewAgain}
            >
              Review again
            </button>
          </div>
        )}
        {result.summary && <RichText className="summary" text={result.summary} />}
        <div className="muted small review-note">A quick read by the AI, not checked by Lean: weigh each comment yourself.</div>
        {checkNote(result.check) && <div className="small error-text">Checking these comments against the document {checkNote(result.check)}.</div>}
        <ConventionsLine {...props} />
        <SectionReviews {...props} />
        {sorted.length === 0 && <div className="banner ok">The AI found no problems in the text it reviewed.</div>}
        <IssueList {...props} sorted={sorted} />
      </div>
    );
  }

  return (
    <div className={`result ${props.dimmed ? "dimmed" : ""}`}>
      {props.dimmed && <div className="muted small">Results of the previous run:</div>}
      {props.stale && (
        <div className="banner info">The document changed after this formalization. Highlights follow your edits; formalize again to re-check.</div>
      )}
      {result.partial && <div className="banner warn">This run did not finish, so these results are partial.</div>}
      {!result.verified && (
        <div className="banner warn">The Lean file was not checked by Lean (Lean is unavailable or the check failed), so nothing here is verified.</div>
      )}
      {checkNote(result.check) && (
        <div className="banner warn">
          Checking this formalization against the document {checkNote(result.check)}, so a statement may not say exactly what the text says.
        </div>
      )}
      {result.scope && (
        <div className="scope-note">
          The last run formalized <b>{result.scope.label}</b> ({props.describeTex(result.scope.start, result.scope.end)}); work on other parts from earlier runs
          is kept.
          {segCounts.assumed ? " Results it uses from elsewhere are assumed (dashed); what's verified depends on them." : ""}
        </div>
      )}
      {result.summary && <RichText className="summary" text={result.summary} />}
      <ConventionsLine {...props} />
      <div className="coverage">
        <span className="muted">Formalized parts:</span>
        {(["verified", "incomplete", "sorry", "error", "unchecked", "assumed"] as const).map((s) =>
          segCounts[s] ? (
            <span key={s} className={`cov cov-${s}`}>
              {segCounts[s]} {STATUS_LABEL[s].toLowerCase()}
            </span>
          ) : null,
        )}
        <button className="btn small ghost" onClick={() => setShowParts((v) => !v)}>
          {showParts ? "Hide list" : "Show list"}
        </button>
      </div>
      {showParts && (
        <div className="parts">
          {[...result.segments]
            .sort((a, b) => a.texStart - b.texStart || a.leanStart - b.leanStart)
            .map((s) => (
              <button key={s.id} className={`part seg-${s.status}`} onClick={() => props.onShowSegment(s)}>
                <span className={`dot dot-${s.status}`} />
                <span className="part-label">{s.label}</span>
                <span className="muted small">{props.describeTex(s.texStart, s.texEnd)}</span>
              </button>
            ))}
        </div>
      )}
      {sorted.length === 0 && result.verified && result.leanOk && (
        <div className="banner ok">Everything that was formalized compiles in Lean with no gaps. Nice!</div>
      )}
      <IssueList {...props} sorted={sorted} />
    </div>
  );
}

/** The conventions the AI was told to follow, with a way to edit them. */
function ConventionsLine(props: Props) {
  const { conventions } = props;
  const shown = conventions.slice(0, 3);
  return (
    <div className="conventions-line">
      <span className="muted">Conventions:</span>
      {conventions.length === 0 && <span className="muted">none set</span>}
      {shown.map((c, i) => (
        <span key={i} className="convention">
          <RichText className="inline-rich" text={c} />
        </span>
      ))}
      {conventions.length > shown.length && <span className="muted">and {conventions.length - shown.length} more</span>}
      <button className="btn small ghost" onClick={props.onEditConventions}>
        {conventions.length ? "Edit" : "Add"}
      </button>
    </div>
  );
}

/** A convention question the AI raised: one click adopts an answer; "Other…" takes the author's own. */
function ConventionQuestion({ issue, onAnswer }: { issue: IssueView; onAnswer: (answer: string) => void }) {
  const [other, setOther] = useState<string | null>(null);
  const { question, options } = issue.convention!;
  return (
    <div className="convention-ask" onClick={(e) => e.stopPropagation()}>
      <div className="convention-question">
        <b>Which convention?</b> <RichText className="inline-rich" text={question} />
      </div>
      <div className="convention-options">
        {options.map((o) => (
          <button key={o} className="btn small" title="Adopt this convention for the project" onClick={() => onAnswer(o)}>
            <RichText className="inline-rich" text={o} />
          </button>
        ))}
        {other === null && (
          <button className="btn small ghost" onClick={() => setOther("")}>
            Other…
          </button>
        )}
      </div>
      {other !== null && (
        <div className="convention-options">
          <input
            className="convention-input"
            autoFocus
            value={other}
            placeholder="Your convention, e.g. $\mathbb{N}$ starts at 1"
            onChange={(e) => setOther(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === "Enter" && other.trim()) onAnswer(other.trim());
              if (e.key === "Escape") setOther(null);
            }}
          />
          <button className="btn small primary" disabled={!other.trim()} onClick={() => onAnswer(other.trim())}>
            Adopt
          </button>
          <button className="btn small ghost" onClick={() => setOther(null)}>
            Cancel
          </button>
        </div>
      )}
      <div className="muted small">Your answer joins the project's conventions, which every review and formalization follows.</div>
    </div>
  );
}

/** How many sections have an up-to-date review, and a list of them to show or review each one. */
function SectionReviews(props: Props) {
  const [open, setOpen] = useState(false);
  const { sections } = props;
  if (!sections.length) return null;
  const count = (state: string) => sections.filter((s) => s.review?.state === state).length;
  const running = props.job?.info.state === "running";
  return (
    <>
      <div className="coverage">
        <span className="muted">Sections:</span>
        {count("reviewed") > 0 && <span className="cov review-reviewed">{count("reviewed")} up to date</span>}
        {count("outdated") > 0 && <span className="cov review-outdated">{count("outdated")} out of date</span>}
        {count("none") > 0 && <span className="cov">{count("none")} not reviewed</span>}
        <button className="btn small ghost" onClick={() => setOpen((v) => !v)}>
          {open ? "Hide list" : "Show list"}
        </button>
      </div>
      {open && (
        <div className="section-reviews">
          {sections.map((s, i) => (
            <div key={i} className="section-review" style={{ paddingLeft: Math.max(0, (s.level ?? 2) - 2) * 16 }}>
              <button className="section-review-name" title="Show in the source" onClick={() => props.onShowSection(s)}>
                <span className="section-review-label">{s.label}</span>
                <span className="muted small">{s.detail}</span>
              </button>
              {s.review && <ReviewMark status={s.review} />}
              <button
                className="btn small"
                disabled={running}
                style={{ visibility: s.review?.state === "reviewed" ? "hidden" : undefined }}
                onClick={() => props.onReviewSection(s)}
              >
                Review
              </button>
            </div>
          ))}
        </div>
      )}
    </>
  );
}

/** The issues, then the ignored ones in a list of their own, collapsed at first. */
function IssueList(props: Props & { sorted: IssueView[] }) {
  const [showIgnored, setShowIgnored] = useState(false);
  const active = props.sorted.filter((i) => !i.ignored);
  const ignored = props.sorted.filter((i) => i.ignored);
  return (
    <>
      <Issues {...props} sorted={active} />
      {ignored.length > 0 && (
        <div className="ignored-issues">
          <button className="btn small ghost ignored-toggle" aria-expanded={showIgnored} onClick={() => setShowIgnored((v) => !v)}>
            <svg className={`chevron ${showIgnored ? "down" : ""}`} width="12" height="12" viewBox="0 0 12 12" aria-hidden="true">
              <path d="M4 2.5 7.5 6 4 9.5" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round" />
            </svg>
            Ignored ({ignored.length})
          </button>
          {showIgnored && (
            <>
              <Issues {...props} sorted={ignored} />
              <button
                className="btn small ghost danger-text delete-ignored"
                onClick={() => {
                  const n = ignored.length;
                  if (window.confirm(`Delete the ${n === 1 ? "ignored comment" : `${n} ignored comments`} for good? This can't be undone.`)) {
                    props.onDeleteIssues(ignored.map((i) => i.id));
                  }
                }}
              >
                Delete all ignored
              </button>
            </>
          )}
        </div>
      )}
    </>
  );
}

function Issues(props: Props & { sorted: IssueView[] }) {
  const { sorted, selectedIssue } = props;
  return (
    <div className="issues">
      {sorted.map((issue) => {
        const selected = issue.id === selectedIssue;
        return (
          <div
            key={issue.id}
            className={`issue sev-${issue.severity} ${selected ? "selected" : ""} ${issue.ignored ? "ignored" : ""}`}
            onClick={() => props.onSelectIssue(issue.id)}
          >
            <div className="issue-head">
              <span className={`badge sev-${issue.severity}`}>{SEVERITY_LABEL[issue.severity]}</span>
              <span className="issue-title">
                <RichText text={issue.title} />
              </span>
              {issue.convention && !issue.ignored && (
                <span className="convention-chip" title="Depends on a convention you haven't set: open it to choose one">
                  Convention?
                </span>
              )}
              <span className="muted small issue-lines">
                {issue.where}
                {issue.cur?.changed && <span className="edited"> · edited</span>}
              </span>
            </div>
            {selected && (
              <div className="issue-body">
                <RichText text={issue.explanation} />
                {props.showSuggestions && issue.suggestion && (
                  <div className="suggestion">
                    <b>Suggestion:</b> <RichText text={issue.suggestion} />
                  </div>
                )}
                {issue.source === "lean" && <div className="muted small">Detected automatically from the Lean file.</div>}
                {issue.convention && !issue.ignored && <ConventionQuestion issue={issue} onAnswer={(a) => props.onAnswerConvention(issue, a)} />}
                <div className="issue-actions">
                  {issue.cur && (
                    <button
                      className="btn small"
                      onClick={(e) => {
                        e.stopPropagation();
                        props.onShowSource(issue);
                      }}
                    >
                      Show in source
                    </button>
                  )}
                  {issue.texStart > 0 && (
                    <button
                      className="btn small"
                      onClick={(e) => {
                        e.stopPropagation();
                        props.onShowPdf(issue.texStart, issue.texEnd);
                      }}
                    >
                      Show in PDF
                    </button>
                  )}
                  {issue.leanLine && (
                    <button
                      className="btn small"
                      onClick={(e) => {
                        e.stopPropagation();
                        props.onShowLean(issue.leanLine!);
                      }}
                    >
                      Show in Lean
                    </button>
                  )}
                  <span className="spacer" />
                  <button
                    className="btn small ghost"
                    title={issue.ignored ? "Highlight it again" : "Stop highlighting it; it stays listed under Ignored"}
                    onClick={(e) => {
                      e.stopPropagation();
                      props.onIgnoreIssue(issue.id, !issue.ignored);
                    }}
                  >
                    {issue.ignored ? "Restore" : "Ignore"}
                  </button>
                  {issue.ignored && (
                    <button
                      className="btn small ghost danger-text"
                      title="Delete it for good"
                      onClick={(e) => {
                        e.stopPropagation();
                        props.onDeleteIssues([issue.id]);
                      }}
                    >
                      Delete
                    </button>
                  )}
                </div>
              </div>
            )}
          </div>
        );
      })}
    </div>
  );
}