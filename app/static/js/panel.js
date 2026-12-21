// Right-hand properties panel, Settings and Help dialogs.
import { V, SHEETS, sheetSize, SHEET_MIN, SCALES, TB_FIELDS, scaleLabel, esc, api, rotAxis, frame, circlePoints, concentric, textSizeOut, textSizeIn, pageOf, PAGE_FIELDS, fmtLength, uid, tbOf, titleBlockCells, TB_STANDARD } from './util.js';
import { app, commit, viewById, annoById, select, toast, fetchProjection, busy, renderAll, updateModelFromSource, fit, locked, showPage, carryNotes } from './core.js';
import { dimValue, titleValue } from './render.js';
import { deleteSelection, activate } from './tools.js';
import { threadDialog } from './threads.js';
import { pickView } from './viewpicker.js';
import { markPanel, markChange } from './markpanel.js';
import { removePage, movePage, moveViewToPage } from './pages.js';
import { removeBreak, depthsNow, setCutouts, addRevision } from './viewtools.js';
import { loadHoles } from './holes.js';
import { partRows, listFor } from './marks.js';
import { symbolBar, setupSymbols } from './symbols.js';

const panel = () => document.getElementById('props');

const sec = (title, body) => `<div class="p-sec">${title ? `<h4>${title}</h4>` : ''}${body}</div>`;
const row = (label, ctrl) => `<div class="row"><label>${label}</label>${ctrl}</div>`;
const check = (k, label, on) => `<div class="row check"><label><input type="checkbox" data-k="${k}" ${on ? 'checked' : ''}> ${label}</label></div>`;
const text = (k, val, ph = '') => `<input type="text" data-k="${k}" value="${esc(val)}" placeholder="${esc(ph)}">`;
const opts = (k, list, cur) => `<select data-k="${k}">${list.map(([v, l]) => `<option value="${esc(v)}" ${String(v) === String(cur) ? 'selected' : ''}>${esc(l)}</option>`).join('')}</select>`;

/** Text height field, in the drawing's own units. */
const sizeInput = (k, mm) => `<input type="number" step="${app.doc.units === 'in' ? 0.005 : 0.1}" data-k="${k}" value="${textSizeOut(mm, app.doc.units)}"> ${app.doc.units}`;

function scaleOptions(cur) {
  const list = SCALES.map((s) => [s, scaleLabel(s)]);
  if (!SCALES.some((s) => Math.abs(s - cur) < 1e-9)) { list.push([cur, scaleLabel(cur)]); list.sort((a, b) => b[0] - a[0]); }
  return list;
}

// ------------------------------------------------------------------ main render
/** While the mouse is down on the panel, replacing it would swallow the click (e.g. typing, then "Add arrow"). */
let pressing = false, waiting = false, pressTimer = 0;
function release() {
  pressing = false;
  clearTimeout(pressTimer);
  if (waiting) { waiting = false; renderPanel(); }
}

export function renderPanel() {
  if (pressing) { waiting = true; return; }
  const focusK = document.activeElement?.dataset?.k;
  const s = app.sel;
  let html;
  if (s?.type === 'view' && viewById(s.id)) html = viewPanel(viewById(s.id));
  else if (s?.type === 'anno' && annoById(s.id)) html = annoPanel(annoById(s.id));
  else html = sheetPanel();
  panel().innerHTML = html;
  if (s?.type === 'tb' && s.field) {
    const el = panel().querySelector(`[data-k="title.${s.field}"]`) || panel().querySelector('[data-k="title.tol_2"]');
    if (el) { el.focus(); el.classList.add('field-focus'); el.scrollIntoView({ block: 'center' }); }
  } else if (s?.focus) {
    const el = panel().querySelector(s.focus === 'note' ? '[data-k="note.text"]' : '[data-k="dim.text"]');
    if (el) { el.focus(); el.select?.(); }
    delete s.focus;
  } else if (focusK) panel().querySelector(`[data-k="${focusK}"]`)?.focus();
}

function modelsSection() {
  const refs = Object.keys(app.doc.models);
  const add = '<button data-act="model-add" title="Open another Inventor part or assembly into this drawing">Add a model…</button>';
  if (!refs.length) return sec('Models in this drawing', `<p class="help-text">None yet.</p><div class="btns">${add}</div>`);
  const items = refs.map((ref) => {
    const d = app.doc.models[ref], m = app.rt.models[ref] || {};
    const name = m.name || d.name || (d.source || ref).split(/[\\/]/).pop();
    const used = app.doc.views.filter((v) => v.model === ref).length;
    let state;
    if (m.error) state = `<span class="bad">Can't load: ${esc(m.error)}</span>`;
    else if (m.state === 'changed') state = '<span class="warn">The part was changed in Inventor after this copy was saved.</span>';
    else if (m.state === 'missing') state = 'The original part isn\'t on this computer; the copy inside the drawing is used.';
    else state = 'Up to date with the part file.';
    const canUpdate = d.source && m.state !== 'missing';
    return `<div class="model-item">
      <div class="model-name" title="${esc(d.source || '')}">${esc(name)} <small>${used ? `${used} view${used === 1 ? '' : 's'}` : 'no views'}</small></div>
      <div class="help-text">${state}</div>
      <div class="btns">
        ${m.id ? `<button data-act="model-view" data-ref="${ref}" title="Pick an angle and place a new view of this model">Place a view</button>` : ''}
        ${canUpdate ? `<button data-act="model-update" data-ref="${ref}" title="Read the part again through Inventor and use its current shape">Update from part</button>` : ''}
        ${used ? '' : `<button class="danger" data-act="model-remove" data-ref="${ref}" title="Take this model out of the drawing">Remove</button>`}
      </div></div>`;
  }).join('');
  return sec('Models in this drawing', `${items}
    <p class="help-text">A copy of every model is saved inside the drawing file, so it opens on any computer with this app, even without Inventor or the part file.</p>
    <div class="btns">${add}${/\.sdrw$/i.test(app.path || '') ? '<button data-act="versions" title="Open this drawing the way it was before">Earlier versions…</button>' : ''}</div>`);
}

/** A title block field with a tick that shows or hides its box. */
const tbRow = (d, k, label, ctrl) => {
  const on = !tbOf(d).off[k];
  return `<div class="row tb-row${on ? '' : ' off'}"><label title="Show this box on the drawing"><input type="checkbox" data-k="tbon.${k}" ${on ? 'checked' : ''}> ${label}</label>${ctrl}</div>`;
};

