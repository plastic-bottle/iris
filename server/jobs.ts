import crypto from "node:crypto";
import { flatLineOf } from "../shared/flatten.ts";
import type { FormalScope, JobEvent, JobInfo, JobState, RunKind, RunResult, ScopeRequest } from "../shared/types.ts";
import { formalize, leanDocFor, review, RunStopped, type RunHooks } from "./ai/formalizer.ts";
import { closeIdleLeanDocs, leanStatus, prewarmLean } from "./lean/checker.ts";
import { buildMathlibIndex } from "./lean/mathlib.ts";
import { BadRequestError, flattenProject, readConventions, readFormalization, readReview, writeFormalization, writeReview } from "./projects.ts";
import { getSettings } from "./settings.ts";

type Listener = (e: JobEvent) => void;

class Job {
  readonly id = crypto.randomBytes(6).toString("hex");
  readonly startedAt = Date.now();
  state: JobState = "running";
  readonly events: JobEvent[] = [];
  readonly listeners = new Set<Listener>();
  readonly abort = new AbortController();

  constructor(
    readonly projectId: string,
    readonly kind: RunKind,
  ) {}

  emit(e: JobEvent) {
    this.events.push(e);
    for (const l of this.listeners) l(e);
  }

  info(): JobInfo {
    return { id: this.id, projectId: this.projectId, kind: this.kind, state: this.state, startedAt: this.startedAt };
  }
}

const jobs = new Map<string, Job>();
const activeByProject = new Map<string, Job>();

export function getJob(id: string): Job | undefined {
  return jobs.get(id);
}

export function activeJob(projectId: string): JobInfo | null {
  return activeByProject.get(projectId)?.info() ?? null;
}

/** The Lean documents of the formalizations running now (reviews don't use Lean). */
export function leanDocsInUse(): string[] {
  return [...activeByProject.values()].filter((j) => j.kind !== "review").map((j) => leanDocFor(j.projectId));
}

export function cancelJob(id: string): boolean {
  const job = jobs.get(id);
  if (!job || job.state !== "running") return false;
  job.abort.abort();
  job.emit({ type: "status", at: Date.now(), message: "Cancelling…" });
  return true;
}

/**
 * Starts formalizing the project's document, or reviewing it without Lean, or only the part
 * `scopeRequest` names. A project runs one job at a time.
 */
export function startRun(projectId: string, kind: RunKind, scopeRequest: ScopeRequest | null = null): JobInfo {
  const existing = activeByProject.get(projectId);
  if (existing) return existing.info();

  // The whole document, with the files main.tex \inputs expanded in place.
  const flat = flattenProject(projectId);
  const source = flat.text;
  let scope: FormalScope | null = null;
  if (scopeRequest) {
    const a = flatLineOf(flat, scopeRequest.from.file, scopeRequest.from.line);
    const b = flatLineOf(flat, scopeRequest.to.file, scopeRequest.to.line);
    if (a === null || b === null) throw new BadRequestError("The selected part is no longer in the document; select it again.");
    scope = { start: Math.min(a, b), end: Math.max(a, b), label: scopeRequest.label.trim().slice(0, 120) || "Selected part" };
  }
  const job = new Job(projectId, kind);
  jobs.set(job.id, job);
  activeByProject.set(projectId, job);

  const finish = (state: JobState, event: JobEvent, result?: RunResult | null) => {
    if (result?.kind === "review") writeReview(projectId, result);
    else if (result) writeFormalization(projectId, result);
    job.state = state;
    job.emit(event);
    activeByProject.delete(projectId);
    // Keep finished jobs around briefly so a reconnecting client can read the outcome.
    setTimeout(() => jobs.delete(job.id), 10 * 60_000).unref();
  };

  const what = kind === "review" ? "review" : "formalization";
  job.emit({ type: "status", at: Date.now(), message: scope ? `Starting ${what} of ${scope.label}…` : `Starting ${what}…` });
  const hooks: RunHooks = {
    status: (message) => job.emit({ type: "status", at: Date.now(), message }),
    note: (text) => job.emit({ type: "note", at: Date.now(), text }),
    leanCheck: (info) => job.emit({ type: "lean", at: Date.now(), ...info }),
    stats: (stats) => job.emit({ type: "stats", at: Date.now(), stats }),
  };
  const common = { jobId: job.id, projectId, source, includedFiles: flat.files, scope, conventions: readConventions(projectId), signal: job.abort.signal, hooks };
  let run: Promise<RunResult>;
  if (kind === "review") {
    // A review of part of the document keeps the last review's comments on other parts.
    run = review({ ...common, previous: readReview(projectId) });
  } else {
    // A run on part of the document always builds on the previous formalization, so the work adds up.
    const prev = getSettings().reusePrevious || scope ? readFormalization(projectId) : null;
    const previous = prev && prev.leanCode.trim() ? { texSnapshot: prev.texSnapshot, leanCode: prev.leanCode, issues: prev.issues } : null;
    const lean = leanStatus();
    if (lean.available) {
      // Free the Lean processes of documents nobody is running (this run is among the active ones),
      // then import Mathlib while the model drafts; usually done before the first check is needed.
      closeIdleLeanDocs(leanDocsInUse());
      prewarmLean(leanDocFor(projectId));
      void buildMathlibIndex(lean.projectPath!);
    }
    run = formalize({ ...common, previous });
  }
  run
    .then((result) => finish("done", { type: "done", at: Date.now(), result }, result))
    .catch((err) => {
      if (err instanceof RunStopped) {
        if (err.cancelled) finish("cancelled", { type: "cancelled", at: Date.now(), result: err.partial ?? undefined }, err.partial);
        else finish("failed", { type: "failed", at: Date.now(), message: err.message, result: err.partial ?? undefined }, err.partial);
      } else {
        finish("failed", { type: "failed", at: Date.now(), message: err instanceof Error ? err.message : String(err) });
      }
    });

  return job.info();
}

/** Replays a job's events so far, then streams new ones until the job ends. Returns an unsubscribe function. */
export function subscribe(job: Job, listener: Listener): () => void {
  for (const e of job.events) listener(e);
  if (job.state !== "running") return () => {};
  job.listeners.add(listener);
  return () => job.listeners.delete(listener);
}
