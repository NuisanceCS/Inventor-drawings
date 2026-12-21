// Draws the whole sheet through a "pen" so the same code makes the screen view,
// the PDF/SVG export and the DXF export.
import { shadeFor } from './shade.js';
import {
  V, sheetSize, BORDER, titleBlockCells, fmtLength, fmtAngle, fmtNumber, scaleLabel, todayStr, esc,
  pageOf, viewsOn, annosOn, PAGE_FIELDS,
} from './util.js';
import { toSheet, toModel, dirToSheet, breaksOf, brokenOut, kept, clipBreaks, clipFill } from './place.js';
import { textW, drawText } from './lettering.js';
import { drawMark, isMark } from './marks.js';

export { toSheet, toModel, dirToSheet };

// ------------------------------------------------------------------ line styles
export const SVG_STYLE = `
.vis{stroke:#000;stroke-width:.5;fill:none;stroke-linecap:round;stroke-linejoin:round}
.hid{stroke:#000;stroke-width:.3;fill:none;stroke-dasharray:2.4 1.2}
.tan{stroke:#000;stroke-width:.18;fill:none;stroke-linecap:round}
.htan{stroke:#000;stroke-width:.18;fill:none;stroke-dasharray:1.6 1.2}
.thin{stroke:#000;stroke-width:.25;fill:none}
.cen{stroke:#000;stroke-width:.25;fill:none;stroke-dasharray:7 1.3 1.3 1.3}
.sec{stroke:#000;stroke-width:.6;fill:none;stroke-dasharray:12 1.6 2 1.6}
.thick{stroke:#000;stroke-width:.7;fill:none;stroke-linecap:round}
.bord{stroke:#000;stroke-width:.6;fill:none}
.tb{stroke:#000;stroke-width:.35;fill:none}
.arr{fill:#000;stroke:none}
.hatch{fill:url(#hatch45);stroke:none;fill-rule:evenodd}
.txt{fill:#000;stroke:none;font-family:Arial,Helvetica,sans-serif}
.lbl{fill:#555;stroke:none;font-family:Arial,Helvetica,sans-serif}
`;

const HATCH_DEF = `<pattern id="hatch45" patternUnits="userSpaceOnUse" width="2.2" height="2.2" patternTransform="rotate(45)"><line x1="0" y1="0" x2="0" y2="2.2" stroke="#000" stroke-width=".18"/></pattern>`;

const r3 = (n) => Math.round(n * 1000) / 1000;

// ------------------------------------------------------------------ pens
export class SvgPen {
  constructor() { this.out = []; }
  open(attrs = '') { this.out.push(`<g ${attrs}>`); }
  close() { this.out.push('</g>'); }
  polys(list, cls) {
    let d = '';
    for (const pts of list) {
      if (pts.length < 2) continue;
      d += 'M' + pts.map((p) => `${r3(p[0])} ${r3(p[1])}`).join('L');
    }
    if (d) this.out.push(`<path class="${cls}" d="${d}"/>`);
  }
  line(a, b, cls) { this.polys([[a, b]], cls); }
  poly(pts, cls, closed = false) { this.polys([closed ? [...pts, pts[0]] : pts], cls); }
  circle(c, r, cls) { this.out.push(`<circle class="${cls}" cx="${r3(c[0])}" cy="${r3(c[1])}" r="${r3(r)}"/>`); }
  rect(x, y, w, h, cls, extra = '') { this.out.push(`<rect class="${cls}" x="${r3(x)}" y="${r3(y)}" width="${r3(w)}" height="${r3(h)}" ${extra}/>`); }
  arrow(tip, dir, len = 3, half = 0.5) {
    const d = V.norm(dir), n = V.perp(d);
    const b = V.sub(tip, V.mul(d, len));
    const p1 = V.add(b, V.mul(n, half)), p2 = V.sub(b, V.mul(n, half));
    this.out.push(`<path class="arr" d="M${r3(tip[0])} ${r3(tip[1])}L${r3(p1[0])} ${r3(p1[1])}L${r3(p2[0])} ${r3(p2[1])}Z"/>`);
  }
  /** anchor: start|middle|end ; vbase: middle|top|bottom */
  text(p, str, h, anchor = 'middle', vbase = 'middle', cls = 'txt', bold = false, rot = 0) {
    const dy = vbase === 'middle' ? 0.35 * h : vbase === 'top' ? 0.72 * h : 0;
    const tr = rot ? ` transform="rotate(${r3(rot)} ${r3(p[0])} ${r3(p[1])})"` : '';
    this.out.push(`<text class="${cls}" x="${r3(p[0])}" y="${r3(p[1] + dy)}" font-size="${r3(h)}" text-anchor="${anchor}"${bold ? ' font-weight="bold"' : ''}${tr}>${esc(str)}</text>`);
  }
  /** clip: { c, r } for a circle or { rect: [x, y, w, h] }. Returns the attribute that applies it. */
  clip(clip) {
    if (!clip) return '';
    const id = 'clip' + Math.random().toString(36).slice(2, 10);
    const [x, y, w, h] = (clip.rect || []).map(r3);
    this.out.push(`<clipPath id="${id}">${clip.rect ? `<rect x="${x}" y="${y}" width="${w}" height="${h}"/>`
      : `<circle cx="${r3(clip.c[0])}" cy="${r3(clip.c[1])}" r="${r3(clip.r)}"/>`}</clipPath>`);
    return ` clip-path="url(#${id})"`;
  }
  hatch(loops, clip) {
    if (!loops.length) return;
    const d = loops.map((l) => 'M' + l.map((p) => `${r3(p[0])} ${r3(p[1])}`).join('L') + 'Z').join('');
    this.out.push(`<path class="hatch"${this.clip(clip)} d="${d}"/>`);
  }
  /** A view's shaded picture. On screen only its place is marked; shade.js puts the image there. */
  shade(id, box, url, clip) {
    const b = box.map(r3);
    const at = this.clip(clip);
    this.out.push(this.screen ? `<g data-shade="${id}" data-box="${b.join(' ')}"${at}></g>`
      : `<g${at}><image x="${b[0]}" y="${b[1]}" width="${b[2]}" height="${b[3]}" preserveAspectRatio="none" href="${url}"/></g>`);
  }
  raw(s) { this.out.push(s); }
  toString() { return this.out.join(''); }
}

