// App start-up and wiring: top bar, mouse/keyboard, file commands.
import { SHEETS, sheetSize, api, esc, pageOf, upgradeDoc } from './util.js';
import {
  app, newDoc, setupCanvas, fit, applyViewBox, renderAll, renderOverlay, screenToSheet, commit, undo, redo,
  resetHistory, ensureAllData, toast, busy, updateTitle, select, setModel, newRt, locked, docName,
} from './core.js';
import { activate, deleteSelection } from './tools.js';
import { setupPanel, renderPanel, openSettings, openHelp, syncUnitsToggle } from './panel.js';
import { exportSVG, exportDXF } from './render.js';
import { setupPages } from './pages.js';
import { setupTabs, newTab, addTab, switchTo, removeTab, tabWithPath, tabsLocked, finishEditing, stateOf } from './tabs.js';
import { setupAutosave, saveNow, saveAs, forget, inFile, hasContent, claim } from './autosave.js';

const $ = (s) => document.querySelector(s);
let modelCounter = 0;

// ------------------------------------------------------------------ start
async function init() {
  app.settings = await api('/api/settings');
  app.doc = newDoc(app.settings);
  setupCanvas();
  resetHistory();
  updateTitle();

  const sel = $('#sheet-size');
  sel.innerHTML = Object.entries(SHEETS).map(([k, v]) => `<option value="${k}">${v.label}</option>`).join('') +
    '<option value="custom">Custom size…</option>';
  sel.value = pageOf(app.doc).sheet;
  sel.addEventListener('change', () => {
    const d = pageOf(app.doc);
    if (sel.value === 'custom' && d.sheet !== 'custom') {
      const cur = sheetSize(app.doc);
      d.sheetW = d.sheetW || cur.w; d.sheetH = d.sheetH || cur.h;
      toast('Type the width and height under Sheet on the right.');
    }
    d.sheet = sel.value;
    select(null);
    commit();
    fit();
    document.querySelector('[data-k="sheet.w"]')?.focus();
  });
  document.querySelectorAll('#units-toggle button').forEach((b) => b.addEventListener('click', () => {
    if (app.doc.units === b.dataset.units) return;
    app.doc.units = b.dataset.units;
    syncUnitsToggle();
    commit();
    toast(`Units: ${b.dataset.units === 'in' ? 'inches' : 'millimetres'}. All dimensions updated.`);
  }));
  syncUnitsToggle();

  document.querySelectorAll('[data-cmd]').forEach((b) => b.addEventListener('click', () => {
    if (b.closest('.menu-list')) b.blur(); // so the menu closes once the pointer leaves
    command(b.dataset.cmd);
  }));
  document.querySelectorAll('[data-tool]').forEach((b) => b.addEventListener('click', () => {
    if (!['select', 'view', 'revtable'].includes(b.dataset.tool) && !app.doc.views.length) {
      toast('Place a view first: Open model, then New view.');
      return;
    }
    activate(b.dataset.tool);
  }));
  app.onToolChange = () => {
    document.querySelectorAll('[data-tool]').forEach((b) => b.classList.toggle('on', b.dataset.tool === app.tool?.name));
    renderStartCard();
  };
  app.renderCard = renderStartCard;

  setupPanel();
  setupPages();
  setupTabs((t) => closeTab(t).catch((e) => { busy(false); toast(e.message, true); }));
  setupMouse();
  setupKeys();
  setupDrop();
  activate('select');
  fit();
  renderAll();
  renderStartCard();
  window.addEventListener('resize', () => {
    const s = $('#sheet');
    const k = app.vb.w / (s.clientWidth || 1);
    app.vb.h = s.clientHeight * k;
    applyViewBox();
  });
  setupAutosave({ saveCopy: () => command('save-as'), openVersion: (path, name) => locked(() => loadDrawing({ path, as: name })) });
  await bringBack();
  listenForFiles();
}

