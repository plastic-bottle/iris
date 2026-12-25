// Finds brackets and bars in formulas that don't pair up. Some are slips, others intentional (half-open
// intervals, a single | in set-builder notation or for divisibility), so the findings go to the
// reviewing AI as suspects to judge, not straight to the author. Unbalanced { } are left out: LaTeX
// reports those as compile errors.
import { stripComment } from "./flatten.ts";

export interface DelimiterProblem {
  /** 1-based line of the delimiter. */
  line: number;
  /** "`(` is never closed", … */
  message: string;
}

type Kind = "paren" | "brace" | "angle" | "floor" | "ceil" | "bar" | "norm" | "any";
type Side = "open" | "close" | "either";
interface Delim {
  kind: Kind;
  side: Side;
}

/**
 * ( and [ (and ) and ]) pair with each other, for half-open intervals like [0,1). Only ( ) [ ] | are
 * delimiters on their own; < > . / are, only after \left, \bigl, ….
 */
const PLAIN = new Set(["(", ")", "[", "]", "|"]);
const CHARS: Record<string, Delim> = {
  "(": { kind: "paren", side: "open" },
  "[": { kind: "paren", side: "open" },
  ")": { kind: "paren", side: "close" },
  "]": { kind: "paren", side: "close" },
  "|": { kind: "bar", side: "either" },
  "<": { kind: "angle", side: "open" },
  ">": { kind: "angle", side: "close" },
  ".": { kind: "any", side: "either" },
  "/": { kind: "any", side: "either" },
};
const NAMED: Record<string, Delim> = {
  "\\{": { kind: "brace", side: "open" },
  "\\}": { kind: "brace", side: "close" },
  "\\lbrace": { kind: "brace", side: "open" },
  "\\rbrace": { kind: "brace", side: "close" },
  "\\lbrack": { kind: "paren", side: "open" },
  "\\rbrack": { kind: "paren", side: "close" },
  "\\langle": { kind: "angle", side: "open" },
  "\\rangle": { kind: "angle", side: "close" },
  "\\lfloor": { kind: "floor", side: "open" },
  "\\rfloor": { kind: "floor", side: "close" },
  "\\lceil": { kind: "ceil", side: "open" },
  "\\rceil": { kind: "ceil", side: "close" },
  "\\lvert": { kind: "bar", side: "open" },
  "\\rvert": { kind: "bar", side: "close" },
  "\\lVert": { kind: "norm", side: "open" },
  "\\rVert": { kind: "norm", side: "close" },
  "\\vert": { kind: "bar", side: "either" },
  "\\|": { kind: "norm", side: "either" },
  "\\Vert": { kind: "norm", side: "either" },
};
/** Size commands: which side the delimiter after them is on (`plain`: its own). */
const SIZES: Record<string, "open" | "close" | "middle" | "plain"> = {};
for (const s of ["big", "Big", "bigg", "Bigg"]) {
  SIZES[`\\${s}`] = "plain";
  SIZES[`\\${s}l`] = "open";
  SIZES[`\\${s}r`] = "close";
  SIZES[`\\${s}m`] = "middle";
}
Object.assign(SIZES, { "\\left": "open", "\\right": "close", "\\middle": "middle" });

/** Commands whose braced argument is text or a name, not part of the formula. */
const TEXT_ARGS = new Set([
  "\\text",
  "\\textrm",
  "\\textit",
  "\\textbf",
  "\\textsf",
  "\\texttt",
  "\\textup",
  "\\mbox",
  "\\hbox",
  "\\intertext",
  "\\shortintertext",
  "\\operatorname",
  "\\operatorname*",
  "\\label",
  "\\ref",
  "\\eqref",
  "\\cite",
  "\\tag",
  "\\tag*",
]);

const MATH_ENV = /^\\begin\s*\{((?:equation|align|alignat|flalign|gather|multline|eqnarray|math|displaymath)\*?)\}/;
/** Environments inside formulas that take an argument in braces right after their name. */
const WITH_ARGUMENT = /^(?:array|subarray|tabular|alignedat|xalignat|xxalignat)\*?$/;

