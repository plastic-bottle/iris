// Quick review: the AI reads the document (or the part the author chose) as a referee would and
// comments on problems, without Lean. Much faster than a formalization; nothing is checked by a
// computer, but when the review finds errors or gaps a fresh conversation checks it against the
// document, once (a ReviewSession with `checking`, run by formalizer.ts). Notes alone aren't checked.
import { z } from "zod";
import { findUnbalancedDelimiters } from "../../shared/delimiters.ts";
import { buildLineMap } from "../../shared/linemap.ts";
import { reviewedAfter } from "../../shared/reviewCoverage.ts";
import type { FormalIssue, FormalScope, ReviewResult, RunStats, Settings } from "../../shared/types.ts";
import type { AgentSession, AgentSpec, RunHooks, ToolOutcome } from "./agent.ts";
import { changeLines, changesField, changesSchema, checkerSystem, earlierChecks, loose, sameEntries } from "./checkLoop.ts";
import { ISSUE_FIELDS, ISSUE_PROPERTIES, ISSUE_REQUIRED, toIssue } from "./issues.ts";
import { cachedDocument, conventionsSection, documentSection, IN_SYSTEM } from "./prompt.ts";

// Kept byte-identical across requests and runs so it stays in the prompt cache.
export const REVIEW_SYSTEM_PROMPT = `You are the reviewing engine inside a LaTeX editor for mathematicians. When the author asks for a quick review, you read their document, or the part of it they chose, as a careful referee would, and point out where the mathematics has problems. This is a quick check of a draft: nothing is formalized or checked by a computer, so your judgment is all the author gets.

# What to look for

Check every statement and every step of every proof:
- Statements that are false as written: missing hypotheses, wrong quantifiers or quantifier order, edge cases (zero, empty sets, the ends of a range, strict versus non-strict inequalities), wrong constants or exponents.
- Steps that don't follow: invalid inferences, wrong computations, missed cases, circular reasoning, a result applied without its hypotheses being met.
- Gaps: steps that may be true but that the text doesn't justify, where the missing argument is more than routine algebra, a standard fact, or an obvious case check.
- Things that make the mathematics unclear: undefined or inconsistent notation, ambiguous statements, implicit assumptions the reader has to guess.
- Formulas with brackets, braces, or absolute-value or norm bars that don't pair up. Report each such slip as a \`note\` with the corrected formula as the suggestion (unless the author turned suggestions off).

Prose without mathematical claims needs no comment. Don't comment on wording, style, typography or LaTeX formatting unless it changes the mathematics (a wrong sign or index is a mathematical error, not a typo). Don't call a step a gap just because it is terse, if a competent reader in the area fills it in at once.

# Conventions

The first message may list the author's conventions (what $\\mathbb{N}$ contains, whether "positive" means $> 0$, the base of $\\log$, ...). They hold throughout the document: read it with them, and don't comment on them.

When a statement or step holds under one convention but not another, and neither the document nor the author's conventions settle it, read it the most plausible way and report it once, as a \`note\` at the first place it matters, with \`convention_question\` (a short question) and \`convention_options\` (two to four possible answers, each stated as a convention the author can adopt, such as "$\\mathbb{N} = \\{1, 2, 3, \\dots\\}$"). Mention the other places it matters in its explanation, rather than reporting each one. The author answers it in the editor, and the answer joins their conventions for later reviews.

# Checking

Before reporting a problem, check it: try to construct the counterexample, or redo the computation. Nothing else checks your comments, so a wrong one costs the author time, but a real problem you don't mention costs more. If after careful thought you can't tell whether a step is valid, report it as a gap and say what would settle it.

# Reporting

Issue severities:
- \`error\`: the statement or step is false, or the reasoning is invalid. Give a counterexample or the precise reason.
- \`gap\`: the step may be true, but the text doesn't justify it and the justification isn't routine.
- \`note\`: correct as far as you can tell, but the author should know something: a significant leap the text skips, an implicit assumption, an ambiguity or undefined notation, a hypothesis that is never used.

Write for a mathematician. Explain the mathematics in a few concrete sentences and say what would fix the problem, unless the first message says the author turned suggestions off. Write math as LaTeX between $...$; it is rendered. Point each issue at the tightest range of lines, using the line numbers shown in the numbered document, and quote the exact problematic text when you can. Report each problem once, where it occurs; if it breaks later results, say so in its explanation.

When you have read everything, call \`submit_review\` once with the issues and a summary. The summary is the first thing the author reads, so it covers only what went wrong: in one to three sentences, name the most serious problems, most important first. If you found no errors or gaps, say so in one sentence.`;

