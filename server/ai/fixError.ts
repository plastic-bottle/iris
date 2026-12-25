// Asking the AI how to fix an error or warning from the compile log. The author picks it in the Log
// tab and may say what they were trying to do; the AI reads the document and the log around the
// problem and answers with the cause and the fix. Its fix is tried by compiling a copy of the project
// (sent back when the problem stays), and fresh conversations then check the answer until one changes
// nothing (a FixSession with `checking`, run by formalizer.ts). Nothing is stored.
import { z } from "zod";
import type { CompileDiagnostic, CompileResult, FixAnswer, RunStats, Settings } from "../../shared/types.ts";
import type { FixTrial, TextEdit } from "../latex/tryCompile.ts";
import type { AgentSession, AgentSpec, RunHooks, ToolOutcome } from "./agent.ts";
import { changeLines, changesField, changesSchema, checkerSystem, earlierChecks } from "./checkLoop.ts";
import { documentSection, numbered } from "./prompt.ts";

export const FIX_SYSTEM_PROMPT = `You help a mathematician fix a problem LaTeX reported when compiling their document. They clicked an error or warning in the compile log of their LaTeX editor and asked how to fix it, and may have said what they were trying to do.

The document compiles with Tectonic (a self-contained TeX engine based on XeTeX, which downloads packages as they are needed), with BibTeX for bibliographies. Shell escape is off.

# Finding the cause

Read the message, the compiler's output around it, and the document around the line it points to. LaTeX reports where it noticed the problem, which can be well after the cause: an unclosed brace, \`$\` or environment, a missing \`\\usepackage\` in the preamble, a bad \`\\newcommand\`, or a fragile command in a moving argument. When the author says what they were trying to do, the fix should do that; if it needs another approach (a different command or package), say so and show it. If a warning is harmless, say so, and how to silence it if they want to.

# Answering

Call \`submit_answer\` once, with:
- \`answer\`: for the author, short and concrete: what's wrong, in a sentence or two of plain words, then exactly what to change, with the corrected LaTeX in a fenced code block (\`\`\`latex). Show only the lines that change, enough to find them, and say where they go if they are new (for example a \`\\usepackage\` in the preamble). Don't explain LaTeX basics they didn't ask about.
- \`start_line\` and \`end_line\`: the lines of the combined document your fix changes, when it changes the document, using the line numbers shown in it.
- \`edits\`: when the fix changes the document, the same change as exact replacements: each \`old_text\` copied exactly from the combined document (without the line numbers), with enough of it to occur only once, and its \`new_text\`. The fix is tried by compiling a copy of the project with these edits; if the problem stays, you'll be told what LaTeX reports.

Your answer is rendered: $...$ shows as typeset math, so put any LaTeX source in \`backticks\` or a code block, never bare.`;

const ANSWER_DESCRIPTION =
  "For the author: the cause in plain words, then exactly what to change, with the corrected LaTeX in a ```latex code block. LaTeX source goes in backticks or code blocks; $...$ is rendered as math.";
const EDITS_DESCRIPTION =
  "When the fix changes the document: the change as exact replacements in the combined document, each old_text copied exactly (without line numbers) and occurring once.";

const SubmitAnswer = z.object({
  answer: z.string().describe(ANSWER_DESCRIPTION),
  start_line: z.number().int().optional().describe("First line of the combined document the fix changes, if it changes the document."),
  end_line: z.number().int().optional().describe("Last line of the combined document the fix changes."),
  edits: z
    .array(z.object({ old_text: z.string(), new_text: z.string() }))
    .optional()
    .describe(EDITS_DESCRIPTION),
});

const ANSWER_PROPERTIES = {
  answer: { type: "string", description: ANSWER_DESCRIPTION },
  start_line: { type: "integer", description: "First line of the combined document the fix changes, if it changes the document." },
  end_line: { type: "integer", description: "Last line of the combined document the fix changes." },
  edits: {
    type: "array",
    description: EDITS_DESCRIPTION,
    items: { type: "object", properties: { old_text: { type: "string" }, new_text: { type: "string" } }, required: ["old_text", "new_text"] },
  },
};

export const FIX_SPEC: AgentSpec = {
  system: FIX_SYSTEM_PROMPT,
  tools: [
    {
      name: "submit_answer",
      description: "Give the author your answer: what causes the problem and how to fix it. Call it once.",
      input: SubmitAnswer,
      schema: { type: "object", properties: ANSWER_PROPERTIES, required: ["answer"] },
      eager: true,
    },
  ],
  nudge: "You ended your turn without answering. Call submit_answer with your answer.",
};

