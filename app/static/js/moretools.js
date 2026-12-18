// The other drawing tools: hole notes, rows of dimensions, bolt circles, symbols and balloons.
// Breaks, cutaways and tables are in viewtools.js.
import { V, V3, viewsOn, uid, api } from './util.js';
import {
  app, commit, renderOverlay, toast, busy, select, pickGeom, viewAt, viewById, shownEdges,
  toSheet, toModel, viewBox, addAnno, loadParts, locked,
} from './core.js';
import { drawAnnotation, dimStrings } from './render.js';
import { activate, refreshHint, targetFrom, drawTarget, cancelHint, closestOnSeg, pickLeader, cornersOf } from './tools.js';
import { loadHoles, holeAt, sameHoles, holeData } from './holes.js';
import { textW } from './lettering.js';
import { listFor, sitAngle } from './marks.js';
import { VIEW_TOOLS } from './viewtools.js';

const step = () => Math.max(app.doc.textHeight * 2.8, 7); // paper distance between rows of dimensions

function preview(pen, annos, cls = 'note-preview') {
  pen.open(`class="${cls}"`);
  for (const a of annos) drawAnnotation(pen, a, app.doc, app.rt, app.hits);
  pen.close();
}

/** Like targetFrom, but only edges: corners don't get in the way, and clicking the middle of a circle counts as clicking the circle (small holes are all middle). */
function circleOr(p, view = null) {
  const g = pickGeom(p, view), t = targetFrom(g);
  if (t?.kind !== 'point') return t;
  if (t.ptype !== 'center') return targetFrom({ ...g, point: null });
  const off = (e) => Math.abs(V.dist(g.m, e.center) - e.r);
  const e = shownEdges(t.view).filter((x) => (x.type === 'circle' || x.type === 'arc') && !x.ring && V.dist(x.center, t.p) < 1e-6).sort((a, b) => off(a) - off(b))[0];
  return e ? { view: t.view, kind: 'circle', center: e.center, r: e.r, full: e.type === 'circle', click: V.dist(g.m, e.center) > 1e-6 ? g.m : V.add(e.center, [e.r, 0]), e } : t;
}

// ------------------------------------------------------------------ hole notes
function holeTool() {
  let pick = null, hov = null, P = null;
  for (const ref of new Set(viewsOn(app.doc).map((v) => v.model))) loadHoles(app.rt, ref).catch((e) => toast(e.message, true));
  const at = (p) => {
    const t = circleOr(p);
    const list = t && app.rt.models[t.view.model]?.holeList;
    const h = holeAt(list, t?.view, t);
    return h ? { t, h, list } : null;
  };
  const make = (p) => {
    const { t, h, list } = pick;
    const c = t.kind === 'circle' ? V.add(t.center, V.mul(V.norm(V.sub(toModel(t.view, p), t.center)), t.r)) : closestOnSeg(t.click, t.a, t.b);
    return { id: 'preview', type: 'note', at: p, text: '', leader: { view: t.view.id, p: c }, qty: Math.max(1, sameHoles(list, h).length),
      drill: !!h.thread && !h.through, hole: { ...holeData(h, t.view), model: t.view.model } };
  };
  return {
    name: 'hole',
    hint: () => (pick ? cancelHint('Click where the note should go')
      : 'Click a hole: its circle, or its side wall in a section view. Size, depth, counterbore, thread and how many are filled in'),
    move(ev, p) { P = p; hov = pick ? null : at(p); renderOverlay(); },
    down(ev, p) {
      if (pick) {
        const a = addAnno({ ...make(p), id: uid('a') });
        pick = null;
        commit();
        select({ type: 'anno', id: a.id });
        refreshHint();
        return true;
      }
      pick = at(p);
      if (!pick && circleOr(p)?.kind === 'circle') toast('That isn\'t a hole. Use Dimension for the size of an outside circle or an arc.');
      hov = null;
      refreshHint();
      renderOverlay();
      return true;
    },
    escape() { if (!pick) return false; pick = null; refreshHint(); renderOverlay(); return true; },
    overlay(pen, k) {
      if (hov) drawTarget(pen, k, hov.t);
      if (pick) { drawTarget(pen, k, pick.t, 'pick-edge'); if (P) preview(pen, [make(P)]); }
    },
  };
}

