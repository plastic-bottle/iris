import { spawn } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { flatLineOf, MAIN_FILE, resolveInput, type FlatDocument } from "../../shared/flatten.ts";
import type { CompileDiagnostic, CompileResult, SyncData } from "../../shared/types.ts";
import { buildDir, flattenProject, projectDir, readProjectTex } from "../projects.ts";
import { getSettings } from "../settings.ts";
import { readSyncTeX } from "./synctex.ts";

const TIMEOUT_MS = 5 * 60_000; // first compiles download packages

interface ProjectCompileState {
  running: Promise<CompileResult> | null;
  rerunRequested: boolean;
  last: CompileResult | null;
  sync: SyncData | null;
  /** The combined document of the last compile, which SyncTeX lines are mapped to. */
  flat: FlatDocument | null;
}

const states = new Map<string, ProjectCompileState>();

function state(id: string): ProjectCompileState {
  let s = states.get(id);
  if (!s) {
    s = { running: null, rerunRequested: false, last: null, sync: null, flat: null };
    states.set(id, s);
  }
  return s;
}

/**
 * Compiles the project's main.tex. Concurrent requests are coalesced: a request that arrives while
 * a compile is running waits for it and then triggers exactly one more compile.
 */
export async function compileProject(id: string): Promise<CompileResult> {
  const s = state(id);
  if (s.running) {
    s.rerunRequested = true;
    await s.running.catch(() => undefined);
    if (s.running) return s.running;
  }
  const run = async () => {
    let result: CompileResult;
    do {
      s.rerunRequested = false;
      const flat = flattenProject(id);
      result = await runTectonic(id, flat);
      s.last = result;
      s.flat = flat;
      s.sync = readSync(id, flat);
    } while (s.rerunRequested);
    return result;
  };
  s.running = run().finally(() => {
    s.running = null;
  });
  return s.running;
}

export function lastCompile(id: string): CompileResult | null {
  return state(id).last;
}

export function syncData(id: string): SyncData | null {
  const s = state(id);
  if (!s.sync) s.sync = readSync(id, s.flat ?? flattenProject(id));
  return s.sync;
}

export function pdfPath(id: string): string {
  return path.join(buildDir(id), "main.pdf");
}

async function runTectonic(id: string, flat: FlatDocument): Promise<CompileResult> {
  const started = Date.now();
  const source = flat.text;
  const cwd = projectDir(id);
  const outDir = buildDir(id);
  fs.mkdirSync(outDir, { recursive: true });
  const exe = getSettings().tectonicPath;

  if (!fs.existsSync(exe)) {
    return {
      ok: false,
      pdfAvailable: fs.existsSync(pdfPath(id)),
      diagnostics: [
        {
          severity: "error",
          line: null,
          message: `LaTeX engine not found at ${exe}. Run "npm run setup" or set the Tectonic path in Settings.`,
        },
      ],
      log: "",
      durationMs: 0,
      compiledAt: Date.now(),
      source,
    };
  }

  const args = ["--synctex", "--keep-logs", "-Z", "continue-on-errors", "--outdir", outDir, "main.tex"];
  const { code, output } = await spawnTectonic(exe, args, cwd, TIMEOUT_MS);

  let texLog = "";
  try {
    texLog = fs.readFileSync(path.join(outDir, "main.log"), "utf8");
  } catch {
    // no log if the engine failed to start
  }
  const pdf = pdfPath(id);
  const pdfFresh = fs.existsSync(pdf) && fs.statSync(pdf).mtimeMs >= started - 1000;
  const projectFile = (name: string) => resolveInput(name, (p) => p === MAIN_FILE || readProjectTex(id, p) !== null);
  const diagnostics = parseDiagnostics(output, texLog, projectFile);
  for (const d of diagnostics) {
    const flatLine = d.line ? flatLineOf(flat, d.file ?? MAIN_FILE, d.line) : null;
    if (flatLine !== null) d.flatLine = flatLine;
  }
  if (code !== 0 && !diagnostics.some((d) => d.severity === "error")) {
    diagnostics.unshift({ severity: "error", line: null, message: `The LaTeX engine exited with code ${code}.` });
  }
  return {
    ok: code === 0 && pdfFresh && !diagnostics.some((d) => d.severity === "error"),
    pdfAvailable: fs.existsSync(pdf),
    diagnostics,
    log: (output.trim() + (texLog ? "\n\n===== main.log =====\n" + texLog : "")).slice(-200_000),
    durationMs: Date.now() - started,
    compiledAt: Date.now(),
    source,
  };
}

/** Runs Tectonic with `args` in `cwd`; its exit code and everything it printed. */
export function spawnTectonic(exe: string, args: string[], cwd: string, timeoutMs: number, signal?: AbortSignal): Promise<{ code: number | null; output: string }> {
  return new Promise((resolve) => {
    const child = spawn(exe, args, { cwd, windowsHide: true });
    let output = "";
    child.stdout.on("data", (d) => (output += d));
    child.stderr.on("data", (d) => (output += d));
    const stop = (why: string) => {
      output += `\nerror: ${why}\n`;
      child.kill();
    };
    const timer = setTimeout(() => stop("compilation timed out"), timeoutMs);
    const onAbort = () => stop("cancelled");
    signal?.addEventListener("abort", onAbort, { once: true });
    const done = (r: { code: number | null; output: string }) => {
      clearTimeout(timer);
      signal?.removeEventListener("abort", onAbort);
      resolve(r);
    };
    child.on("error", (err) => done({ code: -1, output: output + `\nerror: ${err.message}\n` }));
    child.on("close", (code) => done({ code, output }));
  });
}

