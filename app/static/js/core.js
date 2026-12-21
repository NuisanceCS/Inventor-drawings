// Shared application state and services used by the tools and panels.
import { V, V3, sheetSize, api, frame, uid, upgradeDoc, TB_STANDARD, pageOf, viewsOn, cutOf } from './util.js';
import { ensureShades, attachShades } from './shade.js';
import { SvgPen, renderSheet, viewBox, toModel, toSheet, SCREEN_DEFS } from './render.js';
import { brokenOut } from './place.js';
import { refreshHoleNotes } from './holes.js';

export function newDoc(settings) {
  const s = settings || {};
  return upgradeDoc({
    sheet: s.sheet || 'B',
    sheetW: s.sheet_w || 431.8, // used when sheet is 'custom' (mm)
    sheetH: s.sheet_h || 279.4,
    units: s.units || 'in',
    projection: s.projection || 'third',
    textHeight: s.text_height || 3.2,
    fmt: {
      precision_in: s.precision_in ?? 3,
      precision_mm: s.precision_mm ?? 2,
      angle_precision: s.angle_precision ?? 1,
      leading_zero: s.leading_zero ?? true,
      dual: s.dual_units ?? false,
      hole_symbols: s.hole_symbols ?? false,
    },
    models: {},
    views: [],
    annos: [],
    title: { ...(s.title || {}) },
    tb: structuredClone({ ...TB_STANDARD, ...(s.tb || {}) }),
    letters: [],
  });
}

/** What a drawing needs while open but doesn't save: loaded models and their projections. */
export const newRt = () => ({
  models: {},        // ref -> { id, props, name, source, error, and once asked for: parts, holeList, bbox }
  cache: {},         // projection key -> data
  pending: {},       // projection key -> promise
  shades: {},        // view id -> its shaded picture (see shade.js)
  data(v) {
    const pv = v.kind === 'detail' ? app.doc.views.find((x) => x.id === v.parent) : v;
    if (!pv) return null;
    return this.cache[projKey(pv)] || null;
  },
});

export const app = {
  settings: null,
  doc: null,
  path: null,          // where the drawing is saved
  dirty: false,        // has changes that aren't written yet (autosave.js does that)
  draft: null,         // where the app keeps it while it has no file
  sig: null,           // fingerprint of the file as this window knows it
  trouble: null,       // why it can't be saved right now
  rt: newRt(),
  tabs: [],            // every open drawing (see tabs.js); the one on screen is this object
  tab: null,
  locks: 0,            // > 0 while something is under way that must not land in another drawing
  hits: {},
  sel: null,           // { type: 'view'|'anno'|'tb', id, field }
  hover: null,
  tool: null,
  history: [],
  hidx: -1,
  vb: { x: 0, y: 0, w: 431.8, h: 279.4 },
  onSelect: () => {},
  onToolChange: () => {},
  onTitle: () => {},
  onChange: () => {},
};

// ------------------------------------------------------------------ projections
export function projKey(v) {
  return JSON.stringify([v.model, v.eye, v.up, cutOf(v)]);
}

export function fetchProjection(modelRef, eye, up, section = null) {
  const key = JSON.stringify([modelRef, eye, up, section || null]);
  const rt = app.rt; // the drawing that asked, even if another tab is on screen when the answer comes
  if (rt.cache[key]) return Promise.resolve(rt.cache[key]);
  if (rt.pending[key]) return rt.pending[key];
  const m = rt.models[modelRef];
  if (!m || !m.id) return Promise.reject(new Error('That model is not loaded.'));
  const p = api('/api/project', { model_id: m.id, eye, up, hidden: true, tangent: true, section })
    .then((d) => { rt.cache[key] = d; delete rt.pending[key]; return d; })
    .catch((e) => { delete rt.pending[key]; throw e; });
  rt.pending[key] = p;
  return p;
}

/** Drop cached projections of one model (its geometry was replaced). */
export function forgetProjections(ref) {
  for (const k of Object.keys(app.rt.cache)) if (JSON.parse(k)[0] === ref) delete app.rt.cache[k];
}