// ------------------------------------------------------------------ rows of dimensions
/** Something to measure to: a spot, and for straight edges the only way it can be measured. */
function rowPick(t) {
  if (!t) return null;
  if (t.kind === 'point') return { t, p: t.p };
  if (t.kind === 'circle') return { t, p: t.center };
  const u = V.norm(V.sub(t.b, t.a));
  const near = V.dist(t.click, t.a) < V.dist(t.click, t.b) ? t.a : t.b;
  return { t, p: near, ends: [t.a, t.b], only: Math.abs(u[0]) < 1e-6 ? 'h' : Math.abs(u[1]) < 1e-6 ? 'v' : null };
}

/** Move numbers apart until none are closer than gap, each as little as possible. */
function spread(xs, gap) {
  const order = xs.map((x, i) => [x, i]).sort((a, b) => a[0] - b[0]);
  const first = (g) => g.sum / g.ids.length - ((g.ids.length - 1) * gap) / 2;
  const groups = [];
  for (const [x, i] of order) {
    let g = { ids: [i], sum: x };
    while (groups.length && first(groups.at(-1)) + groups.at(-1).ids.length * gap > first(g) + 1e-9) {
      const o = groups.pop();
      g = { ids: [...o.ids, ...g.ids], sum: o.sum + g.sum };
    }
    groups.push(g);
  }
  const out = [];
  for (const g of groups) g.ids.forEach((i, k) => { out[i] = first(g) + k * gap; });
  return out;
}

const ROW = {
  baseline: { first: 'Click the edge or point everything is measured from', more: 'Click each thing to measure to' },
  chain: { first: 'Click the first edge, hole or point', more: 'Click the next ones along' },
  ordinate: { first: 'Click the edge or point that counts as zero', more: 'Click each thing to give a distance to' },
};

