import assert from "node:assert/strict";
import { test } from "node:test";
import { estimateCost } from "../server/ai/pricing.ts";
import { ReviewSession } from "../server/ai/review.ts";
import { FormalizationSession } from "../server/ai/session.ts";
import type { LeanStatus, Settings } from "../shared/types.ts";

const LEAN_OFF: LeanStatus = { available: false, projectPath: null, toolchain: null, mathlibRev: null, message: "off" };
const HOOKS = { status() {}, note() {}, leanCheck() {}, stats() {} };
const settings = (cacheDocument: boolean) =>
  ({ apiKey: "", model: "m", effort: "high", maxLeanChecks: 10, reusePrevious: true, cacheDocument }) as Settings;

const DOC = [String.raw`\section{Intro}`, "Every prime is odd.", String.raw`\input{proofs}`, "% ===== begin proofs.tex (included by \\input) =====", "Clear.", "% ===== end proofs.tex ====="].join("\n");
const FILES = ["main.tex", "proofs.tex"];
const SCOPE = { start: 1, end: 2, label: "section “Intro”" };

test("with the document cached, it goes in the system prompt instead of the opening message", async () => {
  for (const make of [
    (cache: boolean) => new FormalizationSession({ jobId: "j", source: DOC, includedFiles: FILES, scope: SCOPE, settings: settings(cache), lean: LEAN_OFF, leanDoc: "d", hooks: HOOKS }),
    (cache: boolean) => new ReviewSession({ jobId: "j", source: DOC, includedFiles: FILES, scope: SCOPE, settings: settings(cache), hooks: HOOKS }),
  ]) {
    const plain = make(false);
    const plainMessage = await (plain instanceof FormalizationSession ? plain.openingMessage(null) : plain.openingMessage());
    assert.equal(plain.cachedContext(), null);
    assert.match(plainMessage, /of the LaTeX document below \("section “Intro”"\)/);
    assert.match(plainMessage, /The document is split across files \(main\.tex, proofs\.tex\)/);
    assert.match(plainMessage, /<document name="main.tex" lines="6">\n1\| \\section\{Intro\}/);

    const cached = make(true);
    const message = await (cached instanceof FormalizationSession ? cached.openingMessage(null) : cached.openingMessage());
    const context = cached.cachedContext()!;
    assert.match(message, /of the LaTeX document in the system prompt \("section “Intro”"\)/);
    assert.doesNotMatch(message, /<document|split across files/);
    // The system prompt block depends only on the document, so it is the same for every run on it.
    assert.match(context, /^# The author's document\n\nThe document is split across files \(main\.tex, proofs\.tex\)/);
    assert.match(context, /<document name="main.tex" lines="6">\n1\| \\section\{Intro\}[^]*6\| % ===== end proofs\.tex =====\n<\/document>$/);
    const other = make(true);
    assert.equal(other.cachedContext(), context);
  }
});

test("1-hour cache writes are priced at twice the input rate", () => {
  const base = { inputTokens: 0, outputTokens: 0, cacheReadTokens: 0 };
  // Opus 5.5: $4 input; 5-minute writes $5, 1-hour writes $8 per million tokens.
  assert.equal(estimateCost("claude-opus-5-5", { ...base, cacheWriteTokens: 1e6 }), 5);
  assert.equal(estimateCost("claude-opus-5-5", { ...base, cacheWriteTokens: 1e6, cacheWrite1hTokens: 1e6 }), 8);
  assert.equal(estimateCost("claude-opus-5-5", { ...base, cacheWriteTokens: 2e6, cacheWrite1hTokens: 1e6 }), 13);
});
