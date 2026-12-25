import type {
  CompileResult,
  FixAnswer,
  FormalizationResult,
  ImageLatex,
  JobInfo,
  LeanStatus,
  ProjectFile,
  ProjectInfo,
  PublicSettings,
  ReviewResult,
  RunKind,
  RunResult,
  ScopeRequest,
  Settings,
  SyncData,
} from "../../shared/types.ts";

export interface AppStatus {
  lean: LeanStatus;
  latex: { available: boolean; path: string };
  settings: PublicSettings;
  models: Array<{ id: string; label: string }>;
}

async function req<T>(method: string, url: string, body?: unknown): Promise<T> {
  const init: RequestInit = { method };
  if (body !== undefined) {
    if (typeof body === "string") {
      init.body = body;
      init.headers = { "Content-Type": "text/plain; charset=utf-8" };
    } else {
      init.body = JSON.stringify(body);
      init.headers = { "Content-Type": "application/json" };
    }
  }
  return parse<T>(await fetch(url, init));
}

async function parse<T>(res: Response): Promise<T> {
  if (!res.ok) {
    let message = `${res.status} ${res.statusText}`;
    try {
      const j = await res.json();
      if (j?.error) message = j.error;
    } catch {
      // not JSON
    }
    throw new Error(message);
  }
  const type = res.headers.get("content-type") ?? "";
  return (type.includes("application/json") ? res.json() : res.text()) as Promise<T>;
}

const p = (id: string) => `/api/projects/${encodeURIComponent(id)}`;
const f = (id: string, path: string) => `${p(id)}/files/${path.split("/").map(encodeURIComponent).join("/")}`;

export const api = {
  status: () => req<AppStatus>("GET", "/api/status"),
  saveSettings: (patch: Partial<Settings>) => req<PublicSettings>("PUT", "/api/settings", patch),
  testLean: () => req<{ ok: boolean; message: string; durationMs?: number }>("POST", "/api/lean/test"),

  projects: () => req<ProjectInfo[]>("GET", "/api/projects"),
  createProject: (name: string, source?: string) => req<ProjectInfo>("POST", "/api/projects", { name, source }),
  renameProject: (id: string, name: string) => req<ProjectInfo>("PATCH", p(id), { name }),
  deleteProject: (id: string) => req<{ ok: boolean }>("DELETE", p(id)),

  files: (id: string) => req<ProjectFile[]>("GET", `${p(id)}/files`),
  /** The author's conventions for a project, which every AI run follows. */
  conventions: (id: string) => req<string[]>("GET", `${p(id)}/conventions`),
  setConventions: (id: string, conventions: string[]) => req<string[]>("PUT", `${p(id)}/conventions`, { conventions }),
  /** The project's folder on disk, and the system's path separator. */
  location: (id: string) => req<{ dir: string; sep: string }>("GET", `${p(id)}/location`),
  fileUrl: (id: string, path: string, version?: number) => f(id, path) + (version ? `?v=${Math.round(version)}` : ""),
  fileText: async (id: string, path: string) => {
    const res = await fetch(f(id, path), { cache: "no-store" });
    if (!res.ok) await parse(res);
    return res.text();
  },
  writeFile: async (id: string, path: string, data: Blob | string) =>
    parse<ProjectFile>(await fetch(f(id, path), { method: "PUT", body: data, headers: { "Content-Type": "application/octet-stream" } })),
  renameFile: (id: string, from: string, to: string) => req<ProjectFile>("PATCH", f(id, from), { to }),
  deleteFile: (id: string, path: string) => req<{ ok: boolean }>("DELETE", f(id, path)),

  source: (id: string) => req<string>("GET", `${p(id)}/source`),
  saveSource: (id: string, source: string) => req<ProjectInfo>("PUT", `${p(id)}/source`, source),
  compile: (id: string, source: string) => req<CompileResult>("POST", `${p(id)}/compile`, { source }),
  lastCompile: (id: string) => req<CompileResult | null>("GET", `${p(id)}/compile`),
  pdfUrl: (id: string, version: number) => `${p(id)}/pdf?v=${version}`,
  synctex: (id: string) => req<SyncData>("GET", `${p(id)}/synctex`),

  formalization: (id: string) => req<FormalizationResult | null>("GET", `${p(id)}/formalization`),
  leanDownloadUrl: (id: string) => `${p(id)}/formalization.lean`,
  /** Formalizes the document, or only the part `scope` names. */
  formalize: (id: string, source: string, scope?: ScopeRequest) => req<JobInfo>("POST", `${p(id)}/formalize`, { source, scope }),
  lastReview: (id: string) => req<ReviewResult | null>("GET", `${p(id)}/review`),
  /** Has the AI read the document, or only the part `scope` names, and comment on problems, without Lean. */
  review: (id: string, source: string, scope?: ScopeRequest) => req<JobInfo>("POST", `${p(id)}/review`, { source, scope }),
  /** Ignores an issue of the last formalization or review (`resultId`), or stops ignoring it. */
  /** Deletes ignored issues of the last formalization or review (`resultId`) for good. */
  deleteIgnoredIssues: (id: string, kind: RunKind, resultId: string, ids: string[]) => req<RunResult>("DELETE", `${p(id)}/issues`, { kind, resultId, ids }),
  setIssueIgnored: (id: string, kind: RunKind, resultId: string, issueId: string, ignored: boolean) =>
    req<RunResult>("PATCH", `${p(id)}/issues/${encodeURIComponent(issueId)}`, { kind, resultId, ignored }),
  /** Has the AI write LaTeX for an image (base64-encoded), given the document's preamble; aborting `signal` stops it. */
  latexFromImage: async (id: string, image: { mediaType: string; data: string }, note: string, preamble: string, signal: AbortSignal) =>
    parse<ImageLatex>(
      await fetch(`${p(id)}/latex-from-image`, {
        method: "POST",
        body: JSON.stringify({ image, note, preamble }),
        headers: { "Content-Type": "application/json" },
        signal,
      }),
    ),
  /** Asks the AI how to fix problem `index` of the compile made at `compiledAt`; aborting `signal` stops it. */
  askFix: async (id: string, compiledAt: number, index: number, note: string, signal: AbortSignal) =>
    parse<FixAnswer>(
      await fetch(`${p(id)}/ask-fix`, {
        method: "POST",
        body: JSON.stringify({ compiledAt, index, note }),
        headers: { "Content-Type": "application/json" },
        signal,
      }),
    ),
  activeJob: (id: string) => req<JobInfo | null>("GET", `${p(id)}/job`),
  cancelJob: (jobId: string) => req<{ ok: boolean }>("POST", `/api/jobs/${jobId}/cancel`),
  jobEventsUrl: (jobId: string) => `/api/jobs/${jobId}/events`,
};
