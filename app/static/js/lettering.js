// Text on the sheet: how wide it is, and drafting symbols no font can be trusted to have
// (counterbore, depth, the GD&T signs), which are drawn as lines so they also work in DXF.
import { V } from './util.js';

// Arial's letter widths, in thousandths of the text height
const WIDE = {
  ' ': 278, '!': 278, '"': 355, '%': 889, '&': 667, "'": 191, '(': 333, ')': 333, '*': 389, '+': 584, ',': 278, '-': 333, '.': 278,
  '/': 278, ':': 278, ';': 278, '<': 584, '=': 584, '>': 584, '@': 1015, A: 667, B: 667, C: 722, D: 722, E: 667, F: 611, G: 778, H: 722,
  I: 278, J: 500, K: 667, L: 556, M: 833, N: 722, O: 778, P: 667, Q: 778, R: 722, S: 667, T: 611, U: 722, V: 667, W: 944, X: 667, Y: 667,
  Z: 611, '[': 278, '\\': 278, ']': 278, '|': 260, c: 500, f: 278, i: 222, j: 222, k: 500, l: 222, m: 833, r: 333, s: 500, t: 278, v: 500,
  w: 722, x: 500, y: 500, z: 500, '°': 400, '±': 549, Ø: 778, '×': 584, '’': 222, µ: 576,
  '≤': 549, '≥': 549, '≈': 549, '√': 549, '²': 333, '³': 333, '½': 834, '¼': 834, '¾': 834, '⅛': 834, '⅜': 834, '⅝': 834, '⅞': 834, '→': 1000, Ω: 748, Δ: 668,
};

const ring = (cx, cy, r, n = 24, a0 = 0, a1 = 360) => Array.from({ length: n + 1 }, (_, i) => {
  const a = ((a0 + ((a1 - a0) * i) / n) * Math.PI) / 180;
  return [cx + r * Math.cos(a), cy - r * Math.sin(a)];
});
const tip = (x, y, dx, dy) => { // open arrowhead ending at x, y
  const u = V.norm([dx, dy]), n = V.perp(u);
  const b = [x - u[0] * 0.2, y - u[1] * 0.2];
  return [V.add(b, V.mul(n, 0.1)), [x, y], V.sub(b, V.mul(n, 0.1))];
};
/** Each symbol: w = width, lines = strokes; in text heights, x from its left, y down from the middle of the letters. */
const G = {
  '⌴': { w: 0.8, lines: [[[0.08, -0.3], [0.08, 0.3], [0.72, 0.3], [0.72, -0.3]]] },
  '⌵': { w: 0.8, lines: [[[0.05, -0.3], [0.4, 0.3], [0.75, -0.3]]] },
  '↧': { w: 0.65, lines: [[[0.08, -0.34], [0.57, -0.34]], [[0.325, -0.34], [0.325, 0.34]], tip(0.325, 0.34, 0, 1)] },
  '□': { w: 0.85, lines: [[[0.1, -0.325], [0.75, -0.325], [0.75, 0.325], [0.1, 0.325], [0.1, -0.325]]] },
  '⏤': { w: 1, lines: [[[0.1, 0], [0.9, 0]]] },
  '⏥': { w: 1, lines: [[[0.05, 0.25], [0.35, -0.25], [0.95, -0.25], [0.65, 0.25], [0.05, 0.25]]] },
  '○': { w: 1, lines: [ring(0.5, 0, 0.33)] },
  '⌭': { w: 1, lines: [ring(0.5, 0, 0.22), [[0.08, 0.36], [0.38, -0.36]], [[0.62, 0.36], [0.92, -0.36]]] },
  '⌒': { w: 1, lines: [ring(0.5, 0.2, 0.4, 20, 0, 180)] },
  '⌓': { w: 1, lines: [[...ring(0.5, 0.2, 0.4, 20, 0, 180), [0.9, 0.2]]] },
  '∠': { w: 1, lines: [[[0.85, -0.3], [0.1, 0.28], [0.9, 0.28]]] },
  '⟂': { w: 1, lines: [[[0.5, -0.34], [0.5, 0.3]], [[0.1, 0.3], [0.9, 0.3]]] },
  '∥': { w: 1, lines: [[[0.2, 0.34], [0.5, -0.34]], [[0.5, 0.34], [0.8, -0.34]]] },
  '⌖': { w: 1, lines: [ring(0.5, 0, 0.24), [[0.08, 0], [0.92, 0]], [[0.5, -0.42], [0.5, 0.42]]] },
  '◎': { w: 1, lines: [ring(0.5, 0, 0.36), ring(0.5, 0, 0.19)] },
  '⌯': { w: 1, lines: [[[0.25, -0.22], [0.75, -0.22]], [[0.1, 0], [0.9, 0]], [[0.25, 0.22], [0.75, 0.22]]] },
  '↗': { w: 1, lines: [[[0.22, 0.32], [0.78, -0.32]], tip(0.78, -0.32, 0.56, -0.64)] },
  '⌰': { w: 1.2, lines: [[[0.1, 0.34], [0.66, 0.34]], [[0.1, 0.34], [0.55, -0.3]], tip(0.55, -0.3, 0.45, -0.64), [[0.66, 0.34], [1.11, -0.3]], tip(1.11, -0.3, 0.45, -0.64)] },
  'Ⓜ': { w: 1.1, lines: [ring(0.55, 0, 0.48), [[0.32, 0.24], [0.32, -0.24], [0.55, 0.1], [0.78, -0.24], [0.78, 0.24]]] },
  'Ⓛ': { w: 1.1, lines: [ring(0.55, 0, 0.48), [[0.42, -0.26], [0.42, 0.24], [0.74, 0.24]]] },
};

