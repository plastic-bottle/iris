import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { flattenDocument, MAIN_FILE, type FlatDocument } from "../shared/flatten.ts";
import type { FileKind, FormalizationResult, ProjectFile, ProjectInfo, ReviewResult, RunKind, RunResult } from "../shared/types.ts";
import { PROJECTS_DIR } from "./paths.ts";

const ID_RE = /^[a-z0-9-]{1,64}$/;

export class NotFoundError extends Error {}

export function projectDir(id: string): string {
  if (!ID_RE.test(id)) throw new NotFoundError(`Invalid project id: ${id}`);
  const dir = path.join(PROJECTS_DIR, id);
  if (!fs.existsSync(path.join(dir, "project.json"))) throw new NotFoundError(`No such project: ${id}`);
  return dir;
}

export const buildDir = (id: string) => path.join(projectDir(id), "build");
export const formalDir = (id: string) => path.join(projectDir(id), "formalization");

function readInfo(dir: string): ProjectInfo {
  return JSON.parse(fs.readFileSync(path.join(dir, "project.json"), "utf8"));
}

function writeInfo(dir: string, info: ProjectInfo) {
  fs.writeFileSync(path.join(dir, "project.json"), JSON.stringify(info, null, 2));
}

export function listProjects(): ProjectInfo[] {
  fs.mkdirSync(PROJECTS_DIR, { recursive: true });
  const out: ProjectInfo[] = [];
  for (const name of fs.readdirSync(PROJECTS_DIR)) {
    const dir = path.join(PROJECTS_DIR, name);
    try {
      out.push(readInfo(dir));
    } catch {
      // not a project directory
    }
  }
  if (out.length === 0) out.push(createProject("Example: facts about natural numbers", SAMPLE_DOCUMENT));
  return out.sort((a, b) => b.updatedAt - a.updatedAt);
}

function slugify(name: string): string {
  const base = name
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 40);
  return `${base || "project"}-${crypto.randomBytes(3).toString("hex")}`;
}

export function createProject(name: string, source: string = BLANK_DOCUMENT): ProjectInfo {
  const id = slugify(name);
  const dir = path.join(PROJECTS_DIR, id);
  fs.mkdirSync(dir, { recursive: true });
  const now = Date.now();
  const info: ProjectInfo = { id, name: name.trim() || "Untitled", createdAt: now, updatedAt: now };
  writeInfo(dir, info);
  fs.writeFileSync(path.join(dir, "main.tex"), source);
  return info;
}

export function renameProject(id: string, name: string): ProjectInfo {
  const dir = projectDir(id);
  const info = { ...readInfo(dir), name: name.trim() || "Untitled", updatedAt: Date.now() };
  writeInfo(dir, info);
  return info;
}

const MAX_CONVENTIONS = 50;

/** The author's conventions for a project, which every AI run follows. */
export function readConventions(id: string): string[] {
  return readInfo(projectDir(id)).conventions ?? [];
}

/** Replaces a project's conventions: trimmed, without blanks or repeats. */
export function writeConventions(id: string, conventions: unknown): string[] {
  if (!Array.isArray(conventions) || conventions.some((c) => typeof c !== "string")) throw new BadRequestError("Expected a list of conventions.");
  const list = [...new Set((conventions as string[]).map((c) => c.trim().slice(0, 400)).filter(Boolean))];
  if (list.length > MAX_CONVENTIONS) throw new BadRequestError(`At most ${MAX_CONVENTIONS} conventions.`);
  const dir = projectDir(id);
  writeInfo(dir, { ...readInfo(dir), conventions: list });
  return list;
}

export function deleteProject(id: string): void {
  const dir = projectDir(id);
  fs.rmSync(dir, { recursive: true, force: true });
}

export function readSource(id: string): string {
  return fs.readFileSync(path.join(projectDir(id), "main.tex"), "utf8");
}

export function writeSource(id: string, source: string): ProjectInfo {
  const dir = projectDir(id);
  fs.writeFileSync(path.join(dir, "main.tex"), source);
  const info = { ...readInfo(dir), updatedAt: Date.now() };
  writeInfo(dir, info);
  return info;
}

