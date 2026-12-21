// Things that sit on the sheet rather than in a view: notes, balloons, symbols and tables, most with an optional arrow.
import { V, BORDER, sheetSize, titleBlockCells, fmtLength } from './util.js';
import { toSheet, dirToSheet } from './place.js';
import { textW, drawText, GDT, FORM_ONLY } from './lettering.js';
import { noteText } from './holes.js';

/** Annotation types placed by a spot on the sheet (a.at, mm) instead of a view. */
export const MARKS = ['note', 'gdt', 'finish', 'datum', 'balloon', 'revtag', 'partslist', 'revtable'];
export const isMark = (a) => MARKS.includes(a.type);

const boxOf = (x, y, w, h) => ({ x0: x, y0: y, x1: x + w, y1: y + h });

/** Where an arrow points, on the sheet. from = middle of the thing it starts at. Null if its target can't be shown. */
function leaderTarget(a, doc, rt, allHits, from) {
  const l = a.leader;
  if (!l) return null;
  if (l.at) return l.at; // a bare spot on the sheet
  if (l.anno) { // the nearest edge of a dimension's text
    let best = null, bd = Infinity;
    for (const b of allHits?.[l.anno]?.boxes || []) {
      const q = [Math.max(b.x0 - 0.8, Math.min(from[0], b.x1 + 0.8)), Math.max(b.y0 - 0.5, Math.min(from[1], b.y1 + 0.5))];
      const dd = V.dist(q, from);
      if (dd < bd) { bd = dd; best = q; }
    }
    return best;
  }
  const v = doc.views.find((x) => x.id === l.view);
  return v && v.page === doc.page && rt.data(v) ? toSheet(v, l.p) : null;
}

/** Arrow from the side of a box of text, with a short flat piece at the text. */
function boxLeader(pen, a, doc, rt, hit, allHits, x, y, w, h, lineY) {
  const tgt = leaderTarget(a, doc, rt, allHits, [x + w / 2, y + h / 2]);
  if (!tgt) return;
  const left = tgt[0] < x + w / 2;
  const start = [left ? x - 1 : x + w + 1, lineY];
  const knee = [start[0] + (left ? -3 : 3), lineY];
  pen.poly([start, knee, tgt], 'thin');
  hit.segs.push([start, knee], [knee, tgt]);
  pen.arrow(tgt, V.sub(tgt, knee));
}

function drawNote(pen, a, doc, rt, hit, allHits) {
  const h = a.h || doc.textHeight;
  const lines = noteText(a, doc).split('\n');
  const w = Math.max(...lines.map((l) => textW(l, h)), 2), H = lines.length * h * 1.5;
  const [x, y] = a.at;
  lines.forEach((l, i) => drawText(pen, [x, y + i * h * 1.5], l, h, 'start', 'top'));
  hit.boxes.push(boxOf(x, y, w, H));
  boxLeader(pen, a, doc, rt, hit, allHits, x, y, w, H, y + h * 0.75);
}

// ------------------------------------------------------------------ GD&T
function drawGdt(pen, a, doc, rt, hit, allHits) {
  const h = a.h || doc.textHeight, H = h * 2;
  const [x, y] = a.at;
  let W = 0;
  a.rows.forEach((r, i) => {
    const cy = y + H * i + H / 2;
    const noRefs = FORM_ONLY.includes(r.sym);
    const cells = [
      { w: H * 1.1, draw: (c) => drawText(pen, [c, cy], GDT[r.sym][0], h * 1.35) },
      `${r.dia ? 'Ø' : ''}${fmtLength(r.tol, { ...doc, fmt: { ...doc.fmt, dual: false } }, r.prec ?? null)}${{ M: 'Ⓜ', L: 'Ⓛ' }[r.mod] || ''}`,
      ...(noRefs ? [] : (r.refs || []).filter((d) => d.l).map((d) => `${d.l}${{ M: 'Ⓜ', L: 'Ⓛ' }[d.mod] || ''}`)),
    ];
    let cx = x;
    for (const c of cells) {
      const w = c.w || Math.max(H, textW(c, h) + h);
      pen.poly([[cx, y + H * i], [cx + w, y + H * i], [cx + w, y + H * (i + 1)], [cx, y + H * (i + 1)]], 'thin', true);
      if (c.draw) c.draw(cx + w / 2); else drawText(pen, [cx + w / 2, cy], c, h);
      cx += w;
    }
    W = Math.max(W, cx - x);
  });
  const tall = H * a.rows.length;
  hit.boxes.push(boxOf(x, y, W, tall));
  boxLeader(pen, a, doc, rt, hit, allHits, x, y, W, tall, y + H / 2);
}

