import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { lineAt, rectsForLines, type PdfRect } from "../../shared/synctex-query.ts";
import type {
  CompileDiagnostic,
  CompileResult,
  FileKind,
  FixAnswer,
  FormalSegment,
  FormalizationResult,
  JobEvent,
  JobInfo,
  ProjectFile,
  ProjectInfo,
  ReviewResult,
  RunKind,
  RunResult,
  ScopeRequest,
  SyncData,
} from "../../shared/types.ts";
import { api, type AppStatus } from "./api.ts";
import { CompileLog } from "./components/CompileLog.tsx";
import { ConventionsDialog } from "./components/ConventionsDialog.tsx";
import { FilePanel, formatSize } from "./components/FilePanel.tsx";
import { FormalPanel, type IssueView } from "./components/FormalPanel.tsx";
import { ImageLatexDialog, type InsertTarget } from "./components/ImageLatexDialog.tsx";
import { lineLabel, SEVERITY_LABEL, STATUS_LABEL } from "./components/labels.ts";
import { LatexEditor, MAIN_FILE, type LatexEditorHandle } from "./components/LatexEditor.tsx";
import { flatLineOf, flattenDocument, primaryRange, sourceOf, sourceRanges, type FlatDocument } from "../../shared/flatten.ts";
import { beginDocumentLine, loadedPackages, preambleOf } from "../../shared/preamble.ts";
import { parseBib } from "./lib/bib.ts";
import type { PreparedImage } from "./lib/image.ts";
import { fileLines, lastReviewedPart, sectionChoices } from "./lib/scopes.ts";
import { LeanView, type LeanViewHandle } from "./components/LeanView.tsx";
import { PdfViewer, type PdfHighlight } from "./components/PdfViewer.tsx";
import { RichText } from "./components/RichText.tsx";
import { SettingsDialog } from "./components/SettingsDialog.tsx";
import { TopBar, type ScopeChoice, type ScopeOptions } from "./components/TopBar.tsx";
import { highlightLeanHtml } from "./lib/lean.ts";
import { buildLineMap } from "../../shared/linemap.ts";
import type { LineMarker } from "./lib/markers.ts";

type Tab = "pdf" | "lean" | "log";
type Popover = { kind: "issue" | "segment"; id: string; pos: { x: number; y: number } };

const LS = {
  get: (k: string) => {
    try {
      return localStorage.getItem(`lls.${k}`);
    } catch {
      return null;
    }
  },
  set: (k: string, v: string) => {
    try {
      localStorage.setItem(`lls.${k}`, v);
    } catch {
      // storage unavailable
    }
  },
};

