import { useEffect, useState } from "react";
import type { Effort, Settings } from "../../../shared/types.ts";
import { api, type AppStatus } from "../api.ts";

interface Props {
  status: AppStatus;
  notice?: string | null;
  onClose: () => void;
  onSaved: () => void;
}

const EFFORTS: Array<{ id: Effort; label: string }> = [
  { id: "low", label: "Low — fastest, cheapest" },
  { id: "medium", label: "Medium" },
  { id: "high", label: "High — recommended" },
  { id: "xhigh", label: "Extra high" },
  { id: "max", label: "Max — most thorough, most expensive" },
];

export function SettingsDialog({ status, notice, onClose, onSaved }: Props) {
  const s = status.settings;
  const [apiKey, setApiKey] = useState("");
  const [clearKey, setClearKey] = useState(false);
  const known = status.models.some((m) => m.id === s.model);
  const [modelChoice, setModelChoice] = useState(known ? s.model : "custom");
  const [customModel, setCustomModel] = useState(known ? "" : s.model);
  const [effort, setEffort] = useState<Effort>(s.effort);
  const [maxChecks, setMaxChecks] = useState(String(s.maxLeanChecks));
  const [reuse, setReuse] = useState(s.reusePrevious);
  const [cacheDoc, setCacheDoc] = useState(s.cacheDocument);
  const [suggestions, setSuggestions] = useState(s.reviewSuggestions !== false);
  const [leanPath, setLeanPath] = useState(s.leanProjectPath);
  const [tectonic, setTectonic] = useState(s.tectonicPath);
  const [autoCompile, setAutoCompile] = useState(s.autoCompile);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [leanTest, setLeanTest] = useState<{ running: boolean; ok?: boolean; message?: string }>({ running: false });

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") onClose();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [onClose]);

  const save = async () => {
    setSaving(true);
    setError(null);
    try {
      const patch: Partial<Settings> = {
        model: modelChoice === "custom" ? customModel : modelChoice,
        effort,
        maxLeanChecks: Number(maxChecks) || s.maxLeanChecks,
        reusePrevious: reuse,
        cacheDocument: cacheDoc,
        reviewSuggestions: suggestions,
        leanProjectPath: leanPath,
        tectonicPath: tectonic,
        autoCompile,
      };
      if (apiKey.trim()) patch.apiKey = apiKey.trim();
      else if (clearKey) patch.apiKey = "";
      await api.saveSettings(patch);
      onSaved();
      onClose();
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setSaving(false);
    }
  };

  const testLean = async () => {
    setLeanTest({ running: true });
    try {
      if (leanPath !== s.leanProjectPath) await api.saveSettings({ leanProjectPath: leanPath });
      const r = await api.testLean();
      setLeanTest({ running: false, ok: r.ok, message: r.message + (r.durationMs ? ` (${(r.durationMs / 1000).toFixed(1)}s)` : "") });
      onSaved();
    } catch (err) {
      setLeanTest({ running: false, ok: false, message: (err as Error).message });
    }
  };

  return (
    <div className="modal-backdrop" onMouseDown={onClose}>
      <div className="modal" onMouseDown={(e) => e.stopPropagation()}>
        <h2>Settings</h2>
        {notice && <div className="banner info">{notice}</div>}

        <section>
          <h3>AI model</h3>
          <label className="field">
            <span>Anthropic API key</span>
            <input
              type="password"
              autoComplete="off"
              placeholder={s.apiKeySet ? `Key saved (${s.apiKeyHint}) — type to replace` : "sk-ant-…"}
              value={apiKey}
              onChange={(e) => setApiKey(e.target.value)}
            />
            <small className="muted">
              {s.apiKeyFromEnv
                ? "Currently using the ANTHROPIC_API_KEY environment variable."
                : "Stored locally in data/settings.json and only sent to the Anthropic API."}{" "}
              {s.apiKeySet && !s.apiKeyFromEnv && (
                <label className="inline">
                  <input type="checkbox" checked={clearKey} onChange={(e) => setClearKey(e.target.checked)} /> Remove saved key
                </label>
              )}
            </small>
          </label>
          <div className="row">
            <label className="field">
              <span>Model</span>
              <select value={modelChoice} onChange={(e) => setModelChoice(e.target.value)}>
                {status.models.map((m) => (
                  <option key={m.id} value={m.id}>
                    {m.label}
                  </option>
                ))}
                <option value="custom">Other model id…</option>
              </select>
              {modelChoice === "custom" && (
                <input placeholder="model id" value={customModel} onChange={(e) => setCustomModel(e.target.value)} />
              )}
            </label>
            <label className="field">
              <span>Effort</span>
              <select value={effort} onChange={(e) => setEffort(e.target.value as Effort)}>
                {EFFORTS.map((x) => (
                  <option key={x.id} value={x.id}>
                    {x.label}
                  </option>
                ))}
              </select>
            </label>
          </div>
          <div className="row">
            <label className="field">
              <span>Lean checks per run</span>
              <input type="number" min={1} max={200} value={maxChecks} onChange={(e) => setMaxChecks(e.target.value)} />
              <small className="muted">Caps how many times the AI may run Lean, which bounds the time and usage of a run.</small>
            </label>
            <label className="field checkbox">
              <input type="checkbox" checked={reuse} onChange={(e) => setReuse(e.target.checked)} />
              <span>Start from the previous formalization when re-running (faster and cheaper after small edits)</span>
            </label>
          </div>
          <label className="field checkbox">
            <input type="checkbox" checked={cacheDoc} onChange={(e) => setCacheDoc(e.target.checked)} />
            <span>
              Keep the document cached between runs, for an hour
              <small className="muted">
                Runs on the unchanged document, such as one section after another, then reread it from the cache: quicker, and cheaper after the
                first. Keeping it for an hour costs more than the usual five minutes, so a run that isn't followed by another costs a little more (about $0.09 for a 20-page paper on Opus 5.5).
              </small>
            </span>
          </label>
          <label className="field checkbox">
            <input type="checkbox" checked={suggestions} onChange={(e) => setSuggestions(e.target.checked)} />
            <span>
              Suggest fixes in review comments
              <small className="muted">Off: a review says what is wrong and why, but not how to fix it, so you can work out the fix yourself.</small>
            </span>
          </label>
        </section>

        <section>
          <h3>Lean</h3>
          <label className="field">
            <span>Lean project with Mathlib</span>
            <input value={leanPath} onChange={(e) => setLeanPath(e.target.value)} placeholder="lean-workspace, in the app's folder" />
            <small className="muted">
              Leave empty to use the app's own <code>lean-workspace</code> folder, or enter the path of another built Lake project that requires Mathlib (it needs{" "}
              <code>lean-toolchain</code> and <code>.lake/packages/mathlib</code>). The app only reads it.
            </small>
          </label>
          <div className="row align-center">
            <button className="btn small" onClick={testLean} disabled={leanTest.running}>
              {leanTest.running ? "Testing… (the first run loads Mathlib, up to a minute)" : "Test Lean"}
            </button>
            {leanTest.message && <span className={leanTest.ok ? "ok-text" : "error-text"}>{leanTest.message}</span>}
          </div>
        </section>

        <section>
          <h3>LaTeX</h3>
          <label className="field">
            <span>Tectonic executable</span>
            <input value={tectonic} onChange={(e) => setTectonic(e.target.value)} />
          </label>
          <label className="field checkbox">
            <input type="checkbox" checked={autoCompile} onChange={(e) => setAutoCompile(e.target.checked)} />
            <span>Recompile automatically when you pause typing</span>
          </label>
        </section>

        {error && <div className="banner error">{error}</div>}
        <div className="modal-actions">
          <button className="btn ghost" onClick={onClose}>
            Cancel
          </button>
          <button className="btn primary" onClick={save} disabled={saving}>
            {saving ? "Saving…" : "Save"}
          </button>
        </div>
      </div>
    </div>
  );
}