/** In the first message when the author turned suggestions off. */
export const NO_SUGGESTIONS =
  "The author turned suggestions off: point out what is wrong and why, but not how to fix it. Don't propose fixes, corrected statements or replacement arguments, in explanations, the summary or anywhere else, and leave `suggestion` out. A counterexample is fine: it shows what is wrong. For a formula whose brackets or bars don't pair up, say which one is unmatched.";

const SUMMARY_DESCRIPTION =
  "One to three sentences for the author on what went wrong, most serious problems first. If there are no errors or gaps, say so in one sentence.";

const SubmitReview = z.object({
  summary: z.string().describe(SUMMARY_DESCRIPTION),
  issues: z.array(z.object(ISSUE_FIELDS)),
});

export const REVIEW_SPEC: AgentSpec = {
  system: REVIEW_SYSTEM_PROMPT,
  tools: [
    {
      name: "submit_review",
      description:
        "Submit your review: a summary and the issues for the author. Call it once, when you have read everything. If the submission is rejected you will be told why.",
      input: SubmitReview,
      schema: {
        type: "object",
        properties: {
          summary: { type: "string", description: SUMMARY_DESCRIPTION },
          issues: { type: "array", items: { type: "object", properties: ISSUE_PROPERTIES, required: ISSUE_REQUIRED } },
        },
        required: ["summary", "issues"],
      },
      eager: true,
    },
  ],
  nudge: "You ended your turn without submitting. When your review is complete, call submit_review.",
  writingStatus: (n) => `Writing up the review… (${n} comment${n === 1 ? "" : "s"} so far)`,
};

// Checking a review: the same instructions, the review to check, and the same tool with what it corrected.
export const REVIEW_CHECK_SYSTEM = checkerSystem(
  REVIEW_SYSTEM_PROMPT,
  "submit_review",
  "review (its summary and comments)",
  "For each comment, check that the problem is real: try the counterexample, redo the computation, look for the justification it says is missing. Remove comments that are wrong, correct severities, explanations and line ranges, and keep the ones that hold as they are. Then read the document yourself for problems the review missed, and add them. Keep the summary in line with the comments.",
);

const SubmitReviewChecked = SubmitReview.extend({ changes: changesField });

export const REVIEW_CHECK_SPEC: AgentSpec = {
  ...REVIEW_SPEC,
  system: REVIEW_CHECK_SYSTEM,
  tools: [
    {
      ...REVIEW_SPEC.tools[0],
      description: "Submit the review, corrected: a summary and all the comments that hold, with what you corrected. Call it once, when you have checked everything.",
      input: SubmitReviewChecked,
      schema: {
        type: "object",
        properties: {
          summary: { type: "string", description: SUMMARY_DESCRIPTION },
          issues: { type: "array", items: { type: "object", properties: ISSUE_PROPERTIES, required: ISSUE_REQUIRED } },
          changes: changesSchema,
        },
        required: ["summary", "issues"],
      },
    },
  ],
  nudge: "You ended your turn without submitting. When you have checked the review, call submit_review with it, corrected.",
  writingStatus: (n) => `Checking the review… (${n} comment${n === 1 ? "" : "s"} so far)`,
};

/** The same review, as far as its comments go: what each is, and where. */
export const sameReview = (a: ReviewResult, b: ReviewResult) => sameEntries(a.issues, b.issues, (i) => [i.severity, i.texStart, i.texEnd, loose(i.title)].join("|"));

const lineRange = (a: number, b: number) => (a === b ? String(a) : `${a}-${b}`);

export class ReviewSession implements AgentSession<ReviewResult> {
  readonly spec: AgentSpec;
  readonly started = Date.now();
  readonly maxTurns = 6;
  readonly stats: RunStats;
  accepted: ReviewResult | null = null;
  /** When checking a review: what the check corrected, in its words. */
  changes: string[] = [];

  private readonly texLines: string[];
  /** In a review of part of the document: earlier comments on other parts, kept as they are. */
  private readonly kept: FormalIssue[];
  private rejected = false;

