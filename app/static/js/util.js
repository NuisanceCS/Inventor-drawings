// Small shared helpers: vectors, sheet sizes, number formatting, API calls.

export const V = {
  add: (a, b) => [a[0] + b[0], a[1] + b[1]],
  sub: (a, b) => [a[0] - b[0], a[1] - b[1]],
  mul: (a, k) => [a[0] * k, a[1] * k],
  dot: (a, b) => a[0] * b[0] + a[1] * b[1],
  cross: (a, b) => a[0] * b[1] - a[1] * b[0],
  len: (a) => Math.hypot(a[0], a[1]),
  dist: (a, b) => Math.hypot(a[0] - b[0], a[1] - b[1]),
  norm: (a) => { const l = Math.hypot(a[0], a[1]) || 1; return [a[0] / l, a[1] / l]; },
  perp: (a) => [-a[1], a[0]],
  lerp: (a, b, t) => [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t],
};

export const V3 = {
  add: (a, b) => [a[0] + b[0], a[1] + b[1], a[2] + b[2]],
  sub: (a, b) => [a[0] - b[0], a[1] - b[1], a[2] - b[2]],
  mul: (a, k) => [a[0] * k, a[1] * k, a[2] * k],
  dot: (a, b) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2],
  cross: (a, b) => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]],
  norm: (a) => { const l = Math.hypot(a[0], a[1], a[2]) || 1; return [a[0] / l, a[1] / l, a[2] / l]; },
};

/** Orthonormal frame of a view: right, up, eye (eye points at the viewer). */
export function frame(eye, up) {
  const n = V3.norm(eye);
  let u = V3.sub(up, V3.mul(n, V3.dot(up, n)));
  if (Math.hypot(...u) < 1e-6) {
    const alt = Math.abs(n[2]) < 0.9 ? [0, 0, 1] : [0, 1, 0];
    u = V3.sub(alt, V3.mul(n, V3.dot(alt, n)));
  }
  u = V3.norm(u);
  return { right: V3.cross(u, n), up: u, eye: n };
}

/** Rotate v by 90 degrees about unit axis k (Rodrigues with cos=0, sin=1). */
export function rot90(v, k) {
  const kxv = V3.cross(k, v);
  const kd = V3.dot(k, v);
  return V3.add(kxv, V3.mul(k, kd));
}

/** Rotate v by angle (radians) about unit axis k. */
export function rotAxis(v, k, a) {
  const c = Math.cos(a), s = Math.sin(a);
  const kxv = V3.cross(k, v);
  const kd = V3.dot(k, v) * (1 - c);
  return [v[0] * c + kxv[0] * s + k[0] * kd, v[1] * c + kxv[1] * s + k[1] * kd, v[2] * c + kxv[2] * s + k[2] * kd];
}

// ------------------------------------------------------------- sheets (mm, landscape)
export const SHEETS = {
  A: { w: 279.4, h: 215.9, label: 'ANSI A  (11 × 8.5 in)' },
  B: { w: 431.8, h: 279.4, label: 'ANSI B  (17 × 11 in)' },
  C: { w: 558.8, h: 431.8, label: 'ANSI C  (22 × 17 in)' },
  D: { w: 863.6, h: 558.8, label: 'ANSI D  (34 × 22 in)' },
  A4: { w: 297, h: 210, label: 'ISO A4  (297 × 210 mm)' },
  A3: { w: 420, h: 297, label: 'ISO A3  (420 × 297 mm)' },
  A2: { w: 594, h: 420, label: 'ISO A2  (594 × 420 mm)' },
  A1: { w: 841, h: 594, label: 'ISO A1  (841 × 594 mm)' },
};
export const BORDER = 10; // mm from paper edge
export const SHEET_MIN = { w: 200, h: 120 }; // the title block needs this much
export const SHEET_MAX = 3000;

// ------------------------------------------------------------- pages
// A drawing has one or more sheets (doc.pages); doc.page is the one being looked at. Views, notes and
// tables carry the id of the page they are on; dimensions and the like go with their view.