/** Minimal DXF (R12) writer. Sheet mm, Y flipped so the drawing is upright. */
export class DxfPen {
  constructor(sheetH) { this.H = sheetH; this.e = []; }
  open() {} close() {} raw() {} rect(x, y, w, h, cls) { if (cls.includes('tb-field')) return; this.poly([[x, y], [x + w, y], [x + w, y + h], [x, y + h]], cls, true); }
  layer(cls) {
    return { vis: 'VISIBLE', hid: 'HIDDEN', tan: 'TANGENT', htan: 'HIDDEN', thin: 'DIMENSIONS', cen: 'CENTER', sec: 'SECTION', thick: 'SECTION', bord: 'BORDER', tb: 'BORDER', arr: 'DIMENSIONS', txt: 'TEXT', lbl: 'TEXT' }[cls] || '0';
  }
  y(v) { return this.H - v; }
  polys(list, cls) { for (const pts of list) for (let i = 1; i < pts.length; i++) this.line(pts[i - 1], pts[i], cls); }
  line(a, b, cls) {
    this.e.push(`0\nLINE\n8\n${this.layer(cls)}\n10\n${r3(a[0])}\n20\n${r3(this.y(a[1]))}\n30\n0\n11\n${r3(b[0])}\n21\n${r3(this.y(b[1]))}\n31\n0`);
  }
  poly(pts, cls, closed = false) { this.polys([closed ? [...pts, pts[0]] : pts], cls); }
  circle(c, r, cls) { this.e.push(`0\nCIRCLE\n8\n${this.layer(cls)}\n10\n${r3(c[0])}\n20\n${r3(this.y(c[1]))}\n30\n0\n40\n${r3(r)}`); }
  arrow(tip, dir, len = 3, half = 0.5) {
    const d = V.norm(dir), n = V.perp(d);
    const b = V.sub(tip, V.mul(d, len));
    const p1 = V.add(b, V.mul(n, half)), p2 = V.sub(b, V.mul(n, half));
    this.e.push(`0\nSOLID\n8\nDIMENSIONS\n10\n${r3(tip[0])}\n20\n${r3(this.y(tip[1]))}\n30\n0\n11\n${r3(p1[0])}\n21\n${r3(this.y(p1[1]))}\n31\n0\n12\n${r3(p2[0])}\n22\n${r3(this.y(p2[1]))}\n32\n0\n13\n${r3(p2[0])}\n23\n${r3(this.y(p2[1]))}\n33\n0`);
  }
  text(p, str, h, anchor = 'middle', vbase = 'middle', cls = 'txt', bold = false, rot = 0) {
    const ha = { start: 0, middle: 1, end: 2 }[anchor];
    const va = { bottom: 1, middle: 2, top: 3 }[vbase];
    const s = String(str).replace(/Ø/g, '%%c').replace(/°/g, '%%d').replace(/±/g, '%%p')
      .replace(/[^\x00-\x7f]/g, (c) => `\\U+${c.charCodeAt(0).toString(16).toUpperCase().padStart(4, '0')}`);
    this.e.push(`0\nTEXT\n8\n${this.layer(cls)}\n10\n${r3(p[0])}\n20\n${r3(this.y(p[1]))}\n30\n0\n40\n${r3(h)}\n1\n${s}\n50\n${r3(-rot)}\n72\n${ha}\n73\n${va}\n11\n${r3(p[0])}\n21\n${r3(this.y(p[1]))}\n31\n0`);
  }
  hatch() {}
  shade() {} // DXF is lines only
  toString() { return `0\nSECTION\n2\nHEADER\n9\n$INSUNITS\n70\n4\n0\nENDSEC\n0\nSECTION\n2\nENTITIES\n${this.e.join('\n')}\n0\nENDSEC\n0\nEOF\n`; }
}

// ------------------------------------------------------------------ geometry helpers
function clipToCircle(pts, c, r) {
  const out = [];
  let cur = [];
  const inside = (p) => V.dist(p, c) <= r;
  for (let i = 1; i < pts.length; i++) {
    const a = pts[i - 1], b = pts[i];
    const d = V.sub(b, a), f = V.sub(a, c);
    const A = V.dot(d, d), B = 2 * V.dot(f, d), C = V.dot(f, f) - r * r;
    let t0 = 0, t1 = 1;
    if (A < 1e-12) { if (!inside(a)) { if (cur.length > 1) out.push(cur); cur = []; } continue; }
    const disc = B * B - 4 * A * C;
    if (disc <= 0) { if (cur.length > 1) out.push(cur); cur = []; continue; }
    const s = Math.sqrt(disc);
    const e0 = (-B - s) / (2 * A), e1 = (-B + s) / (2 * A);
    t0 = Math.max(0, e0); t1 = Math.min(1, e1);
    if (t0 >= t1) { if (cur.length > 1) out.push(cur); cur = []; continue; }
    const pa = V.lerp(a, b, t0), pb = V.lerp(a, b, t1);
    if (t0 > 0 || !cur.length) { if (cur.length > 1) out.push(cur); cur = [pa]; }
    cur.push(pb);
    if (t1 < 1) { out.push(cur); cur = []; }
  }
  if (cur.length > 1) out.push(cur);
  return out;
}

/** Sheet-space bounding box of a view (null until its geometry is loaded). */
export function viewBox(v, data) {
  if (!data) return null;
  if (v.kind === 'detail') {
    const R = v.detail.r * v.scale;
    return { x0: v.pos[0] - R, y0: v.pos[1] - R, x1: v.pos[0] + R, y1: v.pos[1] + R };
  }
  const [bx0, by0, bx1, by1] = data.bounds;
  const a = toSheet(v, [bx0, by1]), b = toSheet(v, [bx1, by0]);
  return { x0: a[0], y0: a[1], x1: b[0], y1: b[1] };
}

// ------------------------------------------------------------------ dimension value + text
export function dimValue(d) {
  if (d.kind === 'linear') {
    const dx = d.p2[0] - d.p1[0], dy = d.p2[1] - d.p1[1];
    if (d.orient === 'h') return Math.abs(dx);
    if (d.orient === 'v') return Math.abs(dy);
    if (d.orient === 'n') return Math.abs(dx * d.dir[0] + dy * d.dir[1]);
    return Math.hypot(dx, dy);
  }
  if (d.kind === 'ordinate') return Math.abs(d.axis === 'x' ? d.p[0] - d.p0[0] : d.p[1] - d.p0[1]);
  if (d.kind === 'radial') return d.mode === 'dia' ? d.r * 2 : d.r;
  if (d.kind === 'angle') return angleGeom(d, null).deg;
  return 0;
}

