// Interactive tools. Each tool: { name, hint(), down(ev,P), move(ev,P), up(ev,P), key(ev), overlay(pen,k), cancel() }
import { V, V3, sheetSize, BORDER, titleBlockCells, SCALES, frame, rot90, circlePoints, concentric } from './util.js';
import {
  app, commit, renderAll, renderOverlay, setHint, toast, busy, select, pickGeom, viewAt, annoAt, labelAt,
  viewById, annoById, fetchProjection, nextLetter, to3D, uid, toSheet, toModel, viewBox, projKey, addView, addAnno, sharps, carryNotes,
} from './core.js';
import { drawAnnotation } from './render.js';
import { pickView } from './viewpicker.js';
import { threadDialog } from './threads.js';
import { isMark, tableCorner } from './marks.js';
import { MORE } from './moretools.js';
import { clipBreaks } from './place.js';
import { tbHandleAt, tbCursor, tbDrag, drawTbHandles } from './tbsize.js';

// ------------------------------------------------------------------ shared helpers
function setTool(t) {
  if (app.tool && app.tool.cancel) app.tool.cancel();
  app.tool = t;
  setHint(t.hint ? t.hint() : '');
  app.onToolChange();
  renderOverlay();
}

export function activate(name, opts = {}) {
  const make = TOOLS[name];
  if (!make) return;
  setTool(make(opts));
}

export const refreshHint = () => setHint(app.tool?.hint ? app.tool.hint() : '');

/** Draw a view's visible edges as a ghost preview. */
function ghostView(pen, tmp, data) {
  const T = (p) => toSheet(tmp, p);
  const list = data.edges.filter((e) => e.kind === 'visible' || e.kind === 'tangent').flatMap((e) => clipBreaks(tmp, e.pts)).map((l) => l.map(T));
  pen.open('class="preview"');
  pen.polys(list, 'vis');
  const b = viewBox(tmp, data);
  if (b) pen.rect(b.x0 - 2, b.y0 - 2, b.x1 - b.x0 + 4, b.y1 - b.y0 + 4, 'ghost');
  pen.close();
}

function center2(data) {
  const [x0, y0, x1, y1] = data.bounds;
  return [(x0 + x1) / 2, (y0 + y1) / 2];
}

function autoScale(data) {
  const sh = sheetSize(app.doc);
  const [x0, y0, x1, y1] = data.bounds;
  const w = Math.max(x1 - x0, 1e-3), h = Math.max(y1 - y0, 1e-3);
  const fit = Math.min((0.42 * (sh.w - 2 * BORDER)) / w, (0.5 * (sh.h - 2 * BORDER - titleBlockCells(app.doc).outer.h)) / h);
  return SCALES.find((s) => s <= fit) || SCALES[SCALES.length - 1];
}

/** Breaks a lined-up view shares with its parent, so the two still line up. */
export const sharedBreaks = (v, align) => (v.breaks || []).filter((b) => b.axis === (align === 'h' ? 'y' : align === 'v' ? 'x' : ''));

/** Child orientation for a view placed in direction s3 from a parent (projection rules). */
function childOrientation(parent, s3) {
  const f = frame(parent.eye, parent.up);
  const eye2 = app.doc.projection === 'first' ? V3.mul(s3, -1) : s3;
  const k = V3.norm(V3.cross(f.eye, eye2));
  return { eye: eye2, up: rot90(f.up, k) };
}

export function snapPoint(pen, k, pt, sheetP) {
  if (!pt) return;
  const r = 4 * k;
  if (pt.type === 'center') {
    pen.circle(sheetP, r * 1.2, 'snap-center');
    pen.line([sheetP[0] - r * 1.6, sheetP[1]], [sheetP[0] + r * 1.6, sheetP[1]], 'snap-center');
    pen.line([sheetP[0], sheetP[1] - r * 1.6], [sheetP[0], sheetP[1] + r * 1.6], 'snap-center');
  } else if (pt.type === 'mid') {
    pen.raw(`<path class="snap" d="M${sheetP[0]} ${sheetP[1] - r}L${sheetP[0] + r} ${sheetP[1] + r * 0.8}L${sheetP[0] - r} ${sheetP[1] + r * 0.8}Z"/>`);
  } else if (pt.type === 'quad') {
    const q = r * 1.4;
    pen.raw(`<path class="snap" d="M${sheetP[0]} ${sheetP[1] - q}L${sheetP[0] + q} ${sheetP[1]}L${sheetP[0]} ${sheetP[1] + q}L${sheetP[0] - q} ${sheetP[1]}Z"/>`);
  } else pen.rect(sheetP[0] - r, sheetP[1] - r, 2 * r, 2 * r, 'snap');
}

export function hiEdge(pen, v, e, cls = 'hov-edge') {
  if (!e) return;
  pen.polys([e.pts.map((p) => toSheet(v, p))], cls);
}

/** For a dimension between picks: the rounded-off corners it goes to, so the drawing can show where they are. */
export const cornersOf = (...ts) => {
  const list = ts.filter((t) => t?.sharp).map((t) => ({ p: t.p, ends: t.sharp.ends }));
  return list.length ? { corners: list } : {};
};

/** Turn a raw pick into a dimensioning target. Edges win unless the cursor is right on a point. */
export function targetFrom(g) {
  if (!g || (!g.point && !g.edge)) return null;
  const tol = (8 * (app.vb.w / (document.getElementById('sheet').clientWidth || 1))) / g.view.scale;
  if (g.point) {
    const d = V.dist(g.m, g.point.p);
    // Midpoints never beat the edge they sit on: people click the middle of a line to pick the line.
    const lim = g.point.type === 'mid' ? 0 : g.point.type === 'center' ? 1 : 0.6;
    if (!g.edge || d <= lim * tol) return { view: g.view, kind: 'point', p: g.point.p, ptype: g.point.type, click: g.m, ...(g.point.sharp ? { sharp: g.point.sharp } : {}) };
  }
  const e = g.edge;
  if (!e) return null;
  if (e.type === 'line') return { view: g.view, kind: 'line', a: e.pts[0], b: e.pts[1], click: g.m, e };
  if (e.type === 'circle' || e.type === 'arc') return { view: g.view, kind: 'circle', center: e.center, r: e.r, full: e.type === 'circle', click: g.m, e };
  return null;
}

