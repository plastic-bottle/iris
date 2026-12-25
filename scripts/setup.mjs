// One-time setup: downloads a portable Tectonic (LaTeX engine) binary into tools/tectonic.
// Usage: npm run setup            (skips if already present)
//        npm run setup -- --force (re-download)
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

const TECTONIC_VERSION = "0.17.0";
const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const toolsDir = path.join(root, "tools", "tectonic");
const exeName = process.platform === "win32" ? "tectonic.exe" : "tectonic";
const exePath = path.join(toolsDir, exeName);

function assetName() {
  const arch = process.arch === "arm64" ? "aarch64" : "x86_64";
  switch (process.platform) {
    case "win32":
      return `tectonic-${TECTONIC_VERSION}-${arch}-pc-windows-msvc.zip`;
    case "darwin":
      return `tectonic-${TECTONIC_VERSION}-${arch}-apple-darwin.tar.gz`;
    case "linux":
      return `tectonic-${TECTONIC_VERSION}-${arch}-unknown-linux-musl.tar.gz`;
    default:
      throw new Error(`Unsupported platform ${process.platform}; install tectonic manually and set its path in Settings.`);
  }
}

async function main() {
  const force = process.argv.includes("--force");
  if (fs.existsSync(exePath) && !force) {
    console.log(`Tectonic already installed at ${exePath}`);
    return;
  }
  const asset = assetName();
  const url = `https://github.com/tectonic-typesetting/tectonic/releases/download/tectonic%40${TECTONIC_VERSION}/${encodeURIComponent(asset)}`;
  console.log(`Downloading ${url}`);
  const res = await fetch(url, { redirect: "follow" });
  if (!res.ok) throw new Error(`Download failed: HTTP ${res.status}`);
  const buf = Buffer.from(await res.arrayBuffer());
  fs.mkdirSync(toolsDir, { recursive: true });
  const archive = path.join(os.tmpdir(), asset);
  fs.writeFileSync(archive, buf);
  // bsdtar (bundled with Windows 10+, macOS) and GNU tar both handle these archives.
  execFileSync("tar", ["-xf", archive, "-C", toolsDir], { stdio: "inherit" });
  fs.rmSync(archive, { force: true });
  if (process.platform !== "win32") fs.chmodSync(exePath, 0o755);
  const version = execFileSync(exePath, ["--version"], { encoding: "utf8" }).trim();
  console.log(`Installed ${version} at ${exePath}`);
}

main().catch((err) => {
  console.error(err.message ?? err);
  process.exit(1);
});
