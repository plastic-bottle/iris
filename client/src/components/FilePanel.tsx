import { useEffect, useMemo, useRef, useState } from "react";
import type { ProjectFile } from "../../../shared/types.ts";
import { MAIN_FILE } from "./LatexEditor.tsx";

interface Props {
  files: ProjectFile[];
  active: string;
  onOpen: (path: string) => void;
  onNew: () => void;
  onUpload: (files: File[]) => void;
  onRename: (path: string) => void;
  onDelete: (path: string) => void;
  /** A file's or folder's full path on disk, once the project's folder is known. */
  fullPath: ((path: string) => string) | null;
}

/** The right-click menu of a file or folder. */
interface RowMenu {
  path: string;
  folder: boolean;
  x: number;
  y: number;
}

interface Folder {
  name: string;
  path: string;
  folders: Folder[];
  files: ProjectFile[];
}

function buildTree(files: ProjectFile[]): Folder {
  const root: Folder = { name: "", path: "", folders: [], files: [] };
  for (const f of files) {
    const parts = f.path.split("/");
    let dir = root;
    for (const part of parts.slice(0, -1)) {
      const path = dir.path ? `${dir.path}/${part}` : part;
      let next = dir.folders.find((d) => d.name === part);
      if (!next) dir.folders.push((next = { name: part, path, folders: [], files: [] }));
      dir = next;
    }
    dir.files.push(f);
  }
  const sort = (d: Folder) => {
    d.folders.sort((a, b) => a.name.localeCompare(b.name));
    // main.tex first, then alphabetical.
    d.files.sort((a, b) => Number(b.path === MAIN_FILE) - Number(a.path === MAIN_FILE) || a.path.localeCompare(b.path));
    d.folders.forEach(sort);
  };
  sort(root);
  return root;
}

const Icon = ({ d, className }: { d: string; className?: string }) => (
  <svg className={`icon ${className ?? ""}`} width="14" height="14" viewBox="0 0 16 16" aria-hidden="true">
    <path d={d} fill="none" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round" strokeLinejoin="round" />
  </svg>
);
const FILE = "M4 1.75h5.25L12.5 5v9.25H4z M9 1.75V5.25h3.5";
const FOLDER = "M1.75 4.25v8.5h12.5v-7H7.5L6 4.25z";
const PLUS = "M8 3v10 M3 8h10";
const UPLOAD = "M8 10.5V2.5 M4.75 5.75 8 2.5l3.25 3.25 M2.5 10.5v3h11v-3";
const PENCIL = "M10.5 2.5l3 3-8 8H2.5v-3z";
const TRASH = "M3 4.5h10 M6.25 4.5V2.75h3.5V4.5 M4.5 4.5l.75 9h5.5l.75-9";
const COPY = "M5.5 5.5h7v8h-7z M3.5 10.5v-8h7";