/** Drawings that never got a file, and after a refresh the files that were open. */
async function bringBack() {
  const open = JSON.parse(sessionStorage.getItem('open') || '[]');
  const { drafts } = await api('/api/drafts');
  let n = 0;
  for (const draft of drafts) {
    if (!await claim(draft)) continue; // open in another window
    try { await loadDrawing({ draft }); n++; } catch (e) { toast(`A drawing that had no file couldn't be read: ${e.message}`, true); }
  }
  for (const path of open) { try { await openDrawing(path); } catch (e) { toast(e.message, true); } }
  if (n && !open.length) toast(`Brought back ${n === 1 ? 'a drawing that has' : `${n} drawings that have`} no file yet. Press Save to choose where to keep ${n === 1 ? 'it' : 'them'}.`);
}

let cardKey = '';
function renderStartCard() {
  const card = $('#start-card');
  const placing = app.tool?.name === 'view';
  card.classList.toggle('hidden', app.doc.views.length > 0 || placing);
  if (app.doc.views.length || placing) { cardKey = ''; return; }
  const models = Object.keys(app.doc.models).map((ref) => ({ ref, m: app.rt.models[ref] || {}, d: app.doc.models[ref] }));
  const key = JSON.stringify([models.map((x) => [x.ref, x.m.id, x.m.error]), app.settings.recent]);
  if (key === cardKey) return;
  cardKey = key;
  if (models.length) {
    card.innerHTML = `
    <h2>Place a view</h2>
    <p>This drawing has no views yet. Pick a model to place a view of it.</p>
    <div class="recent"><h4>Models in this drawing</h4>${models.map(({ ref, m, d }) => `<button data-place="${ref}" ${m.id ? '' : 'disabled'} title="${esc(d.source || '')}">${esc(m.name || d.name || ref)}${m.error ? `<small>can't load: ${esc(m.error)}</small>` : ''}</button>`).join('')}</div>
    <div class="btns" style="margin-top:14px"><button data-start="open">Add another model…</button><button data-start="drawing">Open a saved drawing…</button></div>`;
    return;
  }
  const recent = (app.settings.recent || []).slice(0, 6);
  card.innerHTML = `
    <h2>Start a drawing</h2>
    <p>Open an Inventor part or assembly. You'll pick the angle in 3D, place it, then add lined-up views, sections and dimensions. Your .ipt files are never changed.</p>
    <div class="btns"><button class="primary" data-start="open">Open model…</button><button data-start="drawing">Open a saved drawing…</button></div>
    ${recent.length ? `<div class="recent"><h4>Recent models</h4>${recent.map((p) => `<button data-recent="${esc(p)}" title="${esc(p)}">${esc(p.split(/[\\/]/).pop())}<small>${esc(p.split(/[\\/]/).slice(-2, -1)[0] || '')}</small></button>`).join('')}</div>` : ''}`;
  $('#start-card').onclick = (e) => {
    const b = e.target.closest('button');
    if (!b) return;
    if (b.dataset.start === 'open') command('open-model');
    if (b.dataset.start === 'drawing') command('open-drawing');
    if (b.dataset.recent) command('recent', b.dataset.recent);
    if (b.dataset.place) activate('view', { modelRef: b.dataset.place });
  };
}

// ------------------------------------------------------------------ commands
async function command(cmd, arg) {
  if (['recent', 'open-model', 'open-drawing', 'save', 'save-as', 'export-pdf', 'export-all-pdf', 'export-svg', 'export-dxf'].includes(cmd)) {
    if (app.locks) return; // one file dialog at a time
    finishEditing();
    return locked(() => runCommand(cmd, arg));
  }
  return runCommand(cmd, arg);
}

async function runCommand(cmd, arg) {
  try {
    if (cmd === 'recent') await openModel(arg);
    if (cmd === 'open-model') {
      const { path } = await api('/api/browse', { kind: 'model' });
      if (path) await openModel(path);
    } else if (cmd === 'open-drawing') await openDrawing();
    else if (cmd === 'save') await save();
    else if (cmd === 'save-as') await save(true);
    else if (cmd === 'export-pdf') await exportFile('pdf');
    else if (cmd === 'export-all-pdf') await exportAllPdf();
    else if (cmd === 'export-svg') await exportFile('svg');
    else if (cmd === 'export-dxf') await exportFile('dxf');
    else if (cmd === 'undo') undo();
    else if (cmd === 'redo') redo();
    else if (cmd === 'fit') fit();
    else if (cmd === 'settings') openSettings();
    else if (cmd === 'help') openHelp();
  } catch (e) {
    busy(false);
    toast(e.message, true);
  }
}