const IGNORED = [
  /errors were issued by the TeX engine, but were ignored/,
  /something bad happened inside XeTeX/,
  /the XeTeX engine had an unrecoverable error/,
  /halted on potentially-recoverable error/,
];

/** Default for `parseDiagnostics`: only main.tex is known. */
const mainOnly = (name: string) => (/^(\.\/)*main(\.tex)?$/.test(name.replace(/\\/g, "/")) ? MAIN_FILE : null);

/**
 * Errors from the engine's output and warnings from the TeX log. `projectFile` turns a file name as
 * the engine reports it (`chapters/intro`, `./main.tex`) into a project file path, or null for files
 * outside the project; diagnostics in files other than main.tex carry `file`.
 */
export function parseDiagnostics(output: string, texLog: string, projectFile: (name: string) => string | null = mainOnly): CompileDiagnostic[] {
  const out: CompileDiagnostic[] = [];
  const seen = new Set<string>();
  const located = (severity: CompileDiagnostic["severity"], file: string | null, line: number | null, message: string): CompileDiagnostic =>
    file && file !== MAIN_FILE ? { severity, line, file, message } : { severity, line, message };
  const add = (d: CompileDiagnostic) => {
    const key = `${d.severity}|${d.file ?? ""}|${d.line}|${d.message}`;
    if (seen.has(key)) return;
    seen.add(key);
    out.push(d);
  };

  let current: CompileDiagnostic | null = null;
  let continuation = 0;
  for (const raw of output.split(/\r?\n/)) {
    const m = /^(error|warning): (?:(?:caused by: )?((?:[A-Za-z]:)?[^:\n]*?):(\d+): )?(.*)$/.exec(raw);
    if (m) {
      if (current) add(current);
      current = null;
      const [, sev, named, line, msg] = m;
      if (IGNORED.some((re) => re.test(msg))) continue;
      // The engine names files as they were \input; TeX adds .tex to a name without an extension.
      const shown = named && named.replace(/\\/g, "/").replace(/^(\.\/)+/, "").replace(/^([^.]+)$/, "$1.tex");
      const file = named ? (projectFile(named) ?? shown) : null;
      current = located(sev as "error" | "warning", file, line ? Number(line) : null, msg);
      continuation = 0;
    } else if (current && raw.trim() && !/^(note|caused by):/.test(raw) && continuation < 4) {
      if (/^(See the LaTeX manual|Type\s+H <return>)/.test(raw.trim())) continue;
      current.message += "\n" + raw.trim();
      continuation++;
    } else if (/^(note|caused by):/.test(raw) && current) {
      add(current);
      current = null;
    }
  }
  if (current) add(current);

  // LaTeX warnings that only appear in the log (undefined references, etc.).
  // TeX hard-wraps log lines at 79 characters; re-join them so multi-line warnings parse.
  let logText = "";
  for (const line of texLog.split(/\r?\n/)) logText += line + (line.length === 79 ? "" : "\n");
  // "(name" and ")" open and close input files; the innermost open file is the one a warning's
  // "on input line N" refers to. Parentheses inside messages come in pairs, so they balance out.
  const open: string[] = [];
  const tokenRe = /(?:LaTeX|Package [\w-]+) Warning: ([^\n]*?)(?: on input line (\d+))?\.?\n|\(([^\s()]*)|\)/g;
  for (const m of logText.matchAll(tokenRe)) {
    if (m[3] !== undefined) open.push(m[3]);
    else if (m[0] === ")") open.pop();
    else {
      const message = m[1].trim();
      const inFile = open.length ? projectFile(open[open.length - 1]) : MAIN_FILE;
      // A line number in a file outside the project (a package) isn't useful to show.
      add(m[2] && inFile ? located("warning", inFile, Number(m[2]), message) : { severity: "warning", line: null, message });
    }
  }
  return out;
}

/** Turns SyncTeX's input paths (absolute, or relative to the project) into project file paths. */
function projectRelative(dir: string, input: string): string | null {
  const root = dir.replace(/\\/g, "/").replace(/\/+$/, "") + "/";
  const p = input.replace(/\\/g, "/");
  if (p.toLowerCase().startsWith(root.toLowerCase())) return p.slice(root.length);
  return /^([A-Za-z]:)?\//.test(p) ? null : p.replace(/^(\.\/)+/, "");
}

/** Reads SyncTeX data with every project file's lines mapped to lines of the combined document. */
function readSync(id: string, flat: FlatDocument): SyncData | null {
  const dir = projectDir(id);
  return readSyncTeX(path.join(buildDir(id), "main.synctex.gz"), (input, line) => {
    const rel = projectRelative(dir, input);
    return rel ? flatLineOf(flat, rel, line) : null;
  });
}
