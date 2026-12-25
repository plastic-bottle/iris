import assert from "node:assert/strict";
import { test } from "node:test";
import { StringStream } from "@codemirror/language";
import { latexParser } from "../client/src/lib/latexSyntax.ts";

/** The document's tokens (without whitespace), with their styles. */
function tokens(src: string): Array<[string, string | null]> {
  const state = latexParser.startState!(2);
  const out: Array<[string, string | null]> = [];
  for (const line of src.split("\n")) {
    if (!line) {
      latexParser.blankLine?.(state, 2);
      continue;
    }
    const stream = new StringStream(line, 4, 2);
    while (!stream.eol()) {
      const style = latexParser.token(stream, state);
      // In text, stex includes the space before a word in the word's token.
      if (stream.current().trim()) out.push([stream.current().trim(), style]);
      stream.start = stream.pos;
    }
  }
  return out;
}
const styled = (src: string, style: string) =>
  tokens(src)
    .filter(([, s]) => s === style)
    .map(([t]) => t)
    .join(" ");

test("inline math: $ and the math green, commands purple, grouping brackets plain", () => {
  const src = String.raw`Let $x^2 + \frac{a}{b}.$ Done.`;
  assert.equal(styled(src, "math"), "$ x ^ 2 + a b . $");
  assert.equal(styled(src, "literal"), String.raw`\frac`);
  assert.equal(styled(src, "group"), "{ } { }");
  assert.deepEqual(
    tokens(src).filter(([t]) => t === "Let" || t === "Done"),
    [
      ["Let", null],
      ["Done", null],
    ],
  );
});

test("the Overleaf examples", () => {
  const left = String.raw`\[(1+a)^n=\left(\frac1{|x|}\right)^n\]`;
  assert.equal(styled(left, "literal"), String.raw`\[ \left ( \frac \right ) \]`);
  assert.equal(styled(left, "math"), "( 1 + a ) ^ n = 1 | x | ^ n");
  assert.equal(styled(String.raw`$\bigl[ x \bigr]$`, "literal"), String.raw`\bigl [ \bigr ]`);

  const sup = String.raw`\[\sup\{f(x):x\in[a,b]\}\in\mathbb R,\]`;
  assert.equal(styled(sup, "literal"), String.raw`\[ \sup \{ \in \} \in \mathbb \]`);
  assert.equal(styled(sup, "group"), "[ ]");
  assert.equal(styled(sup, "math"), "f ( x ) : x a , b R ,");

  const cases = String.raw`\[a_n=\begin{cases}3&n\text{ odd}\\4\end{cases}\]`;
  assert.equal(styled(cases, "command"), String.raw`\begin & \\ \end`);
  assert.equal(styled(cases, "literal"), String.raw`\[ \text \]`);
  assert.equal(styled(cases, "name"), "cases cases");
  assert.equal(styled(cases, "group"), "{ } { } { }");
  assert.equal(styled(cases, "math"), "a _ n = 3 n odd 4");
});

test("display math, $$ and math environments; their \\begin and \\end lines are not math", () => {
  assert.equal(styled(String.raw`\[ f(x) \]`, "math"), "f ( x )");
  assert.equal(styled(String.raw`\( y \) and z`, "literal"), String.raw`\( \)`);
  assert.equal(styled("$$ y $$", "command"), "$$ $$");
  const align = [String.raw`\begin{align*}`, String.raw`  x &= \sum_{i} y_i \\`, String.raw`\end{align*}`, "After."].join("\n");
  assert.equal(styled(align, "math"), "x = _ i y_i");
  assert.equal(styled(align, "command"), String.raw`\begin & \\ \end`);
  assert.equal(styled(align, "literal"), String.raw`\sum`);
  assert.equal(styled(align, "name"), "align * align *");
  assert.deepEqual(
    tokens(align).filter(([t]) => t === "After"),
    [["After", null]],
  );
});

test("text: commands blue, names teal, package and class names blue with options teal", () => {
  assert.deepEqual(tokens(String.raw`\section{Intro}`), [
    [String.raw`\section`, "command"],
    ["{", "group"],
    ["Intro", null],
    ["}", "group"],
  ]);
  const preamble = String.raw`\documentclass[11pt]{article}` + "\n" + String.raw`\usepackage{amsmath,amsthm}`;
  assert.equal(styled(preamble, "command"), String.raw`\documentclass article \usepackage amsmath ,amsthm`);
  assert.equal(styled(preamble, "name"), "11pt");
  assert.equal(styled(String.raw`In 1990: \begin{theorem} Lemma~\ref{lem}`, "name"), "theorem lem");
  assert.equal(styled(String.raw`In 1990: \begin{theorem} Lemma~\ref{lem}`, "command"), String.raw`\begin ~ \ref`);
  assert.equal(styled(String.raw`50\% of it`, "literal"), String.raw`\%`);
});

test("comments keep their color in math; unmatched braces in text are errors", () => {
  assert.equal(styled("$x % a note\ny$", "math"), "$ x y $");
  assert.equal(styled("$x % a note\ny$", "comment"), "% a note");
  assert.equal(styled("oops}", "error"), "}");
});

test("math left open ends at a blank line", () => {
  assert.equal(styled("$x\n\nText y", "math"), "$ x");
});