function drawDatum(pen, a, doc, rt, hit, allHits) {
  const h = a.h || doc.textHeight, s = h; // half the box
  const c = a.at;
  pen.poly([[c[0] - s, c[1] - s], [c[0] + s, c[1] - s], [c[0] + s, c[1] + s], [c[0] - s, c[1] + s]], 'thin', true);
  drawText(pen, c, a.letter, h);
  hit.boxes.push(boxOf(c[0] - s, c[1] - s, 2 * s, 2 * s));
  const tgt = leaderTarget(a, doc, rt, allHits, c);
  if (!tgt) return;
  // the triangle stands square on the surface, on the side the box is
  let n = V.norm(V.sub(c, tgt));
  if (a.leader.t) {
    const p = V.perp(dirToSheet(a.leader.t));
    n = V.norm(V.dot(p, V.sub(c, tgt)) < 0 ? V.mul(p, -1) : p);
  }
  const H = h * 0.9, apex = V.add(tgt, V.mul(n, H));
  pen.arrow(apex, n, H, H * 0.6);
  const k = V.sub(apex, c), m = Math.max(Math.abs(k[0]), Math.abs(k[1]));
  if (m > s) { const b = V.add(c, V.mul(k, s / m)); pen.line(b, apex, 'thin'); hit.segs.push([b, apex]); }
  hit.segs.push([apex, tgt]);
}

// ------------------------------------------------------------------ surface finish
const RA = [[2000, 50], [1000, 25], [500, 12.5], [250, 6.3], [125, 3.2], [63, 1.6], [32, 0.8], [16, 0.4], [8, 0.2], [4, 0.1], [2, 0.05], [1, 0.025]];

/** Roughness in the drawing's units: µin with inches, µm with millimetres (by the standard matching pairs). */
export function finishValue(a, units) {
  const v = parseFloat(a.ra);
  if (a.ru === units || !(v > 0) || String(v) !== String(a.ra).trim()) return a.ra || '';
  const [from, to] = units === 'mm' ? [0, 1] : [1, 0];
  const pair = RA.find((r) => Math.abs(r[from] - v) < 1e-9);
  if (pair) return String(pair[to]);
  return String(+(units === 'mm' ? v * 0.0254 : v / 0.0254).toPrecision(2));
}

/** Turn of the symbol (degrees) when it stands on a surface facing n (sheet direction); null where the number would read upside down. */
export function sitAngle(n) {
  const r = (Math.atan2(n[0], -n[1]) * 180) / Math.PI;
  return r >= -91 && r <= 46 ? r : null;
}

function drawFinish(pen, a, doc, rt, hit, allHits) {
  const h = a.h || doc.textHeight;
  const view = a.leader?.view && doc.views.find((x) => x.id === a.leader.view);
  const tgt = leaderTarget(a, doc, rt, allHits, a.at);
  const turn = a.sit && a.leader?.n && view ? sitAngle(dirToSheet(a.leader.n)) : null;
  const on = a.sit && tgt && turn !== null;
  if (a.sit && !tgt) return;
  const o = on ? tgt : a.at, rot = on ? turn : 0;
  const t = (rot * Math.PI) / 180, ca = Math.cos(t), sa = Math.sin(t);
  const P = (x, y) => [o[0] + x * ca - y * sa, o[1] + x * sa + y * ca];
  const k = Math.tan(Math.PI / 6), H1 = 1.4 * h, H2 = 2.9 * h;
  pen.poly([P(-k * H1, -H1), P(0, 0), P(k * H2, -H2)], 'thin');
  if (a.how === 'machined') pen.line(P(-k * H1, -H1), P(k * H1, -H1), 'thin');
  if (a.how === 'asis') pen.circle(P(0, -H1 * 0.667), H1 / 3, 'thin');
  const val = finishValue(a, doc.units);
  if (val) drawText(pen, P(k * H1 * 1.5 - h * 0.35, -H1 - h * 0.65), val, h, 'end', 'middle', 'txt', false, rot);
  const w = textW(val, h);
  const c = [P(Math.min(-k * H1, k * H1 * 1.5 - h * 0.35 - w), -H2), P(k * H2, 0)];
  hit.boxes.push({ x0: Math.min(c[0][0], c[1][0]), y0: Math.min(c[0][1], c[1][1]), x1: Math.max(c[0][0], c[1][0]), y1: Math.max(c[0][1], c[1][1]) });
  if (!on && tgt) {
    const side = tgt[0] < o[0] ? -1 : 1, knee = [o[0] + side * 4, o[1]];
    pen.poly([[o[0] - side * 2, o[1]], knee, tgt], 'thin');
    hit.segs.push([o, knee], [knee, tgt]);
    pen.arrow(tgt, V.sub(tgt, knee));
  }
}

