// Right-hand panel for hole notes, symbols, balloons and tables.
// Fields named mark.<path> write straight into the annotation; data-t says how to read them.
import { esc, textSizeOut, textSizeIn, todayStr } from './util.js';
import { app } from './core.js';
import { GDT, FORM_ONLY } from './lettering.js';
import { holeText } from './holes.js';
import { symbolBar } from './symbols.js';
import { partRows, listFor, PART_COLS, itemNumber, finishValue } from './marks.js';

const sec = (title, body) => `<div class="p-sec">${title ? `<h4>${title}</h4>` : ''}${body}</div>`;
const row = (label, ctrl) => `<div class="row"><label>${label}</label>${ctrl}</div>`;
const help = (s) => `<p class="help-text">${s}</p>`;
const btn = (act, label, title = '', cls = '', data = '') => `<button data-act="${act}" ${cls ? `class="${cls}"` : ''} ${data} title="${esc(title)}">${label}</button>`;
const text = (k, v, ph = '', t = '') => `<input type="text" data-k="${k}" data-t="${t}" value="${esc(v ?? '')}" placeholder="${esc(ph)}">`;
const check = (k, label, on) => `<div class="row check"><label><input type="checkbox" data-k="${k}" ${on ? 'checked' : ''}> ${label}</label></div>`;
const pick = (k, list, cur, t = '') => `<select data-k="${k}" data-t="${t}">${list.map(([v, l]) => `<option value="${esc(v)}" ${String(v) === String(cur ?? '') ? 'selected' : ''}>${esc(l)}</option>`).join('')}</select>`;
const length = (k, mm) => { const u = app.doc.units; return `<input type="number" step="any" data-k="${k}" data-t="mm" value="${+(u === 'in' ? mm / 25.4 : mm).toFixed(u === 'in' ? 5 : 4)}"> ${u}`; };
const height = (a, def) => row('Text height', `<input type="number" step="${app.doc.units === 'in' ? 0.005 : 0.1}" data-k="mark.h" data-t="size" value="${textSizeOut(a.h || def, app.doc.units)}"> ${app.doc.units}`);
const places = (k, cur) => row('Decimals', pick(k, [['', 'Default'], ...[0, 1, 2, 3, 4, 5].map((n) => [n, `${n} places`])], cur ?? '', 'int'));

/** Arrow and delete buttons shared by everything that can point at something. */
const arrowButtons = (a, extra = '') => sec('', `<div class="btns">${extra}
  ${btn('note-arrow', a.leader ? 'Move arrow' : 'Add arrow', 'The arrow follows the cursor; click to place it, Esc to cancel')}
  ${a.leader ? btn('noleader', 'Remove arrow') : ''}${btn('delete', 'Delete', '', 'danger')}</div>`);

function holePanel(a) {
  const h = a.hole;
  const small = h.csink?.small;
  return `<div class="p-title">${h.kind === 'shaft' ? 'Thread note' : 'Hole note'}</div>
    ${sec('Read from the model', `<pre class="preview-text">${esc(holeText(a, app.doc))}</pre>
      ${row('How many', `<input type="number" min="1" step="1" data-k="mark.qty" data-t="int" value="${a.qty || 1}">`)}
      ${h.thread && h.kind !== 'shaft' ? check('mark.drill', 'Include the drill size', a.drill) : ''}
      ${small ? check('mark.chamfer', 'Include the small chamfer at the edge', a.chamfer) : ''}
      ${places('mark.prec', a.prec)}
      ${h.thread ? '' : help('No thread is modeled on this one. If it needs threads, use "Thread callout…".')}`)}
    ${sec('Change the text', `<textarea rows="4" data-k="note.text" placeholder="blank = the text above">${esc(a.text || '')}</textarea>
      ${symbolBar('note.text')}
      ${help('Type your own; &lt;&gt; stands for the text above, e.g. "&lt;&gt; REAM".')}
      ${height(a, app.doc.textHeight)}`)}
    ${arrowButtons(a, btn('note-thread', 'Thread callout…', 'Write a thread callout in place of the plain hole size'))}`;
}

