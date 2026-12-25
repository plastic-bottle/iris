// A document split across files (\input, \include, \subfile) as one combined text, with a map from
// each of its lines back to a file and line. The formalization, compile results and PDF links all
// use the combined line numbers; the editor maps them back to files.

export const MAIN_FILE = "main.tex";

export interface FlatSegment {
  /** First line of the segment in the combined document (1-based). */
  start: number;
  count: number;
  file: string;
  /** Line in `file` of the segment's first line. */
  line: number;
  /** A marker line added around an included file; it stands for the \input line `line` of `file`. */
  marker?: boolean;
}

export interface FlatDocument {
  text: string;
  segments: FlatSegment[];
  /** The files that make up the document, main.tex first, in order of inclusion. */
  files: string[];
}

/** `line` without its comment (from the first unescaped %). */
export function stripComment(line: string): string {
  for (let i = 0; i < line.length; i++) {
    if (line[i] === "\\") i++;
    else if (line[i] === "%") return line.slice(0, i);
  }
  return line;
}

const INPUT_RE = /\\(input|include|subfile)\s*\{([^{}]+)\}/g;
const MAX_DEPTH = 12;

/** The project file an \input argument refers to: TeX tries `name.tex` first, then `name`. */
export function resolveInput(name: string, exists: (path: string) => boolean): string | null {
  const clean = name.trim().replace(/\\/g, "/").replace(/^(\.\/)+/, "");
  if (!clean) return null;
  const candidates = /\.[A-Za-z0-9]+$/.test(clean) ? [clean, `${clean}.tex`] : [`${clean}.tex`, clean];
  return candidates.find(exists) ?? null;
}

/**
 * Expands \input / \include / \subfile of project files into one document. The \input line itself
 * is kept, followed by the file's lines between `% ===== begin <file> =====` and `% ===== end` lines.
 * `read` returns a file's text, or null if it isn't a .tex file of the project.
 */
export function flattenDocument(read: (path: string) => string | null, main = MAIN_FILE): FlatDocument {
  const out: string[] = [];
  const segments: FlatSegment[] = [];
  const files: string[] = [];

  const push = (text: string, file: string, line: number, marker = false) => {
    out.push(text);
    const n = out.length;
    const last = segments[segments.length - 1];
    if (last && !marker && !last.marker && last.file === file && last.line + last.count === line && last.start + last.count === n) last.count++;
    else segments.push({ start: n, count: 1, file, line, ...(marker ? { marker: true } : {}) });
  };

  const visit = (file: string, text: string, stack: string[]) => {
    if (!files.includes(file)) files.push(file);
    text.split(/\r?\n/).forEach((lineText, i) => {
      push(lineText, file, i + 1);
      for (const m of stripComment(lineText).matchAll(INPUT_RE)) {
        const note = (s: string) => push(s, file, i + 1, true);
        const target = resolveInput(m[2], (p) => read(p) !== null);
        if (!target) note(`% [${m[0]}: not found among the project's .tex files]`);
        else if (stack.includes(target) || stack.length > MAX_DEPTH) note(`% [${m[0]}: not expanded, it would include itself]`);
        else {
          note(`% ===== begin ${target} (included by \\${m[1]}) =====`);
          visit(target, read(target)!, [...stack, target]);
          note(`% ===== end ${target} =====`);
        }
      }
    });
  };

  visit(main, read(main) ?? "", [main]);
  return { text: out.join("\n"), segments, files };
}

function segmentAt(flat: FlatDocument, line: number): FlatSegment | null {
  let lo = 0;
  let hi = flat.segments.length - 1;
  while (lo <= hi) {
    const mid = (lo + hi) >> 1;
    const s = flat.segments[mid];
    if (line < s.start) hi = mid - 1;
    else if (line >= s.start + s.count) lo = mid + 1;
    else return s;
  }
  return null;
}

/** The file and line a combined-document line comes from. */
export function sourceOf(flat: FlatDocument, line: number): { file: string; line: number } | null {
  const s = segmentAt(flat, line);
  if (!s) return null;
  return { file: s.file, line: s.marker ? s.line : s.line + (line - s.start) };
}

/** The combined-document line of `line` in `file` (its first occurrence), or null if it isn't part of the document. */
export function flatLineOf(flat: FlatDocument, file: string, line: number): number | null {
  for (const s of flat.segments) {
    if (!s.marker && s.file === file && line >= s.line && line < s.line + s.count) return s.start + (line - s.line);
  }
  return null;
}

export interface SourceRange {
  file: string;
  start: number;
  end: number;
  /** Only marker lines: the range is the \input line that includes another file. */
  viaInclude?: boolean;
}

/** Splits a range of the combined document into line ranges of source files, in document order. */
export function sourceRanges(flat: FlatDocument, start: number, end: number): SourceRange[] {
  const out: SourceRange[] = [];
  for (const s of flat.segments) {
    const a = Math.max(start, s.start);
    const b = Math.min(end, s.start + s.count - 1);
    if (a > b) continue;
    const range: SourceRange = s.marker ? { file: s.file, start: s.line, end: s.line, viaInclude: true } : { file: s.file, start: s.line + (a - s.start), end: s.line + (b - s.start) };
    const last = out[out.length - 1];
    if (last && last.file === range.file && range.start >= last.start && range.start <= last.end + 1) {
      last.end = Math.max(last.end, range.end);
      if (!range.viaInclude) delete last.viaInclude;
    } else {
      out.push(range);
    }
  }
  return out;
}

/** The range to show for a combined-document range: its first part that isn't just an \input line. */
export function primaryRange(flat: FlatDocument, start: number, end: number): SourceRange | null {
  const ranges = sourceRanges(flat, start, end);
  return ranges.find((r) => !r.viaInclude) ?? ranges[0] ?? null;
}