// ------------------------------------------------------------------ balloons and revision marks
function drawBalloon(pen, a, doc, rt, hit, allHits) {
  const h = a.h || doc.textHeight;
  const label = a.type === 'balloon' ? itemNumber(a, doc, rt) : a.letter;
  const r = Math.max(h * 1.4, textW(label, h) / 2 + h * 0.6);
  const c = a.at;
  const tgt = leaderTarget(a, doc, rt, allHits, c);
  if (a.type === 'balloon') pen.circle(c, r, 'thin');
  else pen.poly([-90, 30, 150].map((d) => [c[0] + r * 1.35 * Math.cos((d * Math.PI) / 180), c[1] + r * 1.35 * Math.sin((d * Math.PI) / 180)]), 'thin', true);
  drawText(pen, c, label, h);
  hit.boxes.push(boxOf(c[0] - r, c[1] - r, 2 * r, 2 * r));
  if (tgt && V.dist(c, tgt) > r) {
    const s = V.add(c, V.mul(V.norm(V.sub(tgt, c)), a.type === 'balloon' ? r : r * 0.9));
    pen.line(s, tgt, 'thin');
    pen.arrow(tgt, V.sub(tgt, s));
    hit.segs.push([s, tgt]);
  }
}

// ------------------------------------------------------------------ parts list
export const PART_COLS = { item: 'ITEM', qty: 'QTY', part_number: 'PART NUMBER', description: 'DESCRIPTION', material: 'MATERIAL' };

/** The parts list for a model, wherever in the drawing it is. */
export const listFor = (doc, ref) => doc.annos.find((a) => a.type === 'partslist' && a.model === ref);

/** Lines of a parts list: [{ key, item, qty, part_number, description, material }], with what was typed over them. Null until loaded. */
export function partRows(ref, doc, rt) {
  const parts = rt.models[ref]?.parts;
  if (!parts) return null;
  const list = listFor(doc, ref), by = list?.by || 'name';
  const rows = [], at = {};
  for (const p of parts) {
    const key = p[by];
    let r = at[key];
    if (!r) { r = at[key] = { key, copies: new Set(), n: 0, ...(by === 'top' ? p.top_info : p.info) }; rows.push(r); }
    r.n++;
    r.copies.add(p.copy);
  }
  const all = rows.map((r) => ({ key: r.key, qty: String(by === 'top' ? r.copies.size : r.n), part_number: r.part_number, description: r.description, material: r.material }));
  for (const x of list?.extra || []) all.push({ qty: '1', part_number: '', description: '', material: '', ...x, extra: true });
  return all.map((r, i) => ({ ...r, ...(list?.edits?.[r.key] || {}), item: String(i + 1) }));
}

export function itemNumber(a, doc, rt) {
  const rows = partRows(a.model, doc, rt);
  const by = listFor(doc, a.model)?.by || 'name';
  return rows?.find((r) => r.key === a.part[by])?.item || '?';
}

/** Where a table's corner goes until it is dragged somewhere: parts list on top of the title block, revisions top right. */
export function tableCorner(a, doc) {
  if (a.at) return a.at;
  const sh = sheetSize(doc);
  return [sh.w - BORDER, a.type === 'revtable' ? BORDER : titleBlockCells(doc).outer.y];
}

