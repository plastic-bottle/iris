import assert from "node:assert/strict";
import { test } from "node:test";
import { findUnbalancedDelimiters } from "../shared/delimiters.ts";

const problems = (src: string) => findUnbalancedDelimiters(src).map((p) => `${p.line}: ${p.message}`);

test("unclosed and unopened brackets in formulas are found, with their lines", () => {
  assert.deepEqual(problems(String.raw`Let $f(x = 1$.`), ["1: `(` is never closed"]);
  assert.deepEqual(problems(["Text", String.raw`\[ \frac{a}{b}) \]`].join("\n")), ["2: `)` has no matching opening delimiter"]);
  assert.deepEqual(problems(String.raw`$\langle x, y )$`), ["1: `)` has no matching opening delimiter", "1: `\\langle` is never closed"]);
  assert.deepEqual(problems(String.raw`$\left( \frac{1}{2} $`), ["1: `\\left(` is never closed"]);
  assert.deepEqual(problems(String.raw`$\{1, 2, 3$`), ["1: `\\{` is never closed"]);
  assert.deepEqual(problems(String.raw`$(a + b]$`), ["1: `(` is closed by `]`"]);
});

test("bars: absolute values and norms pair up; a lone bar is a suspect", () => {
  assert.deepEqual(problems(String.raw`$|x - y| \le |x| + |y|$ and $\|v\|$`), []);
  assert.deepEqual(problems(String.raw`$|f(x)$`), ["1: `|` is never closed"]);
  assert.deepEqual(problems(String.raw`$\left| x \right|$, $\lvert x \rvert$, $\lVert v \rVert$`), []);
  // Intentional, but only the AI can tell: these come back as suspects for it to judge.
  assert.deepEqual(problems(String.raw`$\{x | x > 0\}$`), ["1: `|` is never closed"]);
  // Evaluation and restriction bars, followed by a sub- or superscript, are single on purpose…
  assert.deepEqual(problems(String.raw`$D^\gamma f\big|_Z = 0$, $\deg(L|_C)$, $F(x)\Big|_a^b$, $|x|_p$`), []);
  // …but an absolute value missing its closing bar is not.
  assert.deepEqual(problems(String.raw`$|\Delta x|\leq|f(x_{n-1})$`), ["1: `|` is never closed"]);
});

test("intentional constructs are not flagged", () => {
  // Half-open intervals, \left. … \right|, sized delimiters, nested groups.
  assert.deepEqual(problems(String.raw`$[0,1)$, $(0,1]$, $\left. \frac{d}{dx} f \right|_{x=0}$, $\bigl( (a) \bigr)$`), []);
  // Relations, a line break with a length, array column specs, a \begin{cases} starting with an interval.
  const display = [
    String.raw`\begin{align}`,
    String.raw`  a &< b \\[2pt]`,
    String.raw`  \begin{array}{c|c} 1 & 2 \end{array} &= \begin{cases} [0,1) & x \\ 0 \end{cases}`,
    String.raw`\end{align}`,
  ].join("\n");
  assert.deepEqual(problems(display), []);
  // A pair split across rows with \right. and \left.
  assert.deepEqual(problems([String.raw`\begin{align*}`, String.raw`x &= \left( a \right. \\`, String.raw`&\quad \left. + b \right)`, String.raw`\end{align*}`].join("\n")), []);
});

test("only formulas are checked: not text, comments, \\text{…} or verbatim", () => {
  assert.deepEqual(problems(String.raw`Some text (with an aside. A list: a) b) c).`), []);
  assert.deepEqual(problems(String.raw`$x$ % a comment with $(unclosed$`), []);
  assert.deepEqual(problems(String.raw`$x \text{(for all $y$} = 1$`), []);
  assert.deepEqual(problems(String.raw`\verb|$(|, then $a = b$.`), []);
  // Inline math can't run past a blank line.
  assert.deepEqual(problems("A dollar $5\n\nand (x)$ later"), []);
});