async function openModel(path) {
  busy(true, 'Reading the model through Inventor…');
  let res;
  try { res = await api('/api/open', { path }); } finally { busy(false); }
  let ref = Object.keys(app.doc.models).find((r) => (app.doc.models[r].source || '').toLowerCase() === res.source.toLowerCase());
  if (!ref) {
    ref = `m${++modelCounter}`;
    while (app.doc.models[ref]) ref = `m${++modelCounter}`;
  }
  setModel(ref, res); // every model opened is kept with the drawing, views or not
  const t = app.doc.title, p = res.props || {};
  if (!app.doc.views.length) {
    if (p.part_number) t.part_number = p.part_number;
    if (p.description || p.title) t.title = p.description || p.title;
    if (p.material && p.material !== 'Generic') t.material = p.material;
    if (p.revision) t.rev = p.revision;
    if (!t.drawn_by && p.designer) t.drawn_by = p.designer;
    if (p.length_units === 11272) app.doc.units = 'in';
    else if (p.length_units === 11269 || p.length_units === 11268) app.doc.units = 'mm';
    syncUnitsToggle();
  }
  commit();
  api('/api/settings').then((s) => { app.settings = s; renderStartCard(); });
  activate('view', { modelRef: ref });
}

/** Close a drawing. Only asks if it has no file yet or its file can't be written. */
async function closeTab(t) {
  if (tabsLocked()) return;
  finishEditing();
  const s = () => stateOf(t);
  if (inFile(s()) && s().dirty) await locked(() => saveNow(t));
  if (inFile(s()) ? s().dirty : (s().draft || s().dirty) && hasContent(s())) {
    switchTo(t); // show what the question is about
    const answer = await askSave(docName(app), inFile(app) ? 'has changes that couldn\'t be saved to its file.' : 'isn\'t in a file yet.');
    if (answer === 'cancel') return;
    if (answer === 'save') {
      await locked(() => save(inFile(app)));
      if (app.dirty || !inFile(app)) return; // the save dialog was cancelled
    }
  }
  await forget(t);
  removeTab(t);
}

function askSave(name, why) {
  return new Promise((resolve) => {
    const back = document.createElement('div');
    back.className = 'modal-back';
    back.innerHTML = `<div class="modal" style="width:420px"><header><span>Keep this drawing?</span></header>
      <div class="body"><p style="margin:0;line-height:1.5">${esc(name)} ${why}</p></div>
      <footer><button data-a="cancel">Cancel</button><button class="danger" data-a="discard">Throw away</button><button class="primary" data-a="save">Save to a file…</button></footer></div>`;
    document.getElementById('modal-root').appendChild(back);
    const done = (a) => { back.remove(); resolve(a); };
    back.addEventListener('click', (e) => { const a = e.target.closest('[data-a]')?.dataset.a; if (a) done(a); });
    back.addEventListener('keydown', (e) => { e.stopPropagation(); if (e.key === 'Escape') done('cancel'); });
    back.querySelector('[data-a=save]').focus();
  });
}

/** Files double-clicked in Windows while the app is open arrive here and open as tabs. */
function listenForFiles() {
  let queue = Promise.resolve();
  new EventSource('/api/events').addEventListener('open-file', (e) => {
    const { id, path } = JSON.parse(e.data);
    fetch('/api/handoff_taken', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ id }) });
    queue = queue.then(async () => {
      // wait for an open dialog or a save to finish rather than refusing the file
      while (app.locks || document.querySelector('.modal-back')) await new Promise((r) => setTimeout(r, 300));
      await openDrawing(path);
    }).catch((err) => { busy(false); toast(`Couldn't open ${path}: ${err.message}`, true); });
  });
}

