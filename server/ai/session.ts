// State and tools of the formalization agent. Claude edits a working Lean file
// through tools that type-check every change against Mathlib, then submits it with issues.
import { z } from "zod";
import { buildLineMap } from "../../shared/linemap.ts";
import type { FormalIssue, FormalizationResult, FormalScope, LeanDiagnostic, LeanStatus, RunStats, Settings } from "../../shared/types.ts";
import { anchorOfLine, autoIssues, axiomLines, computeSegments, findSorries, parseAnchors, renumberAnchors, sorryIssueIds } from "../lean/analyze.ts";
import { checkLean } from "../lean/checker.ts";
import { searchMathlib } from "../lean/mathlib.ts";
import type { AgentSession, AgentSpec, RunHooks, ToolOutcome, ToolSpec } from "./agent.ts";
import { changeLines, changesField, changesSchema, checkerSystem, loose, sameEntries } from "./checkLoop.ts";
import { ISSUE_FIELDS, ISSUE_PROPERTIES, ISSUE_REQUIRED, toIssue } from "./issues.ts";
import { cachedDocument, FORMALIZATION_CHECK_FOCUS, firstMessage, formalizeDocumentSection, NUDGE_SUBMIT, SYSTEM_PROMPT, type PreviousRun } from "./prompt.ts";

export { RunStopped } from "./agent.ts";
export type FormalizeHooks = RunHooks;

/** Lean document used for a project's runs. It stays open between runs so Mathlib stays imported. */
export const leanDocFor = (projectId: string) => `formal-${projectId}`;

// ---------------------------------------------------------------------------- tool definitions

const IssueInput = z.object({
  id: z.string().min(1).describe("I1, I2, ... (matches the @issue tags in the file)"),
  ...ISSUE_FIELDS,
});

const SUMMARY_DESCRIPTION =
  "One to three sentences for the author on what went wrong, most serious problems first. Don't describe what worked. If there are no errors or gaps, say so in one sentence.";

export const TOOL_INPUTS = {
  write_lean_file: z.object({ code: z.string().min(1).describe("The complete Lean file, starting with `import Mathlib`.") }),
  edit_lean_file: z.object({ edits: z.array(z.object({ old_text: z.string().min(1), new_text: z.string() })).min(1) }),
  view_lean_file: z.object({ start_line: z.number().int().optional(), end_line: z.number().int().optional() }),
  search_mathlib: z.object({
    query: z.string().min(1),
    max_results: z.number().int().optional().describe("Default 15, at most 40."),
  }),
  submit_formalization: z.object({
    summary: z.string().describe(SUMMARY_DESCRIPTION),
    issues: z.array(IssueInput),
  }),
} as const;

export type ToolName = keyof typeof TOOL_INPUTS;

export const TOOL_DESCRIPTIONS: Record<ToolName, string> = {
  write_lean_file:
    "Replace the entire working Lean file with `code` and type-check it with Lean and Mathlib. Returns Lean's errors, warnings and messages (including output of #check). Use it for the first draft and for large rewrites; prefer edit_lean_file for local changes. Uses one Lean check from the budget.",
  edit_lean_file:
    "Apply exact text replacements to the working Lean file, in order, then type-check it. Each `old_text` must occur exactly once in the file at the time it is applied; include enough surrounding text to make it unique. If any edit fails, none are applied. Uses one Lean check from the budget.",
  view_lean_file: "Show the working Lean file with line numbers, optionally only a range of lines. Does not run Lean.",
  search_mathlib:
    "Search Mathlib and Lean core declarations by name fragments, e.g. `sum_range_succ` or `Nat Prime two_le`. Case-insensitive; every term must appear in the name or the statement. Returns names, statements and source locations. Results come from a source index, so confirm with #check when unsure. Does not use the Lean check budget.",
  submit_formalization:
    "Submit the working Lean file as the final formalization, together with a summary and the issues for the author. The file is re-checked: it must compile without errors, every sorry must be tagged `-- @issue <id>` with the id of one of these issues, and exploratory commands (#check, #eval, exact?, apply?) must be removed. If the submission is rejected you will be told why.",
};

