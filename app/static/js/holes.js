// Hole notes: finds the hole under a click and writes its callout (size, depth, counterbore, thread, how many).
import { V, V3, frame, api, fmtLength } from './util.js';

/** Holes of a model, read once: [{ kind, p, dir, d, through, depth, cbores, csink, thread, segs… }] */
export function loadHoles(rt, ref) {
  const m = rt.models[ref];
  if (!m?.id) return Promise.resolve([]);
  if (!m.holes) {
    m.holes = api('/api/holes', { model_id: m.id }).then((r) => { m.holeList = r.holes; m.bbox = r.bbox; return r.holes; });
    m.holes.catch(() => { m.holes = null; });
  }
  return m.holes;
}

const to2 = (f, p) => [V3.dot(p, f.right), V3.dot(p, f.up)];

/** The hole whose circle (seen end-on) or wall (seen from the side or cut open) was picked, or null. */
export function holeAt(holes, v, t) {
  if (!holes || !t || (t.kind !== 'circle' && t.kind !== 'line')) return null;
  const f = frame(v.eye, v.up);
  let best = null, bs = Infinity;
  for (const h of holes) {
    const along = V3.dot(h.dir, f.eye);
    const c = to2(f, h.p);
    let off;
    if (t.kind === 'circle') {
      if (Math.abs(along) < 0.9999 || V.dist(c, t.center) > 0.02) continue;
      off = Math.min(...h.segs.flatMap((s) => [Math.abs(s.r0 - t.r), Math.abs(s.r1 - t.r)]));
    } else {
      if (Math.abs(along) > 1e-3) continue;
      const u = V.norm(to2(f, V3.mul(h.dir, -1))); // into the hole
      const lu = V.norm(V.sub(t.b, t.a));
      if (Math.abs(V.cross(u, lu)) > 1e-3) continue;
      const r = Math.abs(V.cross(u, V.sub(t.a, c)));
      const [lo, hi] = [t.a, t.b].map((q) => V.dot(V.sub(q, c), u)).sort((x, y) => x - y);
      off = Math.min(Infinity, ...h.segs.filter((s) => s.t1 > lo + 0.01 && s.t0 < hi - 0.01).map((s) => Math.abs(s.r0 - r)));
    }
    if (off > 0.05) continue;
    // of several in line with each other, take the one that opens toward the viewer, then the nearest
    const score = off + (along > 0 ? 0 : 1) - V3.dot(h.p, f.eye) * 1e-5;
    if (score < bs) { bs = score; best = h; }
  }
  return best;
}

const r4 = (n) => Math.round((n ?? -1) * 1e4) / 1e4;
const sig = (h) => JSON.stringify([h.kind, r4(h.d), h.through, r4(h.depth), h.cbores.map((c) => [r4(c.d), r4(c.depth)]),
  h.csink && [r4(h.csink.d), r4(h.csink.angle)], h.thread && [h.thread.designation, h.thread.cls, r4(h.thread.depth)]]);

/** Every hole just like this one, pointing the same way (a through hole in two lugs in line counts once). */
export function sameHoles(holes, h) {
  const s = sig(h), plain = h.through && !h.cbores.length && !h.csink;
  const out = [];
  for (const o of holes) {
    const c = V3.dot(o.dir, h.dir);
    if (sig(o) !== s || (plain ? Math.abs(c) : c) < 0.9999) continue;
    const w = (q) => { const d = V3.sub(q.p, o.p); return Math.hypot(...V3.sub(d, V3.mul(h.dir, V3.dot(d, h.dir)))); };
    if (h.through && out.some((q) => w(q) < 0.01)) continue;
    out.push(o);
  }
  return out;
}

/** What a note keeps about its hole, so the drawing stands on its own and follows the unit switch. */
export function holeData(h, v) {
  const { kind, p, dir, d, through, depth, len, cbores, csink, thread } = h;
  const far = !!(v && (cbores.length || csink) && V3.dot(dir, frame(v.eye, v.up).eye) < -0.99);
  return { kind, p, dir, d, through, depth, len, cbores, csink, thread, far };
}

/** The callout, in the drawing's units. a = the note (its hole, how many, and what to include). */
export function holeText(a, doc) {
  const h = a.hole, sym = doc.fmt.hole_symbols;
  const n = (mm) => fmtLength(mm, doc, a.prec ?? null);
  const deep = (mm) => (sym ? ` ↧${n(mm)}` : ` X ${n(mm)} DEEP`);
  const q = a.qty > 1 ? `${a.qty}X ` : '';
  const t = h.thread;
  const name = t && `${t.designation}${t.cls ? '-' + t.cls : ''}${t.left ? ' LH' : ''}`;
  if (h.kind === 'shaft') return `${q}${name} X ${n(t.depth ?? h.len)} LONG`;
  const lines = [];
  const size = `Ø${n(h.d)}${h.through ? ' THRU' : deep(h.depth)}`;
  if (t) {
    if (a.drill) lines.push(size);
    lines.push(name + (t.depth ? deep(t.depth) : h.through ? ' THRU' : deep(h.depth)));
  } else lines.push(size);
  const far = h.far ? ' FAR SIDE' : '';
  for (const c of h.cbores) lines.push((sym ? `⌴Ø${n(c.d)}` : `C'BORE Ø${n(c.d)}`) + deep(c.depth) + far);
  if (h.csink && (!h.csink.small || a.chamfer)) lines.push(`${sym ? '⌵' : "C'SINK "}Ø${n(h.csink.d)} X ${+h.csink.angle.toFixed(1)}°${far}`);
  lines[0] = q + lines[0];
  return lines.join('\n');
}

/** A note's text: typed, or worked out from its hole (<> in typed text stands for the worked-out part). */
export function noteText(a, doc) {
  if (!a.hole) return String(a.text || '');
  const auto = holeText(a, doc);
  return a.text ? a.text.replace('<>', auto) : auto;
}

/** After a model was read again: bring its hole notes up to date where the hole is still in the same place. */
export async function refreshHoleNotes(doc, rt, ref) {
  const notes = doc.annos.filter((a) => a.hole && a.hole.model === ref);
  if (!notes.length) return 0;
  const holes = await loadHoles(rt, ref);
  let lost = 0;
  for (const a of notes) {
    const h = holes.find((o) => o.kind === a.hole.kind && Math.hypot(...V3.sub(o.p, a.hole.p)) < 0.02 && Math.abs(V3.dot(o.dir, a.hole.dir)) > 0.9999);
    if (!h) { lost++; continue; }
    a.hole = { ...holeData(h), far: a.hole.far, model: ref };
    a.qty = a.qtyTyped ? a.qty : sameHoles(holes, h).length;
  }
  return lost;
}