/** Open a drawing in a tab: from a path, a File dropped on the window, or (neither given) the file dialog. */
async function openDrawing(givenPath = null, file = null) {
  const path = file ? null : givenPath || (await api('/api/browse', { kind: 'drawing_open' })).path;
  if (!path && !file) return;
  const already = path && tabWithPath(path);
  if (already) {
    if (already !== app.tab) { const n = app.locks; app.locks = 0; switchTo(already); app.locks = n; }
    toast(`${docName(app)} is already open.`);
    return;
  }
  await locked(() => loadDrawing({ path, file }));
}

/** path, or a dropped file, or a draft the app kept. as = open an earlier version as a new drawing by that name. */
async function loadDrawing({ path = null, file = null, draft = null, as = null }) {
  busy(true, 'Opening drawing…');
  try {
    const res = file
      ? await api('/api/load_dropped', { name: file.name, data: await fileBase64(file) })
      : draft ? await api('/api/load_draft', { draft }) : await api('/api/load_drawing', { path });
    if (res.path) { // a dropped file that was found on this computer
      path = res.path;
      const open = tabWithPath(path);
      if (open) { if (open !== app.tab) switchTo(open); toast(`${docName(app)} is already open.`); return; }
    }
    const name = (res.path ? null : file?.name) || as || res.data.draftName || null;
    delete res.data.draftName;
    const doc = { ...newDoc(app.settings), ...res.data };
    if (!res.data.tb) delete doc.tb; // keeps the boxes it was made with
    if (!res.data.pages) { delete doc.pages; delete doc.page; }
    upgradeDoc(doc);
    if (doc.textHeight === 3.2 && doc.units === 'in') doc.textHeight = 3.175; // the old metric default, as an even 1/8 in
    const rt = newRt();
    // droppedName: browsers hide where a dropped file came from
    addTab(doc, { path: as ? null : path, droppedName: name, draft, sig: as ? null : res.sig, rt });
    if (res.models) {
      // New format: every model comes from the copy saved inside the drawing.
      for (const [ref, r] of Object.entries(res.models)) {
        app.rt.models[ref] = r.model_id
          ? { id: r.model_id, props: r.props, name: r.name, source: r.source, state: r.state }
          : { error: r.error, name: r.name, source: r.source, state: r.state };
        if (r.error) toast(`${r.name}: ${r.error}`, true);
      }
      const changed = Object.values(res.models).filter((r) => r.state === 'changed').map((r) => r.name);
      if (changed.length) toast(`${changed.join(', ')} changed in Inventor since this drawing was saved. The drawing shows the saved copy; to use the new shape click empty sheet → Models → "Update from part".`);
    } else {
      // Older drawing without saved copies: read the original files.
      const jobs = Object.entries(app.doc.models).map(async ([ref, m]) => {
        try {
          setModel(ref, await api('/api/open', { path: m.source }));
        } catch (e) {
          app.rt.models[ref] = { error: e.message, name: m.source, source: m.source };
          toast(`Couldn't open ${m.source}: ${e.message}`, true);
        }
      });
      await Promise.all(jobs);
    }
  } finally { busy(false); }
  resetHistory();
  app.dirty = false;
  updateTitle();
  renderAll();
  renderPanel();
  if (as) commit(); // an earlier version is a new drawing, kept from the start
  await ensureAllData();
}

function fileBase64(file) {
  return new Promise((resolve, reject) => {
    const r = new FileReader();
    r.onload = () => resolve(String(r.result).split(',')[1] || '');
    r.onerror = () => reject(new Error(`Couldn't read ${file.name}.`));
    r.readAsDataURL(file);
  });
}

