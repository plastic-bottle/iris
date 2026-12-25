// Checks Lean files against the configured Mathlib project.
//
// Primary path: a long-lived `lake serve` language server. Mathlib is imported once per open
// document and stays loaded, so re-checking an edited file only re-elaborates what changed
// (a few seconds instead of ~25s for a cold `lake env lean`). Fallback: one-shot `lake env lean --json`.
//
// Each open document is its own Lean process holding Mathlib (~3 GB). Checks of one document run in
// order; different documents run side by side, so a run never waits for another document's import.
// Documents nobody is using are closed (closeIdleLeanDocs) when another is opened or run.
import { spawn } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import type { LeanDiagnostic, LeanStatus } from "../../shared/types.ts";
import { LEAN_WORKSPACE, SCRATCH_DIR } from "../paths.ts";
import { isMathlibProject, leanProject } from "../settings.ts";
import { LspClient, TimeoutError } from "./lsp.ts";

const CHECK_TIMEOUT_MS = 6 * 60_000;
const IDLE_SHUTDOWN_MS = 20 * 60_000;

export interface CheckResult {
  diagnostics: LeanDiagnostic[];
  durationMs: number;
  /** Set when Lean could not finish (timeout, crash); diagnostics may be incomplete. */
  failure?: string;
}

export function lakeExecutable(): string {
  const exe = process.platform === "win32" ? "lake.exe" : "lake";
  const elan = path.join(os.homedir(), ".elan", "bin", exe);
  return fs.existsSync(elan) ? elan : exe;
}

export function leanStatus(): LeanStatus {
  const projectPath = leanProject();
  const base: LeanStatus = { available: false, projectPath, toolchain: null, mathlibRev: null, message: "" };
  if (!isMathlibProject(projectPath)) {
    return {
      ...base,
      message:
        projectPath === LEAN_WORKSPACE
          ? `No Lean project with Mathlib in ${LEAN_WORKSPACE}. Create one there (see the README), or choose another in Settings.`
          : `${projectPath} is not a built Lake project with Mathlib (expected lean-toolchain and .lake/packages/mathlib).`,
    };
  }
  let toolchain: string | null = null;
  let mathlibRev: string | null = null;
  try {
    toolchain = fs.readFileSync(path.join(projectPath, "lean-toolchain"), "utf8").trim();
  } catch {
    // optional
  }
  try {
    const manifest = JSON.parse(fs.readFileSync(path.join(projectPath, "lake-manifest.json"), "utf8"));
    const ml = manifest.packages?.find((p: any) => p.name === "mathlib");
    mathlibRev = ml ? `${ml.inputRev ?? ""} (${String(ml.rev).slice(0, 10)})`.trim() : null;
  } catch {
    // optional
  }
  return { available: true, projectPath, toolchain, mathlibRev, message: "Lean and Mathlib found." };
}

function toDiag(d: any): LeanDiagnostic {
  const sev = d.severity === 1 ? "error" : d.severity === 2 ? "warning" : "info";
  const range = d.fullRange ?? d.range;
  return {
    severity: sev,
    line: range.start.line + 1,
    col: range.start.character,
    endLine: range.end.line + 1,
    endCol: range.end.character,
    message: String(d.message ?? ""),
  };
}

function normUri(uri: string): string {
  try {
    const p = fileURLToPath(uri);
    return process.platform === "win32" ? p.toLowerCase() : p;
  } catch {
    return uri;
  }
}

class LeanServer {
  private client: LspClient;
  private ready: Promise<void>;
  private versions = new Map<string, number>();
  /** The URI each open document was opened with (the keys are normalized). */
  private uris = new Map<string, string>();
  private diagnostics = new Map<string, { version: number; items: any[] }>();
  /** Per document: its last check (the next waits for it) and how many are queued or running. */
  private queues = new Map<string, Promise<unknown>>();
  private pending = new Map<string, number>();
  /** Documents to close once their checks finish (they were busy when others were opened). */
  private closeWhenIdle = new Set<string>();
  private idleTimer: NodeJS.Timeout | null = null;
  readonly projectPath: string;