function rowTool(kind) {
  let picks = [], lock = null, hov = null, P = null;
  const need = kind === 'ordinate' ? 1 : 2;
  const view = () => picks[0]?.t.view;
  const only = () => picks.find((q) => q.only)?.only;
  const orient = (p) => {
    if (only() || lock) return only() || lock;
    const b = viewBox(view(), app.rt.data(view()));
    const out = [Math.max(b.x0 - p[0], p[0] - b.x1), Math.max(b.y0 - p[1], p[1] - b.y1)];
    return out[0] > out[1] ? 'v' : 'h';
  };

  /** The finished row, with its first line of numbers level with p. */
  function build(p) {
    const v = view(), o = orient(p), k = o === 'h' ? 0 : 1, group = uid('g');
    const S = (q) => toSheet(v, q);
    const M = (along, level) => toModel(v, k ? [level, along] : [along, level]);
    const level0 = p[1 - k];
    // from a straight edge, start at the end nearest the row
    const from = (q) => (q.ends && q.only ? { ...q, p: [...q.ends].sort((a, b) => Math.abs(S(a)[1 - k] - level0) - Math.abs(S(b)[1 - k] - level0))[0] } : q);
    const row = picks.map(from);
    const mean = picks.reduce((s, q) => s + S(q.p)[1 - k], 0) / picks.length;
    const away = level0 < mean ? -1 : 1;
    const base = { type: 'dim', view: v.id, group, tol: { type: 'none' } };
    const seen = [];
    const uniq = row.filter((q) => !seen.some((c) => Math.abs(c - q.p[k]) < 1e-5) && seen.push(q.p[k]));
    if (kind === 'ordinate') {
      const at = spread(uniq.map((q) => S(q.p)[k]), app.doc.textHeight * 1.7);
      return uniq.map((q, i) => ({ ...base, kind: 'ordinate', axis: k ? 'y' : 'x', p0: row[0].p, p: q.p, at: M(at[i], level0), ...cornersOf(q.t) }));
    }
    const dim = (a, b, lv) => ({ ...base, kind: 'linear', orient: o, p1: a.p, p2: b.p, at: M((S(a.p)[k] + S(b.p)[k]) / 2, level0 + away * lv * step()), ...cornersOf(a.t, b.t) });
    if (kind === 'baseline') {
      const rows = { '-1': 0, 1: 0 }; // each side of the starting edge stacks up by itself
      const zero = uniq[0];
      return uniq.slice(1).sort((a, b) => Math.abs(a.p[k] - zero.p[k]) - Math.abs(b.p[k] - zero.p[k]))
        .map((q) => dim(zero, q, rows[Math.sign(q.p[k] - zero.p[k])]++));
    }
    const line = [...uniq].sort((a, b) => S(a.p)[k] - S(b.p)[k]);
    let tight = 0;
    return line.slice(1).map((q, i) => {
      const s = dimStrings(dim(line[i], q, 0), app.doc);
      const room = Math.abs(S(q.p)[k] - S(line[i].p)[k]);
      const w = Math.max(...[s.main, s.upper, s.lower].filter(Boolean).map((x) => textW(x, app.doc.textHeight))) + 8; // number, arrows and a little air
      tight = room >= w ? 0 : tight + 1; // one that won't fit between its neighbors goes a row out
      return dim(line[i], q, tight);
    });
  }
  const reset = () => { picks = []; lock = null; refreshHint(); renderOverlay(); };
  const place = (p) => {
    const made = build(p);
    if (!made.length) return;
    for (const d of made) addAnno({ ...d, id: uid('d') });
    commit();
    reset();
  };
  return {
    name: kind,
    hint: () => {
      if (!picks.length) return cancelHint(ROW[kind].first);
      const go = picks.length >= need ? '. Then click empty space to place the row' : '';
      return cancelHint(`${ROW[kind].more}${go}${only() ? '' : ' · H / V = measure across / up'}`);
    },
    move(ev, p) { P = p; hov = targetFrom(pickGeom(p, view() || null, 'sharp')); renderOverlay(); },
    down(ev, p) {
      const q = rowPick(targetFrom(pickGeom(p, view() || null, 'sharp')));
      if (!q) { if (picks.length >= need) place(p); return true; }
      const had = picks.findIndex((x) => V.dist(x.p, q.p) < 1e-6);
      if (had > 0) picks.splice(had, 1); // clicked again: leave it out
      else if (had < 0) {
        const dir = only() || lock;
        if (q.only && dir && q.only !== dir) {
          toast(`That edge can't go in this row, which measures ${dir === 'h' ? 'across' : 'up and down'}. Start another row for it.`);
          return true;
        }
        picks.push(q);
      }
      refreshHint();
      renderOverlay();
      return true;
    },
    key(ev) {
      const k = ev.key.toLowerCase();
      if (picks.length && (k === 'h' || k === 'v')) { if (!only()) lock = k; renderOverlay(); return true; }
      if (k === 'enter' && picks.length >= need && P) { place(P); return true; }
      return false;
    },
    escape() { if (!picks.length) return false; reset(); return true; },
    overlay(pen, k) {
      drawTarget(pen, k, hov);
      for (const q of picks) drawTarget(pen, k, q.t, 'pick-edge');
      if (picks.length >= need && P && !hov) preview(pen, build(P), 'preview');
    },
  };
}

// ------------------------------------------------------------------ bolt circles
/** The ring of same-size holes that a picked one belongs to: { c, r, holes }, or null. */
function findRing(v, t) {
  const circles = [];
  for (const e of shownEdges(v)) {
    if (e.type === 'circle' && e.kind === 'visible' && !e.ring && !circles.some((q) => V.dist(q.c, e.center) < 1e-3 && Math.abs(q.r - e.r) < 1e-3)) circles.push({ c: e.center, r: e.r });
  }
  const same = circles.filter((q) => Math.abs(q.r - t.r) < 1e-3);
  if (same.length < 3) return null;
  const mean = V.mul(same.reduce((s, q) => V.add(s, q.c), [0, 0]), 1 / same.length);
  const b = app.rt.data(v).bounds;
  let best = null;
  for (const c of [...circles.map((q) => q.c), mean, [(b[0] + b[2]) / 2, (b[1] + b[3]) / 2]]) {
    const R = V.dist(c, t.center);
    if (R < t.r) continue;
    const holes = same.filter((q) => Math.abs(V.dist(q.c, c) - R) < 0.02);
    if (holes.length >= 3 && (!best || holes.length > best.holes.length)) best = { c, r: R, holes };
  }
  return best;
}