/** Blanks out comments and verbatim text, keeping every other character (and line) in place. */
function cleaned(source: string): string {
  const text = source
    .split("\n")
    .map((l) => {
      const kept = stripComment(l);
      return kept + " ".repeat(l.length - kept.length);
    })
    .join("\n");
  const blank = (s: string) => s.replace(/[^\n]/g, " ");
  return text
    .replace(/\\begin\s*\{(verbatim\*?|Verbatim|lstlisting|minted|comment)\}[\s\S]*?\\end\s*\{\1\}/g, blank)
    .replace(/\\verb\*?([^a-zA-Z\s])[^\n]*?\1/g, blank);
}

/** Where `token` next occurs from `from`, skipping escaped characters; -1 if it doesn't. */
function findClosing(t: string, token: string, from: number): number {
  for (let k = from; k < t.length; k++) {
    if (t.startsWith(token, k)) return k;
    if (t[k] === "\\") k++;
  }
  return -1;
}

/** The closing $ (or $$) from `from`; inline math can't run past a blank line. */
function findDollar(t: string, from: number, display: boolean): number {
  for (let k = from; k < t.length; k++) {
    if (t[k] === "\\") k++;
    else if (t[k] === "$" && (!display || t[k + 1] === "$")) return k;
    else if (!display && t[k] === "\n" && /^[ \t]*(\n|$)/.test(t.slice(k + 1, k + 200))) return -1;
  }
  return -1;
}

/** The formulas: the content ranges of $…$, $$…$$, \(…\), \[…\] and math environments. */
function formulas(t: string): Array<{ from: number; to: number }> {
  const out: Array<{ from: number; to: number }> = [];
  let i = 0;
  while (i < t.length) {
    if (t[i] === "\\") {
      const env = MATH_ENV.exec(t.slice(i, i + 60));
      if (env) {
        const end = new RegExp(`\\\\end\\s*\\{${env[1].replace("*", "\\*")}\\}`, "g");
        end.lastIndex = i + env[0].length;
        const m = end.exec(t);
        if (m) {
          out.push({ from: i + env[0].length, to: m.index });
          i = m.index + m[0].length;
          continue;
        }
      } else if (t[i + 1] === "[" || t[i + 1] === "(") {
        const close = t[i + 1] === "[" ? "\\]" : "\\)";
        const end = findClosing(t, close, i + 2);
        if (end >= 0) {
          out.push({ from: i + 2, to: end });
          i = end + 2;
          continue;
        }
      }
      i += 2;
    } else if (t[i] === "$") {
      const display = t[i + 1] === "$";
      const open = display ? 2 : 1;
      const end = findDollar(t, i + open, display);
      if (end >= 0) {
        out.push({ from: i + open, to: end });
        i = end + open;
      } else {
        i += open;
      }
    } else {
      i++;
    }
  }
  return out;
}

/** The index just past the group that opens at `k` (`open` … `close`, nested, escapes skipped). */
function skipGroup(t: string, k: number, open: string, close: string, end: number): number {
  let depth = 0;
  for (; k < end; k++) {
    if (t[k] === "\\") k++;
    else if (t[k] === open) depth++;
    else if (t[k] === close && --depth === 0) return k + 1;
  }
  return end;
}

const skipSpace = (t: string, k: number, end: number) => {
  while (k < end && /\s/.test(t[k])) k++;
  return k;
};

/** A delimiter command or character at `k`: its text and length. */
function readDelimiter(t: string, k: number): { text: string; delim: Delim | undefined } {
  if (t[k] === "\\") {
    const word = /^\\(?:[a-zA-Z]+|.)/.exec(t.slice(k, k + 40))?.[0] ?? "\\";
    return { text: word, delim: NAMED[word] };
  }
  return { text: t[k] ?? "", delim: CHARS[t[k]] };
}

const CLOSER_OF: Record<string, string> = { "(": ")", "[": "]" };

