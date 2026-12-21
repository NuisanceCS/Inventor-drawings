// Open drawings as tabs along the bottom. The drawing on screen lives in `app`;
// the others are parked here with their own undo history, zoom and models.
import { app, newDoc, newRt, docName, fit, applyViewBox, renderAll, ensureAllData, updateTitle, toast } from './core.js';
import { activate } from './tools.js';
import { renderPanel, syncUnitsToggle } from './panel.js';
import { esc, pageOf } from './util.js';

const PARKED = ['doc', 'path', 'droppedName', 'dirty', 'draft', 'sig', 'touched', 'trouble', 'rt', 'history', 'hidx', 'vb'];
let seq = 0;

const tabOf = (state) => ({ id: ++seq, ...state });
/** A tab's current state, whether or not it is the one on screen. */
export const stateOf = (t) => (t === app.tab ? app : t);

/** Finish typing in a field so its change lands in the drawing it belongs to. */
export function finishEditing() {
  const el = document.activeElement;
  if (el && el !== document.body && el.closest?.('#props')) el.blur();
}

/** Start-up: the empty drawing already in `app` becomes the first tab. */
export function setupTabs(onClose) {
  app.tabs = [tabOf({})];
  app.tab = app.tabs[0];
  app.onTitle = renderTabs;
  const bar = document.getElementById('tabs');
  const at = (el) => ({
    t: app.tabs.find((x) => x.id === +el?.closest?.('[data-tab]')?.dataset.tab),
    act: el?.closest?.('[data-new]') ? 'new' : el?.closest?.('[data-close]') ? 'close' : 'show',
  });
  const run = ({ t, act }) => { if (act === 'new') newTab(); else if (t && act === 'close') onClose(t); else if (t) switchTo(t); };
  // The bar is redrawn when a field being typed in is recorded, which would swallow a plain click,
  // so presses are followed here: show on press, close and new on release over the same spot.
  let press = null;
  bar.addEventListener('pointerdown', (e) => {
    press = null;
    if (e.button > 1) return;
    const p = at(e.target);
    if (e.button === 1) p.act = p.t ? 'close' : '';
    finishEditing();
    if (p.act === 'show') { run(p); if (e.button === 0) drag = { t: p.t, x: e.clientX, on: false }; } else press = p;
  });
  // Drag a tab along the bar to change the order.
  let drag = null;
  window.addEventListener('pointermove', (e) => {
    if (!drag || !(e.buttons & 1)) { drag = null; return; }
    if (!drag.on && Math.abs(e.clientX - drag.x) < 6) return;
    drag.on = true;
    document.body.classList.add('tab-dragging');
    const list = bar.querySelector('.tab-list'), r = list.getBoundingClientRect();
    if (e.clientX < r.left + 30) list.scrollLeft -= 12; else if (e.clientX > r.right - 30) list.scrollLeft += 12;
    const els = [...list.querySelectorAll('.tab')];
    let to = els.findIndex((el) => { const b = el.getBoundingClientRect(); return e.clientX < b.left + b.width / 2; });
    if (to < 0) to = els.length;
    const from = app.tabs.indexOf(drag.t);
    if (to > from) to--; // the tab itself leaves its old place first
    if (to === from || from < 0) return;
    app.tabs.splice(from, 1);
    app.tabs.splice(to, 0, drag.t);
    renderTabs();
  });
  window.addEventListener('pointerup', () => { drag = null; document.body.classList.remove('tab-dragging'); });
  window.addEventListener('pointerup', (e) => {
    const p = press, q = at(document.elementFromPoint(e.clientX, e.clientY));
    press = null;
    if (p?.act && p.t === q.t && (q.act === p.act || e.button === 1)) run(p);
  });
  bar.addEventListener('click', (e) => { if (e.detail === 0) run(at(e.target)); }); // keyboard
  bar.addEventListener('mousedown', (e) => { if (e.button === 1) e.preventDefault(); }); // no auto-scroll
  bar.addEventListener('wheel', (e) => { bar.querySelector('.tab-list').scrollLeft += e.deltaY; }, { passive: true });
  renderTabs();
}

