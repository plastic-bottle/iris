import { useEffect, useRef, useState } from "react";
import { checkNote } from "../../../shared/aiCheck.ts";
import type { CompileDiagnostic, CompileResult, FixAnswer } from "../../../shared/types.ts";
import { formatCost, formatDuration } from "./labels.ts";
import { RichText } from "./RichText.tsx";

/** Asking the AI how to fix one problem in the log: the author's note, then the answer. */
interface Ask {
  /** "writing": the author is writing the note. "asking": waiting for the AI. */
  state: "writing" | "asking" | "answered" | "failed";
  note: string;
  started?: number;
  abort?: AbortController;
  answer?: FixAnswer;
  /** The compiled document the answer's line numbers refer to. */
  source?: string;
  error?: string;
}

interface Props {
  compile: CompileResult | null;
  onGoto: (d: CompileDiagnostic) => void;
  /** Asks the AI how to fix problem `index` of `compile`, given what the author was trying to do. */
  onAskFix: (compile: CompileResult, index: number, note: string, signal: AbortSignal) => Promise<FixAnswer>;
  /** Shows lines `start`–`end` of `source` (a compiled document) in the editor, following edits since. */
  onShowLines: (source: string, start: number, end: number) => void;
}

/** Identifies each problem across compiles: its kind, file and message, and which occurrence of that message it is. */
function keysOf(diagnostics: CompileDiagnostic[]): string[] {
  const seen = new Map<string, number>();
  return diagnostics.map((d) => {
    const base = `${d.severity}|${d.file ?? ""}|${d.message}`;
    const n = seen.get(base) ?? 0;
    seen.set(base, n + 1);
    return `${base}|${n}`;
  });
}