function checkFormula(t: string, from: number, to: number, report: (pos: number, message: string) => void) {
  const stack: Array<{ kind: Kind; text: string; char: string; pos: number }> = [];
  const open = (kind: Kind, text: string, char: string, pos: number) => stack.push({ kind, text, char, pos });
  const close = (kind: Kind, text: string, char: string, pos: number) => {
    let j = stack.length - 1;
    while (j >= 0 && !(stack[j].kind === kind || stack[j].kind === "any" || kind === "any")) j--;
    if (j < 0) {
      report(pos, `\`${text}\` has no matching opening delimiter`);
      return;
    }
    for (let x = stack.length - 1; x > j; x--) report(stack[x].pos, `\`${stack[x].text}\` is never closed`);
    const opener = stack[j];
    stack.length = j;
    // ( … ] and [ … ) are half-open intervals, which have a comma; otherwise they're a mismatch.
    const want = CLOSER_OF[opener.char];
    if (want && (char === ")" || char === "]") && char !== want && !t.slice(opener.pos, pos).includes(",")) {
      report(pos, `\`${opener.text}\` is closed by \`${text}\``);
    }
  };
  /** `after`: where the text after the delimiter starts. */
  const handle = (d: Delim, text: string, char: string, pos: number, after: number, side: Side = d.side) => {
    if (side === "open") open(d.kind, text, char, pos);
    else if (side === "close") close(d.kind, text, char, pos);
    else if (d.kind === "any") return;
    // A bar closes an open bar of its kind, and otherwise opens one, unless a sub- or superscript
    // follows: then it's an evaluation or restriction bar, as in f|_{x=0} or \big|_a^b.
    else if (stack.length && stack[stack.length - 1].kind === d.kind) close(d.kind, text, char, pos);
    else if (!/^\s*[_^]/.test(t.slice(after, after + 8))) open(d.kind, text, char, pos);
  };

  let k = from;
  while (k < to) {
    const c = t[k];
    if (c !== "\\") {
      if (PLAIN.has(c)) handle(CHARS[c], c, c, k, k + 1);
      k++;
      continue;
    }
    const word = /^\\(?:[a-zA-Z]+\*?|.)/.exec(t.slice(k, k + 40))?.[0] ?? "\\";
    const at = k;
    k += word.length;
    if (word === "\\\\") {
      // A line break, with an optional length: \\[2pt]
      k = skipSpace(t, t[k] === "*" ? k + 1 : k, to);
      if (t[k] === "[") k = skipGroup(t, k, "[", "]", to);
    } else if (TEXT_ARGS.has(word)) {
      k = skipSpace(t, k, to);
      if (t[k] === "{") k = skipGroup(t, k, "{", "}", to);
    } else if (word === "\\begin" || word === "\\end") {
      // The environment name, and for \begin its arguments: a position like [t], and the column spec
      // of an array (which has bars) or the column count of alignedat.
      k = skipSpace(t, k, to);
      const name = /^\{([a-zA-Z*]+)\}/.exec(t.slice(k, k + 40));
      if (!name) continue;
      k += name[0].length;
      if (word === "\\end") continue;
      const position = /^\[[a-zA-Z]{0,3}\]/.exec(t.slice(k, k + 6));
      if (position) k += position[0].length;
      if (WITH_ARGUMENT.test(name[1]) && t[skipSpace(t, k, to)] === "{") k = skipGroup(t, skipSpace(t, k, to), "{", "}", to);
    } else if (SIZES[word]) {
      k = skipSpace(t, k, to);
      const { text, delim } = readDelimiter(t, k);
      if (!delim) continue;
      k += text.length;
      const side = SIZES[word];
      if (side !== "middle") handle(delim, `${word}${text}`, text, at, k, side === "plain" ? delim.side : side);
    } else if (NAMED[word]) {
      handle(NAMED[word], word, word, at, k);
    }
  }
  for (const s of stack) report(s.pos, `\`${s.text}\` is never closed`);
}

export function findUnbalancedDelimiters(source: string, limit = 40): DelimiterProblem[] {
  const t = cleaned(source);
  const lineStarts = [0];
  for (let k = 0; k < t.length; k++) if (t[k] === "\n") lineStarts.push(k + 1);
  const lineOf = (pos: number) => {
    let lo = 0;
    let hi = lineStarts.length - 1;
    while (lo < hi) {
      const mid = (lo + hi + 1) >> 1;
      if (lineStarts[mid] <= pos) lo = mid;
      else hi = mid - 1;
    }
    return lo + 1;
  };
  const out: DelimiterProblem[] = [];
  for (const f of formulas(t)) {
    checkFormula(t, f.from, f.to, (pos, message) => out.push({ line: lineOf(pos), message }));
  }
  return out.sort((a, b) => a.line - b.line).slice(0, limit);
}
