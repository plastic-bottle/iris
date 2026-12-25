// Checking the AI's work before the author sees it: the loop of fresh checks, and the compile tests of
// a fix for a compile problem and of LaTeX written from an image.
import assert from "node:assert/strict";
import { test } from "node:test";
import { checkUntilClean, sameEntries } from "../server/ai/checkLoop.ts";
import { FixSession, fixQuestion } from "../server/ai/fixError.ts";
import { ImageLatexSession } from "../server/ai/imageLatex.ts";
import { ReviewSession } from "../server/ai/review.ts";
import { editsToFiles, fixOutcome, imageTestDocument } from "../server/latex/tryCompile.ts";
import type { CompileDiagnostic, CompileResult, IssueSeverity, ReviewResult, Settings } from "../shared/types.ts";

const SETTINGS = { apiKey: "", model: "m", effort: "high", maxLeanChecks: 10, reusePrevious: true } as Settings;
const HOOKS = { status() {}, note() {}, leanCheck() {}, stats() {} };

test("the AI's work is checked until a check changes nothing, at most three times (or once, as set)", async () => {
  const same = (a: number[], b: number[]) => sameEntries(a, b, String);
  // Each check returns the result scripted for it, with the corrections it says it made (or fails).
  const run = (checks: Array<[number[], string[]] | Error>, abort?: AbortController, max?: number) =>
    checkUntilClean(
      [1, 2],
      async (current, pass, earlier) => {
        const c = checks[pass - 1];
        if (c instanceof Error) {
          abort?.abort();
          throw c;
        }
        return { result: c?.[0] ?? current, changes: c ? c[1].map((x) => `${x} (after ${earlier.length})`) : [] };
      },
      same,
      (abort ?? new AbortController()).signal,
      max,
    );

  // The same result, in another order and with no correction reported, is a clean check.
  assert.deepEqual(await run([[[2, 1], []]]), { result: [2, 1], check: { passes: [{ changes: [] }] } });
  // A correction in the prose counts even when the result's shape is the same; the next check is told of it.
  assert.deepEqual(await run([[[1, 2], ["fixed the counterexample"]], [[1, 2], []]]), {
    result: [1, 2],
    check: { passes: [{ changes: ["fixed the counterexample (after 0)"] }, { changes: [] }] },
  });
  // A changed result counts even when the check doesn't say so.
  assert.deepEqual((await run([[[3], []], [[3], []]])).check.passes[0], { changes: ["(not described)"] });
  // Never settling: three checks, then it says the last still changed things.
  const capped = await run([[[1], ["a"]], [[2], ["b"]], [[3], ["c"]], [[4], ["d"]]]);
  assert.deepEqual([capped.result, capped.check.passes.length, capped.check.capped], [[3], 3, true]);
  // One check allowed (a review's): its corrections are taken, without a second check or a warning.
  assert.deepEqual(await run([[[1], ["a"]], [[2], ["b"]]], undefined, 1), { result: [1], check: { passes: [{ changes: ["a (after 0)"] }] } });
  // A check that fails, or is cancelled, keeps the result as it stands, with why.
  const failed = await run([[[5], ["e"]], new Error("usage limit")]);
  assert.deepEqual([failed.result, failed.check.stopped], [[5], "usage limit"]);
  const cancelled = await run([new Error("Cancelled")], new AbortController());
  assert.deepEqual([cancelled.result, cancelled.check.stopped], [[1, 2], "you cancelled it"]);
});

