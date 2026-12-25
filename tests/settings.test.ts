import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";

// Settings saved by the app when its folder had another name, read from a temporary data folder.
const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), "lls-moved-"));
const OLD_TECTONIC = String.raw`C:\Users\someone\Documents\project\tools\tectonic\tectonic.exe`;
fs.writeFileSync(path.join(dataDir, "settings.json"), JSON.stringify({ leanProjectPath: "", tectonicPath: OLD_TECTONIC }));
process.env.LLS_DATA_DIR = dataDir;
const { getSettings, isMovedBundledTectonic, isMovedLeanProject, leanProject, updateSettings } = await import("../server/settings.ts");
const { DEFAULT_TECTONIC, LEAN_WORKSPACE } = await import("../server/paths.ts");

test("after the app's folder is renamed, the bundled Tectonic is found where the app now is", () => {
  assert.equal(getSettings().tectonicPath, DEFAULT_TECTONIC);
});

test("only a missing copy of the bundled Tectonic is redirected, never a path the author chose", () => {
  assert.equal(isMovedBundledTectonic(OLD_TECTONIC), true);
  assert.equal(isMovedBundledTectonic(OLD_TECTONIC.replaceAll("\\", "/")), true);
  assert.equal(isMovedBundledTectonic(DEFAULT_TECTONIC), false, "already the current one");
  assert.equal(isMovedBundledTectonic(String.raw`C:\TeX\bin\tectonic.exe`), false, "a custom install");
  assert.equal(isMovedBundledTectonic(""), false);
});

test("the Lean project is the app's own lean-workspace unless Settings name another", () => {
  assert.equal(leanProject({ ...getSettings(), leanProjectPath: "" }), LEAN_WORKSPACE);
  assert.equal(leanProject({ ...getSettings(), leanProjectPath: String.raw`D:\lean\mine` }), String.raw`D:\lean\mine`);
  // Entering the workspace's own path is the same as leaving the field empty.
  assert.equal(updateSettings({ leanProjectPath: LEAN_WORKSPACE }).leanProjectPath, "");
  assert.equal(updateSettings({ leanProjectPath: "  " }).leanProjectPath, "");
});

test("a Lean project moved into the workspace is followed there; one still in place is kept", () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "lls-lean-"));
  const workspace = path.join(root, "lean-workspace");
  const elsewhere = path.join(root, "elsewhere");
  fs.mkdirSync(elsewhere);
  const gone = path.join(root, "Downloads", "lean_sandbox", "first_test");
  // An empty workspace: nothing to follow to, so a missing path stays (and Test Lean says it's missing).
  assert.equal(isMovedLeanProject(gone, workspace), false);
  fs.mkdirSync(path.join(workspace, ".lake", "packages", "mathlib"), { recursive: true });
  fs.writeFileSync(path.join(workspace, "lean-toolchain"), "leanprover/lean4:v4.35.0\n");
  fs.writeFileSync(path.join(workspace, ".lake", "packages", "mathlib", "Mathlib.lean"), "");
  assert.equal(isMovedLeanProject(gone, workspace), true);
  assert.equal(isMovedLeanProject(elsewhere, workspace), false, "a project that is still there");
  assert.equal(isMovedLeanProject("", workspace), false);
  assert.equal(isMovedLeanProject(workspace, workspace), false);
  fs.rmSync(root, { recursive: true, force: true });
});
