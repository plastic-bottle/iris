// Types shared between the server and the browser client.

export interface ProjectInfo {
  id: string;
  name: string;
  createdAt: number;
  updatedAt: number;
  /** The author's conventions ("ℕ = {1, 2, 3, …}", ...), which every AI run follows. */
  conventions?: string[];
}

// ---------------------------------------------------------------------------
// LaTeX compilation
// ---------------------------------------------------------------------------

export interface CompileDiagnostic {
  severity: "error" | "warning";
  /** 1-based line, in main.tex unless `file` is set, when the engine reported one. */
  line: number | null;
  /** Project-relative path of another source file the problem is in (e.g. an \input file). */
  file?: string;
  /** The line in the compiled combined document (CompileResult.source), when it is part of it. */
  flatLine?: number;
  message: string;
}

export type FileKind = "tex" | "bib" | "text" | "image" | "pdf" | "binary";

/** A file in a project folder (main.tex, a .bib, \input files, figures, ...). */
export interface ProjectFile {
  /** Relative to the project folder, with forward slashes, e.g. `chapters/intro.tex`. */
  path: string;
  kind: FileKind;
  size: number;
  modifiedAt: number;
}

export interface CompileResult {
  ok: boolean;
  pdfAvailable: boolean;
  diagnostics: CompileDiagnostic[];
  log: string;
  durationMs: number;
  compiledAt: number;
  /**
   * The document that was compiled: main.tex with its \input files expanded (see shared/flatten.ts).
   * Needed to map line numbers across edits; diagnostics' `flatLine` and SyncTeX lines refer to it.
   */
  source: string;
}

/**
 * One typeset line ("row") of the PDF, from SyncTeX. Coordinates are PDF points measured
 * from the top-left corner of the page; `y` is the baseline.
 */
export interface SyncRow {
  page: number; // 1-based
  x: number;
  y: number;
  w: number;
  h: number; // height above baseline
  d: number; // depth below baseline
  /** Line of each SyncTeX node in this row in the combined document (CompileResult.source), in document order. */
  lines: number[];
  /** Horizontal position of each node (same indexing as `lines`). */
  xs: number[];
  /** Where the row's text ends (before any \parfillskip). */
  end: number;
}

export interface SyncData {
  rows: SyncRow[];
}

// ---------------------------------------------------------------------------
// Lean
// ---------------------------------------------------------------------------

export interface LeanDiagnostic {
  severity: "error" | "warning" | "info";
  /** 1-based line / 0-based column, like editors display them. */
  line: number;
  col: number;
  endLine: number;
  endCol: number;
  message: string;
}

export interface LeanStatus {
  available: boolean;
  projectPath: string | null;
  toolchain: string | null;
  mathlibRev: string | null;
  message: string;
}

// ---------------------------------------------------------------------------
// Formalization
// ---------------------------------------------------------------------------

export type IssueSeverity = "error" | "gap" | "note";

export interface FormalIssue {
  id: string;
  severity: IssueSeverity;
  title: string;
  explanation: string;
  suggestion?: string;
  /** 1-based, inclusive line range in the formalized LaTeX snapshot. */
  texStart: number;
  texEnd: number;
  /** Exact excerpt of the LaTeX source that is problematic, if it could be located. */
  quote?: string;
  /** 1-based line in the Lean file most relevant to the issue (the `sorry`, or the error). */
  leanLine?: number;
  /** "model": reported by the AI. "lean": detected automatically from the compiled Lean file. */
  source: "model" | "lean";
  /** The author chose to ignore it: it stays listed, apart, but isn't highlighted or counted. */
  ignored?: boolean;
  /**
   * A note that depends on a convention the document doesn't settle: the question for the author and
   * the possible answers, each a convention they can adopt with one click.
   */
  convention?: { question: string; options: string[] };
}

export type SegmentStatus =
  | "verified" // compiles, no sorry
  | "incomplete" // compiles, but depends on a sorry elsewhere in the declaration
  | "sorry" // contains a sorry
  | "error" // Lean reports an error here
  | "unchecked" // Lean was not available
  | "assumed"; // an `axiom`: a result from outside the formalized part, taken as given

/** The part of the document a run formalized, in lines of the formalization's texSnapshot. */
export interface FormalScope {
  start: number;
  end: number;
  /** "Section 2: Main results", "Selected text", ... */
  label: string;
}

/** A request to formalize part of the document, by file positions (the server maps them to combined lines). */
export interface ScopeRequest {
  from: { file: string; line: number };
  to: { file: string; line: number };
  label: string;
}

export interface FormalSegment {
  id: string;
  label: string;
  texStart: number;
  texEnd: number;
  leanStart: number;
  leanEnd: number;
  status: SegmentStatus;
}

export interface RunStats {
  apiCalls: number;
  leanChecks: number;
  inputTokens: number;
  outputTokens: number;
  cacheReadTokens: number;
  cacheWriteTokens: number;
  /** The part of cacheWriteTokens written to the 1-hour cache (which costs more than the 5-minute one). */
  cacheWrite1hTokens?: number;
  /** Estimated API cost. */
  costUsd: number;
  durationMs: number;
}