/** Title block fields that belong to one sheet; the rest are the same on every sheet. */
export const PAGE_FIELDS = ['scale', 'size', 'sheet_no'];

/** Bring a drawing saved before there were several sheets up to date (in place). */
export function upgradeDoc(doc) {
  if (!doc.pages?.length) {
    const { sheet = 'B', sheetW, sheetH } = doc;
    const title = {};
    for (const k of PAGE_FIELDS) if (doc.title?.[k]) title[k] = doc.title[k];
    doc.pages = [{ id: 'p1', sheet, sheetW, sheetH, title }];
    doc.page = 'p1';
    for (const x of [...doc.views, ...doc.annos]) x.page = 'p1';
  }
  for (const k of ['sheet', 'sheetW', 'sheetH']) delete doc[k];
  for (const k of PAGE_FIELDS) if (doc.title) delete doc.title[k];
  if (!doc.pages.some((p) => p.id === doc.page)) doc.page = doc.pages[0].id;
  doc.revs = doc.revs || [];
  doc.version = 3;
  return doc;
}

export const pageOf = (doc) => doc.pages.find((p) => p.id === doc.page) || doc.pages[0];
export const viewsOn = (doc, page = doc.page) => doc.views.filter((v) => v.page === page);
export function annosOn(doc, page = doc.page) {
  const on = new Set(viewsOn(doc, page).map((v) => v.id));
  return doc.annos.filter((a) => (a.view ? on.has(a.view) : a.page === page));
}

/** Paper size (mm) of the sheet being looked at, including custom sizes. */
export function sheetSize(doc) {
  const p = pageOf(doc);
  if (p.sheet === 'custom') {
    const w = Math.min(SHEET_MAX, Math.max(SHEET_MIN.w, +p.sheetW || 431.8));
    const h = Math.min(SHEET_MAX, Math.max(SHEET_MIN.h, +p.sheetH || 279.4));
    return { w, h, label: 'Custom' };
  }
  return SHEETS[p.sheet] || SHEETS.B;
}

/** What is cut away in a view, as the geometry server wants it: a section's half and/or local cutaways. */
export function cutOf(v) {
  const c = v.cutouts?.length ? { cutouts: v.cutouts.map(({ poly, depth }) => ({ poly, depth })), eye: v.eye, up: v.up } : null;
  return v.section || c ? { ...(v.section || {}), ...(c || {}) } : null;
}

export const SCALES = [10, 5, 4, 3, 2, 1.5, 1, 3 / 4, 1 / 2, 3 / 8, 1 / 4, 1 / 5, 1 / 8, 1 / 10, 1 / 16, 1 / 20, 1 / 50];

export function scaleLabel(s) {
  if (Math.abs(s - 1) < 1e-9) return '1 : 1';
  if (s > 1) return `${+s.toFixed(2)} : 1`;
  const inv = 1 / s;
  if (Math.abs(inv - Math.round(inv)) < 1e-6) return `1 : ${Math.round(inv)}`;
  for (const d of [2, 4, 8, 16]) {
    const n = s * d;
    if (Math.abs(n - Math.round(n)) < 1e-6) return `${Math.round(n)} : ${d}`;
  }
  return `1 : ${inv.toFixed(2)}`;
}

// ------------------------------------------------------------- formatting
export function fmtNumber(v, prec, leadingZero = true) {
  let s = Math.abs(v) < 0.5 * Math.pow(10, -prec) ? (0).toFixed(prec) : v.toFixed(prec);
  if (!leadingZero) s = s.replace(/^(-?)0\./, '$1.');
  return s;
}

/** Format a length given in mm according to the drawing's unit settings. */
export function fmtLength(mm, doc, precOverride = null) {
  const f = doc.fmt;
  const one = (units) => {
    const prec = precOverride ?? (units === 'in' ? f.precision_in : f.precision_mm);
    const v = units === 'in' ? mm / 25.4 : mm;
    return fmtNumber(v, prec, units === 'in' ? f.leading_zero : true);
  };
  const main = one(doc.units);
  if (!f.dual) return main;
  return `${main} [${one(doc.units === 'in' ? 'mm' : 'in')}]`;
}

