// Writing LaTeX from an image: the author pastes a screenshot (of a paper, a book, slides, handwriting)
// and the AI transcribes it into LaTeX for their document, using the macros and environments their
// preamble defines. The LaTeX is compiled after the preamble (sent back when it has errors), but no other
// conversation checks it. Nothing is stored.
import { z } from "zod";
import { loadedPackages } from "../../shared/preamble.ts";
import { stripComment } from "../../shared/flatten.ts";
import type { ImageLatex, RunStats, Settings } from "../../shared/types.ts";
import type { AgentSession, AgentSpec, Opening, OpeningImage, RunHooks, ToolOutcome } from "./agent.ts";

export const IMAGE_SYSTEM_PROMPT = `You write LaTeX from images for a mathematician working in a LaTeX editor. They took a screenshot or a photo (of a paper, a book, slides, a blackboard, handwritten notes, a web page) and want LaTeX that reproduces it, to paste into their document.

# Transcribing

Reproduce what the image shows, faithfully: the same words, formulas, symbols, structure and emphasis. Don't paraphrase, summarize, complete or correct it; if something looks like a mistake, transcribe it as it is and mention it in the notes. Leave out what isn't content: running heads, page and line numbers, and anything around the screenshot (menus, buttons, window borders). If the author's note says which part they want, or how to write it, do that.

- Math: inline formulas in $...$; displayed ones in \\[...\\], or in the environment that fits: align for aligned or multi-line derivations, gather, cases, matrices (pmatrix, bmatrix, ...). Where the image numbers a display, use a numbered environment (equation, align); elsewhere an unnumbered one (\\[...\\], align*). Don't copy the image's numbers with \\tag unless the author asks.
- Theorems, lemmas, definitions, proofs, remarks: the environments the preamble defines, by their names there (\\begin{theorem}, \\begin{proof}, ...), without the image's numbers, which LaTeX makes itself; a name like "(Hahn–Banach)" goes in brackets: \\begin{theorem}[Hahn–Banach]. For a kind the preamble doesn't define, use the obvious name and say in the notes that it needs a \\newtheorem.
- Macros: when the preamble defines a command for something (say \\R for \\mathbb{R}, or \\abs), use it; otherwise standard commands. Don't define macros in your answer.
- Text: ordinary paragraphs, \\emph for italics, \\textbf for bold, \\section and the like only for headings the image shows, and itemize or enumerate for lists.
- Tables in tabular; commutative diagrams in tikz-cd. A figure or plot you can't reasonably reproduce becomes a comment saying what it shows (% Figure: ...).
- Handwriting or a blurry image: read it as a mathematician would, from context, and say in the notes what you guessed.

Use standard packages (amsmath, amssymb, amsthm, mathtools, tikz-cd, ...). Your LaTeX goes into the body of the author's document: never write a preamble, \\documentclass or \\begin{document}.

# Answering

Call \`submit_latex\` once, with:
- \`latex\`: the LaTeX, ready to paste.
- \`packages\`: the packages it needs that the preamble doesn't load, by name (say "tikz-cd"); empty when there are none.
- \`notes\`: for the author, only when needed, in a sentence or two: what you couldn't read or guessed, what you left out, a definition it needs. Empty otherwise. Notes are rendered: $...$ shows as typeset math, so put LaTeX source in \`backticks\`.`;

const LATEX_DESCRIPTION = "The LaTeX for the image, ready to paste into the body of the document: no preamble, \\documentclass or \\begin{document}.";
const PACKAGES_DESCRIPTION = 'Packages the LaTeX needs that the preamble doesn\'t load, by name (say "tikz-cd"). Empty when there are none.';
const NOTES_DESCRIPTION =
  "For the author, only when needed: what you couldn't read or guessed, what you left out, a definition it needs. Empty otherwise. LaTeX source in `backticks`; $...$ is rendered as math.";

const SubmitLatex = z.object({
  latex: z.string().describe(LATEX_DESCRIPTION),
  packages: z.array(z.string()).optional().describe(PACKAGES_DESCRIPTION),
  notes: z.string().optional().describe(NOTES_DESCRIPTION),
});

export const IMAGE_SPEC: AgentSpec = {
  system: IMAGE_SYSTEM_PROMPT,
  tools: [
    {
      name: "submit_latex",
      description: "Give the author the LaTeX for the image. Call it once.",
      input: SubmitLatex,
      schema: {
        type: "object",
        properties: {
          latex: { type: "string", description: LATEX_DESCRIPTION },
          packages: { type: "array", items: { type: "string" }, description: PACKAGES_DESCRIPTION },
          notes: { type: "string", description: NOTES_DESCRIPTION },
        },
        required: ["latex"],
      },
      eager: true,
    },
  ],
  nudge: "You ended your turn without answering. Call submit_latex with the LaTeX for the image.",
};