// Hand-written JSON schemas for the API (the zod schemas above validate the inputs).
const SCHEMAS: Record<ToolName, ToolSpec["schema"]> = {
  write_lean_file: {
    type: "object",
    properties: { code: { type: "string", description: "The complete Lean file, starting with `import Mathlib`." } },
    required: ["code"],
  },
  edit_lean_file: {
    type: "object",
    properties: {
      edits: {
        type: "array",
        items: {
          type: "object",
          properties: { old_text: { type: "string" }, new_text: { type: "string" } },
          required: ["old_text", "new_text"],
        },
      },
    },
    required: ["edits"],
  },
  view_lean_file: {
    type: "object",
    properties: { start_line: { type: "integer" }, end_line: { type: "integer" } },
  },
  search_mathlib: {
    type: "object",
    properties: {
      query: { type: "string" },
      max_results: { type: "integer", description: "Default 15, at most 40." },
    },
    required: ["query"],
  },
  submit_formalization: {
    type: "object",
    properties: {
      summary: { type: "string", description: SUMMARY_DESCRIPTION },
      issues: {
        type: "array",
        items: {
          type: "object",
          properties: { id: { type: "string", description: "I1, I2, ... (matches the @issue tags in the file)" }, ...ISSUE_PROPERTIES },
          required: ["id", ...ISSUE_REQUIRED],
        },
      },
    },
    required: ["summary", "issues"],
  },
};

// Tools whose inputs can be long (whole files, many issues) stream as they are generated.
const EAGER: ToolName[] = ["write_lean_file", "edit_lean_file", "submit_formalization"];

export const FORMALIZE_SPEC: AgentSpec = {
  system: SYSTEM_PROMPT,
  tools: (Object.keys(TOOL_INPUTS) as ToolName[]).map((name) => ({
    name,
    description: TOOL_DESCRIPTIONS[name],
    input: TOOL_INPUTS[name],
    schema: SCHEMAS[name],
    eager: EAGER.includes(name),
  })),
  nudge: NUDGE_SUBMIT,
};

// Checking a formalization: the same tools, with the submission also saying what the check corrected.
const SubmitChecked = TOOL_INPUTS.submit_formalization.extend({ changes: changesField });

export const FORMALIZE_CHECK_SPEC: AgentSpec = {
  ...FORMALIZE_SPEC,
  system: checkerSystem(SYSTEM_PROMPT, "submit_formalization", "formalization (the Lean file, its summary and its issues)", FORMALIZATION_CHECK_FOCUS),
  tools: FORMALIZE_SPEC.tools.map((t) =>
    t.name === "submit_formalization"
      ? {
          ...t,
          input: SubmitChecked,
          schema: {
            type: "object",
            properties: { ...(SCHEMAS.submit_formalization.properties as Record<string, unknown>), changes: changesSchema },
            required: ["summary", "issues"],
          },
        }
      : t,
  ),
  nudge: "You ended your turn without submitting. When you have checked the formalization, call submit_formalization with its issues, corrected.",
};

/** The same formalization: the Lean file (ignoring trailing spaces) and the issues it reports. */
export function sameFormalization(a: FormalizationResult, b: FormalizationResult): boolean {
  const code = (s: string) => s.replace(/[ \t]+$/gm, "").trimEnd();
  const own = (r: FormalizationResult) => r.issues.filter((i) => i.source === "model");
  return code(a.leanCode) === code(b.leanCode) && sameEntries(own(a), own(b), (i) => [i.id, i.severity, i.texStart, i.texEnd, loose(i.title)].join("|"));
}