/** Tolerance values are typed in the drawing's current units, stored as typed. */
export function fmtAngle(deg, doc, precOverride = null) {
  const p = precOverride ?? doc.fmt.angle_precision;
  let s = deg.toFixed(p);
  if (p > 0) s = s.replace(/\.?0+$/, '');
  return s + '°';
}

export const todayStr = () => {
  const d = new Date();
  return `${d.getMonth() + 1}/${d.getDate()}/${d.getFullYear()}`;
};

// ------------------------------------------------------------- api
export async function api(path, body) {
  const ask = () => fetch(path, body === undefined ? {} : {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body),
  });
  let res;
  try { res = await ask(); } catch {
    // The engine stopped. The launcher starts it again by itself, so wait for it and ask once more.
    await engineBack();
    try { res = await ask(); } catch { throw new Error('The drawing engine stopped while working on this. It is starting again; your drawing is fine.'); }
  }
  const data = await res.json();
  if (!res.ok || data.error) throw new Error(data.error || res.statusText);
  return data;
}

let waiting = null;
/** Resolves when the engine answers again. The window shows a note meanwhile (event "engine"). */
function engineBack() {
  const tell = (up) => window.dispatchEvent(new CustomEvent('engine', { detail: up }));
  waiting ??= (async () => {
    const slow = setTimeout(() => tell(false), 1500);
    for (;;) {
      try { if ((await fetch('/api/ping')).ok) break; } catch { /* not yet */ }
      await new Promise((r) => setTimeout(r, 400));
    }
    clearTimeout(slow);
    waiting = null;
    tell(true);
  })();
  return waiting;
}

export const esc = (s) => String(s ?? '').replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));

export const uid = (() => { let n = 0; return (p = 'x') => `${p}${Date.now().toString(36)}${(n++).toString(36)}`; })();

// ------------------------------------------------------------- title block layout
export const TB_FIELDS = {
  company: 'Company',
  title: 'Title / description',
  part_number: 'Part number',
  rev: 'Rev',
  material: 'Material',
  finish: 'Finish',
  drawn_by: 'Drawn by',
  checked_by: 'Checked by',
  date: 'Date',
  scale: 'Scale',
  size: 'Size',
  sheet_no: 'Sheet',
  weight: 'Weight',
};

/**
 * End points of a dimension between two circles. circ: { c1, r1, c2, r2, dir }, mode: 'center' | 'near' | 'far',
 * orient: 'h' | 'v' | 'a'. dir (unit vector) picks the side when the circles share a center.
 */
export function circlePoints(circ, mode, orient) {
  const { c1, r1, c2, r2, dir } = circ;
  const between = V.sub(c2, c1), d = V.len(between);
  const same = d < 1e-4;
  if (mode === 'center' && !same) return { p1: c1, p2: c2 };
  const along = same ? dir : V.mul(between, 1 / d);
  const sgn = (n) => (n < 0 ? -1 : 1);
  const u = orient === 'h' ? [sgn(along[0]), 0] : orient === 'v' ? [0, sgn(along[1])] : along;
  const at = (c, r, k) => V.add(c, V.mul(u, r * k));
  const k = mode === 'far' && !same ? -1 : 1;
  if (d < Math.abs(r1 - r2)) { // one inside the other: the wall between them, thin or thick side
    const side = same ? 1 : r1 > r2 ? k : -k;
    return { p1: at(c1, r1, side), p2: at(c2, r2, side) };
  }
  return { p1: at(c1, r1, k), p2: at(c2, r2, -k) };
}

export const concentric = (circ) => V.dist(circ.c1, circ.c2) < 1e-4;

/** Text sizes are stored in mm but shown and typed in the drawing's units. */
export const textSizeOut = (mm, units) => +(units === 'in' ? mm / 25.4 : mm).toFixed(units === 'in' ? 3 : 2);
export const textSizeIn = (val, units) => Math.min(100, Math.max(0.5, (+val || 0) * (units === 'in' ? 25.4 : 1)));

