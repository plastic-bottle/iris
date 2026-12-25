import { structuredPatch } from "diff";
import type { FormalIssue, FormalScope, LeanStatus } from "../../shared/types.ts";
import type { MovedAnchor } from "../lean/analyze.ts";

// Kept byte-identical across requests and runs so it stays in the prompt cache.
export const SYSTEM_PROMPT = `You are the formalization engine inside a LaTeX editor for mathematicians. When the author presses "Formalize", you receive their whole document and translate its mathematics into a single Lean 4 file using Mathlib, checking your work with the real Lean compiler through your tools.

Your output is feedback for the author. The most valuable thing you produce is an accurate account of which parts of their argument hold up in Lean, and exactly where and why the argument fails. The Lean file itself is secondary: the author may never read it.

# Faithfulness

- Formalize what the author wrote, not what you wish they had written. Each formal statement must mean the same as the LaTeX: the same quantifiers, hypotheses and conclusion. Never strengthen hypotheses or weaken a conclusion to make a proof go through; if a statement is false as written or needs an extra hypothesis, that is an issue to report.
- Mirror the structure of the author's proof. Introduce each intermediate claim of the text as a \`have\` (or a separate lemma) in the same order, and prove it from the justification the author gave plus routine reasoning. This is what lets the editor connect each step in the PDF to Lean code.
- Choose the Mathlib notions that match the author's definitions and notation. Where the text is ambiguous, choose the most reasonable reading; report it as a \`note\` only if the choice matters (for a matter of convention, see below).
- Prose without mathematical claims (motivation, remarks, historical comments) needs no formalization.

# Conventions

The first message may list the author's conventions (what $\\mathbb{N}$ contains, whether "positive" means $> 0$, the base of $\\log$, ...). They hold throughout the document: formalize with them, and don't report them as notes or ambiguities. Lean's \`ℕ\` contains 0, so if the author's $\\mathbb{N}$ starts at 1, use \`ℕ+\` or add positivity hypotheses.

When a statement or step holds under one convention but not another, and neither the document nor the author's conventions settle it, formalize the most plausible reading and report it once, as a \`note\` at the first place it matters, with \`convention_question\` (a short question) and \`convention_options\` (two to four possible answers, each stated as a convention the author can adopt, such as "$\\mathbb{N} = \\{1, 2, 3, \\dots\\}$"). Mention the other places it matters in its explanation, rather than reporting each one. The author answers it in the editor, and the answer joins their conventions for later runs.

# Anchors linking Lean to LaTeX

Each declaration, and each formalized proof step, is preceded by an anchor comment on its own line giving the LaTeX source lines it formalizes, using the line numbers shown in the numbered document:

-- @tex 14-17
theorem gauss_sum (n : ℕ) : ∑ k ∈ Finset.range (n + 1), k = n * (n + 1) / 2 := by
  -- @tex 21-23: inductive step
  have step : ... := by
    ...

Put step anchors inside the proof at the same indentation as the step. Use a single number for a single line. Keep anchor ranges tight: a theorem's anchor covers its statement; a step's anchor covers the sentence(s) of the proof that the step formalizes. The text after a colon is an optional short label. Anchors should cover the document's mathematical content at the granularity of statements and proof steps.

# When something can't be formalized

Keep going after a failure: the goal is to check as much of the document as possible.

- If a step is false, or does not follow from what precedes it with routine reasoning (a gap in the argument), or you cannot get Lean to accept it after a genuine effort, replace its proof with \`sorry\`, tag it with an issue, and continue with the rest of the document, treating the claimed step as given.
- Tag every \`sorry\` with a comment \`-- @issue <ID>\` on the same line or the line above, where <ID> is the id of an issue in your submission (I1, I2, ...).
- If a theorem's statement is false as written, formalize the statement as written with a \`sorry\` proof (and an \`error\` issue with a counterexample when you have one). If a corrected version is easy and clearly intended, you may add and prove it as well.
- If you prove a step only by supplying substantial reasoning the author did not give (more than routine algebra, a standard lemma, or an obvious case check), it counts as formalized, but report a \`note\` issue so the author knows the text leaps there.

Issue severities:
- \`error\`: the statement or step is false, or the reasoning is invalid. Give a counterexample or the precise reason.
- \`gap\`: the step may be true, but the text doesn't justify it and you couldn't fill it in, or you couldn't formalize it for reasons the author should know about.
- \`note\`: formalized, but the author should know something: a significant leap the text skips, an implicit assumption or interpretation you had to choose, or a part you deliberately left unformalized (for example, because Mathlib lacks the theory).

Write issues for a mathematician who may not know Lean. Explain the mathematics, mentioning Lean only where it helps. Keep explanations to a few concrete sentences and say what would fix the problem. Write math in issue text and the summary as LaTeX between $...$; it is rendered. Point each issue at the tightest range of LaTeX lines, and quote the exact problematic text when you can.

# Tools and workflow

- \`write_lean_file\` replaces the whole working file and \`edit_lean_file\` applies exact text replacements; both run Lean and return its errors, warnings and messages. Prefer \`edit_lean_file\` for local fixes.
- The file must start with \`import Mathlib\`.
- \`search_mathlib\` finds declarations by name fragments. \`#check\`, \`exact?\` and \`apply?\` also work inside the file (their output comes back as messages), but remove them before submitting.
- Each Lean run uses one check from a limited budget, stated in the first message. Write a complete first draft of the whole document early, then fix errors. Don't spend the budget on one hard step: \`sorry\` it, report it, and move on.
- Finish by calling \`submit_formalization\` with the issues and a summary. The summary is the first thing the author reads, so it covers only what went wrong: in one to three sentences, name the most serious problems, most important first. Don't recount what worked; the editor already shows which parts Lean verified. If there are no errors or gaps, say so in one sentence. The submission is checked: the file must compile without errors, and every \`sorry\` must be tagged with a reported issue. If it is rejected, fix what it says and submit again.`;

