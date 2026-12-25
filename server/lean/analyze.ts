// Static analysis of a generated Lean file: `@tex` anchors linking Lean code to LaTeX lines,
// `sorry` placeholders, `@issue` tags, and the per-segment verification status.
import type { LineMap } from "../../shared/linemap.ts";
import type { FormalIssue, FormalSegment, LeanDiagnostic, SegmentStatus } from "../../shared/types.ts";

export interface Anchor {
  /** 1-based line of the anchor comment. */
  line: number;
  indent: number;
  texStart: number;
  texEnd: number;
  label: string;
}

const ANCHOR_RE = /^(\s*)--\s*@tex\s+(\d+)(?:\s*[-–]\s*(\d+))?\s*(?::\s*(.*))?$/;
const ISSUE_TAG_RE = /--\s*@issue\s+([A-Za-z0-9_-]+)/g;

/**
 * For each line, the part that is Lean code (comments and string literals blanked out),
 * so that searches for `sorry` and indentation checks ignore comments.
 */
export function codeOnlyLines(code: string): string[] {
  const out: string[] = [];
  let depth = 0; // block comment nesting
  for (const line of code.split(/\r?\n/)) {
    let res = "";
    let inString = false;
    for (let i = 0; i < line.length; i++) {
      const c = line[i];
      const n = line[i + 1];
      if (depth > 0) {
        if (c === "/" && n === "-") {
          depth++;
          i++;
        } else if (c === "-" && n === "/") {
          depth--;
          i++;
        }
        res += " ";
        continue;
      }
      if (inString) {
        if (c === "\\") i++;
        else if (c === '"') inString = false;
        res += " ";
        continue;
      }
      if (c === "-" && n === "-") break;
      if (c === "/" && n === "-") {
        depth++;
        i++;
        res += "  ";
        continue;
      }
      if (c === '"') {
        inString = true;
        res += " ";
        continue;
      }
      res += c;
    }
    out.push(res);
  }
  return out;
}

export function parseAnchors(code: string): Anchor[] {
  const anchors: Anchor[] = [];
  code.split(/\r?\n/).forEach((text, i) => {
    const m = ANCHOR_RE.exec(text);
    if (!m) return;
    const a = Number(m[2]);
    const b = m[3] ? Number(m[3]) : a;
    anchors.push({
      line: i + 1,
      indent: m[1].replace(/\t/g, "  ").length,
      texStart: Math.min(a, b),
      texEnd: Math.max(a, b),
      label: (m[4] ?? "").trim(),
    });
  });
  return anchors;
}

export interface MovedAnchor extends Anchor {
  oldStart: number;
  oldEnd: number;
  /** The LaTeX lines it covered were edited or deleted, or lines were inserted inside them. */
  changed: boolean;
}

/** Rewrites every `@tex` anchor through `map` (earlier LaTeX line numbers -> current ones). */
export function renumberAnchors(code: string, map: LineMap): { code: string; anchors: MovedAnchor[] } {
  const anchors: MovedAnchor[] = [];
  const lines = code.split(/\r?\n/).map((text, i) => {
    const m = ANCHOR_RE.exec(text);
    if (!m) return text;
    const a = Number(m[2]);
    const b = m[3] ? Number(m[3]) : a;
    const oldStart = Math.min(a, b);
    const oldEnd = Math.max(a, b);
    const r = map.mapRange(oldStart, oldEnd);
    const label = (m[4] ?? "").trim();
    anchors.push({
      line: i + 1,
      indent: m[1].replace(/\t/g, "  ").length,
      texStart: r.start,
      texEnd: r.end,
      label,
      oldStart,
      oldEnd,
      changed: r.changed,
    });
    return `${m[1]}-- @tex ${r.start}${r.end !== r.start ? `-${r.end}` : ""}${label ? `: ${label}` : ""}`;
  });
  return { code: lines.join("\n"), anchors };
}

