// Every change is written by itself, a moment after it is made: into the drawing's file, or, while it has
// none, into a copy the app keeps and opens again next time. Nothing here needs the Save button.
import { app, docName, toast, updateTitle } from './core.js';
import { api, esc } from './util.js';
import { stateOf, finishEditing } from './tabs.js';

const WINDOW = crypto.randomUUID();
const PAUSE = 700; // ms after a change, so a burst of changes is one save
const held = new Set();
let listed = JSON.stringify({ files: [], shown: null }); // an empty window doesn't replace the last list
let actions = {}, timer = 0, pause = PAUSE, chain = Promise.resolve(), engineUp = true;

/** Older .drawing.json files aren't written to; those get a new file on Save. */
export const inFile = (s) => /\.sdrw$/i.test(s.path || '');
export const hasContent = (s) => s.doc.views.length > 0 || s.doc.annos.length > 0;

const latest = (s) => s.history[s.hidx];
const nameOf = (s) => docName(s).replace(/(\.drawing)?\.(json|sdrw)$/i, '');
const body = (s) => ({
  window: WINDOW,
  data: JSON.parse(latest(s)),
  model_ids: Object.fromEntries(Object.entries(s.rt.models).filter(([, m]) => m.id).map(([ref, m]) => [ref, m.id])),
});
const asDraft = (s, name = nameOf(s)) => { const b = body(s); return { ...b, draft: s.draft, data: { ...b.data, draftName: name } }; };
const asFile = (s) => ({ ...body(s), path: s.path, auto: true, fresh: !s.touched, sig: s.sig, draft: s.draft });

/** One thing at a time, so saves land in the order they were made. */
const inTurn = (fn) => { const p = chain.then(fn); chain = p.catch(() => {}); return p; };

function schedule(ms = pause) {
  if (!timer) timer = setTimeout(async () => { timer = 0; for (const t of [...app.tabs]) if (stateOf(t).dirty) await saveNow(t); }, ms);
}

/** Write a drawing now if it changed (or anyway, with always). Returns the report, or null if it couldn't be. */
export const saveNow = (t, always = false) => inTurn(() => write(t, always));

async function write(t, always) {
  const s = stateOf(t);
  if (!s.doc || (!s.dirty && !always)) return { ok: true };
  if (!inFile(s)) return keep(t);
  const was = latest(s), began = performance.now();
  let r, text;
  try { r = await api('/api/save_drawing', asFile(s)); } catch (e) { text = e.message; }
  if (r?.ok) {
    pause = Math.max(PAUSE, (performance.now() - began) * 3); // big models take longer, so save less often
    written(t, was, { sig: r.sig, touched: true, draft: null });
    if (r.missing.length) toast(`No copy of ${r.missing.join(', ')} could be saved in this drawing.`, true);
    return r;
  }
  const conflict = !!r?.conflict;
  if (conflict) text = `${docName(s)} was changed somewhere else, for example on another computer.`;
  let safe = true; // whatever is wrong with the file, the changes themselves are kept
  try { await saveDraft(t, `${nameOf(s)} (your version)`); } catch { safe = false; }
  stateOf(t).trouble = { text: `${text} ${safe ? 'Your changes are kept safe in the app.' : 'Keep this window open.'}`, conflict, safe };
  updateTitle();
  if (!conflict) schedule(5000);
  return null;
}

/** A drawing without a file. */
async function keep(t) {
  const s = stateOf(t), was = latest(s);
  try {
    if (hasContent(s)) await saveDraft(t, nameOf(s)); else await forget(t);
    written(t, was, {});
    return { ok: true };
  } catch (e) {
    s.trouble = { text: `${e.message} Keep this window open.`, safe: false };
    updateTitle();
    schedule(5000);
    return null;
  }
}

async function saveDraft(t, name) {
  const s = stateOf(t);
  if (!s.draft) { s.draft = crypto.randomUUID().replace(/-/g, ''); claim(s.draft); }
  await api('/api/save_draft', asDraft(s, name));
}

function written(t, was, now) {
  const s = stateOf(t);
  if (!s.doc) return;
  Object.assign(s, now, { trouble: null });
  s.dirty = latest(s) !== was;
  if (s.dirty) schedule();
  updateTitle();
}

/** Put a drawing in a file the user picked, and go on saving there. */
export const saveAs = (t, path) => inTurn(async () => {
  const s = stateOf(t), was = latest(s);
  const r = await api('/api/save_drawing', { ...asFile(s), path, auto: false, sig: null });
  written(t, was, { path, droppedName: null, sig: r.sig, touched: true, draft: null });
  return r;
});

/** Drop the app's own copy of a drawing that is being closed. */
export async function forget(t) {
  const s = stateOf(t);
  if (s.draft) await api('/api/drop_draft', { draft: s.draft });
  s.draft = null;
}