  constructor(
    readonly opts: {
      jobId: string;
      /** The whole document, with \input files expanded; all line numbers refer to it. */
      source: string;
      /** The files the document is made of, main.tex first. */
      includedFiles?: string[];
      /** Review only these lines of `source`. */
      scope?: FormalScope | null;
      /** The last review, whose comments on other parts a review of part of the document keeps. */
      previous?: ReviewResult | null;
      /** The author's conventions ("ℕ = {1, 2, 3, …}", ...). */
      conventions?: string[];
      /** Check this review (made from the same document and options) instead of writing one. */
      checking?: { review: ReviewResult; earlier: string[] };
      settings: Settings;
      hooks: RunHooks;
    },
  ) {
    this.spec = opts.checking ? REVIEW_CHECK_SPEC : REVIEW_SPEC;
    this.texLines = opts.source.split(/\r?\n/);
    this.kept = keptComments(opts.previous ?? null, opts.source, opts.scope ?? null);
    this.stats = {
      apiCalls: 0,
      leanChecks: 0,
      inputTokens: 0,
      outputTokens: 0,
      cacheReadTokens: 0,
      cacheWriteTokens: 0,
      costUsd: 0,
      durationMs: 0,
    };
  }

  /** Whether comments may say how to fix the problems (Settings: Suggest fixes in review comments). */
  private get suggestions() {
    return this.opts.settings.reviewSuggestions !== false;
  }

  private get documentInSystem() {
    return this.opts.settings.cacheDocument === true;
  }

  private documentSection() {
    return documentSection(this.opts.source, this.opts.includedFiles ?? [], "Review it as one document: issue line numbers refer to the combined document below.");
  }

  cachedContext(): string | null {
    return this.documentInSystem ? cachedDocument(this.documentSection()) : null;
  }

  async openingMessage(): Promise<string> {
    const { scope } = this.opts;
    const doc = this.documentInSystem ? IN_SYSTEM : "the LaTeX document below";
    const parts: string[] = [];
    if (!scope) {
      parts.push(`Review ${doc}.`);
    } else {
      const range = `lines ${lineRange(scope.start, scope.end)}`;
      parts.push(
        `Review only ${range} of ${doc} ("${scope.label}"). The rest of the document is context: use it for definitions and notation, and take results stated outside ${range} as given (but point it out if ${range} use one whose hypotheses aren't met). Report issues only about ${range}.`,
      );
    }
    const settled = conventionsSection(this.opts.conventions ?? []);
    if (settled) parts.push(settled);
    if (!this.suggestions) parts.push(NO_SUGGESTIONS);
    const suspects = findUnbalancedDelimiters(this.opts.source).filter((p) => !scope || (p.line >= scope.start && p.line <= scope.end));
    if (suspects.length) {
      parts.push(
        `An automatic check found brackets or bars that don't pair up in these formulas. Some are intentional (a single | in set-builder notation, for divisibility or in a conditional probability, or an interval written like ]0,1[); report the ones that are slips, as notes, and ignore the rest:\n${suspects
          .map((p) => `- line ${p.line}: ${p.message}: ${this.texLines[p.line - 1].trim().slice(0, 160)}`)
          .join("\n")}`,
      );
    }
    const checking = this.opts.checking;
    if (checking) {
      // The review's own comments, as they were submitted.
      const comments = this.ownIssues(checking.review).map((i) => ({
        severity: i.severity,
        title: i.title,
        explanation: i.explanation,
        ...(i.suggestion ? { suggestion: i.suggestion } : {}),
        tex_start_line: i.texStart,
        tex_end_line: i.texEnd,
        ...(i.quote ? { quote: i.quote } : {}),
        ...(i.convention ? { convention_question: i.convention.question, convention_options: i.convention.options } : {}),
      }));
      parts.push(`The review to check:\n<review>\n${JSON.stringify({ summary: checking.review.summary, issues: comments }, null, 2)}\n</review>`);
      const earlier = earlierChecks(checking.earlier);
      if (earlier) parts.push(earlier);
    }
    if (!this.documentInSystem) parts.push(this.documentSection());
    if (checking) parts.push("Check the review against the document.");
    return parts.join("\n\n");
  }