  constructor(projectPath: string) {
    this.projectPath = projectPath;
    this.client = new LspClient(lakeExecutable(), ["serve"], projectPath);
    this.client.onNotification = (method, params) => {
      if (method === "textDocument/publishDiagnostics") {
        this.diagnostics.set(normUri(params.uri), { version: params.version ?? -1, items: params.diagnostics ?? [] });
      }
    };
    this.ready = this.client
      .request(
        "initialize",
        {
          processId: process.pid,
          rootUri: pathToFileURL(projectPath).href,
          capabilities: { textDocument: { publishDiagnostics: { versionSupport: true } } },
          initializationOptions: { hasWidgets: false },
        },
        120_000,
      )
      .then(() => this.client.notify("initialized", {}));
  }

  get alive() {
    return this.client.alive;
  }

  check(file: string, code: string): Promise<CheckResult> {
    const key = normUri(pathToFileURL(file).href);
    this.closeWhenIdle.delete(key); // in use again
    this.pending.set(key, (this.pending.get(key) ?? 0) + 1);
    const run = (this.queues.get(key) ?? Promise.resolve()).then(() => this.checkNow(file, code));
    this.queues.set(
      key,
      run
        .catch(() => undefined)
        .finally(() => {
          const left = (this.pending.get(key) ?? 1) - 1;
          if (left > 0) this.pending.set(key, left);
          else {
            // Nothing queued after this one (a later check would have counted itself already).
            this.pending.delete(key);
            this.queues.delete(key);
            if (this.closeWhenIdle.delete(key)) this.closeKey(key);
          }
        }),
    );
    return run;
  }

  /**
   * Closes the open documents not in `keep` (normalized keys). One with a check queued or running
   * (say, still importing Mathlib) is closed when its checks finish, unless it's kept again by then.
   */
  closeIdle(keep: Set<string>) {
    for (const key of keep) this.closeWhenIdle.delete(key);
    for (const key of [...this.versions.keys(), ...this.pending.keys()]) {
      if (keep.has(key)) continue;
      if (this.pending.has(key)) this.closeWhenIdle.add(key);
      else this.closeKey(key);
    }
  }

  private async checkNow(file: string, code: string): Promise<CheckResult> {
    const started = Date.now();
    this.touch();
    await this.ready;
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, code);
    const uri = pathToFileURL(file).href;
    const key = normUri(uri);
    const prev = this.versions.get(key);
    const version = (prev ?? 0) + 1;
    this.versions.set(key, version);
    if (prev === undefined) {
      this.uris.set(key, uri);
      this.client.notify("textDocument/didOpen", { textDocument: { uri, languageId: "lean4", version, text: code } });
    } else {
      this.client.notify("textDocument/didChange", { textDocument: { uri, version }, contentChanges: [{ text: code }] });
    }
    await this.client.request("textDocument/waitForDiagnostics", { uri, version }, CHECK_TIMEOUT_MS);
    // The final publishDiagnostics notification can trail the response slightly.
    await new Promise((r) => setTimeout(r, 30));
    const got = this.diagnostics.get(key);
    const items = got && (got.version === version || got.version === -1) ? got.items : [];
    this.touch();
    return { diagnostics: items.map(toDiag), durationMs: Date.now() - started };
  }

  hasDoc(file: string): boolean {
    return this.versions.has(normUri(pathToFileURL(file).href));
  }

  close(file: string) {
    this.closeKey(normUri(pathToFileURL(file).href));
  }

  private closeKey(key: string) {
    if (!this.versions.has(key)) return;
    this.client.notify("textDocument/didClose", { textDocument: { uri: this.uris.get(key) } });
    this.versions.delete(key);
    this.uris.delete(key);
    this.diagnostics.delete(key);
  }

  private touch() {
    if (this.idleTimer) clearTimeout(this.idleTimer);
    this.idleTimer = setTimeout(() => shutdownLean(), IDLE_SHUTDOWN_MS);
    this.idleTimer.unref();
  }

  dispose() {
    if (this.idleTimer) clearTimeout(this.idleTimer);
    this.client.dispose();
  }
}