/** Circle through the centers of three picked holes (null if they are in a straight line). */
function ringThrough(ts) {
  const [a, b, c] = ts.map((t) => t.center);
  const q = V.sub(b, a), w = V.sub(c, a), d = 2 * V.cross(q, w);
  if (Math.abs(d) < 1e-6) return null;
  const q2 = V.dot(q, q), w2 = V.dot(w, w);
  const u = [(w[1] * q2 - q[1] * w2) / d, (q[0] * w2 - w[0] * q2) / d];
  return { c: V.add(a, u), r: V.len(u), holes: ts.map((t) => ({ c: t.center, r: t.r })) };
}

function boltTool() {
  let picks = [], hov = null, ring = null;
  const circleAt = (p) => { const t = circleOr(p, picks[0]?.view || null); return t?.kind === 'circle' && t.full && !t.e.ring ? t : null; };
  const anno = (v, r) => ({ id: uid('a'), type: 'bcircle', view: v.id, c: r.c, r: r.r, holes: r.holes });
  return {
    name: 'bcircle',
    hint: () => cancelHint(picks.length ? `Click ${3 - picks.length} more hole${picks.length === 2 ? '' : 's'} on the same ring` : 'Click any hole in the ring. Afterwards, use Dimension on the dashed circle for its size'),
    move(ev, p) {
      hov = circleAt(p);
      ring = hov && (picks.length === 2 ? ringThrough([...picks, hov]) : picks.length ? null : findRing(hov.view, hov));
      renderOverlay();
    },
    down(ev, p) {
      const t = circleAt(p);
      if (!t || picks.some((q) => V.dist(q.center, t.center) < 1e-6)) return true;
      let r = picks.length ? null : findRing(t.view, t);
      if (!r) {
        picks.push(t);
        if (picks.length === 1) toast('No ring found around that hole by itself. Click two more holes on it.');
        if (picks.length < 3) { refreshHint(); renderOverlay(); return true; }
        r = ringThrough(picks);
        if (!r) toast('Those three are in a straight line, so there is no circle through them.', true);
      }
      const v = t.view;
      picks = [];
      ring = null;
      if (r && app.doc.annos.some((a) => a.type === 'bcircle' && a.view === v.id && V.dist(a.c, r.c) < 1e-3 && Math.abs(a.r - r.r) < 1e-3)) toast('That bolt circle is already there.');
      else if (r) { addAnno(anno(v, r)); commit(); }
      refreshHint();
      renderOverlay();
      return true;
    },
    escape() { if (!picks.length) return false; picks = []; refreshHint(); renderOverlay(); return true; },
    overlay(pen, k) {
      drawTarget(pen, k, hov);
      for (const t of picks) drawTarget(pen, k, t, 'pick-edge');
      if (ring && hov) preview(pen, [anno(hov.view, ring)], 'preview');
    },
  };
}

// ------------------------------------------------------------------ symbols with an arrow
const datums = () => [...new Set(app.doc.annos.filter((a) => a.type === 'datum').map((a) => a.letter))].sort();

