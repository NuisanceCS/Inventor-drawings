// Breaking a long view, cutting a small area open, and the buttons that put tables on the sheet.
import { V, V3, frame, cutOf, viewsOn, todayStr, uid } from './util.js';
import {
  app, commit, renderOverlay, toast, busy, select, viewAt, fetchProjection,
  toSheet, toModel, viewBox, addAnno, loadParts, locked, showPage, carryNotes,
} from './core.js';
import { activate, refreshHint, cancelHint, closestOnSeg } from './tools.js';
import { loadHoles } from './holes.js';
import { listFor, partRows, nextRev } from './marks.js';
import { minBreak } from './place.js';

const overView = (p, margin = 0) => { const v = viewAt(p, margin); app.hover = v ? { type: 'view', id: v.id } : null; };

// ------------------------------------------------------------------ breaks
/** A view and every view lined up with it across a break, which all have to be shortened alike. */
function linedUp(v, axis) {
  const align = axis === 'x' ? 'v' : 'h', out = [v];
  for (const q of out) {
    for (const o of app.doc.views) {
      if (!out.includes(o) && ((o.parent === q.id && o.align === align) || (q.parent === o.id && q.align === align))) out.push(o);
    }
  }
  return out;
}

function breakTool() {
  let v = null, a = null, P = null;
  const span = (p) => {
    const q = toModel(v, p), b = app.rt.data(v).bounds, d = V.sub(p, toSheet(v, a));
    const k = Math.abs(d[0]) >= Math.abs(d[1]) ? 0 : 1;
    const to = Math.max(b[k], Math.min(b[k + 2], q[k]));
    return { axis: k ? 'y' : 'x', a: Math.min(a[k], to), b: Math.max(a[k], to) };
  };
  return {
    name: 'break',
    hint: () => cancelHint(v ? 'Click the end of the piece to take out' : 'Click a long view where the piece to take out begins. Dimensions keep their real lengths'),
    move(ev, p) {
      P = p;
      if (!v) overView(p);
      renderOverlay();
    },
    down(ev, p) {
      if (!v) {
        const o = viewAt(p, 0);
        if (!o) return true;
        if (o.kind === 'detail') { toast('Break the original view, not the detail view.'); return true; }
        v = o;
        a = toModel(v, p);
        app.hover = null;
        refreshHint();
        return true;
      }
      const s = span(p), all = linedUp(v, s.axis);
      if (s.b - s.a < minBreak(v)) { toast('That piece is too short to take out. Click farther along.'); return true; }
      if (all.some((o) => (o.breaks || []).some((q) => q.axis === s.axis && s.a < q.b && s.b > q.a))) {
        toast('That overlaps a break that is already there. Select the view to remove it.', true);
        return true;
      }
      const id = uid('b'), sel = { type: 'view', id: v.id };
      carryNotes(() => { for (const o of all) o.breaks = [...(o.breaks || []), { id, ...s }]; });
      commit();
      activate('select');
      select(sel);
      if (all.length > 1) toast('The views lined up with it were shortened the same way.');
      return true;
    },
    escape() { if (!v) return false; v = null; refreshHint(); renderOverlay(); return true; },
    overlay(pen) {
      if (!v || !P) return;
      const s = span(P), b = viewBox(v, app.rt.data(v));
      const [q, r] = [s.a, s.b].map((c) => toSheet(v, [c, c]));
      if (s.axis === 'x') pen.rect(q[0], b.y0 - 3, Math.max(0.01, r[0] - q[0]), b.y1 - b.y0 + 6, 'ghost');
      else pen.rect(b.x0 - 3, r[1], b.x1 - b.x0 + 6, Math.max(0.01, q[1] - r[1]), 'ghost');
    },
    cancel() { app.hover = null; },
  };
}

/** Put a broken-out piece back, in every view it was taken out of. */
export function removeBreak(id) {
  carryNotes(() => { for (const v of app.doc.views) if (v.breaks?.some((b) => b.id === id)) v.breaks = v.breaks.filter((b) => b.id !== id); });
}

// ------------------------------------------------------------------ cutaways
/** Wavy outline filling the box between two corners, like a break line drawn by hand. */
function wavy(p, q) {
  const c = V.lerp(p, q, 0.5), h = [Math.abs(p[0] - q[0]) / 2, Math.abs(p[1] - q[1]) / 2];
  const soft = (x) => Math.sign(x) * Math.abs(x) ** 0.6;
  return Array.from({ length: 48 }, (_, i) => {
    const a = (i / 48) * 2 * Math.PI, w = 0.96 + 0.025 * Math.sin(5 * a + 0.7) + 0.015 * Math.sin(11 * a);
    return [c[0] + h[0] * soft(Math.cos(a)) * w, c[1] + h[1] * soft(Math.sin(a)) * w];
  });
}

/** How deep a cutaway can sensibly go: the middle of each hole that runs across it (closest to the
 *  center of the outline first), then the middle of the part. depth = height along the line of sight;
 *  front and back = where the part begins and ends. */
export async function cutDepths(v, poly) {
  await loadHoles(app.rt, v.model);
  return depthsNow(v, poly);
}