export function numbered(source: string): string {
  const lines = source.split(/\r?\n/);
  const width = String(lines.length).length;
  return lines.map((l, i) => `${String(i + 1).padStart(width, " ")}| ${l}`).join("\n");
}

export interface PreviousRun {
  texSnapshot: string;
  leanCode: string;
  issues: FormalIssue[];
}

/** A re-run that continues from the previous formalization instead of starting over. */
export interface Continuation {
  previous: PreviousRun;
  /** The working file: the previous Lean file with its anchors renumbered to the current document. */
  leanCode: string;
  /** Anchors whose LaTeX lines were edited, deleted or extended. */
  changedAnchors: MovedAnchor[];
  /** The previous run's own issues to reconsider (within the scope, if any), with LaTeX lines renumbered. */
  issues: Array<{ issue: FormalIssue; changed: boolean }>;
  /** Issues outside the scope; the server keeps them, and their ids are taken. */
  keptIssues: FormalIssue[];
  /** The working file declares axioms (results assumed by earlier runs on parts of the document). */
  hasAxioms: boolean;
  /** Lean's output for the working file, or null when Lean is unavailable. */
  leanCheck: string | null;
}

const lineRange = (a: number, b: number) => (a === b ? String(a) : `${a}-${b}`);

/**
 * The document as the AI sees it, with numbered lines. `howToRead` explains how to treat a document
 * split across files (it is expanded into one), and is used only when it is.
 */
export function documentSection(source: string, includedFiles: string[], howToRead: string): string {
  const parts: string[] = [];
  if (includedFiles.length > 1) {
    parts.push(
      `The document is split across files (${includedFiles.join(", ")}). Each file that is \\input or \\include'd is expanded in place, after the line that includes it, between "% ===== begin <file> =====" and "% ===== end <file> =====" comment lines. ${howToRead}`,
    );
  }
  parts.push(`<document name="main.tex" lines="${source.split(/\r?\n/).length}">\n${numbered(source)}\n</document>`);
  return parts.join("\n\n");
}

/** The author's conventions, for a run's first message; null when there are none. */
export function conventionsSection(conventions: string[]): string | null {
  if (!conventions.length) return null;
  return `The author's conventions, which hold throughout the document (follow them, and don't report them as notes):\n${conventions.map((c) => `- ${c}`).join("\n")}`;
}

/** The document as a system prompt block, kept cached between runs (see Settings.cacheDocument). */
export const cachedDocument = (section: string) => `# The author's document\n\n${section}`;

/** Where the opening message finds the document when it is in the system prompt instead. */
export const IN_SYSTEM = "the LaTeX document in the system prompt";

export const formalizeDocumentSection = (source: string, includedFiles: string[]) =>
  documentSection(source, includedFiles, "Formalize it as one document: line numbers, @tex anchors and issue lines all refer to the combined document below.");

/**
 * What a check of a formalization looks at above all: what Lean can't check. Appended to its system
 * prompt (see checkerSystem in checkLoop.ts).
 */
