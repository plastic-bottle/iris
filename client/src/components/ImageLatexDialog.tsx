import { useEffect, useRef, useState } from "react";
import type { ImageLatex } from "../../../shared/types.ts";
import { imageIn, prepareImage, type PreparedImage } from "../lib/image.ts";
import { Elapsed } from "./CompileLog.tsx";
import { formatCost, formatDuration } from "./labels.ts";
import { RichText } from "./RichText.tsx";

/** Where Insert puts the LaTeX: the file shown in the editor, the cursor's line, and whether that's in the preamble. */
export interface InsertTarget {
  path: string;
  line: number;
  inPreamble: boolean;
}

interface Props {
  /** Closing only hides it, so a conversion can go on and its result is still there when it opens again. */
  open: boolean;
  target: InsertTarget | null;
  /** The author's instructions for the AI, saved as they type, so they're there next time. */
  note: string;
  onNoteChange: (note: string) => void;
  onConvert: (image: PreparedImage, note: string, signal: AbortSignal) => Promise<ImageLatex>;
  /** Inserts `latex` at the cursor and adds `packages` to the preamble. */
  onInsert: (latex: string, packages: string[]) => void;
  /** Whether a conversion is running (for the Tools button). */
  onBusy: (busy: boolean) => void;
  onClose: () => void;
}

