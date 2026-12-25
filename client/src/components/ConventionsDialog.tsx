import { useEffect, useRef, useState } from "react";
import { RichText } from "./RichText.tsx";

interface Props {
  conventions: string[];
  onClose: () => void;
  /** Saves the list; rejects with a message if it couldn't be saved. */
  onSave: (conventions: string[]) => Promise<void>;
}

/** Edits the project's conventions: what the AI takes as settled in every review and formalization. */
export function ConventionsDialog({ conventions, onClose, onSave }: Props) {
  // An empty row at the end is where a new convention goes.
  const [rows, setRows] = useState<string[]>([...conventions, ""]);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const list = useRef<HTMLDivElement>(null);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") onClose();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [onClose]);

  const set = (i: number, value: string) =>
    setRows((r) => {
      const next = r.map((v, k) => (k === i ? value : v));
      return next[next.length - 1].trim() ? [...next, ""] : next;
    });
  const remove = (i: number) => setRows((r) => (r.length > 1 ? r.filter((_, k) => k !== i) : [""]));

  const save = async () => {
    setSaving(true);
    setError(null);
    try {
      await onSave(rows.map((r) => r.trim()).filter(Boolean));
      onClose();
    } catch (err) {
      setError((err as Error).message);
      setSaving(false);
    }
  };

  return (
    <div className="modal-backdrop" onMouseDown={onClose}>
      <div className="modal conventions-dialog" onMouseDown={(e) => e.stopPropagation()}>
        <h2>Conventions</h2>
        <p className="muted small">
          What the AI takes as settled in every review and formalization of this project, so it doesn't raise them as notes. Write math as{" "}
          <code>$...$</code>. For example: <code>{"$\\mathbb{N} = \\{1, 2, 3, \\dots\\}$"}</code>, <code>log is the natural logarithm</code>,{" "}
          <code>{"$\\subset$ allows equality"}</code>.
        </p>
        <div className="conventions-list" ref={list}>
          {rows.map((r, i) => (
            <div key={i} className="convention-row">
              <input
                value={r}
                placeholder={i === rows.length - 1 ? "Add a convention…" : ""}
                autoFocus={i === rows.length - 1}
                onChange={(e) => set(i, e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === "Enter") {
                    e.preventDefault();
                    list.current?.querySelectorAll("input")[i + 1]?.focus();
                  }
                }}
              />
              {r.includes("$") && <RichText className="convention-preview" text={r} />}
              {i < rows.length - 1 && (
                <button className="btn small ghost" title="Remove" onClick={() => remove(i)}>
                  ✕
                </button>
              )}
            </div>
          ))}
        </div>
        <p className="muted small">They apply from the next run. Notes the AI raised about them before stay until then; you can ignore them.</p>
        {error && <div className="banner error">{error}</div>}
        <div className="modal-actions">
          <button className="btn ghost" onClick={onClose}>
            Cancel
          </button>
          <button className="btn primary" onClick={() => void save()} disabled={saving}>
            Save
          </button>
        </div>
      </div>
    </div>
  );
}
