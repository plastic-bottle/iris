import { EditorSelection, EditorState, type Extension } from "@codemirror/state";
import { EditorView, keymap } from "@codemirror/view";
import { forwardRef, useEffect, useImperativeHandle, useRef } from "react";
import { MAIN_FILE } from "../../../shared/flatten.ts";
import { beginDocumentLine } from "../../../shared/preamble.ts";
import type { FileKind, ProjectFile } from "../../../shared/types.ts";
import type { BibEntry } from "../lib/bib.ts";
import { commonExtensions, editingExtensions } from "../lib/cmSetup.ts";
import { latexAutocomplete } from "../lib/latexComplete.ts";
import { latexHighlighting, latexLanguage } from "../lib/latexSyntax.ts";
import { flashLines, markersExtension, setMarkers, type LineMarker } from "../lib/markers.ts";
import { render as renderRich } from "./RichText.tsx";

export { MAIN_FILE };

export interface LatexEditorHandle {
  /** The text of main.tex, whichever file is shown. */
  getText(): string;
  /** The text of a file opened in the editor, or null if it hasn't been opened. */
  textOf(path: string): string | null;
  /** Shows `path`. `text` is needed the first time a file is opened. */
  open(path: string, kind: FileKind, text?: string): void;
  /** Forgets a file (deleted, renamed or replaced), showing main.tex if it was shown. */
  forget(path: string): void;
  /** Scrolls to lines of main.tex, or of `opts.path` if it is open in the editor, and shows that file. */
  reveal(fromLine: number, toLine?: number, opts?: { flash?: boolean; select?: boolean; path?: string }): void;
  /** The file shown and the cursor's line in it. */
  cursor(): { path: string; line: number } | null;
  /** The lines of the selected text in the file shown, or null when nothing is selected. */
  selection(): { path: string; fromLine: number; toLine: number } | null;
  /**
   * Inserts `text` at the cursor of the file shown, in place of the selected text, and focuses the editor.
   * Text of several lines goes on lines of its own.
   */
  insert(text: string): void;
  /** Adds `lines` to the preamble of main.tex, just before \begin{document}; false if it has none. */
  addToPreamble(lines: string[]): boolean;
}

interface Props {
  initialText: string;
  /** Issue and LaTeX-error markers, per file. */
  markers: Record<string, LineMarker[]>;
  bibEntries: BibEntry[];
  files: ProjectFile[];
  /** The current text of the project's .tex files, for completing labels and macros defined elsewhere. */
  texts: Record<string, string>;
  onChange: (path: string, text: string) => void;
  /** Called whenever the editor shows a file, including after `reveal`. */
  onActiveChange: (path: string) => void;
  onSave: () => void;
  onMarkerClick: (id: string) => void;
}

