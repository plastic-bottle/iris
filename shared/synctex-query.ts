// Forward (source -> PDF) and reverse (PDF -> source) lookups over parsed SyncTeX rows.
//
// SyncTeX records a node for each inter-word glue, kern and math boundary, tagged with the source
// line it came from. The text *before* a glue node belongs to that glue's line (a word and the
// space typed after it come from the same source line), so the stretch of row between consecutive
// nodes is attributed to the later node's line. Text after the last node belongs to the last
// node's line.
import type { SyncData, SyncRow } from "./types.ts";

export interface PdfRect {
  page: number;
  x: number;
  y: number; // top, in PDF points from the top of the page
  w: number;
  h: number;
}

function rowIntervals(row: SyncRow, match: (line: number) => boolean): Array<[number, number]> {
  const out: Array<[number, number]> = [];
  const n = row.lines.length;
  let prev = row.x;
  for (let k = 0; k <= n; k++) {
    const line = k < n ? row.lines[k] : row.lines[n - 1];
    const x1 = k < n ? row.xs[k] : Math.max(row.end, prev);
    if (match(line) && x1 > prev + 0.01) {
      const last = out[out.length - 1];
      if (last && prev - last[1] < 0.5) last[1] = Math.max(last[1], x1);
      else out.push([prev, x1]);
    }
    prev = Math.max(prev, x1);
  }
  return out;
}

/** Rectangles covering the typeset output of source lines `start..end` (inclusive). */
export function rectsForLines(data: SyncData, start: number, end: number): PdfRect[] {
  const rects: PdfRect[] = [];
  const match = (l: number) => l >= start && l <= end;
  for (const row of data.rows) {
    if (!row.lines.some(match)) continue;
    const top = row.y - Math.max(row.h, 6);
    const bottom = row.y + Math.max(row.d, 2);
    for (const [x0, x1] of rowIntervals(row, match)) {
      rects.push({ page: row.page, x: x0 - 1, y: top - 1, w: Math.max(x1 - x0, 3) + 2, h: bottom - top + 2 });
    }
  }
  return mergeRects(rects);
}

/** Merges rectangles on the same visual line that touch or overlap horizontally. */
function mergeRects(rects: PdfRect[]): PdfRect[] {
  const out: PdfRect[] = [];
  for (const r of rects) {
    const prev = out.find(
      (o) =>
        o.page === r.page &&
        Math.abs(o.y - r.y) < 1 &&
        Math.abs(o.h - r.h) < 1 &&
        r.x <= o.x + o.w + 1 &&
        o.x <= r.x + r.w + 1,
    );
    if (prev) {
      const x0 = Math.min(prev.x, r.x);
      const x1 = Math.max(prev.x + prev.w, r.x + r.w);
      prev.x = x0;
      prev.w = x1 - x0;
    } else out.push({ ...r });
  }
  // Nested rows (fractions, sub/superscripts) produce rectangles inside a display's rectangle.
  // The tolerance absorbs the minimum height given to short rows.
  const tol = 3;
  const contains = (a: PdfRect, b: PdfRect) =>
    a !== b &&
    a.page === b.page &&
    b.x >= a.x - tol &&
    b.y >= a.y - tol &&
    b.x + b.w <= a.x + a.w + tol &&
    b.y + b.h <= a.y + a.h + tol &&
    b.w * b.h <= a.w * a.h;
  return out.filter((r) => !out.some((o) => contains(o, r) && !(contains(r, o) && out.indexOf(r) < out.indexOf(o))));
}

/** Source line of the text at a point on a page, or null if nothing typeset is near it. */
export function lineAt(data: SyncData, page: number, x: number, y: number): number | null {
  let best: SyncRow | null = null;
  let bestDist = Infinity;
  for (const row of data.rows) {
    if (row.page !== page) continue;
    const top = row.y - row.h;
    const bottom = row.y + row.d;
    const dy = y < top ? top - y : y > bottom ? y - bottom : 0;
    const dx = x < row.x ? row.x - x : x > row.x + row.w ? x - (row.x + row.w) : 0;
    const dist = dy * 4 + dx; // prefer rows on the same visual line
    if (dist < bestDist) {
      bestDist = dist;
      best = row;
    }
  }
  if (!best || bestDist > 80) return null;
  for (let k = 0; k < best.xs.length; k++) {
    if (best.xs[k] >= x) return best.lines[k];
  }
  return best.lines[best.lines.length - 1];
}