export function FilePanel({ files, active, onOpen, onNew, onUpload, onRename, onDelete, fullPath }: Props) {
  const tree = useMemo(() => buildTree(files), [files]);
  const [collapsed, setCollapsed] = useState<Set<string>>(new Set());
  const [dropping, setDropping] = useState(false);
  const [menu, setMenu] = useState<RowMenu | null>(null);
  /** The path just copied, shown briefly. */
  const [copied, setCopied] = useState<string | null>(null);
  const input = useRef<HTMLInputElement>(null);

  useEffect(() => {
    if (!copied) return;
    const t = window.setTimeout(() => setCopied(null), 2000);
    return () => window.clearTimeout(t);
  }, [copied]);

  // The menu closes on a click elsewhere, Escape, or scrolling.
  useEffect(() => {
    if (!menu) return;
    const close = () => setMenu(null);
    const onKey = (e: KeyboardEvent) => e.key === "Escape" && close();
    window.addEventListener("mousedown", close);
    window.addEventListener("keydown", onKey);
    window.addEventListener("blur", close);
    window.addEventListener("wheel", close, { passive: true });
    return () => {
      window.removeEventListener("mousedown", close);
      window.removeEventListener("keydown", onKey);
      window.removeEventListener("blur", close);
      window.removeEventListener("wheel", close);
    };
  }, [menu]);

  const copy = async (text: string) => {
    setMenu(null);
    try {
      await navigator.clipboard.writeText(text);
      setCopied(text);
    } catch {
      // No clipboard access: show it to copy by hand.
      window.prompt("Copy the path:", text);
    }
  };
  const openMenu = (e: React.MouseEvent, path: string, folder: boolean) => {
    e.preventDefault();
    e.stopPropagation();
    // At the pointer, kept inside the window.
    setMenu({ path, folder, x: Math.min(e.clientX, window.innerWidth - 240), y: Math.min(e.clientY, window.innerHeight - 150) });
  };

  const toggle = (path: string) =>
    setCollapsed((c) => {
      const next = new Set(c);
      if (!next.delete(path)) next.add(path);
      return next;
    });

  const renderFolder = (dir: Folder, depth: number): React.ReactNode[] => [
    ...dir.folders.flatMap((d) => [
      <div
        key={`d:${d.path}`}
        className="file-row folder"
        style={{ paddingLeft: 8 + depth * 14 }}
        onClick={() => toggle(d.path)}
        onContextMenu={(e) => openMenu(e, d.path, true)}
      >
        <svg className={`chevron ${collapsed.has(d.path) ? "" : "down"}`} width="10" height="10" viewBox="0 0 12 12" aria-hidden="true">
          <path d="M4 2.5 7.5 6 4 9.5" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round" />
        </svg>
        <Icon d={FOLDER} className="kind-folder" />
        <span className="file-label">{d.name}</span>
      </div>,
      ...(collapsed.has(d.path) ? [] : renderFolder(d, depth + 1)),
    ]),
    ...dir.files.map((f) => {
      const name = f.path.split("/").pop()!;
      const main = f.path === MAIN_FILE;
      return (
        <div
          key={f.path}
          className={`file-row ${f.path === active ? "active" : ""}`}
          style={{ paddingLeft: 20 + depth * 14 }}
          onClick={() => onOpen(f.path)}
          onContextMenu={(e) => openMenu(e, f.path, false)}
          title={`${f.path} · ${formatSize(f.size)}`}
        >
          <Icon d={FILE} className={`kind-${f.kind}`} />
          <span className={`file-label ${main ? "main" : ""}`}>{name}</span>
          <span className="file-actions">
            <button
              className="file-action"
              title={`Copy its path (${f.path}); right-click for the full path`}
              onClick={(e) => {
                e.stopPropagation();
                void copy(f.path);
              }}
            >
              <Icon d={COPY} />
            </button>
            {!main && (
              <>
                <button
                  className="file-action"
                  title="Rename or move"
                  onClick={(e) => {
                    e.stopPropagation();
                    onRename(f.path);
                  }}
                >
                  <Icon d={PENCIL} />
                </button>
                <button
                  className="file-action"
                  title="Delete"
                  onClick={(e) => {
                    e.stopPropagation();
                    onDelete(f.path);
                  }}
                >
                  <Icon d={TRASH} />
                </button>
              </>
            )}
          </span>
        </div>
      );
    }),
  ];

  return (
    <div
      className={`file-panel ${dropping ? "dropping" : ""}`}
      onDragOver={(e) => {
        if (!e.dataTransfer.types.includes("Files")) return;
        e.preventDefault();
        setDropping(true);
      }}
      onDragLeave={(e) => {
        if (!e.currentTarget.contains(e.relatedTarget as Node)) setDropping(false);
      }}
      onDrop={(e) => {
        e.preventDefault();
        setDropping(false);
        if (e.dataTransfer.files.length) onUpload([...e.dataTransfer.files]);
      }}
    >
      <div className="file-panel-head">
        <span>Files</span>
        <span className="spacer" />
        <button className="btn small ghost icon" title="New file" onClick={onNew}>
          <Icon d={PLUS} />
        </button>
        <button className="btn small ghost icon" title="Upload files (or drop them here)" onClick={() => input.current?.click()}>
          <Icon d={UPLOAD} />
        </button>
        <input
          ref={input}
          type="file"
          multiple
          hidden
          onChange={(e) => {
            if (e.target.files?.length) onUpload([...e.target.files]);
            e.target.value = "";
          }}
        />
      </div>
      <div className="file-tree">{renderFolder(tree, 0)}</div>
      {dropping && <div className="drop-hint">Drop files to add them to the project</div>}
      {copied && (
        <div className="copy-note" title={copied}>
          Copied <code>{copied}</code>
        </div>
      )}
      {menu && (
        <div className="menu file-menu" style={{ left: menu.x, top: menu.y }} onMouseDown={(e) => e.stopPropagation()}>
          <button className="menu-item" onClick={() => void copy(menu.path)}>
            <span>Copy path</span>
            <span className="menu-detail">{menu.path}</span>
          </button>
          <button className="menu-item" disabled={!fullPath} onClick={() => fullPath && void copy(fullPath(menu.path))}>
            Copy full path
          </button>
          {!menu.folder && menu.path !== MAIN_FILE && (
            <>
              <div className="menu-sep" />
              <button
                className="menu-item"
                onClick={() => {
                  setMenu(null);
                  onRename(menu.path);
                }}
              >
                Rename or move…
              </button>
              <button
                className="menu-item danger"
                onClick={() => {
                  setMenu(null);
                  onDelete(menu.path);
                }}
              >
                Delete…
              </button>
            </>
          )}
        </div>
      )}
    </div>
  );
}

export function formatSize(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(bytes < 10 * 1024 ? 1 : 0)} KB`;
  return `${(bytes / 1024 / 1024).toFixed(1)} MB`;
}
