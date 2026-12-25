// Minimal SyncTeX parser that extracts typeset rows and the source line of each node in them.
// Format reference: the synctex_parser.c sources (record types: { } pages, [ ] vboxes, ( ) hboxes,
// v h void boxes, x k g $ r leaf nodes).
import fs from "node:fs";
import path from "node:path";
import zlib from "node:zlib";
import type { SyncData, SyncRow } from "../../shared/types.ts";

interface Box {
  kind: "v" | "h";
  row: MutableRow | null;
}

interface MutableRow extends SyncRow {
  right: number;
}

const RECORD_RE = /^([[(vhxkg$rf])(\d+),(\d+)(?:,-?\d+)?:(-?\d+),(-?\d+)(?::(-?\d+)(?:,(-?\d+),(-?\d+))?)?/;

/**
 * Maps a source position (the input file as SyncTeX names it, and a line in it) to the line number
 * rows should carry, or null to leave it out.
 */
export type LineMapper = (inputFile: string, line: number) => number | null;

/** By default only main.tex is kept, with its own line numbers. */
const mainOnly: LineMapper = (input, line) => (path.basename(input.replace(/\\/g, "/")).toLowerCase() === "main.tex" ? line : null);

export function readSyncTeX(file: string, mapLine: LineMapper = mainOnly): SyncData | null {
  let text: string;
  try {
    const raw = fs.readFileSync(file);
    text = file.endsWith(".gz") ? zlib.gunzipSync(raw).toString("utf8") : raw.toString("utf8");
  } catch {
    return null;
  }
  return parseSyncTeX(text, mapLine);
}

export function parseSyncTeX(text: string, mapLine: LineMapper = mainOnly): SyncData {
  let unit = 1;
  let mag = 1000;
  let xOffset = 0;
  let yOffset = 0;
  const inputs = new Map<number, string>();
  const lines = text.split(/\r?\n/);

  for (const line of lines) {
    if (line.startsWith("Input:")) {
      const m = /^Input:(\d+):(.*)$/.exec(line);
      if (m) inputs.set(Number(m[1]), m[2]);
    } else if (line.startsWith("Unit:")) unit = Number(line.slice(5)) || 1;
    else if (line.startsWith("Magnification:")) mag = Number(line.slice(14)) || 1000;
    else if (line.startsWith("X Offset:")) xOffset = Number(line.slice(9)) || 0;
    else if (line.startsWith("Y Offset:")) yOffset = Number(line.slice(9)) || 0;
  }

  const lineFor = (tag: number, line: number): number | null => {
    const input = inputs.get(tag);
    return input ? mapLine(input, line) : null;
  };

  const scale = ((unit * mag) / 1000 / 65536) * (72 / 72.27);
  const toX = (v: number) => (v * unit + xOffset) * ((mag / 1000 / 65536) * (72 / 72.27));
  const toY = (v: number) => (v * unit + yOffset) * ((mag / 1000 / 65536) * (72 / 72.27));
  const round = (v: number) => Math.round(v * 100) / 100;

  const rows: MutableRow[] = [];
  const stack: Box[] = [];
  let page = 0;
  let inContent = false;

  const currentRow = (): MutableRow | null => {
    for (let i = stack.length - 1; i >= 0; i--) if (stack[i].row) return stack[i].row;
    return null;
  };

  for (const line of lines) {
    if (!inContent) {
      if (line === "Content:") inContent = true;
      continue;
    }
    if (line.length === 0) continue;
    const c = line[0];
    if (c === "{") {
      page = Number(line.slice(1));
      stack.length = 0;
      continue;
    }
    if (c === "}") {
      stack.length = 0;
      continue;
    }
    if (c === "]" || c === ")") {
      stack.pop();
      continue;
    }
    if (c === "!" || line.startsWith("Postamble")) {
      if (line.startsWith("Postamble")) break;
      continue;
    }
    const m = RECORD_RE.exec(line);
    if (!m) continue;
    const tag = Number(m[2]);
    const srcLine = Number(m[3]);
    const x = toX(Number(m[4]));
    const y = toY(Number(m[5]));
    const w = m[6] !== undefined ? Number(m[6]) * scale : 0;
    const h = m[7] !== undefined ? Number(m[7]) * scale : 0;
    const d = m[8] !== undefined ? Number(m[8]) * scale : 0;

    if (c === "(") {
      const parent = stack[stack.length - 1];
      const isRow = !parent || parent.kind === "v";
      if (isRow && h + d > 0.01 && w > 0.01) {
        const row: MutableRow = { page, x: round(x), y: round(y), w: round(w), h: round(h), d: round(d), lines: [], xs: [], end: round(x + w), right: x + w };
        rows.push(row);
        stack.push({ kind: "h", row });
      } else {
        const row = currentRow();
        const mapped = row ? lineFor(tag, srcLine) : null;
        if (row && mapped !== null) addLeaf(row, mapped, x);
        stack.push({ kind: "h", row: null });
      }
      continue;
    }
    if (c === "[") {
      stack.push({ kind: "v", row: null });
      continue;
    }

    // Leaf records (and void boxes / forms) inside a row.
    const row = currentRow();
    const mapped = row ? lineFor(tag, srcLine) : null;
    if (!row || mapped === null) continue;
    const atRightEdge = x >= row.right - 0.05;
    if (atRightEdge) {
      // \parfillskip-style kerns end at the right edge; the text ends where they start.
      if (c === "k" && w > 0) row.end = round(Math.min(row.end, x - w));
      continue;
    }
    addLeaf(row, mapped, x);
  }

  for (const row of rows) delete (row as Partial<MutableRow>).right;
  return { rows: rows.filter((r) => r.lines.length > 0) };

  function addLeaf(row: MutableRow, srcLine: number, x: number) {
    row.lines.push(srcLine);
    row.xs.push(round(x));
  }
}
