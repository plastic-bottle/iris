import fs from "node:fs";
import path from "node:path";
import type { Effort, PublicSettings, Settings } from "../shared/types.ts";
import { DATA_DIR, DEFAULT_TECTONIC, LEAN_WORKSPACE, ROOT_DIR, SETTINGS_FILE } from "./paths.ts";

const EFFORTS: Effort[] = ["low", "medium", "high", "xhigh", "max"];

function defaults(): Settings {
  return {
    apiKey: "",
    model: "claude-opus-5-5",
    effort: "high",
    maxLeanChecks: 30,
    reusePrevious: true,
    cacheDocument: false,
    leanProjectPath: "",
    tectonicPath: DEFAULT_TECTONIC,
    autoCompile: true,
    reviewSuggestions: true,
    imageNote: "",
  };
}

/** The Lean project in use: the one Settings name, or the app's own `lean-workspace`. */
export function leanProject(s: Settings = getSettings()): string {
  return s.leanProjectPath || LEAN_WORKSPACE;
}

/**
 * Whether a saved Lean project path should give way to the app's own workspace: the path is gone
 * (the project was moved into `lean-workspace`, say) and the workspace has Mathlib.
 */
export function isMovedLeanProject(p: string, workspace: string = LEAN_WORKSPACE): boolean {
  return !!p && path.resolve(p) !== path.resolve(workspace) && !fs.existsSync(p) && isMathlibProject(workspace);
}

export function isMathlibProject(dir: string): boolean {
  return (
    fs.existsSync(path.join(dir, "lean-toolchain")) &&
    fs.existsSync(path.join(dir, ".lake", "packages", "mathlib", "Mathlib.lean"))
  );
}

/** Whether `p` is the bundled Tectonic of a folder the app has moved from: it ends like ours and is gone. */
export function isMovedBundledTectonic(p: string): boolean {
  const norm = (s: string) => s.replace(/[\\/]+/g, "/").toLowerCase();
  const tail = norm(path.relative(ROOT_DIR, DEFAULT_TECTONIC));
  return norm(p) !== norm(DEFAULT_TECTONIC) && norm(p).endsWith("/" + tail) && !fs.existsSync(p);
}

let cached: Settings | null = null;

export function getSettings(): Settings {
  if (cached) return cached;
  let stored: Partial<Settings> = {};
  let firstRun = false;
  try {
    stored = JSON.parse(fs.readFileSync(SETTINGS_FILE, "utf8").replace(/^﻿/, ""));
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === "ENOENT") firstRun = true;
    // A file that exists but doesn't parse is left alone (it may hold the user's API key).
    else console.error(`Could not read ${SETTINGS_FILE}; using defaults until it is fixed:`, (err as Error).message);
  }
  const merged = { ...defaults(), ...stored };
  // The bundled Tectonic was saved with the app folder's path; if the folder was renamed or moved, follow it.
  if (isMovedBundledTectonic(merged.tectonicPath)) merged.tectonicPath = DEFAULT_TECTONIC;
  // A Lean project elsewhere that has since been moved into the app's folder: use it there.
  if (isMovedLeanProject(merged.leanProjectPath)) merged.leanProjectPath = "";
  if (firstRun) saveSettings(merged);
  cached = merged;
  return merged;
}

export function saveSettings(s: Settings): void {
  fs.mkdirSync(DATA_DIR, { recursive: true });
  fs.writeFileSync(SETTINGS_FILE, JSON.stringify(s, null, 2));
  cached = s;
}

export function updateSettings(patch: Partial<Settings>): Settings {
  const current = getSettings();
  const next: Settings = { ...current };
  if (typeof patch.apiKey === "string") next.apiKey = patch.apiKey.trim();
  if (typeof patch.model === "string" && patch.model.trim()) next.model = patch.model.trim();
  if (patch.effort && EFFORTS.includes(patch.effort)) next.effort = patch.effort;
  if (typeof patch.maxLeanChecks === "number" && Number.isFinite(patch.maxLeanChecks)) {
    next.maxLeanChecks = Math.max(1, Math.min(200, Math.round(patch.maxLeanChecks)));
  }
  if (typeof patch.reusePrevious === "boolean") next.reusePrevious = patch.reusePrevious;
  if (typeof patch.cacheDocument === "boolean") next.cacheDocument = patch.cacheDocument;
  if (typeof patch.leanProjectPath === "string") {
    // The app's own workspace is the default; saving its path is the same as leaving the field empty.
    const p = patch.leanProjectPath.trim();
    next.leanProjectPath = p && path.resolve(p) === path.resolve(LEAN_WORKSPACE) ? "" : p;
  }
  if (typeof patch.tectonicPath === "string") next.tectonicPath = patch.tectonicPath.trim() || DEFAULT_TECTONIC;
  if (typeof patch.autoCompile === "boolean") next.autoCompile = patch.autoCompile;
  if (typeof patch.reviewSuggestions === "boolean") next.reviewSuggestions = patch.reviewSuggestions;
  if (typeof patch.imageNote === "string") next.imageNote = patch.imageNote.slice(0, 4000);
  saveSettings(next);
  return next;
}

export function publicSettings(s: Settings = getSettings()): PublicSettings {
  const { apiKey, ...rest } = s;
  const envKey = process.env.ANTHROPIC_API_KEY ?? "";
  const key = apiKey || envKey;
  return {
    ...rest,
    apiKeySet: key.length > 0,
    apiKeyHint: key ? `…${key.slice(-4)}` : "",
    apiKeyFromEnv: !apiKey && envKey.length > 0,
  };
}
