// The row of symbol buttons under text boxes. A click types the symbol where the cursor is.
import { esc } from './util.js';
import { symbolIcon } from './lettering.js';

const COMMON = [['°', 'Degrees'], ['Ø', 'Diameter'], ['±', 'Plus or minus'], ['×', 'Times, by'], ['⌴', 'Counterbore or spotface'], ['⌵', 'Countersink'], ['↧', 'Depth'],
  ['□', 'Square'], ['∠', 'Angle'], ['≤', 'At most'], ['≥', 'At least'], ['µ', 'Micro']];
const MORE = [['½', 'One half'], ['¼', 'One quarter'], ['¾', 'Three quarters'], ['⅛', 'One eighth'], ['⅜', 'Three eighths'], ['⅝', 'Five eighths'], ['⅞', 'Seven eighths'],
  ['²', 'Squared'], ['³', 'Cubed'], ['√', 'Check mark, square root'], ['≈', 'About'], ['→', 'Arrow'], ['Ω', 'Ohms'], ['Δ', 'Delta, change'],
  ['⟂', 'Perpendicular, square to'], ['∥', 'Parallel'], ['⌖', 'Position'], ['⏥', 'Flatness'], ['⌭', 'Cylindricity'], ['◎', 'Concentric'], ['⌓', 'Profile of a surface'],
  ['↗', 'Runout'], ['Ⓜ', 'Most material'], ['Ⓛ', 'Least material']];

let open = false; // whether the rest are showing: stays as you left it
let last = null; // the text box used most recently

const key = ([s, name]) => `<button type="button" tabindex="-1" data-sym="${s}" title="${esc(name)}">${symbolIcon(s)}</button>`;
/** field: the data-k or data-f of the text box it types into, until another one in the same section is clicked. */
export const symbolBar = (field) => `<div class="sym-bar${open ? ' open' : ''}" data-for="${field}">${COMMON.map(key).join('')}<span class="sym-more">${MORE.map(key).join('')}</span>`
  + `<button type="button" tabindex="-1" class="sym-toggle" data-sym-more title="Show or hide the other symbols">${open ? 'Fewer' : 'More…'}</button></div>`;

const isText = (el) => el?.matches?.('textarea, input[type=text]');

function type(bar, sym) {
  const scope = bar.closest('.p-sec, .modal');
  const here = isText(document.activeElement) && scope.contains(document.activeElement) ? document.activeElement : null;
  let el = here;
  if (!el && last && scope.contains(last)) el = last;
  if (!el) el = scope.querySelector(`[data-k="${bar.dataset.for}"], [data-f="${bar.dataset.for}"]`);
  if (!el) return;
  if (!here) {
    const at = el === last ? null : el.value.length;
    el.focus();
    if (at !== null) el.setSelectionRange(at, at);
  }
  // typed like a key press, so Ctrl+Z works in the box and leaving it records the change
  document.execCommand('insertText', false, sym);
}

export function setupSymbols() {
  document.addEventListener('focusin', (e) => { if (isText(e.target)) last = e.target; });
  document.addEventListener('mousedown', (e) => { if (e.target.closest?.('.sym-bar')) e.preventDefault(); }, true); // keep the cursor in the text box
  document.addEventListener('click', (e) => {
    const b = e.target.closest?.('.sym-bar button');
    if (!b) return;
    if (b.dataset.sym) { type(b.closest('.sym-bar'), b.dataset.sym); return; }
    open = !open;
    document.querySelectorAll('.sym-bar').forEach((bar) => { bar.classList.toggle('open', open); bar.querySelector('.sym-toggle').textContent = open ? 'Fewer' : 'More…'; });
  });
}
