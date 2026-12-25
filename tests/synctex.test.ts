import assert from "node:assert/strict";
import { test } from "node:test";
import { parseSyncTeX } from "../server/latex/synctex.ts";
import { lineAt, rectsForLines } from "../shared/synctex-query.ts";

// 1pt = 65536sp * 72.27/72; use round numbers of TeX points for readability.
const pt = (v: number) => Math.round(v * 65536 * (72.27 / 72));

// One page with a vbox holding three rows:
//  row A (baseline 100pt): words from line 7, then line 8 (paragraph ends with a parfillskip kern)
//  row B (baseline 120pt): a display whose nested fraction rows are all line 9
//  row C (baseline 140pt): text from an \input file (tag 2) that must be ignored
const SYNCTEX = `SyncTeX Version:1
Input:1:/tmp/proj/main.tex
Input:2:/tmp/proj/other.tex
Output:pdf
Magnification:1000
Unit:1
X Offset:0
Y Offset:0
Content:
!100
{1
[1,10:${pt(72)},${pt(700)}:${pt(400)},${pt(600)},0
(1,8:${pt(72)},${pt(100)}:${pt(400)},${pt(8)},${pt(2)}
g1,7:${pt(110)},${pt(100)}
g1,7:${pt(130)},${pt(100)}
g1,8:${pt(160)},${pt(100)}
g1,8:${pt(200)},${pt(100)}
k1,9:${pt(472)},${pt(100)}:${pt(200)}
g1,9:${pt(472)},${pt(100)}
)
(1,9:${pt(200)},${pt(120)}:${pt(80)},${pt(10)},${pt(8)}
[1,9:${pt(200)},${pt(120)}:${pt(20)},${pt(10)},${pt(8)}
(1,9:${pt(200)},${pt(114)}:${pt(20)},${pt(4)},0
x1,9:${pt(205)},${pt(114)}
)
]
x1,9:${pt(240)},${pt(120)}
)
(2,3:${pt(72)},${pt(140)}:${pt(400)},${pt(8)},${pt(2)}
g2,3:${pt(100)},${pt(140)}
)
]
}1
Postamble:
Count:12
`;

const close = (a: number, b: number, eps = 0.05) => Math.abs(a - b) <= eps;

test("parses rows, keeps only main.tex nodes, and converts to PDF points", () => {
  const data = parseSyncTeX(SYNCTEX);
  // Row C has only nodes from other.tex, so it is dropped.
  assert.equal(data.rows.length, 3);
  const a = data.rows[0];
  assert.equal(a.page, 1);
  assert.ok(close(a.x, 72));
  assert.ok(close(a.y, 100));
  assert.deepEqual(a.lines, [7, 7, 8, 8]);
  // The parfillskip kern at the right edge marks where the text ends: 472 - 200.
  assert.ok(close(a.end, 272));
});

test("rectsForLines covers the text of a line range", () => {
  const data = parseSyncTeX(SYNCTEX);
  const rects = rectsForLines(data, 8, 8);
  assert.equal(rects.length, 1);
  const r = rects[0];
  // Text of line 8 starts after the last line-7 glue (130pt) and ends where the row's text ends (272pt).
  assert.ok(close(r.x, 129, 0.1), `x=${r.x}`);
  assert.ok(close(r.x + r.w, 273, 0.1), `x1=${r.x + r.w}`);
  assert.ok(r.y < 100 && r.y + r.h > 100, "covers the baseline");
});

test("rectsForLines merges nested display rows into the display's rectangle", () => {
  const data = parseSyncTeX(SYNCTEX);
  const rects = rectsForLines(data, 9, 9);
  assert.equal(rects.length, 1);
  assert.ok(close(rects[0].x, 199, 0.1));
});

test("lineAt maps a point back to the source line of the word under it", () => {
  const data = parseSyncTeX(SYNCTEX);
  assert.equal(lineAt(data, 1, 120, 99), 7); // between the two line-7 glues
  assert.equal(lineAt(data, 1, 150, 99), 8); // after the last line-7 glue: a line-8 word
  assert.equal(lineAt(data, 1, 250, 99), 8); // trailing text of the paragraph
  assert.equal(lineAt(data, 1, 230, 121), 9); // inside the display
  assert.equal(lineAt(data, 2, 100, 100), null); // no such page
});

test("with a line mapper, rows from included files carry combined-document lines", () => {
  // main.tex lines 1-20 are combined lines 1-20 except that other.tex's lines start at combined line 30.
  const data = parseSyncTeX(SYNCTEX, (input, line) => (input.endsWith("other.tex") ? 29 + line : input.endsWith("main.tex") ? line : null));
  assert.equal(data.rows.length, 4);
  assert.deepEqual(data.rows[3].lines, [32]);
  assert.deepEqual(data.rows[0].lines, [7, 7, 8, 8]);
});
