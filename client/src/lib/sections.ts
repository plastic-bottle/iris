// The document's sectioning (\part ... \subsubsection), for choosing a part to formalize.
import { stripComment } from "../../../shared/flatten.ts";

export interface DocSection {
  /** "Section", "Subsection", ... */
  kind: string;
  title: string;
  /** 0 = part, 1 = chapter, 2 = section, 3 = subsection, 4 = subsubsection. */
  level: number;
  /** Lines of the text it was found in (the heading, through the line before the next heading of the same or a higher level). */
  start: number;
  end: number;
}

const LEVELS: Record<string, number> = { part: 0, chapter: 1, section: 2, subsection: 3, subsubsection: 4 };
const HEADING_RE = /\\(part|chapter|section|subsection|subsubsection)\*?\s*(?:\[[^\]]*\])?\s*\{/;

/** The text inside the braces that open just before `from`. */
function braced(line: string, from: number): string {
  let depth = 1;
  for (let i = from; i < line.length; i++) {
    if (line[i] === "\\") i++;
    else if (line[i] === "{") depth++;
    else if (line[i] === "}" && --depth === 0) return line.slice(from, i);
  }
  return line.slice(from);
}

/** A heading's title as plain text: commands outside math dropped (keeping their arguments), math kept. */
function plainTitle(raw: string): string {
  return raw
    .replace(/\\label\s*\{[^}]*\}/g, "")
    .replace(/\\texorpdfstring\s*\{((?:[^{}]|\{[^{}]*\})*)\}\s*\{[^}]*\}/g, "$1")
    .split(/(\$[^$]*\$)/)
    .map((part, i) => (i % 2 ? part : part.replace(/\\[a-zA-Z]+\*?\s*/g, "").replace(/[{}]/g, "")))
    .join("")
    .replace(/\s+/g, " ")
    .trim();
}

export function findSections(text: string): DocSection[] {
  const lines = text.split("\n");
  const heads: Array<{ kind: string; title: string; level: number; line: number }> = [];
  let lastLine = lines.length;
  lines.forEach((raw, i) => {
    const l = stripComment(raw);
    if (lastLine === lines.length && /\\end\s*\{document\}/.test(l)) lastLine = Math.max(1, i);
    const m = HEADING_RE.exec(l);
    if (!m) return;
    const kind = m[1][0].toUpperCase() + m[1].slice(1);
    heads.push({ kind, title: plainTitle(braced(l, m.index + m[0].length)) || "(untitled)", level: LEVELS[m[1]], line: i + 1 });
  });
  return heads.map((h, k) => {
    let end = lastLine;
    for (let j = k + 1; j < heads.length; j++) {
      if (heads[j].level <= h.level) {
        end = heads[j].line - 1;
        break;
      }
    }
    return { kind: h.kind, title: h.title, level: h.level, start: h.line, end: Math.max(h.line, end) };
  });
}