export function dimStrings(d, doc) {
  const isAng = d.kind === 'angle';
  const val = dimValue(d);
  const fmt = (mm) => (isAng ? fmtAngle(mm, doc, d.prec) : fmtLength(mm, doc, d.prec));
  let prefix = d.prefix || '';
  if (d.kind === 'radial') prefix = (d.mode === 'dia' ? 'Ø' : 'R') + prefix;
  else if (d.dia) prefix = 'Ø' + prefix;
  let main = prefix + fmt(val) + (d.suffix || '');
  if (d.text) main = d.text.includes('<>') ? d.text.replace('<>', main) : d.text;
  const t = d.tol || { type: 'none' };
  const tolNum = (mm) => {
    if (isAng) return fmtAngle(mm, doc, d.prec);
    const f = doc.fmt;
    const prec = d.prec ?? (doc.units === 'in' ? f.precision_in : f.precision_mm);
    return fmtNumber(doc.units === 'in' ? mm / 25.4 : mm, prec, doc.units === 'in' ? f.leading_zero : true);
  };
  if (t.type === 'sym') return { main: `${main} ±${tolNum(t.plus || 0)}` };
  if (t.type === 'ref') return { main: `(${main})` };
  if (t.type === 'basic') return { main, box: true };
  if (t.type === 'dev') return { main, upper: '+' + tolNum(t.plus || 0), lower: '-' + tolNum(t.minus || 0) };
  if (t.type === 'limits') return { upper: prefix + fmt(val + (t.plus || 0)), lower: prefix + fmt(val - (t.minus || 0)) };
  return { main };
}

/** Size of a dimension's text block (unrotated). */
function dimTextSize(s, h) {
  if (s.main !== undefined && s.upper === undefined) return { w: textW(s.main, h) + (s.box ? 1.6 : 0), h };
  if (s.main === undefined) return { w: Math.max(textW(s.upper, h), textW(s.lower, h)), h: h * 2.2 };
  const sh = h * 0.7;
  return { w: textW(s.main, h) + 0.6 + Math.max(textW(s.upper, sh), textW(s.lower, sh)), h: h * 1.6 };
}

/** Draw dimension text centred at c, rotated rot degrees (clockwise on paper). Returns its size and paper box. */
function drawDimText(pen, c, s, h, rot = 0) {
  const a = (rot * Math.PI) / 180, ca = Math.cos(a), sa = Math.sin(a);
  const P = (dx, dy) => [c[0] + dx * ca - dy * sa, c[1] + dx * sa + dy * ca];
  const size = dimTextSize(s, h);
  if (s.main !== undefined && s.upper === undefined) {
    drawText(pen, c, s.main, h, 'middle', 'middle', 'txt', false, rot);
    if (s.box) {
      const bw = size.w / 2, bh = h * 0.75;
      pen.poly([P(-bw, -bh), P(bw, -bh), P(bw, bh), P(-bw, bh)], 'thin', true);
    }
  } else if (s.main === undefined) { // limits
    drawText(pen, P(0, -h * 0.6), s.upper, h, 'middle', 'middle', 'txt', false, rot);
    drawText(pen, P(0, h * 0.6), s.lower, h, 'middle', 'middle', 'txt', false, rot);
  } else { // deviation: main + stacked small
    const sh = h * 0.7;
    const wm = textW(s.main, h);
    const x0 = -size.w / 2;
    drawText(pen, P(x0, 0), s.main, h, 'start', 'middle', 'txt', false, rot);
    drawText(pen, P(x0 + wm + 0.6, -sh * 0.55), s.upper, sh, 'start', 'middle', 'txt', false, rot);
    drawText(pen, P(x0 + wm + 0.6, sh * 0.55), s.lower, sh, 'start', 'middle', 'txt', false, rot);
  }
  const bw = Math.abs(ca) * size.w + Math.abs(sa) * size.h, bh = Math.abs(sa) * size.w + Math.abs(ca) * size.h;
  return { w: bw, h: bh, box: { x0: c[0] - bw / 2, y0: c[1] - bh / 2, x1: c[0] + bw / 2, y1: c[1] + bh / 2 } };
}

/** Extra lines under a dimension's text (e.g. a thread callout), turned with the text. textH = unrotated text height. */
function drawBelow(pen, c, textH, below, h, hit, rot = 0) {
  const lines = belowLines(below);
  const a = (rot * Math.PI) / 180, ca = Math.cos(a), sa = Math.sin(a);
  let dy = textH / 2 + h * 0.95;
  for (const l of lines) {
    const p = [c[0] - dy * sa, c[1] + dy * ca];
    drawText(pen, p, l, h, 'middle', 'middle', 'txt', false, rot);
    const w = textW(l, h), bw = (Math.abs(ca) * w + Math.abs(sa) * h * 1.2) / 2, bh = (Math.abs(sa) * w + Math.abs(ca) * h * 1.2) / 2;
    hit.boxes.push({ x0: p[0] - bw, y0: p[1] - bh, x1: p[0] + bw, y1: p[1] + bh });
    dy += h * 1.45;
  }
}
const belowLines = (below) => (below ? String(below).split('\n').filter((l) => l.trim()) : []);

// ------------------------------------------------------------------ dimensions
const GAP = 1.2, OVER = 2, ARR = 3;