let server: LeanServer | null = null;

function getServer(projectPath: string): LeanServer {
  if (server && (!server.alive || server.projectPath !== projectPath)) {
    server.dispose();
    server = null;
  }
  if (!server) server = new LeanServer(projectPath);
  return server;
}

export function shutdownLean() {
  server?.dispose();
  server = null;
}

/** Starts the language server and imports Mathlib in the background so the first real check is fast. */
export function prewarmLean(docName: string) {
  const status = leanStatus();
  if (!status.available) return;
  if (server?.alive && server.projectPath === status.projectPath && server.hasDoc(scratchFile(docName))) return;
  void checkLean("import Mathlib\n", docName).catch(() => undefined);
}

export function scratchFile(docName: string): string {
  return path.join(SCRATCH_DIR, `${docName.replace(/[^A-Za-z0-9_-]/g, "_")}.lean`);
}

/** Type-checks `code` as a standalone Lean file. `docName` identifies a reusable open document. */
export async function checkLean(code: string, docName: string): Promise<CheckResult> {
  const status = leanStatus();
  if (!status.available) throw new Error(status.message);
  const file = scratchFile(docName);
  const srv = getServer(status.projectPath!);
  try {
    return await srv.check(file, code);
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    if (err instanceof TimeoutError) {
      // A runaway elaboration: restart the server so later checks are not stuck behind it.
      shutdownLean();
      return { diagnostics: [], durationMs: CHECK_TIMEOUT_MS, failure: `Lean did not finish: ${message}` };
    }
    // Server crashed or failed to start: fall back to the command-line compiler once.
    shutdownLean();
    const cli = await checkLeanCli(code, file, status.projectPath!);
    return cli.failure ? { ...cli, failure: `${message}; CLI fallback: ${cli.failure}` } : cli;
  }
}

export function closeLeanDoc(docName: string) {
  server?.close(scratchFile(docName));
}

/**
 * Closes the open documents other than `keep`, which ends their Lean processes and frees the memory
 * their copy of Mathlib holds (~3 GB each). A document with a check under way is closed after it.
 */
export function closeIdleLeanDocs(keep: string[]) {
  server?.closeIdle(new Set(keep.map((d) => normUri(pathToFileURL(scratchFile(d)).href))));
}

export async function checkLeanCli(code: string, file: string, projectPath: string): Promise<CheckResult> {
  const started = Date.now();
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, code);
  return new Promise((resolve) => {
    const child = spawn(lakeExecutable(), ["env", "lean", "--json", file], { cwd: projectPath, windowsHide: true });
    let out = "";
    let err = "";
    child.stdout.on("data", (d) => (out += d));
    child.stderr.on("data", (d) => (err += d));
    const timer = setTimeout(() => child.kill(), CHECK_TIMEOUT_MS);
    child.on("error", (e) => {
      clearTimeout(timer);
      resolve({ diagnostics: [], durationMs: Date.now() - started, failure: e.message });
    });
    child.on("close", () => {
      clearTimeout(timer);
      const diagnostics: LeanDiagnostic[] = [];
      for (const line of out.split(/\r?\n/)) {
        if (!line.startsWith("{")) continue;
        try {
          const j = JSON.parse(line);
          diagnostics.push({
            severity: j.severity === "error" ? "error" : j.severity === "warning" ? "warning" : "info",
            line: j.pos.line,
            col: j.pos.column,
            endLine: j.endPos?.line ?? j.pos.line,
            endCol: j.endPos?.column ?? j.pos.column,
            message: String(j.data ?? ""),
          });
        } catch {
          // not a diagnostic line
        }
      }
      const failure = diagnostics.length === 0 && err.trim() ? err.trim().slice(-2000) : undefined;
      resolve({ diagnostics, durationMs: Date.now() - started, failure });
    });
  });
}