/**
 * Sizes of the title block boxes in mm, before the overall size (scale) is applied. cols: the widths along each row,
 * stretched so the boxes that are on fill mainW. notesH: null = as tall as the rest. off: the boxes not shown.
 * A drawing keeps its own copy in doc.tb.
 */
export const TB_STANDARD = {
  scale: 1, notesW: 70, notesH: null, notesText: 2.54, tolW: 58, mainW: 120,
  rows: [10, 10, 10, 7, 7, 7],
  cols: [[120], [120], [90, 30], [60, 60], [43.2, 43.2, 33.6], [30, 32.4, 21.6, 36]],
  off: {},
};
export const TB_KEYS = [['company'], ['title'], ['part_number', 'rev'], ['material', 'finish'], ['drawn_by', 'checked_by', 'date'], ['scale', 'weight', 'size', 'sheet_no']];
/** Drawings made before the notes box existed don't get one over their views until it is asked for. */
export const tbOf = (doc) => doc.tb || { ...TB_STANDARD, off: { notes: true } };

const total = (a) => a.reduce((s, x) => s + x, 0);
/** What is on, with real widths: rows = [{ i, h, boxes: [{ key, j, w }] }], blocks = the three parts from left to right. */
export function tbShown(t) {
  const rows = t.rows.map((h, i) => {
    const boxes = TB_KEYS[i].map((key, j) => ({ key, j, w: t.cols[i][j] })).filter((b) => !t.off[b.key]);
    const f = t.mainW / total(boxes.map((b) => b.w));
    for (const b of boxes) b.w *= f;
    return { i, h, boxes };
  }).filter((r) => r.boxes.length);
  return {
    rows, H: total(rows.map((r) => r.h)) || total(t.rows),
    blocks: [...(t.off.notes ? [] : ['notesW']), ...(t.off.tolerances ? [] : ['tolW']), ...(rows.length ? ['mainW'] : [])],
  };
}

/** Rectangles (sheet mm) of each title block cell. k = overall size as drawn, s = how much a cell's text is scaled. */
export function titleBlockCells(doc) {
  const sh = sheetSize(doc), t = tbOf(doc), on = tbShown(t);
  const x1 = sh.w - BORDER, y1 = sh.h - BORDER;
  const w = (b) => (on.blocks.includes(b) ? t[b] : 0);
  const notesH = w('notesW') ? t.notesH || on.H : 0, bodyW = w('tolW') + w('mainW');
  // never bigger than the sheet
  const k = Math.min(t.scale, (sh.w - 2 * BORDER) / ((bodyW + w('notesW')) || 1), (sh.h - 2 * BORDER) / Math.max(on.H, notesH));
  const W = bodyW * k, H = bodyW ? on.H * k : 0, x0 = x1 - W, y0 = y1 - H;
  const cells = [];
  let y = y0;
  on.rows.forEach((r, n) => {
    let x = x1 - t.mainW * k;
    r.boxes.forEach((b, m) => {
      cells.push({
        key: b.key, x, y, w: b.w * k, h: r.h * k, big: r.i < 3, s: k * Math.min(1, r.h / TB_STANDARD.rows[r.i]),
        row: n, col: m, last: m === r.boxes.length - 1, bottom: n === on.rows.length - 1,
      });
      x += b.w * k;
    });
    y += r.h * k;
  });
  const notes = notesH ? { x: x0 - t.notesW * k, y: y1 - notesH * k, w: t.notesW * k, h: notesH * k, text: t.notesText * k } : null;
  const top = Math.min(y0, notes ? notes.y : y0), left = notes ? notes.x : x0;
  return {
    k,
    outer: { x: x0, y: y0, w: W, h: H },
    tol: w('tolW') ? { x: x0, y: y0, w: t.tolW * k, h: H } : null,
    notes,
    all: { x: left, y: top, w: x1 - left, h: y1 - top },
    cells,
  };
}