export function drawTarget(pen, k, t, cls = 'hov-edge') {
  if (!t) return;
  if (t.sharp) {
    const p = toSheet(t.view, t.p), r = 5 * k;
    for (const q of t.sharp.ends) pen.line(toSheet(t.view, q), p, 'snap-center');
    pen.line([p[0] - r, p[1] - r], [p[0] + r, p[1] + r], 'snap-center');
    pen.line([p[0] - r, p[1] + r], [p[0] + r, p[1] - r], 'snap-center');
  } else if (t.kind === 'point') snapPoint(pen, k, { type: t.ptype }, toSheet(t.view, t.p));
  else hiEdge(pen, t.view, t.e, cls);
}

/**
 * Where a cut should pass: the center line of a round shape seen from the side, or the middle of the part, when the
 * mouse is near one (there is no line on the drawing to click there); else circle centers, line ends and midpoints.
 */
function cutTarget(P, onlyView) {
  const g = pickGeom(P, onlyView);
  if (!g) return null;
  const v = g.view, m = g.m, data = app.rt.data(v);
  const t = g.point ? { view: v, kind: 'point', p: g.point.p, ptype: g.point.type, click: m } : targetFrom(g);
  if (t?.kind === 'circle' || !data?.middle || v.kind === 'detail') return t;
  const tol = (11 * (app.vb.w / (document.getElementById('sheet').clientWidth || 1))) / v.scale;
  const [x0, y0, x1, y1] = data.bounds, room = 8 / v.scale;
  const near = (p, d, t0, t1) => {
    const w = V.sub(m, p), s = V.dot(w, d), off = Math.abs(V.cross(d, w));
    return off <= tol && s >= t0 - room && s <= t1 + room ? { view: v, kind: 'axis', p: V.add(p, V.mul(d, s)), d, off } : null;
  };
  let c = null;
  for (const a of data.axes) {
    const n = near(a.p, a.d, a.t[0], a.t[1]);
    if (n && (!c || n.off < c.off - 1e-6)) c = n;
  }
  if (!c) {
    // a round part seen from its end is centered on its circle, even when something sticks out on one side
    const big = data.edges.filter((e) => e.type === 'circle' && e.r * 4 >= Math.max(x1 - x0, y1 - y0)).sort((a, b) => b.r - a.r)[0];
    const o = big ? big.center : data.middle;
    const all = [near(o, [1, 0], x0 - o[0], x1 - o[0]), near(o, [0, 1], y0 - o[1], y1 - o[1])].filter(Boolean).sort((a, b) => a.off - b.off);
    if (all[0]) c = { ...all[0], middle: !big };
  }
  if (!c) return t;
  if (t?.kind === 'point') {
    const on = Math.abs(V.cross(c.d, V.sub(t.p, c.p)));
    if (on < 1e-6) return { ...c, p: t.p };
    if (V.dist(t.p, m) < c.off * 0.5) return t;
  }
  return c;
}

/** Draws the center line a cut is about to follow, right across the view. */
function drawAxis(pen, k, t) {
  const [x0, y0, x1, y1] = app.rt.data(t.view).bounds;
  const ts = [[x0, y0], [x1, y0], [x0, y1], [x1, y1]].map((q) => V.dot(V.sub(q, t.p), t.d));
  const m = 4 / t.view.scale, at = (s) => toSheet(t.view, V.add(t.p, V.mul(t.d, s)));
  pen.line(at(Math.min(...ts) - m), at(Math.max(...ts) + m), 'snap-axis');
  pen.circle(toSheet(t.view, t.p), 4 * k, 'snap-center');
}

export function cancelHint(extra = '') { return `${extra.replace(/[\s·]+$/, '')}  ·  Esc or right-click to cancel`; }

// ------------------------------------------------------------------ select / move
const cursor = (c) => { const s = document.getElementById('sheet'); if ((s.dataset.cursor || '') !== c) s.dataset.cursor = c; };

function selectTool() {
  let drag = null;
  return {
    name: 'select',
    hint: () => 'Click a view, dimension, label or the title block to edit it. Drag to move. Drag empty space to pan, wheel to zoom.',
    down(ev, P) {
      const h = tbHandleAt(P);
      if (h) { drag = { kind: 'tb', h, to: tbDrag(h, P), from: P, moved: false }; return true; }
      const lv = labelAt(P);
      if (lv) {
        select({ type: 'view', id: lv.id });
        drag = { kind: 'label', v: lv, last: P, moved: false };
        return true;
      }
      const a = annoAt(P);
      if (a) {
        select({ type: 'anno', id: a.id });
        if (a.type === 'dim' || isMark(a)) {
          const v = a.view ? viewById(a.view) : null;
          const at0 = a.type === 'dim' ? toSheet(v, a.at) : a.sit ? toSheet(viewById(a.leader.view), a.leader.p) : /table|list/.test(a.type) ? tableCorner(a, app.doc) : a.at;
          drag = { kind: 'anno', a, v, off: V.sub(at0, P), from: P, moved: false };
        }
        return true;
      }
      const v = viewAt(P, 0);
      if (v) {
        select({ type: 'view', id: v.id });
        drag = { kind: 'view', v, last: P, moved: false };
        return true;
      }
      const tb = ev.target?.closest?.('[data-tb]');
      if (tb) { select({ type: 'tb', field: tb.dataset.tb }); return true; }
      select(null);
      return false; // let main.js pan
    },
    move(ev, P) {
      if (drag) {
        if (drag.kind === 'tb') {
          if (!drag.moved && V.dist(P, drag.from) < 0.5) return;
          drag.to(P);
        } else if (drag.kind === 'anno') {
          const at = V.add(P, drag.off);
          if (drag.a.type === 'dim') carryNotes(() => { drag.a.at = toModel(drag.v, at); });
          else {
            if (!drag.moved && V.dist(P, drag.from) < 0.3) return; // a click with a shaky hand
            drag.a.at = at;
            if (drag.a.sit) drag.a.sit = false; // pulled off its surface: gets an arrow instead
          }
        } else if (drag.kind === 'label') {
          const d = V.sub(P, drag.last);
          drag.last = P;
          const o = drag.v.labelOff || [0, 0];
          drag.v.labelOff = [o[0] + d[0], o[1] + d[1]];
        } else {
          const d = V.sub(P, drag.last);
          drag.last = P;
          carryNotes(() => moveView(drag.v, d));
        }
        drag.moved = true;
        renderAll();
        return;
      }
      const th = ev.target?.closest?.('#sheet') ? tbHandleAt(P) : null;
      cursor(tbCursor(th));
      const lv = th ? null : labelAt(P);
      const a = lv || th ? null : annoAt(P);
      const v = lv || a || th ? null : viewAt(P, 0);
      const nh = lv ? { type: 'label', id: lv.id } : a ? { type: 'anno', id: a.id } : v ? { type: 'view', id: v.id } : null;
      if (JSON.stringify(nh) !== JSON.stringify(app.hover)) { app.hover = nh; renderOverlay(); }
    },
    up() {
      const was = drag;
      drag = null;
      if (was?.moved) commit(); else if (was?.kind === 'tb') renderOverlay();
    },
    overlay(pen, k) { drawTbHandles(pen, k, drag?.kind === 'tb' && drag.moved && drag.h); },
    cancel() { cursor(''); },
    dbl(ev, P) {
      const a = annoAt(P);
      if (a && a.type === 'dim') { select({ type: 'anno', id: a.id, focus: 'text' }); }
      else if (a && a.type === 'note') { select({ type: 'anno', id: a.id, focus: 'note' }); }
    },
  };
}