function drawLinear(pen, v, d, doc, hit) {
  const h = doc.textHeight;
  const P1 = toSheet(v, d.p1), P2 = toSheet(v, d.p2), T = toSheet(v, d.at);
  let u;
  if (d.orient === 'h') u = [1, 0];
  else if (d.orient === 'v') u = [0, 1];
  else if (d.orient === 'n') u = V.norm(dirToSheet(d.dir));
  else u = V.norm(V.sub(P2, P1));
  const w = V.perp(u);
  const off1 = V.dot(V.sub(T, P1), w), off2 = V.dot(V.sub(T, P2), w);
  const A = V.add(P1, V.mul(w, off1)), B = V.add(P2, V.mul(w, off2));
  // extension lines
  for (const [P, off, E] of [[P1, off1, A], [P2, off2, B]]) {
    const s = Math.sign(off) || 1;
    if (Math.abs(off) > GAP) {
      const a = V.add(P, V.mul(w, s * GAP)), b = V.add(E, V.mul(w, s * OVER));
      pen.line(a, b, 'thin'); hit.segs.push([a, b]);
    }
  }
  let ab = V.sub(B, A);
  const L = V.len(ab);
  const ud = L > 1e-9 ? V.mul(ab, 1 / L) : u;
  const s = dimStrings(d, doc);
  // Text runs along the dimension line in a gap (vertical dims read bottom-to-top), unless set to always horizontal.
  const along = doc.fmt.dim_along !== false;
  let rot = 0;
  if (along) {
    rot = (Math.atan2(ud[1], ud[0]) * 180) / Math.PI;
    if (rot >= 90 - 1e-6) rot -= 180;
    if (rot < -90 - 1e-6) rot += 180;
  }
  const size = dimTextSize(s, h);
  const gap = along ? size.w / 2 + 1 : Math.abs(ud[0]) * (size.w / 2 + 1) + Math.abs(ud[1]) * (size.h / 2 + 0.8);
  let t = V.dot(V.sub(T, A), ud);
  // Where the number and arrows go, in drafting order of preference. The number never sits on an arrow:
  //  1. number and arrows between the extension lines   2. number between, arrows outside   3. number outside.
  const TAIL = ARR * 2.2;
  const between = t > 0 && t < L;
  const allIn = between && L > 2 * ARR + 2 * gap;
  const textIn = between && L >= 2 * gap;
  const outLine = (from, to) => { pen.line(from, to, 'thin'); hit.segs.push([from, to]); };
  if (allIn) t = Math.max(ARR + gap, Math.min(L - ARR - gap, t));
  else if (textIn) t = Math.max(gap, Math.min(L - gap, t));
  else {
    const wide = along || Math.abs(ud[0]) > 0.5 ? Math.max(0, ...belowLines(d.below).map((l) => textW(l, h) / 2 + 1)) : 0;
    const clear = TAIL + Math.max(gap, wide) + 0.5;
    t = t < L / 2 ? Math.min(t, -clear) : Math.max(t, L + clear);
  }
  const tc = V.add(A, V.mul(ud, t));
  const tb = drawDimText(pen, tc, s, h, rot);
  hit.boxes.push(tb.box);
  drawBelow(pen, tc, size.h, d.below, h, hit, rot);
  const on = (x) => V.add(A, V.mul(ud, x));
  if (allIn) {
    outLine(A, on(t - gap)); outLine(on(t + gap), B);
    pen.arrow(A, V.mul(ud, -1)); pen.arrow(B, ud);
    return;
  }
  pen.arrow(A, ud); pen.arrow(B, V.mul(ud, -1));
  if (textIn) { outLine(on(-TAIL), A); outLine(B, on(L + TAIL)); return; }
  // one line through both arrows, carried on to the number
  outLine(on(t < 0 ? t + gap : -TAIL), on(t < 0 ? L + TAIL : t - gap));
}

function drawRadial(pen, v, d, doc, hit) {
  const h = doc.textHeight;
  const C = toSheet(v, d.center);
  let T = toSheet(v, d.at);
  const R = d.r * v.scale;
  let dir = V.sub(T, C);
  if (V.len(dir) < 1e-6) dir = [1, -1];
  dir = V.norm(dir);
  const s = dimStrings(d, doc);
  const onCircle = V.add(C, V.mul(dir, R));
  let dist = V.dist(T, C);
  // room for the number inside? (gap = how far the line has to stop from the number's middle)
  const size = dimTextSize(s, h);
  const gap = Math.min((size.w / 2 + 0.8) / Math.max(Math.abs(dir[0]), 1e-6), (size.h / 2 + 0.8) / Math.max(Math.abs(dir[1]), 1e-6));
  const from = d.mode === 'dia' ? -R + ARR + gap : gap, to = R - ARR - gap;
  if (dist <= R && from > to) { dist = R + 5; T = V.add(C, V.mul(dir, dist)); } // no: put it outside on a leader
  if (dist > R) {
    // leader outside, arrow pointing at the circle from outside
    const land = dir[0] >= 0 ? 1 : -1;
    const tEnd = [T[0] + land * 2.5, T[1]];
    pen.line(onCircle, T, 'thin'); pen.line(T, tEnd, 'thin');
    hit.segs.push([onCircle, T], [T, tEnd]);
    pen.arrow(onCircle, V.mul(dir, -1));
    if (d.mode === 'dia' && d.through) {
      const opp = V.sub(C, V.mul(dir, R));
      pen.line(opp, onCircle, 'thin'); pen.arrow(opp, V.mul(dir, -1));
    }
    const tw = (s.main !== undefined ? textW(s.main, h) : textW(s.upper, h));
    const tc = [tEnd[0] + land * (tw / 2 + 0.8), T[1]];
    const tb = drawDimText(pen, tc, s, h);
    hit.boxes.push({ x0: tc[0] - tb.w / 2, y0: tc[1] - tb.h / 2, x1: tc[0] + tb.w / 2, y1: tc[1] + tb.h / 2 });
    drawBelow(pen, tc, tb.h, d.below, h, hit);
  } else {
    // inside: the number sits in a gap in the line, clear of the arrows
    const a = d.mode === 'dia' ? V.sub(C, V.mul(dir, R)) : C;
    const t = Math.max(from, Math.min(to, dist));
    const tc = V.add(C, V.mul(dir, t));
    for (const [x, y] of [[a, V.add(C, V.mul(dir, t - gap))], [V.add(C, V.mul(dir, t + gap)), onCircle]]) {
      if (V.dot(V.sub(y, x), dir) > 0) { pen.line(x, y, 'thin'); hit.segs.push([x, y]); }
    }
    pen.arrow(onCircle, dir);
    if (d.mode === 'dia') pen.arrow(a, V.mul(dir, -1));
    const tb = drawDimText(pen, tc, s, h);
    hit.boxes.push(tb.box);
    drawBelow(pen, tc, tb.h, d.below, h, hit);
  }
}

