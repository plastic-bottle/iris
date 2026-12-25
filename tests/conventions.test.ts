import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";
import { toIssue } from "../server/ai/issues.ts";
import { firstMessage, SYSTEM_PROMPT } from "../server/ai/prompt.ts";
import { REVIEW_SYSTEM_PROMPT, ReviewSession } from "../server/ai/review.ts";
import type { Settings } from "../shared/types.ts";

// Point the data folder at a temporary directory before the project store is loaded.
process.env.LLS_DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), "lls-conventions-"));
const projects = await import("../server/projects.ts");

const SETTINGS = { apiKey: "", model: "m", effort: "high", maxLeanChecks: 10, reusePrevious: true } as Settings;
const HOOKS = { status() {}, note() {}, leanCheck() {}, stats() {} };
const LEAN = { available: true, projectPath: "/x", toolchain: "v4", mathlibRev: "abc", message: "" };
const N1 = String.raw`$\mathbb{N} = \{1, 2, 3, \dots\}$`;

test("a project's conventions are saved trimmed, without blanks or repeats, and kept on rename", () => {
  const { id } = projects.createProject("Conventions test");
  assert.deepEqual(projects.readConventions(id), []);
  assert.deepEqual(projects.writeConventions(id, [`  ${N1} `, "", N1, "log is natural"]), [N1, "log is natural"]);
  projects.renameProject(id, "Renamed");
  assert.deepEqual(projects.readConventions(id), [N1, "log is natural"]);
  assert.throws(() => projects.writeConventions(id, "not a list"), projects.BadRequestError);
  assert.throws(() => projects.writeConventions(id, [1, 2]), projects.BadRequestError);
});

test("both AIs are told the conventions are settled, and how to ask about the ones that aren't", async () => {
  for (const prompt of [SYSTEM_PROMPT, REVIEW_SYSTEM_PROMPT]) {
    assert.match(prompt, /# Conventions/);
    assert.match(prompt, /convention_question/);
    assert.match(prompt, /\$\\mathbb\{N\} = \\\{1, 2, 3, \\dots\\\}\$/, "the example survives escaping");
  }
  const formalize = firstMessage({ source: "x", lean: LEAN, maxChecks: 5, continuation: null, conventions: [N1, "log is natural"] });
  assert.match(formalize, /The author's conventions, which hold throughout the document \(follow them, and don't report them as notes\):\n- \$\\mathbb\{N\}.*\n- log is natural/);
  assert.doesNotMatch(firstMessage({ source: "x", lean: LEAN, maxChecks: 5, continuation: null }), /conventions/);

  const review = await new ReviewSession({ jobId: "j", source: "x", settings: SETTINGS, hooks: HOOKS, conventions: [N1] }).openingMessage();
  assert.match(review, /^Review the LaTeX document below\.\n\nThe author's conventions, .*\n- \$\\mathbb\{N\}/);
});

test("a convention question is kept with two to four distinct answers", () => {
  const base = { severity: "note" as const, title: "Depends on ℕ", explanation: "…", tex_start_line: 1, tex_end_line: 1 };
  const issue = (extra: object) => toIssue({ ...base, ...extra }, "R1", ["line"]);
  assert.deepEqual(issue({ convention_question: " Does ℕ include 0? ", convention_options: ["ℕ = {0, 1, …}", " ℕ = {1, 2, …} ", "ℕ = {0, 1, …}"] }).convention, {
    question: "Does ℕ include 0?",
    options: ["ℕ = {0, 1, …}", "ℕ = {1, 2, …}"],
  });
  assert.equal(issue({ convention_question: "Does ℕ include 0?", convention_options: ["ℕ = {0, 1, …}"] }).convention, undefined);
  assert.equal(issue({ convention_options: ["a", "b"] }).convention, undefined);
  assert.equal(issue({ convention_question: "Q", convention_options: ["a", "b", "c", "d", "e"] }).convention!.options.length, 4);
  assert.equal(issue({}).convention, undefined);
});