function gdtPanel(a) {
  const rows = a.rows.map((r, i) => {
    const k = `mark.rows.${i}`;
    return sec(a.rows.length > 1 ? `Line ${i + 1}` : 'Control', `
      ${row('Type', pick(`${k}.sym`, Object.entries(GDT).map(([n, [s, l]]) => [n, `${l}`]), r.sym))}
      ${row('Tolerance', length(`${k}.tol`, r.tol))}
      ${places(`${k}.prec`, r.prec)}
      ${check(`${k}.dia`, 'Round zone (Ø), for holes and pins', r.dia)}
      ${row('At size', pick(`${k}.mod`, [['', 'Any size (no symbol)'], ['M', 'Ⓜ Most material'], ['L', 'Ⓛ Least material']], r.mod))}
      ${FORM_ONLY.includes(r.sym) ? help('This one describes a surface by itself, so it takes no datums.')
        : row('Datums', `<span class="datum-fields">${[0, 1, 2].map((n) => `<input type="text" maxlength="2" data-k="${k}.refs.${n}" data-t="datum" value="${esc(r.refs?.[n]?.l || '')}">`).join('')}</span>`)}
      ${a.rows.length > 1 ? `<div class="btns">${btn('gdt-less', 'Remove this line', '', 'danger', `data-i="${i}"`)}</div>` : ''}`);
  }).join('');
  return `<div class="p-title">Geometric tolerance</div>${rows}
    ${sec('', `<div class="btns">${a.rows.length < 3 ? btn('gdt-more', 'Add a line under it', 'A second tolerance in the same frame') : ''}</div>${height(a, app.doc.textHeight)}`)}
    ${arrowButtons(a)}`;
}

function finishPanel(a) {
  const u = app.doc.units, mine = { in: 'µin (microinches)', mm: 'µm (micrometres)' };
  const common = u === 'in' ? ['16', '32', '63', '125', '250'] : ['0.4', '0.8', '1.6', '3.2', '6.3'];
  return `<div class="p-title">Surface finish</div>
    ${sec('', `${row('Roughness Ra', `<input type="text" list="ra-list" data-k="mark.ra" data-t="ra" value="${esc(finishValue(a, u))}"><datalist id="ra-list">${common.map((v) => `<option value="${v}">`).join('')}</datalist>`)}
      ${help(`In ${mine[u]}. Smaller is smoother; ${u === 'in' ? '125 is a normal machined finish, 63 is good, 32 is fine' : '3.2 is a normal machined finish, 1.6 is good, 0.8 is fine'}. It converts when you switch units.`)}
      ${row('Made by', pick('mark.how', [['any', 'Any method'], ['machined', 'Machining required'], ['asis', 'No machining allowed']], a.how))}
      ${height(a, app.doc.textHeight)}`)}
    ${arrowButtons(a)}`;
}

function balloonPanel(a) {
  const rows = partRows(a.model, app.doc, app.rt), list = listFor(app.doc, a.model);
  const r = rows?.find((x) => x.key === a.part[list?.by || 'name']);
  return `<div class="p-title">Balloon ${esc(itemNumber(a, app.doc, app.rt))}</div>
    ${sec('', `${help(r ? `<b>${esc(r.part_number)}</b>${r.description ? `<br>${esc(r.description)}` : ''}<br>${r.qty} in this assembly` : 'This part isn\'t in the model any more.')}
      ${help('The number comes from the parts list. Drag the balloon to move it; its arrow stays on the part.')}
      ${height(a, app.doc.textHeight)}
      <div class="btns">${btn('show-list', list ? 'Go to the parts list' : 'Make a parts list')}${btn('delete', 'Delete', '', 'danger')}</div>`)}`;
}

function partsPanel(a) {
  const rows = partRows(a.model, app.doc, app.rt) || [];
  const hide = a.hide || [];
  const cards = rows.map((r, i) => `<div class="model-item"><div class="model-name">${r.item}. ${esc(r.part_number || '(no name)')}</div>
    ${['qty', 'part_number', 'description', 'material'].filter((c) => !hide.includes(c)).map((c) => row({ qty: 'Qty', part_number: 'Part no.', description: 'Description', material: 'Material' }[c], text(`part.${i}.${c}`, r[c]))).join('')}
    ${r.extra ? `<div class="btns">${btn('part-less', 'Remove this line', '', 'danger', `data-i="${i}"`)}</div>` : ''}</div>`).join('');
  return `<div class="p-title">Parts list</div>
    ${sec('', `${row('List', pick('mark.by', [['name', 'Every part'], ['top', 'Subassemblies as one line']], a.by))}
      <div class="btns">${btn('balloon-all', 'Put balloons on a view…', 'Click a view; every part in it gets a balloon', 'primary')}${btn('balloon-one', 'Add one balloon…')}</div>`)}
    ${sec('Lines', `${help('Filled in from the model. Type over anything; clear a box to get the model\'s text back.')}${cards}
      <div class="btns">${btn('part-more', 'Add a line', 'For things that aren\'t modeled, like glue or paint')}</div>`)}
    ${sec('Look', `${row('Title', text('mark.title', a.title ?? 'PARTS LIST'))}
      ${Object.entries(PART_COLS).slice(1).map(([c, l]) => check(`col.${c}`, `Show ${l.toLowerCase()}`, !hide.includes(c))).join('')}
      ${check('mark.down', 'Read from the top down', a.down)}
      ${height(a, Math.min(app.doc.textHeight, 2.5))}
      <div class="btns">${a.at ? btn('table-home', 'Put it back above the title block') : ''}${btn('delete', 'Delete', '', 'danger')}</div>`)}`;
}