/** Move a view; lined-up children follow along their locked axis. */
export function moveView(v, d) {
  let dx = d[0], dy = d[1];
  if (v.align === 'h') dy = 0;
  if (v.align === 'v') dx = 0;
  v.pos = [v.pos[0] + dx, v.pos[1] + dy];
  const follow = (p, ddx, ddy) => {
    for (const c of app.doc.views) {
      if (c.parent !== p.id || !c.align) continue;
      const cx = c.align === 'v' ? ddx : 0, cy = c.align === 'h' ? ddy : 0;
      if (!cx && !cy) continue;
      c.pos = [c.pos[0] + cx, c.pos[1] + cy];
      follow(c, cx, cy);
    }
  };
  follow(v, dx, dy);
}

// ------------------------------------------------------------------ new (base) view
function viewTool(opts) {
  let pending = null; // { orient, data, scale }
  let P = null;
  const t = {
    name: 'view', modal: true,
    hint: () => (pending ? cancelHint('Click on the sheet to place the view') : 'Choose an angle in the 3D window…'),
    async start() {
      const refs = Object.keys(app.doc.models).filter((r) => app.rt.models[r]?.id);
      if (!refs.length) { toast('Open an Inventor model first (top left: "Open model").'); activate('select'); return; }
      const models = refs.map((r) => ({ ref: r, name: app.rt.models[r].name, id: app.rt.models[r].id }));
      const last = opts.modelRef || refs[refs.length - 1];
      const res = await pickView({ models, modelRef: last, modelId: app.rt.models[last].id, scale: null, allowAuto: true,
        hidden: app.settings.hidden_default, tangent: app.settings.tangent_default, shaded: app.settings.shaded_default, eye: opts.eye, up: opts.up });
      t.modal = false;
      if (!res) { activate('select'); renderAll(); return; }
      busy(true, 'Projecting view…');
      try {
        const data = await fetchProjection(res.modelRef, res.eye, res.up, null);
        const scale = res.scale === 'auto' ? autoScale(data) : res.scale;
        pending = { res, data, scale };
      } catch (e) { toast(e.message, true); activate('select'); } finally { busy(false); }
      refreshHint();
      renderAll();
    },
    move(ev, p) { P = p; renderOverlay(); },
    down(ev, p) {
      if (!pending) return true;
      const { res, data, scale } = pending;
      const v = {
        id: uid('v'), kind: 'base', model: res.modelRef, eye: res.eye, up: res.up, scale,
        pos: p, anchor: center2(data), hidden: res.hidden, tangent: res.tangent, shaded: res.shaded, cmarks: app.settings.center_marks_default,
        parent: null, align: null,
      };
      addView(v);
      commit();
      select({ type: 'view', id: v.id });
      activate('projected', { parent: v.id, fromBase: true });
      return true;
    },
    overlay(pen) {
      if (!pending || !P) return;
      const { data, scale } = pending;
      ghostView(pen, { pos: P, anchor: center2(data), scale }, data);
    },
  };
  setTimeout(() => t.start(), 0);
  return t;
}