export function App() {
  const [status, setStatus] = useState<AppStatus | null>(null);
  const [projects, setProjects] = useState<ProjectInfo[]>([]);
  const [projectId, setProjectId] = useState<string | null>(null);
  const [initialText, setInitialText] = useState<string | null>(null);
  const [text, setText] = useState(""); // debounced copy of the editor text
  const [saveState, setSaveState] = useState<"saved" | "saving" | "dirty" | "error">("saved");
  const [compile, setCompile] = useState<CompileResult | null>(null);
  const [compiling, setCompiling] = useState(false);
  const [sync, setSync] = useState<SyncData | null>(null);
  const [result, setResult] = useState<FormalizationResult | null>(null);
  /** The last quick review (the AI's comments without Lean), kept apart from the formalization. */
  const [review, setReview] = useState<ReviewResult | null>(null);
  /** Whose issues the panel, the editor and the PDF show. */
  const [view, setView] = useState<RunKind>("formalize");
  const [job, setJob] = useState<{ info: JobInfo; events: JobEvent[] } | null>(null);
  const [jobError, setJobError] = useState<{ kind: RunKind; message: string } | null>(null);
  const [tab, setTab] = useState<Tab>("pdf");
  const [showLinks, setShowLinks] = useState(LS.get("links") !== "0");
  /** Show the AI's issues in the editor and the PDF. When off, only the issue selected in the panel is shown. */
  const [showIssues, setShowIssues] = useState(LS.get("issues") !== "0");
  const [selectedIssue, setSelectedIssue] = useState<string | null>(null);
  const [panelOpen, setPanelOpen] = useState(true);
  const [popover, setPopover] = useState<Popover | null>(null);
  const [scrollTarget, setScrollTarget] = useState<{ rects: PdfRect[]; nonce: number } | null>(null);
  const [settings, setSettings] = useState<{ open: boolean; notice?: string | null }>({ open: false });
  const [split, setSplit] = useState(() => Number(LS.get("split")) || 50);
  const [panelHeight, setPanelHeight] = useState(() => Number(LS.get("panelHeight")) || 260);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [files, setFiles] = useState<ProjectFile[]>([]);
  const [activeFile, setActiveFile] = useState(MAIN_FILE);
  const [showFiles, setShowFiles] = useState(LS.get("files") !== "0");
  /** Debounced copies of the project's other .tex and .bib files (for the combined document, citations and completion). */
  const [fileTexts, setFileTexts] = useState<Record<string, string>>({});
  /** The open project's conventions, which every AI run follows; and whether their dialog is open. */
  const [conventions, setConventions] = useState<string[]>([]);
  const [conventionsOpen, setConventionsOpen] = useState(false);
  /** Tools ▸ LaTeX from screenshot: open (it stays mounted once used, keeping its result), where it inserts, and whether it's working. */
  const [imageTool, setImageTool] = useState<{ open: boolean; used: boolean }>({ open: false, used: false });
  const [imageTarget, setImageTarget] = useState<InsertTarget | null>(null);
  const [imageBusy, setImageBusy] = useState(false);
  /** Its instructions for the AI as edited here (saved with the settings), or null for the saved ones. */
  const [imageNote, setImageNote] = useState<string | null>(null);
  const imageNoteSave = useRef<{ timer?: number; pending?: string }>({});
  /** The open project's folder on disk, for copying full paths. */
  const [projectFolder, setProjectFolder] = useState<{ dir: string; sep: string } | null>(null);

  const editor = useRef<LatexEditorHandle>(null);
  const leanView = useRef<LeanViewHandle>(null);
  const timers = useRef<{ save?: number; compile?: number; text?: number; files?: number; texts?: number }>({});
  const eventSource = useRef<EventSource | null>(null);
  const projectRef = useRef<string | null>(null);
  projectRef.current = projectId;
  const filesRef = useRef(files);
  filesRef.current = files;
  /** Files other than main.tex with edits not yet saved, and the project the editor holds. */
  const dirtyFiles = useRef(new Set<string>());
  const loadedProject = useRef<string | null>(null);
  const autoCompile = status?.settings.autoCompile ?? true;

  const current = projects.find((p) => p.id === projectId) ?? null;
  const running = job?.info.state === "running";
  /** Review comments' suggested fixes are hidden when the author turned them off (Settings). */
  const showSuggestions = view !== "review" || status?.settings.reviewSuggestions !== false;

  // ------------------------------------------------------------------ loading
  const refreshStatus = useCallback(() => api.status().then(setStatus).catch(() => undefined), []);

  useEffect(() => {
    refreshStatus();
    api
      .projects()
      .then((list) => {
        setProjects(list);
        const remembered = LS.get("project");
        setProjectId(list.find((p) => p.id === remembered)?.id ?? list[0]?.id ?? null);
      })
      .catch((err) => setLoadError(String(err.message ?? err)));
  }, [refreshStatus]);

  /** Saves edited files other than main.tex. */
  const flushFiles = useCallback(async () => {
    const id = projectRef.current;
    window.clearTimeout(timers.current.files);
    if (!id || !editor.current) return;
    for (const path of [...dirtyFiles.current]) {
      const text = editor.current.textOf(path);
      dirtyFiles.current.delete(path);
      if (text === null) continue;
      try {
        await api.writeFile(id, path, text);
      } catch (err) {
        dirtyFiles.current.add(path);
        throw err;
      }
    }
  }, []);

  const doCompile = useCallback(async () => {
    const id = projectRef.current;
    if (!id || !editor.current) return;
    window.clearTimeout(timers.current.compile);
    window.clearTimeout(timers.current.save);
    const source = editor.current.getText();
    setCompiling(true);
    setSaveState("saving");
    try {
      await flushFiles();
      const res = await api.compile(id, source);
      if (projectRef.current !== id) return;
      setSaveState(editor.current.getText() === source && dirtyFiles.current.size === 0 ? "saved" : "dirty");
      setCompile(res);
      if (res.pdfAvailable) setSync(await api.synctex(id));
    } catch {
      setSaveState("error");
    } finally {
      if (projectRef.current === id) setCompiling(false);
    }
  }, [flushFiles]);

  const refreshFiles = useCallback(async () => {
    const id = projectRef.current;
    if (!id) return;
    const list = await api.files(id);
    if (projectRef.current === id) setFiles(list);
  }, []);

  const subscribeJob = useCallback((info: JobInfo) => {
    eventSource.current?.close();
    setJob({ info, events: [] });
    setJobError(null);
    setView(info.kind);
    const es = new EventSource(api.jobEventsUrl(info.id));
    eventSource.current = es;
    es.onmessage = (msg) => {
      const e = JSON.parse(msg.data) as JobEvent;
      setJob((j) => (j && j.info.id === info.id ? { ...j, events: [...j.events, e] } : j));
      if (e.type === "done" || e.type === "failed" || e.type === "cancelled") {
        es.close();
        const state = e.type === "done" ? "done" : e.type === "failed" ? "failed" : "cancelled";
        setJob((j) => (j && j.info.id === info.id ? { ...j, info: { ...j.info, state } } : j));
        if (e.result?.kind === "review") setReview(e.result);
        else if (e.result) setResult(e.result);
        // New results are shown highlighted, even if the last ones were hidden.
        if (e.result) setShowIssues(true);
        if (e.type === "failed") setJobError({ kind: info.kind, message: e.message });
        if (e.type === "cancelled") setJobError({ kind: info.kind, message: "Cancelled." });
        if (e.type === "done") setSelectedIssue(null);
      }
    };
    es.onerror = () => {
      // The server may have restarted; stop retrying and recover the final state.
      if (es.readyState === EventSource.CLOSED || es.readyState === EventSource.CONNECTING) {
        es.close();
        const pid = info.projectId;
        window.setTimeout(async () => {
          const active = await api.activeJob(pid).catch(() => null);
          if (active && active.id === info.id) subscribeJob(active);
          else {
            setJob((j) => (j && j.info.id === info.id && j.info.state === "running" ? { ...j, info: { ...j.info, state: "failed" } } : j));
            if (info.kind === "review") {
              const r = await api.lastReview(pid).catch(() => null);
              if (r && projectRef.current === pid) setReview(r);
            } else {
              const r = await api.formalization(pid).catch(() => null);
              if (r && projectRef.current === pid) setResult(r);
            }
          }
        }, 1500);
      }
    };
  }, []);

  useEffect(() => {
    if (!projectId) return;
    LS.set("project", projectId);
    let cancelled = false;
    // Save edits still pending in the project being left (the editor still holds it).
    const prev = loadedProject.current;
    if (prev && prev !== projectId && editor.current) {
      for (const path of dirtyFiles.current) {
        const text = editor.current.textOf(path);
        if (text !== null) void api.writeFile(prev, path, text).catch(() => undefined);
      }
      void api.saveSource(prev, editor.current.getText()).catch(() => undefined);
    }
    for (const k of ["save", "compile", "text", "files", "texts"] as const) window.clearTimeout(timers.current[k]);
    dirtyFiles.current.clear();
    loadedProject.current = null;
    setFiles([]);
    setFileTexts({});
    setActiveFile(MAIN_FILE);
    eventSource.current?.close();
    setJob(null);
    setJobError(null);
    setResult(null);
    setReview(null);
    setCompile(null);
    setSync(null);
    setSelectedIssue(null);
    setPopover(null);
    setInitialText(null);
    setProjectFolder(null);
    setConventions([]);
    void api
      .conventions(projectId)
      .then((c) => !cancelled && setConventions(c))
      .catch(() => undefined);
    void api
      .location(projectId)
      .then((l) => !cancelled && setProjectFolder(l))
      .catch(() => undefined);
    (async () => {
      const [source, formal, rev, active, list] = await Promise.all([
        api.source(projectId),
        api.formalization(projectId),
        api.lastReview(projectId).catch(() => null),
        api.activeJob(projectId),
        // An older server has no file list; the project still opens.
        api.files(projectId).catch(() => [] as ProjectFile[]),
      ]);
      // The other .tex files (the document may \input them) and bibliographies.
      const sources = list.filter((f) => (f.kind === "tex" || f.kind === "bib") && f.path !== MAIN_FILE);
      const texts = await Promise.all(sources.map((f) => api.fileText(projectId, f.path).catch(() => "")));
      if (cancelled) return;
      loadedProject.current = projectId;
      setFileTexts(Object.fromEntries(sources.map((f, i) => [f.path, texts[i]])));
      setInitialText(source);
      setText(source);
      setResult(formal);
      setReview(rev);
      // Show whichever ran last.
      setView(rev && (!formal || rev.createdAt > formal.createdAt) ? "review" : "formalize");
      setFiles(list);
      setSaveState("saved");
      if (active) subscribeJob(active);
    })().catch((err) => setLoadError(String(err.message ?? err)));
    return () => {
      cancelled = true;
    };
  }, [projectId, subscribeJob]);

  // Compile once the editor for a newly loaded project has mounted.
  useEffect(() => {
    if (initialText !== null) void doCompile();
  }, [initialText, doCompile]);

  useEffect(() => () => eventSource.current?.close(), []);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") setPopover(null);
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, []);

  // ------------------------------------------------------------------ editing
  const onEditorChange = useCallback(
    (path: string, value: string) => {
      setSaveState("dirty");
      const t = timers.current;
      if (path !== MAIN_FILE) {
        dirtyFiles.current.add(path);
        window.clearTimeout(t.texts);
        // Re-read every open file, so quick edits to two files don't drop one.
        t.texts = window.setTimeout(
          () =>
            setFileTexts((prev) => {
              const next = { ...prev, [path]: value };
              for (const p of Object.keys(next)) next[p] = editor.current?.textOf(p) ?? next[p];
              return next;
            }),
          250,
        );
        window.clearTimeout(t.files);
        window.clearTimeout(t.compile);
        if (autoCompile) {
          t.compile = window.setTimeout(() => doCompile(), 1400);
        } else {
          t.files = window.setTimeout(async () => {
            setSaveState("saving");
            try {
              await flushFiles();
              setSaveState(dirtyFiles.current.size === 0 ? "saved" : "dirty");
            } catch {
              setSaveState("error");
            }
          }, 800);
        }
        return;
      }
      window.clearTimeout(t.text);
      t.text = window.setTimeout(() => setText(value), 250);
      window.clearTimeout(t.save);
      window.clearTimeout(t.compile);
      if (autoCompile) {
        t.compile = window.setTimeout(() => doCompile(), 1400);
      } else {
        t.save = window.setTimeout(async () => {
          const id = projectRef.current;
          if (!id || !editor.current) return;
          const src = editor.current.getText();
          setSaveState("saving");
          try {
            await api.saveSource(id, src);
            setSaveState(editor.current.getText() === src ? "saved" : "dirty");
          } catch {
            setSaveState("error");
          }
        }, 800);
      }
    },
    [autoCompile, doCompile, flushFiles],
  );

  const bibEntries = useMemo(
    () => Object.entries(fileTexts).flatMap(([path, t]) => (path.toLowerCase().endsWith(".bib") ? parseBib(t, path) : [])),
    [fileTexts],
  );

  // ------------------------------------------------------------------ the combined document
  // main.tex with the files it \inputs expanded in place. Formalization results, compile results and
  // the PDF links all number lines in it; `flat` maps them back to files.
  const texFiles = useMemo(() => new Set(files.filter((f) => f.kind === "tex").map((f) => f.path)), [files]);
  const flat = useMemo(
    () => flattenDocument((p) => (p === MAIN_FILE ? text : texFiles.has(p) ? (fileTexts[p] ?? null) : null)),
    [text, fileTexts, texFiles],
  );
  const flatRef = useRef(flat);
  flatRef.current = flat;
  /** Current text of every .tex file, for completing labels and macros across files. */
  const texTexts = useMemo(() => {
    const out: Record<string, string> = { [MAIN_FILE]: text };
    for (const [p, t] of Object.entries(fileTexts)) if (texFiles.has(p)) out[p] = t;
    return out;
  }, [text, fileTexts, texFiles]);

  // ------------------------------------------------------------------ line mapping
  // F = the formalization's snapshot, C = the compiled document, E = the document as now edited,
  // S = the snapshot of the shown results (the formalization's, or the review's).
  const editorText = flat.text;
  const shown = view === "review" ? review : result;
  const mapFE = useMemo(() => buildLineMap(result?.texSnapshot, editorText), [result, editorText]);
  const mapFC = useMemo(() => buildLineMap(result?.texSnapshot, compile?.source), [result, compile]);
  const mapCE = useMemo(() => buildLineMap(compile?.source, editorText), [compile, editorText]);
  const mapEC = useMemo(() => buildLineMap(editorText, compile?.source), [compile, editorText]);
  const mapRE = useMemo(() => (view === "review" ? buildLineMap(review?.texSnapshot, editorText) : null), [view, review, editorText]);
  const mapRC = useMemo(() => (view === "review" ? buildLineMap(review?.texSnapshot, compile?.source) : null), [view, review, compile]);
  const mapSE = mapRE ?? mapFE;
  const mapSC = mapRC ?? mapFC;
  const stale = !!shown && !!editorText && shown.texSnapshot !== editorText;

  /** "lines 4–6", or "intro.tex, line 3" in another file, for a range of the document as now edited. */
  const describeCurrent = useCallback(
    (start: number, end: number) => {
      const r = primaryRange(flat, start, end);
      if (!r) return lineLabel(start, end);
      return r.file === MAIN_FILE ? lineLabel(r.start, r.end) : `${r.file.split("/").pop()}, ${lineLabel(r.start, r.end)}`;
    },
    [flat],
  );
  /** The same for a range of the formalization's snapshot. */
  const describeTex = useCallback(
    (start: number, end: number) => {
      if (!start) return lineLabel(start, end);
      const r = mapFE.mapRange(start, end);
      return describeCurrent(r.start, r.end);
    },
    [mapFE, describeCurrent],
  );

  /** The same for a range of the shown results' snapshot. */
  const describeShown = useCallback(
    (start: number, end: number) => {
      if (!start) return lineLabel(start, end);
      const r = mapSE.mapRange(start, end);
      return describeCurrent(r.start, r.end);
    },
    [mapSE, describeCurrent],
  );

  // Issues about text deleted since are left out: there is nothing left for them to be about.
  const issues: IssueView[] = useMemo(
    () =>
      (shown?.issues ?? []).flatMap((i) => {
        const cur = i.texStart > 0 ? mapSE.mapRange(i.texStart, i.texEnd) : null;
        return cur?.deleted ? [] : [{ ...i, cur, where: cur ? describeCurrent(cur.start, cur.end) : "general" }];
      }),
    [shown, mapSE, describeCurrent],
  );
  const shownIssueIds = useMemo(() => new Set(issues.map((i) => i.id)), [issues]);

  /** Issue and LaTeX-problem markers for each file. */
  const editorMarkers = useMemo(() => {
    const out: Record<string, LineMarker[]> = {};
    const add = (file: string, m: LineMarker) => (out[file] ??= []).push(m);
    for (const i of issues) {
      if (!i.cur || ((!showIssues || i.ignored) && i.id !== selectedIssue)) continue;
      for (const r of sourceRanges(flat, i.cur.start, i.cur.end)) {
        add(r.file, {
          id: i.id,
          fromLine: r.start,
          toLine: r.end,
          kind: i.severity,
          quote: i.cur.changed ? undefined : i.quote,
          title: `${SEVERITY_LABEL[i.severity]}: ${i.title}`,
          body: i.explanation,
          selected: i.id === selectedIssue,
          priority: i.severity === "error" ? 6 : i.severity === "gap" ? 5 : 4,
        });
      }
    }
    for (const d of compile?.diagnostics ?? []) {
      if (!d.flatLine) continue;
      const src = sourceOf(flat, mapCE.map(d.flatLine).line);
      if (!src) continue;
      add(src.file, {
        id: `tex:${d.flatLine}:${d.message.slice(0, 20)}`,
        fromLine: src.line,
        toLine: src.line,
        kind: d.severity === "error" ? "latex-error" : "latex-warning",
        title: d.severity === "error" ? "LaTeX error" : "LaTeX warning",
        body: d.message,
        priority: d.severity === "error" ? 7 : 1,
      });
    }
    return out;
  }, [issues, showIssues, selectedIssue, compile, mapCE, flat]);

  const pdfHighlights: PdfHighlight[] = useMemo(() => {
    if (!sync) return [];
    const out: PdfHighlight[] = [];
    if (showLinks && result) {
      for (const s of result.segments) {
        const r = mapFC.mapRange(s.texStart, s.texEnd);
        const rects = rectsForLines(sync, r.start, r.end);
        if (rects.length)
          out.push({ key: `seg:${s.id}`, rects, className: `hl-link hl-seg-${s.status}`, title: `${s.label} — ${STATUS_LABEL[s.status]} (click to see the Lean code)`, layer: 1 });
      }
    }
    for (const i of shown?.issues ?? []) {
      if (!i.texStart || !shownIssueIds.has(i.id) || ((!showIssues || i.ignored) && i.id !== selectedIssue)) continue;
      const r = mapSC.mapRange(i.texStart, i.texEnd);
      const rects = rectsForLines(sync, r.start, r.end);
      if (rects.length)
        out.push({
          key: `issue:${i.id}`,
          rects,
          className: `hl-issue hl-${i.severity}${i.id === selectedIssue ? " selected" : ""}`,
          title: `${SEVERITY_LABEL[i.severity]}: ${i.title}`,
          layer: i.severity === "note" ? 2 : 3,
        });
    }
    return out;
  }, [sync, result, shown, shownIssueIds, mapFC, mapSC, showLinks, showIssues, selectedIssue]);

  // ------------------------------------------------------------------ navigation
  const kindOf = (path: string): FileKind => filesRef.current.find((f) => f.path === path)?.kind ?? (path.endsWith(".bib") ? "bib" : "tex");

  /** Shows a project file: text files in the editor (loading them the first time), others as a preview. */
  const openFile = useCallback(async (path: string, opts: { line?: number; endLine?: number; kind?: FileKind } = {}) => {
    const id = projectRef.current;
    if (!id || !editor.current) return;
    const kind = opts.kind ?? kindOf(path);
    if (kind === "image" || kind === "pdf" || kind === "binary") {
      setActiveFile(path);
      return;
    }
    try {
      if (editor.current.textOf(path) === null) {
        const text = await api.fileText(id, path);
        if (projectRef.current !== id || !editor.current) return;
        editor.current.open(path, kind, text);
      } else {
        editor.current.open(path, kind);
      }
      if (opts.line) editor.current.reveal(opts.line, opts.endLine ?? opts.line, { path, flash: true });
    } catch (err) {
      window.alert(`Could not open ${path}: ${(err as Error).message}`);
    }
  }, []);

  /** Shows a range of the document as now edited, in the file it comes from. */
  const revealFlat = useCallback(
    (start: number, end: number) => {
      const r = primaryRange(flatRef.current, start, end);
      if (!r || !editor.current) return;
      if (editor.current.textOf(r.file) !== null) editor.current.reveal(r.start, r.end, { path: r.file, flash: true });
      else void openFile(r.file, { line: r.start, endLine: r.end });
    },
    [openFile],
  );

  /** Scrolls the PDF to lines of the formalization's snapshot, of the shown results' snapshot, or of the edited document. */
  const showInPdf = useCallback(
    (texStart: number, texEnd: number, from: "formal" | "shown" | "editor" = "formal") => {
      if (!sync) return;
      const r = (from === "formal" ? mapFC : from === "shown" ? mapSC : mapEC).mapRange(texStart, texEnd);
      const rects = rectsForLines(sync, r.start, r.end);
      if (!rects.length) return;
      setTab("pdf");
      setScrollTarget({ rects, nonce: Date.now() });
    },
    [sync, mapFC, mapSC, mapEC],
  );

  const showInSource = useCallback(
    (texStart: number, texEnd: number) => {
      const r = mapFE.mapRange(texStart, texEnd);
      revealFlat(r.start, r.end);
    },
    [mapFE, revealFlat],
  );

  const pendingLean = useRef<{ from: number; to: number } | null>(null);
  const showInLean = useCallback((from: number, to = from) => {
    pendingLean.current = { from, to };
    setTab("lean");
    setPopover(null);
    window.setTimeout(() => {
      if (pendingLean.current) leanView.current?.reveal(pendingLean.current.from, pendingLean.current.to);
      pendingLean.current = null;
    }, 30);
  }, []);

  const selectIssue = useCallback(
    (id: string) => {
      setSelectedIssue(id);
      setPanelOpen(true);
      const issue = issues.find((i) => i.id === id);
      if (issue?.cur) revealFlat(issue.cur.start, issue.cur.end);
      if (issue && issue.texStart && tab === "pdf") showInPdf(issue.texStart, issue.texEnd, "shown");
    },
    [issues, tab, showInPdf, revealFlat],
  );

  const onPdfHighlightClick = useCallback(
    (h: PdfHighlight, pos: { x: number; y: number }) => {
      const [kind, id] = h.key.split(":");
      if (kind === "issue") {
        setSelectedIssue(id);
        setPanelOpen(true);
        const issue = issues.find((i) => i.id === id);
        if (issue?.cur) revealFlat(issue.cur.start, issue.cur.end);
      }
      setPopover({ kind: kind === "issue" ? "issue" : "segment", id, pos });
    },
    [issues, revealFlat],
  );

  const onPdfDoubleClick = useCallback(
    (page: number, x: number, y: number) => {
      if (!sync) return;
      const line = lineAt(sync, page, x, y);
      if (line == null) return;
      const l = mapCE.map(line).line;
      revealFlat(l, l);
    },
    [sync, mapCE, revealFlat],
  );

  const syncEditorToPdf = () => {
    const c = editor.current?.cursor();
    const line = c ? flatLineOf(flat, c.path, c.line) : null;
    if (line !== null) showInPdf(line, line, "editor");
  };

  // ------------------------------------------------------------------ actions
  /** The combined document as the editor has it now (the debounced copies may lag a keystroke behind). */
  const editorDoc = (ed: LatexEditorHandle) =>
    flattenDocument((p) => (p === MAIN_FILE ? ed.getText() : texFiles.has(p) ? (ed.textOf(p) ?? fileTexts[p] ?? null) : null));

  /** The parts of the document that can be formalized on their own: the selected text, and each section. */
  const getScopeOptions = (kind: RunKind): ScopeOptions => {
    const ed = editor.current;
    if (!ed) return { selection: null, sections: [] };
    const now = editorDoc(ed);

    let selection: ScopeChoice | null = null;
    const sel = ed.selection();
    const selStart = sel && flatLineOf(now, sel.path, sel.fromLine);
    if (sel && selStart !== null) {
      const detail = fileLines(sel.path, sel.fromLine, sel.toLine);
      selection = {
        label: `Selected text (${detail})`,
        detail,
        start: selStart,
        end: flatLineOf(now, sel.path, sel.toLine) ?? selStart,
        request: { from: { file: sel.path, line: sel.fromLine }, to: { file: sel.path, line: sel.toLine }, label: `selected text (${detail})` },
      };
    }
    if (kind !== "review") return { selection, sections: sectionChoices(now, null) };
    const sections = sectionChoices(now, review);
    return { selection, sections, last: lastReviewedPart(now, review, sections) };
  };

  /**
   * Reviews again what the last review read: the same section, found again after edits; the same
   * selected text; or the whole document.
   */
  const reviewAgain = () => {
    const ed = editor.current;
    if (!ed || !review || running) return;
    if (!review.scope) return void startRun("review");
    const now = editorDoc(ed);
    const part = lastReviewedPart(now, review, sectionChoices(now, review));
    if (part) void startRun("review", part.request);
    else window.alert(`The last review read ${review.scope.label}, which is no longer in the document.`);
  };
  const reviewAgainRef = useRef(reviewAgain);
  reviewAgainRef.current = reviewAgain;

  // Ctrl+Shift+Enter (⌘⇧Enter on a Mac) reviews the last reviewed part again, wherever the focus is.
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== "Enter" || !e.shiftKey || !(e.ctrlKey || e.metaKey) || e.altKey || e.repeat) return;
      e.preventDefault();
      e.stopPropagation();
      reviewAgainRef.current();
    };
    window.addEventListener("keydown", onKey, true);
    return () => window.removeEventListener("keydown", onKey, true);
  }, []);

  /** In the Review panel: the sections, with how up to date their reviews are. */
  const reviewSections = useMemo(() => (view === "review" && review ? sectionChoices(flat, review) : []), [view, review, flat]);

  /** Formalizes or reviews the document, or only the part `scope` names. */
  const startRun = async (kind: RunKind, scope?: ScopeRequest) => {
    if (!projectId || !editor.current) return;
    if (!status?.settings.apiKeySet) {
      setSettings({ open: true, notice: "The AI needs an Anthropic API key. Add yours below." });
      return;
    }
    const source = editor.current.getText();
    setView(kind);
    setSelectedIssue(null);
    setPanelOpen(true);
    try {
      // The server reads the files main.tex \inputs from disk, so save them first.
      await flushFiles();
      const info = kind === "review" ? await api.review(projectId, source, scope) : await api.formalize(projectId, source, scope);
      setSaveState("saved");
      subscribeJob(info);
      void doCompile();
    } catch (err) {
      setJobError({ kind, message: (err as Error).message });
    }
  };

  /** Opens Tools ▸ LaTeX from screenshot, which inserts at the cursor as it is now. */
  const openImageTool = () => {
    const ed = editor.current;
    if (!ed) return;
    if (!status?.settings.apiKeySet) {
      setSettings({ open: true, notice: "The AI needs an Anthropic API key. Add yours below." });
      return;
    }
    const c = ed.cursor();
    const begin = beginDocumentLine(ed.getText().split(/\r?\n/));
    setImageTarget(c && { path: c.path, line: c.line, inPreamble: c.path === MAIN_FILE && begin >= 0 && c.line <= begin + 1 });
    setImageTool({ open: true, used: true });
  };

  const convertImage = (image: PreparedImage, note: string, signal: AbortSignal) => {
    const ed = editor.current;
    if (!projectId || !ed) return Promise.reject(new Error("No project is open."));
    flushImageNote();
    // The preamble as edited, for its macros and environments.
    return api.latexFromImage(projectId, { mediaType: image.mediaType, data: image.data }, note, preambleOf(editorDoc(ed).text), signal);
  };

  /** Inserts LaTeX from the screenshot tool at the cursor, adding the packages it needs to the preamble. */
  const insertImageLatex = (latex: string, packages: string[]) => {
    const ed = editor.current;
    if (!ed) return;
    const loaded = loadedPackages(preambleOf(editorDoc(ed).text));
    const missing = packages.filter((p) => !loaded.has(p));
    const lines = missing.map((p) => `\\usepackage{${p}}`);
    if (lines.length && !ed.addToPreamble(lines)) window.alert(`main.tex has no \\begin{document}, so add ${lines.join(", ")} to the preamble yourself.`);
    ed.insert(latex);
    closeImageTool();
  };
  /** Saves the screenshot tool's instructions now, if they changed since the last save. */
  const flushImageNote = useCallback(() => {
    const s = imageNoteSave.current;
    window.clearTimeout(s.timer);
    if (s.pending === undefined) return;
    void api.saveSettings({ imageNote: s.pending }).catch(() => undefined);
    s.pending = undefined;
  }, []);
  const changeImageNote = (note: string) => {
    setImageNote(note);
    const s = imageNoteSave.current;
    s.pending = note;
    window.clearTimeout(s.timer);
    s.timer = window.setTimeout(flushImageNote, 600);
  };
  // A note typed just before the page closes is still saved.
  useEffect(() => {
    const onHide = () => {
      const s = imageNoteSave.current;
      if (s.pending === undefined) return;
      void fetch("/api/settings", { method: "PUT", body: JSON.stringify({ imageNote: s.pending }), headers: { "Content-Type": "application/json" }, keepalive: true });
      s.pending = undefined;
    };
    window.addEventListener("pagehide", onHide);
    return () => window.removeEventListener("pagehide", onHide);
  }, []);
  const closeImageTool = useCallback(() => {
    flushImageNote();
    setImageTool((t) => ({ ...t, open: false }));
  }, [flushImageNote]);

  const changeView = (v: RunKind) => {
    setView(v);
    setSelectedIssue(null);
    setPopover(null);
    setPanelOpen(true);
  };

  /**
   * Ignores an issue of the shown results, or stops ignoring it. An ignored issue stays listed, apart,
   * but isn't highlighted. Shown at once, then saved with the results.
   */
  const ignoreIssue = async (issueId: string, ignored: boolean) => {
    if (!projectId || !shown) return;
    const kind = view;
    const resultId = shown.id;
    const mark = <T extends RunResult>(r: T | null, value: boolean): T | null =>
      r && r.id === resultId ? { ...r, issues: r.issues.map((i) => (i.id === issueId ? { ...i, ignored: value || undefined } : i)) } : r;
    const apply = (value: boolean) => (kind === "review" ? setReview((r) => mark(r, value)) : setResult((r) => mark(r, value)));
    apply(ignored);
    if (ignored) {
      setSelectedIssue((s) => (s === issueId ? null : s));
      setPopover((p) => (p?.kind === "issue" && p.id === issueId ? null : p));
    }
    try {
      await api.setIssueIgnored(projectId, kind, resultId, issueId, ignored);
    } catch (err) {
      apply(!ignored);
      window.alert(`Could not ${ignored ? "ignore" : "restore"} the issue: ${(err as Error).message}`);
    }
  };

  /** Deletes ignored issues of the shown results for good. Shown at once, then saved. */
  const deleteIgnored = async (ids: string[]) => {
    if (!projectId || !shown || !ids.length) return;
    const kind = view;
    const before = shown;
    const drop = <T extends RunResult>(r: T | null): T | null => (r && r.id === before.id ? { ...r, issues: r.issues.filter((i) => !ids.includes(i.id)) } : r);
    if (kind === "review") setReview(drop);
    else setResult(drop);
    setSelectedIssue((s) => (s && ids.includes(s) ? null : s));
    setPopover((p) => (p?.kind === "issue" && ids.includes(p.id) ? null : p));
    try {
      await api.deleteIgnoredIssues(projectId, kind, before.id, ids);
    } catch (err) {
      if (kind === "review") setReview((r) => (r && r.id === before.id ? (before as ReviewResult) : r));
      else setResult((r) => (r && r.id === before.id ? (before as FormalizationResult) : r));
      window.alert(`Could not delete: ${(err as Error).message}`);
    }
  };

  /** Saves the open project's conventions. */
  const saveConventions = async (list: string[]) => {
    if (!projectId) return;
    setConventions(await api.setConventions(projectId, list));
  };

  /**
   * Answers a convention question the AI raised: the answer joins the project's conventions, and the
   * question (wherever it was raised in these results) is settled, so it is ignored.
   */
  const answerConvention = async (issue: IssueView, answer: string) => {
    if (!projectId || !issue.convention) return;
    try {
      await saveConventions([...conventions.filter((c) => c !== answer), answer]);
    } catch (err) {
      window.alert(`Could not save the convention: ${(err as Error).message}`);
      return;
    }
    for (const i of issues) if (!i.ignored && i.convention?.question === issue.convention.question) void ignoreIssue(i.id, true);
  };

  /** Turning the highlights off hides them all, the selected issue too; selecting one afterwards shows just that one. */
  const changeShowIssues = (on: boolean) => {
    setShowIssues(on);
    if (on) return;
    setSelectedIssue(null);
    setPopover((p) => (p?.kind === "issue" ? null : p));
  };

  const cancel = () => {
    if (job) void api.cancelJob(job.info.id);
  };

  const newProject = async () => {
    const name = window.prompt("Name of the new project:", "Untitled");
    if (!name) return;
    const p = await api.createProject(name);
    setProjects(await api.projects());
    setProjectId(p.id);
  };
  const renameProject = async () => {
    if (!current) return;
    const name = window.prompt("Rename project:", current.name);
    if (!name) return;
    await api.renameProject(current.id, name);
    setProjects(await api.projects());
  };
  const deleteProject = async () => {
    if (!current) return;
    if (!window.confirm(`Delete "${current.name}" and its files? This cannot be undone.`)) return;
    await api.deleteProject(current.id);
    const list = await api.projects();
    setProjects(list);
    setProjectId(list[0]?.id ?? null);
  };

  // ------------------------------------------------------------------ project files
  const newFile = async () => {
    const id = projectRef.current;
    const name = window.prompt("New file name, for example references.bib or chapters/intro.tex:", files.some((f) => f.path === "references.bib") ? "" : "references.bib");
    if (!id || !name?.trim()) return;
    const path = name.trim().replace(/\\/g, "/").replace(/^\/+/, "");
    if (files.some((f) => f.path === path)) return void openFile(path);
    try {
      const info = await api.writeFile(id, path, "");
      await refreshFiles();
      if (info.kind === "tex" || info.kind === "bib") setFileTexts((t) => ({ ...t, [info.path]: "" }));
      await openFile(info.path, { kind: info.kind });
    } catch (err) {
      window.alert(`Could not create ${path}: ${(err as Error).message}`);
    }
  };

  const uploadFiles = async (list: File[]) => {
    const id = projectRef.current;
    if (!id) return;
    const problems: string[] = [];
    for (const file of list) {
      const path = file.name;
      if (path.toLowerCase() === MAIN_FILE) {
        problems.push("main.tex: the project already has a main.tex; paste its contents into the editor instead.");
        continue;
      }
      if (files.some((f) => f.path === path) && !window.confirm(`Replace the existing ${path}?`)) continue;
      try {
        const info = await api.writeFile(id, path, file);
        dirtyFiles.current.delete(info.path);
        editor.current?.forget(info.path);
        if (info.kind === "tex" || info.kind === "bib") {
          const text = await file.text();
          setFileTexts((t) => ({ ...t, [info.path]: text }));
        }
      } catch (err) {
        problems.push(`${path}: ${(err as Error).message}`);
      }
    }
    await refreshFiles();
    if (problems.length) window.alert(`Some files were not added:\n\n${problems.join("\n")}`);
    if (autoCompile) void doCompile();
  };

  const renameFile = async (path: string) => {
    const id = projectRef.current;
    const to = window.prompt("New name (use / to move it into a folder):", path)?.trim().replace(/\\/g, "/");
    if (!id || !to || to === path) return;
    try {
      await flushFiles();
      const info = await api.renameFile(id, path, to);
      const wasActive = activeFile === path;
      editor.current?.forget(path);
      setFileTexts((t) => {
        if (!(path in t)) return t;
        const { [path]: moved, ...rest } = t;
        return info.kind === "tex" || info.kind === "bib" ? { ...rest, [info.path]: moved } : rest;
      });
      await refreshFiles();
      if (wasActive) await openFile(info.path, { kind: info.kind });
      if (autoCompile) void doCompile();
    } catch (err) {
      window.alert(`Could not rename ${path}: ${(err as Error).message}`);
    }
  };

  const deleteFile = async (path: string) => {
    const id = projectRef.current;
    if (!id || !window.confirm(`Delete ${path}? This cannot be undone.`)) return;
    try {
      dirtyFiles.current.delete(path);
      await api.deleteFile(id, path);
      editor.current?.forget(path);
      if (activeFile === path) setActiveFile(MAIN_FILE);
      setFileTexts((t) => {
        const { [path]: _, ...rest } = t;
        return rest;
      });
      await refreshFiles();
      if (autoCompile) void doCompile();
    } catch (err) {
      window.alert(`Could not delete ${path}: ${(err as Error).message}`);
    }
  };

  const goToDiagnostic = (d: CompileDiagnostic) => {
    if (d.flatLine) {
      const line = mapCE.map(d.flatLine).line;
      revealFlat(line, line);
    } else if (d.file && d.line && files.some((f) => f.path === d.file)) {
      void openFile(d.file, { line: d.line });
    }
  };

  /** Asks the AI how to fix problem `index` of compile `c`, given what the author was trying to do. */
  const askFix = async (c: CompileResult, index: number, note: string, signal: AbortSignal): Promise<FixAnswer> => {
    if (!projectId) throw new Error("No project is open.");
    if (!status?.settings.apiKeySet) {
      setSettings({ open: true, notice: "The AI needs an Anthropic API key. Add yours below." });
      throw new Error("Add your Anthropic API key in Settings first.");
    }
    return api.askFix(projectId, c.compiledAt, index, note, signal);
  };

  /** Shows lines of a compiled document `source` in the editor, where they are now. */
  const showCompiledLines = (source: string, start: number, end: number) => {
    const r = buildLineMap(source, flatRef.current.text).mapRange(start, end);
    revealFlat(r.start, r.end);
  };

  const activeInfo = files.find((f) => f.path === activeFile);
  const preview = activeInfo && (activeInfo.kind === "image" || activeInfo.kind === "pdf" || activeInfo.kind === "binary") ? activeInfo : null;

  // ------------------------------------------------------------------ layout drag handles
  const dragSplit = (e: React.MouseEvent) => {
    e.preventDefault();
    const container = (e.currentTarget as HTMLElement).parentElement!;
    const rect = container.getBoundingClientRect();
    const move = (ev: MouseEvent) => setSplit(Math.min(80, Math.max(20, ((ev.clientX - rect.left) / rect.width) * 100)));
    const up = () => {
      window.removeEventListener("mousemove", move);
      window.removeEventListener("mouseup", up);
      document.body.classList.remove("dragging");
    };
    document.body.classList.add("dragging");
    window.addEventListener("mousemove", move);
    window.addEventListener("mouseup", up);
  };
  const dragPanel = (e: React.MouseEvent) => {
    e.preventDefault();
    const startY = e.clientY;
    const startH = panelHeight;
    const move = (ev: MouseEvent) => setPanelHeight(Math.min(window.innerHeight - 200, Math.max(120, startH + startY - ev.clientY)));
    const up = () => {
      window.removeEventListener("mousemove", move);
      window.removeEventListener("mouseup", up);
      document.body.classList.remove("dragging");
    };
    document.body.classList.add("dragging");
    window.addEventListener("mousemove", move);
    window.addEventListener("mouseup", up);
  };
  useEffect(() => LS.set("split", String(Math.round(split))), [split]);
  useEffect(() => LS.set("panelHeight", String(Math.round(panelHeight))), [panelHeight]);
  useEffect(() => LS.set("links", showLinks ? "1" : "0"), [showLinks]);
  useEffect(() => LS.set("issues", showIssues ? "1" : "0"), [showIssues]);
  useEffect(() => LS.set("files", showFiles ? "1" : "0"), [showFiles]);

  // ------------------------------------------------------------------ popover content
  const popoverContent = (() => {
    if (!popover) return null;
    const leanLines = result?.leanCode.split("\n") ?? [];
    const snippet = (from: number, to: number) => {
      const a = Math.max(1, from);
      const b = Math.min(leanLines.length, Math.max(a, to), a + 24);
      return (
        <pre className="lean-snippet" dangerouslySetInnerHTML={{ __html: highlightLeanHtml(leanLines.slice(a - 1, b).join("\n")) }} />
      );
    };
    if (popover.kind === "issue") {
      const issue = issues.find((i) => i.id === popover.id);
      if (!issue) return null;
      return (
        <div className={`popover-card sev-${issue.severity}`}>
          <div className="popover-head">
            <span className={`badge sev-${issue.severity}`}>{SEVERITY_LABEL[issue.severity]}</span>
            <b>
              <RichText text={issue.title} />
            </b>
          </div>
          <RichText text={issue.explanation} />
          {showSuggestions && issue.suggestion && (
            <div className="suggestion">
              <b>Suggestion:</b> <RichText text={issue.suggestion} />
            </div>
          )}
          {issue.leanLine && snippet(issue.leanLine - 2, issue.leanLine + 2)}
          <div className="popover-actions">
            {issue.cur && (
              <button className="btn small" onClick={() => revealFlat(issue.cur!.start, issue.cur!.end)}>
                Show in source
              </button>
            )}
            {issue.leanLine && (
              <button className="btn small" onClick={() => showInLean(issue.leanLine!)}>
                Open in Lean
              </button>
            )}
            <button className="btn small" title={issue.ignored ? "Highlight it again" : "Stop highlighting it; it stays listed under Ignored"} onClick={() => void ignoreIssue(issue.id, !issue.ignored)}>
              {issue.ignored ? "Restore" : "Ignore"}
            </button>
            {issue.ignored && (
              <button className="btn small danger-text" title="Delete it for good" onClick={() => void deleteIgnored([issue.id])}>
                Delete
              </button>
            )}
            <button className="btn small ghost" onClick={() => setPopover(null)}>
              Close
            </button>
          </div>
        </div>
      );
    }
    const seg = result?.segments.find((s) => s.id === popover.id);
    if (!seg) return null;
    return (
      <div className={`popover-card seg-${seg.status}`}>
        <div className="popover-head">
          <span className={`badge seg-${seg.status}`}>{STATUS_LABEL[seg.status]}</span>
          <b>{seg.label}</b>
          <span className="muted small">LaTeX {describeTex(seg.texStart, seg.texEnd)}</span>
        </div>
        {snippet(seg.leanStart, seg.leanEnd)}
        <div className="popover-actions">
          <button className="btn small" onClick={() => showInLean(seg.leanStart, seg.leanEnd)}>
            Open in Lean
          </button>
          <button className="btn small" onClick={() => showInSource(seg.texStart, seg.texEnd)}>
            Show in source
          </button>
          <button className="btn small ghost" onClick={() => setPopover(null)}>
            Close
          </button>
        </div>
      </div>
    );
  })();

  const showSegment = (s: FormalSegment) => {
    showInSource(s.texStart, s.texEnd);
    showInPdf(s.texStart, s.texEnd);
  };

  const compileErrors = compile?.diagnostics.filter((d) => d.severity === "error") ?? [];

  // ------------------------------------------------------------------ render
  if (loadError) {
    return (
      <div className="fatal">
        <h2>Could not reach the server</h2>
        <p>{loadError}</p>
        <p className="muted">Start it with <code>npm start</code> and reload this page.</p>
      </div>
    );
  }

  return (
    <div className="app">
      <TopBar
        projects={projects}
        current={current}
        status={status}
        compiling={compiling}
        compile={compile}
        saveState={saveState}
        running={running ? job!.info.kind : null}
        onSelectProject={setProjectId}
        onNewProject={newProject}
        onRenameProject={renameProject}
        onConventions={() => setConventionsOpen(true)}
        onDeleteProject={deleteProject}
        onCompile={doCompile}
        onRun={(kind, scope) => void startRun(kind, scope)}
        getScopeOptions={getScopeOptions}
        onSettings={() => setSettings({ open: true })}
        onLatexFromImage={openImageTool}
        imageBusy={imageBusy}
      />
      <div className="workspace">
        <div className="pane left" style={{ width: `${split}%` }}>
          <div className="pane-toolbar">
            <button
              className={`btn small ghost icon ${showFiles ? "active" : ""}`}
              onClick={() => setShowFiles((v) => !v)}
              title={showFiles ? "Hide the project files" : "Show the project files"}
            >
              <svg width="15" height="15" viewBox="0 0 16 16" aria-hidden="true">
                <path d="M1.75 4.25v8.5h12.5v-7H7.5L6 4.25z" fill="none" stroke="currentColor" strokeWidth="1.4" strokeLinejoin="round" />
              </svg>
            </button>
            <span className="file-name">{activeFile}</span>
            <span className="spacer" />
            <button
              className="btn small ghost"
              onClick={syncEditorToPdf}
              title="Show the cursor's position in the PDF"
              disabled={!sync || !flat.files.includes(activeFile)}
            >
              Find in PDF →
            </button>
          </div>
          <div className="editor-row">
            {showFiles && (
              <FilePanel
                files={files}
                active={activeFile}
                onOpen={(path) => void openFile(path)}
                onNew={newFile}
                onUpload={(list) => void uploadFiles(list)}
                onRename={(path) => void renameFile(path)}
                onDelete={(path) => void deleteFile(path)}
                fullPath={projectFolder && ((path) => [projectFolder.dir, ...path.split("/")].join(projectFolder.sep))}
              />
            )}
            <div className="editor-col">
              {initialText !== null ? (
                <div className="editor-wrap light-theme" style={{ display: preview ? "none" : undefined }}>
                  <LatexEditor
                    ref={editor}
                    initialText={initialText}
                    markers={editorMarkers}
                    texts={texTexts}
                    bibEntries={bibEntries}
                    files={files}
                    onChange={onEditorChange}
                    onActiveChange={setActiveFile}
                    onSave={doCompile}
                    onMarkerClick={selectIssue}
                  />
                </div>
              ) : (
                <div className="empty-state">Loading…</div>
              )}
              {preview && projectId && (
                <div className="file-preview">
                  {preview.kind === "image" ? (
                    <img src={api.fileUrl(projectId, preview.path, preview.modifiedAt)} alt={preview.path} />
                  ) : preview.kind === "pdf" ? (
                    <iframe src={api.fileUrl(projectId, preview.path, preview.modifiedAt)} title={preview.path} />
                  ) : (
                    <div className="empty-state">
                      <p>
                        <b>{preview.path}</b> ({formatSize(preview.size)}) isn't a text file, so it can't be edited here.
                      </p>
                      <a className="btn small" href={api.fileUrl(projectId, preview.path)} download>
                        Download
                      </a>
                    </div>
                  )}
                </div>
              )}
            </div>
          </div>
        </div>
        <div className="splitter" onMouseDown={dragSplit} />
        <div className="pane right">
          <div className="tabs">
            <button className={`tab ${tab === "pdf" ? "active" : ""}`} onClick={() => setTab("pdf")}>
              PDF
            </button>
            <button className={`tab ${tab === "lean" ? "active" : ""}`} onClick={() => setTab("lean")}>
              Lean
              {result && <span className={`tab-dot ${result.issues.some((i) => i.severity !== "note") ? "bad" : "good"}`} />}
            </button>
            <button className={`tab ${tab === "log" ? "active" : ""}`} onClick={() => setTab("log")}>
              Log {compileErrors.length > 0 && <span className="tab-count">{compileErrors.length}</span>}
            </button>
          </div>
          <div className="tab-body" style={{ display: tab === "pdf" ? undefined : "none" }}>
            <PdfViewer
              url={compile?.pdfAvailable && projectId ? api.pdfUrl(projectId, compile.compiledAt) : null}
              highlights={pdfHighlights}
              scrollTarget={scrollTarget}
              onHighlightClick={onPdfHighlightClick}
              onDoubleClick={onPdfDoubleClick}
              onBackgroundClick={() => setPopover(null)}
              popover={popoverContent}
              popoverPos={popover?.pos ?? null}
              busy={compiling}
              emptyMessage={compiling ? "Compiling… (the first compile downloads LaTeX packages and can take a minute)" : compileErrors.length ? "The document has errors and no PDF was produced. See the Log tab." : "No PDF yet."}
              toolbarExtra={
                result && (
                  <label className="toggle" title="Outline the parts of the PDF that link to the Lean formalization">
                    <input type="checkbox" checked={showLinks} onChange={(e) => setShowLinks(e.target.checked)} /> Lean links
                  </label>
                )
              }
            />
          </div>
          <div className="tab-body" style={{ display: tab === "lean" ? undefined : "none" }}>
            <LeanView
              ref={leanView}
              result={result}
              running={running}
              downloadUrl={projectId && result ? api.leanDownloadUrl(projectId) : null}
              onShowSource={showInSource}
              describeTex={describeTex}
              onShowPdf={(a, b) => showInPdf(a, b)}
            />
          </div>
          <div className="tab-body" style={{ display: tab === "log" ? undefined : "none" }}>
            <CompileLog compile={compile} onGoto={goToDiagnostic} onAskFix={askFix} onShowLines={showCompiledLines} />
          </div>
        </div>
      </div>
      {panelOpen && <div className="hsplitter" onMouseDown={dragPanel} />}
      <div className="panel-wrap" style={{ height: panelOpen ? panelHeight : undefined }}>
        <FormalPanel
          view={view}
          onView={changeView}
          showIssues={showIssues}
          onShowIssues={changeShowIssues}
          result={shown}
          issues={issues}
          job={job}
          jobError={jobError?.kind === view ? jobError.message : null}
          stale={stale}
          selectedIssue={selectedIssue}
          open={panelOpen}
          onToggle={() => setPanelOpen((v) => !v)}
          onSelectIssue={selectIssue}
          onIgnoreIssue={(id, ignored) => void ignoreIssue(id, ignored)}
          onDeleteIssues={(ids) => void deleteIgnored(ids)}
          conventions={conventions}
          onEditConventions={() => setConventionsOpen(true)}
          onAnswerConvention={answerConvention}
          sections={reviewSections}
          onShowSection={(s) => revealFlat(s.start, s.end)}
          onReviewSection={(s) => void startRun("review", s.request)}
          onReviewAgain={reviewAgain}
          showSuggestions={showSuggestions}
          onShowSource={(i) => i.cur && revealFlat(i.cur.start, i.cur.end)}
          describeTex={describeShown}
          onShowPdf={(a, b) => showInPdf(a, b, "shown")}
          onShowLean={(line) => showInLean(line)}
          onShowSegment={showSegment}
          onCancel={cancel}
        />
      </div>
      {imageTool.used && (
        <ImageLatexDialog
          key={projectId}
          open={imageTool.open}
          target={imageTarget}
          note={imageNote ?? status?.settings.imageNote ?? ""}
          onNoteChange={changeImageNote}
          onConvert={convertImage}
          onInsert={insertImageLatex}
          onBusy={setImageBusy}
          onClose={closeImageTool}
        />
      )}
      {conventionsOpen && <ConventionsDialog conventions={conventions} onClose={() => setConventionsOpen(false)} onSave={saveConventions} />}
      {settings.open && status && (
        <SettingsDialog
          status={status}
          notice={settings.notice}
          onClose={() => setSettings({ open: false })}
          onSaved={refreshStatus}
        />
      )}
    </div>
  );
}
