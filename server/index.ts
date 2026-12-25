import { spawn } from "node:child_process";
import fs from "node:fs";
import http from "node:http";
import path from "node:path";
import express, { type NextFunction, type Request, type Response } from "express";
import { MODEL_CHOICES } from "./ai/pricing.ts";
import { activeJob, cancelJob, getJob, leanDocsInUse, startRun, subscribe } from "./jobs.ts";
import { compileProject, lastCompile, pdfPath, syncData } from "./latex/compile.ts";
import { askFix, latexFromImage, leanDocFor } from "./ai/formalizer.ts";
import { fixQuestion, type TryFix } from "./ai/fixError.ts";
import type { TryLatex } from "./ai/imageLatex.ts";
import { tryFix, tryImageLatex } from "./latex/tryCompile.ts";
import { checkLean, closeIdleLeanDocs, closeLeanDoc, leanStatus, prewarmLean, shutdownLean } from "./lean/checker.ts";
import { localOnly } from "./localOnly.ts";
import { CLIENT_DIST_DIR } from "./paths.ts";
import {
  BadRequestError,
  createProject,
  deleteIgnoredIssues,
  deleteProject,
  deleteProjectFile,
  flattenProject,
  listFiles,
  listProjects,
  NotFoundError,
  projectDir,
  readConventions,
  readFormalization,
  readReview,
  readSource,
  renameProject,
  renameProjectFile,
  resolveProjectFile,
  setIssueIgnored,
  writeConventions,
  writeProjectFile,
  writeSource,
} from "./projects.ts";
import { getSettings, publicSettings, updateSettings } from "./settings.ts";
import { preambleOf } from "../shared/preamble.ts";
import type { ScopeRequest } from "../shared/types.ts";

const PORT = Number(process.env.PORT ?? 3210);
const app = express();
app.use(localOnly);
app.use(express.json({ limit: "20mb" }));
app.use(express.text({ limit: "20mb" }));

type Handler = (req: Request, res: Response) => unknown | Promise<unknown>;
const h =
  (fn: Handler) =>
  (req: Request, res: Response, next: NextFunction): void => {
    Promise.resolve(fn(req, res)).catch(next);
  };
const param = (req: Request, name: string) => String(req.params[name]);

// ----------------------------------------------------------------------------- status & settings

app.get(
  "/api/status",
  h((_req, res) => {
    const tectonic = getSettings().tectonicPath;
    res.json({
      lean: leanStatus(),
      latex: { available: fs.existsSync(tectonic), path: tectonic },
      settings: publicSettings(),
      models: MODEL_CHOICES,
    });
  }),
);

app.get("/api/settings", (_req, res) => {
  res.json(publicSettings());
});

app.put(
  "/api/settings",
  h((req, res) => {
    const prevLean = getSettings().leanProjectPath;
    const next = updateSettings(req.body ?? {});
    if (next.leanProjectPath !== prevLean) shutdownLean();
    res.json(publicSettings(next));
  }),
);

app.post(
  "/api/lean/test",
  h(async (_req, res) => {
    const status = leanStatus();
    if (!status.available) {
      res.json({ ok: false, message: status.message });
      return;
    }
    const started = Date.now();
    const result = await checkLean("import Mathlib\n\nexample : (2 : ℕ) + 2 = 4 := by norm_num\n", "settings-test");
    const errors = result.diagnostics.filter((d) => d.severity === "error");
    const ok = !result.failure && errors.length === 0;
    res.json({
      ok,
      durationMs: Date.now() - started,
      message: ok
        ? `Lean and Mathlib work (${status.toolchain}).`
        : result.failure ?? errors.map((e) => e.message).join("\n"),
    });
  }),
);

// ----------------------------------------------------------------------------- projects

app.get("/api/projects", (_req, res) => {
  res.json(listProjects());
});

app.post(
  "/api/projects",
  h((req, res) => {
    const { name, source } = req.body ?? {};
    res.json(createProject(String(name ?? "Untitled"), typeof source === "string" ? source : undefined));
  }),
);

app.patch(
  "/api/projects/:id",
  h((req, res) => {
    res.json(renameProject(param(req, "id"), String(req.body?.name ?? "")));
  }),
);

app.delete(
  "/api/projects/:id",
  h((req, res) => {
    const id = param(req, "id");
    const job = activeJob(id);
    if (job) cancelJob(job.id);
    closeLeanDoc(leanDocFor(id));
    deleteProject(id);
    res.json({ ok: true });
  }),
);

app.get(
  "/api/projects/:id/source",
  h((req, res) => {
    res.type("text/plain").send(readSource(param(req, "id")));
  }),
);