/** Drop a saved drawing anywhere on the window to open it. */
function setupDrop() {
  const hint = document.createElement('div');
  hint.id = 'drop-hint';
  hint.className = 'hidden';
  hint.innerHTML = '<div>Drop saved drawings (.sdrw) to open them</div>';
  document.body.appendChild(hint);
  const hasFiles = (e) => [...(e.dataTransfer?.types || [])].includes('Files');
  window.addEventListener('dragover', (e) => {
    if (!hasFiles(e)) return;
    e.preventDefault(); // without this the browser would leave the app and show the file
    e.dataTransfer.dropEffect = 'copy';
    hint.classList.remove('hidden');
  });
  window.addEventListener('dragleave', (e) => { if (!e.relatedTarget) hint.classList.add('hidden'); });
  window.addEventListener('drop', async (e) => {
    if (!hasFiles(e)) return;
    e.preventDefault();
    hint.classList.add('hidden');
    const files = [...e.dataTransfer.files];
    if (document.querySelector('.modal-back')) { toast('Close the box that is open in the app first, then drop the file again.'); return; }
    if (tabsLocked()) return;
    for (const f of files) {
      if (/\.(ipt|iam|stp|step)$/i.test(f.name)) { toast(`${f.name} is a model, not a saved drawing. Use "Open model" for it.`, true); continue; }
      if (!/\.(sdrw|json)$/i.test(f.name)) { toast(`${f.name} isn't a Drawing Studio file (.sdrw).`, true); continue; }
      try { await openDrawing(null, f); } catch (err) { toast(err.message, true); }
    }
  });
}