const AXIOM_RE = /^\s*(?:@\[[^\]]*\]\s*)?(?:(?:private|protected|noncomputable)\s+)*axiom\s/;

/** 1-based lines that declare an `axiom` (a result assumed without proof). */
export function axiomLines(code: string): number[] {
  const lines: number[] = [];
  codeOnlyLines(code).forEach((l, i) => {
    if (AXIOM_RE.test(l)) lines.push(i + 1);
  });
  return lines;
}

/** The anchor whose segment contains Lean line `line`, if any. */
export function anchorOfLine(code: string, line: number): Anchor | null {
  const containing = segmentRanges(code, parseAnchors(code)).filter((r) => line >= r.start && line <= r.end);
  return containing.length ? containing[containing.length - 1].anchor : null;
}

/** 1-based lines containing a `sorry` (or `admit`) in code. */
export function findSorries(code: string): number[] {
  const lines: number[] = [];
  codeOnlyLines(code).forEach((l, i) => {
    if (/(^|[^\w.'])(sorry|admit)(?![\w'])/.test(l)) lines.push(i + 1);
  });
  return lines;
}

/** Issue id -> 1-based line of its `-- @issue <id>` tag. */
export function findIssueTags(code: string): Map<string, number[]> {
  const tags = new Map<string, number[]>();
  code.split(/\r?\n/).forEach((l, i) => {
    for (const m of l.matchAll(ISSUE_TAG_RE)) {
      const list = tags.get(m[1]) ?? [];
      list.push(i + 1);
      tags.set(m[1], list);
    }
  });
  return tags;
}

/** For each `sorry` line, the issue id tagged on the same line or within the two lines above. */
export function sorryIssueIds(code: string): Array<{ line: number; issueId: string | null }> {
  const raw = code.split(/\r?\n/);
  return findSorries(code).map((line) => {
    for (let l = line; l >= Math.max(1, line - 2); l--) {
      const m = /--\s*@issue\s+([A-Za-z0-9_-]+)/.exec(raw[l - 1] ?? "");
      if (m) return { line, issueId: m[1] };
    }
    // Also accept a tag on the line right after (e.g. `sorry` then `-- @issue I1` below).
    const m = /^\s*--\s*@issue\s+([A-Za-z0-9_-]+)/.exec(raw[line] ?? "");
    return { line, issueId: m ? m[1] : null };
  });
}

const indentOf = (s: string) => s.replace(/\t/g, "  ").length - s.replace(/\t/g, "  ").trimStart().length;

/** Lean line ranges covered by each anchor. */
export function segmentRanges(code: string, anchors: Anchor[]): Array<{ anchor: Anchor; start: number; end: number }> {
  const codeLines = codeOnlyLines(code);
  const total = codeLines.length;
  const isCode = (l: number) => (codeLines[l - 1] ?? "").trim().length > 0;
  const out: Array<{ anchor: Anchor; start: number; end: number }> = [];

  for (let i = 0; i < anchors.length; i++) {
    const a = anchors[i];
    const limit = i + 1 < anchors.length ? anchors[i + 1].line - 1 : total;
    let start = a.line + 1;
    while (start <= limit && !isCode(start)) start++;
    if (start > limit) continue;
    let end = start;
    for (let l = start + 1; l <= limit; l++) {
      if (!isCode(l)) continue;
      const ind = indentOf(codeLines[l - 1]);
      // Indented anchors (proof steps) end when the proof dedents past them;
      // top-level anchors end at the next top-level command.
      if (a.indent > 0 ? ind < a.indent : ind === 0) break;
      end = l;
    }
    out.push({ anchor: a, start, end });
  }
  return out;
}

function defaultLabel(firstLine: string): string {
  const t = firstLine.trim();
  const m = /^(?:@\[[^\]]*\]\s*)?(?:(?:private|protected|noncomputable)\s+)*(theorem|lemma|axiom|def|abbrev|instance|example|structure|have|obtain|suffices|show|calc)\b\s*([^\s:]*)/.exec(t);
  if (m) return `${m[1]}${m[2] ? " " + m[2] : ""}`;
  return t.length > 48 ? t.slice(0, 47) + "…" : t;
}

