import assert from "node:assert/strict";
import http from "node:http";
import type { AddressInfo } from "node:net";
import { test } from "node:test";
import { runWithApi } from "../server/ai/apiDriver.ts";
import { ImageLatexSession, type ImageQuestion } from "../server/ai/imageLatex.ts";
import { beginDocumentLine, loadedPackages, preambleOf } from "../shared/preamble.ts";
import type { Settings } from "../shared/types.ts";

const SETTINGS = { apiKey: "test-key", model: "m", effort: "high", maxLeanChecks: 10, reusePrevious: true } as Settings;
const HOOKS = { status() {}, note() {}, leanCheck() {}, stats() {} };
const PREAMBLE = [
  String.raw`\documentclass{article}`,
  String.raw`\usepackage[utf8]{inputenc}`,
  String.raw`\usepackage{amsmath, amssymb} % math`,
  String.raw`% \usepackage{tikz-cd}`,
  String.raw`\newcommand{\R}{\mathbb{R}}`,
].join("\n");
const DOC = [PREAMBLE, String.raw`% \begin{document} in a comment doesn't count`, String.raw`\begin{document}`, "Text.", String.raw`\end{document}`].join("\n");
const IMAGE = { mediaType: "image/png" as const, data: "iVBORw0KGgo=" };
const session = (q: Partial<ImageQuestion> = {}) => new ImageLatexSession({ question: { image: IMAGE, preamble: PREAMBLE, note: "", ...q }, settings: SETTINGS, hooks: HOOKS });

test("the preamble ends at \\begin{document}, and the packages it loads are known", () => {
  assert.equal(beginDocumentLine(DOC.split("\n")), 6);
  assert.equal(preambleOf(DOC), PREAMBLE + "\n" + String.raw`% \begin{document} in a comment doesn't count`);
  assert.equal(preambleOf("Just text."), "");
  assert.deepEqual([...loadedPackages(PREAMBLE)], ["inputenc", "amsmath", "amssymb"]);
});

test("the AI gets the image first, then the author's note and the preamble", async () => {
  const opening = await session({ note: "only the second line" }).openingMessage();
  assert.ok(typeof opening !== "string");
  assert.deepEqual(opening.images, [IMAGE]);
  assert.match(opening.text, /<note>\nonly the second line\n<\/note>/);
  assert.ok(opening.text.includes(`<preamble>\n${PREAMBLE}\n</preamble>`));
  const bare = await session({ preamble: "" }).openingMessage();
  assert.ok(typeof bare !== "string" && /didn't add instructions/.test(bare.text) && /no preamble yet/.test(bare.text));
});

test("the LaTeX is accepted without a fence around it, with the packages the preamble doesn't load", async () => {
  const s = session();
  assert.equal((await s.callTool("submit_latex", { latex: "  " })).isError, true);
  const preamble = await s.callTool("submit_latex", { latex: String.raw`\documentclass{article}` + "\n" + String.raw`\begin{document}x\end{document}` });
  assert.equal(preamble.isError, true, "no preamble or \\begin{document}");
  assert.equal(s.accepted as unknown, null);
  const ok = await s.callTool("submit_latex", {
    latex: "```latex\n" + String.raw`\[ \R^n \]` + "\n```",
    packages: ["tikz-cd", "amsmath", "tikz-cd", "not a package"],
    notes: " The exponent was blurry. ",
  });
  assert.equal(ok.isError, undefined);
  assert.equal(s.accepted?.latex, String.raw`\[ \R^n \]`);
  assert.deepEqual(s.accepted?.packages, ["tikz-cd"]);
  assert.equal(s.accepted?.notes, "The exponent was blurry.");
  // A comment mentioning \begin{document} is fine.
  assert.equal((await session().callTool("submit_latex", { latex: String.raw`x % not \begin{document}` })).isError, undefined);
});

test("through the API, the image goes in the opening message ahead of the text", async () => {
  const requests: Array<{ messages: Array<{ content: Array<{ type: string; source?: unknown; text?: string }> }> }> = [];
  const server = http.createServer((req, res) => {
    let body = "";
    req.on("data", (d) => (body += d));
    req.on("end", () => {
      requests.push(JSON.parse(body));
      const sse = (event: string, data: unknown) => res.write(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`);
      res.writeHead(200, { "Content-Type": "text/event-stream" });
      sse("message_start", { type: "message_start", message: { id: "msg_1", type: "message", role: "assistant", model: "m", content: [], stop_reason: null, stop_sequence: null, usage: { input_tokens: 1500, output_tokens: 1 } } });
      sse("content_block_start", { type: "content_block_start", index: 0, content_block: { type: "tool_use", id: "toolu_1", name: "submit_latex", input: {} } });
      sse("content_block_delta", { type: "content_block_delta", index: 0, delta: { type: "input_json_delta", partial_json: JSON.stringify({ latex: "$x^2$" }) } });
      sse("content_block_stop", { type: "content_block_stop", index: 0 });
      sse("message_delta", { type: "message_delta", delta: { stop_reason: "tool_use", stop_sequence: null }, usage: { output_tokens: 20 } });
      sse("message_stop", { type: "message_stop" });
      res.end();
    });
  });
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
  const before = process.env.ANTHROPIC_BASE_URL;
  process.env.ANTHROPIC_BASE_URL = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  try {
    const s = session();
    const result = await runWithApi(s, { opening: () => s.openingMessage(), signal: new AbortController().signal });
    assert.equal(result.latex, "$x^2$");
    const content = requests[0].messages[0].content;
    assert.deepEqual(content[0], { type: "image", source: { type: "base64", media_type: "image/png", data: IMAGE.data } });
    assert.equal(content[1].type, "text");
    assert.match(content[1].text ?? "", /<preamble>/);
  } finally {
    if (before === undefined) delete process.env.ANTHROPIC_BASE_URL;
    else process.env.ANTHROPIC_BASE_URL = before;
    server.close();
  }
});

test("the screenshot tool's instructions are saved in the settings file, so they outlast a restart", async () => {
  const fs = await import("node:fs");
  const os = await import("node:os");
  const path = await import("node:path");
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "lls-settings-"));
  fs.writeFileSync(path.join(dir, "settings.json"), JSON.stringify({ leanProjectPath: "" }));
  process.env.LLS_DATA_DIR = dir;
  const { publicSettings, updateSettings } = await import("../server/settings.ts");
  assert.equal(publicSettings().imageNote, "", "none at first");
  updateSettings({ imageNote: "Use align* for displays." });
  const saved = JSON.parse(fs.readFileSync(path.join(dir, "settings.json"), "utf8"));
  assert.equal(saved.imageNote, "Use align* for displays.");
  assert.equal(saved.leanProjectPath, "", "other settings are kept");
  assert.equal(publicSettings().imageNote, "Use align* for displays.");
  assert.equal(updateSettings({ imageNote: "x".repeat(5000) }).imageNote.length, 4000);
});