export const LatexEditor = forwardRef<LatexEditorHandle, Props>(function LatexEditor(props, ref) {
  const host = useRef<HTMLDivElement>(null);
  const view = useRef<EditorView | null>(null);
  const cb = useRef(props);
  cb.current = props;
  const flashTimer = useRef<number | undefined>(undefined);
  const extensions = useRef<{ tex: Extension[]; plain: Extension[] } | null>(null);
  /** The file shown in the view; the states of the other open files are kept in `states`. */
  const active = useRef(MAIN_FILE);
  const states = useRef(new Map<string, EditorState>());

  useEffect(() => {
    const save = () => {
      cb.current.onSave();
      return true;
    };
    const keys = keymap.of([
      { key: "Mod-s", preventDefault: true, run: save },
      { key: "Mod-Enter", preventDefault: true, run: save },
    ]);
    const common = [
      ...editingExtensions(),
      ...commonExtensions(),
      EditorView.updateListener.of((u) => {
        if (u.docChanged) cb.current.onChange(active.current, u.state.doc.toString());
      }),
    ];
    const project = {
      bibEntries: () => cb.current.bibEntries,
      files: () => cb.current.files,
      texts: () => cb.current.texts,
      activePath: () => active.current,
    };
    extensions.current = {
      tex: [
        keys,
        ...latexAutocomplete(project),
        ...common,
        latexLanguage,
        latexHighlighting,
        markersExtension({ onClick: (id) => cb.current.onMarkerClick(id), renderHtml: renderRich }),
      ],
      plain: [keys, ...common],
    };
    const v = new EditorView({
      parent: host.current!,
      state: EditorState.create({ doc: props.initialText, extensions: extensions.current.tex }),
    });
    view.current = v;
    return () => {
      v.destroy();
      view.current = null;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // Markers go to the file shown and to the kept states of the other open files.
  useEffect(() => {
    view.current?.dispatch({ effects: setMarkers.of(props.markers[active.current] ?? []) });
    for (const [path, s] of states.current) states.current.set(path, s.update({ effects: setMarkers.of(props.markers[path] ?? []) }).state);
  }, [props.markers]);

  /** Shows an open file; false if it isn't open. */
  const show = (path: string): boolean => {
    const v = view.current;
    if (!v) return false;
    if (path !== active.current) {
      const next = states.current.get(path);
      if (!next) return false;
      states.current.set(active.current, v.state);
      states.current.delete(path);
      v.setState(next);
      active.current = path;
      v.dispatch({ effects: EditorView.scrollIntoView(v.state.selection.main.head, { y: "center" }) });
    }
    cb.current.onActiveChange(path);
    return true;
  };

  const stateOf = (path: string) => (path === active.current ? view.current?.state : states.current.get(path)) ?? null;

  useImperativeHandle(ref, () => ({
    getText: () => stateOf(MAIN_FILE)?.doc.toString() ?? "",
    textOf: (path) => stateOf(path)?.doc.toString() ?? null,
    open(path, kind, text) {
      if (!stateOf(path)) {
        if (text === undefined || !extensions.current) return;
        const created = EditorState.create({ doc: text, extensions: kind === "tex" ? extensions.current.tex : extensions.current.plain });
        states.current.set(path, created.update({ effects: setMarkers.of(cb.current.markers[path] ?? []) }).state);
      }
      if (show(path)) view.current?.focus();
    },
    forget(path) {
      if (path === MAIN_FILE) return;
      if (path === active.current) show(MAIN_FILE);
      states.current.delete(path);
    },
    reveal(fromLine, toLine = fromLine, opts = {}) {
      const v = view.current;
      if (!v || !show(opts.path ?? MAIN_FILE)) return;
      const doc = v.state.doc;
      const a = doc.line(Math.min(Math.max(1, fromLine), doc.lines));
      const b = doc.line(Math.min(Math.max(fromLine, toLine), doc.lines));
      v.dispatch({
        selection: opts.select ? EditorSelection.range(a.from, b.to) : EditorSelection.cursor(a.from),
        effects: [EditorView.scrollIntoView(a.from, { y: "center" }), ...(opts.flash ? [flashLines.of({ from: a.number, to: b.number })] : [])],
      });
      v.focus();
      if (opts.flash) {
        window.clearTimeout(flashTimer.current);
        flashTimer.current = window.setTimeout(() => view.current?.dispatch({ effects: flashLines.of(null) }), 1600);
      }
    },
    cursor() {
      const v = view.current;
      return v ? { path: active.current, line: v.state.doc.lineAt(v.state.selection.main.head).number } : null;
    },
    selection() {
      const v = view.current;
      const sel = v?.state.selection.main;
      if (!v || !sel || sel.empty) return null;
      const doc = v.state.doc;
      const fromLine = doc.lineAt(sel.from).number;
      const end = doc.lineAt(sel.to);
      // A selection that ends at the start of a line doesn't include that line.
      const toLine = sel.to === end.from && end.number > fromLine ? end.number - 1 : end.number;
      return { path: active.current, fromLine, toLine };
    },
    insert(text) {
      const v = view.current;
      if (!v) return;
      const { from, to } = v.state.selection.main;
      const doc = v.state.doc;
      let insert = text;
      if (text.includes("\n")) {
        if (doc.sliceString(doc.lineAt(from).from, from).trim()) insert = "\n" + insert;
        if (doc.sliceString(to, doc.lineAt(to).to).trim()) insert += "\n";
      }
      v.dispatch({
        changes: { from, to, insert },
        selection: EditorSelection.cursor(from + insert.length),
        scrollIntoView: true,
        userEvent: "input.paste",
      });
      v.focus();
    },
    addToPreamble(lines) {
      const s = stateOf(MAIN_FILE);
      const n = s ? beginDocumentLine(s.doc.toJSON()) : -1;
      if (!s || n < 0) return false;
      const spec = { changes: { from: s.doc.line(n + 1).from, insert: lines.map((l) => l + "\n").join("") } };
      if (active.current === MAIN_FILE) view.current!.dispatch(spec);
      else {
        const next = s.update(spec).state;
        states.current.set(MAIN_FILE, next);
        cb.current.onChange(MAIN_FILE, next.doc.toString());
      }
      return true;
    },
  }));

  return <div className="editor-host" ref={host} />;
});
