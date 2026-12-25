import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";
import { citeLabel, parseBib } from "../client/src/lib/bib.ts";

// Point the data folder at a temporary directory before the project store is loaded.
const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), "lls-files-"));
process.env.LLS_DATA_DIR = dataDir;
const projects = await import("../server/projects.ts");

test("project files can be written, listed, renamed and deleted, with main.tex protected", () => {
  const { id } = projects.createProject("Files test", "\\documentclass{article}");
  projects.writeProjectFile(id, "references.bib", Buffer.from("@book{k, title={T}}"));
  projects.writeProjectFile(id, "chapters/intro.tex", Buffer.from("Intro."));
  projects.writeProjectFile(id, "figures/plot.png", Buffer.from([0x89, 0x50, 0x4e, 0x47, 0, 1, 2]));
  projects.writeProjectFile(id, "notes.weird", Buffer.from("plain text"));

  assert.deepEqual(
    projects.listFiles(id).map((f) => [f.path, f.kind]),
    [
      ["chapters/intro.tex", "tex"],
      ["figures/plot.png", "image"],
      ["main.tex", "tex"],
      ["notes.weird", "text"],
      ["references.bib", "bib"],
    ],
  );

  projects.renameProjectFile(id, "chapters/intro.tex", "intro.tex");
  assert.ok(!fs.existsSync(path.join(dataDir, "projects", id, "chapters")), "the emptied folder is removed");
  projects.deleteProjectFile(id, "notes.weird");
  assert.deepEqual(
    projects.listFiles(id).map((f) => f.path),
    ["figures/plot.png", "intro.tex", "main.tex", "references.bib"],
  );

  assert.throws(() => projects.deleteProjectFile(id, "main.tex"), projects.BadRequestError);
  assert.throws(() => projects.renameProjectFile(id, "main.tex", "other.tex"), projects.BadRequestError);
  assert.throws(() => projects.writeProjectFile(id, "main.tex", Buffer.from("")), projects.BadRequestError);
  assert.throws(() => projects.renameProjectFile(id, "intro.tex", "references.bib"), projects.BadRequestError);
});

test("file paths can't escape the project folder or touch the app's own files", () => {
  const { id } = projects.createProject("Paths test");
  for (const bad of ["../outside.tex", "a/../../x.tex", "/abs/../../x", "build/main.pdf", "formalization/result.json", "project.json", ".hidden", "con:x", "trailing.", ""]) {
    assert.throws(() => projects.resolveProjectFile(id, bad), projects.BadRequestError, bad);
  }
  assert.equal(projects.resolveProjectFile(id, "./figs\\a.png").rel, "figs/a.png");
});

test("an issue of the last review or formalization can be ignored and restored", () => {
  const { id } = projects.createProject("Ignore test");
  const stats = { apiCalls: 1, leanChecks: 0, inputTokens: 0, outputTokens: 0, cacheReadTokens: 0, cacheWriteTokens: 0, costUsd: 0, durationMs: 0 };
  const note = { id: "R1", severity: "note" as const, title: "T", explanation: "E", texStart: 1, texEnd: 1, source: "model" as const };
  projects.writeReview(id, { kind: "review", id: "job1", createdAt: 1, model: "m", texSnapshot: "x", summary: "", issues: [note], stats });

  assert.equal(projects.setIssueIgnored(id, "review", "job1", "R1", true).issues[0].ignored, true);
  assert.equal(projects.readReview(id)!.issues[0].ignored, true);
  assert.equal(projects.setIssueIgnored(id, "review", "job1", "R1", false).issues[0].ignored, undefined);
  // Results replaced by a newer run, an unknown issue, or no formalization yet.
  assert.throws(() => projects.setIssueIgnored(id, "review", "job0", "R1", true), projects.NotFoundError);
  assert.throws(() => projects.setIssueIgnored(id, "review", "job1", "R9", true), projects.NotFoundError);
  assert.throws(() => projects.setIssueIgnored(id, "formalize", "job1", "R1", true), projects.NotFoundError);
});

test("ignored issues can be deleted for good; others can't", () => {
  const { id } = projects.createProject("Delete test");
  const stats = { apiCalls: 1, leanChecks: 0, inputTokens: 0, outputTokens: 0, cacheReadTokens: 0, cacheWriteTokens: 0, costUsd: 0, durationMs: 0 };
  const note = (n: number, ignored?: boolean) => ({ id: `R${n}`, severity: "note" as const, title: "T", explanation: "E", texStart: n, texEnd: n, source: "model" as const, ...(ignored ? { ignored } : {}) });
  projects.writeReview(id, { kind: "review", id: "job1", createdAt: 1, model: "m", texSnapshot: "a\nb\nc", summary: "", issues: [note(1, true), note(2), note(3, true)], stats });

  assert.throws(() => projects.deleteIgnoredIssues(id, "review", "job1", ["R1", "R2"]), projects.BadRequestError, "R2 isn't ignored");
  assert.deepEqual(projects.readReview(id)!.issues.map((i) => i.id), ["R1", "R2", "R3"], "nothing deleted when one can't be");
  assert.deepEqual(projects.deleteIgnoredIssues(id, "review", "job1", ["R1", "R3"]).issues.map((i) => i.id), ["R2"]);
  assert.deepEqual(projects.readReview(id)!.issues.map((i) => i.id), ["R2"]);
  assert.throws(() => projects.deleteIgnoredIssues(id, "review", "job0", ["R2"]), projects.NotFoundError, "a newer run replaced them");
});

test("BibTeX entries are read with author, year and title", () => {
  const entries = parseBib(
    `@string{tub = "TUGboat"}
@book{knuth84,
  author    = {Knuth, Donald E.},
  title     = {The {\\TeX}book},
  year      = 1984,
}
@Article{lamport94, author = "Leslie Lamport and Others", title = "{LaTeX}: A Document Preparation System", date = {1994-01-01}}
% @comment{not an entry}
@misc{nokey-fields,}`,
    "references.bib",
  );
  assert.deepEqual(
    entries.map((e) => [e.key, e.type, e.title, citeLabel(e)]),
    [
      ["knuth84", "book", "The TeXbook", "Knuth 1984"],
      ["lamport94", "article", "LaTeX: A Document Preparation System", "Lamport et al. 1994"],
      ["nokey-fields", "misc", undefined, ""],
    ],
  );
});