// ------------------------------------------------------------------ projected views
function projectedTool(opts) {
  let parent = opts.parent ? viewById(opts.parent) : null;
  let P = null, cand = null, token = 0;
  const sector = (p) => {
    const b = viewBox(parent, app.rt.data(parent));
    const c = [(b.x0 + b.x1) / 2, (b.y0 + b.y1) / 2];
    const dx = p[0] - c[0], dy = c[1] - p[1];
    if (Math.abs(dx) < (b.x1 - b.x0) / 2 + 5 && Math.abs(dy) < (b.y1 - b.y0) / 2 + 5) return null;
    const a = Math.atan2(dy, dx) * 180 / Math.PI;
    if (Math.abs(a) <= 22.5) return { s2: [1, 0], align: 'h' };
    if (Math.abs(a) >= 157.5) return { s2: [-1, 0], align: 'h' };
    if (a > 67.5 && a < 112.5) return { s2: [0, 1], align: 'v' };
    if (a < -67.5 && a > -112.5) return { s2: [0, -1], align: 'v' };
    return { s2: [Math.sign(dx), Math.sign(dy)], align: null, iso: true };
  };
  const orientFor = (sec) => {
    const f = frame(parent.eye, parent.up);
    if (sec.iso) {
      const sgn = app.doc.projection === 'first' ? -1 : 1;
      const eye = V3.norm(V3.add(f.eye, V3.add(V3.mul(f.right, sgn * sec.s2[0]), V3.mul(f.up, sgn * sec.s2[1]))));
      return { eye, up: f.up };
    }
    const s3 = V3.add(V3.mul(f.right, sec.s2[0]), V3.mul(f.up, sec.s2[1]));
    return childOrientation(parent, s3);
  };
  const placeFor = (sec, data, p) => {
    const c = center2(data);
    if (sec.align === 'h') return { anchor: [c[0], parent.anchor[1]], pos: [p[0], parent.pos[1]] };
    if (sec.align === 'v') return { anchor: [parent.anchor[0], c[1]], pos: [parent.pos[0], p[1]] };
    return { anchor: c, pos: p };
  };
  return {
    name: 'projected',
    hint: () => (parent
      ? cancelHint(`Move the mouse right, left, up, down or diagonally from the view, then click to place a lined-up view (diagonal = 3D iso). Click as many as you like${opts.fromBase ? '. Esc when done' : ''}`)
      : 'Click the view you want to project from.'),
    move(ev, p) {
      P = p;
      if (!parent) {
        const v = viewAt(p, 0);
        app.hover = v ? { type: 'view', id: v.id } : null;
        renderOverlay();
        return;
      }
      const sec = sector(p);
      if (!sec) { cand = null; renderOverlay(); return; }
      const o = orientFor(sec);
      const my = ++token;
      fetchProjection(parent.model, o.eye, o.up, null).then((data) => {
        if (my !== token) return;
        cand = { sec, o, data };
        renderOverlay();
      }).catch((e) => toast(e.message, true));
      if (cand && JSON.stringify(cand.sec) === JSON.stringify(sec)) renderOverlay();
    },
    down(ev, p) {
      if (!parent) {
        const v = viewAt(p, 0);
        if (v && v.kind !== 'detail') { parent = v; select({ type: 'view', id: v.id }); refreshHint(); }
        return true;
      }
      if (!cand) return true;
      const pl = placeFor(cand.sec, cand.data, p);
      const v = {
        id: uid('v'), kind: 'proj', model: parent.model, eye: cand.o.eye, up: cand.o.up, scale: parent.scale,
        pos: pl.pos, anchor: pl.anchor, hidden: cand.sec.iso ? false : parent.hidden, tangent: parent.tangent,
        shaded: parent.shaded, cmarks: parent.cmarks, parent: parent.id, align: cand.sec.align, breaks: sharedBreaks(parent, cand.sec.align),
      };
      addView(v);
      cand = null;
      commit();
      return true;
    },
    overlay(pen) {
      if (!parent || !cand || !P) return;
      const pl = placeFor(cand.sec, cand.data, P);
      ghostView(pen, { pos: pl.pos, anchor: pl.anchor, scale: parent.scale, breaks: sharedBreaks(parent, cand.sec.align) }, cand.data);
    },
    cancel() { app.hover = null; },
  };
}

// ------------------------------------------------------------------ section views
function sectionTool() {
  let parent = null, p1 = null, p2 = null, line = null, cand = null, hov = null, P = null, token = 0, axis = null;
  const constrain = (a, b, free) => {
    if (axis) { // started on a center line: stay on it when heading roughly along it
      const w = V.sub(b, a), s = V.dot(w, axis.d);
      if (Math.abs(V.cross(axis.d, w)) <= Math.abs(s) * (free ? 0.05 : 0.25)) return V.add(a, V.mul(axis.d, s));
    }
    if (free) return b;
    return Math.abs(b[0] - a[0]) >= Math.abs(b[1] - a[1]) ? [b[0], a[1]] : [a[0], b[1]];
  };
  const extend = (a, b) => {
    const u = V.norm(V.sub(b, a));
    const [x0, y0, x1, y1] = app.rt.data(parent).bounds;
    const ts = [[x0, y0], [x1, y0], [x0, y1], [x1, y1]].map((q) => V.dot(V.sub(q, a), u));
    const m = 4 / parent.scale;
    return [V.add(a, V.mul(u, Math.min(...ts) - m)), V.add(a, V.mul(u, Math.max(...ts) + m)), u];
  };
  return {
    name: 'section',
    hint: () => {
      if (!parent && hov?.kind === 'axis') return cancelHint(hov.middle ? 'Exactly in the middle of the part. Click to cut here' : 'Exactly on the center line. Click to cut here');
      if (!parent) return cancelHint('Click where the cut should pass. Near the center it snaps to the exact center line; also to circle centers, line ends and midpoints');
      if (!line) return cancelHint(`${axis ? 'On center. ' : ''}Click a second point to set the cut direction. Hold Shift for any angle`);
      return cancelHint('Move to the side you want to look from and click to place the section view');
    },
    move(ev, p) {
      P = p;
      if (!line) {
        hov = cutTarget(p, parent);
        refreshHint();
        if (!parent && !hov) { const v = viewAt(p, 0); app.hover = v ? { type: 'view', id: v.id } : null; } else app.hover = null;
        if (parent && p1) {
          const m = hov && (hov.kind === 'point' || hov.kind === 'axis') ? hov.p : toModel(parent, p);
          p2 = constrain(p1, m, ev.shiftKey);
        }
        renderOverlay();
        return;
      }
      const m = toModel(parent, p);
      const n2 = V.perp(line.u);
      const side = Math.sign(V.dot(V.sub(m, line.a), n2)) || 1;
      const s2 = V.mul(n2, side);
      const f = frame(parent.eye, parent.up);
      const s3 = V3.norm(V3.add(V3.mul(f.right, s2[0]), V3.mul(f.up, s2[1])));
      const o = childOrientation(parent, s3);
      const section = { origin: to3D(parent, line.a), normal: o.eye };
      const align = Math.abs(line.u[1]) < 1e-9 ? 'v' : Math.abs(line.u[0]) < 1e-9 ? 'h' : null;
      const my = ++token;
      fetchProjection(parent.model, o.eye, o.up, section).then((data) => {
        if (my !== token) return;
        cand = { o, section, data, align, s2 };
        renderOverlay();
      }).catch((e) => toast(e.message, true));
      renderOverlay();
    },
    down(ev, p) {
      if (!parent) {
        const g = pickGeom(p);
        if (!g) return true;
        parent = g.view;
        if (parent.kind === 'detail') { toast('Cut the original view, not the detail view.'); parent = null; return true; }
        const t = cutTarget(p);
        axis = t?.kind === 'axis' ? t : null;
        p1 = t?.kind === 'point' || axis ? t.p : t?.kind === 'circle' ? t.center : g.m;
        p2 = p1;
        refreshHint();
        return true;
      }
      if (!line) {
        if (V.dist(p1, p2) * parent.scale < 1) return true;
        const [a, b, u] = extend(p1, p2);
        line = { a, b, u };
        refreshHint();
        return true;
      }
      if (!cand) return true;
      const c = center2(cand.data);
      let anchor = c, pos = p;
      if (cand.align === 'h') { anchor = [c[0], parent.anchor[1]]; pos = [p[0], parent.pos[1]]; }
      if (cand.align === 'v') { anchor = [parent.anchor[0], c[1]]; pos = [parent.pos[0], p[1]]; }
      const letter = nextLetter();
      const v = {
        id: uid('v'), kind: 'section', model: parent.model, eye: cand.o.eye, up: cand.o.up, scale: parent.scale,
        pos, anchor, hidden: false, tangent: parent.tangent, cmarks: parent.cmarks, parent: parent.id, align: cand.align,
        section: cand.section, letter, breaks: sharedBreaks(parent, cand.align),
      };
      const sEye = app.doc.projection === 'first' ? V.mul(cand.s2, -1) : cand.s2;
      addView(v);
      addAnno({ id: uid('a'), type: 'secline', view: parent.id, p1: line.a, p2: line.b, s: sEye, letter, child: v.id });
      commit();
      select({ type: 'view', id: v.id });
      activate('select');
      return true;
    },
    overlay(pen, k) {
      if (!line) {
        if (hov?.kind === 'axis') { if (!parent) drawAxis(pen, k, hov); } else drawTarget(pen, k, hov);
        if (parent && p1 && p2) {
          const [a, b] = V.dist(p1, p2) > 1e-9 ? extend(p1, p2) : [p1, p1];
          pen.line(toSheet(parent, a), toSheet(parent, b), 'sec');
        }
        return;
      }
      pen.line(toSheet(parent, line.a), toSheet(parent, line.b), 'sec');
      if (cand && P) {
        const c = center2(cand.data);
        let anchor = c, pos = P;
        if (cand.align === 'h') { anchor = [c[0], parent.anchor[1]]; pos = [P[0], parent.pos[1]]; }
        if (cand.align === 'v') { anchor = [parent.anchor[0], c[1]]; pos = [parent.pos[0], P[1]]; }
        const tmp = { pos, anchor, scale: parent.scale, breaks: sharedBreaks(parent, cand.align) };
        ghostView(pen, tmp, cand.data);
        const T = (q) => toSheet(tmp, q);
        pen.hatch(cand.data.hatch.map((l) => l.map(T)));
      }
    },
    cancel() { app.hover = null; },
  };
}

