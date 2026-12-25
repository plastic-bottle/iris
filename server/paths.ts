import path from "node:path";
import { fileURLToPath } from "node:url";

export const ROOT_DIR = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
export const DATA_DIR = process.env.LLS_DATA_DIR ? path.resolve(process.env.LLS_DATA_DIR) : path.join(ROOT_DIR, "data");
export const PROJECTS_DIR = path.join(DATA_DIR, "projects");
export const SCRATCH_DIR = path.join(DATA_DIR, "scratch");
export const SETTINGS_FILE = path.join(DATA_DIR, "settings.json");
export const CLIENT_DIST_DIR = path.join(ROOT_DIR, "dist", "client");
/** The app's own Lean project with Mathlib, used unless Settings name another. */
export const LEAN_WORKSPACE = path.join(ROOT_DIR, "lean-workspace");
export const DEFAULT_TECTONIC = path.join(
  ROOT_DIR,
  "tools",
  "tectonic",
  process.platform === "win32" ? "tectonic.exe" : "tectonic",
);
