// Overleaf-style autocompletion for LaTeX: commands after `\` (with argument placeholders you can
// Tab through), environments after `\begin{` (inserting the matching `\end`), labels after `\ref{`,
// citation keys from the project's .bib files after `\cite{`, project file names after `\input{`,
// `\includegraphics{` and `\bibliography{`, package and class names, and the document's own macros.
import {
  acceptCompletion,
  autocompletion,
  closeBrackets,
  closeBracketsKeymap,
  closeCompletion,
  completionStatus,
  pickedCompletion,
  selectedCompletion,
  snippet,
  startCompletion,
  type Completion,
  type CompletionContext,
  type CompletionResult,
} from "@codemirror/autocomplete";
import { EditorState, Prec, Text, type Extension, type TransactionSpec } from "@codemirror/state";
import { EditorView, keymap } from "@codemirror/view";
import { stripComment } from "../../../shared/flatten.ts";
import type { ProjectFile } from "../../../shared/types.ts";
import { citeLabel, type BibEntry } from "./bib.ts";
import { inMathAt } from "./latexSyntax.ts";
import { CLASSES, COMMANDS, ENVIRONMENTS, PACKAGES, type CommandSpec, type EnvSpec } from "./latexCommands.ts";

export { stripComment };

// ---------------------------------------------------------------------------- document scan

interface DocInfo {
  /** `file` is set for labels in other files of the project. */
  labels: Array<{ key: string; line: number; file?: string }>;
  bibKeys: string[];
  macros: CommandSpec[];
  envs: EnvSpec[];
  /** Command name -> number of uses. */
  used: Map<string, number>;
  commandOptions?: Completion[];
}

const scans = new WeakMap<Text, DocInfo>();