app.put(
  "/api/projects/:id/source",
  h((req, res) => {
    const text = typeof req.body === "string" ? req.body : String(req.body?.source ?? "");
    res.json(writeSource(param(req, "id"), text));
  }),
);

// ----------------------------------------------------------------------------- project files

const filePath = (req: Request) => {
  const p = req.params.path as unknown;
  return Array.isArray(p) ? p.join("/") : String(p ?? "");
};

app.get(
  "/api/projects/:id/files",
  h((req, res) => {
    res.json(listFiles(param(req, "id")));
  }),
);

app.get(
  "/api/projects/:id/files/*path",
  h((req, res) => {
    const f = resolveProjectFile(param(req, "id"), filePath(req));
    if (!fs.existsSync(f.abs) || !fs.statSync(f.abs).isFile()) throw new NotFoundError(`No such file: ${f.rel}`);
    res.setHeader("Cache-Control", "no-store");
    res.setHeader("X-Content-Type-Options", "nosniff");
    // Files are the user's own, but never let one run as a page on the app's origin.
    if (!/\.pdf$/i.test(f.rel)) res.setHeader("Content-Security-Policy", "sandbox; default-src 'none'; img-src 'self' data:; style-src 'unsafe-inline'");
    res.sendFile(f.abs);
  }),
);

app.put(
  "/api/projects/:id/files/*path",
  express.raw({ type: () => true, limit: "50mb" }),
  h((req, res) => {
    const body = Buffer.isBuffer(req.body) ? req.body : Buffer.from(typeof req.body === "string" ? req.body : "", "utf8");
    res.json(writeProjectFile(param(req, "id"), filePath(req), body));
  }),
);

// The author's conventions ("ℕ = {1, 2, 3, …}", ...), which every review and formalization follows.
app.get(
  "/api/projects/:id/conventions",
  h((req, res) => {
    res.json(readConventions(param(req, "id")));
  }),
);

app.put(
  "/api/projects/:id/conventions",
  h((req, res) => {
    res.json(writeConventions(param(req, "id"), req.body?.conventions));
  }),
);

// Where the project's folder is on disk, for copying a file's full path.
app.get(
  "/api/projects/:id/location",
  h((req, res) => {
    res.json({ dir: projectDir(param(req, "id")), sep: path.sep });
  }),
);

app.patch(
  "/api/projects/:id/files/*path",
  h((req, res) => {
    const to = req.body?.to;
    if (typeof to !== "string") throw new BadRequestError("Missing the new name.");
    res.json(renameProjectFile(param(req, "id"), filePath(req), to));
  }),
);

app.delete(
  "/api/projects/:id/files/*path",
  h((req, res) => {
    deleteProjectFile(param(req, "id"), filePath(req));
    res.json({ ok: true });
  }),
);

// ----------------------------------------------------------------------------- LaTeX

app.post(
  "/api/projects/:id/compile",
  h(async (req, res) => {
    const id = param(req, "id");
    if (typeof req.body?.source === "string") writeSource(id, req.body.source);
    res.json(await compileProject(id));
  }),
);

app.get(
  "/api/projects/:id/compile",
  h((req, res) => {
    res.json(lastCompile(param(req, "id")));
  }),
);

app.get(
  "/api/projects/:id/pdf",
  h((req, res) => {
    const file = pdfPath(param(req, "id"));
    if (!fs.existsSync(file)) {
      res.status(404).json({ error: "No PDF yet" });
      return;
    }
    res.setHeader("Cache-Control", "no-store");
    res.sendFile(file);
  }),
);

app.get(
  "/api/projects/:id/synctex",
  h((req, res) => {
    res.setHeader("Cache-Control", "no-store");
    res.json(syncData(param(req, "id")) ?? { rows: [] });
  }),
);

// ----------------------------------------------------------------------------- formalization

app.get(
  "/api/projects/:id/formalization",
  h((req, res) => {
    const id = param(req, "id");
    // Opening a project with the AI configured suggests a formalization is coming:
    // start importing Mathlib now so the first Lean check doesn't wait for it.
    const s = publicSettings();
    if (s.apiKeySet) {
      // Only this document and running formalizations keep a Lean process (~3 GB each).
      closeIdleLeanDocs([leanDocFor(id), ...leanDocsInUse()]);
      prewarmLean(leanDocFor(id));
    }
    res.json(readFormalization(id));
  }),
);

app.get(
  "/api/projects/:id/formalization.lean",
  h((req, res) => {
    const result = readFormalization(param(req, "id"));
    if (!result) {
      res.status(404).send("No formalization yet");
      return;
    }
    res.setHeader("Content-Disposition", 'attachment; filename="Formalization.lean"');
    res.type("text/plain").send(result.leanCode);
  }),
);