// ------------------------------------------------------------------ detail views
function detailTool() {
  let parent = null, c = null, r = null, P = null, hov = null;
  return {
    name: 'detail',
    hint: () => (!parent ? cancelHint('Click the center of the area to magnify')
      : r === null ? cancelHint('Move out to size the circle, then click')
        : cancelHint('Click to place the detail view')),
    move(ev, p) {
      P = p;
      if (!parent) { hov = targetFrom(pickGeom(p)); }
      renderOverlay();
    },
    down(ev, p) {
      if (!parent) {
        const g = pickGeom(p);
        if (!g || g.view.kind === 'detail') return true;
        parent = g.view;
        const t = targetFrom(g);
        c = t && t.kind === 'point' ? t.p : g.m;
        refreshHint();
        return true;
      }
      if (r === null) {
        r = Math.max(V.dist(toModel(parent, p), c), 2 / parent.scale);
        refreshHint();
        return true;
      }
      const letter = nextLetter();
      const target = parent.scale * 2;
      const scale = [...SCALES].reverse().find((s) => s >= target - 1e-9) || target;
      const v = {
        id: uid('v'), kind: 'detail', model: parent.model, eye: parent.eye, up: parent.up, scale,
        pos: p, anchor: c, hidden: parent.hidden, tangent: parent.tangent, shaded: parent.shaded, cmarks: parent.cmarks,
        parent: parent.id, align: null, detail: { c, r }, letter,
      };
      addView(v);
      addAnno({ id: uid('a'), type: 'detcircle', view: parent.id, c, r, letter, child: v.id });
      commit();
      select({ type: 'view', id: v.id });
      activate('select');
      return true;
    },
    overlay(pen, k) {
      if (!parent) { drawTarget(pen, k, hov); return; }
      const rr = r ?? V.dist(toModel(parent, P || toSheet(parent, c)), c);
      pen.circle(toSheet(parent, c), rr * parent.scale, 'thick');
      if (r !== null && P) {
        const s = parent.scale * 2;
        pen.circle(P, r * s, 'ghost');
      }
    },
  };
}

// ------------------------------------------------------------------ dimensions
function autoOrient(p1, p2, at) {
  const dx = Math.abs(p2[0] - p1[0]), dy = Math.abs(p2[1] - p1[1]);
  if (dy < 1e-6) return 'h';
  if (dx < 1e-6) return 'v';
  const inX = at[0] >= Math.min(p1[0], p2[0]) && at[0] <= Math.max(p1[0], p2[0]);
  const inY = at[1] >= Math.min(p1[1], p2[1]) && at[1] <= Math.max(p1[1], p2[1]);
  if (inX && !inY) return 'h';
  if (inY && !inX) return 'v';
  return 'a';
}

export function closestOnSeg(p, a, b) {
  const ab = V.sub(b, a), t = Math.max(0, Math.min(1, V.dot(V.sub(p, a), ab) / (V.dot(ab, ab) || 1)));
  return V.add(a, V.mul(ab, t));
}
function footOnLine(p, a, b) {
  const u = V.norm(V.sub(b, a));
  return V.add(a, V.mul(u, V.dot(V.sub(p, a), u)));
}

