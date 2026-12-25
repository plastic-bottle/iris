import assert from "node:assert/strict";
import { test } from "node:test";
import { EditorState, Text } from "@codemirror/state";
import {
  backslashPairDelete,
  backslashPairInput,
  barPairDelete,
  barPairInput,
  dollarPairDelete,
  dollarPairInput,
  hasMatchingEnd,
  openEnvironments,
  plainBracketInput,
  scanDocument,
  sizedPairDelete,
  sizedPairInput,
  stripComment,
} from "../client/src/lib/latexComplete.ts";

const doc = (s: string) => Text.of(s.split("\n"));

test("comments are stripped at the first unescaped %", () => {
  assert.equal(stripComment("50\\% of x % note"), "50\\% of x ");
  assert.equal(stripComment("a \\\\% b"), "a \\\\");
});

test("the document scan finds labels, bibitems, macros and theorem environments", () => {
  const info = scanDocument(
    doc(
      [
        "\\newcommand{\\R}{\\mathbb{R}}",
        "\\newcommand\\norm[1]{\\lVert #1 \\rVert}",
        "\\newcommand{\\pair}[2][0]{(#1, #2)}",
        "\\DeclareMathOperator{\\rank}{rank}",
        "\\newtheorem{lemma}{Lemma}",
        "% \\label{commented}",
        "\\begin{lemma}\\label{lem:a} $\\R$ \\end{lemma}",
        "\\bibitem[K]{knuth} Knuth.",
      ].join("\n"),
    ),
  );
  assert.deepEqual(info.labels, [{ key: "lem:a", line: 7 }]);
  assert.deepEqual(info.bibKeys, ["knuth"]);
  assert.deepEqual(
    info.macros.map((m) => [m.name, m.args.map((a) => a.kind).join(",")]),
    [
      ["R", ""],
      ["norm", "req"],
      ["pair", "opt,req"],
      ["rank", ""],
    ],
  );
  assert.deepEqual(info.envs.map((e) => e.name), ["lemma"]);
  assert.equal(info.used.get("R"), 2);
});

test("a new \\begin gets an \\end, but renaming an existing one doesn't add another", () => {
  const fresh = doc("\\begin{document}\n\\begin{ite}\ntext\n\\end{document}");
  const from = fresh.toString().indexOf("\\begin{ite}");
  assert.deepEqual(openEnvironments(fresh, from), ["document"]);
  assert.equal(hasMatchingEnd(fresh, from, from + "\\begin{ite}".length), false);

  const renaming = doc("\\begin{document}\n\\begin{ite}\n\\item a\n\\end{enumerate}\n\\end{document}");
  const at = renaming.toString().indexOf("\\begin{ite}");
  assert.equal(hasMatchingEnd(renaming, at, at + "\\begin{ite}".length), true);

  const nested = doc("\\begin{document}\n\\begin{al}\n\\begin{proof}x\\end{proof}\n\\end{document}");
  const n = nested.toString().indexOf("\\begin{al}");
  assert.equal(hasMatchingEnd(nested, n, n + "\\begin{al}".length), false);
});

// "|" marks the cursor.
const at = (s: string) => EditorState.create({ doc: s.replace("|", ""), selection: { anchor: s.indexOf("|") } });
const show = (st: EditorState) => `${st.sliceDoc(0, st.selection.main.head)}|${st.sliceDoc(st.selection.main.head)}`;
const type = (s: string, ch: string) => {
  const st = at(s);
  const spec = backslashPairInput(st, ch);
  return spec ? show(st.update(spec).state) : null;
};
const backspace = (s: string) => {
  const st = at(s);
  const spec = backslashPairDelete(st);
  return spec ? show(st.update(spec).state) : null;
};

test("typing \\[, \\( or \\{ adds the closing \\], \\) or \\}", () => {
  assert.equal(type(String.raw`\|`, "["), String.raw`\[|\]`);
  assert.equal(type(String.raw`x = \|`, "("), String.raw`x = \(|\)`);
  assert.equal(type(String.raw`$\|$`, "{"), String.raw`$\{|\}$`);
  // \\[2pt] is a line break with a length, and plain brackets are left to the usual pairing.
  assert.equal(type(String.raw`a \\|`, "["), null);
  assert.equal(type(String.raw`a \\\|`, "["), String.raw`a \\\[|\]`);
  assert.equal(type("a|", "["), null);
});