/** Record a model read by /api/open under ref, in the drawing and at runtime. */
export function setModel(ref, res) {
  app.doc.models[ref] = { ...(app.doc.models[ref] || {}), source: res.source, name: res.name, props: res.props || {}, stamp: res.stamp || null };
  app.rt.models[ref] = { id: res.model_id, props: res.props, name: res.name, source: res.source, state: 'same' };
  forgetProjections(ref);
}

/** Run something that must finish on the drawing it started on: tabs can't be switched meanwhile. */
export async function locked(fn) {
  app.locks++;
  try { return await fn(); } finally { app.locks--; }
}

/** Re-read a model from its original Inventor file (after the part was changed). */
export async function updateModelFromSource(ref) {
  const m = app.doc.models[ref];
  busy(true, 'Reading the part through Inventor…');
  const res = await locked(() => api('/api/open', { path: m.source })).finally(() => busy(false));
  setModel(ref, res);
  const lost = await locked(() => refreshHoleNotes(app.doc, app.rt, ref)).catch(() => 0);
  commit();
  toast(`${res.name} updated from the part file. Dimensions stay attached where the edges still exist.${lost ? ` ${lost} hole note${lost === 1 ? '' : 's'} may be out of date: the hole moved or is gone.` : ''}`);
}

export async function ensureAllData() {
  const jobs = [];
  for (const v of app.doc.views) {
    if (v.kind === 'detail') continue;
    if (!app.rt.cache[projKey(v)] && app.rt.models[v.model]?.id) {
      jobs.push(fetchProjection(v.model, v.eye, v.up, cutOf(v)).catch((e) => toast(e.message, true)));
    }
  }
  for (const ref of new Set(app.doc.annos.filter((a) => a.type === 'partslist' || a.type === 'balloon').map((a) => a.model))) {
    if (app.rt.models[ref]?.id && !app.rt.models[ref].parts) jobs.push(loadParts(ref).catch((e) => toast(e.message, true)));
  }
  if (jobs.length) {
    busy(true, 'Making views…');
    await Promise.all(jobs);
    busy(false);
    renderAll();
  }
  const { doc, rt } = app;
  if (!doc.views.some((v) => v.shaded)) return;
  busy(true, 'Shading views…');
  try {
    if (await ensureShades(doc, rt)) renderAll();
  } catch (e) { toast(`Couldn't shade a view: ${e.message}`, true); } finally { busy(false); }
}

/** The parts a model is made of: [{ name, top, copy, info, top_info }]. */
export async function loadParts(ref) {
  const m = app.rt.models[ref];
  if (!m?.id) throw new Error('That model is not loaded.');
  if (!m.parts) m.parts = (await api('/api/parts', { model_id: m.id })).parts;
  return m.parts;
}

/** Put something new on the sheet being looked at. */
export function addView(v) { v.page = app.doc.page; app.doc.views.push(v); return v; }
export function addAnno(a) { if (!a.view) a.page = app.doc.page; app.doc.annos.push(a); return a; }

/** Look at another sheet of the drawing. */
export function showPage(id) {
  if (id === app.doc.page || !app.doc.pages.some((p) => p.id === id)) return;
  app.doc.page = id;
  app.sel = null;
  app.hover = null;
  fit();
  renderAll();
  app.onSelect();
}

export const viewById = (id) => app.doc.views.find((v) => v.id === id);
export const annoById = (id) => app.doc.annos.find((a) => a.id === id);

/** Make a change that moves things on the sheet, and take along every note or symbol whose arrow points at them. */
export function carryNotes(change) {
  const target = (a) => {
    const l = a.leader, dim = l.anno && annoById(l.anno), v = viewById(dim ? dim.view : l.view), p = dim ? dim.at : l.p;
    return v && p ? toSheet(v, p) : null;
  };
  const held = app.doc.annos.filter((a) => a.leader && a.at && !a.view).map((a) => [a, target(a)]);
  change();
  for (const [a, was] of held) {
    const now = was && target(a);
    if (now) a.at = V.add(a.at, V.sub(now, was));
  }
}