function dimTool() {
  let picks = [], pending = null, lock = null, P = null, hov = null, dia = false, measure = null;
  const view = () => picks[0]?.view;

  function build(m) {
    const [a, b] = picks;
    const v = view();
    const base = { type: 'dim', view: v.id, at: m, tol: { type: 'none' }, ...cornersOf(a, b) };
    if (!b) {
      if (a.kind === 'line') return { ...base, kind: 'linear', p1: a.a, p2: a.b, orient: lock || autoOrient(a.a, a.b, m), dia };
      if (a.kind === 'circle') {
        const mode = dia === 'flip' ? (a.full ? 'rad' : 'dia') : (a.full ? 'dia' : 'rad');
        return { ...base, kind: 'radial', center: a.center, r: a.r, mode, ...(a.e?.ring ? { suffix: ' B.C.' } : {}) };
      }
      return null;
    }
    if (a.kind === 'circle' && b.kind === 'circle') {
      // which side of the circles to measure on, if they share a center: where the second one was clicked
      const circ = { c1: a.center, r1: a.r, c2: b.center, r2: b.r, dir: V.norm(V.sub(b.click, b.center)) };
      const same = concentric(circ);
      if (!same || Math.abs(a.r - b.r) > 1e-6) {
        const mode = same ? 'near' : measure || 'center';
        const side = Math.abs(circ.dir[0]) >= Math.abs(circ.dir[1]) ? 'h' : 'v';
        const orient = lock || (same ? side : autoOrient(a.center, b.center, m));
        return { ...base, kind: 'linear', ...circlePoints(circ, mode, orient), circ, span: mode, orient, dia };
      }
    }
    const asPt = (t) => (t.kind === 'point' ? t.p : t.kind === 'circle' ? t.center : null);
    const pa = asPt(a), pb = asPt(b);
    if (pa && pb) return { ...base, kind: 'linear', p1: pa, p2: pb, orient: lock || autoOrient(pa, pb, m), dia };
    if (pa || pb) {
      const pt = pa || pb, ln = pa ? b : a;
      const foot = footOnLine(pt, ln.a, ln.b);
      const u = V.norm(V.sub(ln.b, ln.a));
      const n = V.perp(u);
      const orient = Math.abs(u[1]) < 1e-9 ? 'v' : Math.abs(u[0]) < 1e-9 ? 'h' : 'n';
      return { ...base, kind: 'linear', p1: pt, p2: foot, orient, dir: n, dia };
    }
    // two lines
    const u1 = V.norm(V.sub(a.b, a.a)), u2 = V.norm(V.sub(b.b, b.a));
    if (Math.abs(V.cross(u1, u2)) < 1e-6) {
      const p1 = closestOnSeg(a.click, a.a, a.b);
      const p2 = closestOnSeg(b.click, b.a, b.b);
      const n = V.perp(u1);
      const orient = Math.abs(u1[1]) < 1e-9 ? 'v' : Math.abs(u1[0]) < 1e-9 ? 'h' : 'n';
      return { ...base, kind: 'linear', p1, p2, orient, dir: n, dia };
    }
    // angle between two lines
    const den = V.cross(u1, u2);
    const t = V.cross(V.sub(b.a, a.a), u2) / den;
    const vertex = V.add(a.a, V.mul(u1, t));
    const span = (ln, u) => {
      const ts = [V.dot(V.sub(ln.a, vertex), u), V.dot(V.sub(ln.b, vertex), u)];
      return [Math.max(0, -Math.min(...ts)), Math.max(0, Math.max(...ts))];
    };
    return { ...base, kind: 'angle', vertex, d1: u1, d2: u2, L1: span(a, u1), L2: span(b, u2) };
  }

  /** The last pick the other way: a rounding instead of the corner it replaced, or back. Null if it isn't either. */
  const swapped = () => {
    const t = picks[picks.length - 1];
    if (t?.sharp) return { view: t.view, kind: 'circle', center: t.sharp.e.center, r: t.sharp.e.r, full: false, click: t.click, e: t.sharp.e };
    const s = t?.kind === 'circle' && !t.full && sharps(t.view).find((x) => x.e === t.e);
    return s ? { view: t.view, kind: 'point', p: s.p, ptype: 'sharp', click: t.click, sharp: s } : null;
  };
  const swapHint = () => (swapped() ? `S = use the ${picks[picks.length - 1].sharp ? 'rounding (radius)' : 'sharp corner from before it was rounded'} · ` : '');

  const tool = {
    name: 'dim',
    hint: () => {
      if (!picks.length && hov?.sharp) return 'The sharp corner from before it was rounded. Click to measure from here';
      if (!picks.length) return 'Click a line (length), circle (diameter), arc (radius), or a point. Two circles, lines or points = distance between them. Circles also snap at top, bottom, left and right';
      if (!pending) return cancelHint(`Click a second point or line. ${swapHint()}`);
      const extra = pending.kind === 'linear' && pending.orient !== 'n' ? 'H / V / A = horizontal, vertical, aligned · D = add Ø · ' : pending.kind === 'radial' ? 'D = switch diameter / radius · ' : '';
      const more = pending.circ && !concentric(pending.circ) ? `E = measure ${{ center: 'closest edges', near: 'farthest edges', far: 'centers' }[pending.span]} · ` : '';
      return cancelHint(`${picks.length > 1 ? 'Click to place it' : 'Click empty space to place it, or click a second thing to measure between'}. ${swapHint()}${more}${extra}`);
    },
    move(ev, p) {
      P = p;
      const was = hov?.sharp;
      hov = picks.length > 1 ? null : targetFrom(pickGeom(p, view() || null, true));
      if (was !== hov?.sharp) refreshHint();
      if (picks.length && pending !== undefined) {
        const m = toModel(view(), p);
        pending = build(m);
      }
      renderOverlay();
    },
    down(ev, p) {
      const t = targetFrom(pickGeom(p, view() || null, true));
      if (!picks.length) {
        if (!t) return true;
        picks = [t];
        pending = build(toModel(t.view, p));
        refreshHint(); renderOverlay();
        return true;
      }
      const sameAsFirst = t && t.kind === picks[0].kind &&
        ((t.kind === 'point' && V.dist(t.p, picks[0].p) < 1e-9) || (t.e && t.e === picks[0].e));
      if (picks.length === 1 && t && !sameAsFirst && t.view === view()) {
        // clicked more geometry: measure between the two picks
        picks.push(t);
        const nb = build(toModel(view(), p));
        if (nb) { pending = nb; refreshHint(); renderOverlay(); return true; }
        picks.pop();
      }
      if (pending) {
        pending.at = toModel(view(), p);
        const d = { ...pending, id: uid('d') };
        addAnno(d);
        commit();
        reset();
      }
      return true;
    },
    key(ev) {
      const k = ev.key.toLowerCase();
      const other = k === 's' && !ev.ctrlKey && picks.length ? swapped() : null;
      if (other) {
        picks[picks.length - 1] = other;
        pending = build(P ? toModel(view(), P) : other.click);
        refreshHint();
        renderOverlay();
        return true;
      }
      if (!pending) return false;
      if (pending.kind === 'linear' && pending.orient !== 'n' && ['h', 'v', 'a'].includes(k)) {
        lock = k;
        if (P) pending = build(toModel(view(), P)); else pending.orient = k;
        renderOverlay();
        return true;
      }
      if (k === 'e' && pending.circ && !concentric(pending.circ)) {
        measure = { center: 'near', near: 'far', far: 'center' }[pending.span];
        pending = build(P ? toModel(view(), P) : pending.at);
        refreshHint();
        renderOverlay();
        return true;
      }
      if (k === 'd') {
        if (pending.kind === 'radial') dia = dia === 'flip' ? false : 'flip';
        else dia = !dia;
        if (P) pending = build(toModel(view(), P));
        renderOverlay();
        return true;
      }
      return false;
    },
    escape() {
      if (picks.length) { reset(); return true; }
      return false;
    },
    overlay(pen, k) {
      drawTarget(pen, k, hov);
      for (const t of picks) drawTarget(pen, k, t, 'pick-edge');
      if (picks.length && !pending && P && picks[0].kind === 'point') {
        pen.line(toSheet(view(), picks[0].p), P, 'ghost');
      }
      if (pending) {
        pen.open('class="preview"');
        drawAnnotation(pen, pending, app.doc, app.rt);
        pen.close();
      }
    },
  };
  function reset() { picks = []; pending = null; lock = null; dia = false; measure = null; refreshHint(); renderOverlay(); }
  return tool;
}