/** The compile log: errors and warnings (click one to go to it, or to ask the AI how to fix it), and the raw log. */
export function CompileLog({ compile, onGoto, onAskFix, onShowLines }: Props) {
  const [showRaw, setShowRaw] = useState(false);
  const [selected, setSelected] = useState<string | null>(null);
  const [asks, setAsks] = useState<Record<string, Ask>>({});
  const asksRef = useRef(asks);
  asksRef.current = asks;
  const keys = compile ? keysOf(compile.diagnostics) : [];

  // A problem that is gone from the log after a compile takes its answer with it (and stops a pending question).
  useEffect(() => {
    const now = new Set(compile ? keysOf(compile.diagnostics) : []);
    const gone = Object.keys(asksRef.current).filter((k) => !now.has(k));
    for (const k of gone) asksRef.current[k].abort?.abort();
    if (gone.length) setAsks((prev) => Object.fromEntries(Object.entries(prev).filter(([k]) => now.has(k))));
    setSelected((s) => (s && now.has(s) ? s : null));
  }, [compile]);

  // Changes the question about one problem, if it is still there.
  const update = (key: string, patch: Partial<Ask>) => setAsks((prev) => (prev[key] ? { ...prev, [key]: { ...prev[key], ...patch } } : prev));
  const close = (key: string) => {
    asksRef.current[key]?.abort?.abort();
    setAsks((prev) => Object.fromEntries(Object.entries(prev).filter(([k]) => k !== key)));
  };
  const ask = async (key: string, index: number) => {
    if (!compile) return;
    const abort = new AbortController();
    const note = asksRef.current[key]?.note ?? "";
    update(key, { state: "asking", started: Date.now(), abort, error: undefined });
    try {
      const answer = await onAskFix(compile, index, note, abort.signal);
      update(key, { state: "answered", answer, source: compile.source, abort: undefined });
    } catch (err) {
      if (!abort.signal.aborted) update(key, { state: "failed", error: (err as Error).message, abort: undefined });
    }
  };

  if (!compile) return <div className="empty-state">Not compiled yet.</div>;
  return (
    <div className="compile-log">
      <div className="pane-toolbar">
        <span className={compile.ok ? "ok-text" : "error-text"}>
          {compile.ok ? "Compiled successfully" : "Compiled with problems"} in {(compile.durationMs / 1000).toFixed(1)}s
        </span>
        <span className="spacer" />
        <button className="btn small ghost" onClick={() => setShowRaw((v) => !v)}>
          {showRaw ? "Hide raw log" : "Show raw log"}
        </button>
      </div>
      <div className="log-scroll">
        {compile.diagnostics.length === 0 && <p className="muted">No errors or warnings.</p>}
        {compile.diagnostics.map((d, i) => {
          const key = keys[i];
          const a = asks[key];
          const open = selected === key;
          return (
            <div key={key} className={`diag-item ${open ? "selected" : ""}`}>
              <div
                className={`diag ${d.severity}`}
                title="Go to it in the source; ask the AI how to fix it below"
                onClick={() => {
                  setSelected(open && !a ? null : key);
                  onGoto(d);
                }}
              >
                <span className={`badge ${d.severity === "error" ? "sev-error" : "sev-gap"}`}>{d.severity}</span>
                {(d.line || d.file) && <span className="diag-line">{d.file ? `${d.file}${d.line ? `:${d.line}` : ""}` : `line ${d.line}`}</span>}
                <pre>{d.message}</pre>
              </div>
              {(open || a) && (
                <div className="diag-ask">
                  {!a && (
                    <button className="btn small" onClick={() => setAsks((prev) => ({ ...prev, [key]: { state: "writing", note: "" } }))}>
                      Ask AI how to fix…
                    </button>
                  )}
                  {a?.state === "writing" && (
                    <>
                      <textarea
                        className="diag-note"
                        autoFocus
                        rows={3}
                        placeholder="What were you trying to do? (optional) For example: a bold, upright symbol for vectors."
                        value={a.note}
                        onChange={(e) => update(key, { note: e.target.value })}
                        onKeyDown={(e) => {
                          if (e.key === "Enter" && (e.ctrlKey || e.metaKey)) void ask(key, i);
                          if (e.key === "Escape") close(key);
                        }}
                      />
                      <div className="diag-ask-actions">
                        <button className="btn small primary" onClick={() => void ask(key, i)}>
                          Ask
                        </button>
                        <button className="btn small ghost" onClick={() => close(key)}>
                          Cancel
                        </button>
                        <span className="muted small">Ctrl+Enter to ask. The AI reads the whole document and the log.</span>
                      </div>
                    </>
                  )}
                  {a?.state === "asking" && (
                    <div className="diag-ask-actions">
                      <span className="spinner small" /> Asking the AI… <Elapsed since={a.started!} />
                      <button
                        className="btn small ghost"
                        onClick={() => {
                          a.abort?.abort();
                          update(key, { state: "writing", abort: undefined });
                        }}
                      >
                        Cancel
                      </button>
                    </div>
                  )}
                  {a?.state === "failed" && (
                    <>
                      <div className="banner error">
                        <b>The AI couldn't answer:</b> {a.error}
                      </div>
                      <div className="diag-ask-actions">
                        <button className="btn small" onClick={() => void ask(key, i)}>
                          Try again
                        </button>
                        <button className="btn small ghost" onClick={() => update(key, { state: "writing" })}>
                          Edit note
                        </button>
                        <button className="btn small ghost" onClick={() => close(key)}>
                          Close
                        </button>
                      </div>
                    </>
                  )}
                  {a?.state === "answered" && a.answer && (
                    <>
                      {a.note && <div className="muted small diag-asked">You asked: “{a.note}”</div>}
                      <AnswerText text={a.answer.answer} />
                      {a.answer.tested === "fixed" && <div className="muted small">Tried on a copy of your project: this change fixes it.</div>}
                      {a.answer.tested === "not-fixed" && <div className="small error-text">Tried on a copy of your project: this change didn't fix it.</div>}
                      {checkNote(a.answer.check) && <div className="small error-text">Checking this answer {checkNote(a.answer.check)}.</div>}
                      <div className="diag-ask-actions">
                        {a.answer.start !== undefined && (
                          <button className="btn small" onClick={() => onShowLines(a.source!, a.answer!.start!, a.answer!.end ?? a.answer!.start!)}>
                            Show the lines to change
                          </button>
                        )}
                        <button className="btn small ghost" onClick={() => update(key, { state: "writing" })}>
                          Ask again
                        </button>
                        <button className="btn small ghost" onClick={() => close(key)}>
                          Close
                        </button>
                        <span className="spacer" />
                        <span className="muted small">
                          {formatDuration(a.answer.stats.durationMs)} ·{" "}
                          {formatCost(a.answer.stats.costUsd)}
                        </span>
                      </div>
                    </>
                  )}
                </div>
              )}
            </div>
          );
        })}
        {showRaw && <pre className="raw-log">{compile.log}</pre>}
      </div>
    </div>
  );
}

export function Elapsed({ since }: { since: number }) {
  const [now, setNow] = useState(Date.now());
  useEffect(() => {
    const t = window.setInterval(() => setNow(Date.now()), 1000);
    return () => window.clearInterval(t);
  }, []);
  return <span className="muted small">{formatDuration(now - since)}</span>;
}

/** The AI's answer: prose (with math), and its code blocks shown as they are, each with a Copy button. */
function AnswerText({ text }: { text: string }) {
  const parts = text.split(/(```[^\n]*\n[\s\S]*?```)/);
  return (
    <div className="fix-answer">
      {parts.map((p, i) =>
        i % 2 ? <CodeBlock key={i} code={p.replace(/^```[^\n]*\n/, "").replace(/\n?```$/, "")} /> : p.trim() ? <RichText key={i} text={p.trim()} /> : null,
      )}
    </div>
  );
}

function CodeBlock({ code }: { code: string }) {
  const [copied, setCopied] = useState(false);
  const copy = async () => {
    try {
      await navigator.clipboard.writeText(code);
      setCopied(true);
      window.setTimeout(() => setCopied(false), 1500);
    } catch {
      // The clipboard is unavailable; the code can still be selected and copied by hand.
    }
  };
  return (
    <div className="fix-code">
      <pre>{code}</pre>
      <button className="btn small ghost" onClick={() => void copy()}>
        {copied ? "Copied" : "Copy"}
      </button>
    </div>
  );
}