// ----------------------------------------------------------------------------- project files

export class BadRequestError extends Error {}

export { MAIN_FILE };
/** Folders and files the app keeps in a project folder; not shown or writable as project files. */
const RESERVED = new Set(["build", "formalization", "project.json"]);
const MAX_FILES = 2000;

const KIND_BY_EXT: Record<string, FileKind> = {
  ...Object.fromEntries(["tex", "sty", "cls", "ltx", "dtx", "ins", "bbx", "cbx", "lbx", "def", "cfg", "clo", "tikz"].map((e) => [e, "tex"])),
  bib: "bib",
  ...Object.fromEntries(["bst", "txt", "md", "csv", "tsv", "dat", "json", "yaml", "yml", "asy", "mp", "gnuplot"].map((e) => [e, "text"])),
  ...Object.fromEntries(["png", "jpg", "jpeg", "gif", "webp", "svg", "bmp"].map((e) => [e, "image"])),
  pdf: "pdf",
};

function fileKind(file: string, size: number): FileKind {
  const known = KIND_BY_EXT[path.extname(file).slice(1).toLowerCase()];
  if (known) return known;
  if (size > 1_000_000) return "binary";
  // Unknown extension: treat it as text if it has no NUL bytes.
  const fd = fs.openSync(file, "r");
  try {
    const buf = Buffer.alloc(Math.min(size, 8192));
    fs.readSync(fd, buf, 0, buf.length, 0);
    return buf.includes(0) ? "binary" : "text";
  } finally {
    fs.closeSync(fd);
  }
}