// Checking an answer: the same instructions, the answer to check, and the same tool with what it corrected.
const SubmitChecked = SubmitAnswer.extend({ changes: changesField });

export const FIX_CHECK_SPEC: AgentSpec = {
  ...FIX_SPEC,
  system: checkerSystem(
    FIX_SYSTEM_PROMPT,
    "submit_answer",
    "answer (with its lines and edits)",
    "Check that the cause it names is the real one (read the message, the log and the document), that the fix does what the author wanted, and that the edits make the change the answer shows. You're told whether compiling a copy of the project with the edits made the problem go away.",
  ),
  tools: [
    {
      ...FIX_SPEC.tools[0],
      description: "Give the answer, corrected, with what you corrected. Call it once.",
      input: SubmitChecked,
      schema: { type: "object", properties: { ...ANSWER_PROPERTIES, changes: changesSchema }, required: ["answer"] },
    },
  ],
  nudge: "You ended your turn without answering. Call submit_answer with the answer, corrected.",
};

export interface FixQuestion {
  /** The compiled document: main.tex with its \input files expanded. Line numbers refer to it. */
  source: string;
  /** The files it is made of, main.tex first. */
  includedFiles: string[];
  diagnostic: CompileDiagnostic;
  /** The compiler's output around the problem. */
  log: string;
  /** The file the problem is in, when that isn't part of the document (a .bib file, say). */
  otherFile: { path: string; text: string } | null;
  /** What the author was trying to do, in their words; may be empty. */
  note: string;
}

const MAX_LOG = 8000;
const MAX_OTHER_FILE = 100_000;

/**
 * The question about problem `d` of `compile`: the log around it, and the file it's in when that
 * isn't part of the document (read with `readFile`, which returns null for files it can't read).
 */
export function fixQuestion(
  compile: CompileResult,
  d: CompileDiagnostic,
  note: string,
  includedFiles: string[],
  readFile: (path: string) => string | null,
): FixQuestion {
  const text = d.file && !includedFiles.includes(d.file) ? readFile(d.file) : null;
  return {
    source: compile.source,
    includedFiles,
    diagnostic: d,
    log: logAround(compile.log, d.message),
    otherFile: text !== null && d.file ? { path: d.file, text: text.slice(0, MAX_OTHER_FILE) } : null,
    note: note.trim(),
  };
}

/** The lines of `log` around the places the message's first line appears (the engine's output, then main.log). */
export function logAround(log: string, message: string): string {
  const lines = log.split(/\r?\n/);
  const first = message.split("\n")[0].trim();
  const hits: number[] = [];
  lines.forEach((l, i) => {
    if (first && l.includes(first) && !hits.some((h) => i - h < 30)) hits.push(i);
  });
  if (!hits.length) return lines.slice(-40).join("\n").slice(-MAX_LOG);
  const parts = hits.slice(0, 3).map((i) => lines.slice(Math.max(0, i - 8), i + 22).join("\n"));
  return parts.join("\n[…]\n").slice(0, MAX_LOG);
}

/** What trying a fix came to: whether it worked, why its edits can't be made, or null when it can't be tried. */
export type TryFix = (edits: TextEdit[]) => Promise<FixTrial | { error: string } | null>;

/** How many times an answer whose edits can't be made, or whose fix didn't work, is sent back. */
const MAX_TRIES = 2;

export class FixSession implements AgentSession<FixAnswer> {
  readonly spec: AgentSpec;
  readonly started = Date.now();
  readonly maxTurns = 6;
  readonly stats: RunStats;
  accepted: FixAnswer | null = null;
  /** The accepted answer's edits. */
  edits: TextEdit[] = [];
  /** When checking an answer: what the check corrected, in its words. */
  changes: string[] = [];
  private sentBack = 0;