const EXPLORATORY_RE = /(#check|#eval|#print|#find|#reduce|\bexact\?|\bapply\?|\brw\?|\bsimp\?|\bhint\b)/;

// ---------------------------------------------------------------------------- session

export class FormalizationSession implements AgentSession<FormalizationResult> {
  readonly spec: AgentSpec;
  /** When checking a formalization: what the check corrected, in its words. */
  changes: string[] = [];
  readonly started = Date.now();
  readonly texLines: string[];
  readonly maxChecks: number;
  /** Upper bound on model turns, so a confused run can't go on forever. */
  readonly maxTurns: number;
  readonly stats: RunStats;
  /** The accepted result, once `submit_formalization` succeeds. */
  accepted: FormalizationResult | null = null;

  private code = "";
  /** On a re-run, the previous Lean file the session started from. */
  private initialCode: string | null = null;
  /** In a run on part of the document: the previous issues about other parts, kept as they are. */
  private kept: FormalIssue[] = [];
  private checkedCode: string | null = null;
  private diagnostics: LeanDiagnostic[] = [];
  private checkFailure: string | null = null;
  private submitRejections = 0;

  constructor(
    readonly opts: {
      jobId: string;
      /** The whole document, with \input files expanded; all LaTeX line numbers refer to it. */
      source: string;
      /** The files the document is made of, main.tex first. */
      includedFiles?: string[];
      /** Formalize only these lines of `source`; earlier work on other parts is kept. */
      scope?: FormalScope | null;
      /** The author's conventions ("ℕ = {1, 2, 3, …}", ...). */
      conventions?: string[];
      /**
       * Check a formalization just made from this document (given to `openingMessage` as the previous
       * run) instead of making one, with what earlier checks corrected.
       */
      checking?: { earlier: string[] };
      settings: Settings;
      lean: LeanStatus;
      leanDoc: string;
      hooks: RunHooks;
    },
  ) {
    this.spec = opts.checking ? FORMALIZE_CHECK_SPEC : FORMALIZE_SPEC;
    this.texLines = opts.source.split(/\r?\n/);
    this.maxChecks = opts.settings.maxLeanChecks;
    this.maxTurns = this.maxChecks * 3 + 12;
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

  private get hooks() {
    return this.opts.hooks;
  }

  private get lean() {
    return this.opts.lean;
  }

  // ------------------------------------------------------------------ Lean

  private async runCheck(kind: "budget" | "initial" | "final") {
    if (!this.lean.available) return;
    if (kind === "budget") this.stats.leanChecks++;
    this.hooks.status(
      kind === "budget"
        ? `Checking with Lean (run ${this.stats.leanChecks} of ${this.maxChecks})…`
        : kind === "initial"
          ? this.opts.checking
            ? "Checking the formalization's Lean file…"
            : "Checking the previous Lean file against your changes…"
          : "Verifying the final Lean file…",
    );
    const res = await checkLean(this.code, this.opts.leanDoc);
    this.checkedCode = this.code;
    this.diagnostics = res.diagnostics;
    this.checkFailure = res.failure ?? null;
    const errors = res.diagnostics.filter((d) => d.severity === "error").length;
    this.hooks.leanCheck({
      check: kind === "budget" ? this.stats.leanChecks : 0,
      ...(kind === "initial" ? { initial: true } : {}),
      errors,
      sorries: findSorries(this.code).length,
      durationMs: res.durationMs,
    });
  }

  private formatDiagnostics(): string {
    const lines = this.code.split(/\r?\n/);
    const errors = this.diagnostics.filter((d) => d.severity === "error");
    const warnings = this.diagnostics.filter((d) => d.severity === "warning");
    const infos = this.diagnostics.filter((d) => d.severity === "info");
    const sorries = findSorries(this.code);
    const out: string[] = [];
    if (this.checkFailure) out.push(`Lean did not finish checking: ${this.checkFailure}`);
    out.push(
      `Lean: ${errors.length} error(s), ${warnings.length} warning(s), ${sorries.length} sorry(s).` +
        (this.stats.leanChecks ? ` [check ${this.stats.leanChecks} of ${this.maxChecks}]` : ""),
    );
    let budget = 14000;
    const push = (d: LeanDiagnostic, withSource: boolean) => {
      let msg = d.message.length > 1500 ? d.message.slice(0, 1500) + "\n…(truncated)" : d.message;
      if (withSource) msg += `\n  > ${d.line} | ${lines[d.line - 1] ?? ""}`;
      const text = `${d.severity} at ${d.line}:${d.col}: ${msg}`;
      if (budget - text.length < 0) return false;
      budget -= text.length;
      out.push(text);
      return true;
    };
    for (const d of errors) if (!push(d, true)) break;
    for (const d of infos) if (!push(d, false)) break;
    for (const d of warnings.slice(0, 15)) if (!push(d, false)) break;
    if (errors.length === 0 && !this.checkFailure) out.push(sorries.length ? "No errors (sorries remain)." : "No errors.");
    const anchors = parseAnchors(this.code);
    if (anchors.length === 0) out.push("Note: the file has no `-- @tex` anchors yet.");
    for (const a of anchors.filter((a) => a.texStart < 1 || a.texEnd > this.texLines.length)) {
      out.push(`Note: anchor on Lean line ${a.line} refers to LaTeX lines ${a.texStart}-${a.texEnd}, but the document has ${this.texLines.length} lines.`);
    }
    const left = this.maxChecks - this.stats.leanChecks;
    if (left <= 0) out.push("The Lean check budget is used up. Replace anything still failing with sorry plus an issue, and submit now.");
    else if (left <= 3) out.push(`Only ${left} Lean check(s) left: wrap up and submit soon.`);
    return out.join("\n");
  }

  private async saveAndCheck(): Promise<string> {
    if (!this.lean.available) return "Saved. (Lean is not available, so the file was not checked.)";
    if (this.stats.leanChecks >= this.maxChecks) {
      return "Saved, but not checked: the Lean check budget is used up. Submit now; the submission will be verified once more.";
    }
    await this.runCheck("budget");
    return this.formatDiagnostics();
  }

  // ------------------------------------------------------------------ first message

  /**
   * The opening user message. On a re-run the working file starts as the previous Lean file, with
   * its anchors renumbered to the current document and checked once by Lean (outside the budget),
   * so the AI only has to change what the edits affect.
   */
  cachedContext(): string | null {
    return this.opts.settings.cacheDocument === true ? cachedDocument(formalizeDocumentSection(this.opts.source, this.opts.includedFiles ?? [])) : null;
  }

  async openingMessage(previous: PreviousRun | null): Promise<string> {
    const scope = this.opts.scope ?? null;
    const base = {
      source: this.opts.source,
      lean: this.lean,
      maxChecks: this.maxChecks,
      includedFiles: this.opts.includedFiles,
      scope,
      documentInSystem: this.cachedContext() !== null,
      conventions: this.opts.conventions,
    };
    if (!previous) return firstMessage({ ...base, continuation: null });
    const map = buildLineMap(previous.texSnapshot, this.opts.source);
    const { code, anchors } = renumberAnchors(previous.leanCode, map);
    this.code = this.initialCode = code.endsWith("\n") ? code : code + "\n";
    const issues = previous.issues
      .filter((i) => i.source === "model")
      .map((i) => {
        if (i.texStart < 1) return { issue: i, changed: false, deleted: false };
        const r = map.mapRange(i.texStart, i.texEnd);
        return { issue: { ...i, texStart: r.start, texEnd: r.end }, changed: r.changed, deleted: r.deleted };
      });
    // A run on part of the document reconsiders the issues about that part and keeps the others,
    // except those about deleted text (unless a sorry in the Lean file is still tagged with them).
    const inScope = (start: number, end: number) => !scope || (start >= 1 && end >= scope.start && start <= scope.end);
    this.kept = issues
      .filter(({ issue, deleted }) => !inScope(issue.texStart, issue.texEnd) && (!deleted || findTagLine(this.code, issue.id) !== null))
      .map(({ issue }) => issue);
    let leanCheck: string | null = null;
    if (this.lean.available) {
      await this.runCheck("initial");
      leanCheck = this.formatDiagnostics();
    }
    return firstMessage({
      ...base,
      checking: this.opts.checking ?? null,
      continuation: {
        previous,
        leanCode: this.code,
        changedAnchors: anchors.filter((a) => a.changed && inScope(a.texStart, a.texEnd)),
        issues: issues.filter(({ issue }) => inScope(issue.texStart, issue.texEnd)),
        keptIssues: this.kept,
        hasAxioms: axiomLines(this.code).length > 0,
        leanCheck,
      },
    });
  }

  /** Kept issues that still apply: those whose `@issue` tag was removed from the file are resolved. */
  private keptIssues(): FormalIssue[] {
    return this.kept.flatMap((i) => {
      if (!i.leanLine) return [i];
      const line = findTagLine(this.code, i.id);
      return line ? [{ ...i, leanLine: line }] : [];
    });
  }

  // ------------------------------------------------------------------ tools

  /** Runs a tool call. `input` is untrusted model output and is validated here. */
  async callTool(name: string, input: unknown): Promise<ToolOutcome<FormalizationResult>> {
    if (!(name in TOOL_INPUTS)) return { content: `Unknown tool ${name}`, isError: true };
    const checkingSubmit = this.opts.checking && name === "submit_formalization";
    const parsed = (checkingSubmit ? SubmitChecked : TOOL_INPUTS[name as ToolName]).safeParse(input);
    if (!parsed.success) return { content: JSON.stringify({ INVALID_JSON: JSON.stringify(input) }), isError: true };
    if (checkingSubmit) this.changes = changeLines((parsed.data as z.infer<typeof SubmitChecked>).changes);
    try {
      return await this.dispatch(name as ToolName, parsed.data);
    } catch (err) {
      return { content: `Tool failed: ${err instanceof Error ? err.message : String(err)}`, isError: true };
    }
  }

  private async dispatch(name: ToolName, data: unknown): Promise<ToolOutcome<FormalizationResult>> {
    switch (name) {
      case "write_lean_file": {
        const { code } = data as z.infer<(typeof TOOL_INPUTS)["write_lean_file"]>;
        this.code = code.endsWith("\n") ? code : code + "\n";
        this.hooks.status(`Wrote the Lean file (${this.code.split("\n").length - 1} lines).`);
        return { content: await this.saveAndCheck() };
      }
      case "edit_lean_file": {
        if (!this.code) return { content: "There is no file yet; create it with write_lean_file.", isError: true };
        const { edits } = data as z.infer<(typeof TOOL_INPUTS)["edit_lean_file"]>;
        let next = this.code;
        for (const [i, e] of edits.entries()) {
          const count = next.split(e.old_text).length - 1;
          if (count !== 1) {
            return {
              content: `Edit ${i + 1} failed: old_text ${count === 0 ? "was not found" : `matches ${count} places`} in the current file. No edits were applied.`,
              isError: true,
            };
          }
          next = next.replace(e.old_text, () => e.new_text);
        }
        this.code = next;
        this.hooks.status(`Edited the Lean file (${edits.length} change${edits.length === 1 ? "" : "s"}).`);
        return { content: await this.saveAndCheck() };
      }
      case "view_lean_file": {
        if (!this.code) return { content: "The file is empty." };
        const { start_line, end_line } = data as z.infer<(typeof TOOL_INPUTS)["view_lean_file"]>;
        const lines = this.code.split(/\r?\n/);
        const a = Math.max(1, start_line ?? 1);
        const b = Math.min(lines.length, end_line ?? lines.length, a + 499);
        const w = String(b).length;
        return { content: lines.slice(a - 1, b).map((l, i) => `${String(a + i).padStart(w)}| ${l}`).join("\n") };
      }
      case "search_mathlib": {
        if (!this.lean.available) return { content: "Mathlib sources are not available.", isError: true };
        const { query, max_results } = data as z.infer<(typeof TOOL_INPUTS)["search_mathlib"]>;
        this.hooks.status(`Searching Mathlib for “${query}”…`);
        const hits = await searchMathlib(this.lean.projectPath!, query, max_results ?? 15);
        if (hits.length === 0) return { content: "No matches. Try fewer or different name fragments." };
        return { content: hits.map((h) => `${h.name}\n    ${h.sig}\n    (${h.location})`).join("\n") };
      }
      case "submit_formalization":
        return this.submit(data as z.infer<(typeof TOOL_INPUTS)["submit_formalization"]>);
    }
  }

  private async submit(input: z.infer<(typeof TOOL_INPUTS)["submit_formalization"]>): Promise<ToolOutcome<FormalizationResult>> {
    if (!this.code.trim()) return { content: "The Lean file is empty; write it before submitting.", isError: true };
    this.hooks.status("Submission received; verifying…");
    if (this.lean.available && this.checkedCode !== this.code) await this.runCheck("final");

    const texLines = this.texLines;
    const problems: string[] = [];
    const ids = new Set<string>();
    const kept = new Set(this.kept.map((i) => i.id));
    for (const issue of input.issues) {
      if (ids.has(issue.id)) problems.push(`Duplicate issue id ${issue.id}.`);
      if (kept.has(issue.id)) problems.push(`Issue id ${issue.id} is taken by an issue about another part of the document; use another id.`);
      ids.add(issue.id);
      if (issue.tex_start_line < 1 || issue.tex_end_line > texLines.length || issue.tex_start_line > issue.tex_end_line) {
        problems.push(`Issue ${issue.id} has an invalid LaTeX line range ${issue.tex_start_line}-${issue.tex_end_line} (the document has ${texLines.length} lines).`);
      }
    }
    const errors = this.diagnostics.filter((d) => d.severity === "error");
    if (errors.length) {
      problems.push(
        `The file has ${errors.length} Lean error(s), e.g. line ${errors[0].line}: ${errors[0].message.split("\n")[0]}. Fix them, or replace the failing proofs with sorry tagged with an issue.`,
      );
    }
    for (const s of sorryIssueIds(this.code)) {
      if (!s.issueId) problems.push(`The sorry on Lean line ${s.line} has no \`-- @issue <id>\` tag.`);
      else if (!ids.has(s.issueId) && !kept.has(s.issueId)) problems.push(`The sorry on Lean line ${s.line} is tagged ${s.issueId}, which is not among the submitted issues.`);
    }
    // Axioms are assumptions: allowed only for results stated outside the part being formalized.
    const scope = this.opts.scope;
    for (const line of axiomLines(this.code)) {
      const a = anchorOfLine(this.code, line);
      if (!a) problems.push(`The axiom on Lean line ${line} has no \`-- @tex\` anchor to the text it assumes.`);
      else if (!scope) {
        problems.push(
          `Lean line ${line} declares an axiom, but this run covers the whole document: prove it as a theorem with the same name, or give it a sorry proof with an issue.`,
        );
      } else if (a.texEnd >= scope.start && a.texStart <= scope.end) {
        problems.push(
          `The axiom on Lean line ${line} assumes LaTeX lines ${a.texStart}-${a.texEnd}, which are part of the lines being formalized (${scope.start}-${scope.end}): prove it, or give it a sorry proof with an issue.`,
        );
      }
    }
    this.code.split(/\r?\n/).forEach((l, i) => {
      const code = l.replace(/--.*$/, "");
      if (EXPLORATORY_RE.test(code)) problems.push(`Line ${i + 1} contains an exploratory command (${code.trim().slice(0, 40)}); remove it.`);
    });
    if (parseAnchors(this.code).length === 0) problems.push("The file has no `-- @tex` anchors linking it to the document.");

    const budgetLeft = this.maxChecks - this.stats.leanChecks;
    if (problems.length && this.submitRejections < 2 && budgetLeft > 0) {
      this.submitRejections++;
      this.hooks.status(`Submission rejected (${problems.length} problem${problems.length === 1 ? "" : "s"}); the AI is fixing it.`);
      return { content: `Submission rejected:\n- ${problems.join("\n- ")}`, isError: true };
    }

    const issues: FormalIssue[] = input.issues
      .filter((i) => i.tex_start_line >= 1 && i.tex_start_line <= texLines.length)
      .map((i) => toIssue(i, i.id, texLines, findTagLine(this.code, i.id) ?? undefined));
    this.accepted = this.buildResult(input.summary.trim(), issues, false);
    return { content: "Submission accepted. The formalization is complete; end your turn.", result: this.accepted };
  }

  // ------------------------------------------------------------------ results

  updateStats(patch: Partial<RunStats>) {
    Object.assign(this.stats, patch, { durationMs: Date.now() - this.started });
    this.hooks.stats({ ...this.stats });
  }

  buildResult(summary: string, modelIssues: FormalIssue[], partial: boolean): FormalizationResult {
    const verified = this.lean.available && this.checkedCode === this.code && !this.checkFailure;
    const diagnostics = verified ? this.diagnostics : [];
    const kept = this.keptIssues().filter((i) => !modelIssues.some((m) => m.id === i.id));
    const known = new Set([...modelIssues, ...kept].map((i) => i.id));
    const issues = [...modelIssues, ...kept, ...(verified ? autoIssues(this.code, diagnostics, known) : [])];
    this.stats.durationMs = Date.now() - this.started;
    return {
      kind: "formalization",
      id: this.opts.jobId,
      createdAt: Date.now(),
      model: this.opts.settings.model,
      texSnapshot: this.opts.source,
      leanCode: this.code,
      summary,
      issues,
      segments: computeSegments(this.code, diagnostics, verified),
      leanDiagnostics: diagnostics,
      verified,
      leanOk: verified && !diagnostics.some((d) => d.severity === "error"),
      partial,
      scope: this.opts.scope ?? null,
      stats: { ...this.stats },
    };
  }

  /**
   * The best result available when a run ends early, or null if the AI hasn't changed anything yet
   * (the previous result, if any, is then kept).
   */
  async partialResult(reason: string, signal?: AbortSignal): Promise<FormalizationResult | null> {
    // A check that stops early leaves the formalization it was checking as it was.
    if (this.opts.checking) return null;
    if (!this.code.trim() || this.code === this.initialCode) return null;
    if (this.lean.available && this.checkedCode !== this.code && !signal?.aborted) {
      try {
        await this.runCheck("final");
      } catch {
        // keep the unverified result
      }
    }
    const why = reason.trim().replace(/^\p{Ll}/u, (c) => c.toUpperCase()).replace(/(?<![.!?])$/, ".");
    return this.buildResult(
      `The run stopped before the AI finished. ${why} This is the last working version of the Lean file; problems found in it are listed below.`,
      [],
      true,
    );
  }
}

function findTagLine(code: string, id: string): number | null {
  const lines = code.split(/\r?\n/);
  const re = new RegExp(`--\\s*@issue\\s+${id.replace(/[^A-Za-z0-9_-]/g, "")}(?![A-Za-z0-9_-])`);
  for (let i = 0; i < lines.length; i++) if (re.test(lines[i])) return i + 1;
  return null;
}