/** Validates a project-relative path (forward slashes, no `..`) and returns it normalized and resolved. */
export function resolveProjectFile(id: string, rel: string): { rel: string; abs: string } {
  const dir = projectDir(id);
  const parts = rel.replace(/\\/g, "/").split("/").filter((p) => p !== "" && p !== ".");
  if (parts.length === 0 || parts.length > 8) throw new BadRequestError("Invalid file path.");
  for (const p of parts) {
    if (p === ".." || p.startsWith(".") || p.length > 120 || /[<>:"|?*\x00-\x1f]/.test(p) || /[. ]$/.test(p)) {
      throw new BadRequestError(`Invalid file name: ${p}`);
    }
  }
  if (RESERVED.has(parts[0].toLowerCase())) throw new BadRequestError(`"${parts[0]}" is used by the app; choose another name.`);
  const normalized = parts.join("/");
  const abs = path.join(dir, ...parts);
  if (!abs.startsWith(dir + path.sep)) throw new BadRequestError("Invalid file path.");
  return { rel: normalized, abs };
}

function fileInfo(rel: string, abs: string): ProjectFile {
  const st = fs.statSync(abs);
  return { path: rel, kind: fileKind(abs, st.size), size: st.size, modifiedAt: st.mtimeMs };
}

export function listFiles(id: string): ProjectFile[] {
  const dir = projectDir(id);
  const out: ProjectFile[] = [];
  const walk = (abs: string, rel: string, depth: number) => {
    for (const e of fs.readdirSync(abs, { withFileTypes: true })) {
      if (out.length >= MAX_FILES || e.name.startsWith(".")) continue;
      if (depth === 0 && RESERVED.has(e.name.toLowerCase())) continue;
      const childRel = rel ? `${rel}/${e.name}` : e.name;
      if (e.isDirectory()) {
        if (depth < 8) walk(path.join(abs, e.name), childRel, depth + 1);
      } else if (e.isFile()) {
        out.push(fileInfo(childRel, path.join(abs, e.name)));
      }
    }
  };
  walk(dir, "", 0);
  return out.sort((a, b) => a.path.localeCompare(b.path));
}

function touchProject(id: string) {
  const dir = projectDir(id);
  writeInfo(dir, { ...readInfo(dir), updatedAt: Date.now() });
}

function assertNotMain(rel: string, action: string) {
  if (rel.toLowerCase() === MAIN_FILE) throw new BadRequestError(`main.tex can't be ${action}; it is the project's main document.`);
}

export function writeProjectFile(id: string, rel: string, data: Buffer): ProjectFile {
  const f = resolveProjectFile(id, rel);
  assertNotMain(f.rel, "replaced here");
  if (fs.existsSync(f.abs) && fs.statSync(f.abs).isDirectory()) throw new BadRequestError(`${f.rel} is a folder.`);
  fs.mkdirSync(path.dirname(f.abs), { recursive: true });
  fs.writeFileSync(f.abs, data);
  touchProject(id);
  return fileInfo(f.rel, f.abs);
}

export function renameProjectFile(id: string, from: string, to: string): ProjectFile {
  const a = resolveProjectFile(id, from);
  const b = resolveProjectFile(id, to);
  assertNotMain(a.rel, "renamed");
  assertNotMain(b.rel, "replaced here");
  if (!fs.existsSync(a.abs)) throw new NotFoundError(`No such file: ${a.rel}`);
  if (fs.existsSync(b.abs) && a.abs.toLowerCase() !== b.abs.toLowerCase()) throw new BadRequestError(`${b.rel} already exists.`);
  fs.mkdirSync(path.dirname(b.abs), { recursive: true });
  fs.renameSync(a.abs, b.abs);
  removeEmptyParents(id, path.dirname(a.abs));
  touchProject(id);
  return fileInfo(b.rel, b.abs);
}

export function deleteProjectFile(id: string, rel: string): void {
  const f = resolveProjectFile(id, rel);
  assertNotMain(f.rel, "deleted");
  if (!fs.existsSync(f.abs) || !fs.statSync(f.abs).isFile()) throw new NotFoundError(`No such file: ${f.rel}`);
  fs.rmSync(f.abs);
  removeEmptyParents(id, path.dirname(f.abs));
  touchProject(id);
}

/** A project .tex file's text, or null if there is no such .tex file (or it's too large to be a source file). */
export function readProjectTex(id: string, rel: string): string | null {
  try {
    const f = resolveProjectFile(id, rel);
    if (!fs.existsSync(f.abs)) return null;
    const st = fs.statSync(f.abs);
    if (!st.isFile() || st.size > 2_000_000 || fileKind(f.abs, st.size) !== "tex") return null;
    return fs.readFileSync(f.abs, "utf8");
  } catch {
    return null;
  }
}

/** The whole document: main.tex with the project files it \inputs expanded in place. */
export function flattenProject(id: string): FlatDocument {
  const cache = new Map<string, string | null>();
  return flattenDocument((rel) => {
    if (!cache.has(rel)) cache.set(rel, rel === MAIN_FILE ? readSource(id) : readProjectTex(id, rel));
    return cache.get(rel)!;
  });
}

function removeEmptyParents(id: string, dir: string) {
  const root = projectDir(id);
  for (let d = dir; d.startsWith(root + path.sep); d = path.dirname(d)) {
    if (fs.readdirSync(d).length > 0) break;
    fs.rmdirSync(d);
  }
}

export function readFormalization(id: string): FormalizationResult | null {
  try {
    return JSON.parse(fs.readFileSync(path.join(formalDir(id), "result.json"), "utf8"));
  } catch {
    return null;
  }
}

export function writeFormalization(id: string, result: FormalizationResult): void {
  const dir = formalDir(id);
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, "result.json"), JSON.stringify(result));
  fs.writeFileSync(path.join(dir, "Formalization.lean"), result.leanCode);
}

/** The last quick review, kept apart from the formalization. */
export function readReview(id: string): ReviewResult | null {
  try {
    return JSON.parse(fs.readFileSync(path.join(formalDir(id), "review.json"), "utf8"));
  } catch {
    return null;
  }
}

export function writeReview(id: string, result: ReviewResult): void {
  const dir = formalDir(id);
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, "review.json"), JSON.stringify(result));
}

