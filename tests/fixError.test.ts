import assert from "node:assert/strict";
import { test } from "node:test";
import { FixSession, fixQuestion, logAround } from "../server/ai/fixError.ts";
import type { CompileResult, Settings } from "../shared/types.ts";

const SETTINGS = { apiKey: "", model: "m", effort: "high", maxLeanChecks: 10, reusePrevious: true } as Settings;
const HOOKS = { status() {}, note() {}, leanCheck() {}, stats() {} };

const SOURCE = [
  String.raw`\documentclass{article}`,
  String.raw`\begin{document}`,
  String.raw`Let $v = \vect{x}$.`,
  String.raw`\bibliography{refs}`,
  String.raw`\end{document}`,
].join("\n");
const LOG = [
  "note: Running TeX ...",
  "error: main.tex:3: Undefined control sequence.",
  "l.3 Let $v = \\vect",
  "                  {x}$.",
  "",
  "===== main.log =====",
  ...Array.from({ length: 40 }, (_, i) => `filler ${i}`),
  "! Undefined control sequence.",
  "l.3 Let $v = \\vect",
].join("\n");
const COMPILE: CompileResult = {
  ok: false,
  pdfAvailable: false,
  diagnostics: [
    { severity: "error", line: 3, flatLine: 3, message: "Undefined control sequence.\nl.3 Let $v = \\vect" },
    { severity: "warning", line: 2, file: "refs.bib", message: "I was expecting a `,' or a `}'" },
  ],
  log: LOG,
  durationMs: 1000,
  compiledAt: 1,
  source: SOURCE,
};

test("the log around a problem: each place its message appears, the engine's output and main.log", () => {
  const around = logAround(LOG, "Undefined control sequence.\nl.3 Let $v = \\vect");
  assert.match(around, /error: main\.tex:3: Undefined control sequence\./);
  assert.match(around, /\[…\]\n[\s\S]*! Undefined control sequence\./);
  // A message that isn't in the log: its end.
  assert.match(logAround(LOG, "Something else"), /l\.3 Let \$v = \\vect$/);
});

test("the AI is told the problem, the log, the author's note and the document, with line numbers", async () => {
  const question = fixQuestion(COMPILE, COMPILE.diagnostics[0], "  I want bold vectors. ", ["main.tex"], () => null);
  const opening = await new FixSession({ question, settings: SETTINGS, hooks: HOOKS }).openingMessage();
  assert.match(opening, /^LaTeX reported this error at line 3 of the combined document when the author compiled the document below:\n<message>\nUndefined control sequence\./);
  assert.match(opening, /<log>\n[\s\S]*error: main\.tex:3/);
  assert.match(opening, /<note>\nI want bold vectors\.\n<\/note>/);
  assert.match(opening, /<document name="main\.tex" lines="5">\n1\| \\documentclass\{article\}/);
  assert.doesNotMatch(opening, /<file name=/);

  // Without a note, and with the problem in a file that isn't part of the document.
  const bib = fixQuestion(COMPILE, COMPILE.diagnostics[1], "", ["main.tex"], (p) => (p === "refs.bib" ? "@book{k,\n title={T}" : null));
  const opening2 = await new FixSession({ question: bib, settings: SETTINGS, hooks: HOOKS }).openingMessage();
  assert.match(opening2, /^LaTeX reported this warning in refs\.bib, line 2 /);
  assert.match(opening2, /The author didn't say what they were trying to do\./);
  assert.match(opening2, /<file name="refs\.bib">\n1\| @book\{k,\n2\|  title=\{T\}\n<\/file>/);
});

test("the answer is accepted with the lines it changes, if they are in the document", async () => {
  const question = fixQuestion(COMPILE, COMPILE.diagnostics[0], "", ["main.tex"], () => null);
  const s = new FixSession({ question, settings: SETTINGS, hooks: HOOKS });
  assert.equal((await s.callTool("submit_answer", { answer: "  " })).isError, true);
  const out = await s.callTool("submit_answer", { answer: "Define it: ```latex\n\\newcommand{\\vect}[1]{\\mathbf{#1}}\n```", start_line: 1, end_line: 1 });
  assert.equal(out.isError, undefined);
  assert.equal(s.accepted!.start, 1);
  assert.equal(s.accepted!.end, 1);

  const bad = new FixSession({ question, settings: SETTINGS, hooks: HOOKS });
  await bad.callTool("submit_answer", { answer: "Fix it.", start_line: 9, end_line: 12 });
  assert.equal(bad.accepted!.answer, "Fix it.");
  assert.equal(bad.accepted!.start, undefined, "lines outside the document are left out");
});
