// The preamble of a LaTeX document, and the packages it loads.
import { stripComment } from "./flatten.ts";

const BEGIN_DOCUMENT = /\\begin\s*\{document\}/;

/** The line (0-based) of `\begin{document}` in `lines`, or -1. */
export function beginDocumentLine(lines: string[]): number {
  return lines.findIndex((l) => BEGIN_DOCUMENT.test(stripComment(l)));
}

/** `text` up to `\begin{document}`, or "" when it has none. */
export function preambleOf(text: string): string {
  const lines = text.split(/\r?\n/);
  const n = beginDocumentLine(lines);
  return n < 0 ? "" : lines.slice(0, n).join("\n");
}

/** The packages `text` loads with \usepackage or \RequirePackage. */
export function loadedPackages(text: string): Set<string> {
  const out = new Set<string>();
  const code = text.split(/\r?\n/).map(stripComment).join("\n");
  for (const m of code.matchAll(/\\(?:usepackage|RequirePackage)\s*(?:\[[^\]]*\])?\s*\{([^}]*)\}/g)) {
    for (const name of m[1].split(",")) if (name.trim()) out.add(name.trim());
  }
  return out;
}
