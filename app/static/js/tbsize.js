// Resizing the title block on the sheet: click a box, then drag its corners or edges.
// The round handle outside the top left corner makes the whole thing bigger or smaller.
import { V, BORDER, sheetSize, tbOf, titleBlockCells, tbShown, fmtLength } from './util.js';
import { app, pxToMm } from './core.js';

const MIN_W = 8, MIN_H = 4; // smallest box, mm before the overall size is applied
const clamp = (x, lo, hi) => Math.min(Math.max(lo, hi), Math.max(lo, x));

const boxOf = (L, field) => (field === 'notes' ? L.notes : field === 'tolerances' ? L.tol : L.cells.find((c) => c.key === field));

/** Which sides of a box can be moved. The right and bottom of the title block stay against the border. */
function movable(L, field, b) {
  const more = b.x + b.w < L.all.x + L.all.w - 0.01; // something to the right of it
  return { l: true, t: true, r: more, b: 'row' in b && !b.bottom };
}

const ringAt = (L, k) => [L.all.x - 9 * k, L.all.y - 9 * k];

/** The handle under P while a title block box is selected: { whole } or { field, l, r, t, b }. */
export function tbHandleAt(P) {
  if (app.sel?.type !== 'tb' || !app.sel.field) return null;
  const L = titleBlockCells(app.doc), k = pxToMm();
  const field = app.sel.field, b = boxOf(L, field);
  if (!b) return null;
  if (V.dist(P, ringAt(L, k)) < 10 * k) return { whole: true };
  const on = movable(L, field, b), near = Math.min(6 * k, b.h / 3, b.w / 3), out = 6 * k;
  if (P[0] < b.x - out || P[0] > b.x + b.w + out || P[1] < b.y - out || P[1] > b.y + b.h + out) return null;
  const h = {
    l: on.l && P[0] < b.x + near, r: on.r && P[0] > b.x + b.w - near,
    t: on.t && P[1] < b.y + near, b: on.b && P[1] > b.y + b.h - near,
  };
  return h.l || h.r || h.t || h.b ? { field, ...h } : null;
}

export const tbCursor = (h) => (!h ? '' : h.whole ? 'nwse' : (h.l || h.r) && (h.t || h.b) ? (h.l === h.t ? 'nwse' : 'nesw') : h.l || h.r ? 'ew' : 'ns');

/** Start dragging. Returns move(P), which changes the drawing from how it was at the start. */
export function tbDrag(h, from) {
  const doc = app.doc, L = titleBlockCells(doc), sh = sheetSize(doc);
  const was = { ...structuredClone(tbOf(doc)), scale: L.k }; // as it really is, in case the sheet was too small for more
  const roomW = (sh.w - 2 * BORDER) / L.k, roomH = (sh.h - 2 * BORDER) / L.k;
  if (h.whole) {
    const corner = [sh.w - BORDER, sh.h - BORDER], d0 = V.dist(from, corner);
    const most = Math.min(3, (L.k * roomW * L.k) / L.all.w, (L.k * roomH * L.k) / L.all.h);
    return (P) => {
      let s = (L.k * V.dist(P, corner)) / d0;
      if (Math.abs(s - 1) < 0.015) s = 1; // easy to get back to normal
      doc.tb = { ...was, scale: clamp(s, 0.3, most) };
    };
  }
  return (P) => {
    const t = structuredClone(was);
    const dx = (P[0] - from[0]) / L.k, dy = (P[1] - from[1]) / L.k;
    if (h.l || h.r) moveAcross(t, h.field, !!h.l, dx, roomW);
    if (h.t || h.b) moveDown(t, h.field, !!h.t, dy, roomH);
    doc.tb = t;
  };
}

/** Move the line on one side of a box; only what touches that line changes. */
function moveAcross(t, field, left, d, room) {
  const { rows, blocks } = tbShown(t);
  const row = rows.find((r) => r.boxes.some((b) => b.key === field)), j = row?.boxes.findIndex((b) => b.key === field);
  if (row && !(left && j === 0)) { // between two boxes of a row
    const [a, b] = left ? [row.boxes[j - 1], row.boxes[j]] : [row.boxes[j], row.boxes[j + 1]];
    d = clamp(d, MIN_W - a.w, b.w - MIN_W);
    for (const x of row.boxes) t.cols[row.i][x.j] = x.w;
    t.cols[row.i][a.j] += d; t.cols[row.i][b.j] -= d;
    return;
  }
  // between the notes, the tolerances and the rest, or the left end of it all
  const i = blocks.indexOf(row ? 'mainW' : field === 'notes' ? 'notesW' : 'tolW') + (left ? 0 : 1);
  const least = { notesW: 15, tolW: 20, mainW: t.mainW * Math.max(0, ...rows.flatMap((r) => r.boxes).map((b) => MIN_W / b.w)) };
  const a = blocks[i - 1], b = blocks[i];
  if (!b) return; // the right end stays at the border
  d = clamp(d, a ? least[a] - t[a] : blocks.reduce((s, x) => s + t[x], 0) - room, t[b] - least[b]);
  t[b] -= d;
  if (a) t[a] += d;
}

function moveDown(t, field, top, d, room) {
  const { rows, H } = tbShown(t);
  if (field === 'notes') {
    const h = clamp((t.notesH || H) - d, 10, room);
    t.notesH = Math.abs(h - H) < 1.5 ? null : h; // lines up with the rest when it's close
    return;
  }
  if (field === 'tolerances') {
    const f = clamp(H - d, (H * MIN_H) / Math.min(...t.rows), room) / H;
    t.rows = t.rows.map((r) => r * f);
    return;
  }
  const n = rows.findIndex((r) => r.boxes.some((b) => b.key === field)) + (top ? 0 : 1); // the line above row n
  const a = rows[n - 1]?.i, b = rows[n].i;
  d = clamp(d, n ? MIN_H - t.rows[a] : H - room, t.rows[b] - MIN_H);
  t.rows[b] -= d;
  if (n) t.rows[a] += d;
}

/** Outline and handles of the selected box. drag = the handle being dragged, to show the size. */
export function drawTbHandles(pen, k, drag) {
  if (app.sel?.type !== 'tb' || !app.sel.field) return;
  const L = titleBlockCells(app.doc), b = boxOf(L, app.sel.field), a = L.all, ring = ringAt(L, k);
  if (!b) return; // it is turned off
  pen.rect(b.x, b.y, b.w, b.h, 'tb-sel');
  const on = movable(L, app.sel.field, b), s = 4 * k;
  for (const [x, y, ok] of [[b.x, b.y, true], [b.x + b.w, b.y, true], [b.x, b.y + b.h, true], [b.x + b.w, b.y + b.h, on.r || on.b]]) {
    if (ok) pen.rect(x - s, y - s, 2 * s, 2 * s, 'tb-handle');
  }
  pen.line(ring, [a.x, a.y], 'tb-sel');
  pen.circle(ring, 7 * k, 'tb-handle');
  if (!drag) return;
  const label = drag.whole ? `${Math.round(L.k * 100)}%` : `${fmtLength(b.w, app.doc, 2)} × ${fmtLength(b.h, app.doc, 2)} ${app.doc.units}`;
  const at = drag.whole ? [ring[0] + 14 * k, ring[1]] : [b.x, Math.min(b.y, a.y) - 14 * k];
  pen.text(at, label, 13 * k, 'start', 'middle', 'tb-size', true);
}