/** Ignores an issue of the last formalization or review (`resultId`), or stops ignoring it. */
export function setIssueIgnored(id: string, kind: RunKind, resultId: string, issueId: string, ignored: boolean): RunResult {
  const result = kind === "review" ? readReview(id) : readFormalization(id);
  if (!result || result.id !== resultId) throw new NotFoundError("A newer run has replaced these results.");
  const issue = result.issues.find((i) => i.id === issueId);
  if (!issue) throw new NotFoundError(`No issue ${issueId}.`);
  if (ignored) issue.ignored = true;
  else delete issue.ignored;
  if (result.kind === "review") writeReview(id, result);
  else writeFormalization(id, result);
  return result;
}

/** Deletes ignored issues of the last formalization or review (`resultId`) for good. Only ignored ones can be deleted. */
export function deleteIgnoredIssues(id: string, kind: RunKind, resultId: string, issueIds: string[]): RunResult {
  const result = kind === "review" ? readReview(id) : readFormalization(id);
  if (!result || result.id !== resultId) throw new NotFoundError("A newer run has replaced these results.");
  const ids = new Set(issueIds);
  const notIgnored = result.issues.filter((i) => ids.has(i.id) && !i.ignored);
  if (notIgnored.length) throw new BadRequestError(`Only ignored issues can be deleted; ignore ${notIgnored.map((i) => i.id).join(", ")} first.`);
  result.issues = result.issues.filter((i) => !ids.has(i.id));
  if (result.kind === "review") writeReview(id, result);
  else writeFormalization(id, result);
  return result;
}

const BLANK_DOCUMENT = String.raw`\documentclass{article}
\usepackage{amsmath,amsthm,amssymb}

\newtheorem{theorem}{Theorem}
\newtheorem{lemma}[theorem]{Lemma}

\begin{document}

\begin{theorem}
Statement.
\end{theorem}
\begin{proof}
Proof.
\end{proof}

\end{document}
`;

export const SAMPLE_DOCUMENT = String.raw`\documentclass{article}
\usepackage{amsmath,amsthm,amssymb}

\newtheorem{theorem}{Theorem}
\newtheorem{lemma}[theorem]{Lemma}
\newtheorem{proposition}[theorem]{Proposition}

\title{A Few Facts About Natural Numbers}
\author{Example Author}
\date{}

\begin{document}
\maketitle

\begin{lemma}\label{lem:consecutive}
For every natural number $n$, the product $n(n+1)$ is even.
\end{lemma}
\begin{proof}
If $n$ is even, then so is $n(n+1)$.
Otherwise $n$ is odd, so $n+1$ is even, and again $n(n+1)$ is even.
\end{proof}

\begin{theorem}[Gauss]\label{thm:gauss}
For every natural number $n$,
\[ \sum_{k=0}^{n} k = \frac{n(n+1)}{2}. \]
\end{theorem}
\begin{proof}
We argue by induction on $n$. For $n = 0$ both sides are $0$.
Suppose the formula holds for $n$. Then
\[ \sum_{k=0}^{n+1} k = \frac{n(n+1)}{2} + (n+1) = \frac{(n+1)(n+2)}{2}, \]
which is the formula for $n+1$.
\end{proof}

\begin{proposition}\label{prop:amgm}
For all real numbers $x$ and $y$, we have $x^2 + y^2 \ge 2xy$.
\end{proposition}
\begin{proof}
This is obvious.
\end{proof}

\begin{theorem}\label{thm:euler}
For every natural number $n \ge 1$, the number $n^2 + n + 41$ is prime.
\end{theorem}
\begin{proof}
For $n = 1, 2, 3, 4, 5$ we get $43, 47, 53, 61, 71$, all of which are prime.
The pattern clearly continues for all larger $n$.
\end{proof}

\begin{theorem}\label{thm:odd}
For every natural number $n$, the sum of the first $n$ odd numbers is $n^2$, that is,
\[ \sum_{k=0}^{n-1} (2k+1) = n^2. \]
\end{theorem}
\begin{proof}
By induction on $n$. The case $n=0$ is the empty sum.
If the statement holds for $n$, then adding the next odd number $2n+1$ gives
$n^2 + 2n + 1 = (n+1)^2$.
\end{proof}

\end{document}
`;
