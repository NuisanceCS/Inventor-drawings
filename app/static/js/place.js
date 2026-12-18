// Where a view's points land on the sheet, including views with a piece broken out of the middle.
import { V } from './util.js';

/** Width on paper (mm) of the opening left by a break. */
export const BREAK_GAP = 4;

// A break { id, axis: 'x' | 'y', a, b } takes the stretch a..b (view coordinates) out of a view.
const sorted = new WeakMap();
export function breaksOf(v, axis) {
  if (!v.breaks?.length) return [];
  let s = sorted.get(v.breaks);
  if (!s) sorted.set(v.breaks, s = { x: [], y: [] });
  if (s.n !== v.breaks.length) {
    for (const k of ['x', 'y']) s[k] = v.breaks.filter((b) => b.axis === k).sort((p, q) => p.a - q.a);
    s.n = v.breaks.length;
  }
  return s[axis];
}

function fold(list, x, gap) {
  let off = 0;
  for (const b of list) {
    if (x <= b.a) break;
    if (x < b.b) return b.a - off + ((x - b.a) * gap) / (b.b - b.a);
    off += b.b - b.a - gap;
  }
  return x - off;
}
function unfold(list, y, gap) {
  let off = 0;
  for (const b of list) {
    const a = b.a - off;
    if (y <= a) break;
    if (y < a + gap) return b.a + ((y - a) * (b.b - b.a)) / gap;
    off += b.b - b.a - gap;
  }
  return y + off;
}
const foldPt = (v, p) => [fold(breaksOf(v, 'x'), p[0], BREAK_GAP / v.scale), fold(breaksOf(v, 'y'), p[1], BREAK_GAP / v.scale)];

export function toSheet(v, p) {
  let a = v.anchor;
  if (v.breaks?.length) { p = foldPt(v, p); a = foldPt(v, a); }
  return [v.pos[0] + (p[0] - a[0]) * v.scale, v.pos[1] - (p[1] - a[1]) * v.scale];
}
export function toModel(v, q) {
  const broken = v.breaks?.length;
  const a = broken ? foldPt(v, v.anchor) : v.anchor;
  const p = [(q[0] - v.pos[0]) / v.scale + a[0], -(q[1] - v.pos[1]) / v.scale + a[1]];
  return broken ? [unfold(breaksOf(v, 'x'), p[0], BREAK_GAP / v.scale), unfold(breaksOf(v, 'y'), p[1], BREAK_GAP / v.scale)] : p;
}
/** model-2D direction -> sheet direction (y flips) */
export const dirToSheet = (d) => [d[0], -d[1]];

/** Is this point in a piece that was broken out? */
export const brokenOut = (v, p) => !!v.breaks?.some((b) => { const c = b.axis === 'x' ? p[0] : p[1]; return c > b.a && c < b.b; });

/** The stretches of an axis that are still there, as [from, to]. */
export function kept(v, axis) {
  const out = [];
  let from = -Infinity;
  for (const b of breaksOf(v, axis)) { out.push([from, b.a]); from = b.b; }
  out.push([from, Infinity]);
  return out;
}

/** The parts of a polyline between two values of one coordinate (k = 0 for x, 1 for y). */
function clipBand(pts, k, [lo, hi]) {
  const out = [];
  let cur = [];
  const end = () => { if (cur.length > 1) out.push(cur); cur = []; };
  for (let i = 1; i < pts.length; i++) {
    const a = pts[i - 1], b = pts[i], d = b[k] - a[k];
    let t0 = 0, t1 = 1;
    if (Math.abs(d) < 1e-12) { if (a[k] < lo || a[k] > hi) { end(); continue; } }
    else {
      const u = (lo - a[k]) / d, w = (hi - a[k]) / d;
      t0 = Math.max(0, Math.min(u, w)); t1 = Math.min(1, Math.max(u, w));
      if (t0 >= t1) { end(); continue; }
    }
    if (t0 > 0 || !cur.length) { end(); cur = [t0 > 0 ? V.lerp(a, b, t0) : a]; }
    cur.push(t1 < 1 ? V.lerp(a, b, t1) : b);
    if (t1 < 1) end();
  }
  end();
  return out;
}

/** A polyline cut up where the view is broken (whole if it isn't). */
export function clipBreaks(v, pts) {
  if (!v.breaks?.length) return [pts];
  return kept(v, 'x').flatMap((r) => clipBand(pts, 0, r)).flatMap((p) => kept(v, 'y').flatMap((r) => clipBand(p, 1, r)));
}

/** Same for a filled outline: one closed outline per piece. */
export function clipFill(v, loop) {
  if (!v.breaks?.length) return [loop];
  const half = (pts, k, lim, keepBelow) => {
    const out = [];
    const inside = (p) => (keepBelow ? p[k] <= lim : p[k] >= lim);
    pts.forEach((b, i) => {
      const a = pts[(i || pts.length) - 1];
      if (inside(a) !== inside(b)) out.push(V.lerp(a, b, (lim - a[k]) / (b[k] - a[k])));
      if (inside(b)) out.push(b);
    });
    return out;
  };
  const band = (pts, k, [lo, hi]) => {
    if (lo > -Infinity) pts = half(pts, k, lo, false);
    if (hi < Infinity && pts.length) pts = half(pts, k, hi, true);
    return pts;
  };
  const out = [];
  for (const rx of kept(v, 'x')) for (const ry of kept(v, 'y')) {
    const p = band(band(loop, 0, rx), 1, ry);
    if (p.length > 2) out.push(p);
  }
  return out;
}

/** Smallest piece (view units) worth breaking out of a view. */
export const minBreak = (v) => (BREAK_GAP * 1.5) / v.scale;
