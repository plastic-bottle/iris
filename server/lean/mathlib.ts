// A lightweight declaration index over the Mathlib (and Lean core) sources, used by the
// `search_mathlib` tool. It is built lazily on first use and kept in memory.
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

interface Decl {
  name: string;
  lower: string;
  sig: string;
  file: string;
  line: number;
}

const DECL_RE =
  /^(?:@\[[^\]]*\]\s*)?(?:(?:private|protected|noncomputable|nonrec|partial|unsafe|scoped)\s+)*(theorem|lemma|def|abbrev|instance|structure|class|inductive)\s+([^\s:({[⦃]+)/;

const ADDITIVE: Array<[RegExp, string]> = [
  [/prod/g, "sum"],
  [/Prod(?=[A-Z_.]|$)/g, "Sum"],
  [/mul/g, "add"],
  [/Mul/g, "Add"],
  [/one/g, "zero"],
  [/One/g, "Zero"],
  [/inv/g, "neg"],
  [/Inv/g, "Neg"],
  [/div/g, "sub"],
  [/Div/g, "Sub"],
  [/pow/g, "nsmul"],
  [/∏/g, "∑"],
];

function additiveName(name: string): string {
  let out = name;
  for (const [re, rep] of ADDITIVE) out = out.replace(re, rep);
  return out;
}

let index: Decl[] | null = null;
let building: Promise<Decl[]> | null = null;
let indexedProject = "";

export function mathlibIndexReady(): boolean {
  return index !== null;
}

export function buildMathlibIndex(projectPath: string): Promise<Decl[]> {
  if (index && indexedProject === projectPath) return Promise.resolve(index);
  if (building && indexedProject === projectPath) return building;
  indexedProject = projectPath;
  building = new Promise<Decl[]>((resolve) => {
    // Defer so the caller's event loop work (e.g. starting an API request) goes first.
    setImmediate(() => {
      const decls: Decl[] = [];
      const roots: Array<[string, string]> = [
        [path.join(projectPath, ".lake", "packages", "mathlib"), "Mathlib"],
        [path.join(projectPath, ".lake", "packages", "batteries"), "Batteries"],
      ];
      const toolchain = readToolchain(projectPath);
      if (toolchain) roots.push([path.join(toolchain, "src", "lean"), "Init"]);
      for (const [base, sub] of roots) walk(path.join(base, sub), base, decls);
      index = decls;
      building = null;
      resolve(decls);
    });
  });
  return building;
}

function readToolchain(projectPath: string): string | null {
  try {
    const tc = fs.readFileSync(path.join(projectPath, "lean-toolchain"), "utf8").trim();
    const dir = path.join(os.homedir(), ".elan", "toolchains", tc.replace("/", "--").replace(":", "---"));
    return fs.existsSync(dir) ? dir : null;
  } catch {
    return null;
  }
}

function walk(dir: string, base: string, out: Decl[]) {
  let entries: fs.Dirent[];
  try {
    entries = fs.readdirSync(dir, { withFileTypes: true });
  } catch {
    return;
  }
  for (const e of entries) {
    const p = path.join(dir, e.name);
    if (e.isDirectory()) walk(p, base, out);
    else if (e.name.endsWith(".lean")) indexFile(p, path.relative(base, p).replace(/\\/g, "/"), out);
  }
}

function indexFile(file: string, rel: string, out: Decl[]) {
  let text: string;
  try {
    text = fs.readFileSync(file, "utf8");
  } catch {
    return;
  }
  const lines = text.split("\n");
  const scopes: Array<{ kind: "namespace" | "section"; name: string }> = [];
  let inBlockComment = 0;
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    if (inBlockComment > 0 || line.startsWith("/-")) {
      inBlockComment += (line.match(/\/-/g) ?? []).length - (line.match(/-\//g) ?? []).length;
      if (inBlockComment < 0) inBlockComment = 0;
      continue;
    }
    if (line.startsWith("namespace ")) {
      scopes.push({ kind: "namespace", name: line.slice(10).trim() });
      continue;
    }
    if (line.startsWith("section") || line.startsWith("noncomputable section")) {
      scopes.push({ kind: "section", name: line.replace(/^(noncomputable )?section\s*/, "").trim() });
      continue;
    }
    if (line.startsWith("end")) {
      if (/^end(\s|$)/.test(line)) scopes.pop();
      continue;
    }
    const m = DECL_RE.exec(line);
    if (!m) continue;
    let name = m[2];
    if (name.startsWith("_root_.")) name = name.slice(7);
    else {
      const ns = scopes.filter((s) => s.kind === "namespace").map((s) => s.name);
      if (ns.length) name = `${ns.join(".")}.${name}`;
    }
    // Signature: this line plus continuation lines up to `:=` / `where` / `|`.
    let sig = line.trim();
    for (let j = i + 1; j < Math.min(i + 6, lines.length) && !/:=|\bwhere\b/.test(sig); j++) {
      const next = lines[j];
      if (!/^\s/.test(next) || next.trim().startsWith("|")) break;
      sig += " " + next.trim();
    }
    sig = sig.replace(/\s*:=.*$/, "").replace(/\s+/g, " ").slice(0, 320);
    out.push({ name, lower: name.toLowerCase(), sig, file: rel, line: i + 1 });

    // `@[to_additive]` generates an additive copy (prod -> sum, mul -> add, ...).
    const attr = (lines[i - 1] ?? "") + " " + line;
    const ta = /@\[[^\]]*to_additive(?:\s+\(attr\s*:=[^)]*\))?\s*([A-Za-z_][\w.']*)?/.exec(attr);
    if (ta && !/to_additive\s+existing/.test(attr)) {
      const short = ta[1] && !["existing", "self"].includes(ta[1]) ? ta[1] : additiveName(name.split(".").pop()!);
      const nsPrefix = name.includes(".") ? additiveName(name.slice(0, name.lastIndexOf(".") + 1)) : "";
      const addName = short.includes(".") ? short : nsPrefix + short;
      if (addName !== name) {
        out.push({ name: addName, lower: addName.toLowerCase(), sig: `(additive version of ${name}) ${additiveName(sig)}`, file: rel, line: i + 1 });
      }
    }
  }
}

export interface SearchHit {
  name: string;
  sig: string;
  location: string;
}

export async function searchMathlib(projectPath: string, query: string, limit = 15): Promise<SearchHit[]> {
  const decls = await buildMathlibIndex(projectPath);
  const terms = query
    .toLowerCase()
    .split(/[\s,]+/)
    .filter(Boolean)
    .slice(0, 8);
  if (terms.length === 0) return [];
  const scored: Array<[number, Decl]> = [];
  for (const d of decls) {
    let score = 0;
    let ok = true;
    for (const t of terms) {
      if (d.lower === t || d.lower.endsWith("." + t)) score += 100;
      else if (d.lower.includes(t)) score += 10;
      else if (d.sig.toLowerCase().includes(t)) score += 2;
      else {
        ok = false;
        break;
      }
    }
    if (!ok) continue;
    score -= d.name.length / 20;
    if (d.file.startsWith("Mathlib/Deprecated")) score -= 50;
    scored.push([score, d]);
  }
  scored.sort((a, b) => b[0] - a[0]);
  return scored.slice(0, Math.max(1, Math.min(limit, 40))).map(([, d]) => ({
    name: d.name,
    sig: d.sig,
    location: `${d.file}:${d.line}`,
  }));
}