const SYMBOLS = {
  finish: {
    what: 'Click the surface (its edge in a view)', need: true,
    then: 'Click beside the edge to stand the mark on it, or farther away for an arrow',
    make: () => ({ ra: app.doc.units === 'in' ? '63' : '1.6', ru: app.doc.units, how: 'machined' }),
  },
  gdt: {
    what: 'Click what the frame is about: an edge, a hole or a dimension. Or empty space for no arrow',
    then: 'Click where the frame should go',
    make: () => ({ rows: [{ sym: 'position', dia: true, tol: app.doc.units === 'in' ? 0.254 : 0.25, mod: '', refs: (datums().length ? datums().slice(0, 3) : ['A']).map((l) => ({ l })) }] }),
  },
  datum: {
    what: 'Click the surface (its edge in a view) that gets the datum letter', need: true, then: 'Click where the letter should go',
    make: () => ({ letter: [...'ABCDEFGHJKLMNPRTUVWY'].find((c) => !datums().includes(c)) || 'A' }),
  },
  revtag: {
    what: 'Click what changed, or empty space for no arrow', then: 'Click where the triangle should go',
    make: () => ({ letter: app.doc.revs.at(-1)?.rev || app.doc.title.rev || 'A' }),
  },
  balloon: {
    what: 'Click a part', need: true, then: 'Click where the balloon should go', again: true,
    make: (x) => ({ model: x.model, part: x.part }),
  },
};

/** A view's line of sight, for asking the server which part is where. */
function lookFrom(v) {
  return { model_id: app.rt.models[v.model].id, eye: v.eye, up: v.up, front: v.section ? V3.dot(v.section.origin, V3.norm(v.eye)) : null };
}

function symbolTool(type) {
  const S = SYMBOLS[type];
  let target = null, hov = null, P = null;
  const make = (p) => {
    const a = { id: 'preview', type, at: p, leader: target.leader || null, ...S.make(target) };
    const l = a.leader;
    if (type === 'finish' && l?.t) { // the side of the edge the cursor is on is the outside
      const d = V.sub(p, toSheet(viewById(l.view), l.p));
      let n = V.perp(l.t);
      if (n[0] * d[0] - n[1] * d[1] < 0) n = V.mul(n, -1);
      a.leader = { ...l, n };
      a.sit = V.len(d) < 7 && sitAngle([n[0], -n[1]]) !== null;
    }
    return a;
  };
  async function choose(p) {
    const r = pickLeader(p, null, S.need);
    if (type === 'balloon') {
      const v = r?.t ? r.t.view : viewAt(p, 0);
      if (!v) return null;
      const pt = r?.t ? r.leader.p : toModel(v, p);
      const src = v.kind === 'detail' ? viewById(v.parent) : v;
      const parts = await loadParts(src.model);
      const { i } = await api('/api/part_at', { ...lookFrom(src), p: pt, near: 1.5 / v.scale });
      if (i === null) { toast('There is no part there. Click on one.'); return null; }
      return { leader: { view: v.id, p: pt }, model: src.model, part: { name: parts[i].name, top: parts[i].top } };
    }
    if (r) return { leader: r.leader };
    return S.need ? null : {};
  }
  function place(p) {
    const a = addAnno({ ...make(p), id: uid('a') });
    target = null;
    if (!S.again) activate('select');
    app.sel = { type: 'anno', id: a.id };
    commit();
    refreshHint();
  }
  return {
    name: type,
    hint: () => cancelHint(target ? S.then : S.what),
    move(ev, p) {
      P = p;
      const r = target ? null : pickLeader(p, null, S.need);
      hov = r?.t || null;
      app.hover = r?.dim ? { type: 'anno', id: r.dim.id } : null;
      renderOverlay();
    },
    async down(ev, p) {
      if (target) { place(p); return true; }
      let t = null;
      try { t = await locked(() => choose(p)); } catch (e) { toast(e.message, true); }
      target = t;
      hov = null;
      app.hover = null;
      if (t && !t.leader) { place(p); return true; } // nothing to point at: it goes right here
      refreshHint();
      renderOverlay();
      return true;
    },
    escape() { if (!target) return false; target = null; refreshHint(); renderOverlay(); return true; },
    overlay(pen, k) {
      drawTarget(pen, k, hov);
      if (target && P) preview(pen, [make(P)]);
    },
    cancel() { app.hover = null; },
  };
}