function sheetPanel() {
  const d = app.doc;
  const f = d.fmt;
  const t = d.title;
  const pg = pageOf(d), num = d.pages.indexOf(pg) + 1, many = d.pages.length > 1;
  const tb = Object.entries(TB_FIELDS).map(([k, label]) => {
    const auto = ['scale', 'size', 'date', 'sheet_no'].includes(k) ? titleValue(d, k) : '';
    return tbRow(d, k, label, text(`title.${k}`, (PAGE_FIELDS.includes(k) ? pg.title?.[k] : t[k]) || '', auto ? `${auto} (automatic)` : ''));
  }).join('');
  const inch = d.units === 'in';
  return `<div class="p-title">Sheet &amp; title block</div>
  <p class="help-text">Nothing is selected. Click a view or dimension to edit it, or click a box in the title block to jump to its field here.</p>
  ${modelsSection()}
  ${sec('Units', `
    ${row('Units', opts('doc.units', [['in', 'Inches'], ['mm', 'Millimetres']], d.units))}
    ${row('Decimals (in)', opts('fmt.precision_in', [0, 1, 2, 3, 4, 5].map((n) => [n, n === 0 ? '1' : '.' + '0'.repeat(n)]), f.precision_in))}
    ${row('Decimals (mm)', opts('fmt.precision_mm', [0, 1, 2, 3].map((n) => [n, n === 0 ? '1' : '0.' + '0'.repeat(n)]), f.precision_mm))}
    ${row('Angle decimals', opts('fmt.angle_precision', [0, 1, 2].map((n) => [n, String(n)]), f.angle_precision))}
    ${check('fmt.leading_zero', 'Leading zero on inches (0.500 vs .500)', f.leading_zero)}
    ${check('fmt.dual', 'Show both units, e.g. 1.000 [25.40]', f.dual)}
    ${check('fmt.dim_along', 'Numbers run along the dimension line (vertical ones read bottom-to-top). Untick for always horizontal.', f.dim_along !== false)}
    ${check('fmt.hole_symbols', 'Hole notes use symbols (⌴ ⌵ ↧) instead of words (C\'BORE, C\'SINK, DEEP)', f.hole_symbols)}
  `)}
  ${sec(many ? `Sheet ${num} of ${d.pages.length}` : 'Sheet', `
    ${row('Size', opts('page.sheet', [...Object.entries(SHEETS).map(([k, v]) => [k, v.label]), ['custom', 'Custom size…']], pg.sheet))}
    ${pg.sheet === 'custom' ? (() => {
      const sh = sheetSize(d), k = inch ? 25.4 : 1, u = inch ? 'in' : 'mm', st = inch ? 0.5 : 10;
      const num = (key, v) => `<input type="number" step="${st}" min="${(key === 'w' ? SHEET_MIN.w : SHEET_MIN.h) / k}" data-k="sheet.${key}" value="${+(v / k).toFixed(inch ? 2 : 0)}"> ${u}`;
      return row('Width', num('w', sh.w)) + row('Height', num('h', sh.h)) +
        `<p class="help-text">Any size you like. Smallest is ${+(SHEET_MIN.w / k).toFixed(1)} × ${+(SHEET_MIN.h / k).toFixed(1)} ${u} so the title block fits.</p>`;
    })() : ''}
    ${row('Projection', opts('doc.projection', [['third', 'Third angle (US)'], ['first', 'First angle (ISO)']], d.projection))}
    ${row('Text height', sizeInput('doc.textHeight', d.textHeight))}
    ${many ? `<div class="btns">${num > 1 ? '<button data-act="page-up">Move sheet earlier</button>' : ''}${num < d.pages.length ? '<button data-act="page-down">Move sheet later</button>' : ''}<button class="danger" data-act="page-delete">Delete this sheet</button></div>
    <p class="help-text">Units, projection, text height and the title block are shared by all sheets; size, scale and sheet number are this sheet\'s own.</p>` : ''}
  `)}
  ${sec('Title block', '<p class="help-text">Untick a box to take it off the drawing.</p>' + tb + symbolBar('title.title'))}
  ${sec('Tolerance block', check('tbon.tolerances', 'Show the tolerance box', !tbOf(d).off.tolerances) + (inch
    ? row('.XX', text('title.tol_2', t.tol_2 || '')) + row('.XXX', text('title.tol_3', t.tol_3 || '')) + row('Angles', text('title.tol_ang', t.tol_ang || ''))
    : row('X.X', text('title.tol_1_mm', t.tol_1_mm || '')) + row('X.XX', text('title.tol_2_mm', t.tol_2_mm || '')) + row('Angles', text('title.tol_ang', t.tol_ang || ''))) + symbolBar('title.tol_ang'))}
  ${sec('Notes box', `
    ${check('tbon.notes', 'Show the notes box beside the title block', !tbOf(d).off.notes)}
    ${!tbOf(d).off.notes ? `<textarea rows="5" data-k="title.notes" placeholder="e.g. BREAK ALL SHARP EDGES">${esc(t.notes || '')}</textarea>
    ${symbolBar('title.notes')}
    ${row('Text height', sizeInput('tb.notesText', tbOf(d).notesText))}` : ''}`)}
  ${sec('Title block layout', `
    <p class="help-text">Click a box on the sheet, then drag its corners or edges. Drag the round handle at the top left to resize the whole thing.</p>
    <div class="row"><label>Overall size</label><input type="range" min="30" max="200" step="1" data-k="tb.scale" value="${Math.round(titleBlockCells(d).k * 100)}"><span class="tb-percent">${Math.round(titleBlockCells(d).k * 100)}%</span></div>
    <div class="btns"><button data-act="tb-keep" title="New drawings start with these box sizes and the same boxes turned on or off">Use this layout for new drawings</button>
    ${app.settings.tb ? '<button data-act="tb-mine" title="Give this drawing the box sizes and the boxes you saved for new drawings">Use my saved layout here</button>' : ''}
    <button data-act="tb-standard" title="Put every box in this drawing back to the size the app came with">Back to standard sizes</button></div>`)}
  ${sec('', `<div class="btns"><button data-act="save-tb-defaults" title="Company, drawn by, checked by, finish and tolerances fill in automatically on new drawings">Save as my defaults</button></div>`)}`;
}

