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
  if (s > 1) {
    const r = Math.round(s * 4) / 4;
    return `${+r.toFixed(2)} : 1`;
  }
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
export const TB_W = 178;
export const TB_H = 51;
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

/** Rectangles (sheet mm) of each title block cell. */
export function titleBlockCells(doc) {
  const sh = sheetSize(doc);
  const x1 = sh.w - BORDER, y1 = sh.h - BORDER;
  const x0 = x1 - TB_W, y0 = y1 - TB_H;
  const tolW = 58;
  const mx = x0 + tolW; // main block left
  const mw = x1 - mx;
  const rows = [10, 10, 10, 7, 7, 7];
  const ys = [y0];
  for (const h of rows) ys.push(ys[ys.length - 1] + h);
  const c = (key, x, y, w, h, big = false) => ({ key, x, y, w, h, big });
  return {
    outer: { x: x0, y: y0, w: TB_W, h: TB_H },
    tol: { x: x0, y: y0, w: tolW, h: TB_H },
    cells: [
      c('company', mx, ys[0], mw, rows[0], true),
      c('title', mx, ys[1], mw, rows[1], true),
      c('part_number', mx, ys[2], mw * 0.75, rows[2], true),
      c('rev', mx + mw * 0.75, ys[2], mw * 0.25, rows[2], true),
      c('material', mx, ys[3], mw * 0.5, rows[3]),
      c('finish', mx + mw * 0.5, ys[3], mw * 0.5, rows[3]),
      c('drawn_by', mx, ys[4], mw * 0.36, rows[4]),
      c('checked_by', mx + mw * 0.36, ys[4], mw * 0.36, rows[4]),
      c('date', mx + mw * 0.72, ys[4], mw * 0.28, rows[4]),
      c('scale', mx, ys[5], mw * 0.25, rows[5]),
      c('weight', mx + mw * 0.25, ys[5], mw * 0.27, rows[5]),
      c('size', mx + mw * 0.52, ys[5], mw * 0.18, rows[5]),
      c('sheet_no', mx + mw * 0.70, ys[5], mw * 0.30, rows[5]),
    ],
  };
}
