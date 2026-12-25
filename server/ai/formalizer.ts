// Entry points for the AI runs: formalization in Lean, quick review (reading without Lean), asking how
// to fix a LaTeX error, and writing LaTeX from an image. The agents themselves (tools, checks, submission
// rules) live in session.ts, review.ts, fixError.ts and imageLatex.ts; apiDriver.ts runs them on the
// Claude API.
import type { FixAnswer, FormalizationResult, FormalScope, ImageLatex, ReviewResult, RunStats } from "../../shared/types.ts";
import { leanStatus } from "../lean/checker.ts";
import { getSettings } from "../settings.ts";
import type { RunHooks } from "./agent.ts";
import { runWithApi } from "./apiDriver.ts";
import { addStats, checkUntilClean, loose, sameEntries } from "./checkLoop.ts";
import { FixSession, type FixQuestion, type TryFix } from "./fixError.ts";
import { ImageLatexSession, type ImageQuestion, type TryLatex } from "./imageLatex.ts";
import type { PreviousRun } from "./prompt.ts";
import { ReviewSession, sameReview } from "./review.ts";
import { FormalizationSession, leanDocFor, sameFormalization } from "./session.ts";

export { RunStopped, type RunHooks } from "./agent.ts";
export { leanDocFor } from "./session.ts";

interface RunOptions {
  jobId: string;
  projectId: string;
  /** The whole document, with \input files expanded (see shared/flatten.ts). */
  source: string;
  /** The files it is made of, main.tex first. */
  includedFiles: string[];
  /** Work only on these lines of `source`, or on the whole document when null. */
  scope: FormalScope | null;
  /** The author's conventions for the document. */
  conventions: string[];
  signal: AbortSignal;
  hooks: RunHooks;
}

export async function formalize(opts: RunOptions & { previous: PreviousRun | null }): Promise<FormalizationResult> {
  const settings = getSettings();
  const base = {
    jobId: opts.jobId,
    source: opts.source,
    includedFiles: opts.includedFiles,
    scope: opts.scope,
    conventions: opts.conventions,
    settings,
    lean: leanStatus(),
    leanDoc: leanDocFor(opts.projectId),
  };
  const session = new FormalizationSession({ ...base, hooks: opts.hooks });
  const first = await runWithApi(session, { opening: () => session.openingMessage(opts.previous), signal: opts.signal });
  if (first.partial) return first;
  // Then checked against the document (above all, that each statement says what the text says) until a
  // check changes nothing. Each check starts from the formalization as it stands, like a re-run.
  const { result, check } = await checkUntilClean(
    first,
    async (current, pass, earlier) => {
      opts.hooks.status(`Checking the formalization against the document${pass > 1 ? ` (check ${pass})` : ""}…`);
      const checker = new FormalizationSession({ ...base, checking: { earlier }, hooks: hooksAfter(opts.hooks, current.stats) });
      const previous = { texSnapshot: current.texSnapshot, leanCode: current.leanCode, issues: current.issues };
      const r = await runWithApi(checker, { opening: () => checker.openingMessage(previous), signal: opts.signal });
      return { result: { ...r, stats: addStats(current.stats, r.stats) }, changes: checker.changes };
    },
    sameFormalization,
    opts.signal,
  );
  return { ...result, check };
}

const quiet = () => {};
const QUIET: RunHooks = { status: quiet, note: quiet, leanCheck: quiet, stats: quiet };

/**
 * Asks the AI how to fix an error or warning from the compile log; its fix is tried with `tryFix`, and
 * the answer checked until a check changes nothing. Not a job: the request waits for the answer.
 */
export async function askFix(opts: { question: FixQuestion; tryFix?: TryFix; signal: AbortSignal }): Promise<FixAnswer> {
  const started = Date.now();
  const settings = getSettings();
  const base = { question: opts.question, settings, hooks: QUIET, tryFix: opts.tryFix };
  const session = new FixSession(base);
  const answer = await runWithApi(session, { opening: () => session.openingMessage(), signal: opts.signal });
  const { result, check } = await checkUntilClean(
    { answer, edits: session.edits },
    async (current, _pass, earlier) => {
      const checker = new FixSession({ ...base, checking: { answer: current.answer, edits: current.edits, earlier } });
      const r = await runWithApi(checker, { opening: () => checker.openingMessage(), signal: opts.signal });
      return { result: { answer: { ...r, stats: addStats(current.answer.stats, r.stats) }, edits: checker.edits }, changes: checker.changes };
    },
    (a, b) => loose(a.answer.answer) === loose(b.answer.answer) && sameEntries(a.edits, b.edits, (e) => `${e.old_text}\u0000${e.new_text}`),
    opts.signal,
  );
  return { ...result.answer, check, stats: { ...result.answer.stats, durationMs: Date.now() - started } };
}

/**
 * Has the AI write LaTeX for an image; it's compiled with `tryLatex`, not checked by another
 * conversation. Not a job: the request waits for the answer.
 */
export async function latexFromImage(opts: { question: ImageQuestion; tryLatex?: TryLatex; signal: AbortSignal }): Promise<ImageLatex> {
  const settings = getSettings();
  const session = new ImageLatexSession({ question: opts.question, settings, hooks: QUIET, tryLatex: opts.tryLatex });
  const answer = await runWithApi(session, { opening: () => session.openingMessage(), signal: opts.signal });
  return { ...answer, stats: { ...session.stats, durationMs: Date.now() - session.started } };
}

export async function review(opts: RunOptions & { previous: ReviewResult | null }): Promise<ReviewResult> {
  const settings = getSettings();
  const base = {
    jobId: opts.jobId,
    source: opts.source,
    includedFiles: opts.includedFiles,
    scope: opts.scope,
    previous: opts.previous,
    conventions: opts.conventions,
    settings,
  };
  const session = new ReviewSession({ ...base, hooks: opts.hooks });
  const first = await runWithApi(session, { opening: () => session.openingMessage(), signal: opts.signal });
  // Then, if it found errors or gaps, checked against the document once; notes alone are shown as they are.
  if (!session.needsCheck(first)) return first;
  const { result, check } = await checkUntilClean(
    first,
    async (current, _pass, earlier) => {
      opts.hooks.status("Checking the review against the document…");
      const checker = new ReviewSession({ ...base, checking: { review: current, earlier }, hooks: hooksAfter(opts.hooks, current.stats) });
      const r = await runWithApi(checker, { opening: () => checker.openingMessage(), signal: opts.signal });
      return { result: { ...r, stats: addStats(current.stats, r.stats) }, changes: checker.changes };
    },
    sameReview,
    opts.signal,
    1,
  );
  return { ...result, check };
}

/** Hooks for a run after others: the stats it reports include theirs. */
const hooksAfter = (hooks: RunHooks, before: RunStats): RunHooks => ({ ...hooks, stats: (s) => hooks.stats(addStats(before, s)) });
