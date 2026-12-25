// CodeMirror extension that highlights line ranges (issues, compile errors, Lean segments),
// with a gutter dot, an optional precise highlight of a quoted excerpt, and hover tooltips.
import { RangeSet, StateEffect, StateField, type Extension, type Range } from "@codemirror/state";
import { Decoration, EditorView, GutterMarker, gutter, hoverTooltip, type DecorationSet } from "@codemirror/view";

export interface LineMarker {
  id: string;
  fromLine: number; // 1-based, inclusive
  toLine: number;
  kind: string; // used in CSS class names: cm-mk-<kind>
  quote?: string;
  title?: string;
  body?: string;
  selected?: boolean;
  /** Lower-priority markers are drawn only in the gutter when a higher one covers the same line. */
  priority?: number;
}

interface Placed {
  from: number;
  to: number;
  marker: LineMarker;
}

interface MarkerState {
  deco: DecorationSet;
  placed: Placed[];
}

export const setMarkers = StateEffect.define<LineMarker[]>();
export const flashLines = StateEffect.define<{ from: number; to: number } | null>();

function build(doc: EditorView["state"]["doc"], markers: LineMarker[]): MarkerState {
  const ranges: Range<Decoration>[] = [];
  const placed: Placed[] = [];
  const total = doc.lines;
  for (const m of markers) {
    const a = Math.min(Math.max(1, m.fromLine), total);
    const b = Math.min(Math.max(a, m.toLine), total);
    const from = doc.line(a).from;
    const to = doc.line(b).to;
    placed.push({ from, to, marker: m });
    const cls = `cm-mk cm-mk-${m.kind}${m.selected ? " cm-mk-selected" : ""}`;
    for (let l = a; l <= b; l++) ranges.push(Decoration.line({ class: cls }).range(doc.line(l).from));
    if (m.quote) {
      const text = doc.sliceString(from, to);
      const idx = findLoose(text, m.quote);
      if (idx) ranges.push(Decoration.mark({ class: `cm-mk-quote cm-mk-quote-${m.kind}` }).range(from + idx[0], from + idx[1]));
    }
  }
  return { deco: Decoration.set(ranges, true), placed };
}

/** Finds `needle` in `hay` ignoring differences in whitespace. Returns [start, end) offsets. */
function findLoose(hay: string, needle: string): [number, number] | null {
  const parts = needle.trim().split(/\s+/).map((p) => p.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"));
  if (!parts.length || !parts[0]) return null;
  const m = new RegExp(parts.join("\\s+")).exec(hay);
  return m ? [m.index, m.index + m[0].length] : null;
}

const markerField = StateField.define<MarkerState>({
  create: () => ({ deco: Decoration.none, placed: [] }),
  update(value, tr) {
    for (const e of tr.effects) if (e.is(setMarkers)) return build(tr.state.doc, e.value);
    if (!tr.docChanged) return value;
    return {
      deco: value.deco.map(tr.changes),
      placed: value.placed.map((p) => ({ ...p, from: tr.changes.mapPos(p.from, 1), to: tr.changes.mapPos(p.to, -1) })),
    };
  },
  provide: (f) => EditorView.decorations.from(f, (v) => v.deco),
});

const flashField = StateField.define<DecorationSet>({
  create: () => Decoration.none,
  update(value, tr) {
    for (const e of tr.effects) {
      if (e.is(flashLines)) {
        if (!e.value) return Decoration.none;
        const doc = tr.state.doc;
        const a = Math.min(Math.max(1, e.value.from), doc.lines);
        const b = Math.min(Math.max(a, e.value.to), doc.lines);
        const ranges: Range<Decoration>[] = [];
        for (let l = a; l <= b; l++) ranges.push(Decoration.line({ class: "cm-flash" }).range(doc.line(l).from));
        return Decoration.set(ranges);
      }
    }
    return tr.docChanged ? value.map(tr.changes) : value;
  },
  provide: (f) => EditorView.decorations.from(f),
});

class DotMarker extends GutterMarker {
  constructor(readonly kind: string, readonly title: string) {
    super();
  }
  eq(other: DotMarker) {
    return other.kind === this.kind && other.title === this.title;
  }
  toDOM() {
    const el = document.createElement("div");
    el.className = `cm-mk-dot cm-mk-dot-${this.kind}`;
    if (this.title) el.title = this.title;
    return el;
  }
}

const markerGutter = gutter({
  class: "cm-mk-gutter",
  markers(view) {
    const { placed } = view.state.field(markerField);
    const byLine = new Map<number, Placed>();
    for (const p of placed) {
      const line = view.state.doc.lineAt(Math.min(p.from, view.state.doc.length)).from;
      const cur = byLine.get(line);
      if (!cur || (p.marker.priority ?? 0) > (cur.marker.priority ?? 0)) byLine.set(line, p);
    }
    const sorted = [...byLine.entries()].sort((a, b) => a[0] - b[0]);
    return RangeSet.of(sorted.map(([pos, p]) => new DotMarker(p.marker.kind, p.marker.title ?? "").range(pos)));
  },
});

export interface MarkerOptions {
  onClick?: (id: string) => void;
  /** Renders tooltip text as HTML (e.g. with math); plain text when omitted. */
  renderHtml?: (text: string) => string;
}

function tooltipFor({ onClick, renderHtml }: MarkerOptions) {
  return hoverTooltip((view, pos) => {
    const { placed } = view.state.field(markerField);
    const hits = placed.filter((p) => pos >= p.from && pos <= p.to && p.marker.title);
    if (!hits.length) return null;
    hits.sort((a, b) => (b.marker.priority ?? 0) - (a.marker.priority ?? 0));
    return {
      pos,
      above: true,
      create() {
        const dom = document.createElement("div");
        dom.className = "cm-mk-tooltip";
        for (const h of hits.slice(0, 3)) {
          const item = document.createElement("div");
          item.className = `cm-mk-tip cm-mk-tip-${h.marker.kind}`;
          const t = document.createElement("div");
          t.className = "cm-mk-tip-title";
          if (renderHtml) t.innerHTML = renderHtml(h.marker.title!);
          else t.textContent = h.marker.title!;
          item.appendChild(t);
          if (h.marker.body) {
            const b = document.createElement("div");
            b.className = "cm-mk-tip-body";
            const body = h.marker.body.length > 500 ? h.marker.body.slice(0, 500) + "…" : h.marker.body;
            if (renderHtml) b.innerHTML = renderHtml(body);
            else b.textContent = body;
            item.appendChild(b);
          }
          if (onClick) {
            item.style.cursor = "pointer";
            item.addEventListener("mousedown", (e) => {
              e.preventDefault();
              onClick(h.marker.id);
            });
          }
          dom.appendChild(item);
        }
        return { dom };
      },
    };
  });
}

export function markersExtension(options: MarkerOptions = {}): Extension {
  return [markerField, flashField, markerGutter, tooltipFor(options)];
}