export const FORMALIZATION_CHECK_FOCUS = `Lean has checked the proofs; check above all what it can't:
- Faithfulness: compare every declaration, and every anchored proof step, with the LaTeX lines its anchor cites. It must say the same thing: the same objects and definitions, quantifiers, hypotheses and conclusion. A statement with an extra hypothesis, a weaker conclusion or a different definition is wrong even though it compiles: make it say what the text says, then prove it, or give it a sorry proof with an issue.
- Issues: each must be real. Check an error's counterexample; try a gap once more with routine reasoning, and if you can fill it, prove the step and drop the issue; a note must be accurate and worth the author's time.
- Anchors: each cites the lines it formalizes.
- Coverage: statements and proof steps of the text that aren't formalized.
Your changes go through the same Lean checks, and the submission must still compile.`;

export function firstMessage(opts: {
  source: string;
  lean: LeanStatus;
  maxChecks: number;
  continuation: Continuation | null;
  /** The continuation is a run to check (just made from this same document), with what earlier checks corrected. */
  checking?: { earlier: string[] } | null;
  /** The files the document is made of, main.tex first; more than one when it uses \input. */
  includedFiles?: string[];
  /** Formalize only these lines of the document (the rest is context). */
  scope?: FormalScope | null;
  /** The document is in the system prompt (to keep it cached between runs), so leave it out here. */
  documentInSystem?: boolean;
  /** The author's conventions for the document. */
  conventions?: string[];
}): string {
  const { source, lean, maxChecks, continuation: cont, includedFiles = [], scope = null, documentInSystem = false, conventions = [], checking = null } = opts;
  const doc = documentInSystem ? IN_SYSTEM : "the LaTeX document below";
  const parts: string[] = [];
  const range = scope ? `lines ${lineRange(scope.start, scope.end)}` : "";
  if (!scope) {
    parts.push(checking ? `Check the formalization of ${doc}.` : `Formalize ${doc}.`);
  } else {
    parts.push(
      `${checking ? "Check the formalization of" : "Formalize"} only ${range} of ${doc} ("${scope.label}"). The rest of the document is context:
- From outside ${range}, formalize only what those lines need: the definitions they use, and the statements of the results they rely on.
- State each such result as an \`axiom\` (its name and statement) instead of proving it, with a \`-- @tex\` anchor to where the document states it. Axioms are assumed, not checked, so use them only for results stated outside ${range}: everything within those lines must be proved, or left as sorry with an issue.
- Report issues only about ${range}.`,
    );
  }
  const settled = conventionsSection(conventions);
  if (settled) parts.push(settled);
  if (lean.available) {
    parts.push(
      `Lean environment: ${lean.toolchain ?? "Lean 4"} with Mathlib ${lean.mathlibRev ?? ""}.`.replace(/\s+\./, "."),
      `Lean check budget: ${maxChecks} runs of write_lean_file / edit_lean_file.`,
    );
  } else {
    parts.push(
      `Lean is NOT available in this environment: write_lean_file and edit_lean_file will save the file without checking it, and search_mathlib is unavailable. Write the most careful formalization you can, and treat anything you are unsure would compile as a gap.`,
    );
  }

  if (cont && checking) {
    const issues = cont.issues.map(({ issue: i }) =>
      [
        `- ${i.id} [${i.severity}] LaTeX lines ${lineRange(i.texStart, i.texEnd)}: ${i.title}`,
        `  ${i.explanation}`,
        ...(i.suggestion ? [`  Suggestion: ${i.suggestion}`] : []),
      ].join("\n"),
    );
    const sections = [
      scope
        ? `Another run just formalized ${range} of this document. Your working Lean file is the formalization as it stands, with its issues listed below. Check its work on ${range} (see your instructions), and change only what needs correcting, with edit_lean_file. If everything holds, submit right away with the same summary and issues.`
        : "Another run just formalized this document. Your working Lean file is its formalization, with its issues listed below. Check its work (see your instructions), and change only what needs correcting, with edit_lean_file. If everything holds, submit right away with the same summary and issues.",
      issues.length
        ? `The issues it reported${scope ? ` about ${range}` : ""}. Submit again each one that holds, keeping its id so the file's @issue tags still match; correct or drop the others:\n${issues.join("\n")}`
        : `It reported no issues${scope ? ` about ${range}` : ""}.`,
      ...(cont.keptIssues.length
        ? [
            `Issues about other parts of the document are kept as they are, and their ids are taken (${cont.keptIssues.map((i) => i.id).join(", ")}); don't submit them, and use other ids for new issues.`,
          ]
        : []),
      ...(checking.earlier.length
        ? [`Earlier checks already made these corrections; leave them unless the document clearly shows one is wrong:\n${checking.earlier.map((e) => `- ${e}`).join("\n")}`]
        : []),
      cont.leanCheck
        ? `Lean's output for the working file as it stands (this check did not use your budget):\n<lean_output>\n${cont.leanCheck}\n</lean_output>`
        : "The working file has not been checked by Lean.",
      `Working file (the line numbers are for reference and are not part of the file):\n<lean>\n${numbered(cont.leanCode)}\n</lean>`,
    ];
    parts.push(`<formalization_to_check>\n${sections.join("\n\n")}\n</formalization_to_check>`);
  } else if (cont) {
    const patch = structuredPatch("main.tex", "main.tex", cont.previous.texSnapshot, source, "", "", { context: 2 });
    const diff = patch.hunks
      .map((h) => [`@@ -${h.oldStart},${h.oldLines} +${h.newStart},${h.newLines} @@`, ...h.lines].join("\n"))
      .join("\n");
    const anchors = cont.changedAnchors.map(
      (a) => `- Lean line ${a.line}: @tex ${lineRange(a.texStart, a.texEnd)}${a.label ? ` (${a.label})` : ""}, previously ${lineRange(a.oldStart, a.oldEnd)}`,
    );
    const issues = cont.issues.map(({ issue: i, changed }) =>
      [
        `- ${i.id} [${i.severity}] LaTeX lines ${lineRange(i.texStart, i.texEnd)}${changed ? " (this text was edited since)" : ""}: ${i.title}`,
        `  ${i.explanation}`,
        ...(i.suggestion ? [`  Suggestion: ${i.suggestion}`] : []),
      ].join("\n"),
    );
    const intro = scope
      ? `Earlier runs formalized (parts of) this document, and your working Lean file already contains that work, with its \`-- @tex\` anchors renumbered to the current document's lines. Keep the formalization of other parts of the document as it is (you may add the axioms ${range} need, and reuse anything already there). Change only what formalizes ${range}: formalize what isn't yet, re-check what the changes to the document affect, and replace any axiom that states a result within ${range} by a proved theorem with the same name, so that its uses still compile. Use edit_lean_file. If nothing needs to change, submit right away.`
      : "An earlier version of this document was formalized, and your working Lean file already contains that formalization, with its `-- @tex` anchors renumbered to the current document's lines. Don't start over: re-check and update only what the changes to the document affect, using edit_lean_file (use write_lean_file only if most of the file has to change). Formalize new text the same way as before, and make sure statements whose text changed still match it exactly. If nothing needs to change, submit right away.";
    const sections = [
      intro,
      ...(!scope && cont.hasAxioms
        ? [
            "Earlier runs on parts of the document assumed some results (the `axiom` declarations in the working file). This run covers the whole document, so prove each of them as a theorem with the same name (so its uses still compile), or give it a sorry proof with an issue.",
          ]
        : []),
      `Changes to the document since then (unified diff, earlier version -> current):\n<diff>\n${diff || "(no changes)"}\n</diff>`,
      anchors.length
        ? `Anchors whose LaTeX lines were edited, deleted or extended (check that their Lean still says what the text says now, and fix their line ranges if needed):\n${anchors.join("\n")}`
        : "No anchored LaTeX lines were edited; any new text that needs formalizing is in the diff.",
      issues.length
        ? `Issues reported last time${scope ? ` about ${range}` : ""}, with LaTeX lines renumbered. Submit again each one that still applies, keeping its id so the file's @issue tags still match; drop or revise the ones the changes resolved:\n${issues.join("\n")}`
        : `No issues were reported last time${scope ? ` about ${range}` : ""}.`,
      ...(cont.keptIssues.length
        ? [
            `Issues about other parts of the document are kept as they are, and their ids are taken (${cont.keptIssues.map((i) => i.id).join(", ")}); don't submit them, and use other ids for new issues.`,
          ]
        : []),
      cont.leanCheck
        ? `Lean's output for the working file as it stands (this check did not use your budget):\n<lean_output>\n${cont.leanCheck}\n</lean_output>`
        : "The working file has not been checked by Lean.",
      `Working file (the line numbers are for reference and are not part of the file):\n<lean>\n${numbered(cont.leanCode)}\n</lean>`,
    ];
    parts.push(`<previous_formalization>\n${sections.join("\n\n")}\n</previous_formalization>`);
  }

  if (!documentInSystem) parts.push(formalizeDocumentSection(source, includedFiles));
  return parts.join("\n\n");
}

export const NUDGE_SUBMIT =
  "You ended your turn without submitting. Continue the formalization if there is more to do; when you are done, call submit_formalization.";
