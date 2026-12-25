import assert from "node:assert/strict";
import { test } from "node:test";
import { NO_SUGGESTIONS, ReviewSession } from "../server/ai/review.ts";
import type { FormalScope, ReviewResult, Settings } from "../shared/types.ts";

const SETTINGS = { apiKey: "", model: "m", effort: "high", maxLeanChecks: 10, reusePrevious: true } as Settings;
const HOOKS = { status() {}, note() {}, leanCheck() {}, stats() {} };

const DOC = [
  String.raw`\section{First part}`, // 1
  String.raw`\begin{lemma} For all $n$, $n^2 \ge n$. \end{lemma}`, // 2
  "", // 3
  String.raw`\section{Second part}`, // 4
  String.raw`\begin{theorem} Every prime is odd. \end{theorem}`, // 5
  String.raw`\begin{proof} Clear. \end{proof}`, // 6
].join("\n");

const SECOND: FormalScope = { start: 4, end: 6, label: "section “Second part”" };

const session = (scope: FormalScope | null = null, previous: ReviewResult | null = null, source = DOC) =>
  new ReviewSession({ jobId: "j", source, settings: SETTINGS, hooks: HOOKS, scope, previous });

const issue = (start: number, end = start, extra: object = {}) => ({
  severity: "error",
  title: "Two is an even prime",
  explanation: "$2$ is prime and even.",
  tex_start_line: start,
  tex_end_line: end,
  ...extra,
});
const submit = (s: ReviewSession, issues: unknown[], summary = "The theorem is false.") => s.callTool("submit_review", { summary, issues });

test("the AI gets the numbered document, and only the scope's instructions when reviewing a part", async () => {
  const whole = await session().openingMessage();
  assert.match(whole, /^Review the LaTeX document below\./);
  assert.match(whole, /<document name="main.tex" lines="6">\n1\| \\section\{First part\}/);
  assert.doesNotMatch(whole, /Lean/);

  const part = await session(SECOND).openingMessage();
  assert.match(part, /^Review only lines 4-6 of the LaTeX document below \("section “Second part”"\)/);
  assert.match(part, /Report issues only about lines 4-6\./);
});