/** One ordinate: a line from the point out to its distance from the zero edge. */
function drawOrdinate(pen, v, d, doc, hit) {
  const h = doc.textHeight;
  const P = toSheet(v, d.p), T = toSheet(v, d.at);
  const k = d.axis === 'x' ? 1 : 0; // the line runs up/down for distances across, and sideways for heights
  const s = Math.sign(T[k] - P[k]) || (k ? -1 : 1);
  const at = (run, side) => (k ? [side, run] : [run, side]);
  const run = Math.abs(T[k] - P[k]);
  const pts = [at(P[k] + s * Math.min(GAP, run), P[1 - k])];
  if (Math.abs(T[1 - k] - P[1 - k]) > 0.02) pts.push(at(P[k] + s * Math.max(GAP, run - 7), P[1 - k]), at(P[k] + s * Math.max(GAP, run - 2.5), T[1 - k]));
  pts.push(T);
  pen.poly(pts, 'thin');
  for (let i = 1; i < pts.length; i++) hit.segs.push([pts[i - 1], pts[i]]);
  const str = dimStrings(d, doc), size = dimTextSize(str, h);
  const tc = at(T[k] + s * (size.w / 2 + 1), T[1 - k]);
  const rot = k ? -90 : 0;
  hit.boxes.push(drawDimText(pen, tc, str, h, rot).box);
  drawBelow(pen, tc, size.h, d.below, h, hit, rot);
}

/** Which pair of rays (of the two lines) the placement point sits between. */
export function angleGeom(d, v) {
  const d1 = d.d1, d2 = d.d2;
  const ang = (a) => Math.atan2(a[1], a[0]);
  const ta = ang(V.sub(d.at, d.vertex));
  let best = null;
  for (const s1 of [1, -1]) for (const s2 of [1, -1]) {
    const r1 = V.mul(d1, s1), r2 = V.mul(d2, s2);
    let a1 = ang(r1), a2 = ang(r2);
    let span = a2 - a1;
    while (span <= -Math.PI) span += 2 * Math.PI;
    while (span > Math.PI) span -= 2 * Math.PI;
    let rel = ta - a1;
    while (rel <= -Math.PI) rel += 2 * Math.PI;
    while (rel > Math.PI) rel -= 2 * Math.PI;
    const inside = span >= 0 ? rel >= 0 && rel <= span : rel <= 0 && rel >= span;
    if (inside) best = { r1, r2, a1, span, s1, s2 };
  }
  if (!best) {
    const a1 = ang(d1);
    let span = ang(d2) - a1;
    while (span <= -Math.PI) span += 2 * Math.PI;
    while (span > Math.PI) span -= 2 * Math.PI;
    best = { r1: d1, r2: d2, a1, span, s1: 1, s2: 1 };
  }
  best.deg = Math.abs(best.span) * 180 / Math.PI;
  return best;
}

function drawAngle(pen, v, d, doc, hit) {
  const h = doc.textHeight;
  const g = angleGeom(d, v);
  const Vx = toSheet(v, d.vertex), T = toSheet(v, d.at);
  const rr = V.dist(Vx, T);
  const n = Math.max(8, Math.ceil(Math.abs(g.span) * 30));
  const pts = [];
  for (let i = 0; i <= n; i++) {
    const a = g.a1 + g.span * (i / n);
    pts.push(V.add(Vx, [Math.cos(a) * rr, -Math.sin(a) * rr]));
  }
  pen.poly(pts, 'thin');
  for (let i = 1; i < pts.length; i++) hit.segs.push([pts[i - 1], pts[i]]);
  // arrows tangent at both ends
  const tan = (a, sgn) => [-Math.sin(a) * sgn, -Math.cos(a) * sgn];
  const sg = Math.sign(g.span) || 1;
  pen.arrow(pts[0], tan(g.a1, -sg));
  pen.arrow(pts[pts.length - 1], tan(g.a1 + g.span, sg));
  // extension lines along the rays when the arc lies beyond the lines
  for (const [ray, L] of [[g.r1, g.s1 > 0 ? d.L1[1] : d.L1[0]], [g.r2, g.s2 > 0 ? d.L2[1] : d.L2[0]]]) {
    const Ls = (L || 0) * v.scale;
    if (rr > Ls + GAP) {
      const rs = dirToSheet(ray);
      const a = V.add(Vx, V.mul(rs, Ls + GAP)), b = V.add(Vx, V.mul(rs, rr + OVER));
      pen.line(a, b, 'thin'); hit.segs.push([a, b]);
    }
  }
  const mid = g.a1 + g.span / 2;
  const s = dimStrings(d, doc);
  const size = dimTextSize(s, h);
  // far enough out that the whole number clears the arc, whichever way it faces
  const out = rr + Math.abs(Math.cos(mid)) * size.w / 2 + Math.abs(Math.sin(mid)) * size.h / 2 + 1.2;
  const tc = V.add(Vx, [Math.cos(mid) * out, -Math.sin(mid) * out]);
  const tb = drawDimText(pen, tc, s, h);
  hit.boxes.push({ x0: tc[0] - tb.w / 2, y0: tc[1] - tb.h / 2, x1: tc[0] + tb.w / 2, y1: tc[1] + tb.h / 2 });
  drawBelow(pen, tc, tb.h, d.below, h, hit);
}

