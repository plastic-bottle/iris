import { useEffect, useRef, useState } from "react";
import type { CompileResult, ProjectInfo, RunKind, ScopeRequest } from "../../../shared/types.ts";
import type { AppStatus } from "../api.ts";
import type { ScopeChoice } from "../lib/scopes.ts";
import { ReviewMark } from "./ReviewMark.tsx";

export type { ScopeChoice };

export interface ScopeOptions {
  /** The text selected in the editor, if any. */
  selection: ScopeChoice | null;
  sections: ScopeChoice[];
  /** For a review: the part the last review read (unless it read the whole document), to review it again. */
  last?: ScopeChoice | null;
}

/** Closes a popup menu when the user clicks outside it. */
function useClickOutside(open: boolean, close: () => void) {
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!open) return;
    const onDown = (e: MouseEvent) => {
      if (!ref.current?.contains(e.target as Node)) close();
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") close();
    };
    window.addEventListener("mousedown", onDown);
    window.addEventListener("keydown", onKey);
    return () => {
      window.removeEventListener("mousedown", onDown);
      window.removeEventListener("keydown", onKey);
    };
  }, [open, close]);
  return ref;
}

interface Props {
  projects: ProjectInfo[];
  current: ProjectInfo | null;
  status: AppStatus | null;
  compiling: boolean;
  compile: CompileResult | null;
  saveState: "saved" | "saving" | "dirty" | "error";
  /** The kind of AI run in progress, if any. */
  running: RunKind | null;
  onSelectProject: (id: string) => void;
  onNewProject: () => void;
  onRenameProject: () => void;
  /** Opens the project's conventions (what the AI takes as settled). */
  onConventions: () => void;
  onDeleteProject: () => void;
  onCompile: () => void;
  /** Formalizes or reviews the whole document, or only the part `scope` names. */
  onRun: (kind: RunKind, scope?: ScopeRequest) => void;
  /** The parts that can be worked on on their own; read when a menu opens. */
  getScopeOptions: (kind: RunKind) => ScopeOptions;
  onSettings: () => void;
  /** Tools ▸ LaTeX from screenshot; `imageBusy` while it is writing LaTeX. */
  onLatexFromImage: () => void;
  imageBusy: boolean;
}

/** The Tools ▾ menu: helpers that aren't runs on the document. */
function ToolsMenu(props: { disabled: boolean; imageBusy: boolean; onLatexFromImage: () => void }) {
  const [open, setOpen] = useState(false);
  const ref = useClickOutside(open, () => setOpen(false));
  return (
    <div className="tools-menu" ref={ref}>
      <button className="btn" disabled={props.disabled} onClick={() => setOpen((v) => !v)}>
        {props.imageBusy && <span className="spinner small" />}
        Tools <span className="caret">▾</span>
      </button>
      {open && (
        <div className="menu">
          <button
            className="menu-item"
            onClick={() => {
              setOpen(false);
              props.onLatexFromImage();
            }}
          >
            <span>LaTeX from screenshot…</span>
            <span className="menu-detail">
              {props.imageBusy ? "Writing LaTeX…" : "Paste an image of a formula, a page or handwriting; the AI writes the LaTeX."}
            </span>
          </button>
        </div>
      )}
    </div>
  );
}

/** A button that runs the AI on the whole document, with a ▾ menu to choose a part instead. */
function RunButton(props: {
  label: string;
  busyLabel: string;
  glyph?: string;
  primary?: boolean;
  title: string;
  partTitle: string;
  note: string;
  busy: boolean;
  disabled: boolean;
  getScopeOptions: () => ScopeOptions;
  onRun: (scope?: ScopeRequest) => void;
}) {
  const [menu, setMenu] = useState<ScopeOptions | null>(null);
  const ref = useClickOutside(menu !== null, () => setMenu(null));
  const run = (scope?: ScopeRequest) => {
    setMenu(null);
    props.onRun(scope);
  };
  const cls = `btn${props.primary ? " primary" : ""}`;
  return (
    <div className={`run-split${props.primary ? " primary" : ""}`} ref={ref}>
      <button className={cls} onClick={() => run()} disabled={props.disabled} title={props.title}>
        {props.busy ? <span className={`spinner small${props.primary ? " light" : ""}`} /> : props.glyph && <span className="lean-glyph">{props.glyph}</span>}
        {props.busy ? props.busyLabel : props.label}
      </button>
      <button
        className={`${cls} split-caret`}
        disabled={props.disabled}
        title={props.partTitle}
        aria-label={props.partTitle}
        onClick={() => setMenu((m) => (m ? null : props.getScopeOptions()))}
      >
        ▾
      </button>
      {menu && (
        <div className="menu run-menu">
          {menu.last && (
            <>
              <div className="menu-section">
                Last reviewed <kbd className="menu-key">Ctrl+Shift+Enter</kbd>
              </div>
              <button className="menu-item last-reviewed" onClick={() => menu.last && run(menu.last.request)} title="Review it again (Ctrl+Shift+Enter)">
                <span className="menu-label">{menu.last.label}</span>
                <span className="menu-detail">{menu.last.detail}</span>
                {menu.last.review && <ReviewMark status={menu.last.review} />}
              </button>
              <div className="menu-sep" />
            </>
          )}
          <button className="menu-item" onClick={() => run()}>
            Whole document
          </button>
          <button
            className="menu-item"
            disabled={!menu.selection}
            onClick={() => menu.selection && run(menu.selection.request)}
            title={menu.selection ? undefined : "Select text in the editor first"}
          >
            <span>Selected text</span>
            <span className="menu-detail">{menu.selection ? menu.selection.detail : "select text in the editor first"}</span>
          </button>
          <div className="menu-sep" />
          <div className="menu-section">Sections</div>
          {menu.sections.length ? (
            menu.sections.map((s, i) => (
              <button key={i} className="menu-item" style={{ paddingLeft: 12 + Math.max(0, (s.level ?? 2) - 1) * 14 }} onClick={() => run(s.request)}>
                <span className="menu-label">{s.label}</span>
                <span className="menu-detail">{s.detail}</span>
                {s.review && <ReviewMark status={s.review} />}
              </button>
            ))
          ) : (
            <div className="menu-empty">The document has no \section headings.</div>
          )}
          <div className="menu-note">{props.note}</div>
        </div>
      )}
    </div>
  );
}