function viewPanel(v) {
  const names = { base: 'Base view', proj: 'Projected view', section: `Section ${v.letter}-${v.letter}`, detail: `Detail ${v.letter}` };
  const canOrient = v.kind === 'base' || v.kind === 'proj';
  const modelName = app.rt.models[v.model]?.name || '';
  return `<div class="p-title">${names[v.kind]}</div>
  <p class="help-text">${esc(modelName)}. Drag the view on the sheet to move it${v.align ? '; it stays lined up with its parent' : ''}.</p>
  ${sec('Display', `
    ${row('Scale', opts('view.scale', scaleOptions(v.scale), v.scale))}
    ${check('view.shaded', 'Shaded (grey surfaces)', v.shaded)}
    ${check('view.hidden', 'Hidden lines (dashed)', v.hidden)}
    ${check('view.tangent', 'Tangent edges (where rounds blend in)', v.tangent)}
    ${check('view.cmarks', 'Center marks on circles', v.cmarks)}
    ${v.kind === 'base' || v.kind === 'proj' ? check('view.showLabel', 'Show view label', v.showLabel) + (v.showLabel ? row('Label', text('view.labelText', v.labelText || 'VIEW')) : '') : ''}
    ${v.kind === 'section' || v.kind === 'detail' ? row('Letter', text('view.letter', v.letter)) : ''}
  `)}
  ${cutPanel(v)}
  ${app.doc.pages.length > 1 ? sec('', row('On sheet', opts('view.page', app.doc.pages.map((p, i) => [p.id, `Sheet ${i + 1}`]), v.page))) : ''}
  ${canOrient ? sec('Angle', `
    <div class="btns">
      <button data-act="rot+" title="Rotate on the paper 90° counter-clockwise">⟲ 90°</button>
      <button data-act="rot-" title="Rotate on the paper 90° clockwise">⟳ 90°</button>
      <button data-act="orient" title="Pick a new angle in 3D">Change angle in 3D…</button>
    </div>
    <p class="help-text">Rotating keeps your dimensions. Changing the angle in 3D removes this view's dimensions, breaks and cutaways, because they would no longer match.</p>`) : ''}
  ${v.kind === 'section' || v.kind === 'detail' || v.showLabel ? sec('Label', `<p class="help-text">Drag the label under the view to move it.</p>${v.labelOff ? '<div class="btns"><button data-act="label-reset">Put label back under the view</button></div>' : ''}`) : ''}
  ${v.align ? sec('', `<div class="btns"><button data-act="unalign" title="Let this view move freely">Break alignment</button></div>`) : ''}
  ${sec('', `<div class="btns"><button class="danger" data-act="delete">Delete view</button></div>`)}`;
}

/** Pieces broken out of a view and areas cut open in it. */
function cutPanel(v) {
  const L = (mm) => `${fmtLength(mm, { ...app.doc, fmt: { ...app.doc.fmt, dual: false } })} ${app.doc.units}`;
  let html = '';
  if (v.breaks?.length) {
    html += sec('Shortened', v.breaks.map((b) => `<div class="row"><label>${L(b.b - b.a)} taken out</label><button data-act="break-less" data-id="${b.id}" title="Show the whole length again">Put it back</button></div>`).join('') +
      '<p class="help-text">Dimensions across the break still give the real length.</p>');
  }
  if (v.cutouts?.length) {
    if (!app.rt.models[v.model]?.bbox) loadHoles(app.rt, v.model).then(renderPanel, () => {});
    html += sec('Cut open', v.cutouts.map((c, i) => {
      const d = depthsNow(v, c.poly);
      if (!d) return '';
      const at = d.list.findIndex((o) => Math.abs(o.depth - c.depth) < 1e-3);
      const list = d.list.map((o, n) => [n, o.middle ? 'Middle of the part' : `Center of the Ø${L(o.d)} hole`]);
      return `${v.cutouts.length > 1 ? `<div class="model-name">Area ${i + 1}</div>` : ''}
        ${row('Cut to', opts(`cut.${i}.to`, at < 0 ? [...list, ['', 'The depth below']] : list, at < 0 ? '' : at))}
        ${row('Depth', `<input type="number" step="any" min="0" data-k="cut.${i}.depth" value="${+((d.front - c.depth) / (app.doc.units === 'in' ? 25.4 : 1)).toFixed(4)}"> ${app.doc.units}`)}
        <div class="btns"><button class="danger" data-act="cut-less" data-id="${c.id}">Close it up</button></div>`;
    }).join('') + '<p class="help-text">Depth is measured from the front of the part.</p>');
  }
  return html;
}

function annoPanel(a) {
  const doc = app.doc;
  const special = markPanel(a);
  if (special) return special;
  if (a.type === 'dim') {
    const isAng = a.kind === 'angle';
    const u = isAng ? '°' : doc.units;
    const toU = (mm) => (isAng ? mm : doc.units === 'in' ? mm / 25.4 : mm);
    const val = dimValue(a);
    const t = a.tol || { type: 'none' };
    const prec = [['', 'Default'], ...[0, 1, 2, 3, 4, 5].map((n) => [n, String(n) + ' places'])];
    const tolBody = t.type === 'none' || t.type === 'basic' || t.type === 'ref' ? '' :
      row(t.type === 'sym' ? '±' : 'Plus', `<input type="number" step="any" data-k="tol.plus" value="${+toU(t.plus || 0).toFixed(6)}"> ${u}`) +
      (t.type === 'sym' ? '' : row('Minus', `<input type="number" step="any" data-k="tol.minus" value="${+toU(t.minus || 0).toFixed(6)}"> ${u}`));
    return `<div class="p-title">Dimension</div>
    <p class="help-text">Measured: <b>${isAng ? val.toFixed(3) + '°' : (val / 25.4).toFixed(4) + ' in  /  ' + val.toFixed(3) + ' mm'}</b>. Drag it on the sheet to move it.</p>
    ${sec('Text', `
      ${row('Override', text('dim.text', a.text || '', 'blank = measured value'))}
      <p class="help-text">Type your own text; use &lt;&gt; where the measured value should go, e.g. "&lt;&gt; THRU".</p>
      ${row('Before', text('dim.prefix', a.prefix || '', 'e.g. 2X '))}
      ${row('After', text('dim.suffix', a.suffix || '', 'e.g.  TYP'))}
      ${symbolBar('dim.suffix')}
      ${a.kind === 'linear' ? check('dim.dia', 'Show as diameter (Ø), e.g. a shaft seen from the side', a.dia) : ''}
      ${a.circ && !concentric(a.circ) ? row('Measure', opts('dim.span', [['center', 'Between centers'], ['near', 'Closest edges'], ['far', 'Farthest edges']], a.span)) : ''}
      ${a.kind === 'linear' ? row('Length', `<input type="number" step="any" min="0" data-k="dim.length" value="${+toU(val).toFixed(6)}"> ${u}`) + row('Measured from', opts('dim.from', [['1', 'The end clicked first'], ['2', 'The end clicked second']], a.from || '1')) : ''}
      ${a.kind === 'linear' ? '<p class="help-text">Type a length to move the other end there, e.g. to mark 4 in from an edge. The part is not changed.</p>' : ''}
      ${a.kind === 'linear' && a.orient !== 'n' ? row('Direction', opts('dim.orient', [['h', 'Horizontal'], ['v', 'Vertical'], ['a', 'Aligned to points']], a.orient)) : ''}
      ${a.kind === 'radial' ? row('Type', opts('dim.mode', [['dia', 'Diameter (Ø)'], ['rad', 'Radius (R)']], a.mode)) + (a.mode === 'dia' ? check('dim.through', 'Line through center', a.through) : '') : ''}
      ${row('Decimals', opts('dim.prec', prec, a.prec ?? ''))}
    `)}
    ${sec('Text under dimension', `
      <textarea rows="2" data-k="dim.below" placeholder="e.g. 1/2-13 UNC-2B THRU">${esc(a.below || '')}</textarea>
      ${symbolBar('dim.below')}
      <div class="btns"><button data-act="dim-thread" title="Pick a thread and write the callout under this dimension">Thread callout…</button></div>`)}
    ${sec('Tolerance', `
      ${row('Type', opts('tol.type', [['none', 'None'], ['sym', '± Symmetric'], ['dev', '+/− Deviation'], ['limits', 'Limits (max / min)'], ['basic', 'Basic (boxed)'], ['ref', 'Reference (in parentheses)']], t.type))}
      ${tolBody}`)}
    ${sec('', `<div class="btns"><button class="danger" data-act="delete">Delete</button>${a.group && doc.annos.filter((x) => x.group === a.group).length > 1 ? '<button class="danger" data-act="delete-row" title="Every dimension placed together with this one">Delete the whole row</button>' : ''}</div>`)}`;
  }
  if (a.type === 'note') {
    return `<div class="p-title">Note</div>
    ${sec('Text', `<textarea rows="5" data-k="note.text">${esc(a.text)}</textarea>
      ${symbolBar('note.text')}
      ${row('Height', sizeInput('note.h', a.h || doc.textHeight))}`)}
    ${sec('', `<div class="btns">
      <button data-act="note-thread" title="Add a thread callout to this note">Thread callout…</button>
      <button data-act="note-arrow" title="The arrow follows the cursor; click to place it, Esc to cancel">${a.leader ? 'Move arrow' : 'Add arrow'}</button>
      ${a.leader ? '<button data-act="noleader">Remove arrow</button>' : ''}
      <button class="danger" data-act="delete">Delete</button></div>
      <p class="help-text">Drag the text on the sheet to move it; the arrow stays on its target. Move what the arrow points at and the note comes along.</p>`)}`;
  }
  const names = { cline: 'Center line', cmark: 'Center mark', bcircle: 'Bolt circle', secline: `Section line ${a.letter}`, detcircle: `Detail circle ${a.letter}` };
  const note = a.type === 'secline' || a.type === 'detcircle' ? '<p class="help-text">Deleting this also deletes the view it makes.</p>'
    : a.type === 'bcircle' ? `<p class="help-text">${a.holes.length} holes on Ø${fmtLength(a.r * 2, doc)}. To put the size on the drawing, use Dimension on the dashed circle.</p>` : '';
  return `<div class="p-title">${names[a.type] || 'Item'}</div>${note}
    ${sec('', `<div class="btns"><button class="danger" data-act="delete">Delete</button></div>`)}`;
}

// ------------------------------------------------------------------ edits
/** Move one end of a linear dimension so it measures len (mm). The other end, the one it is measured from, stays. */
function setLength(a, len) {
  if (!(len > 0)) return false;
  const [k0, k1] = a.from === '2' ? ['p2', 'p1'] : ['p1', 'p2'];
  const p = a[k0], q = a[k1], d = [q[0] - p[0], q[1] - p[1]];
  const u = a.orient === 'h' ? [Math.sign(d[0]) || 1, 0] : a.orient === 'v' ? [0, Math.sign(d[1]) || 1]
    : a.orient === 'n' ? V.mul(a.dir, Math.sign(V.dot(d, a.dir)) || 1) : V.len(d) > 1e-9 ? V.norm(d) : [1, 0];
  const along = V.dot(d, u); // only the measured direction changes; the end stays as far to the side as it was
  a[k1] = V.add(q, V.mul(u, len - along));
  a.corners = a.corners?.filter((c) => V.dist(c.p, q) > 1e-6);
  if (!a.corners?.length) delete a.corners;
  delete a.circ; delete a.span; // no longer between two circles
  return true;
}

function setScaleTree(v, s) {
  v.scale = s;
  for (const c of app.doc.views) if (c.parent === v.id && c.kind !== 'detail' && c.page === v.page) setScaleTree(c, s);
}

/** Rotate a view on the paper by +-90 degrees, carrying its annotations along. */
function rotateView(v, sign) {
  const th = sign * Math.PI / 2;
  const f = frame(v.eye, v.up);
  const R = (p) => [p[0] * Math.cos(th) - p[1] * Math.sin(th), p[0] * Math.sin(th) + p[1] * Math.cos(th)];
  v.up = [0, 1, 2].map((i) => Math.sin(th) * f.right[i] + Math.cos(th) * f.up[i]).map((c) => (Math.abs(c) < 1e-12 ? 0 : c));
  v.anchor = R(v.anchor);
  v.cutouts = v.cutouts?.map((c) => ({ ...c, poly: c.poly.map(R) }));
  v.breaks = v.breaks?.map((b) => { // across becomes up and down, and one of the two directions flips
    const flip = (b.axis === 'x') === (sign < 0);
    return { ...b, id: uid('b'), axis: b.axis === 'x' ? 'y' : 'x', a: flip ? -b.b : b.a, b: flip ? -b.a : b.b };
  });
  const touch = (a) => {
    for (const k of ['p', 'p0', 'p1', 'p2', 'at', 'center', 'vertex', 'd1', 'd2', 'dir', 'c', 's']) if (a[k]) a[k] = R(a[k]);
    if (a.holes) a.holes = a.holes.map((h) => ({ ...h, c: R(h.c) }));
    if (a.axis) a.axis = a.axis === 'x' ? 'y' : 'x';
    if (a.circ) for (const k of ['c1', 'c2', 'dir']) a.circ[k] = R(a.circ[k]);
    if (a.orient === 'h') a.orient = 'v'; else if (a.orient === 'v') a.orient = 'h';
  };
  const turned = app.doc.views.filter((c) => c === v || (c.parent === v.id && c.kind === 'detail')); // a detail shows the same geometry
  for (const a of app.doc.annos) {
    if (a.view === v.id) touch(a);
    const on = a.leader && turned.find((c) => c.id === a.leader.view);
    if (!on) continue;
    for (const k of ['p', 't', 'n']) if (a.leader[k]) a.leader[k] = R(a.leader[k]);
    const box = app.hits[a.id]?.boxes[0]; // the text goes around with the part, so arrows don't end up crossing it
    if (!box || a.sit) continue;
    const c = [(box.x0 + box.x1) / 2, (box.y0 + box.y1) / 2], d = V.sub(c, on.pos);
    a.at = V.add(a.at, V.sub(V.add(on.pos, sign > 0 ? [d[1], -d[0]] : [-d[1], d[0]]), c));
  }
  for (const c of app.doc.views) {
    if (c.parent !== v.id) continue;
    if (c.kind === 'detail') { c.detail.c = R(c.detail.c); c.anchor = R(c.anchor); c.up = v.up; for (const a of app.doc.annos) if (a.view === c.id) touch(a); }
    else c.align = null;
  }
  if (v.align) v.align = null;
}

async function onChange(ev) {
  const el = ev.target;
  const k = el.dataset.k;
  if (!k) return;
  const val = el.type === 'checkbox' ? el.checked : el.value;
  const doc = app.doc;
  const [grp, key] = k.split('.');
  const s = app.sel;
  if (['mark', 'col', 'part', 'rev'].includes(grp)) {
    if (markChange(annoById(s?.id), k, el)) commit();
    return;
  }
  if (grp === 'cut') return changeCut(viewById(s.id), +key, k.split('.')[2], val);
  if (grp === 'page') {
    const pg = pageOf(doc);
    document.getElementById('sheet-size').value = pg.sheet = val;
    if (val === 'custom' && !pg.sheetW) { pg.sheetW = 431.8; pg.sheetH = 279.4; }
    commit();
    fit();
    return;
  }
  if (grp === 'doc') doc[key] = key === 'textHeight' ? (+val > 0 ? textSizeIn(val, doc.units) : doc.textHeight) : val;
  else if (grp === 'fmt') doc.fmt[key] = typeof val === 'boolean' ? val : +val;
  else if (grp === 'title') (PAGE_FIELDS.includes(key) ? (pageOf(doc).title ??= {}) : doc.title)[key] = val;
  else if (grp === 'tbon') {
    const tb = structuredClone(tbOf(doc));
    if (val) delete tb.off[key]; else tb.off[key] = true;
    doc.tb = tb;
  }
  else if (grp === 'tb') doc.tb = { ...structuredClone(tbOf(doc)), [key]: key === 'scale' ? val / 100 : key === 'notesText' ? (+val > 0 ? textSizeIn(val, doc.units) : tbOf(doc).notesText) : val };
  else if (grp === 'sheet') {
    const mm = (+val || 0) * (doc.units === 'in' ? 25.4 : 1);
    if (!(mm > 0)) return;
    if (key === 'w') pageOf(doc).sheetW = Math.max(SHEET_MIN.w, mm); else pageOf(doc).sheetH = Math.max(SHEET_MIN.h, mm);
    commit();
    fit();
    return;
  }
  else if (grp === 'view') {
    const v = viewById(s.id);
    if (key === 'page') return moveViewToPage(v, val);
    if (key === 'scale') carryNotes(() => setScaleTree(v, +val));
    else if (key === 'letter') {
      v.letter = val.trim().toUpperCase() || v.letter;
      for (const a of doc.annos) if (a.child === v.id) a.letter = v.letter;
    } else v[key] = val;
  } else if (grp === 'dim') {
    const a = annoById(s.id);
    if (key === 'prec') a.prec = val === '' ? null : +val;
    else if (key === 'length') { if (!setLength(a, (+val || 0) * (doc.units === 'in' ? 25.4 : 1))) return renderPanel(); }
    else a[key] = val;
    if (a.circ && (key === 'span' || key === 'orient')) Object.assign(a, circlePoints(a.circ, a.span, a.orient));
  } else if (grp === 'tol') {
    const a = annoById(s.id);
    a.tol = a.tol || { type: 'none' };
    if (key === 'type') a.tol.type = val;
    else {
      const isAng = a.kind === 'angle';
      a.tol[key] = Math.abs(+val || 0) * (isAng ? 1 : doc.units === 'in' ? 25.4 : 1);
    }
  } else if (grp === 'note') {
    const a = annoById(s.id);
    if (key === 'h') a.h = +val > 0 ? textSizeIn(val, doc.units) : null;
    else if (!val.trim() && a.hole) a.text = ''; // back to what the model says
    else if (!val.trim()) { // an empty note can't be seen or clicked, so it goes away
      doc.annos = doc.annos.filter((x) => x !== a);
      app.sel = null;
    } else a.text = val;
  }
  if (grp === 'doc' && key === 'units') syncUnitsToggle();
  commit();
}

async function changeCut(v, i, what, val) {
  const c = v.cutouts[i], d = depthsNow(v, c.poly);
  let depth;
  if (what === 'to') { if (val === '') return; depth = d.list[+val].depth; }
  else {
    const mm = (+val || 0) * (app.doc.units === 'in' ? 25.4 : 1);
    if (!(mm > 0) || mm >= d.front - d.back) { toast(`Pick a depth inside the part (it is ${fmtLength(d.front - d.back, app.doc)} ${app.doc.units} deep here).`, true); renderPanel(); return; }
    depth = d.front - mm;
  }
  if (await setCutouts(v, v.cutouts.map((o) => (o === c ? { ...c, depth } : o)))) commit(); else renderPanel();
}

export function syncUnitsToggle() {
  document.querySelectorAll('#units-toggle button').forEach((b) => b.classList.toggle('on', b.dataset.units === app.doc.units));
}

async function onClick(ev) {
  const b = ev.target.closest('[data-act]');
  if (!b) return;
  const act = b.dataset.act;
  const s = app.sel;
  if (act === 'delete') return deleteSelection();
  if (act === 'noleader') { annoById(s.id).leader = null; return commit(); }
  if (act === 'delete-row') {
    const g = annoById(s.id).group;
    app.doc.annos = app.doc.annos.filter((a) => a.group !== g);
    app.sel = null;
    return commit();
  }
  if (act === 'versions') return app.showVersions();
  if (act === 'page-delete') return removePage();
  if (act === 'page-up' || act === 'page-down') return movePage(act === 'page-up' ? -1 : 1);
  if (act === 'break-less') { removeBreak(b.dataset.id); return commit(); }
  if (act === 'cut-less') {
    const v = viewById(s.id);
    if (await setCutouts(v, v.cutouts.filter((c) => c.id !== b.dataset.id))) commit();
    return;
  }
  if (act === 'gdt-more') { const { rows } = annoById(s.id); rows.push(JSON.parse(JSON.stringify(rows.at(-1)))); return commit(); }
  if (act === 'gdt-less') { annoById(s.id).rows.splice(+b.dataset.i, 1); return commit(); }
  if (act === 'rev-more') { addRevision(); commit(); panel().querySelector(`[data-k="rev.${app.doc.revs.length - 1}.desc"]`)?.focus(); return; }
  if (act === 'rev-less') {
    const { revs, title } = app.doc, last = +b.dataset.i === revs.length - 1;
    revs.splice(+b.dataset.i, 1);
    if (last && revs.length) title.rev = revs.at(-1).rev;
    return commit();
  }
  if (act === 'rev-tag') return activate('revtag');
  if (act === 'table-home') { delete annoById(s.id).at; return commit(); }
  if (act === 'balloon-all') return activate('balloon', { all: true });
  if (act === 'balloon-one') return activate('balloon');
  if (act === 'show-list') {
    const list = listFor(app.doc, annoById(s.id).model);
    if (!list) return activate('partslist');
    showPage(list.page);
    return select({ type: 'anno', id: list.id });
  }
  if (act === 'part-more') { const a = annoById(s.id); a.extra = [...(a.extra || []), { key: uid('x') }]; return commit(); }
  if (act === 'part-less') {
    const a = annoById(s.id), key = partRows(a.model, app.doc, app.rt)[+b.dataset.i].key;
    a.extra = a.extra.filter((x) => x.key !== key);
    return commit();
  }
  if (act === 'unalign') { viewById(s.id).align = null; return commit(); }
  if (act === 'model-add') return document.querySelector('[data-cmd="open-model"]').click();
  if (act === 'model-view') return activate('view', { modelRef: b.dataset.ref });
  if (act === 'model-update') {
    try { await updateModelFromSource(b.dataset.ref); } catch (e) { busy(false); toast(e.message, true); }
    return;
  }
  if (act === 'model-remove') {
    delete app.doc.models[b.dataset.ref];
    delete app.rt.models[b.dataset.ref];
    return commit();
  }
  if (act === 'label-reset') { delete viewById(s.id).labelOff; return commit(); }
  if (act === 'note-arrow') { b.blur(); return activate('note', { noteId: s.id }); }
  if (act === 'dim-thread' || act === 'note-thread') {
    const a = annoById(s.id);
    const t = await threadDialog(app.doc, a.hole && { qty: a.qty, through: a.hole.through, depth: a.hole.thread?.depth || a.hole.depth });
    if (!t) return;
    if (a.hole) a.text = t;
    else if (act === 'dim-thread') a.below = t;
    else a.text = (a.text ? a.text + '\n' : '') + t;
    return commit();
  }
  if (act === 'rot+' || act === 'rot-') { rotateView(viewById(s.id), act === 'rot+' ? 1 : -1); return commit(); }
  if (act === 'orient') {
    const v = viewById(s.id);
    const m = app.rt.models[v.model];
    const res = await pickView({ modelId: m.id, models: [{ ref: v.model, name: m.name, id: m.id }], modelRef: v.model,
      eye: v.eye, up: v.up, scale: v.scale, hidden: v.hidden, tangent: v.tangent, shaded: v.shaded, title: 'Change view angle', okText: 'Use this angle' });
    if (!res) return;
    busy(true, 'Projecting view…');
    try {
      const data = await locked(() => fetchProjection(v.model, res.eye, res.up, null));
      v.eye = res.eye; v.up = res.up; v.scale = res.scale; v.hidden = res.hidden; v.tangent = res.tangent; v.shaded = res.shaded;
      const [x0, y0, x1, y1] = data.bounds;
      v.anchor = [(x0 + x1) / 2, (y0 + y1) / 2];
      v.align = null;
      v.breaks = [];
      v.cutouts = [];
      app.doc.annos = app.doc.annos.filter((a) => a.view !== v.id || a.type === 'secline' || a.type === 'detcircle');
      for (const c of app.doc.views) if (c.parent === v.id && c.kind === 'proj') { c.align = null; }
      commit();
    } catch (e) { toast(e.message, true); } finally { busy(false); }
  }
  if (act === 'tb-mine' || act === 'tb-standard') {
    const to = act === 'tb-mine' ? app.settings.tb : { ...TB_STANDARD, off: tbOf(app.doc).off };
    app.doc.tb = structuredClone(to);
    return commit();
  }
  if (act === 'tb-keep') {
    app.settings = await api('/api/settings', { tb: tbOf(app.doc) });
    toast('Saved. New drawings start with this layout. In an older drawing, "Use my saved layout here" does the same.');
    renderPanel();
  }
  if (act === 'save-tb-defaults') {
    const keys = ['company', 'drawn_by', 'checked_by', 'finish', 'tol_2', 'tol_3', 'tol_1_mm', 'tol_2_mm', 'tol_ang'];
    const title = { ...(app.settings.title || {}) };
    for (const k of keys) title[k] = app.doc.title[k] || '';
    app.settings = await api('/api/settings', { title });
    toast('Saved. New drawings will start with these title block values.');
  }
}

export function setupPanel() {
  panel().addEventListener('pointerdown', () => { pressing = true; clearTimeout(pressTimer); pressTimer = setTimeout(release, 600); }, true);
  window.addEventListener('pointerup', () => { if (pressing) { clearTimeout(pressTimer); pressTimer = setTimeout(release, 30); } });
  panel().addEventListener('change', onChange);
  panel().addEventListener('click', onClick);
  panel().addEventListener('input', (e) => { // notes update on the sheet as you type; leaving the field records the change
    const live = e.target.dataset.k;
    if (live === 'title.notes') { app.doc.title.notes = e.target.value; renderAll(); }
    if (live === 'tb.scale') {
      app.doc.tb = { ...structuredClone(tbOf(app.doc)), scale: e.target.value / 100 };
      e.target.nextElementSibling.textContent = `${Math.round(titleBlockCells(app.doc).k * 100)}%`;
      renderAll();
    }
    if (live !== 'note.text' || !annoById(app.sel?.id)) return;
    annoById(app.sel.id).text = e.target.value;
    renderAll();
  });
  panel().addEventListener('keydown', (e) => {
    if (e.key === 'Escape') { if (e.target.tagName !== 'BUTTON') { e.target.blur(); e.stopPropagation(); } return; }
    e.stopPropagation();
    if (e.key === 'Enter' && e.target.tagName === 'INPUT') e.target.blur();
  });
  setupSymbols();
  app.onSelect = renderPanel;
  renderPanel();
}

// ------------------------------------------------------------------ settings dialog
export function openSettings() {
  const s = app.settings;
  const t = s.title || {};
  const back = document.createElement('div');
  back.className = 'modal-back';
  const sIn = (s.units || 'in') === 'in', sK = sIn ? 25.4 : 1;
  const inp = (k, v, ph = '') => `<input type="text" data-s="${k}" value="${esc(v ?? '')}" placeholder="${esc(ph)}">`;
  back.innerHTML = `<div class="modal" style="width:560px"><header><span>Settings — your defaults for new drawings</span><button data-x>✕</button></header>
  <div class="body">
    ${sec('You', row('Company', inp('title.company', t.company)) + row('Drawn by', inp('title.drawn_by', t.drawn_by)) + row('Checked by', inp('title.checked_by', t.checked_by)) + row('Finish', inp('title.finish', t.finish)))}
    ${sec('Units and numbers', `
      ${row('Units', `<select data-s="units"><option value="in">Inches</option><option value="mm">Millimetres</option></select>`)}
      ${row('Decimals (in)', `<select data-s="precision_in">${[1, 2, 3, 4].map((n) => `<option value="${n}">.${'0'.repeat(n)}</option>`).join('')}</select>`)}
      ${row('Decimals (mm)', `<select data-s="precision_mm">${[0, 1, 2, 3].map((n) => `<option value="${n}">${n ? '0.' + '0'.repeat(n) : '1'}</option>`).join('')}</select>`)}
      ${row('Leading zero', `<select data-s="leading_zero"><option value="true">0.500</option><option value="false">.500</option></select>`)}
      ${row(`Text height (${sIn ? 'in' : 'mm'})`, `<input type="number" step="any" data-s="text_height" value="${textSizeOut(s.text_height, sIn ? 'in' : 'mm')}">`)}`)}
    ${sec('Sheets and views', `
      ${row('Sheet size', `<select data-s="sheet">${Object.entries(SHEETS).map(([k, v]) => `<option value="${k}">${v.label}</option>`).join('')}<option value="custom">Custom (size below)</option></select>`)}
      ${row(`Custom size (${sIn ? 'in' : 'mm'})`, `<input type="number" step="any" data-s="sheet_w" value="${+((s.sheet_w || 431.8) / sK).toFixed(2)}" style="width:5em"> × <input type="number" step="any" data-s="sheet_h" value="${+((s.sheet_h || 279.4) / sK).toFixed(2)}" style="width:5em">`)}
      ${row('Projection', `<select data-s="projection"><option value="third">Third angle (US)</option><option value="first">First angle (ISO)</option></select>`)}
      ${row('Shading', `<select data-s="shaded_default"><option value="false">Off on new views</option><option value="true">On on new views</option></select>`)}
      ${row('Hidden lines', `<select data-s="hidden_default"><option value="false">Off on new views</option><option value="true">On on new views</option></select>`)}
      ${row('Tangent edges', `<select data-s="tangent_default"><option value="true">On on new views</option><option value="false">Off on new views</option></select>`)}
      ${row('Hole notes', `<select data-s="hole_symbols"><option value="false">Words (C'BORE, DEEP)</option><option value="true">Symbols (⌴ ↧)</option></select>`)}
      ${row('Center marks', `<select data-s="center_marks_default"><option value="true">On on new views</option><option value="false">Off on new views</option></select>`)}`)}
    ${sec('Default tolerances', row('.XX', inp('title.tol_2', t.tol_2)) + row('.XXX', inp('title.tol_3', t.tol_3)) + row('X.X (mm)', inp('title.tol_1_mm', t.tol_1_mm)) + row('X.XX (mm)', inp('title.tol_2_mm', t.tol_2_mm)) + row('Angles', inp('title.tol_ang', t.tol_ang)))}
    <div class="row check"><label><input type="checkbox" data-apply checked> Also apply to the drawing that's open now</label></div>
  </div>
  <footer><button data-x>Cancel</button><button class="primary" data-ok>Save</button></footer></div>`;
  document.getElementById('modal-root').appendChild(back);
  for (const el of back.querySelectorAll('select[data-s]')) el.value = String(s[el.dataset.s]);
  back.addEventListener('keydown', (e) => e.stopPropagation());
  back.addEventListener('click', async (e) => {
    if (e.target.closest('[data-x]')) back.remove();
    if (!e.target.closest('[data-ok]')) return;
    const upd = { title: { ...(s.title || {}) } };
    for (const el of back.querySelectorAll('[data-s]')) {
      const k = el.dataset.s;
      let v = el.value;
      if (v === 'true' || v === 'false') v = v === 'true';
      else if (['precision_in', 'precision_mm'].includes(k)) v = +v;
      else if (k === 'text_height') v = +v > 0 ? textSizeIn(v, sIn ? 'in' : 'mm') : s.text_height;
      else if (k === 'sheet_w' || k === 'sheet_h') v = Math.max(k === 'sheet_w' ? SHEET_MIN.w : SHEET_MIN.h, (+v || 0) * sK);
      if (k.startsWith('title.')) upd.title[k.slice(6)] = v; else upd[k] = v;
    }
    app.settings = await api('/api/settings', upd);
    if (back.querySelector('[data-apply]').checked) {
      const d = app.doc;
      const pg = pageOf(d);
      d.units = upd.units; d.projection = upd.projection; d.textHeight = upd.text_height; pg.sheet = upd.sheet;
      if (upd.sheet === 'custom') { pg.sheetW = upd.sheet_w; pg.sheetH = upd.sheet_h; }
      d.fmt.hole_symbols = upd.hole_symbols;
      d.fmt.precision_in = upd.precision_in; d.fmt.precision_mm = upd.precision_mm; d.fmt.leading_zero = upd.leading_zero;
      for (const [k, v] of Object.entries(upd.title)) if (v) d.title[k] = v;
      document.getElementById('sheet-size').value = pg.sheet;
      syncUnitsToggle();
      commit();
      fit();
    }
    back.remove();
    toast('Settings saved.');
  });
}

// ------------------------------------------------------------------ help
export function openHelp() {
  const back = document.createElement('div');
  back.className = 'modal-back';
  const K = (s) => `<span class="kbd">${s}</span>`;
  back.innerHTML = `<div class="modal" style="width:680px"><header><span>How do I… <span class="help-ver"></span></span><button data-x>✕</button></header>
  <div class="body">
    <table class="help-table">
      <tr><td><b>Start a drawing</b></td><td>Open model (top left) → pick an angle in 3D → click to place it → move the mouse beside it and click to add lined-up views.</td></tr>
      <tr><td><b>Switch inches / mm</b></td><td>The <b>in | mm</b> switch at the top. Every dimension and the title block update at once.</td></tr>
      <tr><td><b>Edit the title block</b></td><td>Click any box in the title block (bottom right). Its field opens in the panel on the right. "Save as my defaults" fills them in automatically next time.</td></tr>
      <tr><td><b>Resize the title block</b></td><td>Click a box in it, then drag a corner or edge. The round handle at the top left makes the whole thing bigger or smaller. Untick a box on the right to take it off. "Use this layout for new drawings" makes it your default.</td></tr>
      <tr><td><b>Notes box</b></td><td>Beside the title block: click it and type on the right. In older drawings, tick "Show the notes box" first.</td></tr>
      <tr><td><b>See inside (section)</b></td><td>Section view → click through the part (near the center it snaps to the exact center line, shown in green) → click a 2nd point for direction → move to the side to look from → click.</td></tr>
      <tr><td><b>Any angle</b></td><td>New view → spin the model or use the step buttons → Place. To change an existing view: select it → "Change angle in 3D…" or ⟲/⟳ 90°.</td></tr>
      <tr><td><b>Shaded view</b></td><td>Select the view → tick Shaded. New lined-up and detail views copy it; section views start without it. Included in PDF and SVG, not DXF.</td></tr>
      <tr><td><b>Hidden / tangent lines</b></td><td>Select the view → tick or untick in the panel. They're only shown when you ask for them.</td></tr>
      <tr><td><b>Dimension</b></td><td>Dimension tool → click a line, circle, arc, or two things → click empty space to place. While placing: ${K('H')} ${K('V')} ${K('A')} direction, ${K('D')} diameter.</td></tr>
      <tr><td><b>A set length</b></td><td>e.g. 4 in from an edge: dimension from that point toward anything in that direction, then type 4 in <b>Length</b> on the right. The other end moves there; the part doesn't change. "Text under dimension" adds a word like POLISH.</td></tr>
      <tr><td><b>Rounded corners</b></td><td>To measure to the sharp corner from before it was rounded, point the Dimension tool at the rounding until a green X appears, then click. Zoom in if the rounding is small. ${K('S')} switches between that corner and the radius.</td></tr>
      <tr><td><b>Shaft diameter from the side</b></td><td>Dimension the two outside lines, then press ${K('D')} (or tick "Show as diameter").</td></tr>
      <tr><td><b>Tolerance</b></td><td>Select the dimension → Tolerance in the panel.</td></tr>
      <tr><td><b>Between two circles</b></td><td>Dimension → click one circle, then the other → click to place. ${K('E')} switches centers / closest edges / farthest edges. Circles that share a center give the wall thickness. You can also click the top, bottom, left or right point of a circle.</td></tr>
      <tr><td><b>Note with an arrow</b></td><td>Note → click where the text goes → type it on the right. "Add arrow" → click what it points at. Move that view or dimension and the note comes along.</td></tr>
      <tr><td><b>Symbols (°, Ø, ±…)</b></td><td>The buttons under a text box type a symbol where your cursor is. "More…" shows the rest.</td></tr>
      <tr><td><b>Hole note</b></td><td>Hole note (H) → click a hole → click where the note goes. Size, depth, counterbore, countersink, modeled thread and how many are filled in. Works on the side wall in a section view too. If you type your own text, &lt;&gt; stands for the automatic part.</td></tr>
      <tr><td><b>Rows of dimensions</b></td><td>Baseline row (all from one edge), Chain row (end to end) or Ordinate row (numbers from a zero edge) → click each thing in turn → click empty space to place them all.</td></tr>
      <tr><td><b>Bolt circle</b></td><td>Bolt circle → click one hole of the ring. Dimension on the dashed circle gives its size, marked B.C.</td></tr>
      <tr><td><b>Shorten a long view</b></td><td>Break view → click where the cut-out piece starts → click where it ends. Dimensions keep the real length. Select the view → "Put it back" to undo.</td></tr>
      <tr><td><b>Cut open a small area</b></td><td>Cutaway → click two corners on a view → pick the depth on the right.</td></tr>
      <tr><td><b>Surface finish, GD&amp;T, datums</b></td><td>Pick the tool → click the edge or hole → click where the symbol goes → set the values on the right.</td></tr>
      <tr><td><b>More sheets</b></td><td>"+ Add sheet" above the drawing. To move a view: select it → "On sheet". Reorder or delete a sheet: click empty sheet → Sheet. PDF holds every sheet; SVG and DXF hold the one on screen.</td></tr>
      <tr><td><b>Parts list and balloons</b></td><td>Parts list → "Put balloons on a view…" → click the view. Every part gets its number. Type over anything in the list.</td></tr>
      <tr><td><b>Revisions</b></td><td>Revisions puts the table in the top right corner. Select it → "Add a revision". "Mark a change on the drawing…" adds the triangle.</td></tr>
      <tr><td><b>Saving</b></td><td>Every change saves by itself about a second after you make it; the bottom right corner says so. A new drawing is kept in the app until you press Save and pick a file for it.</td></tr>
      <tr><td><b>Go back to an earlier version</b></td><td>Undo, or click empty sheet → "Earlier versions…". It opens in its own tab, so nothing is lost either way.</td></tr>
      <tr><td><b>Several drawings</b></td><td>Each open drawing has a tab at the bottom. + starts a new one, × closes it.</td></tr>
      <tr><td><b>Threads you didn't model</b></td><td>Thread note → click the edge or hole → place → pick the thread. Or select a dimension → "Thread callout…" to put it right under the number.</td></tr>
      <tr><td><b>Move a view label</b></td><td>Drag the "SECTION A-A" text. Select the view → "Put label back" to reset.</td></tr>
      <tr><td><b>Print / send</b></td><td>Export → PDF. The folder it went to opens, unless it is open already. "PDF of every open drawing" makes one for each tab in a folder you pick, named like the tab. Drag the tabs at the bottom to change their order. DXF gives lines and text for CAD/CAM.</td></tr>
    </table>
    <h4 style="margin-top:16px">Shortcuts</h4>
    <table class="help-table">
      <tr><td>${K('V')} new view</td><td>${K('P')} projected</td><td>${K('S')} section</td><td>${K('D')} dimension</td></tr>
      <tr><td>${K('C')} center line</td><td>${K('N')} note · ${K('T')} thread</td><td>${K('F')} fit sheet</td><td>${K('Del')} delete selected</td></tr>
      <tr><td>${K('Ctrl+Z')} undo</td><td>${K('Ctrl+Y')} redo</td><td>${K('Ctrl+S')} save now</td><td>${K('Esc')} cancel / select</td></tr>
      <tr><td>${K('Ctrl+N')} new drawing</td><td>${K('H')} hole note</td><td></td><td></td></tr>
      <tr><td colspan="4">Mouse: wheel zooms, drag empty space (or middle button) pans, right-click cancels.</td></tr>
    </table>
  </div><footer><button class="primary" data-x>Got it</button></footer></div>`;
  document.getElementById('modal-root').appendChild(back);
  back.addEventListener('click', (e) => { if (e.target.closest('[data-x]') || e.target === back) back.remove(); });
  api('/api/ping').then((r) => { back.querySelector('.help-ver').textContent = `· Drawing Studio ${r.version === 'dev' ? '(from source)' : r.version}`; }).catch(() => {});
}
