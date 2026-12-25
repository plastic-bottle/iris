// Trying an AI's LaTeX before the author sees it, by compiling a copy of the project: a fix for a
// problem in the compile log (does the problem go away, without new errors?), and LaTeX written from an
// image (does it compile with the document's preamble?). The project itself is never touched.
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { flattenDocument, MAIN_FILE, resolveInput, sourceOf } from "../../shared/flatten.ts";
import type { CompileDiagnostic } from "../../shared/types.ts";
import { projectDir, readProjectTex, readSource } from "../projects.ts";
import { getSettings } from "../settings.ts";
import { parseDiagnostics, spawnTectonic } from "./compile.ts";

const TIMEOUT_MS = 2 * 60_000;

export interface TextEdit {
  old_text: string;
  new_text: string;
}

/**
 * Edits to the combined document (main.tex with its \input files expanded) as edits to the files
 * themselves: each `old_text` must occur once in the combined document as it stands after the edits
 * before it, within one file. Returns the changed files' new texts, or why an edit can't be made.
 */
export function editsToFiles(read: (rel: string) => string | null, edits: TextEdit[]): { files: Record<string, string> } | { error: string } {
  const files: Record<string, string> = {};
  const current = (rel: string) => (rel in files ? files[rel] : read(rel));
  for (const [k, e] of edits.entries()) {
    const which = edits.length > 1 ? `Edit ${k + 1}: ` : "";
    const flat = flattenDocument(current);
    const at = flat.text.indexOf(e.old_text);
    if (!e.old_text || at < 0) return { error: `${which}its old_text isn't in the document; copy it exactly from the numbered document, without the line numbers.` };
    if (flat.text.indexOf(e.old_text, at + 1) >= 0) return { error: `${which}its old_text occurs more than once in the document; include more of the text around it.` };
    // Where it starts and ends in the combined document, and so in which file.
    const lineAt = (i: number) => flat.text.slice(0, i).split("\n").length;
    const first = lineAt(at);
    const last = lineAt(at + e.old_text.length - 1);
    const a = sourceOf(flat, first);
    const b = sourceOf(flat, last);
    if (!a || !b || a.file !== b.file || b.line - a.line !== last - first) {
      return { error: `${which}it spans text from more than one file (around an \\input); split it into one edit per file.` };
    }
    const text = current(a.file);
    if (text === null) return { error: `${which}it changes a file that can't be read.` };
    const column = at - (flat.text.lastIndexOf("\n", at - 1) + 1);
    const lines = text.split("\n");
    const offset = lines.slice(0, a.line - 1).reduce((n, l) => n + l.length + 1, 0) + column;
    if (text.slice(offset, offset + e.old_text.length) !== e.old_text) return { error: `${which}it couldn't be placed in ${a.file}.` };
    files[a.file] = text.slice(0, offset) + e.new_text + text.slice(offset + e.old_text.length);
  }
  return { files };
}

/** A diagnostic's message without its numbers (line numbers and sizes change when the text does). */
const gist = (d: CompileDiagnostic) => `${d.severity}|${d.message.split("\n")[0].replace(/\d+(\.\d+)?/g, "#").trim()}`;

/** A diagnostic in a line, for the AI: its message and where. */
const described = (d: CompileDiagnostic) =>
  `${d.message.split("\n")[0].replace(/^!\s*/, "").trim()}${d.line ? ` (line ${d.line}${d.file ? ` of ${d.file}` : ""})` : ""}`;

export interface FixTrial {
  outcome: "fixed" | "not-fixed";
  /** For the AI, when not fixed: what LaTeX still reports. */
  detail: string;
}

/** Whether a fix for `problem` worked: it reported fewer times than before, and there are no more errors than before. */
export function fixOutcome(before: CompileDiagnostic[], after: CompileDiagnostic[], problem: CompileDiagnostic): FixTrial {
  const key = gist(problem);
  const count = (list: CompileDiagnostic[]) => list.filter((d) => gist(d) === key).length;
  const errors = (list: CompileDiagnostic[]) => list.filter((d) => d.severity === "error");
  const gone = count(after) < count(before);
  const newErrors = errors(after).filter((d) => !errors(before).some((b) => gist(b) === gist(d)));
  if (gone && errors(after).length <= errors(before).length && !newErrors.length) return { outcome: "fixed", detail: "" };
  const still = after.filter((d) => gist(d) === key).slice(0, 3);
  const lines = [
    ...(gone ? [] : [`LaTeX still reports the problem${still.length ? `: ${still.map(described).join("; ")}` : ""}.`]),
    ...(newErrors.length ? [`New errors: ${newErrors.slice(0, 3).map(described).join("; ")}.`] : []),
  ];
  return { outcome: "not-fixed", detail: lines.join(" ") || "The fix didn't change what LaTeX reports." };
}

/**
 * Compiles a copy of the project with `files` (relative paths → new text) changed; the diagnostics,
 * or null when Tectonic isn't available.
 */