test("a fix's edits to the combined document are made in the files they come from", () => {
  const files: Record<string, string> = {
    "main.tex": "\\documentclass{article}\n\\begin{document}\n\\input{intro}\nSee $\\vect{x}$.\n\\end{document}",
    "intro.tex": "Intro $\\vect{v}$ here.\nSecond line.",
  };
  const read = (p: string) => files[p] ?? null;
  // One edit in the \input file, one in main.tex, applied in order.
  assert.deepEqual(
    editsToFiles(read, [
      { old_text: "Intro $\\vect{v}$", new_text: "Intro $\\mathbf{v}$" },
      { old_text: "See $\\vect{x}$.", new_text: "See $\\mathbf{x}$." },
    ]),
    { files: { "intro.tex": "Intro $\\mathbf{v}$ here.\nSecond line.", "main.tex": files["main.tex"].replace("\\vect{x}", "\\mathbf{x}") } },
  );
  for (const [edit, why] of [
    [{ old_text: "\\vect", new_text: "" }, /more than once/],
    [{ old_text: "\\vec{y}", new_text: "" }, /isn't in the document/],
    [{ old_text: "Second line.\n% ===== end", new_text: "" }, /more than one file/],
  ] as const) {
    const out = editsToFiles(read, [edit]);
    assert.ok("error" in out && why.test(out.error), JSON.stringify(out));
  }
});

test("a fix worked when its problem is reported fewer times and there are no new errors", () => {
  const undefinedCs = (line: number): CompileDiagnostic => ({ severity: "error", line, message: `Undefined control sequence.\nl.${line} \\vect` });
  const overfull = (w: string): CompileDiagnostic => ({ severity: "warning", line: 9, message: `Overfull \\hbox (${w}pt too wide) in paragraph at lines 9--10` });
  const before = [undefinedCs(3), overfull("12.5")];
  assert.equal(fixOutcome(before, [overfull("3.1")], before[0]).outcome, "fixed", "its line numbers and sizes don't matter");
  const stays = fixOutcome(before, [undefinedCs(4), overfull("12.5")], before[0]);
  assert.equal(stays.outcome, "not-fixed");
  assert.match(stays.detail, /still reports/);
  const worse = fixOutcome(before, [{ severity: "error", line: 2, message: "Missing $ inserted." }], before[0]);
  assert.equal(worse.outcome, "not-fixed");
  assert.match(worse.detail, /New errors: Missing \$ inserted/);
});

test("LaTeX from an image is compiled after the preamble as written, with the packages it lists", () => {
  // The combined preamble has \input files expanded after their \input line; the test document doesn't.
  const preamble = ["\\documentclass{article}", "\\input{macros}", "% ===== begin macros.tex (included by \\input) =====", "\\newcommand{\\R}{\\mathbb{R}}", "% ===== end macros.tex ====="].join("\n");
  const doc = imageTestDocument(preamble, "$x \\in \\R$", ["tikz-cd"]);
  assert.equal(doc.text, ["\\documentclass{article}", "\\input{macros}", "\\usepackage{tikz-cd}", "\\begin{document}", "$x \\in \\R$", "\\end{document}", ""].join("\n"));
  assert.equal(doc.firstOwnLine, 3, "errors from line 3 on are the LaTeX's (or its packages'), before that the preamble's");
});

test("a fix that doesn't work, or LaTeX that doesn't compile, is sent back with what LaTeX said, then accepted as it is", async () => {
  const compile: CompileResult = {
    ok: false,
    pdfAvailable: false,
    diagnostics: [{ severity: "error", line: 3, flatLine: 3, message: "Undefined control sequence." }],
    log: "",
    durationMs: 1,
    compiledAt: 1,
    source: "a\nb\n$\\vect{x}$",
  };
  const question = fixQuestion(compile, compile.diagnostics[0], "", ["main.tex"], () => null);
  const tried: string[] = [];
  const fix = new FixSession({
    question,
    settings: SETTINGS,
    hooks: HOOKS,
    tryFix: async (edits) => (tried.push(edits[0].new_text), { outcome: "not-fixed", detail: "LaTeX still reports the problem." }),
  });
  const submit = () => fix.callTool("submit_answer", { answer: "Use \\mathbf.", edits: [{ old_text: "\\vect{x}", new_text: `\\mathbf{x}${tried.length}` }] });
  for (let i = 0; i < 2; i++) assert.match((await submit()).content, /didn't work: LaTeX still reports the problem/);
  assert.equal((await submit()).isError, undefined);
  assert.deepEqual([tried.length, fix.accepted!.tested], [3, "not-fixed"]);

  const image = { mediaType: "image/png" as const, data: "AAAA" };
  let compiles = false;
  const latex = new ImageLatexSession({
    question: { image, preamble: "", note: "" },
    settings: SETTINGS,
    hooks: HOOKS,
    tryLatex: async () => ({ compiles, errors: ["Undefined control sequence. (line 1 of your LaTeX)"] }),
  });
  assert.match((await latex.callTool("submit_latex", { latex: "$\\vect{x}$" })).content, /has errors:\n- Undefined control sequence/);
  compiles = true;
  await latex.callTool("submit_latex", { latex: "$\\mathbf{x}$" });
  assert.deepEqual([latex.accepted!.latex, latex.accepted!.compiles], ["$\\mathbf{x}$", true]);
});

test("a review is checked only for errors or gaps of its own; the check sees its own comments, not ones kept from earlier reviews, and says what it corrected", async () => {
  const source = "line 1\nline 2\nline 3\nline 4";
  const issue = (id: string, line: number, title: string, severity: IssueSeverity = "gap") => ({ id, severity, title, explanation: "e", texStart: line, texEnd: line, source: "model" as const });
  const previous = { kind: "review", id: "p", createdAt: 1, model: "m", texSnapshot: source, summary: "", issues: [issue("R1", 4, "Kept from before")], stats: {} } as unknown as ReviewResult;
  // As a review of lines 1-3 leaves it: its own comment, and the earlier one on line 4 kept with its id.
  const review = { ...previous, id: "r", issues: [issue("R2", 2, "Step 2 skips a case"), issue("R1", 4, "Kept from before")] } as ReviewResult;
  const s = new ReviewSession({
    jobId: "c",
    source,
    scope: { start: 1, end: 3, label: "Lines 1-3" },
    previous,
    settings: SETTINGS,
    hooks: HOOKS,
    checking: { review, earlier: ["dropped a wrong comment on line 1"] },
  });
  // A gap of its own is checked; notes of its own aren't, nor is no comment, whatever it keeps from before.
  assert.equal(s.needsCheck(review), true);
  assert.equal(s.needsCheck({ ...review, issues: [issue("R2", 2, "Hypothesis never used", "note"), issue("R1", 4, "Kept from before")] }), false);
  assert.equal(s.needsCheck({ ...review, issues: [issue("R1", 4, "Kept from before")] }), false);
  const opening = await s.openingMessage();
  assert.match(opening, /Step 2 skips a case/);
  assert.doesNotMatch(opening, /Kept from before"/, "comments on other parts aren't checked again");
  assert.match(opening, /dropped a wrong comment on line 1/);
  await s.callTool("submit_review", { summary: "", issues: [], changes: ["removed the comment on step 2: the case is covered"] });
  assert.deepEqual(s.changes, ["removed the comment on step 2: the case is covered"]);
  assert.deepEqual(
    s.accepted!.issues.map((i) => i.title),
    ["Kept from before"],
  );
});
