import { diffArrays } from "diff";

export interface MappedLine {
  line: number;
  /** The original line was edited or deleted. */
  changed: boolean;
  /** It was deleted, with nothing written in its place (so it maps to where it was). */
  deleted?: boolean;
}

export interface LineMap {
  identity: boolean;
  map(line: number): MappedLine;
  /** `deleted`: every line of the range was deleted, with nothing written in its place. */
  mapRange(start: number, end: number): { start: number; end: number; changed: boolean; deleted: boolean };
}

const IDENTITY: LineMap = {
  identity: true,
  map: (line) => ({ line, changed: false }),
  mapRange: (start, end) => ({ start, end, changed: false, deleted: false }),
};

/** Maps 1-based line numbers of `oldText` to the corresponding lines of `newText`. */
export function buildLineMap(oldText: string | null | undefined, newText: string | null | undefined): LineMap {
  if (oldText == null || newText == null || oldText === newText) return IDENTITY;
  const a = oldText.split(/\r?\n/);
  const b = newText.split(/\r?\n/);
  const mapping: MappedLine[] = new Array(a.length + 2);
  let i = 1;
  let j = 1;
  const parts = diffArrays(a, b);
  parts.forEach((part, p) => {
    const n = part.count ?? part.value.length;
    if (part.added) {
      j += n;
    } else if (part.removed) {
      // An edit is lines removed next to lines added; removed lines alone were deleted.
      const deleted = !parts[p - 1]?.added && !parts[p + 1]?.added;
      for (let k = 0; k < n; k++) mapping[i + k] = { line: Math.min(j, b.length), changed: true, deleted };
      i += n;
    } else {
      for (let k = 0; k < n; k++) mapping[i + k] = { line: j + k, changed: false };
      i += n;
      j += n;
    }
  });
  const map = (line: number): MappedLine => {
    if (line < 1) return { line: 1, changed: true };
    if (line > a.length) return { line: b.length, changed: true };
    return mapping[line] ?? { line: Math.min(line, b.length), changed: true };
  };
  return {
    identity: false,
    map,
    mapRange(start, end) {
      const s = map(start);
      const e = map(end);
      // Lines inserted inside the range also count as a change.
      let changed = s.changed || e.changed || e.line - s.line !== end - start;
      for (let l = start + 1; l < end && !changed; l++) changed = map(l).changed;
      let deleted = true;
      for (let l = start; l <= end && deleted; l++) deleted = map(l).deleted === true;
      return { start: s.line, end: Math.max(s.line, e.line), changed, deleted };
    },
  };
}