app.post(
  "/api/projects/:id/formalize",
  h((req, res) => {
    const id = param(req, "id");
    if (typeof req.body?.source === "string") writeSource(id, req.body.source);
    res.json(startRun(id, "formalize", scopeRequest(req.body?.scope)));
  }),
);

// A quick review: the AI reads the document (or part of it) and comments, without Lean.
app.get(
  "/api/projects/:id/review",
  h((req, res) => {
    res.json(readReview(param(req, "id")));
  }),
);

app.post(
  "/api/projects/:id/review",
  h((req, res) => {
    const id = param(req, "id");
    if (typeof req.body?.source === "string") writeSource(id, req.body.source);
    res.json(startRun(id, "review", scopeRequest(req.body?.scope)));
  }),
);

// Asking the AI how to fix an error or warning of the last compile. Answers when the AI is done;
// closing the request (the author cancelling) stops it.
app.post(
  "/api/projects/:id/ask-fix",
  h(async (req, res) => {
    const id = param(req, "id");
    // Which compile (so the answer's line numbers match the log the author saw) and which of its problems.
    const { compiledAt, index, note } = req.body ?? {};
    if (typeof compiledAt !== "number" || !Number.isInteger(index) || typeof note !== "string") {
      throw new BadRequestError("Expected the compile, the problem and a note.");
    }
    const compile = lastCompile(id);
    if (!compile || compile.compiledAt !== compiledAt) throw new BadRequestError("The document was compiled again since; ask from the new log.");
    const d = compile.diagnostics[index];
    if (!d) throw new BadRequestError("No such problem in the log.");
    const readFile = (rel: string) => {
      try {
        return fs.readFileSync(resolveProjectFile(id, rel).abs, "utf8");
      } catch {
        return null;
      }
    };
    const question = fixQuestion(compile, d, note.slice(0, 4000), flattenProject(id).files, readFile);
    const abort = new AbortController();
    res.on("close", () => {
      if (!res.writableEnded) abort.abort();
    });
    try {
      // Fixes are tried on a copy of the project, against the compile the author asked from.
      const tryIt: TryFix = (edits) => tryFix(id, compile.diagnostics, d, edits, abort.signal);
      res.json(await askFix({ question, tryFix: tryIt, signal: abort.signal }));
    } catch (err) {
      // The author cancelled: nobody is waiting for the answer.
      if (!abort.signal.aborted) throw err;
    }
  }),
);

// Writing LaTeX from an image (a screenshot the author pasted), using the document's macros and environments.
const IMAGE_TYPES = new Set(["image/png", "image/jpeg", "image/gif", "image/webp"]);
const MAX_IMAGE_BASE64 = 7_000_000; // the API takes images of up to 5 MB

app.post(
  "/api/projects/:id/latex-from-image",
  h(async (req, res) => {
    const id = param(req, "id");
    const { image, note, preamble } = req.body ?? {};
    if (!image || !IMAGE_TYPES.has(image.mediaType) || typeof image.data !== "string" || !image.data || typeof note !== "string") {
      throw new BadRequestError("Expected an image (PNG, JPEG, GIF or WebP) and a note.");
    }
    if (image.data.length > MAX_IMAGE_BASE64) throw new BadRequestError("The image is too large; the limit is 5 MB.");
    if (!/^[A-Za-z0-9+/]+={0,2}$/.test(image.data)) throw new BadRequestError("The image isn't base64-encoded.");
    const question = {
      image: { mediaType: image.mediaType, data: image.data },
      // The preamble as the author is editing it, or as saved.
      preamble: typeof preamble === "string" ? preamble : preambleOf(flattenProject(id).text),
      note: note.trim().slice(0, 4000),
    };
    const abort = new AbortController();
    res.on("close", () => {
      if (!res.writableEnded) abort.abort();
    });
    try {
      const tryLatex: TryLatex = (latex, packages) => tryImageLatex(id, question.preamble, latex, packages, abort.signal);
      res.json(await latexFromImage({ question, tryLatex, signal: abort.signal }));
    } catch (err) {
      // The author cancelled: nobody is waiting for the answer.
      if (!abort.signal.aborted) throw err;
    }
  }),
);

// Ignoring an issue of the last formalization or review, or bringing it back.
app.patch(
  "/api/projects/:id/issues/:issueId",
  h((req, res) => {
    const { kind, resultId, ignored } = req.body ?? {};
    if ((kind !== "formalize" && kind !== "review") || typeof resultId !== "string" || typeof ignored !== "boolean") {
      throw new BadRequestError("Expected the run kind, the result id and whether to ignore the issue.");
    }
    res.json(setIssueIgnored(param(req, "id"), kind, resultId, param(req, "issueId"), ignored));
  }),
);

