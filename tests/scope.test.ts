import assert from "node:assert/strict";
import { test } from "node:test";
import { findSections } from "../client/src/lib/sections.ts";
import { FormalizationSession } from "../server/ai/session.ts";
import { computeSegments } from "../server/lean/analyze.ts";
import type { FormalIssue, FormalScope, LeanStatus, Settings } from "../shared/types.ts";

// Without Lean the session saves the file unchecked, which is enough to test the submission rules.
const LEAN_OFF: LeanStatus = { available: false, projectPath: null, toolchain: null, mathlibRev: null, message: "off" };
const SETTINGS = { apiKey: "", model: "m", effort: "high", maxLeanChecks: 10, reusePrevious: true } as Settings;
const HOOKS = { status() {}, note() {}, leanCheck() {}, stats() {} };

const DOC = [
  String.raw`\section{First part}`, // 1
  String.raw`\begin{lemma} LEMMAA: $n + 0 = n$. \end{lemma}`, // 2
  "", // 3
  String.raw`\section{Second part}`, // 4
  String.raw`\begin{theorem} THEOREMB: $(n + 0) + 0 = n$. \end{theorem}`, // 5
  String.raw`\begin{proof} By Lemma A, twice. \end{proof}`, // 6
].join("\n");

const session = (scope: FormalScope | null) =>
  new FormalizationSession({ jobId: "j", source: DOC, settings: SETTINGS, lean: LEAN_OFF, leanDoc: "d", hooks: HOOKS, scope });

const SECOND: FormalScope = { start: 4, end: 6, label: "section “Second part”" };
const assumeLemma = "-- @tex 2: Lemma A\naxiom lemma_a (n : ℕ) : n + 0 = n\n";
const proveTheorem = "-- @tex 5: Theorem B\ntheorem theorem_b (n : ℕ) : (n + 0) + 0 = n := by rw [lemma_a, lemma_a]\n";
const submit = (s: FormalizationSession, issues: unknown[] = []) => s.callTool("submit_formalization", { summary: "Done.", issues });

test("a scoped run is told what to formalize, and may assume results from outside the scope", async () => {
  const s = session(SECOND);
  const msg = await s.openingMessage(null);
  assert.match(msg, /Formalize only lines 4-6 of the LaTeX document below \("section “Second part”"\)/);
  assert.match(msg, /State each such result as an `axiom`/);

  await s.callTool("write_lean_file", { code: `import Mathlib\n\n${assumeLemma}\n${proveTheorem}` });
  const out = await submit(s);
  assert.equal(out.isError, undefined, out.content);
  assert.deepEqual(s.accepted?.scope, SECOND);
});

test("an axiom for text inside the scope, or in a whole-document run, is rejected", async () => {
  const inside = session(SECOND);
  await inside.openingMessage(null);
  await inside.callTool("write_lean_file", { code: `import Mathlib\n\n${assumeLemma}\n-- @tex 5: Theorem B\naxiom theorem_b (n : ℕ) : (n + 0) + 0 = n\n` });
  const r1 = await submit(inside);
  assert.equal(r1.isError, true);
  assert.match(r1.content, /assumes LaTeX lines 5-5, which are part of the lines being formalized \(4-6\)/);

  const whole = session(null);
  await whole.openingMessage(null);
  await whole.callTool("write_lean_file", { code: `import Mathlib\n\n${assumeLemma}\n${proveTheorem}` });
  const r2 = await submit(whole);
  assert.equal(r2.isError, true);
  assert.match(r2.content, /this run covers the whole document/);

  const unanchored = session(SECOND);
  await unanchored.openingMessage(null);
  await unanchored.callTool("write_lean_file", { code: `import Mathlib\n\naxiom stray : 1 = 1\n\n${proveTheorem}` });
  assert.match((await submit(unanchored)).content, /axiom on Lean line 3 has no `-- @tex` anchor/);
});

test("a scoped re-run keeps issues about other parts and reconsiders those inside", async () => {
  const issue = (id: string, line: number, leanLine: number): FormalIssue => ({
    id,
    severity: "gap",
    title: `Issue ${id}`,
    explanation: "…",
    texStart: line,
    texEnd: line,
    leanLine,
    source: "model",
  });
  const previous = {
    texSnapshot: DOC,
    leanCode: [
      "import Mathlib",
      "-- @tex 2: Lemma A",
      "theorem lemma_a (n : ℕ) : n + 0 = n := by",
      "  sorry -- @issue I1",
      "-- @tex 5: Theorem B",
      "theorem theorem_b (n : ℕ) : (n + 0) + 0 = n := by",
      "  sorry -- @issue I2",
      "",
    ].join("\n"),
    issues: [issue("I1", 2, 4), issue("I2", 5, 7)],
  };

  const s = session(SECOND);
  const msg = await s.openingMessage(previous);
  assert.match(msg, /Issues reported last time about lines 4-6[^]*- I2 \[gap\]/);
  assert.match(msg, /Issues about other parts of the document are kept as they are, and their ids are taken \(I1\)/);

  // Reusing a kept id is rejected.
  await s.callTool("edit_lean_file", { edits: [{ old_text: "  sorry -- @issue I2", new_text: "  rw [lemma_a, lemma_a]" }] });
  const clash = await submit(s, [{ id: "I1", severity: "note", title: "t", explanation: "e", tex_start_line: 5, tex_end_line: 5 }]);
  assert.match(clash.content, /Issue id I1 is taken by an issue about another part/);

  // I2 is resolved (its sorry is gone); I1 is kept, with its tag's current line.
  const ok = await submit(s);
  assert.equal(ok.isError, undefined, ok.content);
  assert.deepEqual(
    s.accepted!.issues.map((i) => [i.id, i.texStart, i.leanLine]),
    [["I1", 2, 4]],
  );
});

test("axiom segments are 'assumed'; theorems using them are verified", () => {
  const code = `import Mathlib\n\n${assumeLemma}\n${proveTheorem}`;
  assert.deepEqual(
    computeSegments(code, [], true).map((s) => [s.label, s.status]),
    [
      ["Lemma A", "assumed"],
      ["Theorem B", "verified"],
    ],
  );
});

test("sections run from their heading to the next heading of the same or a higher level", () => {
  const text = [
    String.raw`\documentclass{article}`,
    String.raw`\begin{document}`,
    String.raw`\section{Intro \label{sec:intro}}`,
    "Text.",
    String.raw`\subsection*{A \emph{detail} with $x^2$}`,
    "More.",
    String.raw`% \section{commented out}`,
    String.raw`\section[Short]{Main \texorpdfstring{$\alpha$}{alpha} results}`,
    "Proofs.",
    String.raw`\end{document}`,
  ].join("\n");
  assert.deepEqual(
    findSections(text).map((s) => [s.kind, s.title, s.level, s.start, s.end]),
    [
      ["Section", "Intro", 2, 3, 7],
      ["Subsection", "A detail with $x^2$", 3, 5, 7],
      ["Section", String.raw`Main $\alpha$ results`, 2, 8, 9],
    ],
  );
});
