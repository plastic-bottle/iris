import { EditorSelection, EditorState } from "@codemirror/state";
import { EditorView } from "@codemirror/view";
import { forwardRef, useEffect, useImperativeHandle, useMemo, useRef, useState } from "react";
import type { FormalSegment, FormalizationResult } from "../../../shared/types.ts";
import { commonExtensions, readOnlyExtensions } from "../lib/cmSetup.ts";
import { leanLanguage } from "../lib/lean.ts";
import { flashLines, markersExtension, setMarkers, type LineMarker } from "../lib/markers.ts";
import { STATUS_LABEL } from "./labels.ts";
import { render as renderRich } from "./RichText.tsx";

export interface LeanViewHandle {
  reveal(fromLine: number, toLine?: number): void;
}

interface Props {
  result: FormalizationResult | null;
  running: boolean;
  downloadUrl: string | null;
  onShowSource: (texStart: number, texEnd: number) => void;
  onShowPdf: (texStart: number, texEnd: number) => void;
  /** Describes a LaTeX line range of the result ("lines 4–6", "intro.tex, line 3"). */
  describeTex: (start: number, end: number) => string;
}

export const LeanView = forwardRef<LeanViewHandle, Props>(function LeanView({ result, running, downloadUrl, onShowSource, onShowPdf, describeTex }, ref) {
  const host = useRef<HTMLDivElement>(null);
  const view = useRef<EditorView | null>(null);
  const [cursorLine, setCursorLine] = useState(1);
  const [copied, setCopied] = useState(false);
  const flashTimer = useRef<number | undefined>(undefined);
  const code = result?.leanCode ?? "";

  const markers = useMemo<LineMarker[]>(() => {
    if (!result) return [];
    const out: LineMarker[] = result.segments.map((s) => ({
      id: s.id,
      fromLine: s.leanStart,
      toLine: s.leanEnd,
      kind: `seg-${s.status}`,
      title: `${s.label} — ${STATUS_LABEL[s.status]} (LaTeX ${describeTex(s.texStart, s.texEnd)})`,
      priority: 1,
    }));
    for (const d of result.leanDiagnostics) {
      if (d.severity !== "error") continue;
      out.push({ id: `d${d.line}:${d.col}`, fromLine: d.line, toLine: d.endLine, kind: "lean-error", title: "Lean error", body: d.message, priority: 3 });
    }
    for (const i of result.issues) {
      if (!i.leanLine) continue;
      out.push({ id: i.id, fromLine: i.leanLine, toLine: i.leanLine, kind: i.severity, title: i.title, body: i.explanation, priority: 2 });
    }
    return out;
  }, [result, describeTex]);

  useEffect(() => {
    const v = new EditorView({
      parent: host.current!,
      state: EditorState.create({ doc: "", extensions: [] }),
    });
    view.current = v;
    return () => v.destroy();
  }, []);

  useEffect(() => {
    const v = view.current;
    if (!v) return;
    v.setState(
      EditorState.create({
        doc: code,
        extensions: [
          ...readOnlyExtensions(),
          ...commonExtensions(),
          leanLanguage,
          markersExtension({ renderHtml: renderRich }),
          EditorView.updateListener.of((u) => {
            if (u.selectionSet) setCursorLine(u.state.doc.lineAt(u.state.selection.main.head).number);
          }),
        ],
      }),
    );
    v.dispatch({ effects: setMarkers.of(markers) });
    setCursorLine(1);
  }, [code, markers]);

  useImperativeHandle(ref, () => ({
    reveal(fromLine, toLine = fromLine) {
      const v = view.current;
      if (!v || v.state.doc.lines === 0) return;
      const doc = v.state.doc;
      const a = doc.line(Math.min(Math.max(1, fromLine), doc.lines));
      const b = doc.line(Math.min(Math.max(fromLine, toLine), doc.lines));
      v.dispatch({
        selection: EditorSelection.cursor(a.from),
        effects: [EditorView.scrollIntoView(a.from, { y: "center" }), flashLines.of({ from: a.number, to: b.number })],
      });
      setCursorLine(a.number);
      window.clearTimeout(flashTimer.current);
      flashTimer.current = window.setTimeout(() => view.current?.dispatch({ effects: flashLines.of(null) }), 1800);
    },
  }));

  const segment: FormalSegment | undefined = useMemo(() => {
    if (!result) return undefined;
    const containing = result.segments.filter((s) => cursorLine >= s.leanStart && cursorLine <= s.leanEnd);
    return containing.sort((a, b) => a.leanEnd - a.leanStart - (b.leanEnd - b.leanStart))[0];
  }, [result, cursorLine]);

  const copy = async () => {
    await navigator.clipboard.writeText(code);
    setCopied(true);
    window.setTimeout(() => setCopied(false), 1500);
  };

  return (
    <div className="lean-view">
      <div className="pane-toolbar">
        <span className="lean-title">Formalization.lean</span>
        {result && (
          <span className={`verdict ${result.verified ? (result.leanOk ? "ok" : "bad") : "unverified"}`}>
            {result.verified ? (result.leanOk ? "Compiles with Lean + Mathlib" : "Has Lean errors") : "Not checked by Lean"}
          </span>
        )}
        <span className="spacer" />
        {result && (
          <>
            <button className="btn small ghost" onClick={copy}>
              {copied ? "Copied" : "Copy"}
            </button>
            {downloadUrl && (
              <a className="btn small ghost" href={downloadUrl} download="Formalization.lean">
                Download
              </a>
            )}
          </>
        )}
      </div>
      {segment && (
        <div className={`segment-bar seg-${segment.status}`}>
          <span className="seg-status">{STATUS_LABEL[segment.status]}</span>
          <span className="seg-label">{segment.label}</span>
          <span className="seg-lines">
            LaTeX {describeTex(segment.texStart, segment.texEnd)}
          </span>
          <span className="spacer" />
          <button className="btn small ghost" onClick={() => onShowSource(segment.texStart, segment.texEnd)}>
            Show in source
          </button>
          <button className="btn small ghost" onClick={() => onShowPdf(segment.texStart, segment.texEnd)}>
            Show in PDF
          </button>
        </div>
      )}
      <div className="lean-editor" ref={host} style={{ display: result ? undefined : "none" }} />
      {!result && (
        <div className="empty-state">
          {running ? (
            <p>The AI is working on the formalization. The Lean file will appear here when it's done.</p>
          ) : (
            <>
              <p>No formalization yet.</p>
              <p className="muted">
                Press <b>Formalize in Lean</b> when your document is ready. The AI translates it into Lean 4 with Mathlib, checks it with the Lean compiler, and
                marks any step it can't verify.
              </p>
            </>
          )}
        </div>
      )}
    </div>
  );
});