export function computeSegments(code: string, diagnostics: LeanDiagnostic[], verified: boolean): FormalSegment[] {
  const anchors = parseAnchors(code);
  const codeLines = codeOnlyLines(code);
  const sorries = findSorries(code);
  const axioms = axiomLines(code);
  return segmentRanges(code, anchors).map(({ anchor, start, end }, i) => {
    const inRange = (l: number) => l >= start && l <= end;
    let status: SegmentStatus = "verified";
    if (!verified) status = "unchecked";
    else if (diagnostics.some((d) => d.severity === "error" && inRange(d.line))) status = "error";
    else if (axioms.some(inRange)) status = "assumed";
    else if (sorries.some(inRange)) status = "sorry";
    else if (diagnostics.some((d) => d.severity === "warning" && /declaration uses [`']sorry/.test(d.message) && inRange(d.line)))
      status = "incomplete";
    return {
      id: `S${i + 1}`,
      label: anchor.label || defaultLabel(codeLines[start - 1] ?? ""),
      texStart: anchor.texStart,
      texEnd: anchor.texEnd,
      leanStart: start,
      leanEnd: end,
      status,
    };
  });
}

/** The anchor whose segment contains Lean line `line`, falling back to the nearest anchor above it. */
function anchorForLine(code: string, line: number): Anchor | null {
  const anchors = parseAnchors(code);
  const ranges = segmentRanges(code, anchors);
  const containing = ranges.filter((r) => line >= r.start && line <= r.end);
  if (containing.length) return containing[containing.length - 1].anchor;
  let best: Anchor | null = null;
  for (const a of anchors) if (a.line <= line) best = a;
  return best;
}

function firstLine(s: string, max = 300) {
  const t = s.trim();
  return t.length > max ? t.slice(0, max - 1) + "…" : t;
}

/**
 * Issues detected from the Lean file itself, independent of what the model reported:
 * Lean errors, and `sorry`s that no reported issue explains.
 */
export function autoIssues(code: string, diagnostics: LeanDiagnostic[], knownIssueIds: Set<string>): FormalIssue[] {
  const issues: FormalIssue[] = [];
  const raw = code.split(/\r?\n/);
  const byAnchor = new Map<string, FormalIssue>();

  for (const d of diagnostics) {
    if (d.severity !== "error") continue;
    const anchor = anchorForLine(code, d.line);
    const key = anchor ? `a${anchor.line}` : `l${d.line}`;
    const existing = byAnchor.get(key);
    const detail = `Lean error at line ${d.line}: ${firstLine(d.message)}`;
    if (existing) {
      existing.explanation += `\n\n${detail}`;
      continue;
    }
    const issue: FormalIssue = {
      id: `L${issues.length + 1}`,
      severity: "gap",
      title: "This step could not be verified in Lean",
      explanation: `The formalization of this part still fails to compile, so it is unchecked.\n\n${detail}`,
      texStart: anchor?.texStart ?? 0,
      texEnd: anchor?.texEnd ?? 0,
      leanLine: d.line,
      source: "lean",
    };
    byAnchor.set(key, issue);
    issues.push(issue);
  }

  for (const { line, issueId } of sorryIssueIds(code)) {
    if (issueId && knownIssueIds.has(issueId)) continue;
    const anchor = anchorForLine(code, line);
    issues.push({
      id: `L${issues.length + 1}`,
      severity: "gap",
      title: "Unproven step",
      explanation: `This step was left unproven (\`sorry\`) in the Lean formalization, without an explanation from the AI.\n\nLean line ${line}: ${firstLine(raw[line - 1] ?? "")}`,
      texStart: anchor?.texStart ?? 0,
      texEnd: anchor?.texEnd ?? 0,
      leanLine: line,
      source: "lean",
    });
  }
  return issues;
}