test("typing the closing pair steps over an existing closer; Backspace removes an empty pair", () => {
  assert.equal(type(String.raw`\[ x^2 \|\]`, "]"), String.raw`\[ x^2 \]|`);
  assert.equal(type(String.raw`\( x \|`, ")"), null);
  assert.equal(backspace(String.raw`\[|\]`), String.raw`\|`);
  assert.equal(backspace(String.raw`\[x|\]`), null);
  assert.equal(backspace(String.raw`\\[|\]`), null);
});

const typeSized = (s: string, ch: string) => {
  const st = at(s);
  const spec = sizedPairInput(st, ch);
  return spec ? show(st.update(spec).state) : null;
};
const backspaceSized = (s: string) => {
  const st = at(s);
  const spec = sizedPairDelete(st);
  return spec ? show(st.update(spec).state) : null;
};

test("a delimiter after \\left (or \\bigl, …) adds the matching \\right one", () => {
  assert.equal(typeSized(String.raw`$\left|`, "("), String.raw`$\left(|\right)`);
  assert.equal(typeSized(String.raw`\left|`, "["), String.raw`\left[|\right]`);
  assert.equal(typeSized(String.raw`\left|`, "|"), String.raw`\left||\right|`);
  assert.equal(typeSized(String.raw`\left\|`, "{"), String.raw`\left\{|\right\}`);
  assert.equal(typeSized(String.raw`\left\|`, "|"), String.raw`\left\||\right\|`);
  assert.equal(typeSized(String.raw`\Bigl|`, "("), String.raw`\Bigl(|\Bigr)`);
  // Not after other commands, a \\ line break, or a character that isn't a delimiter.
  assert.equal(typeSized(String.raw`\leftarrow|`, "("), null);
  assert.equal(typeSized(String.raw`\\left|`, "("), null);
  assert.equal(typeSized(String.raw`\left|`, "a"), null);
});

test("typing \\right) before an inserted one steps over it; Backspace removes an empty pair", () => {
  assert.equal(typeSized(String.raw`\left( x \right|\right)`, ")"), String.raw`\left( x \right)|`);
  assert.equal(typeSized(String.raw`\left\{ x \right\|\right\}`, "}"), String.raw`\left\{ x \right\}|`);
  assert.equal(typeSized(String.raw`\left[ x \right|\right]`, ")"), null);
  assert.equal(backspaceSized(String.raw`\left(|\right)`), String.raw`\left|`);
  assert.equal(backspaceSized(String.raw`\left\{|\right\}`), String.raw`\left\|`);
  assert.equal(backspaceSized(String.raw`\left(x|\right)`), null);
});

// For | itself, "‸" marks the cursor.
const atCaret = (s: string) => EditorState.create({ doc: s.replace("‸", ""), selection: { anchor: s.indexOf("‸") } });
const showCaret = (st: EditorState) => `${st.sliceDoc(0, st.selection.main.head)}‸${st.sliceDoc(st.selection.main.head)}`;
const typeBar = (s: string) => {
  const st = atCaret(s);
  const spec = barPairInput(st, "|");
  return spec ? showCaret(st.update(spec).state) : null;
};
const backspaceBar = (s: string) => {
  const st = atCaret(s);
  const spec = barPairDelete(st);
  return spec ? showCaret(st.update(spec).state) : null;
};

test("in math, | opens an absolute value with its closing |; typing | before a | steps over it", () => {
  assert.equal(typeBar("$f(x) = ‸$"), "$f(x) = |‸|$");
  assert.equal(typeBar(String.raw`\[ \frac{1}{‸} \]`), String.raw`\[ \frac{1}{|‸|} \]`);
  assert.equal(typeBar(["\\begin{align}", "  a &= ‸"].join("\n")), ["\\begin{align}", "  a &= |‸|"].join("\n"));
  assert.equal(typeBar("$|x‸|$"), "$|x|‸$");
  // After an operand it's a closing bar; \| is a norm bar; in text it's a table rule.
  assert.equal(typeBar("$|x‸$"), null);
  assert.equal(typeBar(String.raw`$\‸$`), null);
  assert.equal(typeBar(String.raw`\begin{tabular}{‸}`), null);
  assert.equal(typeBar("$x$ and ‸"), null);
  // Math left open doesn't carry past a blank line.
  assert.equal(typeBar("$x\n\nText ‸"), null);
});

test("Backspace in an empty || in math removes both bars", () => {
  assert.equal(backspaceBar("$|‸|$"), "$‸$");
  assert.equal(backspaceBar("$|x‸|$"), null);
  assert.equal(backspaceBar("{|‸|c}"), null);
});