// Deleting ignored issues of the last formalization or review for good.
app.delete(
  "/api/projects/:id/issues",
  h((req, res) => {
    const { kind, resultId, ids } = req.body ?? {};
    if ((kind !== "formalize" && kind !== "review") || typeof resultId !== "string" || !Array.isArray(ids) || ids.some((x) => typeof x !== "string")) {
      throw new BadRequestError("Expected the run kind, the result id and the ids of the issues to delete.");
    }
    res.json(deleteIgnoredIssues(param(req, "id"), kind, resultId, ids));
  }),
);

/** Validates the optional `scope` of a formalize or review request: which part of the document to work on. */
function scopeRequest(raw: unknown): ScopeRequest | null {
  if (raw == null) return null;
  const pos = (p: unknown) => {
    const o = p as { file?: unknown; line?: unknown } | null;
    if (typeof o?.file !== "string" || !Number.isInteger(o.line) || (o.line as number) < 1) throw new BadRequestError("Invalid scope.");
    return { file: o.file, line: o.line as number };
  };
  const r = raw as { from?: unknown; to?: unknown; label?: unknown };
  return { from: pos(r.from), to: pos(r.to), label: typeof r.label === "string" ? r.label : "" };
}

app.get(
  "/api/projects/:id/job",
  h((req, res) => {
    res.json(activeJob(param(req, "id")));
  }),
);

app.get("/api/jobs/:id/events", (req, res) => {
  const job = getJob(param(req, "id"));
  if (!job) {
    res.status(404).json({ error: "No such job" });
    return;
  }
  res.writeHead(200, {
    "Content-Type": "text/event-stream",
    "Cache-Control": "no-store",
    Connection: "keep-alive",
  });
  const unsubscribe = subscribe(job, (e) => {
    res.write(`data: ${JSON.stringify(e)}\n\n`);
    if (e.type === "done" || e.type === "failed" || e.type === "cancelled") res.end();
  });
  const ping = setInterval(() => res.write(": ping\n\n"), 20_000);
  req.on("close", () => {
    clearInterval(ping);
    unsubscribe();
  });
});

app.post("/api/jobs/:id/cancel", (req, res) => {
  res.json({ ok: cancelJob(param(req, "id")) });
});

// ----------------------------------------------------------------------------- static client & errors

if (fs.existsSync(CLIENT_DIST_DIR)) {
  app.use(express.static(CLIENT_DIST_DIR));
  app.get(/^(?!\/api\/).*/, (_req, res) => res.sendFile(path.join(CLIENT_DIST_DIR, "index.html")));
}

app.use((err: unknown, _req: Request, res: Response, _next: NextFunction) => {
  if (err instanceof NotFoundError) {
    res.status(404).json({ error: err.message });
    return;
  }
  if (err instanceof BadRequestError) {
    res.status(400).json({ error: err.message });
    return;
  }
  if ((err as { type?: string }).type === "entity.too.large") {
    res.status(413).json({ error: "The file is too large (the limit is 50 MB)." });
    return;
  }
  console.error(err);
  res.status(500).json({ error: err instanceof Error ? err.message : String(err) });
});

const server = app.listen(PORT, "127.0.0.1", () => {
  const url = `http://localhost:${PORT}`;
  console.log(`Iris running at ${url}`);
  if (process.argv.includes("--open")) openBrowser(url);
});
// Browsers try "localhost" as IPv6 (::1) first. Where nothing answers there, Windows retries the
// connection instead of refusing it, so every new connection waited ~0.3 s before falling back to
// 127.0.0.1. Answering on ::1 too makes them immediate. Machines without IPv6 just skip it.
const v6 = http.createServer(app).listen(PORT, "::1");
v6.on("error", (err: NodeJS.ErrnoException) => {
  if (err.code !== "EADDRNOTAVAIL" && err.code !== "EAFNOSUPPORT") console.warn(`Not answering on [::1]:${PORT} (${err.code}); localhost may be slower.`);
});

function openBrowser(url: string) {
  const cmd = process.platform === "win32" ? "cmd" : process.platform === "darwin" ? "open" : "xdg-open";
  const args = process.platform === "win32" ? ["/c", "start", "", url] : [url];
  spawn(cmd, args, { detached: true, stdio: "ignore", windowsHide: true }).unref();
}

const shutdown = () => {
  shutdownLean();
  server.close();
  v6.close();
  // Give the Lean server a moment to receive the shutdown request before we exit.
  setTimeout(() => process.exit(0), 500);
};
process.on("SIGINT", shutdown);
process.on("SIGTERM", shutdown);