// ------------------------------------------------------------------ other annotations
function drawAnno(pen, a, doc, rt, hit, allHits = null) {
  const v = a.view ? doc.views.find((x) => x.id === a.view) : null;
  if (a.view && (!v || !rt.data(v))) return;
  if (a.type === 'dim') {
    // a corner that was rounded off: both edges carried on to where they cross
    for (const c of a.corners || []) {
      const p = toSheet(v, c.p);
      for (const q of c.ends.map((e) => toSheet(v, e))) if (V.dist(q, p) > 1e-6) pen.line(q, V.add(p, V.mul(V.norm(V.sub(p, q)), 1.2)), 'thin');
    }
    if (a.kind === 'linear') drawLinear(pen, v, a, doc, hit);
    else if (a.kind === 'radial') drawRadial(pen, v, a, doc, hit);
    else if (a.kind === 'angle') drawAngle(pen, v, a, doc, hit);
    else if (a.kind === 'ordinate') drawOrdinate(pen, v, a, doc, hit);
  } else if (a.type === 'cline') {
    const p = toSheet(v, a.p1), q = toSheet(v, a.p2);
    const u = V.norm(V.sub(q, p));
    const e1 = V.sub(p, V.mul(u, 3)), e2 = V.add(q, V.mul(u, 3));
    pen.line(e1, e2, 'cen'); hit.segs.push([e1, e2]);
  } else if (a.type === 'cmark') {
    const c = toSheet(v, a.c), R = a.r * v.scale + 2.5;
    centerMark(pen, c, R); hit.segs.push([[c[0] - R, c[1]], [c[0] + R, c[1]]], [[c[0], c[1] - R], [c[0], c[1] + R]]);
  } else if (isMark(a)) {
    drawMark(pen, a, doc, rt, hit, allHits);
  } else if (a.type === 'bcircle') {
    const c = toSheet(v, a.c), R = a.r * v.scale;
    pen.circle(c, R, 'cen');
    for (const h of a.holes) {
      const q = toSheet(v, h.c), u = V.norm(V.sub(q, c)), e = h.r * v.scale + 2.5;
      const l = [V.sub(q, V.mul(u, e)), V.add(q, V.mul(u, e))];
      pen.line(...l, 'thin'); hit.segs.push(l);
    }
    if (!(v.cmarks && rt.data(v).edges.some((e) => e.type === 'circle' && e.kind === 'visible' && V.dist(e.center, a.c) < 1e-3))) centerMark(pen, c, 4);
    for (let i = 0; i < 48; i++) {
      const [a0, a1] = [i, i + 1].map((k) => (k / 48) * 2 * Math.PI);
      hit.segs.push([[c[0] + R * Math.cos(a0), c[1] + R * Math.sin(a0)], [c[0] + R * Math.cos(a1), c[1] + R * Math.sin(a1)]]);
    }
  } else if (a.type === 'secline') {
    const P1 = toSheet(v, a.p1), P2 = toSheet(v, a.p2);
    const u = V.norm(V.sub(P2, P1));
    const sight = V.mul(dirToSheet(a.s), -1);
    const h = doc.textHeight * 1.4;
    const e1 = V.sub(P1, V.mul(u, 0)), e2 = V.add(P2, V.mul(u, 0));
    pen.line(e1, e2, 'sec'); hit.segs.push([e1, e2]);
    for (const E of [e1, e2]) {
      const tip = V.add(E, V.mul(sight, 8));
      pen.line(E, tip, 'thick'); pen.arrow(tip, sight, 4, 0.8);
      pen.text(V.add(tip, V.mul(sight, h * 0.9)), a.letter, h, 'middle', 'middle', 'txt', true);
      hit.segs.push([E, tip]);
    }
  } else if (a.type === 'detcircle') {
    const c = toSheet(v, a.c), R = a.r * v.scale;
    pen.circle(c, R, 'thick');
    const lp = V.add(c, [R * 0.78 + 3, -R * 0.78 - 3]);
    pen.text(lp, a.letter, doc.textHeight * 1.4, 'middle', 'middle', 'txt', true);
    const n = 48;
    for (let i = 0; i < n; i++) {
      const a0 = (i / n) * 2 * Math.PI, a1 = ((i + 1) / n) * 2 * Math.PI;
      hit.segs.push([[c[0] + R * Math.cos(a0), c[1] + R * Math.sin(a0)], [c[0] + R * Math.cos(a1), c[1] + R * Math.sin(a1)]]);
    }
  }
}

function centerMark(pen, c, R) {
  const g = 1.2, small = 1.6;
  pen.polys([
    [[c[0] - small, c[1]], [c[0] + small, c[1]]],
    [[c[0], c[1] - small], [c[0], c[1] + small]],
    [[c[0] + small + g, c[1]], [c[0] + R, c[1]]],
    [[c[0] - small - g, c[1]], [c[0] - R, c[1]]],
    [[c[0], c[1] + small + g], [c[0], c[1] + R]],
    [[c[0], c[1] - small - g], [c[0], c[1] - R]],
  ], 'thin');
}

// ------------------------------------------------------------------ views
function drawView(pen, v, doc, rt, hits = null) {
  const data = rt.data(v);
  if (!data) {
    pen.text(v.pos, 'Loading view…', 4, 'middle', 'middle', 'lbl');
    return;
  }
  const T = (p) => toSheet(v, p);
  const clip = v.kind === 'detail' ? { c: v.pos, r: v.detail.r * v.scale } : null;
  const groups = { visible: 'vis', tangent: 'tan', hidden: 'hid', hidden_tangent: 'htan', rim: 'thin' };
  pen.open(`data-view="${v.id}"`);
  const sh = shadeFor(v, doc, rt);
  if (sh) {
    const [x0, y0, x1, y1] = sh.region, W = (x1 - x0) * v.scale, H = (y1 - y0) * v.scale;
    if (!v.breaks?.length) pen.shade(v.id, [...T([x0, y1]), W, H], sh.url, clip);
    else { // one shifted copy of the picture per remaining piece
      for (const [xa, xb] of kept(v, 'x')) for (const [ya, yb] of kept(v, 'y')) {
        const lo = [Math.max(xa, x0), Math.max(ya, y0)], hi = [Math.min(xb, x1), Math.min(yb, y1)];
        if (lo[0] >= hi[0] || lo[1] >= hi[1]) continue;
        const m = T([(lo[0] + hi[0]) / 2, (lo[1] + hi[1]) / 2]), w = (hi[0] - lo[0]) * v.scale, h = (hi[1] - lo[1]) * v.scale;
        const c = [m[0] - w / 2, m[1] - h / 2];
        pen.shade(v.id, [c[0] - (lo[0] - x0) * v.scale, c[1] - (y1 - hi[1]) * v.scale, W, H], sh.url, { rect: [...c, w, h] });
      }
    }
  }
  if (data.hatch && data.hatch.length) pen.hatch(data.hatch.flatMap((l) => clipFill(v, l)).map((l) => l.map(T)), clip);
  for (const [kind, cls] of Object.entries(groups)) {
    if (!v.hidden && kind.startsWith('hidden')) continue;
    if (!v.tangent && kind.endsWith('tangent')) continue;
    let list = data.edges.filter((e) => e.kind === kind).flatMap((e) => clipBreaks(v, e.pts)).map((l) => l.map(T));
    if (clip) list = list.flatMap((pts) => clipToCircle(pts, clip.c, clip.r));
    pen.polys(list, cls);
  }
  if (clip) pen.circle(clip.c, clip.r, 'thin');
  drawBreakLines(pen, v, data);
  if (v.cmarks) {
    const seen = [];
    const ringed = doc.annos.flatMap((a) => (a.type === 'bcircle' && a.view === v.id ? a.holes.map((h) => h.c) : [])); // these get marks that point at the ring's center
    for (const e of data.edges) {
      if (e.type !== 'circle' || e.kind !== 'visible') continue;
      const R = e.r * v.scale;
      if (R < 1) continue;
      const hit = seen.find((s) => V.dist(s.c, e.center) < 1e-3);
      if (hit) { hit.r = Math.max(hit.r, e.r); continue; }
      seen.push({ c: e.center, r: e.r });
    }
    for (const s of seen) {
      const c = T(s.c);
      if (brokenOut(v, s.c) || ringed.some((q) => V.dist(q, s.c) < 1e-3)) continue;
      if (clip && V.dist(c, clip.c) > clip.r) continue;
      centerMark(pen, c, s.r * v.scale + 2.5);
    }
  }
  // labels
  const box = viewBox(v, data);
  let label = null;
  if (v.kind === 'section') label = [`SECTION ${v.letter}-${v.letter}`, `SCALE ${scaleLabel(v.scale)}`];
  else if (v.kind === 'detail') label = [`DETAIL ${v.letter}`, `SCALE ${scaleLabel(v.scale)}`];
  else if (v.showLabel) label = [v.labelText || 'VIEW', `SCALE ${scaleLabel(v.scale)}`];
  if (label && box) {
    const off = v.labelOff || [0, 0];
    const h = doc.textHeight;
    const cx = (box.x0 + box.x1) / 2 + off[0], y = box.y1 + 7 + off[1];
    drawText(pen, [cx, y], label[0], h * 1.25, 'middle', 'middle', 'txt', true);
    pen.text([cx, y + h * 1.7], label[1], h, 'middle', 'middle');
    if (hits) {
      const w = Math.max(textW(label[0], h * 1.25) * 1.08, textW(label[1], h));
      hits['label:' + v.id] = { segs: [], boxes: [{ x0: cx - w / 2 - 1, y0: y - h, x1: cx + w / 2 + 1, y1: y + h * 2.4 }] };
    }
  }
  pen.close();
}