test("before text, an opening bracket is typed alone, so its closer can go later", () => {
  const plain = (s: string, ch: string) => {
    const st = at(s);
    const spec = plainBracketInput(st, ch);
    return spec ? show(st.update(spec).state) : null;
  };
  // null: the usual pairing adds the closer.
  assert.equal(plain("a|", "("), null);
  assert.equal(plain("a| b", "("), null);
  assert.equal(plain("f(|)", "["), null);
  assert.equal(plain(String.raw`\[ |\]`, "("), null);
  assert.equal(plain(String.raw`\left( |\right)`, "{"), null);
  assert.equal(plain("$x|$", "("), null);
  // Before text, a command, punctuation, or the $ that starts a formula: the bracket alone.
  assert.equal(plain("|x + 1", "("), "(|x + 1");
  assert.equal(plain(String.raw`|\alpha`, "{"), String.raw`{|\alpha`);
  assert.equal(plain(String.raw`|\rightarrow`, "("), String.raw`(|\rightarrow`);
  assert.equal(plain("a|:", "("), "a(|:");
  assert.equal(plain("see |$x$", "("), "see (|$x$");

  assert.equal(type(String.raw`\|x^2`, "["), String.raw`\[|x^2`);
  assert.equal(type(String.raw`\| x^2`, "["), String.raw`\[|\] x^2`);
  assert.equal(typeSized(String.raw`$\left|\frac12$`, "("), String.raw`$\left(|\frac12$`);
  assert.equal(typeSized(String.raw`$\left|x$`, "|"), String.raw`$\left||x$`);
  assert.equal(typeSized(String.raw`$\left\|v$`, "|"), String.raw`$\left\||v$`);
  assert.equal(typeSized(String.raw`$\left|$`, "|"), String.raw`$\left||\right|$`);
  assert.equal(typeSized(String.raw`$\left\| v$`, "|"), String.raw`$\left\||\right\| v$`);
  assert.equal(typeSized(String.raw`\left|\right)`, "["), String.raw`\left[|\right]\right)`);
  assert.equal(typeBar("$‸x$"), null);
  assert.equal(typeBar("$(‸)$"), "$(|‸|)$");
});

test("$ in text starts a formula with its closing $; in math, $ steps over the closer", () => {
  const typeDollar = (s: string) => {
    const st = atCaret(s);
    const spec = dollarPairInput(st, "$");
    return spec ? showCaret(st.update(spec).state) : null;
  };
  assert.equal(typeDollar("Let ‸"), "Let $‸$");
  assert.equal(typeDollar("Let ‸ be"), "Let $‸$ be");
  assert.equal(typeDollar("(see ‸)"), "(see $‸$)");
  assert.equal(typeDollar("$x‸$ and"), "$x$‸ and");
  assert.equal(typeDollar("$‸$"), "$$‸$$");
  assert.equal(typeDollar("$$x‸$$"), "$$x$‸$");
  assert.equal(typeDollar("$$x$‸$"), "$$x$$‸");
  assert.equal(typeDollar("$$‸$$"), "$$$‸$");
  // Typed alone: before text, a closing $, after a backslash, in a comment, in a math environment.
  assert.equal(typeDollar("‸x + 1"), null);
  assert.equal(typeDollar("see ‸$x$"), null);
  assert.equal(typeDollar("$x + ‸"), null);
  assert.equal(typeDollar(String.raw`costs \‸`), null);
  assert.equal(typeDollar("text % note ‸"), null);
  assert.equal(typeDollar([String.raw`\begin{align}`, "  a &= ‸"].join("\n")), null);
});

test("Backspace in an empty $$ removes both dollars", () => {
  const backspaceDollar = (s: string) => {
    const st = atCaret(s);
    const spec = dollarPairDelete(st);
    return spec ? showCaret(st.update(spec).state) : null;
  };
  assert.equal(backspaceDollar("a $‸$"), "a ‸");
  assert.equal(backspaceDollar("$$‸$$"), "$‸$");
  assert.equal(backspaceDollar("$x‸$"), null);
  assert.equal(backspaceDollar(String.raw`\$‸$`), null);
  assert.equal(backspaceDollar("$x$‸$y$"), null);
  assert.equal(backspaceDollar("$$x$‸$"), null);
  assert.equal(backspaceDollar("$$‸$"), null);
});
