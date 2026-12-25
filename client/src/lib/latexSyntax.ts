// LaTeX syntax highlighting in the colors of Overleaf's default theme (TextMate): CodeMirror's stex
// tokenizer, with each kind of token styled the way Overleaf's LaTeX grammar styles it. Commands in
// text are blue; commands in math, control symbols and \[ \] purple; math green; names in braces
// (environments, labels, keys) teal. Grouping brackets { } [ ] keep the text color, so the structure
// of a formula stands out.
import { HighlightStyle, StreamLanguage, StringStream, syntaxHighlighting, type StreamParser } from "@codemirror/language";
import { stex } from "@codemirror/legacy-modes/mode/stex";
import type { Text } from "@codemirror/state";
import { Tag } from "@lezer/highlight";

const tags = {
  /** Commands in text (\section, \begin), package and class names, and \\, & and ~. */
  command: Tag.define(),
  /** Commands in math (\frac, \left), control symbols (\{, \%, \,) and \[ \] \( \). */
  literal: Tag.define(),
  /** Math, including $. */
  math: Tag.define(),
  /** Environment names, labels, references, citation keys, class and package options. */
  name: Tag.define(),
  comment: Tag.define(),
  /** { } [ ]: no color, so they take the text color. */
  group: Tag.define(),
};

/** Environments whose content is math, though stex reads it as text. */
const MATH_ENV = /^\\begin\s*\{((?:equation|align|alignat|flalign|gather|multline|eqnarray|math|displaymath)\*?)\}/;
const endOf = (env: string) => new RegExp(`^\\\\end\\s*\\{${env.replace("*", "\\*")}\\}`);
/** Commands whose braced argument names a package or class (blue), with options in brackets (teal). */
const PACKAGE_CMD = /^\\(?:usepackage|RequirePackage|documentclass|LoadClass)$/;

interface State {
  inner: unknown;
  /** Inside $…$, \[…\] or \(…\): stex switches modes on these, and marks each switch as "keyword". */
  math: boolean;
  /** Inside a math environment: its name. */
  env: string | null;
  /** After `\begin{align}` (say), until its closing brace. */
  entering: string | null;
  /** Reading `\begin{cases}` or `\end{cases}` inside math: 1 after the command, 2 after its `{`. */
  mathArg: 0 | 1 | 2;
  /** Right after \left, \right, \bigl, …: the delimiter that follows is part of the command. */
  delim: boolean;
  /** In text: the command whose arguments come next, and the bracket of the argument being read. */
  argCmd: string | null;
  argBracket: string | null;
}

const inner = stex as StreamParser<unknown>;
const CONTROL_WORD = /^\\[a-zA-Z@]/;
const SIZED_DELIMITER = /^\\(?:left|right|middle|[bB]igg?[lrm]?)$/;

/** Tokens styled the same in text and math: \\ and other control symbols, & and ~. */
function sharedToken(stream: StringStream): string | undefined {
  if (stream.match("\\\\") || stream.match(/^[&~]/)) return "command";
  // Not \[ \( \] \), which stex has to see to enter and leave math mode.
  if (!stream.match(/^\\[[\]()]/, false) && stream.match(/^\\[^a-zA-Z@\s]/)) return "literal";
  return undefined;
}

/**
 * Inside math: the delimiter after \left or \right, and `\begin{cases}` / `\end{cases}`, which stex
 * would read as math.
 */
