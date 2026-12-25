// Lean 4 syntax highlighting: a CodeMirror stream language and a tiny HTML highlighter for snippets.
import { StreamLanguage, type StreamParser } from "@codemirror/language";

const KEYWORDS = new Set(
  (
    "theorem lemma def abbrev example instance structure class inductive where extends deriving " +
    "namespace section end open variable universe import noncomputable private protected local " +
    "set_option attribute in fun λ let have show from by at with match if then else do return " +
    "calc suffices obtain using forall exists mutual partial unsafe macro syntax notation"
  ).split(" "),
);

const TACTICS = new Set(
  (
    "intro intros exact apply refine rw rwa simp simp_all simpa norm_num ring ring_nf linarith nlinarith " +
    "positivity omega decide induction cases rcases obtain constructor use exists left right unfold " +
    "field_simp push_cast norm_cast exact_mod_cast gcongr aesop tauto trivial rfl contradiction exfalso " +
    "specialize subst funext ext congr conv split_ifs by_cases by_contra push_neg interval_cases " +
    "sorry admit calc show change convert symm trans assumption infer_instance first try repeat all_goals any_goals"
  ).split(" "),
);

interface State {
  blockDepth: number;
}

const parser: StreamParser<State> = {
  name: "lean4",
  startState: () => ({ blockDepth: 0 }),
  token(stream, state) {
    if (state.blockDepth > 0) {
      while (!stream.eol()) {
        if (stream.match("/-")) state.blockDepth++;
        else if (stream.match("-/")) {
          state.blockDepth--;
          if (state.blockDepth === 0) break;
        } else stream.next();
      }
      return "comment";
    }
    if (stream.eatSpace()) return null;
    if (stream.match(/^--\s*@(tex|issue)\b.*/)) return "meta";
    if (stream.match("--")) {
      stream.skipToEnd();
      return "comment";
    }
    if (stream.match("/-")) {
      state.blockDepth = 1;
      return "comment";
    }
    if (stream.match(/^"(?:[^"\\]|\\.)*"?/)) return "string";
    if (stream.match(/^\d+(\.\d+)?/)) return "number";
    if (stream.match(/^@\[[^\]]*\]/)) return "meta";
    const word = stream.match(/^[A-Za-z_À-ɏͰ-Ͽἀ-῿][\w'.!?À-ɏͰ-Ͽ₀-ₜ]*/);
    if (word) {
      const w = (word as RegExpMatchArray)[0];
      if (w === "sorry" || w === "admit") return "invalid";
      if (KEYWORDS.has(w)) return "keyword";
      if (TACTICS.has(w)) return "builtin";
      if (/^[A-Z]/.test(w)) return "typeName";
      return "variableName";
    }
    if (stream.match(/^[:=→←↔∀∃λ∑∏≤≥≠<>+\-*/^|&∧∨¬∘•⟨⟩]+/)) return "operator";
    stream.next();
    return null;
  },
};

export const leanLanguage = StreamLanguage.define(parser);

const esc = (s: string) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");

/** Highlights a Lean snippet as HTML (used in popovers, where a full editor would be overkill). */
export function highlightLeanHtml(code: string): string {
  const state = parser.startState!(2);
  return code
    .split("\n")
    .map((line) => {
      let out = "";
      let pos = 0;
      const stream = makeStream(line);
      while (!stream.eol()) {
        const style = parser.token(stream as never, state);
        const text = line.slice(pos, stream.pos);
        pos = stream.pos;
        out += style ? `<span class="tok-${style}">${esc(text)}</span>` : esc(text);
        stream.start = stream.pos;
      }
      return out;
    })
    .join("\n");
}

function makeStream(line: string) {
  return {
    pos: 0,
    start: 0,
    string: line,
    eol() {
      return this.pos >= line.length;
    },
    next() {
      return this.pos < line.length ? line[this.pos++] : undefined;
    },
    eatSpace() {
      const start = this.pos;
      while (this.pos < line.length && /\s/.test(line[this.pos])) this.pos++;
      return this.pos > start;
    },
    skipToEnd() {
      this.pos = line.length;
    },
    match(pattern: string | RegExp) {
      if (typeof pattern === "string") {
        if (line.startsWith(pattern, this.pos)) {
          this.pos += pattern.length;
          return true;
        }
        return null;
      }
      const m = pattern.exec(line.slice(this.pos));
      if (m && m.index === 0) {
        this.pos += m[0].length;
        return m;
      }
      return null;
    },
  };
}