/** Same, once the holes have been read (null before that). */
export function depthsNow(v, poly) {
  const { bbox, holeList: holes } = app.rt.models[v.model] || {};
  if (!bbox) return null;
  const f = frame(v.eye, v.up);
  const hs = [0, 3].flatMap((x) => [1, 4].flatMap((y) => [2, 5].map((z) => V3.dot([bbox[x], bbox[y], bbox[z]], f.eye))));
  const front = Math.max(...hs), back = Math.min(...hs);
  const xs = poly.map((p) => p[0]), ys = poly.map((p) => p[1]);
  const x0 = Math.min(...xs), x1 = Math.max(...xs), y0 = Math.min(...ys), y1 = Math.max(...ys);
  const list = [];
  for (const h of holes) {
    if (h.kind !== 'hole' || Math.abs(V3.dot(h.dir, f.eye)) > 0.01) continue;
    const at = (t) => { const p = V3.sub(h.p, V3.mul(h.dir, t)); return [V3.dot(p, f.right), V3.dot(p, f.up)]; };
    const mid = [(x0 + x1) / 2, (y0 + y1) / 2], near = closestOnSeg(mid, at(0), at(h.len));
    if (near[0] < x0 || near[0] > x1 || near[1] < y0 || near[1] > y1) continue;
    const depth = V3.dot(h.p, f.eye);
    if (!list.some((o) => Math.abs(o.depth - depth) < 0.01 && Math.abs(o.d - h.d) < 0.01)) list.push({ depth, d: h.d, off: V.dist(near, mid) });
  }
  list.sort((a, b) => a.off - b.off);
  list.push({ depth: (front + back) / 2, middle: true });
  return { list, front, back };
}

/** Change a view's cutaways, but only if the geometry works out. */
export async function setCutouts(view, cutouts) {
  return locked(async () => {
    busy(true, 'Cutting the part open…');
    try {
      await fetchProjection(view.model, view.eye, view.up, cutOf({ ...view, cutouts }));
      view.cutouts = cutouts;
      return true;
    } catch (e) { toast(e.message, true); return false; } finally { busy(false); }
  });
}

function cutawayTool() {
  let v = null, a = null, P = null;
  return {
    name: 'cutaway',
    hint: () => cancelHint(v ? 'Click the opposite corner' : 'Click one corner of the area to cut open. You set how deep it goes on the right'),
    move(ev, p) {
      P = p;
      if (!v) overView(p, 8);
      renderOverlay();
    },
    async down(ev, p) {
      if (!v) {
        const o = viewAt(p, 8);
        if (!o) return true;
        if (o.kind === 'detail' || o.kind === 'section') { toast(`Cut open the original view, not the ${o.kind} view.`); return true; }
        v = o;
        a = toModel(v, p);
        app.hover = null;
        refreshHint();
        return true;
      }
      const b = toModel(v, p), view = v;
      if (Math.min(Math.abs(a[0] - b[0]), Math.abs(a[1] - b[1])) * v.scale < 2) return true;
      const poly = wavy(a, b);
      v = null;
      let ok = false;
      try {
        const { list } = await locked(() => cutDepths(view, poly));
        ok = await setCutouts(view, [...(view.cutouts || []), { id: uid('c'), poly, depth: list[0].depth }]);
      } catch (e) { toast(e.message, true); }
      if (ok) commit();
      activate('select');
      select({ type: 'view', id: view.id });
      return true;
    },
    escape() { if (!v) return false; v = null; refreshHint(); renderOverlay(); return true; },
    overlay(pen) {
      if (v && P) pen.poly(wavy(a, toModel(v, P)).map((q) => toSheet(v, q)), 'ghost', true);
    },
    cancel() { app.hover = null; },
  };
}

// ------------------------------------------------------------------ tables
/** A button that puts a table on the sheet straight away, with nothing to click afterwards. */
const tableTool = (put) => () => {
  setTimeout(() => { activate('select'); put().catch((e) => toast(e.message, true)); }, 0);
  return { name: 'table', hint: () => '' };
};

async function putPartsList() {
  const refs = [...new Set(viewsOn(app.doc).map((v) => v.model))].filter((r) => app.rt.models[r]?.id);
  if (!refs.length) { toast('Place a view of the assembly on this sheet first.'); return; }
  const counts = await locked(() => Promise.all(refs.map(async (r) => [r, (await loadParts(r)).length])));
  const [ref, n] = counts.sort((a, b) => b[1] - a[1])[0];
  const old = listFor(app.doc, ref);
  if (old) {
    showPage(old.page);
    select({ type: 'anno', id: old.id });
    toast('This model already has a parts list. Here it is.');
    return;
  }
  const a = addAnno({ id: uid('a'), type: 'partslist', model: ref, by: 'name' });
  if (!partRows(ref, app.doc, app.rt).some((r) => r.material)) a.hide = ['material'];
  commit();
  select({ type: 'anno', id: a.id });
  if (n === 1) toast('This model is a single part, so its list has one line. Parts lists are meant for assemblies (.iam).');
}

async function putRevTable() {
  const old = app.doc.annos.find((a) => a.type === 'revtable' && a.page === app.doc.page);
  if (old) { select({ type: 'anno', id: old.id }); return; }
  if (!app.doc.revs.length) addRevision('INITIAL RELEASE');
  const a = addAnno({ id: uid('a'), type: 'revtable' });
  commit();
  select({ type: 'anno', id: a.id });
}

/** Add a line to the revision table; the title block's Rev box follows along. */
export function addRevision(desc = '') {
  const { doc } = app;
  const rev = doc.revs.length ? nextRev(doc) : doc.title.rev || 'A';
  doc.revs.push({ rev, desc, date: todayStr(), by: doc.title.drawn_by || '' });
  doc.title.rev = rev;
}

export const VIEW_TOOLS = {
  break: breakTool,
  cutaway: cutawayTool,
  partslist: tableTool(putPartsList),
  revtable: tableTool(putRevTable),
};
