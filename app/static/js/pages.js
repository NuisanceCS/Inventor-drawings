// The sheets of a drawing: the strip over the canvas, adding, removing, reordering, and moving views between them.
import { pageOf, viewsOn, annosOn, uid } from './util.js';
import { app, commit, fit, select, showPage, toast, annoById } from './core.js';
import { remove } from './tools.js';

export function addPage() {
  const { doc } = app, cur = pageOf(doc);
  const p = { id: uid('p'), sheet: cur.sheet, sheetW: cur.sheetW, sheetH: cur.sheetH, title: {} };
  doc.pages.splice(doc.pages.indexOf(cur) + 1, 0, p);
  doc.page = p.id;
  select(null);
  commit();
  fit();
}

export function removePage(id = app.doc.page) {
  const { doc } = app;
  if (doc.pages.length < 2) return;
  const i = doc.pages.findIndex((p) => p.id === id);
  const full = viewsOn(doc, id).length + annosOn(doc, id).length;
  remove(new Set(viewsOn(doc, id).map((v) => v.id)), new Set(annosOn(doc, id).map((a) => a.id)));
  doc.pages.splice(i, 1);
  doc.page = doc.pages[Math.min(i, doc.pages.length - 1)].id;
  select(null);
  commit();
  fit();
  if (full) toast('Sheet deleted with everything on it. Undo (Ctrl+Z) brings it back.');
}

export function movePage(by) {
  const { pages } = app.doc, i = pages.indexOf(pageOf(app.doc)), j = i + by;
  if (j < 0 || j >= pages.length) return;
  [pages[i], pages[j]] = [pages[j], pages[i]];
  commit();
}

/** Put a view on another sheet, with its dimensions and the notes that point at it. */
export function moveViewToPage(v, id) {
  const { doc } = app;
  v.page = id;
  v.align = null; // nothing over there to stay lined up with
  for (const c of doc.views) if (c.parent === v.id) c.align = null;
  for (const a of doc.annos) {
    const at = a.leader && (a.leader.view || annoById(a.leader.anno)?.view);
    if (!a.view && at === v.id) a.page = id;
  }
  doc.page = id;
  app.sel = { type: 'view', id: v.id };
  commit();
  fit();
}

export function setupPages() {
  const bar = document.getElementById('pages');
  app.renderPages = () => {
    const { doc } = app;
    const html = doc.pages.map((p, i) => `<button data-page="${p.id}" class="${p.id === doc.page ? 'on' : ''}" title="Show sheet ${i + 1}">Sheet ${i + 1}</button>`).join('')
      + '<button data-page-new title="Add another sheet to this drawing">+ Add sheet</button>';
    if (bar.innerHTML !== html) bar.innerHTML = html;
  };
  bar.addEventListener('click', (e) => {
    const b = e.target.closest('button');
    if (!b || app.locks) return;
    if (b.dataset.page) showPage(b.dataset.page); else addPage();
  });
  app.renderPages();
}