export interface FormalizationResult {
  kind?: "formalization";
  id: string;
  createdAt: number;
  model: string;
  /** The LaTeX source that was formalized; issue and segment line numbers refer to it. */
  texSnapshot: string;
  leanCode: string;
  summary: string;
  issues: FormalIssue[];
  segments: FormalSegment[];
  leanDiagnostics: LeanDiagnostic[];
  /** Whether the final file was checked by Lean. */
  verified: boolean;
  /** Final file compiled without errors (sorries allowed). */
  leanOk: boolean;
  /** True when the run stopped early (budget, cancellation, error) and this is the best partial result. */
  partial: boolean;
  /** Set when the last run formalized only part of the document (earlier runs' work elsewhere is kept). */
  scope?: FormalScope | null;
  /** The checks of the run's work against the document (missing in results saved before them). */
  check?: CheckRecord;
  stats: RunStats;
}

/**
 * A quick review: the AI reads the document (or part of it) and comments on problems, without Lean.
 * Kept separately from the formalization, so a review never replaces Lean work.
 */
export interface ReviewResult {
  kind: "review";
  id: string;
  createdAt: number;
  model: string;
  /** The LaTeX source that was reviewed; issue line numbers refer to it. */
  texSnapshot: string;
  summary: string;
  issues: FormalIssue[];
  /** Set when the last review covered only part of the document (comments on other parts from earlier reviews are kept). */
  scope?: FormalScope | null;
  /**
   * The lines of `texSnapshot` that this review or an earlier one read and that haven't changed since,
   * with when they were reviewed. Missing in reviews saved before it was recorded.
   */
  reviewed?: ReviewedLines[];
  /** The checks of the review's comments against the document (missing in reviews saved before them). */
  check?: CheckRecord;
  stats: RunStats;
}

export interface ReviewedLines {
  start: number;
  end: number;
  /** When they were reviewed (ms since the epoch). */
  at: number;
}

export type RunResult = FormalizationResult | ReviewResult;

/**
 * Checking an AI's result before the author sees it: each check is a fresh conversation that corrects
 * it, repeated until one changes nothing, at most a few times (once for a review; server/ai/checkLoop.ts).
 */
export interface CheckRecord {
  /** What each check changed, in its words; an empty one changed nothing. */
  passes: Array<{ changes: string[] }>;
  /** The last check allowed still changed things. */
  capped?: boolean;
  /** Why checking stopped early, if it did. */
  stopped?: string;
}

/** The AI's answer when the author asks how to fix an error or warning in the compile log. */
export interface FixAnswer {
  /** What causes the problem and how to fix it, with the corrected LaTeX in code blocks. */
  answer: string;
  /** The lines of the compiled document (CompileResult.source) the fix changes, if it changes the document. */
  start?: number;
  end?: number;
  /**
   * Whether compiling a copy of the project with the fix made the problem go away (without new
   * errors); absent when the fix couldn't be tried (no change to the document, or LaTeX unavailable).
   */
  tested?: "fixed" | "not-fixed";
  check?: CheckRecord;
  stats: RunStats;
}

/** LaTeX the AI wrote from an image: a screenshot of a formula, a page, slides or handwriting. */
export interface ImageLatex {
  /** For the body of the document (no preamble). */
  latex: string;
  /** Packages it needs that the document's preamble doesn't load. */
  packages: string[];
  /** For the author: what was hard to read or guessed, what was left out. May be empty. */
  notes: string;
  /** Whether it compiled with the document's preamble; absent when that couldn't be tried. */
  compiles?: boolean;
  stats: RunStats;
}

/** "formalize": translate into Lean and check it. "review": read it and comment, without Lean. */
export type RunKind = "formalize" | "review";

export type JobState = "running" | "done" | "failed" | "cancelled";

export type JobEvent =
  | { type: "status"; at: number; message: string }
  | { type: "note"; at: number; text: string }
  | { type: "lean"; at: number; check: number; initial?: boolean; errors: number; sorries: number; durationMs: number }
  | { type: "stats"; at: number; stats: RunStats }
  | { type: "done"; at: number; result: RunResult }
  | { type: "failed"; at: number; message: string; result?: RunResult }
  | { type: "cancelled"; at: number; result?: RunResult };

export interface JobInfo {
  id: string;
  projectId: string;
  kind: RunKind;
  state: JobState;
  startedAt: number;
}

// ---------------------------------------------------------------------------
// Settings
// ---------------------------------------------------------------------------

export type Effort = "low" | "medium" | "high" | "xhigh" | "max";

export interface Settings {
  apiKey: string;
  model: string;
  effort: Effort;
  maxLeanChecks: number;
  reusePrevious: boolean;
  /**
   * Put the document in the system prompt and keep it cached for an hour, so later runs on the unchanged
   * document reread it from the cache. Costs a little more for a run that isn't followed by another.
   */
  cacheDocument: boolean;
  leanProjectPath: string;
  tectonicPath: string;
  autoCompile: boolean;
  /** Review comments say how to fix each problem. Off: they say only what is wrong and why. */
  reviewSuggestions: boolean;
  /** Tools > LaTeX from screenshot: the author's instructions for the AI, kept between conversions and restarts. */
  imageNote: string;
}

/** What the server sends to the browser: never the raw key. */
export interface PublicSettings extends Omit<Settings, "apiKey"> {
  apiKeySet: boolean;
  apiKeyHint: string;
  apiKeyFromEnv: boolean;
}