/** 2D model point of a view -> 3D model point (on the view plane through the origin). */
export function to3D(v, p) {
  const f = frame(v.eye, v.up);
  return V3.add(V3.mul(f.right, p[0]), V3.mul(f.up, p[1]));
}

export function nextLetter() {
  const skip = new Set(['I', 'O', 'Q', 'S', 'X', 'Z']);
  const used = new Set(app.doc.views.map((v) => v.letter).filter(Boolean));
  for (let i = 0; i < 26 * 3; i++) {
    const base = String.fromCharCode(65 + (i % 26));
    if (skip.has(base)) continue;
    const L = i < 26 ? base : base + base;
    if (!used.has(L)) return L;
  }
  return '?';
}

// ------------------------------------------------------------------ history
export function commit() {
  app.history = app.history.slice(0, app.hidx + 1);
  app.history.push(JSON.stringify(app.doc));
  if (app.history.length > 200) app.history.shift();
  app.hidx = app.history.length - 1;
  app.dirty = true;
  app.onChange();
  updateTitle();
  renderAll();
  app.onSelect();
  ensureAllData(); // fetch geometry for any view whose angle just changed
}

export function resetHistory() {
  app.history = [JSON.stringify(app.doc)];
  app.hidx = 0;
}

/** page = the sheet the undone or redone change was made on: show that one. */
function restore(i, page) {
  app.hidx = i;
  const was = app.doc;
  app.doc = JSON.parse(app.history[i]);
  const back = app.doc.pages.find((p) => !was.pages.some((q) => q.id === p.id)); // a sheet that just came back
  if (back) app.doc.page = back.id; else if (app.doc.pages.some((p) => p.id === page)) app.doc.page = page;
  if (app.sel && app.sel.type !== 'tb' && !viewById(app.sel.id) && !annoById(app.sel.id)) app.sel = null;
  app.dirty = true;
  app.onChange();
  updateTitle();
  if (was.page !== app.doc.page) fit();
  renderAll();
  app.onSelect();
  ensureAllData();
}
const pageAt = (i) => JSON.parse(app.history[i]).page;
export function undo() { if (app.hidx > 0) restore(app.hidx - 1, pageAt(app.hidx)); }
export function redo() { if (app.hidx < app.history.length - 1) restore(app.hidx + 1, pageAt(app.hidx + 1)); }

/** Name of a drawing: its file, else the part it shows. */
export const docName = (s) => (s.path ? s.path.split(/[\\/]/).pop() : s.droppedName || s.doc.title.part_number || 'Untitled drawing');

export function updateTitle() {
  document.title = `${app.dirty ? '• ' : ''}${docName(app)} — Drawing Studio`;
  app.onTitle();
}

// ------------------------------------------------------------------ rendering
const svg = () => document.getElementById('sheet');

export function setupCanvas() {
  const s = svg();
  s.innerHTML = `${SCREEN_DEFS}<g id="world"><rect class="paper" id="paper"/><g id="content"></g><g id="overlay"></g></g>`;
}

export function applyViewBox() {
  const s = svg();
  const { x, y, w, h } = app.vb;
  s.setAttribute('viewBox', `${x} ${y} ${w} ${h}`);
}

export function fit() {
  document.getElementById('sheet-size').value = pageOf(app.doc).sheet;
  const sh = sheetSize(app.doc);
  const s = svg();
  const W = s.clientWidth || 1000, H = s.clientHeight || 700;
  const m = 12;
  const k = Math.max((sh.w + 2 * m) / W, (sh.h + 2 * m) / H);
  app.vb = { w: W * k, h: H * k, x: sh.w / 2 - (W * k) / 2, y: sh.h / 2 - (H * k) / 2 };
  applyViewBox();
  renderOverlay();
}

export function pxToMm() {
  const s = svg();
  return app.vb.w / (s.clientWidth || 1);
}

export function screenToSheet(ev) {
  const s = svg();
  const r = s.getBoundingClientRect();
  return [app.vb.x + ((ev.clientX - r.left) / r.width) * app.vb.w, app.vb.y + ((ev.clientY - r.top) / r.height) * app.vb.h];
}