// ------------------------------------------------------------------ center lines / marks
function clineTool() {
  let first = null, hov = null, P = null;
  return {
    name: 'cline',
    hint: () => (first ? cancelHint('Click the second line (or point)') : 'Click two parallel lines (e.g. both sides of a shaft) or two points'),
    move(ev, p) { P = p; hov = targetFrom(pickGeom(p, first?.view || null)); renderOverlay(); },
    down(ev, p) {
      const t = targetFrom(pickGeom(p, first?.view || null));
      if (!t || t.kind === 'circle') return true;
      if (!first) { first = t; refreshHint(); renderOverlay(); return true; }
      const v = first.view;
      let p1, p2;
      if (first.kind === 'line' && t.kind === 'line') {
        const u = V.norm(V.sub(first.b, first.a));
        const u2 = V.norm(V.sub(t.b, t.a));
        if (Math.abs(V.cross(u, u2)) > 1e-4) { toast('Those lines are not parallel. Pick two parallel lines or two points.', true); return true; }
        const n = V.perp(u);
        const off = V.dot(V.sub(t.a, first.a), n) / 2;
        const ts = [first.a, first.b, t.a, t.b].map((q) => V.dot(V.sub(q, first.a), u));
        const m0 = V.add(first.a, V.mul(n, off));
        p1 = V.add(m0, V.mul(u, Math.min(...ts)));
        p2 = V.add(m0, V.mul(u, Math.max(...ts)));
      } else if (first.kind === 'point' && t.kind === 'point') {
        p1 = first.p; p2 = t.p;
      } else { toast('Pick two lines or two points.', true); return true; }
      addAnno({ id: uid('a'), type: 'cline', view: v.id, p1, p2 });
      first = null;
      commit();
      refreshHint();
      return true;
    },
    escape() { if (first) { first = null; refreshHint(); renderOverlay(); return true; } return false; },
    overlay(pen, k) { drawTarget(pen, k, hov); drawTarget(pen, k, first, 'pick-edge'); },
  };
}

function cmarkTool() {
  let hov = null;
  return {
    name: 'cmark',
    hint: () => 'Click a circle or arc to add a center mark',
    move(ev, p) { const t = targetFrom(pickGeom(p)); hov = t && t.kind === 'circle' ? t : null; renderOverlay(); },
    down(ev, p) {
      const t = targetFrom(pickGeom(p));
      if (!t || t.kind !== 'circle') return true;
      addAnno({ id: uid('a'), type: 'cmark', view: t.view.id, c: t.center, r: t.r });
      commit();
      return true;
    },
    overlay(pen, k) { drawTarget(pen, k, hov); },
  };
}

// ------------------------------------------------------------------ notes
/** What an arrow would point at from here: a dimension, or the nearest point on the part. Null in empty space. */
export function pickLeader(p, noteId = null, partOnly = false) {
  const a = partOnly ? null : annoAt(p);
  if (a && a.type === 'dim') return { leader: { anno: a.id }, dim: a };
  if (a && a.id === noteId) return null;
  const t = targetFrom(pickGeom(p, null, 'quad'));
  if (!t) return null;
  const pt = t.kind === 'point' ? t.p : t.kind === 'circle' ? V.add(t.center, V.mul(V.norm(V.sub(t.click, t.center)), t.r)) : closestOnSeg(t.click, t.a, t.b);
  // which way the surface runs there, for symbols that stand on it
  const u = t.kind === 'line' ? V.norm(V.sub(t.b, t.a)) : t.kind === 'circle' ? V.perp(V.norm(V.sub(pt, t.center))) : null;
  return { leader: { view: t.view.id, p: pt, ...(u ? { t: u } : {}) }, t };
}