export async function compileCopy(projectId: string, files: Record<string, string>, signal?: AbortSignal): Promise<CompileDiagnostic[] | null> {
  const exe = getSettings().tectonicPath;
  if (!fs.existsSync(exe)) return null;
  const src = projectDir(projectId);
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "iris-try-"));
  try {
    const skip = new Set(["build", "formalization"].map((d) => path.join(src, d)));
    fs.cpSync(src, dir, { recursive: true, filter: (p) => !skip.has(p) });
    for (const [rel, text] of Object.entries(files)) {
      const abs = path.join(dir, rel);
      fs.mkdirSync(path.dirname(abs), { recursive: true });
      fs.writeFileSync(abs, text);
    }
    const out = path.join(dir, "build");
    fs.mkdirSync(out, { recursive: true });
    const { code, output } = await spawnTectonic(exe, ["--keep-logs", "-Z", "continue-on-errors", "--outdir", out, "main.tex"], dir, TIMEOUT_MS, signal);
    let texLog = "";
    try {
      texLog = fs.readFileSync(path.join(out, "main.log"), "utf8");
    } catch {
      // no log if the engine failed to start
    }
    const projectFile = (name: string) => resolveInput(name, (p) => fs.existsSync(path.join(dir, p)));
    const diagnostics = parseDiagnostics(output, texLog, projectFile);
    if (code !== 0 && !diagnostics.some((d) => d.severity === "error")) diagnostics.unshift({ severity: "error", line: null, message: `The LaTeX engine exited with code ${code}.` });
    return diagnostics;
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
}

/** The project's .tex files as they are now (main.tex is the document's source). */
export const projectReader = (projectId: string) => (rel: string) => (rel === MAIN_FILE ? readSource(projectId) : readProjectTex(projectId, rel));

/**
 * Tries a fix for `problem` (reported by the compile whose diagnostics were `before`): makes `edits` in a
 * copy of the project and compiles it. An edit that can't be made comes back as `error`; null when
 * LaTeX isn't available.
 */
export async function tryFix(projectId: string, before: CompileDiagnostic[], problem: CompileDiagnostic, edits: TextEdit[], signal?: AbortSignal): Promise<FixTrial | { error: string } | null> {
  const made = editsToFiles(projectReader(projectId), edits);
  if ("error" in made) return made;
  const after = await compileCopy(projectId, made.files, signal);
  return after ? fixOutcome(before, after, problem) : null;
}

/** The preamble as written: files the combined document expanded after their \input line are taken out again. */
export function unexpanded(preamble: string): string {
  const out: string[] = [];
  let depth = 0;
  for (const line of preamble.split(/\r?\n/)) {
    if (/^% ===== begin .* =====$/.test(line)) depth++;
    else if (/^% ===== end .* =====$/.test(line)) depth = Math.max(0, depth - 1);
    else if (depth === 0) out.push(line);
  }
  return out.join("\n");
}

/** A document with `latex` in its body, after `preamble` and the packages it needs; and the line its packages start at. */
export function imageTestDocument(preamble: string, latex: string, packages: string[]): { text: string; firstOwnLine: number } {
  const head = unexpanded(preamble).replace(/\s*\\begin\s*\{document\}[\s\S]*$/, "").trimEnd();
  const pre = head.trim() ? head : "\\documentclass{article}\n\\usepackage{amsmath,amssymb,amsthm}";
  const lines = pre.split("\n").length;
  const text = [pre, ...packages.map((p) => `\\usepackage{${p}}`), "\\begin{document}", latex, "\\end{document}", ""].join("\n");
  return { text, firstOwnLine: lines + 1 };
}

/**
 * Whether `latex` (with `packages`) compiles after the document's preamble, in a copy of the project;
 * the errors it causes, with line numbers counted from its first line. Null when that can't be told:
 * LaTeX isn't available, or the preamble itself has errors.
 */
export async function tryImageLatex(projectId: string, preamble: string, latex: string, packages: string[], signal?: AbortSignal): Promise<{ compiles: boolean; errors: string[] } | null> {
  const doc = imageTestDocument(preamble, latex, packages);
  const diagnostics = await compileCopy(projectId, { [MAIN_FILE]: doc.text }, signal);
  if (!diagnostics) return null;
  const errors = diagnostics.filter((d) => d.severity === "error");
  if (errors.some((d) => d.line !== null && (d.file ?? MAIN_FILE) === MAIN_FILE && d.line < doc.firstOwnLine)) return null;
  const bodyStart = doc.firstOwnLine + packages.length + 1;
  return {
    compiles: errors.length === 0,
    errors: errors.slice(0, 5).map((d) => {
      const own = d.line !== null && (d.file ?? MAIN_FILE) === MAIN_FILE;
      const where = own && d.line! >= bodyStart ? ` (line ${d.line! - bodyStart + 1} of your LaTeX)` : own ? " (in the packages you listed)" : "";
      return `${d.message.split("\n")[0].replace(/^!\s*/, "").trim()}${where}`;
    }),
  };
}