let rafPending = false;
export function renderAll() {
  if (rafPending) return;
  rafPending = true;
  requestAnimationFrame(() => {
    rafPending = false;
    const sh = sheetSize(app.doc);
    document.getElementById('sheet-size').value = pageOf(app.doc).sheet; // also after undo, or a size set elsewhere
    document.querySelectorAll('#units-toggle button').forEach((b) => b.classList.toggle('on', b.dataset.units === app.doc.units));
    const paper = document.getElementById('paper');
    paper.setAttribute('width', sh.w);
    paper.setAttribute('height', sh.h);
    const pen = new SvgPen();
    app.hits = renderSheet(pen, app.doc, app.rt, { screen: true });
    const content = document.getElementById('content');
    content.innerHTML = pen.toString();
    attachShades(content, app.rt);
    renderOverlay();
    app.renderCard?.();
    app.renderPages?.();
  });
}

export function renderOverlay() {
  const pen = new SvgPen();
  const k = pxToMm();
  const hv = app.hover;
  // hover + selection outlines
  const boxFor = (target) => {
    if (!target) return null;
    if (target.type === 'view') {
      const v = viewById(target.id);
      const b = v && viewBox(v, app.rt.data(v));
      return b && { x0: b.x0 - 2, y0: b.y0 - 2, x1: b.x1 + 2, y1: b.y1 + 2 };
    }
    if (target.type === 'anno' || target.type === 'label') {
      const h = app.hits[target.type === 'label' ? 'label:' + target.id : target.id];
      if (!h) return null;
      const pts = [...h.segs.flat(), ...h.boxes.flatMap((b) => [[b.x0, b.y0], [b.x1, b.y1]])];
      if (!pts.length) return null;
      const xs = pts.map((p) => p[0]), ys = pts.map((p) => p[1]);
      return { x0: Math.min(...xs) - 1, y0: Math.min(...ys) - 1, x1: Math.max(...xs) + 1, y1: Math.max(...ys) + 1 };
    }
    return null;
  };
  const sb = boxFor(app.sel);
  if (sb) pen.rect(sb.x0, sb.y0, sb.x1 - sb.x0, sb.y1 - sb.y0, 'sel-box');
  if (hv && !(app.sel && hv.type === app.sel.type && hv.id === app.sel.id)) {
    const hb = boxFor(hv);
    if (hb) pen.rect(hb.x0, hb.y0, hb.x1 - hb.x0, hb.y1 - hb.y0, 'hov-box');
  }
  if (app.tool && app.tool.overlay) app.tool.overlay(pen, k);
  document.getElementById('overlay').innerHTML = pen.toString();
  // highlight selected annotation
  document.querySelectorAll('#content .selected-anno').forEach((n) => n.classList.remove('selected-anno'));
  if (app.sel?.type === 'anno') document.querySelector(`#content [data-anno="${app.sel.id}"]`)?.classList.add('selected-anno');
}

// ------------------------------------------------------------------ hit testing
function segDist(p, a, b) {
  const ab = V.sub(b, a), t = Math.max(0, Math.min(1, V.dot(V.sub(p, a), ab) / (V.dot(ab, ab) || 1)));
  return V.dist(p, V.add(a, V.mul(ab, t)));
}

export function annoAt(P) {
  const tol = 5 * pxToMm();
  let best = null, bd = tol;
  for (const a of [...app.doc.annos].reverse()) {
    const h = app.hits[a.id];
    if (!h) continue;
    for (const b of h.boxes) if (P[0] >= b.x0 - 0.5 && P[0] <= b.x1 + 0.5 && P[1] >= b.y0 - 0.5 && P[1] <= b.y1 + 0.5) return a;
    for (const [s0, s1] of h.segs) { const d = segDist(P, s0, s1); if (d < bd) { bd = d; best = a; } }
  }
  return best;
}

/** The view whose label ("SECTION A-A …") is under P. */
export function labelAt(P) {
  for (const v of app.doc.views) {
    const h = app.hits['label:' + v.id];
    if (!h) continue;
    for (const b of h.boxes) if (P[0] >= b.x0 && P[0] <= b.x1 && P[1] >= b.y0 && P[1] <= b.y1) return v;
  }
  return null;
}