export function scanDocument(doc: Text): DocInfo {
  const cached = scans.get(doc);
  if (cached) return cached;
  const info: DocInfo = { labels: [], bibKeys: [], macros: [], envs: [], used: new Map() };
  const args = (n: number, optional: boolean): CommandSpec["args"] =>
    Array.from({ length: n }, (_, i) => (optional && i === 0 ? { kind: "opt", name: "opt" } : { kind: "req", name: `#${i + 1}` }));
  for (let i = 1; i <= doc.lines; i++) {
    const text = stripComment(doc.line(i).text);
    if (!text.includes("\\")) continue;
    for (const m of text.matchAll(/\\label\s*\{([^}]+)\}/g)) info.labels.push({ key: m[1].trim(), line: i });
    for (const m of text.matchAll(/\\bibitem\s*(?:\[[^\]]*\])?\s*\{([^}]+)\}/g)) info.bibKeys.push(m[1].trim());
    for (const m of text.matchAll(/\\(?:re)?(?:new|provide)command\*?\s*\{?\s*\\([a-zA-Z@]+)\s*\}?\s*(?:\[(\d)\])?\s*(\[)?/g)) {
      info.macros.push({ name: m[1], args: args(Number(m[2] ?? 0), !!m[3]), detail: "defined in document" });
    }
    for (const m of text.matchAll(/\\DeclareMathOperator\*?\s*\{\s*\\([a-zA-Z@]+)\s*\}/g)) {
      info.macros.push({ name: m[1], args: [], detail: "defined in document" });
    }
    for (const m of text.matchAll(/\\DeclarePairedDelimiter\s*\{?\s*\\([a-zA-Z@]+)/g)) {
      info.macros.push({ name: m[1], args: [{ kind: "req", name: "x" }], detail: "defined in document" });
    }
    for (const m of text.matchAll(/\\[gex]?def\s*\\([a-zA-Z@]+)\s*((?:#\d)*)/g)) {
      info.macros.push({ name: m[1], args: args((m[2].match(/#/g) ?? []).length, false), detail: "defined in document" });
    }
    for (const m of text.matchAll(/\\(?:newtheorem|declaretheorem(?:\[[^\]]*\])?)\*?\s*\{([a-zA-Z@*]+)\}/g)) {
      info.envs.push({ name: m[1], detail: "defined in document" });
    }
    for (const m of text.matchAll(/\\(?:re)?newenvironment\*?\s*\{([a-zA-Z@*]+)\}\s*(?:\[(\d)\])?/g)) {
      info.envs.push({ name: m[1], args: "{${}}".repeat(Number(m[2] ?? 0)), detail: "defined in document" });
    }
    for (const m of text.matchAll(/\\([a-zA-Z@]+)/g)) info.used.set(m[1], (info.used.get(m[1]) ?? 0) + 1);
  }
  scans.set(doc, info);
  return info;
}

const fileScans = new Map<string, { text: string; info: DocInfo }>();

/** Scans another project file (cached until its text changes). */
function scanFile(path: string, text: string): DocInfo {
  const cached = fileScans.get(path);
  if (cached?.text === text) return cached.info;
  const info = scanDocument(Text.of(text.split(/\r?\n/)));
  const tagged = { ...info, labels: info.labels.map((l) => ({ ...l, file: path })) };
  fileScans.set(path, { text, info: tagged });
  return tagged;
}

let merged: { doc: Text; texts: Record<string, string>; active: string; info: DocInfo } | null = null;

/** What the edited file and the project's other .tex files define: labels, macros, environments. */
function projectInfo(doc: Text, project: ProjectContext | undefined): DocInfo {
  const own = scanDocument(doc);
  if (!project) return own;
  const texts = project.texts();
  const active = project.activePath();
  if (merged && merged.doc === doc && merged.texts === texts && merged.active === active) return merged.info;
  const others = Object.entries(texts)
    .filter(([path]) => path !== active)
    .map(([path, text]) => scanFile(path, text));
  const info: DocInfo = {
    labels: [...own.labels, ...others.flatMap((o) => o.labels)],
    bibKeys: [...own.bibKeys, ...others.flatMap((o) => o.bibKeys)],
    macros: [...own.macros, ...others.flatMap((o) => o.macros)],
    envs: [...own.envs, ...others.flatMap((o) => o.envs)].filter((e, i, all) => all.findIndex((x) => x.name === e.name) === i),
    used: new Map(own.used),
  };
  for (const o of others) for (const [name, n] of o.used) info.used.set(name, (info.used.get(name) ?? 0) + n);
  merged = { doc, texts, active, info };
  return info;
}

/** `\begin` / `\end` events in `text`, ignoring comments. */
function envEvents(text: string): Array<{ begin: boolean; name: string }> {
  const out: Array<{ begin: boolean; name: string }> = [];
  for (const line of text.split("\n")) {
    for (const m of stripComment(line).matchAll(/\\(begin|end)\s*\{([^}]*)\}/g)) out.push({ begin: m[1] === "begin", name: m[2].trim() });
  }
  return out;
}

/** Environments open at `pos`, outermost first. */
export function openEnvironments(doc: Text, pos: number): string[] {
  const stack: string[] = [];
  for (const e of envEvents(doc.sliceString(0, pos))) {
    if (e.begin) stack.push(e.name);
    else {
      const i = stack.lastIndexOf(e.name);
      if (i >= 0) stack.length = i;
    }
  }
  return stack;
}

/**
 * Whether the `\begin{...}` that starts at `beginFrom` and whose name ends at `after` already has
 * its `\end`: true when the first unmatched `\end` after it closes something other than the
 * environment around it (the user is renaming an existing environment).
 */
export function hasMatchingEnd(doc: Text, beginFrom: number, after: number): boolean {
  const enclosing = openEnvironments(doc, beginFrom).at(-1) ?? null;
  let depth = 0;
  for (const e of envEvents(doc.sliceString(after))) {
    if (e.begin) depth++;
    else if (depth > 0) depth--;
    else return e.name !== enclosing;
  }
  return false;
}

// ---------------------------------------------------------------------------- applying completions

type Apply = (view: EditorView, completion: Completion, from: number, to: number) => void;

/** Commands whose argument has its own completion list: insert `\cmd{}` and open that list. */
const OPENS_LIST = new Set([
  ...["begin", "end", "ref", "eqref", "pageref", "autoref", "nameref", "cref", "Cref", "usepackage", "documentclass"],
  ...["cite", "nocite", "citep", "citet", "citeauthor", "citeyear", "parencite", "textcite", "autocite", "footcite"],
  ...["bibliography", "addbibresource", "input", "include", "includegraphics"],
]);

function insert(view: EditorView, completion: Completion, from: number, to: number, text: string, cursor = text.length) {
  view.dispatch({
    changes: { from, to, insert: text },
    selection: { anchor: from + cursor },
    annotations: pickedCompletion.of(completion),
    userEvent: "input.complete",
    scrollIntoView: true,
  });
}

function applyCommand(spec: CommandSpec): Apply | undefined {
  if (spec.args.length === 0) return undefined;
  const label = "\\" + spec.name;
  const template = label + spec.args.map((a) => (a.kind === "req" ? "{${}}" : "[${}]")).join("") + "${}";
  return (view, completion, from, to) => {
    const next = view.state.sliceDoc(to, to + 1);
    // The arguments are already there (the user is renaming a command): only replace the name.
    if (next === "{" || next === "[") return insert(view, completion, from, to, label);
    if (OPENS_LIST.has(spec.name) && spec.args.length === 1) {
      insert(view, completion, from, to, label + "{}", label.length + 1);
      setTimeout(() => startCompletion(view));
      return;
    }
    snippet(template)(view, completion, from, to);
  };
}

/** Replaces the argument text, keeping (and stepping past) an existing closing brace. */
function applyArgument(text: string): Apply {
  return (view, completion, from, to) => {
    const close = view.state.sliceDoc(to, to + 1) === "}";
    insert(view, completion, from, close ? to + 1 : to, text + (close ? "}" : ""), text.length + (close ? 1 : 0));
  };
}

function applyEnvironment(env: EnvSpec): Apply {
  return (view, completion, from, to) => {
    const { doc } = view.state;
    const end = doc.sliceString(to, to + 1) === "}" ? to + 1 : to;
    if (hasMatchingEnd(doc, from - "\\begin{".length, end)) return insert(view, completion, from, end, env.name + "}");
    const template = env.name + "}" + (env.args ?? "") + "\n" + (env.body ?? "\t${}") + "\n\\end{" + env.name + "}${}";
    snippet(template)(view, completion, from, end);
  };
}

// ---------------------------------------------------------------------------- completion sources

const BUILTIN_COMMANDS = COMMANDS;

function commandOption(spec: CommandSpec, uses: number): Completion {
  const label = "\\" + spec.name;
  const display = label + spec.args.map((a) => (a.kind === "req" ? `{${a.name}}` : `[${a.name}]`)).join("");
  return {
    label,
    displayLabel: display === label ? undefined : display,
    detail: spec.detail,
    type: spec.args.length ? "function" : "keyword",
    boost: Math.min(40, uses * 4) + (spec.common ? 8 : 0) + (spec.detail === "defined in document" ? 20 : 0),
    apply: applyCommand(spec),
  };
}

function commandOptions(info: DocInfo): Completion[] {
  if (info.commandOptions) return info.commandOptions;
  const known = new Set<string>();
  const options: Completion[] = [];
  for (const spec of [...info.macros, ...BUILTIN_COMMANDS]) {
    const key = spec.name + spec.args.map((a) => a.kind[0]).join("");
    if (known.has(key)) continue;
    known.add(key);
    known.add(spec.name);
    options.push(commandOption(spec, info.used.get(spec.name.replace(/\*$/, "")) ?? 0));
  }
  // Commands the document uses that aren't in the lists (e.g. from other packages).
  for (const [name, uses] of info.used) {
    if (!known.has(name)) options.push({ label: "\\" + name, detail: "in document", type: "keyword", boost: Math.min(40, uses * 4) });
  }
  info.commandOptions = options;
  return options;
}

function inComment(state: EditorState, pos: number): boolean {
  const line = state.doc.lineAt(pos);
  return stripComment(line.text).length < pos - line.from;
}

const commandSource = (project: ProjectContext | undefined) => (ctx: CompletionContext): CompletionResult | null => {
  const m = ctx.matchBefore(/\\[a-zA-Z@]*/);
  if (!m || inComment(ctx.state, m.from)) return null;
  // `\\` is a line break, not the start of a command.
  let slashes = 0;
  for (let p = m.from - 1; p >= 0 && ctx.state.sliceDoc(p, p + 1) === "\\"; p--) slashes++;
  if (slashes % 2 === 1) return null;
  const typed = m.text.slice(1);
  const info = projectInfo(ctx.state.doc, project);
  // Don't offer the half-typed command itself just because it now appears in the document.
  const options = commandOptions(info).filter((o) => !(o.detail === "in document" && o.label === m.text && info.used.get(typed) === 1));
  return { from: m.from, options, validFor: /^\\[a-zA-Z@]*$/ };
};

const REF_COMMANDS = new Set(["ref", "eqref", "pageref", "autoref", "nameref", "vref", "cref", "Cref", "cpageref", "labelcref"]);
const CITE_COMMANDS = new Set(["cite", "citep", "citet", "parencite", "textcite", "autocite", "footcite", "citeauthor", "citeyear", "nocite"]);
const INPUT_COMMANDS = new Set(["input", "include", "subfile", "includeonly"]);
const MULTI_COMMANDS = new Set([...CITE_COMMANDS, "cref", "Cref", "usepackage", "bibliography", "includeonly"]);

/** The rest of the project, for completing citation keys and file names. */
export interface ProjectContext {
  bibEntries(): BibEntry[];
  files(): ProjectFile[];
  /** The current text of the project's .tex files (path -> text); same object until one changes. */
  texts(): Record<string, string>;
  /** The file being edited (its live text is the editor's; its entry in `texts` is ignored). */
  activePath(): string;
}

const withoutExt = (p: string) => p.replace(/\.[^./]+$/, "");

/** Completions for a command's argument: environments, labels, citation keys, packages, files. */
const argumentSource = (project: ProjectContext | undefined) => (ctx: CompletionContext): CompletionResult | null => {
  const m = ctx.matchBefore(/\\([a-zA-Z]+)\*?(?:\[[^\]\n]*\]){0,2}\{[^{}\n]*/);
  if (!m || inComment(ctx.state, m.from)) return null;
  const command = /^\\([a-zA-Z]+)/.exec(m.text)![1];
  const brace = m.text.lastIndexOf("{");
  const arg = m.text.slice(brace + 1);
  const multi = MULTI_COMMANDS.has(command);
  const start = multi ? arg.lastIndexOf(",") + 1 + (/^\s*/.exec(arg.slice(arg.lastIndexOf(",") + 1))?.[0].length ?? 0) : 0;
  const from = m.from + brace + 1 + start;
  const { doc } = ctx.state;
  const info = projectInfo(doc, project);

  let options: Completion[];
  if (command === "begin") {
    const envs = [...info.envs, ...ENVIRONMENTS.filter((e) => !info.envs.some((d) => d.name === e.name))];
    options = envs.map((e) => ({ label: e.name, detail: e.detail, type: "type", boost: e.detail === "defined in document" ? 10 : 0, apply: applyEnvironment(e) }));
  } else if (command === "end") {
    const open = openEnvironments(doc, m.from).reverse();
    const names = [...new Set([...open, ...info.envs.map((e) => e.name), ...ENVIRONMENTS.map((e) => e.name)])];
    options = names.map((name) => ({ label: name, type: "type", boost: name === open[0] ? 50 : open.includes(name) ? 20 : 0, apply: applyArgument(name) }));
  } else if (REF_COMMANDS.has(command)) {
    options = info.labels.map((l) => ({ label: l.key, detail: l.file ? `${l.file}:${l.line}` : `line ${l.line}`, type: "variable", apply: applyArgument(l.key) }));
  } else if (CITE_COMMANDS.has(command)) {
    const entries = project?.bibEntries() ?? [];
    const keys = new Set(entries.map((e) => e.key));
    options = [
      ...entries.map((e) => ({ label: e.key, detail: citeLabel(e), info: e.title, type: "variable", apply: applyArgument(e.key) })),
      ...[...new Set(info.bibKeys)].filter((k) => !keys.has(k)).map((key) => ({ label: key, detail: "\\bibitem", type: "variable", apply: applyArgument(key) })),
    ];
  } else if (command === "usepackage" || command === "RequirePackage") {
    options = PACKAGES.map((p) => ({ label: p, type: "namespace", apply: applyArgument(p) }));
  } else if (command === "documentclass") {
    options = CLASSES.map((c) => ({ label: c, type: "class", apply: applyArgument(c) }));
  } else if (command === "bibliography" || command === "addbibresource") {
    // \bibliography takes names without the .bib extension; biblatex's \addbibresource takes the file name.
    const bibs = (project?.files() ?? []).filter((f) => f.kind === "bib").map((f) => (command === "bibliography" ? withoutExt(f.path) : f.path));
    options = bibs.map((b) => ({ label: b, type: "text", apply: applyArgument(b) }));
  } else if (INPUT_COMMANDS.has(command)) {
    const tex = (project?.files() ?? []).filter((f) => f.kind === "tex" && f.path !== "main.tex" && f.path.endsWith(".tex"));
    options = tex.map((f) => ({ label: withoutExt(f.path), type: "text", apply: applyArgument(withoutExt(f.path)) }));
  } else if (command === "includegraphics") {
    const figures = (project?.files() ?? []).filter((f) => f.kind === "image" || f.kind === "pdf");
    options = figures.map((f) => ({ label: f.path, type: "text", apply: applyArgument(f.path) }));
  } else {
    return null;
  }
  if (options.length === 0) return null;
  return { from, options, validFor: /^[^,{}\s]*$/ };
};

// ---------------------------------------------------------------------------- extension

/** Enter on a fully typed command without arguments (e.g. `\item`) starts a new line instead of re-inserting it. */
function enterAfterExactCommand(view: EditorView): boolean {
  if (completionStatus(view.state) !== "active") return false;
  const selected = selectedCompletion(view.state);
  if (!selected || selected.apply) return false;
  const head = view.state.selection.main.head;
  const line = view.state.doc.lineAt(head);
  const typed = /\\[a-zA-Z@]*$/.exec(view.state.sliceDoc(line.from, head))?.[0];
  if (typed === selected.label) closeCompletion(view);
  return false;
}

// ---------------------------------------------------------------------------- \[ … \] pairs

const BACKSLASH_PAIRS: Record<string, string> = { "[": "]", "(": ")", "{": "}" };

/** Whether `pos` follows a backslash that starts a command (an odd run of them: `\\[` is a line break). */
function afterCommandBackslash(state: EditorState, pos: number): boolean {
  const line = state.doc.lineAt(pos);
  return (/\\*$/.exec(state.sliceDoc(line.from, pos))?.[0].length ?? 0) % 2 === 1;
}

const singleCursor = (state: EditorState) => state.selection.ranges.length === 1 && state.selection.main.empty;

/** Types `text` alone, without a closer. */
const typedAlone = (pos: number, text: string): TransactionSpec => ({
  changes: { from: pos, insert: text },
  selection: { anchor: pos + text.length },
  userEvent: "input.type",
  scrollIntoView: true,
});

/**
 * Typing `[`, `(` or `{` right after a command backslash also inserts `\]`, `\)` or `\}`, with the
 * cursor in between, unless text follows the cursor; typing the closing pair just before such a
 * closer steps over it instead of doubling it. Returns null when plain bracket handling applies.
 */
export function backslashPairInput(state: EditorState, text: string): TransactionSpec | null {
  if (!singleCursor(state)) return null;
  const pos = state.selection.main.head;
  if (!afterCommandBackslash(state, pos)) return null;
  const close = BACKSLASH_PAIRS[text];
  if (close) {
    if (!roomToClose(state, pos)) return typedAlone(pos, text);
    return { changes: { from: pos, insert: `${text}\\${close}` }, selection: { anchor: pos + 1 }, userEvent: "input.type", scrollIntoView: true };
  }
  if (Object.values(BACKSLASH_PAIRS).includes(text) && state.sliceDoc(pos, pos + 2) === `\\${text}`) {
    // The `\` just typed goes, and the cursor moves past the existing closer.
    return { changes: { from: pos - 1, to: pos }, selection: { anchor: pos + 1 }, userEvent: "input.type", scrollIntoView: true };
  }
  return null;
}

/** Backspace between an empty `\[` and `\]` removes the bracket and its closer, leaving the `\`. */
export function backslashPairDelete(state: EditorState): TransactionSpec | null {
  if (!singleCursor(state)) return null;
  const pos = state.selection.main.head;
  const close = BACKSLASH_PAIRS[state.sliceDoc(pos - 1, pos)];
  if (!close || state.sliceDoc(pos, pos + 2) !== `\\${close}` || !afterCommandBackslash(state, pos - 1)) return null;
  return { changes: { from: pos - 1, to: pos + 2 }, userEvent: "delete.backward", scrollIntoView: true };
}

// \left( … \right), and the sized \bigl( … \bigr) family.
const SIZED: Record<string, string> = { left: "right", bigl: "bigr", Bigl: "Bigr", biggl: "biggr", Biggl: "Biggr" };
const SIZED_NAMES = Object.keys(SIZED).join("|");
const SIZED_CLOSE_NAMES = Object.values(SIZED).join("|");
/** Delimiters that may follow \left, and those that follow \left\ (as in \left\{). */
const SIZED_DELIMS: Record<string, string> = { "(": ")", "[": "]", "|": "|" };
const SIZED_ESCAPED_DELIMS: Record<string, string> = { "{": "}", "|": "|" };
const SIZED_OPEN_BEFORE = new RegExp(`\\\\(${SIZED_NAMES})(\\\\?)$`);
const SIZED_CLOSE_BEFORE = new RegExp(`\\\\(?:${SIZED_CLOSE_NAMES})\\\\?$`);
const SIZED_PAIR_BEFORE = new RegExp(`\\\\(${SIZED_NAMES})(\\\\?)([(\\[|{])$`);

/** The text of the line before the cursor, and where it starts. */
function lineBefore(state: EditorState, pos: number) {
  const line = state.doc.lineAt(pos);
  return { from: line.from, text: state.sliceDoc(line.from, pos) };
}

/** A closing delimiter: `)`, `]`, `}`, `\]`, `\)`, `\}`, or \right (\bigr, …). */
const CLOSER_AHEAD = new RegExp(`^(?:[)\\]}]|\\\\[)\\]}]|\\\\(?:${SIZED_CLOSE_NAMES})(?![a-zA-Z]))`);

/**
 * Whether an opening bracket typed at `pos` gets its closer: at the end of the line, before a space,
 * or before a closing delimiter (including the `$` that ends a formula). Before other text it is
 * typed alone, so its closer can go after that text.
 */
function roomToClose(state: EditorState, pos: number): boolean {
  const ahead = state.sliceDoc(pos, Math.min(pos + 8, state.doc.lineAt(pos).to));
  if (!ahead || /^\s/.test(ahead) || CLOSER_AHEAD.test(ahead)) return true;
  return ahead[0] === "$" && inMathAt(state.doc, pos);
}

/** `(`, `[` or `{` before text is typed alone; otherwise closeBrackets adds its closer. */
export function plainBracketInput(state: EditorState, text: string): TransactionSpec | null {
  if (text.length !== 1 || !"([{".includes(text) || !singleCursor(state)) return null;
  const pos = state.selection.main.head;
  return roomToClose(state, pos) ? null : typedAlone(pos, text);
}

/** The closer for an opening delimiter typed after \left (or \left\), or undefined. */
function sizedCloser(name: string, escaped: boolean, open: string): string | undefined {
  const close = (escaped ? SIZED_ESCAPED_DELIMS : SIZED_DELIMS)[open];
  return close === undefined ? undefined : `\\${SIZED[name]}${escaped ? "\\" : ""}${close}`;
}

/**
 * Typing a delimiter right after \left (or \bigl, …) also inserts the matching \right one: `\left(`
 * gives `\left(|\right)`, `\left\{` gives `\left\{|\right\}`, unless text follows the cursor. Typing
 * `\right)` just before such a closer steps over it instead of doubling it. Returns null when other
 * handling applies.
 */
export function sizedPairInput(state: EditorState, text: string): TransactionSpec | null {
  if (!singleCursor(state)) return null;
  const pos = state.selection.main.head;
  const before = lineBefore(state, pos);
  const open = SIZED_OPEN_BEFORE.exec(before.text);
  if (open && afterCommandBackslash(state, before.from + open.index + 1)) {
    const closer = sizedCloser(open[1], open[2] === "\\", text);
    if (closer && !roomToClose(state, pos)) return typedAlone(pos, text);
    if (closer) return { changes: { from: pos, insert: text + closer }, selection: { anchor: pos + 1 }, userEvent: "input.type", scrollIntoView: true };
  }
  const typed = SIZED_CLOSE_BEFORE.exec(before.text);
  if (typed && afterCommandBackslash(state, before.from + typed.index + 1)) {
    const closer = typed[0] + text;
    if (state.sliceDoc(pos, pos + closer.length) === closer) {
      const start = pos - typed[0].length;
      return { changes: { from: start, to: pos }, selection: { anchor: start + closer.length }, userEvent: "input.type", scrollIntoView: true };
    }
  }
  return null;
}

/** Backspace in an empty `\left(|\right)` removes the delimiter and its \right closer, leaving `\left`. */
export function sizedPairDelete(state: EditorState): TransactionSpec | null {
  if (!singleCursor(state)) return null;
  const pos = state.selection.main.head;
  const before = lineBefore(state, pos);
  const m = SIZED_PAIR_BEFORE.exec(before.text);
  if (!m || !afterCommandBackslash(state, before.from + m.index + 1)) return null;
  const closer = sizedCloser(m[1], m[2] === "\\", m[3]);
  if (!closer || state.sliceDoc(pos, pos + closer.length) !== closer) return null;
  return { changes: { from: pos - 1, to: pos + closer.length }, userEvent: "delete.backward", scrollIntoView: true };
}

/** Before `|`: an operand (a letter, digit or closing bracket), after which a `|` closes an absolute value. */
const OPERAND = /[\p{L}\p{N})\]}]/u;

/**
 * In math, a `|` where an absolute value would open (at the start, or after a space, an operator or an
 * opening bracket) also inserts the closing `|`, unless text follows the cursor; typing `|` just before
 * a `|` steps over it. Not in text, where `|` is mostly a table rule, and not after a backslash (`\|`
 * is a norm bar).
 */
export function barPairInput(state: EditorState, text: string): TransactionSpec | null {
  if (text !== "|" || !singleCursor(state)) return null;
  const pos = state.selection.main.head;
  const prev = state.sliceDoc(pos - 1, pos);
  if (prev === "\\" || !inMathAt(state.doc, pos)) return null;
  if (state.sliceDoc(pos, pos + 1) === "|") return { selection: { anchor: pos + 1 }, userEvent: "input.type", scrollIntoView: true };
  if (OPERAND.test(prev) || !roomToClose(state, pos)) return null;
  return { changes: { from: pos, insert: "||" }, selection: { anchor: pos + 1 }, userEvent: "input.type", scrollIntoView: true };
}

/**
 * In text, `$` starts a formula and also inserts the closing `$`, unless text follows the cursor. In
 * math, `$` just before a `$` steps over it, except in an empty `$|$`, where it makes `$$|$$`. Not
 * after a backslash (`\$` is a dollar sign) or in a comment.
 */
export function dollarPairInput(state: EditorState, text: string): TransactionSpec | null {
  if (text !== "$" || !singleCursor(state)) return null;
  const pos = state.selection.main.head;
  const before = lineBefore(state, pos);
  if (afterCommandBackslash(state, pos) || stripComment(before.text) !== before.text) return null;
  if (!inMathAt(state.doc, pos)) {
    if (!roomToClose(state, pos)) return null;
    return { changes: { from: pos, insert: "$$" }, selection: { anchor: pos + 1 }, userEvent: "input.type", scrollIntoView: true };
  }
  if (state.sliceDoc(pos, pos + 1) !== "$") return null;
  if (openingDollars(state, pos) === 1) {
    return { changes: { from: pos, insert: "$$" }, selection: { anchor: pos + 1 }, userEvent: "input.type", scrollIntoView: true };
  }
  return { selection: { anchor: pos + 1 }, userEvent: "input.type", scrollIntoView: true };
}

/** How many `$` just before `pos` (one or two) open the formula `pos` is in; 0 if they close one, or there are none. */
function openingDollars(state: EditorState, pos: number): number {
  const run = pos >= 2 && state.sliceDoc(pos - 2, pos) === "$$" ? 2 : state.sliceDoc(pos - 1, pos) === "$" ? 1 : 0;
  if (!run || state.sliceDoc(pos - run - 1, pos - run) === "\\") return 0;
  return !inMathAt(state.doc, pos - run) && inMathAt(state.doc, pos) ? run : 0;
}

/** Backspace in an empty `$|$` removes both dollars, and in an empty `$$|$$` one on each side. */
export function dollarPairDelete(state: EditorState): TransactionSpec | null {
  if (!singleCursor(state)) return null;
  const pos = state.selection.main.head;
  if (state.sliceDoc(pos, pos + 1) !== "$") return null;
  const run = openingDollars(state, pos);
  if (!run || state.sliceDoc(pos, pos + run) !== "$".repeat(run)) return null;
  return { changes: { from: pos - 1, to: pos + 1 }, userEvent: "delete.backward", scrollIntoView: true };
}

/** Backspace in an empty `||` in math removes both bars. */
export function barPairDelete(state: EditorState): TransactionSpec | null {
  if (!singleCursor(state)) return null;
  const pos = state.selection.main.head;
  if (state.sliceDoc(pos - 1, pos + 1) !== "||" || state.sliceDoc(pos - 2, pos - 1) === "\\" || !inMathAt(state.doc, pos)) return null;
  return { changes: { from: pos - 1, to: pos + 1 }, userEvent: "delete.backward", scrollIntoView: true };
}

const backslashPairs: Extension = [
  EditorView.inputHandler.of((view, from, to, text) => {
    if (view.composing || from !== to || from !== view.state.selection.main.head) return false;
    const spec =
      sizedPairInput(view.state, text) ??
      backslashPairInput(view.state, text) ??
      barPairInput(view.state, text) ??
      dollarPairInput(view.state, text) ??
      plainBracketInput(view.state, text);
    if (spec) view.dispatch(spec);
    return spec !== null;
  }),
  keymap.of([
    {
      key: "Backspace",
      run: (view) => {
        const spec = sizedPairDelete(view.state) ?? backslashPairDelete(view.state) ?? barPairDelete(view.state) ?? dollarPairDelete(view.state);
        if (spec) view.dispatch(spec);
        return spec !== null;
      },
    },
  ]),
];

const completionTheme = EditorView.theme({
  ".cm-tooltip.cm-tooltip-autocomplete": {
    backgroundColor: "var(--panel)",
    border: "1px solid var(--border)",
    borderRadius: "6px",
    boxShadow: "var(--shadow)",
    overflow: "hidden",
  },
  ".cm-tooltip.cm-tooltip-autocomplete > ul": { fontFamily: "var(--mono)", fontSize: "12.5px", maxHeight: "17em", minWidth: "16em" },
  ".cm-tooltip.cm-tooltip-autocomplete > ul > li": { padding: "2px 10px", color: "var(--text)", lineHeight: "1.55" },
  ".cm-tooltip.cm-tooltip-autocomplete > ul > li[aria-selected]": { backgroundColor: "var(--accent-soft)", color: "var(--text)" },
  ".cm-completionMatchedText": { textDecoration: "none", fontWeight: "700", color: "var(--accent)" },
  ".cm-completionDetail": { color: "var(--text-faint)", fontStyle: "normal", fontSize: "11px", marginLeft: "1.5em", float: "right" },
  ".cm-tooltip.cm-completionInfo": {
    maxWidth: "320px",
    padding: "6px 10px",
    border: "1px solid var(--border)",
    borderRadius: "6px",
    backgroundColor: "var(--panel)",
    color: "var(--text-muted)",
    fontSize: "12px",
    boxShadow: "var(--shadow)",
  },
});

export function latexAutocomplete(project?: ProjectContext): Extension[] {
  return [
    // Before autocompletion() so these run ahead of its own Enter binding, and ahead of snippet
    // field navigation, so Tab accepts an open completion list.
    Prec.highest(
      keymap.of([
        { key: "Tab", run: acceptCompletion },
        { key: "Enter", run: enterAfterExactCommand },
      ]),
    ),
    autocompletion({ override: [commandSource(project), argumentSource(project)], icons: false, maxRenderedOptions: 60 }),
    // Close {, [ and ( automatically (not quotes, which mean other things in LaTeX), and \[, \(, \{
    // and $ with \], \), \} and $ (ahead of closeBrackets, which handles single characters only).
    // backslashPairs decides when a closer is added; closeBrackets only adds it.
    Prec.high(backslashPairs),
    EditorState.languageData.of(() => [{ closeBrackets: { brackets: ["(", "[", "{"], before: ")]}\\$" } }]),
    closeBrackets(),
    keymap.of(closeBracketsKeymap),
    completionTheme,
  ];
}