function drawTable(pen, hit, [xr, y0], up, title, cols, rows, h) {
  const rowH = h * 2, pad = h * 1.2;
  for (const c of cols) {
    c.w = Math.max(textW(c.title, h * 0.8), ...rows.map((r) => textW(r[c.key] || '', h)), h * (c.min || 3)) + pad;
    if (c.max) c.w = Math.min(c.w, c.max * h);
  }
  const W = cols.reduce((s, c) => s + c.w, 0), x0 = xr - W;
  const bands = [...(title ? ['title'] : []), 'head', ...rows];
  const H = bands.length * rowH, top = up ? y0 - H : y0;
  bands.forEach((b, i) => {
    const y = up ? y0 - rowH * (i + 1) : y0 + rowH * i, cy = y + rowH / 2;
    if (i) pen.line([x0, up ? y + rowH : y], [xr, up ? y + rowH : y], 'tb');
    if (b === 'title') { drawText(pen, [x0 + W / 2, cy], title, h, 'middle', 'middle', 'txt', true); return; }
    let x = x0;
    for (const c of cols) {
      const s = b === 'head' ? c.title : b[c.key] || '';
      const size = Math.min(b === 'head' ? h * 0.8 : h, ((c.w - pad * 0.6) / Math.max(textW(s, 1), 1e-6)));
      if (s) drawText(pen, [c.left && b !== 'head' ? x + pad * 0.4 : x + c.w / 2, cy], s, size, c.left && b !== 'head' ? 'start' : 'middle', 'middle', 'txt', b === 'head');
      x += c.w;
    }
  });
  let x = x0;
  const [ya, yb] = up ? [top, title ? y0 - rowH : y0] : [title ? top + rowH : top, top + H];
  for (const c of cols.slice(0, -1)) { x += c.w; pen.line([x, ya], [x, yb], 'tb'); }
  pen.rect(x0, top, W, H, 'bord');
  hit.boxes.push(boxOf(x0, top, W, H));
}

const tableH = (a, doc) => a.h || Math.min(doc.textHeight, 2.5);

function drawPartsList(pen, a, doc, rt, hit) {
  const rows = partRows(a.model, doc, rt) || [];
  const cols = [['item', 2.5], ['qty', 2.5], ['part_number', 10, 34, 1], ['description', 14, 44, 1], ['material', 9, 30, 1]]
    .filter(([k]) => !(a.hide || []).includes(k))
    .map(([key, min, max, left]) => ({ key, title: PART_COLS[key], min, max, left }));
  drawTable(pen, hit, tableCorner(a, doc), !a.down, a.title === undefined ? 'PARTS LIST' : a.title, cols, rows, tableH(a, doc));
}

function drawRevTable(pen, a, doc, rt, hit) {
  const cols = [{ key: 'rev', title: 'REV', min: 3 }, { key: 'desc', title: 'DESCRIPTION', min: 18, max: 60, left: 1 }, { key: 'date', title: 'DATE', min: 5 }, { key: 'by', title: 'BY', min: 4, max: 20 }];
  drawTable(pen, hit, tableCorner(a, doc), false, 'REVISIONS', cols, doc.revs.length ? doc.revs : [{}], tableH(a, doc));
}

export function nextRev(doc) {
  const last = (doc.revs.at(-1)?.rev || doc.title.rev || '').trim().toUpperCase();
  if (/^\d+$/.test(last)) return String(+last + 1);
  if (!/^[A-Z]$/.test(last)) return 'A';
  let c = last.charCodeAt(0) + 1;
  while ('IOQSXZ'.includes(String.fromCharCode(c))) c++; // letters drawings don't use, they look like numbers
  return c > 90 ? 'AA' : String.fromCharCode(c);
}

const DRAW = {
  note: drawNote, gdt: drawGdt, finish: drawFinish, datum: drawDatum, balloon: drawBalloon, revtag: drawBalloon,
  partslist: drawPartsList, revtable: drawRevTable,
};
export function drawMark(pen, a, doc, rt, hit, allHits) { DRAW[a.type](pen, a, doc, rt, hit, allHits); }