export function viewAt(P, margin = 3) {
  const views = [...viewsOn(app.doc)].sort((a, b) => (a.kind === 'detail') - (b.kind === 'detail')).reverse();
  for (const v of views) {
    const b = viewBox(v, app.rt.data(v));
    if (!b) continue;
    if (v.kind === 'detail') {
      if (V.dist(P, v.pos) <= v.detail.r * v.scale + margin) return v;
    } else if (P[0] >= b.x0 - margin && P[0] <= b.x1 + margin && P[1] >= b.y0 - margin && P[1] <= b.y1 + margin) return v;
  }
  return null;
}

/** Bolt circles of a view, as circles that can be picked like an edge. */
const ringEdges = (v) => app.doc.annos.filter((a) => a.type === 'bcircle' && a.view === v.id).map((a) => ({
  kind: 'visible', type: 'circle', center: a.c, r: a.r, ring: true,
  pts: Array.from({ length: 73 }, (_, i) => [a.c[0] + a.r * Math.cos((i * Math.PI) / 36), a.c[1] + a.r * Math.sin((i * Math.PI) / 36)]),
}));

/** Edges of a view that are currently drawn (respecting hidden/tangent toggles). */
export function shownEdges(v) {
  const d = app.rt.data(v);
  if (!d) return [];
  return [...d.edges, ...ringEdges(v)].filter((e) => e.kind !== 'rim' && (v.hidden || !e.kind.startsWith('hidden')) && (v.tangent || !e.kind.endsWith('tangent')));
}

const sharpCache = new WeakMap();
/**
 * The corners that were rounded off: where the two straight edges on either side of a rounding would meet.
 * Each is { p, ends: where the rounding starts and stops, e: the rounding itself }, in the view's model coords.
 */
export function sharps(v) {
  const d = app.rt.data(v);
  if (!d) return [];
  const kept = sharpCache.get(d) || sharpCache.set(d, {}).get(d), key = v.hidden ? 'all' : 'seen';
  if (kept[key]) return kept[key];
  const edges = d.edges.filter((e) => (e.type === 'line' || e.type === 'arc') && e.kind !== 'rim' && !e.kind.endsWith('tangent') && (v.hidden || !e.kind.startsWith('hidden')));
  const lines = edges.filter((e) => e.type === 'line'), arcs = edges.filter((e) => e.type === 'arc');
  const tip = (e, last) => (last ? e.pts[e.pts.length - 1] : e.pts[0]);
  const meets = (p, q) => V.dist(p, q) < 2e-3;
  /** Which way an arc is heading as it leaves through one of its ends. */
  const heading = (e, last) => {
    const p = tip(e, last), t = V.perp(V.norm(V.sub(p, e.center)));
    return V.dot(t, V.sub(p, last ? e.pts[e.pts.length - 2] : e.pts[1])) < 0 ? V.mul(t, -1) : t;
  };
  /** What a rounding runs into at one end: { p, u } of the straight edge, u leading away from the rounding. */
  const side = (e, last, seen = [e]) => {
    const p = tip(e, last), t = heading(e, last);
    for (const l of lines) {
      const flip = meets(l.pts[1], p);
      if (!flip && !meets(l.pts[0], p)) continue;
      const u = V.norm(V.sub(l.pts[flip ? 0 : 1], l.pts[flip ? 1 : 0]));
      if (V.dot(u, t) > 0.998) return { p: l.pts[flip ? 1 : 0], u };
    }
    for (const c of arcs) {
      const end = meets(tip(c, true), p);
      if (seen.includes(c) || (!end && !meets(tip(c, false), p)) || V.dot(heading(c, end), t) > -0.998) continue;
      if (V.dist(c.center, e.center) < 1e-3 && Math.abs(c.r - e.r) < 1e-3) return side(c, !end, [...seen, c]); // same rounding in two pieces
      return { p, u: t }; // straight into another rounding: the edge between them has shrunk to nothing
    }
    return null;
  };
  const out = [];
  for (const e of arcs) {
    if (meets(tip(e, false), tip(e, true))) continue;
    const a = side(e, false), b = a && side(e, true);
    if (!b) continue;
    const den = V.cross(a.u, b.u), w = V.sub(b.p, a.p);
    if (Math.abs(den) < 0.01) continue;
    const s = -V.cross(w, b.u) / den, r = -V.cross(w, a.u) / den; // how far back along each edge they cross
    if (s <= 0 || r <= 0 || Math.max(s, r) > 4 * V.len(w)) continue;
    out.push({ p: V.sub(a.p, V.mul(a.u, s)), ends: [a.p, b.p], e });
  }
  return (kept[key] = out);
}