/** Break lines (thin, with a kink) on both sides of every piece broken out of a view. */
function drawBreakLines(pen, v, data) {
  if (!v.breaks?.length) return;
  const [bx0, by0, bx1, by1] = data.bounds;
  for (const axis of ['x', 'y']) for (const b of breaksOf(v, axis)) for (const at of [b.a, b.b]) {
    const x = axis === 'x';
    const p = toSheet(v, x ? [at, by1] : [bx0, at]), q = toSheet(v, x ? [at, by0] : [bx1, at]);
    const k = x ? 1 : 0; // runs down for x breaks, across for y breaks
    const side = x ? p[0] : p[1], mid = (p[k] + q[k]) / 2;
    const at2 = (run, off) => (x ? [side + off, run] : [run, side + off]);
    pen.poly([at2(p[k] - 3, 0), at2(mid - 1.8, 0), at2(mid - 0.6, 1.4), at2(mid + 0.6, -1.4), at2(mid + 1.8, 0), at2(q[k] + 3, 0)], 'thin');
  }
}

// ------------------------------------------------------------------ border + title block
function drawBorder(pen, doc, screen) {
  const sh = sheetSize(doc);
  pen.rect(BORDER, BORDER, sh.w - 2 * BORDER, sh.h - 2 * BORDER, 'bord');
  // zone ticks
  const nx = Math.min(16, Math.max(2, Math.round(sh.w / 100))), ny = Math.min(10, Math.max(2, Math.round(sh.h / 100)));
  const letters = 'ABCDEFGHJK';
  for (let i = 0; i <= nx; i++) {
    const x = BORDER + (sh.w - 2 * BORDER) * i / nx;
    if (i > 0 && i < nx) { pen.line([x, BORDER], [x, BORDER - 4], 'tb'); pen.line([x, sh.h - BORDER], [x, sh.h - BORDER + 4], 'tb'); }
    if (i < nx) {
      const cx = x + (sh.w - 2 * BORDER) / nx / 2;
      pen.text([cx, BORDER / 2], String(nx - i), 2.5, 'middle', 'middle');
      pen.text([cx, sh.h - BORDER / 2], String(nx - i), 2.5, 'middle', 'middle');
    }
  }
  for (let j = 0; j <= ny; j++) {
    const y = BORDER + (sh.h - 2 * BORDER) * j / ny;
    if (j > 0 && j < ny) { pen.line([BORDER, y], [BORDER - 4, y], 'tb'); pen.line([sh.w - BORDER, y], [sh.w - BORDER + 4, y], 'tb'); }
    if (j < ny) {
      const cy = y + (sh.h - 2 * BORDER) / ny / 2;
      pen.text([BORDER / 2, cy], letters[ny - 1 - j], 2.5, 'middle', 'middle');
      pen.text([sh.w - BORDER / 2, cy], letters[ny - 1 - j], 2.5, 'middle', 'middle');
    }
  }
  drawTitleBlock(pen, doc, screen);
}

export function titleValue(doc, key) {
  const pg = pageOf(doc);
  const t = PAGE_FIELDS.includes(key) ? pg.title || {} : doc.title;
  if (key === 'scale') {
    if (t.scale) return t.scale;
    const on = viewsOn(doc);
    const base = on.find((v) => v.kind === 'base') || on[0];
    return base ? scaleLabel(base.scale) : '';
  }
  if (key === 'size') {
    if (t.size) return t.size;
    if (pg.sheet !== 'custom') return pg.sheet;
    const sh = sheetSize(doc), k = doc.units === 'in' ? 25.4 : 1;
    return `${fmtNumber(sh.w / k, 2)}×${fmtNumber(sh.h / k, 2)}`;
  }
  if (key === 'date') return t.date || todayStr();
  if (key === 'sheet_no') return t.sheet_no || `${doc.pages.indexOf(pg) + 1} OF ${doc.pages.length}`;
  return t[key] || '';
}

const TB_LABELS = {
  company: '', title: 'TITLE', part_number: 'PART NUMBER', rev: 'REV', material: 'MATERIAL', finish: 'FINISH',
  drawn_by: 'DRAWN', checked_by: 'CHECKED', date: 'DATE', scale: 'SCALE', size: 'SIZE', sheet_no: 'SHEET', weight: 'WEIGHT',
};

function fitText(s, w, h) {
  const tw = textW(s, h);
  return tw > w ? h * w / tw : h;
}