function revPanel(a) {
  const rows = app.doc.revs.map((r, i) => `<div class="model-item">
    ${row('Rev', text(`rev.${i}.rev`, r.rev))}${row('What changed', text(`rev.${i}.desc`, r.desc))}${row('Date', text(`rev.${i}.date`, r.date, todayStr()))}${row('By', text(`rev.${i}.by`, r.by))}${symbolBar(`rev.${i}.desc`)}
    <div class="btns">${btn('rev-less', 'Remove', '', 'danger', `data-i="${i}"`)}</div></div>`).join('');
  return `<div class="p-title">Revision table</div>
    ${sec('', `<div class="btns">${btn('rev-more', 'Add a revision', 'Next letter, today\'s date. The title block\'s Rev box changes too.', 'primary')}${btn('rev-tag', 'Mark a change on the drawing…', 'A small triangle with the revision letter')}</div>`)}
    ${sec('Revisions', rows || help('None yet.'))}
    ${sec('', `${height(a, Math.min(app.doc.textHeight, 2.5))}<div class="btns">${a.at ? btn('table-home', 'Put it back in the corner') : ''}${btn('delete', 'Delete table', 'The revisions themselves are kept', 'danger')}</div>`)}`;
}

const letterPanel = (title, label) => (a) => `<div class="p-title">${title}</div>
  ${sec('', `${row(label, text('mark.letter', a.letter, '', 'letter'))}${height(a, app.doc.textHeight)}`)}${arrowButtons(a)}`;

const PANELS = {
  gdt: gdtPanel, finish: finishPanel, balloon: balloonPanel, partslist: partsPanel, revtable: revPanel,
  datum: letterPanel('Datum', 'Letter'), revtag: letterPanel('Revision mark', 'Revision'),
};

/** The panel for an annotation, or null if it isn't one of these. */
export const markPanel = (a) => (a.type === 'note' && a.hole ? holePanel(a) : PANELS[a.type]?.(a) ?? null);

/** Record a changed field. Returns true if it was one of ours. */
export function markChange(a, k, el) {
  const doc = app.doc;
  const [grp, ...path] = k.split('.');
  const raw = el.type === 'checkbox' ? el.checked : el.value;
  const units = doc.units;
  if (grp === 'mark') {
    const key = path.pop();
    const obj = path.reduce((o, p) => (o[p] ??= []), a);
    const t = el.dataset.t;
    let v = raw;
    if (t === 'mm') { if (!(+raw > 0)) return true; v = +raw * (units === 'in' ? 25.4 : 1); }
    else if (t === 'int') v = raw === '' ? null : Math.max(0, Math.round(+raw) || 0);
    else if (t === 'size') v = +raw > 0 ? textSizeIn(raw, units) : null;
    else if (t === 'datum') v = { ...(obj[key] || {}), l: raw.trim().toUpperCase() };
    else if (t === 'letter') { v = raw.trim().toUpperCase(); if (!v) return true; }
    if (key === 'qty') { v = Math.max(1, v || 1); a.qtyTyped = true; }
    if (key === 'ra') { v = raw.trim(); a.ru = units; }
    if (key === 'sym') obj.dia = ['position', 'concentricity'].includes(v) ? obj.dia : false;
    obj[key] = v;
    return true;
  }
  if (grp === 'col') {
    a.hide = (a.hide || []).filter((c) => c !== path[0]);
    if (!raw) a.hide.push(path[0]);
    return true;
  }
  if (grp === 'part') {
    const [i, col] = path, r = partRows(a.model, doc, app.rt)[i];
    if (r.extra) { a.extra[i - (partRows(a.model, doc, app.rt).length - a.extra.length)][col] = raw; return true; }
    const e = { ...(a.edits?.[r.key] || {}) };
    if (raw.trim()) e[col] = raw; else delete e[col];
    a.edits = { ...(a.edits || {}), [r.key]: e };
    return true;
  }
  if (grp === 'rev') {
    const [i, col] = path;
    doc.revs[i][col] = raw;
    if (col === 'rev' && +i === doc.revs.length - 1) doc.title.rev = raw;
    return true;
  }
  return false;
}