/**
 * Finds the snap point / edge under the cursor.
 * Returns { view, point: {p, type}, edge } (model coords of that view) or null.
 * quads: 'quad' also snaps to the top, bottom, left and right points of circles and arcs, 'sharp' to the corners
 * that were there before they were rounded, true to both.
 */
export function pickGeom(P, onlyView = null, quads = false) {
  const v = onlyView || viewAt(P, 4);
  if (!v) return null;
  const tolPx = 8;
  const tol = (tolPx * pxToMm()) / v.scale;
  const m = toModel(v, P);
  const inClip = (q) => (v.kind !== 'detail' || V.dist(q, v.detail.c) <= v.detail.r + 1e-9) && !brokenOut(v, q);
  let bestPt = null, bpd = tol;
  let bestEdge = null, bed = tol * 0.8;
  const consider = (p, type, bias = 0, sharp = null) => {
    if (!inClip(p)) return;
    const d = V.dist(m, p) + bias * tol;
    if (V.dist(m, p) < tol && d < bpd) { bpd = d; bestPt = { p, type, ...(sharp ? { sharp } : {}) }; }
  };
  for (const e of shownEdges(v)) {
    const pts = e.pts;
    if (e.type === 'circle') consider(e.center, 'center');
    else {
      consider(pts[0], 'end');
      consider(pts[pts.length - 1], 'end');
      if (e.type === 'arc') consider(e.center, 'center', 0.1);
      if (e.type === 'line') consider(V.lerp(pts[0], pts[1], 0.5), 'mid', 0.35);
    }
    // on tiny circles the four points would leave no room to click the circle itself
    if (quads && quads !== 'sharp' && e.r > tol * 2.5 && (e.type === 'circle' || e.type === 'arc')) {
      for (const q of [[1, 0], [0, 1], [-1, 0], [0, -1]]) {
        const p = V.add(e.center, V.mul(q, e.r));
        if (V.dist(p, m) < tol && (e.type === 'circle' || pts.some((b, i) => i && segDist(p, pts[i - 1], b) < e.r * 0.02))) consider(p, 'quad', 0.1);
      }
    }
    for (let i = 1; i < pts.length; i++) {
      const d = segDist(m, pts[i - 1], pts[i]);
      if (d < bed && inClip(m)) { bed = d; bestEdge = e; }
    }
  }
  if (quads && quads !== 'quad') for (const s of sharps(v)) consider(s.p, 'sharp', -0.25, s); // ahead of the ends of the rounding
  if (!bestPt && !bestEdge) return { view: v, point: null, edge: null, m };
  return { view: v, point: bestPt, edge: bestEdge, m };
}

// ------------------------------------------------------------------ UI feedback
export function setHint(text) { document.getElementById('hint').textContent = text || ''; }

export function toast(msg, err = false, ms = 4500) {
  const el = document.createElement('div');
  el.className = 'toast' + (err ? ' err' : '');
  el.textContent = msg;
  document.getElementById('toast-root').appendChild(el);
  setTimeout(() => el.remove(), err ? ms * 1.6 : ms);
  return el;
}

let busyCount = 0;
export function busy(on, text = 'Working…') {
  busyCount = Math.max(0, busyCount + (on ? 1 : -1));
  document.getElementById('busy').classList.toggle('hidden', busyCount === 0);
  if (on) document.getElementById('busy-text').textContent = text;
}

export function select(target) {
  app.sel = target;
  renderOverlay();
  app.onSelect();
}

export { uid, toSheet, toModel, viewBox, pageOf };