/** Break text into lines no wider than w. Words that don't fit on a line of their own are cut. */
function wrap(text, w, h) {
  const out = [];
  for (const line of text.replace(/\s+$/, '').split('\n')) {
    let cur = '';
    for (let word of line.split(' ')) {
      if (cur && textW(`${cur} ${word}`, h) <= w) { cur += ` ${word}`; continue; }
      if (cur) out.push(cur);
      while (textW(word, h) > w && word.length > 1) {
        let n = word.length - 1;
        while (n > 1 && textW(word.slice(0, n), h) > w) n--;
        out.push(word.slice(0, n));
        word = word.slice(n);
      }
      cur = word;
    }
    out.push(cur);
  }
  return out;
}

function drawNotesBox(pen, b, k, text, screen) {
  pen.rect(b.x, b.y, b.w, b.h, 'bord');
  pen.text([b.x + k, b.y + 1.9 * k], 'NOTES', 1.7 * k, 'start', 'middle', 'lbl');
  const top = 4 * k, w = b.w - 4 * k, room = b.h - top - k;
  let h = b.text, lines = wrap(text, w, h);
  while (lines.length * h * 1.5 > room && h > 0.5) { h *= 0.96; lines = wrap(text, w, h); } // more text than fits: smaller letters
  lines.forEach((l, i) => l && drawText(pen, [b.x + 2 * k, b.y + top + (i + 0.5) * h * 1.5], l, h, 'start', 'middle'));
  if (screen) pen.rect(b.x, b.y, b.w, b.h, 'tb-field', 'fill="transparent" data-tb="notes"');
}

function drawTolerances(pen, doc, o, k, screen) {
  pen.line([o.x + o.w, o.y], [o.x + o.w, o.y + o.h], 'tb');
  const t = doc.title;
  const inch = doc.units === 'in';
  const lines = [
    ['UNLESS OTHERWISE SPECIFIED:', true],
    [`DIMENSIONS ARE IN ${inch ? 'INCHES' : 'MILLIMETERS'}`, false],
    ['TOLERANCES:', false],
    inch ? [`  .XX  ${t.tol_2 || ''}`, false] : [`  X.X  ${t.tol_1_mm || ''}`, false],
    inch ? [`  .XXX ${t.tol_3 || ''}`, false] : [`  X.XX ${t.tol_2_mm || ''}`, false],
    [`  ANGLES ${t.tol_ang || ''}`, false],
    [doc.projection === 'first' ? 'FIRST ANGLE PROJECTION' : 'THIRD ANGLE PROJECTION', false],
    ['DO NOT SCALE DRAWING', true],
  ];
  const pitch = o.h / 8.5; // text shrinks to stay inside the box
  const th = Math.min(2.3 * k, pitch * 0.6, ...lines.map(([s, b]) => (o.w - 3 * k) / (textW(s, 1) * (b ? 1.1 : 1))));
  lines.forEach(([s, b], i) => drawText(pen, [o.x + 2 * k, o.y + pitch * (i + 2 / 3)], s, th, 'start', 'middle', 'txt', b));
  if (screen) pen.rect(o.x, o.y, o.w, o.h, 'tb-field', 'fill="transparent" data-tb="tolerances"');
}

function drawTitleBlock(pen, doc, screen) {
  const L = titleBlockCells(doc);
  const o = L.outer, k = L.k;
  if (L.notes) drawNotesBox(pen, L.notes, k, doc.title.notes || '', screen);
  if (o.w) pen.rect(o.x, o.y, o.w, o.h, 'bord');
  if (L.tol) drawTolerances(pen, doc, L.tol, k, screen);
  for (const c of L.cells) {
    pen.rect(c.x, c.y, c.w, c.h, 'tb');
    const lbl = TB_LABELS[c.key];
    if (lbl) pen.text([c.x + c.s, c.y + 1.9 * c.s], lbl, Math.min(1.7 * c.s, (c.w - 1.5 * c.s) / textW(lbl, 1)), 'start', 'middle', 'lbl');
    const val = titleValue(doc, c.key);
    if (val) {
      let h = (c.big ? (c.key === 'company' ? 5 : 4) : 2.8) * c.s;
      h = fitText(val, c.w - 3 * k, h);
      const y = lbl ? c.y + c.h * 0.62 + (c.big ? 0.6 : 0.3) * c.s : c.y + c.h / 2;
      drawText(pen, [c.x + c.w / 2, y], val, h, 'middle', 'middle', 'txt', c.key === 'company' || c.key === 'part_number');
    }
    if (screen) pen.rect(c.x, c.y, c.w, c.h, 'tb-field', `fill="transparent" data-tb="${c.key}"`);
  }
}

// ------------------------------------------------------------------ whole sheet
/** Draws the sheet doc.page. Returns hits: hits[annoId] = { segs, boxes } in sheet mm. */
export function renderSheet(pen, doc, rt, { screen = false } = {}) {
  const hits = {};
  pen.screen = screen;
  drawBorder(pen, doc, screen);
  for (const v of viewsOn(doc)) drawView(pen, v, doc, rt, hits);
  // notes and symbols last, so their arrows can find the dimension they point at
  const annos = annosOn(doc);
  const ordered = [...annos.filter((a) => !isMark(a)), ...annos.filter(isMark)];
  for (const a of ordered) {
    const hit = { segs: [], boxes: [] };
    pen.open(`data-anno="${a.id}"`);
    drawAnno(pen, a, doc, rt, hit, hits);
    pen.close();
    hits[a.id] = hit;
  }
  return hits;
}

export function exportSVG(doc, rt) {
  const sh = sheetSize(doc);
  const pen = new SvgPen();
  renderSheet(pen, doc, rt, { screen: false });
  return `<svg xmlns="http://www.w3.org/2000/svg" width="${sh.w}mm" height="${sh.h}mm" viewBox="0 0 ${sh.w} ${sh.h}">` +
    `<defs><style>${SVG_STYLE}</style>${HATCH_DEF}</defs><rect x="0" y="0" width="${sh.w}" height="${sh.h}" fill="#fff"/>${pen}</svg>`;
}

export function exportDXF(doc, rt) {
  const pen = new DxfPen(sheetSize(doc).h);
  renderSheet(pen, doc, rt, { screen: false });
  return pen.toString();
}

/** Draw one annotation (used for live previews while placing). */
export function drawAnnotation(pen, a, doc, rt, allHits = null) {
  const hit = { segs: [], boxes: [] };
  drawAnno(pen, a, doc, rt, hit, allHits);
  return hit;
}

export const SCREEN_DEFS =`<defs><style>${SVG_STYLE}</style>${HATCH_DEF}</defs>`;