/** Click a view: every part that shows in it and has no balloon there yet gets one, spaced around the view. */
function balloonAllTool() {
  return {
    name: 'balloon',
    hint: () => cancelHint('Click the view that should get balloons for all its parts'),
    move(ev, p) { const v = viewAt(p, 0); app.hover = v ? { type: 'view', id: v.id } : null; renderOverlay(); },
    async down(ev, p) {
      const v = viewAt(p, 0);
      if (!v || v.kind === 'detail') return true;
      await locked(async () => {
        busy(true, 'Finding the parts…');
        try {
          const parts = await loadParts(v.model);
          const { spots } = await api('/api/part_spots', lookFrom(v));
          const by = listFor(app.doc, v.model)?.by || 'name';
          const done = new Set(app.doc.annos.filter((a) => a.type === 'balloon' && a.leader?.view === v.id).map((a) => a.part[by]));
          const todo = spots.filter(({ i }) => !done.has(parts[i][by]) && done.add(parts[i][by]));
          if (!todo.length) { toast('Every part in that view already has a balloon.'); return; }
          const b = viewBox(v, app.rt.data(v)), m = app.doc.textHeight * 3 + 4;
          const at = aroundBox(todo.map((s) => toSheet(v, s.p)), { x0: b.x0 - m, y0: b.y0 - m, x1: b.x1 + m, y1: b.y1 + m }, app.doc.textHeight * 4);
          todo.forEach(({ i, p: q }, k) => addAnno({ id: uid('a'), type: 'balloon', at: at[k], leader: { view: v.id, p: q }, model: v.model, part: { name: parts[i].name, top: parts[i].top } }));
          commit();
        } catch (e) { toast(e.message, true); } finally { busy(false); }
      });
      activate('select');
      return true;
    },
    cancel() { app.hover = null; },
  };
}

/** Spots on the edge of a box, each straight out from its target and at least gap apart. */
function aroundBox(targets, b, gap) {
  const W = b.x1 - b.x0, H = b.y1 - b.y0, L = 2 * (W + H), c = [(b.x0 + b.x1) / 2, (b.y0 + b.y1) / 2];
  const order = targets.map((t, i) => {
    const d = V.sub(t, c), k = Math.min(W / 2 / (Math.abs(d[0]) || 1e-9), H / 2 / (Math.abs(d[1]) || 1e-9));
    const q = V.len(d) < 1e-6 ? [c[0], b.y0] : V.add(c, V.mul(d, k));
    const s = Math.abs(q[1] - b.y0) < 1e-6 ? q[0] - b.x0 : Math.abs(q[0] - b.x1) < 1e-6 ? W + q[1] - b.y0
      : Math.abs(q[1] - b.y1) < 1e-6 ? W + H + b.x1 - q[0] : 2 * W + H + b.y1 - q[1];
    return [s, i];
  }).sort((p, q) => p[0] - q[0]);
  const g = Math.min(gap, (L / targets.length) * 0.98);
  for (let n = 0, moved = order.length > 1; moved && n < 500; n++) {
    moved = false;
    order.forEach((p, i) => {
      const q = order[(i + 1) % order.length];
      const d = q[0] + (i + 1 === order.length ? L : 0) - p[0];
      if (d < g - 1e-3) { p[0] -= (g - d) / 2; q[0] += (g - d) / 2; moved = true; }
    });
  }
  const out = [];
  for (const [s, i] of order) {
    const u = ((s % L) + L) % L;
    out[i] = u < W ? [b.x0 + u, b.y0] : u < W + H ? [b.x1, b.y0 + u - W] : u < 2 * W + H ? [b.x1 - (u - W - H), b.y1] : [b.x0, b.y1 - (u - 2 * W - H)];
  }
  return out;
}

export const MORE = {
  hole: holeTool,
  baseline: () => rowTool('baseline'),
  chain: () => rowTool('chain'),
  ordinate: () => rowTool('ordinate'),
  bcircle: boltTool,
  finish: () => symbolTool('finish'),
  gdt: () => symbolTool('gdt'),
  datum: () => symbolTool('datum'),
  revtag: () => symbolTool('revtag'),
  balloon: (o) => (o?.all ? balloonAllTool() : symbolTool('balloon')),
  ...VIEW_TOOLS,
};