function mathEnvToken(stream: StringStream, state: State): string | undefined {
  if (state.delim) {
    state.delim = false;
    if (stream.match(/^\s*[()[\]|.<>/]/)) return "literal";
  }
  if (state.mathArg === 1) {
    state.mathArg = 0;
    if (stream.match(/^\s*\{/)) {
      state.mathArg = 2;
      return "group";
    }
  } else if (state.mathArg === 2) {
    if (stream.match(/^[a-zA-Z*]+/)) return "name";
    state.mathArg = 0;
    if (stream.match("}")) return "group";
  }
  if (stream.match(/^\\(?:begin|end)(?![a-zA-Z@])/)) {
    state.mathArg = 1;
    return "command";
  }
  return undefined;
}

/** $ is math; $$ and the \[ \] \( \) delimiters are not. */
const delimiter = (text: string) => (text === "$" ? "math" : text === "$$" ? "command" : "literal");

export const latexParser: StreamParser<State> = {
  name: "stex",
  startState: (indentUnit) => ({
    inner: inner.startState!(indentUnit),
    math: false,
    env: null,
    entering: null,
    mathArg: 0,
    delim: false,
    argCmd: null,
    argBracket: null,
  }),
  copyState: (s) => ({ ...s, inner: inner.copyState!(s.inner) }),
  token(stream, state) {
    if (state.env && stream.match(endOf(state.env), false)) state.env = null;
    else if (!state.math && !state.env && !state.entering) {
      const m = stream.match(MATH_ENV, false);
      state.entering = m && typeof m === "object" ? m[1] : null;
    }
    const inMath = state.math || state.env !== null;
    if (inMath) {
      const own = mathEnvToken(stream, state) ?? sharedToken(stream);
      if (own !== undefined) return own;
    } else {
      state.mathArg = 0;
      const own = sharedToken(stream);
      if (own !== undefined) {
        if (!state.argBracket) state.argCmd = null;
        return own;
      }
    }

    const style = inner.token(stream, state.inner);
    const text = stream.current().trim();
    if (style === "keyword") {
      state.math = !state.math;
      state.argCmd = state.argBracket = null;
      return delimiter(text);
    }
    if (state.entering && text === "}") {
      state.env = state.entering;
      state.entering = null;
    }
    if (style === "comment") return "comment";
    if (!text) return null;
    if (inMath) {
      if (text === "{" || text === "}" || text === "[" || text === "]") return "group";
      if (!CONTROL_WORD.test(text)) return "math"; // stex calls anything it doesn't know (like ".") an error
      state.delim = SIZED_DELIMITER.test(text);
      return "literal";
    }

    // Text. Follow a command's arguments, to color package and class names.
    if (CONTROL_WORD.test(text)) {
      state.argCmd = text;
      state.argBracket = null;
      return "command";
    }
    if (text === "{" || text === "[" || text === "}" || text === "]") {
      if (state.argCmd && !state.argBracket && (text === "{" || text === "[")) state.argBracket = text;
      else if (state.argBracket && (text === "}" || text === "]")) state.argBracket = null;
      // An unmatched } or ] is an error.
      return style === "error" ? style : "group";
    }
    if (!state.argBracket) state.argCmd = null;
    else if (state.argCmd && PACKAGE_CMD.test(state.argCmd)) return state.argBracket === "{" ? "command" : "name";
    // stex calls both names in braces (\begin{theorem}, \label{…}) and numbers in text "atom".
    if (style === "atom") return /^\d/.test(text) ? null : "name";
    return style;
  },
  // A blank line ends a paragraph, and with it any math left open (stex resets too).
  blankLine: (state, indentUnit) => {
    inner.blankLine?.(state.inner, indentUnit);
    Object.assign(state, { math: false, env: null, entering: null, mathArg: 0, delim: false, argCmd: null, argBracket: null });
  },
  languageData: inner.languageData,
  tokenTable: tags,
};

export const latexLanguage = StreamLanguage.define(latexParser);

/** Whether `pos` is inside math, from reading its paragraph (math can't span a blank line). */
export function inMathAt(doc: Text, pos: number): boolean {
  const current = doc.lineAt(pos).number;
  let first = current;
  for (let n = current - 1; n >= 1 && current - n <= 300 && doc.line(n).text.trim(); n--) first = n;
  const state = latexParser.startState!(2);
  for (let n = first; n <= doc.lines; n++) {
    const line = doc.line(n);
    const stream = new StringStream(line.text.slice(0, Math.min(line.to, pos) - line.from), 4, 2);
    while (!stream.eol()) {
      latexParser.token(stream, state);
      if (stream.pos === stream.start) stream.next();
      stream.start = stream.pos;
    }
    if (line.to >= pos) break;
  }
  return state.math || state.env !== null;
}

export const latexHighlighting = syntaxHighlighting(
  HighlightStyle.define([
    { tag: tags.command, color: "var(--ltx-command)" },
    { tag: tags.literal, color: "var(--ltx-literal)" },
    { tag: tags.math, color: "var(--ltx-math)" },
    { tag: tags.name, color: "var(--ltx-name)" },
    { tag: tags.comment, color: "var(--ltx-comment)" },
  ]),
);