export function TopBar(props: Props) {
  const [menuOpen, setMenuOpen] = useState(false);
  const menuRef = useClickOutside(menuOpen, () => setMenuOpen(false));

  const errors = props.compile?.diagnostics.filter((d) => d.severity === "error").length ?? 0;
  const lean = props.status?.lean;

  return (
    <header className="topbar">
      <div className="brand">
        <span className="logo">∀</span>
        <span className="brand-name">Iris</span>
      </div>

      <div className="project-menu" ref={menuRef}>
        <button className="btn ghost project-button" onClick={() => setMenuOpen((v) => !v)}>
          {props.current?.name ?? "Select a project"} <span className="caret">▾</span>
        </button>
        {menuOpen && (
          <div className="menu">
            <div className="menu-section">Projects</div>
            {props.projects.map((p) => (
              <button
                key={p.id}
                className={`menu-item ${p.id === props.current?.id ? "active" : ""}`}
                onClick={() => {
                  setMenuOpen(false);
                  props.onSelectProject(p.id);
                }}
              >
                {p.name}
              </button>
            ))}
            <div className="menu-sep" />
            <button
              className="menu-item"
              onClick={() => {
                setMenuOpen(false);
                props.onNewProject();
              }}
            >
              New project…
            </button>
            {props.current && (
              <>
                <button
                  className="menu-item"
                  onClick={() => {
                    setMenuOpen(false);
                    props.onRenameProject();
                  }}
                >
                  Rename…
                </button>
                <button
                  className="menu-item"
                  onClick={() => {
                    setMenuOpen(false);
                    props.onConventions();
                  }}
                >
                  Conventions…
                </button>
                <button
                  className="menu-item danger"
                  onClick={() => {
                    setMenuOpen(false);
                    props.onDeleteProject();
                  }}
                >
                  Delete…
                </button>
              </>
            )}
          </div>
        )}
      </div>

      <span className={`save-state ${props.saveState}`}>
        {props.saveState === "saving" ? "Saving…" : props.saveState === "dirty" ? "Edited" : props.saveState === "error" ? "Save failed" : "Saved"}
      </span>

      <span className="spacer" />

      <ToolsMenu disabled={!props.current} imageBusy={props.imageBusy} onLatexFromImage={props.onLatexFromImage} />
      <button className="btn" onClick={props.onCompile} disabled={!props.current} title="Compile (Ctrl+S)">
        {props.compiling ? <span className="spinner small" /> : errors > 0 ? <span className="dot dot-error" /> : null}
        Compile
      </button>
      <RunButton
        label="Review"
        busyLabel="Reviewing…"
        title="Have the AI read the whole document and comment on problems, without Lean. Quick, but nothing is checked. Ctrl+Shift+Enter reviews again what the last review read."
        partTitle="Review only part of the document"
        note="A part is reviewed with the rest of the document as context. Comments on other parts from earlier reviews are kept."
        busy={props.running === "review"}
        disabled={!props.current || props.running !== null}
        getScopeOptions={() => props.getScopeOptions("review")}
        onRun={(scope) => props.onRun("review", scope)}
      />
      <RunButton
        label="Formalize in Lean"
        busyLabel="Formalizing…"
        glyph="⊢"
        primary
        title="Send the whole document to the AI to formalize it in Lean"
        partTitle="Formalize only part of the document"
        note="A part is formalized with the rest of the document as context. Results it uses from elsewhere are assumed, and work on other parts from earlier runs is kept."
        busy={props.running === "formalize"}
        disabled={!props.current || props.running !== null}
        getScopeOptions={() => props.getScopeOptions("formalize")}
        onRun={(scope) => props.onRun("formalize", scope)}
      />

      <span className={`lean-status ${lean?.available ? "ok" : "off"}`} title={lean?.message ?? ""}>
        <span className="dot" /> {lean?.available ? "Lean ready" : "Lean not configured"}
      </span>
      <button className="btn ghost icon" title="Settings" onClick={props.onSettings}>
        ⚙
      </button>
    </header>
  );
}