export function renderTabs() {
  const bar = document.getElementById('tabs');
  const at = bar.querySelector('.tab-list')?.scrollLeft || 0;
  bar.innerHTML = `<div class="tab-list">${app.tabs.map((t) => {
    const s = stateOf(t), name = docName(s);
    return `<div class="tab ${t === app.tab ? 'on' : ''}" data-tab="${t.id}" title="${esc(s.path || name)}${s.trouble ? ' (not saved)' : ''}">
      <button class="tab-name">${s.trouble ? '<span class="tab-dot">●</span>' : ''}${esc(name.replace(/\.sdrw$/i, ''))}</button>
      <button class="tab-x" data-close title="Close this drawing">✕</button></div>`;
  }).join('')}</div><button class="tab-new" data-new title="Start a new drawing (Ctrl+N)">+</button><span id="save-state"></span>`;
  app.renderSaveState?.();
  bar.querySelector('.tab-list').scrollLeft = at;
}

/** True (with a message) while a file is being read, saved or exported, which must finish on its own drawing. */
export function tabsLocked() {
  if (!app.locks) return false;
  toast('One moment: finish what the app is doing in this drawing first.');
  return true;
}

function show(t) {
  for (const k of PARKED) app[k] = t[k];
  for (const k of PARKED) delete t[k];
  app.tab = t;
  app.sel = null;
  app.hover = null;
  app.hits = {};
  const s = document.getElementById('sheet');
  if (app.vb) { app.vb = { ...app.vb, h: (app.vb.w * s.clientHeight) / (s.clientWidth || 1) }; applyViewBox(); } else fit(); // window may have been resized
  document.getElementById('sheet-size').value = pageOf(app.doc).sheet;
  syncUnitsToggle();
  activate('select');
  updateTitle();
  renderAll();
  renderPanel();
  ensureAllData();
  document.querySelector('#tabs .tab.on')?.scrollIntoView({ block: 'nearest', inline: 'nearest' });
}

function park() {
  finishEditing();
  activate('select'); // drops whatever tool was half done
  for (const k of PARKED) app.tab[k] = app[k];
}

export function switchTo(t) {
  if (t === app.tab || tabsLocked()) return;
  park();
  show(t);
}

/** Open a tab with a blank drawing and show it. */
export function newTab() {
  if (tabsLocked()) return false;
  addTab(newDoc(app.settings));
  return true;
}

/** Show a drawing in a tab of its own, or in the current one if that is still untouched. */
export function addTab(doc, extra = {}) {
  const state = { doc, path: null, droppedName: null, dirty: false, rt: newRt(), history: [JSON.stringify(doc)], hidx: 0, vb: null, ...extra };
  finishEditing();
  if (extra.path !== undefined && isUntouched(app)) {
    activate('select');
    Object.assign(app.tab, state);
    show(app.tab);
    return;
  }
  park();
  const t = tabOf(state);
  app.tabs.splice(app.tabs.indexOf(app.tab) + 1, 0, t);
  show(t);
}

const isUntouched = (s) => !s.path && !s.droppedName && !s.dirty && !s.doc.views.length && !Object.keys(s.doc.models).length;

export const tabWithPath = (path) => {
  const norm = (p) => (p || '').replace(/\//g, '\\').toLowerCase();
  return app.tabs.find((t) => norm(stateOf(t).path) === norm(path));
};

export function removeTab(t) {
  const i = app.tabs.indexOf(t);
  if (t === app.tab) {
    activate('select');
    if (app.tabs.length === 1) {
      app.tabs = [];
      const doc = newDoc(app.settings);
      const fresh = tabOf({ doc, path: null, droppedName: null, dirty: false, rt: newRt(), history: [JSON.stringify(doc)], hidx: 0, vb: null });
      app.tabs.push(fresh);
      show(fresh);
      return;
    }
    app.tabs.splice(i, 1);
    show(app.tabs[Math.min(i, app.tabs.length - 1)]);
  } else {
    app.tabs.splice(i, 1);
    renderTabs();
  }
}