  constructor(
    readonly opts: {
      question: FixQuestion;
      settings: Settings;
      hooks: RunHooks;
      /** Tries a fix's edits on a copy of the project; without it, fixes aren't tried. */
      tryFix?: TryFix;
      /** Check this answer (to the same question) instead of writing one. */
      checking?: { answer: FixAnswer; edits: TextEdit[]; earlier: string[] };
    },
  ) {
    this.spec = opts.checking ? FIX_CHECK_SPEC : FIX_SPEC;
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

  cachedContext(): string | null {
    return null;
  }

  async openingMessage(): Promise<string> {
    const { source, includedFiles, diagnostic: d, log, otherFile, note } = this.opts.question;
    const where = d.flatLine
      ? ` at line ${d.flatLine} of the combined document${d.file && d.line ? ` (line ${d.line} of ${d.file})` : ""}`
      : d.file
        ? ` in ${d.file}${d.line ? `, line ${d.line}` : ""}`
        : d.line
          ? ` at line ${d.line} of main.tex`
          : "";
    const parts = [
      `LaTeX reported this ${d.severity}${where} when the author compiled the document below:\n<message>\n${d.message}\n</message>`,
      `The compiler's output around it:\n<log>\n${log}\n</log>`,
      note ? `What the author was trying to do, in their words:\n<note>\n${note}\n</note>` : "The author didn't say what they were trying to do.",
    ];
    if (otherFile) parts.push(`The problem is in ${otherFile.path}, which isn't part of the document:\n<file name="${otherFile.path}">\n${numbered(otherFile.text)}\n</file>`);
    parts.push(documentSection(source, includedFiles, "Line numbers in your answer refer to the combined document below."));
    const checking = this.opts.checking;
    if (checking) {
      const a = checking.answer;
      const tried =
        a.tested === "fixed"
          ? "Compiling a copy of the project with its edits made the problem go away, without new errors."
          : a.tested === "not-fixed"
            ? "Compiling a copy of the project with its edits did not make the problem go away (or caused new errors)."
            : "Its fix wasn't tried by compiling (it doesn't change the document, or LaTeX isn't available).";
      parts.push(
        `The answer to check:\n<answer>\n${JSON.stringify({ answer: a.answer, start_line: a.start, end_line: a.end, edits: checking.edits }, null, 2)}\n</answer>\n${tried}`,
      );
      const earlier = earlierChecks(checking.earlier);
      if (earlier) parts.push(earlier);
      parts.push("Check the answer.");
    } else {
      parts.push("How do they fix it?");
    }
    return parts.join("\n\n");
  }

  async callTool(name: string, input: unknown): Promise<ToolOutcome<FixAnswer>> {
    if (name !== "submit_answer") return { content: `Unknown tool ${name}`, isError: true };
    const parsed = (this.opts.checking ? SubmitChecked : SubmitAnswer).safeParse(input);
    if (!parsed.success) return { content: JSON.stringify({ INVALID_JSON: JSON.stringify(input) }), isError: true };
    const answer = parsed.data.answer.trim();
    if (!answer) return { content: "The answer is empty; call submit_answer with your answer.", isError: true };
    // Try the fix; an answer whose edits can't be made, or whose fix doesn't work, goes back (a few times).
    const edits = (parsed.data.edits ?? []).filter((e) => e.old_text);
    let tested: FixAnswer["tested"];
    if (edits.length && this.opts.tryFix) {
      this.opts.hooks.status("Trying the fix on a copy of the project…");
      const trial = await this.opts.tryFix(edits);
      const back = this.sentBack < MAX_TRIES;
      if (trial && "error" in trial) {
        if (back) {
          this.sentBack++;
          return { content: `The edits can't be made: ${trial.error} Correct them and submit the answer again.`, isError: true };
        }
      } else if (trial) {
        if (trial.outcome === "not-fixed" && back) {
          this.sentBack++;
          return {
            content: `A copy of the project was compiled with your edits, and the fix didn't work: ${trial.detail} Correct the fix (the answer and its edits) and submit again.`,
            isError: true,
          };
        }
        tested = trial.outcome;
      }
    }
    if (this.opts.checking) this.changes = changeLines((parsed.data as z.infer<typeof SubmitChecked>).changes);
    // Lines that aren't in the document are left out rather than sent back: the answer is what matters.
    const start = parsed.data.start_line ?? parsed.data.end_line;
    const end = parsed.data.end_line ?? parsed.data.start_line;
    const lines = this.opts.question.source.split(/\r?\n/).length;
    const valid = start !== undefined && end !== undefined && start >= 1 && end >= start && end <= lines;
    this.edits = edits;
    this.stats.durationMs = Date.now() - this.started;
    this.accepted = { answer, ...(valid ? { start, end } : {}), ...(tested ? { tested } : {}), stats: { ...this.stats } };
    return { content: "Answer received. You're done; end your turn.", result: this.accepted };
  }

  updateStats(patch: Partial<RunStats>) {
    Object.assign(this.stats, patch, { durationMs: Date.now() - this.started });
    this.opts.hooks.stats({ ...this.stats });
  }

  /** An answer cut short is no answer. */
  async partialResult(): Promise<FixAnswer | null> {
    return null;
  }
}