/** A symbol for a button: drawn the way it will look on the sheet, so no font has to have it. */
export const symbolIcon = (ch) => (G[ch] ? `<svg viewBox="-0.05 -0.55 ${G[ch].w + 0.1} 1.1" height="15" fill="none" stroke="currentColor" stroke-width="0.09">${
  G[ch].lines.map((l) => `<path d="M${l.map((p) => p.map((c) => +c.toFixed(3)).join(' ')).join('L')}"/>`).join('')}</svg>` : ch);

/** Width of one line of text of height h. */
export function textW(s, h) {
  let w = 0;
  for (const ch of String(s)) w += G[ch] ? G[ch].w : (WIDE[ch] ?? 556) / 1000;
  return w * h;
}

/** pen.text, but with drafting symbols drawn as lines. Same arguments. */
export function drawText(pen, p, str, h, anchor = 'middle', vbase = 'middle', cls = 'txt', bold = false, rot = 0) {
  str = String(str);
  if (![...str].some((c) => G[c])) { pen.text(p, str, h, anchor, vbase, cls, bold, rot); return; }
  const a = (rot * Math.PI) / 180, ca = Math.cos(a), sa = Math.sin(a);
  const dy = vbase === 'middle' ? 0 : vbase === 'top' ? 0.37 * h : -0.35 * h;
  const P = (x, y) => [p[0] + x * ca - (y + dy) * sa, p[1] + x * sa + (y + dy) * ca];
  let x = anchor === 'start' ? 0 : anchor === 'end' ? -textW(str, h) : -textW(str, h) / 2;
  let run = '';
  const flush = () => {
    const lead = run.length - run.trimStart().length; // SVG drops spaces at the start
    if (run.trim()) pen.text(P(x + textW(run.slice(0, lead), h), 0), run.trim(), h, 'start', 'middle', cls, bold, rot);
    x += textW(run, h);
    run = '';
  };
  for (const ch of str) {
    if (!G[ch]) { run += ch; continue; }
    flush();
    pen.polys(G[ch].lines.map((l) => l.map(([gx, gy]) => P(x + gx * h, gy * h))), 'thin');
    x += G[ch].w * h;
  }
  flush();
}

/** GD&T characteristics: [symbol, name in plain words, what it's normally used with]. */
export const GDT = {
  position: ['⌖', 'Position (where a hole or pin is)'],
  flatness: ['⏥', 'Flatness'],
  straightness: ['⏤', 'Straightness'],
  circularity: ['○', 'Circularity (roundness)'],
  cylindricity: ['⌭', 'Cylindricity'],
  perpendicularity: ['⟂', 'Perpendicularity (square to)'],
  parallelism: ['∥', 'Parallelism'],
  angularity: ['∠', 'Angularity'],
  profile_surface: ['⌓', 'Profile of a surface'],
  profile_line: ['⌒', 'Profile of a line'],
  runout: ['↗', 'Circular runout'],
  total_runout: ['⌰', 'Total runout'],
  concentricity: ['◎', 'Concentricity'],
  symmetry: ['⌯', 'Symmetry'],
};
/** These describe a surface by itself, so they take no datums. */
export const FORM_ONLY = ['flatness', 'straightness', 'circularity', 'cylindricity'];