test("the AI is shown formulas whose brackets or bars don't pair up, within the part being reviewed", async () => {
  const doc = [String.raw`\section{One}`, String.raw`Let $f(x = 1$.`, String.raw`\section{Two}`, String.raw`Then $|y$ and $\{x | x > 0\}$.`].join("\n");
  const make = (scope: FormalScope | null) => new ReviewSession({ jobId: "j", source: doc, settings: SETTINGS, hooks: HOOKS, scope });
  const whole = await make(null).openingMessage();
  assert.match(whole, /An automatic check found brackets or bars that don't pair up/);
  assert.match(whole, /- line 2: `\(` is never closed: Let \$f\(x = 1\$\./);
  assert.match(whole, /- line 4: `\|` is never closed: Then/);
  const part = await make({ start: 3, end: 4, label: "section “Two”" }).openingMessage();
  assert.doesNotMatch(part, /line 2:/);
  assert.match(part, /- line 4:/);
  assert.doesNotMatch(await session().openingMessage(), /automatic check/);
});

test("with suggestions turned off, the AI is told to leave out fixes, and any it writes are dropped", async () => {
  const off = new ReviewSession({ jobId: "j", source: DOC, settings: { ...SETTINGS, reviewSuggestions: false }, hooks: HOOKS, scope: null });
  assert.ok((await off.openingMessage()).includes(NO_SUGGESTIONS));
  await submit(off, [issue(5, 5, { suggestion: "Assume $p > 2$." })]);
  assert.equal(off.accepted!.issues[0].suggestion, undefined);
  assert.equal(off.accepted!.issues[0].explanation, "$2$ is prime and even.");

  // On by default (settings saved before the option existed have none).
  const on = session();
  assert.ok(!(await on.openingMessage()).includes(NO_SUGGESTIONS));
  await submit(on, [issue(5, 5, { suggestion: "Assume $p > 2$." })]);
  assert.equal(on.accepted!.issues[0].suggestion, "Assume $p > 2$.");
});

test("a submitted review becomes the result, with ids assigned and quotes checked", async () => {
  const s = session();
  const out = await submit(s, [issue(5, 5, { quote: "Every prime is odd." }), issue(2, 2, { severity: "note", title: "Fine", quote: "not in the text" })]);
  assert.equal(out.isError, undefined, out.content);
  const r = s.accepted!;
  assert.equal(r.kind, "review");
  assert.deepEqual(r.reviewed, [{ start: 1, end: 6, at: r.createdAt }]);
  assert.equal(r.summary, "The theorem is false.");
  assert.equal(r.texSnapshot, DOC);
  assert.deepEqual(
    r.issues.map((i) => [i.id, i.severity, i.texStart, i.texEnd, i.quote ?? null, i.leanLine ?? null]),
    [
      ["R1", "error", 5, 5, "Every prime is odd.", null],
      ["R2", "note", 2, 2, null, null],
    ],
  );
});

test("issues outside the reviewed part, or with bad lines, are sent back once, then dropped", async () => {
  const s = session(SECOND);
  const first = await submit(s, [issue(5), issue(2), issue(9)]);
  assert.equal(first.isError, true);
  assert.match(first.content, /Issue 2 .* is about lines 2, outside the lines being reviewed \(4-6\)/);
  assert.match(first.content, /Issue 3 .* has an invalid line range 9-9 \(the document has 6 lines\)/);
  assert.equal(s.accepted, null);

  const second = await submit(s, [issue(5), issue(2)]);
  assert.equal(second.isError, undefined);
  assert.deepEqual(
    s.accepted!.issues.map((i) => i.texStart),
    [5],
  );
  assert.deepEqual(s.accepted!.scope, SECOND);
});

test("reviewing a part keeps the last review's comments on other parts, following edits", async () => {
  const previous: ReviewResult = {
    kind: "review",
    id: "old",
    createdAt: 1,
    model: "m",
    texSnapshot: DOC,
    summary: "",
    issues: [
      { id: "R1", severity: "gap", title: "Why?", explanation: "…", texStart: 2, texEnd: 2, source: "model", ignored: true },
      { id: "R2", severity: "error", title: "False", explanation: "…", texStart: 5, texEnd: 5, source: "model" },
    ],
    stats: { apiCalls: 1, leanChecks: 0, inputTokens: 0, outputTokens: 0, cacheReadTokens: 0, cacheWriteTokens: 0, costUsd: 0, durationMs: 0 },
  };
  // A line was added at the top since: the second part is now lines 5-7.
  const edited = `% draft\n${DOC}`;
  const s = session({ start: 5, end: 7, label: "section “Second part”" }, previous, edited);
  await submit(s, [issue(6)]);
  assert.deepEqual(
    s.accepted!.issues.map((i) => [i.id, i.texStart]),
    [
      ["R2", 6], // new, numbered after the kept R1
      ["R1", 3], // kept, moved down a line
    ],
  );
  assert.equal(s.accepted!.issues[1].ignored, true, "a kept comment the author ignored stays ignored");
  // Reviewed: the earlier whole-document review's lines (moved down; the new first line isn't), and this part.
  assert.deepEqual(s.accepted!.reviewed, [
    { start: 2, end: 4, at: 1 },
    { start: 5, end: 7, at: s.accepted!.createdAt },
  ]);

  // A comment about text deleted since is dropped, not kept at wherever the deletion left it.
  const firstPartGone = DOC.split("\n").filter((_, k) => k !== 1).join("\n"); // line 2, the lemma, deleted
  const t = session({ start: 3, end: 5, label: "section “Second part”" }, previous, firstPartGone);
  await submit(t, [issue(4)]);
  assert.deepEqual(
    t.accepted!.issues.map((i) => i.title),
    ["Two is an even prime"],
    "R1 (about the deleted lemma) is gone",
  );

  // A review of the whole document replaces all earlier comments.
  const whole = session(null, previous);
  await submit(whole, [issue(5)]);
  assert.deepEqual(
    whole.accepted!.issues.map((i) => i.id),
    ["R1"],
  );
});