/** Reserve a kept drawing for this window. The reservation ends with the window. */
export function claim(draft) {
  if (held.has(draft)) return Promise.resolve(true);
  return new Promise((done) => {
    navigator.locks.request(`draft:${draft}`, { signal: AbortSignal.timeout(1500) }, () => {
      held.add(draft);
      done(true);
      return new Promise(() => {});
    }).catch(() => done(false));
  });
}

// ------------------------------------------------------------------ what the user sees
function show() {
  const el = document.getElementById('save-state');
  if (!el) return;
  el.className = app.trouble || !engineUp ? 'bad' : '';
  el.textContent = !engineUp ? 'Reconnecting…' : app.trouble ? 'Not saved' : app.dirty ? 'Saving…'
    : inFile(app) ? 'All changes saved' : app.draft ? 'Kept in the app. Save puts it in a file' : '';
  const bar = document.getElementById('trouble');
  bar.classList.toggle('hidden', engineUp && !app.trouble);
  const html = !engineUp ? '<span>The drawing engine stopped and is starting again. Keep this window open: your drawing is safe in it and saves as soon as the engine is back.</span>'
    : !app.trouble ? ''
      : `<span>${esc(app.trouble.text)}</span>${app.trouble.conflict ? '<button data-fix="over">Use my version</button>' : '<button data-fix="again">Try again</button>'}<button data-fix="copy">Save as a new file…</button>`;
  if (bar.innerHTML !== html) bar.innerHTML = html;
}

async function showVersions() {
  const { versions } = await api('/api/versions', { path: app.path });
  const back = document.createElement('div');
  back.className = 'modal-back';
  const when = (v) => new Date(v.time * 1000).toLocaleString([], { dateStyle: 'medium', timeStyle: 'short' });
  back.innerHTML = `<div class="modal" style="width:420px"><header><span>Earlier versions</span><button data-x>✕</button></header>
    <div class="body"><p class="help-text">${versions.length ? 'Pick one to open it in a tab of its own. The drawing you have now stays as it is.' : 'There are none yet. They are kept as you work.'}</p>
    <div class="version-list">${versions.map((v, i) => `<button data-v="${i}">${esc(when(v))}</button>`).join('')}</div></div></div>`;
  document.getElementById('modal-root').appendChild(back);
  back.addEventListener('click', (e) => {
    const v = versions[e.target.closest('[data-v]')?.dataset.v];
    if (!v && e.target !== back && !e.target.closest('[data-x]')) return;
    back.remove();
    if (v) actions.openVersion(v.path, `${nameOf(app)} (${when(v).replace(/[\\/:*?"<>|]/g, '.')})`).catch((x) => toast(x.message, true));
  });
}

/** The window is closing: send what isn't written yet. Browsers allow 64 KB for that; only ask if it won't fit. */
function leaving(e) {
  finishEditing();
  let room = 60000;
  for (const t of app.tabs) {
    const s = stateOf(t);
    if (!s.dirty || (s.trouble && s.trouble.safe) || (!inFile(s) && !hasContent(s))) continue;
    if (!inFile(s)) s.draft ??= crypto.randomUUID().replace(/-/g, '');
    const text = JSON.stringify(inFile(s) ? { ...asFile(s), closing: true } : asDraft(s));
    room -= new Blob([text]).size;
    if (!engineUp || s.trouble || room < 0) { e.preventDefault(); schedule(0); return; }
    fetch(inFile(s) ? '/api/save_drawing' : '/api/save_draft', { method: 'POST', keepalive: true, headers: { 'Content-Type': 'application/json' }, body: text }).catch(() => {});
  }
}

/** does = { saveCopy(), openVersion(path, name) } */
export function setupAutosave(does) {
  actions = does;
  app.onChange = () => schedule();
  app.renderSaveState = () => {
    const files = app.tabs.map((t) => stateOf(t).path).filter(Boolean);
    sessionStorage.setItem('open', JSON.stringify(files));
    const now = JSON.stringify({ files, shown: app.path });
    if (now !== listed) { listed = now; api('/api/open_files', JSON.parse(now)).catch(() => { listed = ''; }); } // for a restart that opens them all again
    show();
  };
  app.showVersions = () => showVersions().catch((e) => toast(e.message, true));
  window.addEventListener('engine', (e) => { engineUp = e.detail; show(); });
  window.addEventListener('beforeunload', leaving);
  document.getElementById('trouble').addEventListener('click', async (e) => {
    const fix = e.target.dataset.fix;
    if (!fix) return;
    if (fix === 'copy') { actions.saveCopy(); return; }
    if (fix === 'over') Object.assign(app, { sig: null, touched: false }); // the other version goes to Earlier versions
    app.dirty = true;
    await saveNow(app.tab);
  });
}