  /** The review's own comments: not those kept from earlier reviews of other parts, which aren't checked again. */
  ownIssues(review: ReviewResult): FormalIssue[] {
    const kept = new Set(this.kept.map((i) => i.id));
    return review.issues.filter((i) => !kept.has(i.id));
  }

  /** Whether `review` (this session's) is worth a check: it reports errors or gaps of its own, not just notes. */
  needsCheck(review: ReviewResult): boolean {
    return this.ownIssues(review).some((i) => i.severity !== "note");
  }

  async callTool(name: string, input: unknown): Promise<ToolOutcome<ReviewResult>> {
    if (name !== "submit_review") return { content: `Unknown tool ${name}`, isError: true };
    const parsed = (this.opts.checking ? SubmitReviewChecked : SubmitReview).safeParse(input);
    if (!parsed.success) return { content: JSON.stringify({ INVALID_JSON: JSON.stringify(input) }), isError: true };
    if (this.opts.checking) this.changes = changeLines((parsed.data as z.infer<typeof SubmitReviewChecked>).changes);
    return this.submit(parsed.data);
  }

  private submit(input: z.infer<typeof SubmitReview>): ToolOutcome<ReviewResult> {
    const n = this.texLines.length;
    const scope = this.opts.scope;
    const problems: string[] = [];
    const usable = input.issues.filter((i, k) => {
      const where = `Issue ${k + 1} (“${i.title.trim().slice(0, 60)}”)`;
      if (i.tex_start_line < 1 || i.tex_start_line > n || i.tex_end_line < i.tex_start_line) {
        problems.push(`${where} has an invalid line range ${i.tex_start_line}-${i.tex_end_line} (the document has ${n} lines).`);
        return false;
      }
      if (scope && (i.tex_end_line < scope.start || i.tex_start_line > scope.end)) {
        problems.push(
          `${where} is about lines ${lineRange(i.tex_start_line, i.tex_end_line)}, outside the lines being reviewed (${lineRange(scope.start, scope.end)}). Report only issues about those lines.`,
        );
        return false;
      }
      return true;
    });
    // One chance to fix the submission; after that, the issues that are still invalid are dropped.
    if (problems.length && !this.rejected) {
      this.rejected = true;
      this.opts.hooks.status(`Submission rejected (${problems.length} problem${problems.length === 1 ? "" : "s"}); the AI is fixing it.`);
      return { content: `Submission rejected:\n- ${problems.join("\n- ")}`, isError: true };
    }

    const taken = new Set(this.kept.map((i) => i.id));
    let next = 0;
    const freshId = () => {
      do next++;
      while (taken.has(`R${next}`));
      return `R${next}`;
    };
    this.stats.durationMs = Date.now() - this.started;
    const now = Date.now();
    this.accepted = {
      kind: "review",
      id: this.opts.jobId,
      createdAt: now,
      model: this.opts.settings.model,
      texSnapshot: this.opts.source,
      summary: input.summary.trim(),
      issues: [
        // With suggestions off, a suggestion written anyway isn't kept.
        ...usable.map((i) => ({ ...toIssue(i, freshId(), this.texLines), ...(this.suggestions ? {} : { suggestion: undefined }) })),
        ...this.kept,
      ],
      scope: scope ?? null,
      reviewed: reviewedAfter(this.opts.previous ?? null, this.opts.source, scope ?? null, now),
      stats: { ...this.stats },
    };
    return { content: "Review received. You're done; end your turn.", result: this.accepted };
  }

  updateStats(patch: Partial<RunStats>) {
    Object.assign(this.stats, patch, { durationMs: Date.now() - this.started });
    this.opts.hooks.stats({ ...this.stats });
  }

  /** A review that stops early has nothing worth keeping; the previous review stays. */
  async partialResult(): Promise<ReviewResult | null> {
    return null;
  }
}

/** The previous review's comments outside `scope`, renumbered to the current document; those about deleted text go. */
function keptComments(previous: ReviewResult | null, source: string, scope: FormalScope | null): FormalIssue[] {
  if (!previous || !scope) return [];
  const map = buildLineMap(previous.texSnapshot, source);
  return previous.issues.flatMap((i) => {
    if (i.texStart < 1) return [];
    const r = map.mapRange(i.texStart, i.texEnd);
    if (r.deleted) return [];
    return r.end >= scope.start && r.start <= scope.end ? [] : [{ ...i, texStart: r.start, texEnd: r.end }];
  });
}