const NEW_NOTE = 'NOTE';

/** Click anywhere: a text box lands there, ready to type into on the right. */
function noteTool(opts = {}) {
  if (opts.noteId) return arrowTool(opts.noteId);
  let P = null;
  const make = (at) => ({ id: uid('a'), type: 'note', at, text: NEW_NOTE, leader: null });
  return {
    name: 'note',
    hint: () => cancelHint('Click where the text should go, then type it in the panel on the right'),
    move(ev, p) { P = p; renderOverlay(); },
    down(ev, p) {
      ev.preventDefault?.(); // keep the click from taking the cursor out of the text field
      const a = make(p);
      addAnno(a);
      activate('select');
      app.sel = { type: 'anno', id: a.id, focus: 'note' };
      commit();
      return true;
    },
    overlay(pen) {
      if (!P) return;
      pen.open('class="note-preview"');
      drawAnnotation(pen, make(P), app.doc, app.rt);
      pen.close();
    },
  };
}

/** Add or move a note's arrow: it follows the cursor and lands exactly as shown. */
function arrowTool(noteId) {
  let cur = null;
  const note = () => annoById(noteId);
  const leaderAt = (p) => pickLeader(p, noteId) || { leader: { at: p } };
  const shown = (on) => document.querySelector(`#content [data-anno="${noteId}"]`)?.classList.toggle('being-moved', on);
  return {
    name: 'arrow',
    hint: () => cancelHint('Click where the arrow should point. It snaps to the part and to dimensions'),
    move(ev, p) {
      cur = leaderAt(p);
      app.hover = cur.dim ? { type: 'anno', id: cur.dim.id } : null;
      renderOverlay();
    },
    down(ev, p) {
      if (note()) {
        note().leader = leaderAt(p).leader;
        app.sel = { type: 'anno', id: noteId };
        commit();
      }
      activate('select');
      return true;
    },
    overlay(pen, k) {
      if (!cur || !note()) return;
      shown(true); // the preview stands in for the note while it has the arrow on it
      drawTarget(pen, k, cur.t);
      pen.open('class="note-preview"');
      drawAnnotation(pen, { ...note(), leader: cur.leader }, app.doc, app.rt, app.hits);
      pen.close();
    },
    cancel() { app.hover = null; shown(false); },
  };
}

/** Thread callout: click what the arrow points at (or empty space for none), click where the text goes, pick the thread. */
function threadTool() {
  let leader = null, hov = null, P = null;
  return {
    name: 'thread',
    hint: () => (leader ? cancelHint('Now click where the text should go')
      : 'Click the part or a dimension for the arrow to point at, or click empty space for text with no arrow. You pick the thread next'),
    move(ev, p) {
      P = p;
      if (!leader) {
        const r = pickLeader(p);
        hov = r?.t || null;
        app.hover = r?.dim ? { type: 'anno', id: r.dim.id } : null;
      }
      renderOverlay();
    },
    async down(ev, p) {
      if (!leader) {
        const r = pickLeader(p);
        if (r) { leader = r.leader; app.hover = null; hov = null; refreshHint(); renderOverlay(); return true; }
      }
      const text = await threadDialog(app.doc);
      if (text) {
        const a = { id: uid('a'), type: 'note', at: p, text, leader };
        addAnno(a);
        app.sel = { type: 'anno', id: a.id };
        commit();
      }
      leader = null;
      refreshHint();
      renderOverlay();
      return true;
    },
    escape() { if (leader) { leader = null; refreshHint(); renderOverlay(); return true; } return false; },
    overlay(pen, k) {
      drawTarget(pen, k, hov);
      if (leader && P) {
        pen.open('class="note-preview"');
        drawAnnotation(pen, { id: 'preview', type: 'note', at: P, text: 'THREAD', leader }, app.doc, app.rt, app.hits);
        pen.close();
      }
    },
    cancel() { app.hover = null; },
  };
}

// ------------------------------------------------------------------ registry
export const TOOLS = {
  select: selectTool,
  view: viewTool,
  projected: projectedTool,
  section: sectionTool,
  detail: detailTool,
  dim: dimTool,
  cline: clineTool,
  cmark: cmarkTool,
  note: noteTool,
  thread: threadTool,
  ...MORE,
};

/** Delete a view or annotation, plus anything that depends on it. */
export function deleteSelection() {
  const s = app.sel;
  if (!s || s.type === 'tb') return;
  const killViews = new Set();
  const killAnnos = new Set();
  if (s.type === 'anno') {
    const a = annoById(s.id);
    if (!a) return;
    killAnnos.add(a.id);
    if (a.child) killViews.add(a.child);
  } else killViews.add(s.id);
  remove(killViews, killAnnos);
  app.sel = null;
  commit();
}

/** Take views and annotations out of the drawing, with everything that depends on them. */
export function remove(killViews, killAnnos) {
  const doc = app.doc;
  let grew = true;
  while (grew) {
    grew = false;
    for (const v of doc.views) {
      if (killViews.has(v.id)) continue;
      if (v.parent && killViews.has(v.parent) && v.kind === 'detail') { killViews.add(v.id); grew = true; }
    }
  }
  for (const a of doc.annos) {
    if (a.view && killViews.has(a.view)) killAnnos.add(a.id);
    if (a.child && killViews.has(a.child)) killAnnos.add(a.id);
  }
  for (const a of doc.annos) {
    if (!a.leader || !(killViews.has(a.leader.view) || killAnnos.has(a.leader.anno))) continue;
    if (['finish', 'datum', 'balloon'].includes(a.type)) killAnnos.add(a.id); // mean nothing without what they point at
    else a.leader = null;
  }
  for (const v of doc.views) {
    if (v.parent && killViews.has(v.parent) && !killViews.has(v.id)) { v.parent = null; v.align = null; if (v.kind === 'proj') v.kind = 'base'; }
  }
  doc.views = doc.views.filter((v) => !killViews.has(v.id));
  doc.annos = doc.annos.filter((a) => !killAnnos.has(a.id));
}

export { projKey };