/** Whether LaTeX compiles after the document's preamble, and its errors; null when that can't be told. */
export type TryLatex = (latex: string, packages: string[]) => Promise<{ compiles: boolean; errors: string[] } | null>;

/** How many times LaTeX that doesn't compile is sent back. */
const MAX_TRIES = 2;

export interface ImageQuestion {
  image: OpeningImage;
  /** The document's preamble (with \input files expanded), for its macros and environments; "" if it has none. */
  preamble: string;
  /** What the author wants from the image, in their words; may be empty. */
  note: string;
}

const MAX_PREAMBLE = 30_000;

export class ImageLatexSession implements AgentSession<ImageLatex> {
  readonly spec = IMAGE_SPEC;
  readonly started = Date.now();
  readonly maxTurns = 6;
  readonly stats: RunStats;
  accepted: ImageLatex | null = null;
  private sentBack = 0;

  constructor(
    readonly opts: {
      question: ImageQuestion;
      settings: Settings;
      hooks: RunHooks;
      /** Compiles LaTeX after the document's preamble; without it, LaTeX isn't compiled. */
      tryLatex?: TryLatex;
    },
  ) {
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

  async openingMessage(): Promise<Opening> {
    const { image, preamble, note } = this.opts.question;
    const parts = [
      note ? `The author wants the image above in LaTeX, and says:\n<note>\n${note}\n</note>` : "The author wants the image above in LaTeX. They didn't add instructions.",
      preamble.trim()
        ? `The preamble of their document (its macros and environments are yours to use):\n<preamble>\n${preamble.slice(0, MAX_PREAMBLE)}\n</preamble>`
        : "Their document has no preamble yet, so use standard commands and environments.",
      "Write the LaTeX for the image.",
    ];
    return { text: parts.join("\n\n"), images: [image] };
  }

  async callTool(name: string, input: unknown): Promise<ToolOutcome<ImageLatex>> {
    if (name !== "submit_latex") return { content: `Unknown tool ${name}`, isError: true };
    const parsed = SubmitLatex.safeParse(input);
    if (!parsed.success) return { content: JSON.stringify({ INVALID_JSON: JSON.stringify(input) }), isError: true };
    // A code fence around the whole answer is taken off.
    const latex = parsed.data.latex.trim().replace(/^```[a-z]*\n([\s\S]*?)\n?```$/i, "$1").trim();
    if (!latex) return { content: "The LaTeX is empty; call submit_latex with the LaTeX for the image.", isError: true };
    const code = latex.split("\n").map(stripComment).join("\n");
    if (/\\documentclass|\\begin\s*\{document\}/.test(code)) {
      return {
        content: "Leave out the preamble, \\documentclass and \\begin{document}: give only what goes in the body, and list the packages it needs in `packages`.",
        isError: true,
      };
    }
    // Packages the preamble already loads aren't needed; names that aren't package names are dropped.
    const loaded = loadedPackages(this.opts.question.preamble);
    const packages = [...new Set((parsed.data.packages ?? []).map((p) => p.trim()))].filter((p) => /^[A-Za-z][\w-]*$/.test(p) && !loaded.has(p));
    // Compile it after the preamble; LaTeX with errors goes back (a few times).
    let compiles: boolean | undefined;
    if (this.opts.tryLatex) {
      this.opts.hooks.status("Compiling the LaTeX…");
      const trial = await this.opts.tryLatex(latex, packages);
      if (trial && !trial.compiles && this.sentBack < MAX_TRIES) {
        this.sentBack++;
        return {
          content: `Your LaTeX was compiled after the document's preamble (with the packages you listed), and it has errors:\n- ${trial.errors.join("\n- ")}\nFix them and submit again.`,
          isError: true,
        };
      }
      compiles = trial?.compiles;
    }
    this.stats.durationMs = Date.now() - this.started;
    this.accepted = { latex, packages, notes: parsed.data.notes?.trim() ?? "", ...(compiles === undefined ? {} : { compiles }), stats: { ...this.stats } };
    return { content: "LaTeX received. You're done; end your turn.", result: this.accepted };
  }

  updateStats(patch: Partial<RunStats>) {
    Object.assign(this.stats, patch, { durationMs: Date.now() - this.started });
    this.opts.hooks.stats({ ...this.stats });
  }

  /** An answer cut short is no answer. */
  async partialResult(): Promise<ImageLatex | null> {
    return null;
  }
}