/** Tools ▸ LaTeX from screenshot: paste, drop or choose an image, and the AI writes LaTeX for it. */
export function ImageLatexDialog({ open, target, note, onNoteChange, onConvert, onInsert, onBusy, onClose }: Props) {
  const [image, setImage] = useState<PreparedImage | null>(null);
  const [reading, setReading] = useState(false);
  const [converting, setConverting] = useState<{ started: number; abort: AbortController } | null>(null);
  const [result, setResult] = useState<ImageLatex | null>(null);
  /** The result's LaTeX, as the author edited it. */
  const [latex, setLatex] = useState("");
  const [addPackages, setAddPackages] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [dragging, setDragging] = useState(false);
  const [copied, setCopied] = useState(false);
  const fileInput = useRef<HTMLInputElement>(null);
  const convertingRef = useRef(converting);
  convertingRef.current = converting;

  useEffect(() => onBusy(converting !== null), [converting, onBusy]);
  // Closing the project stops a conversion.
  useEffect(() => () => convertingRef.current?.abort.abort(), []);

  const take = async (file: File | null) => {
    if (!file) return;
    setReading(true);
    setError(null);
    try {
      const prepared = await prepareImage(file);
      convertingRef.current?.abort.abort();
      setConverting(null);
      setImage(prepared);
      setResult(null);
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setReading(false);
    }
  };
  const takeRef = useRef(take);
  takeRef.current = take;

  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") onClose();
    };
    // A pasted image, wherever the focus is in the dialog; pasted text goes where it normally would.
    const onPaste = (e: ClipboardEvent) => {
      const file = imageIn(e.clipboardData);
      if (!file) return;
      e.preventDefault();
      void takeRef.current(file);
    };
    window.addEventListener("keydown", onKey);
    window.addEventListener("paste", onPaste);
    return () => {
      window.removeEventListener("keydown", onKey);
      window.removeEventListener("paste", onPaste);
    };
  }, [open, onClose]);

  const convert = async () => {
    if (!image || converting) return;
    const run = { started: Date.now(), abort: new AbortController() };
    setConverting(run);
    setError(null);
    try {
      const r = await onConvert(image, note, run.abort.signal);
      setResult(r);
      setLatex(r.latex);
      setAddPackages(true);
    } catch (err) {
      if (!run.abort.signal.aborted) setError((err as Error).message);
    } finally {
      setConverting((c) => (c === run ? null : c));
    }
  };
  const cancel = () => {
    converting?.abort.abort();
    setConverting(null);
  };
  const copy = async () => {
    try {
      await navigator.clipboard.writeText(latex);
      setCopied(true);
      window.setTimeout(() => setCopied(false), 1500);
    } catch {
      // The clipboard is unavailable; the LaTeX can still be selected and copied by hand.
    }
  };
  const insert = () => onInsert(latex, result && addPackages ? result.packages : []);

  const scaled = image && (image.width !== image.originalWidth || image.height !== image.originalHeight);
  const fileName = target?.path.split("/").pop();
  return (
    <div
      className="modal-backdrop"
      style={open ? undefined : { display: "none" }}
      onMouseDown={onClose}
      // A dropped image anywhere here is taken (and never opened by the browser in place of the app).
      onDragOver={(e) => {
        e.preventDefault();
        setDragging(true);
      }}
      onDragLeave={(e) => {
        if (e.target === e.currentTarget) setDragging(false);
      }}
      onDrop={(e) => {
        e.preventDefault();
        e.stopPropagation();
        setDragging(false);
        void take(imageIn(e.dataTransfer));
      }}
    >
      <div className="modal image-latex-dialog" onMouseDown={(e) => e.stopPropagation()}>
        <h2>LaTeX from screenshot</h2>
        <div
          className={`image-drop ${dragging ? "dragging" : ""} ${image ? "has-image" : ""}`}
          tabIndex={0}
          onClick={() => !image && fileInput.current?.click()}
          onKeyDown={(e) => {
            if ((e.key === "Enter" || e.key === " ") && !image) fileInput.current?.click();
          }}
        >
          {reading ? (
            <span className="muted">
              <span className="spinner small" /> Reading the image…
            </span>
          ) : image ? (
            <img src={image.url} alt="The screenshot to write in LaTeX" />
          ) : (
            <div className="image-drop-hint">
              <b>Paste a screenshot</b> (Ctrl+V), drop an image here, or click to choose a file.
              <div className="muted small">A formula, part of a paper or a book, slides, handwritten notes…</div>
            </div>
          )}
        </div>
        <input
          ref={fileInput}
          type="file"
          accept="image/*"
          hidden
          onChange={(e) => {
            void take(e.target.files?.[0] ?? null);
            e.target.value = "";
          }}
        />
        {image && (
          <div className="image-meta muted small">
            {image.width}×{image.height}
            {scaled ? ` (scaled down from ${image.originalWidth}×${image.originalHeight})` : ""} · Paste or drop another to replace it, or{" "}
            <button className="link-button" onClick={() => fileInput.current?.click()}>
              choose a file
            </button>
            .
          </div>
        )}
        <textarea
          className="image-note"
          rows={2}
          placeholder="Instructions for the AI (optional, kept for next time). For example: only the theorems; use align* for displays."
          value={note}
          onChange={(e) => onNoteChange(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === "Enter" && (e.ctrlKey || e.metaKey)) void convert();
          }}
        />
        <div className="image-actions">
          {converting ? (
            <>
              <span className="spinner small" /> Writing LaTeX… <Elapsed since={converting.started} />
              <button className="btn small ghost" onClick={cancel}>
                Cancel
              </button>
              <span className="muted small">You can close this and open it again from Tools.</span>
            </>
          ) : (
            <>
              <button className={`btn ${result ? "" : "primary"}`} disabled={!image} onClick={() => void convert()}>
                {result ? "Convert again" : "Convert to LaTeX"}
              </button>
              <span className="muted small">
                {image ? "Ctrl+Enter in the note. The AI also reads your preamble, to use your macros and environments." : "Add an image first."}
              </span>
            </>
          )}
        </div>
        {error && (
          <div className="banner error">
            <b>No LaTeX this time:</b> {error}
          </div>
        )}
        {result && (
          <div className="image-result">
            <textarea
              className="image-latex"
              spellCheck={false}
              rows={Math.min(16, Math.max(3, latex.split("\n").length + 1))}
              value={latex}
              onChange={(e) => setLatex(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === "Enter" && (e.ctrlKey || e.metaKey)) {
                  e.preventDefault();
                  insert();
                }
              }}
            />
            {result.packages.length > 0 && (
              <label className="toggle image-packages">
                <input type="checkbox" checked={addPackages} onChange={(e) => setAddPackages(e.target.checked)} /> Also add{" "}
                {result.packages.map((p) => (
                  <code key={p}>{`\\usepackage{${p}}`}</code>
                ))}{" "}
                to the preamble
              </label>
            )}
            {result.notes && <RichText className="image-notes" text={result.notes} />}
            {result.compiles === false && <div className="small error-text">This LaTeX still has errors with your preamble.</div>}
            {target?.inPreamble && (
              <div className="banner warn">
                The cursor is in the preamble. Close this, click in the editor where the LaTeX should go, and open it again from <b>Tools</b>.
              </div>
            )}
            <div className="image-actions">
              <span className="muted small">
                {formatDuration(result.stats.durationMs)} · {formatCost(result.stats.costUsd)}
              </span>
              <span className="spacer" />
              <button className="btn" onClick={() => void copy()}>
                {copied ? "Copied" : "Copy"}
              </button>
              <button className="btn primary" disabled={!latex.trim() || !target} onClick={insert} title="Ctrl+Enter in the LaTeX">
                {target ? `Insert at line ${target.line} of ${fileName}` : "Insert"}
              </button>
            </div>
          </div>
        )}
        <div className="modal-actions">
          <button className="btn ghost" onClick={onClose}>
            Close
          </button>
        </div>
      </div>
    </div>
  );
}