function baseName() {
  const t = app.doc.title;
  return (t.part_number || 'drawing').replace(/[\\/:*?"<>|]/g, '_');
}

/** Into its own file without asking. Only a drawing without a file, or Save as, asks where. */
async function save(askWhere = false) {
  let path = app.path;
  if (!askWhere && inFile(app)) {
    const r = await saveNow(app.tab, true);
    updateTitle();
    document.querySelectorAll('.toast.saved').forEach((t) => t.remove()); // pressing it again and again shows one message
    if (r) toast(`Saved ${docName(app)}.`).classList.add('saved'); else toast(app.trouble.text, true);
    return;
  }
  // Older .drawing.json files are saved in the new format (with the models inside) under a new name.
  const old = path ? path.split(/[\\/]/).pop() : app.droppedName;
  const name = old ? old.replace(/(\.drawing)?\.(json|sdrw)$/i, '') + '.sdrw' : `${baseName()}.sdrw`;
  // a drawing that was dropped on the window, or kept by the app: start where a file of that name is
  const initial = !app.path && old ? (await api('/api/find_drawing', { name }).catch(() => ({}))).folder : null;
  path = (await api('/api/browse', { kind: 'drawing_save', name, initial })).path;
  if (!path) return;
  const other = tabWithPath(path);
  if (other && other !== app.tab) { toast('That file is open in another tab. Pick another name, or close that tab first.', true); return; }
  busy(true, 'Saving…');
  let r;
  try { r = await saveAs(app.tab, path); } finally { busy(false); }
  updateTitle();
  const n = r.embedded;
  let msg = `Saved ${path.split(/[\\/]/).pop()} (${Math.max(1, Math.round(r.bytes / 1024))} KB, ${n} model${n === 1 ? '' : 's'} inside, checked OK).`;
  if (r.missing.length) msg += ` No copy could be saved for: ${r.missing.join(', ')}.`;
  toast(msg, r.missing.length > 0);
  renderAll();
}

async function exportFile(kind) {
  if (!app.doc.views.length) { toast('Nothing to export yet.'); return; }
  // a PDF holds every sheet; SVG and DXF can only hold one, so they get the one on screen
  const { doc, rt } = app, n = doc.pages.indexOf(pageOf(doc)) + 1, many = doc.pages.length > 1;
  const { path } = await api('/api/browse', { kind, name: `${baseName()}${many && kind !== 'pdf' ? ` sheet ${n}` : ''}.${kind}` });
  if (!path) return;
  await ensureAllData(); // every view and its shading must be ready
  busy(true, `Exporting ${kind.toUpperCase()}…`);
  try {
    if (kind === 'pdf') await api('/api/export_pdf', { path, pages: pdfPages(doc, rt), show: true });
    else if (kind === 'svg') await api('/api/export_text', { path, text: exportSVG(doc, rt) });
    else await api('/api/export_text', { path, text: exportDXF(doc, rt) });
  } finally { busy(false); }
  toast(`Exported ${path.split(/[\\/]/).pop()}${many ? (kind === 'pdf' ? ` (${doc.pages.length} sheets)` : ` (sheet ${n} only; PDF holds all of them)`) : ''}`);
}

/** One PDF per open drawing, named like its tab, all in one folder. */
async function exportAllPdf() {
  finishEditing();
  const todo = app.tabs.filter((t) => stateOf(t).doc.views.length);
  if (!todo.length) { toast('Nothing to export yet.'); return; }
  const { path: dir } = await api('/api/browse', { kind: 'pdf_folder' });
  if (!dir) return;
  const back = app.tab, done = [], failed = [], used = new Set();
  const go = (t) => { if (t !== app.tab) { const n = app.locks; app.locks = 0; switchTo(t); app.locks = n; } };
  try {
    for (const [i, t] of todo.entries()) {
      go(t);
      let name = docName(app).replace(/(\.drawing)?\.(json|sdrw)$/i, '').replace(/[\\/:*?"<>|]/g, '_');
      for (let n = 2; used.has(name.toLowerCase()); n++) name = `${name.replace(/ \(\d+\)$/, '')} (${n})`;
      used.add(name.toLowerCase());
      busy(true, `Exporting ${i + 1} of ${todo.length}: ${name}`);
      try {
        await ensureAllData(); // every view and its shading must be ready
        await api('/api/export_pdf', { path: `${dir.replace(/[\\/]+$/, '')}/${name}.pdf`, pages: pdfPages(app.doc, app.rt), show: i === todo.length - 1 });
        done.push(name);
      } catch (e) { failed.push(`${name}: ${e.message}`); } finally { busy(false); }
    }
  } finally { go(back); }
  const skipped = app.tabs.length - todo.length;
  toast(`Exported ${done.length} PDF${done.length === 1 ? '' : 's'} to ${dir.split(/[\\/]/).pop()}.${skipped ? ` ${skipped} empty drawing${skipped === 1 ? ' was' : 's were'} skipped.` : ''}${failed.length ? ` Not exported: ${failed.join(' ')}` : ''}`, failed.length > 0);
}

const pdfPages = (doc, rt) => doc.pages.map((p) => {
  const d = { ...doc, page: p.id }, sh = sheetSize(d);
  return { svg: exportSVG(d, rt), width: sh.w, height: sh.h };
});

// ------------------------------------------------------------------ mouse
function setupMouse() {
  const s = $('#sheet');
  let pan = null;
  let spaceDown = false;
  window.addEventListener('keydown', (e) => { if (e.code === 'Space' && e.target === document.body) { spaceDown = true; e.preventDefault(); } });
  window.addEventListener('keyup', (e) => { if (e.code === 'Space') spaceDown = false; });

  s.addEventListener('mousedown', async (ev) => {
    finishEditing(); // record what was being typed before the click changes the selection
    const P = screenToSheet(ev);
    if (ev.button === 2) return;
    if (ev.button === 1 || spaceDown) { startPan(ev); ev.preventDefault(); return; }
    if (ev.button !== 0 || !app.tool) return;
    const handled = await app.tool.down?.(ev, P);
    if (!handled && app.tool.name === 'select') startPan(ev);
  });
  function startPan(ev) {
    pan = { x: ev.clientX, y: ev.clientY, vb: { ...app.vb } };
    s.classList.add('panning');
  }
  window.addEventListener('mousemove', (ev) => {
    if (pan) {
      const k = app.vb.w / s.clientWidth;
      app.vb.x = pan.vb.x - (ev.clientX - pan.x) * k;
      app.vb.y = pan.vb.y - (ev.clientY - pan.y) * k;
      applyViewBox();
      return;
    }
    if (ev.target.closest && !ev.target.closest('#sheet') && !app.tool?.dragging) {
      // still forward moves during drags
    }
    const P = screenToSheet(ev);
    const u = app.doc.units === 'in';
    $('#coords').textContent = `x ${(u ? P[0] / 25.4 : P[0]).toFixed(u ? 2 : 1)}  y ${(u ? P[1] / 25.4 : P[1]).toFixed(u ? 2 : 1)} ${app.doc.units} (sheet)`;
    app.tool?.move?.(ev, P);
  });
  window.addEventListener('mouseup', (ev) => {
    if (pan) { pan = null; s.classList.remove('panning'); return; }
    app.tool?.up?.(ev, screenToSheet(ev));
  });
  s.addEventListener('dblclick', (ev) => app.tool?.dbl?.(ev, screenToSheet(ev)));
  s.addEventListener('contextmenu', (ev) => {
    ev.preventDefault();
    if (app.tool?.escape?.()) return;
    if (app.tool?.name !== 'select') activate('select');
  });
  s.addEventListener('wheel', (ev) => {
    ev.preventDefault();
    const P = screenToSheet(ev);
    const f = ev.deltaY > 0 ? 1.15 : 1 / 1.15;
    const w = Math.min(Math.max(app.vb.w * f, 20), 5000);
    const k = w / app.vb.w;
    app.vb = { x: P[0] - (P[0] - app.vb.x) * k, y: P[1] - (P[1] - app.vb.y) * k, w, h: app.vb.h * k };
    applyViewBox();
    renderOverlay();
  }, { passive: false });
}

// ------------------------------------------------------------------ keyboard
/** Saving while typing in the panel: the field is recorded, which redraws it, and then typing goes on where it was. */
async function keepingFocus(fn) {
  const el = document.activeElement, k = el?.closest?.('#props') && el.dataset.k, { selectionStart: a, selectionEnd: b } = el || {};
  await fn();
  if (!k || document.activeElement !== document.body) return;
  const now = document.querySelector(`#props [data-k="${CSS.escape(k)}"]`);
  now?.focus();
  if (a != null) try { now?.setSelectionRange(a, b); } catch { /* number fields have no caret position */ }
}

function setupKeys() {
  // First in line (capture), so Edge never gets these, even while typing in a field or a dialog.
  window.addEventListener('keydown', (e) => {
    const k = e.key.toLowerCase();
    if (!e.ctrlKey || e.altKey || !(k === 's' || (k === 'n' && !e.shiftKey))) return;
    e.preventDefault();
    e.stopPropagation();
    if (e.repeat || document.querySelector('.modal-back')) return;
    if (k === 'n') newTab(); else keepingFocus(() => command(e.shiftKey ? 'save-as' : 'save'));
  }, true);
  window.addEventListener('keydown', (e) => {
    if (e.target.closest && e.target.closest('input, textarea, select, .modal')) return;
    const k = e.key.toLowerCase();
    if (e.ctrlKey && k === 'z') { e.preventDefault(); undo(); return; }
    if (e.ctrlKey && (k === 'y' || (e.shiftKey && k === 'z'))) { e.preventDefault(); redo(); return; }
    if (e.ctrlKey) return;
    if (app.tool?.key?.(e)) { e.preventDefault(); return; }
    if (k === 'escape') {
      if (app.tool?.escape?.()) return;
      if (app.tool?.name !== 'select') activate('select'); else select(null);
      return;
    }
    if (k === 'delete' || k === 'backspace') { deleteSelection(); return; }
    const hasViews = app.doc.views.length > 0;
    if (k === 'f') fit();
    else if (k === 'v') activate('view');
    else if (hasViews && k === 'p') activate('projected');
    else if (hasViews && k === 's') activate('section');
    else if (hasViews && k === 'd') activate('dim');
    else if (hasViews && k === 'h') activate('hole');
    else if (hasViews && k === 'c') activate('cline');
    else if (hasViews && k === 'n') activate('note');
    else if (hasViews && k === 't') activate('thread');
  });
}

// handy for testing from the browser console
window.drawingStudio = { app, openModel, openDrawing, activate, commit, fit, switchTo, pdfPages, exportDXF };

/** The launcher passes the files to open as ?open=...&open=..., the last one is the one to show: a double-clicked .sdrw, or all from last time. */
async function openFromUrl() {
  const paths = new URLSearchParams(location.search).getAll('open');
  if (!paths.length) return;
  history.replaceState(null, '', '/');
  const shown = paths.at(-1), order = paths.filter((p, i) => paths.indexOf(p) === i);
  for (const path of order) {
    try { await openDrawing(path); } catch (e) { busy(false); toast(`Couldn't open ${path}: ${e.message}`, true); }
  }
  const t = tabWithPath(shown);
  if (t && t !== app.tab) switchTo(t);
}

init().then(openFromUrl).catch((e) => { console.error(e); toast('Start-up failed: ' + e.message, true); });
