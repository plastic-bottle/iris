// The issue fields the AI submits, shared by formalization and quick review.
import { z } from "zod";
import type { FormalIssue } from "../../shared/types.ts";

const CONVENTION_QUESTION = String.raw`Only for a note about a convention that neither the document nor the author's conventions settle: the question for the author, e.g. "Does $\mathbb{N}$ include 0?"`;
const CONVENTION_OPTIONS = String.raw`With convention_question: two to four possible answers, each stated as a convention the author can adopt, e.g. "$\mathbb{N} = \{0, 1, 2, \dots\}$"`;

export const ISSUE_FIELDS = {
  severity: z.enum(["error", "gap", "note"]),
  title: z.string().min(1).describe("A short headline, under ten words."),
  explanation: z.string(),
  suggestion: z.string().optional().describe("Optional: how the author could fix it."),
  tex_start_line: z.number().int(),
  tex_end_line: z.number().int(),
  quote: z
    .string()
    .optional()
    .describe("Optional: the exact problematic excerpt of the LaTeX source within those lines, copied verbatim (under 200 characters)."),
  convention_question: z.string().optional().describe(CONVENTION_QUESTION),
  convention_options: z.array(z.string()).optional().describe(CONVENTION_OPTIONS),
};

/** The same fields as JSON schema properties, for the API. */
export const ISSUE_PROPERTIES = {
  severity: { type: "string", enum: ["error", "gap", "note"] },
  title: { type: "string", description: "A short headline, under ten words." },
  explanation: { type: "string" },
  suggestion: { type: "string", description: "Optional: how the author could fix it." },
  tex_start_line: { type: "integer" },
  tex_end_line: { type: "integer" },
  quote: {
    type: "string",
    description: "Optional: the exact problematic excerpt of the LaTeX source within those lines, copied verbatim (under 200 characters).",
  },
  convention_question: { type: "string", description: CONVENTION_QUESTION },
  convention_options: { type: "array", items: { type: "string" }, description: CONVENTION_OPTIONS },
};

export const ISSUE_REQUIRED = ["severity", "title", "explanation", "tex_start_line", "tex_end_line"];

export type IssueFields = z.infer<z.ZodObject<typeof ISSUE_FIELDS>>;

/** A submitted issue as stored, with its line range clamped to the document. */
export function toIssue(i: IssueFields, id: string, texLines: string[], leanLine?: number): FormalIssue {
  const start = i.tex_start_line;
  const end = Math.min(Math.max(i.tex_end_line, start), texLines.length);
  return {
    id,
    severity: i.severity,
    title: i.title.trim(),
    explanation: i.explanation.trim(),
    suggestion: i.suggestion?.trim() || undefined,
    texStart: start,
    texEnd: end,
    quote: validQuote(i.quote, texLines, start, end),
    leanLine,
    source: "model",
    convention: conventionOf(i),
  };
}

/** The convention question, if it has one and at least two distinct answers (at most four are kept). */
function conventionOf(i: IssueFields): FormalIssue["convention"] {
  const question = i.convention_question?.trim();
  const options = [...new Set((i.convention_options ?? []).map((o) => o.trim()).filter(Boolean))].slice(0, 4);
  return question && options.length >= 2 ? { question, options } : undefined;
}

/** The quote, if it really occurs in those lines (whitespace-insensitive). */
function validQuote(quote: string | undefined, texLines: string[], start: number, end: number): string | undefined {
  if (!quote?.trim()) return undefined;
  const norm = (s: string) => s.replace(/\s+/g, " ").trim();
  const region = norm(texLines.slice(start - 1, end).join("\n"));
  const q = norm(quote);
  return region.includes(q) ? q : undefined;
}
