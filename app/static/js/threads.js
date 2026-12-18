// Thread callout picker: builds text like "1/2-13 UNC-2B x .75 DEEP".
import { esc, fmtNumber } from './util.js';
import { symbolBar } from './symbols.js';

// [size label, nominal diameter in, TPI, tap drill label, tap drill in]
const UNC = [
  ['#4-40', 0.112, 40, '#43', 0.089], ['#6-32', 0.138, 32, '#36', 0.1065], ['#8-32', 0.164, 32, '#29', 0.136],
  ['#10-24', 0.19, 24, '#25', 0.1495], ['1/4-20', 0.25, 20, '#7', 0.201], ['5/16-18', 0.3125, 18, 'F', 0.257],
  ['3/8-16', 0.375, 16, '5/16', 0.3125], ['7/16-14', 0.4375, 14, 'U', 0.368], ['1/2-13', 0.5, 13, '27/64', 0.4219],
  ['9/16-12', 0.5625, 12, '31/64', 0.4844], ['5/8-11', 0.625, 11, '17/32', 0.5312], ['3/4-10', 0.75, 10, '21/32', 0.6562],
  ['7/8-9', 0.875, 9, '49/64', 0.7656], ['1-8', 1, 8, '7/8', 0.875], ['1 1/4-7', 1.25, 7, '1 7/64', 1.1094],
  ['1 1/2-6', 1.5, 6, '1 11/32', 1.3438],
];
const UNF = [
  ['#4-48', 0.112, 48, '#42', 0.0935], ['#6-40', 0.138, 40, '#33', 0.113], ['#8-36', 0.164, 36, '#29', 0.136],
  ['#10-32', 0.19, 32, '#21', 0.159], ['1/4-28', 0.25, 28, '#3', 0.213], ['5/16-24', 0.3125, 24, 'I', 0.272],
  ['3/8-24', 0.375, 24, 'Q', 0.332], ['7/16-20', 0.4375, 20, '25/64', 0.3906], ['1/2-20', 0.5, 20, '29/64', 0.4531],
  ['9/16-18', 0.5625, 18, '33/64', 0.5156], ['5/8-18', 0.625, 18, '37/64', 0.5781], ['3/4-16', 0.75, 16, '11/16', 0.6875],
  ['7/8-14', 0.875, 14, '13/16', 0.8125], ['1-12', 1, 12, '59/64', 0.9219], ['1 1/4-12', 1.25, 12, '1 11/64', 1.1719],
  ['1 1/2-12', 1.5, 12, '1 27/64', 1.4219],
];
// [label, diameter mm, pitch mm]
const M_COARSE = [[3, 0.5], [4, 0.7], [5, 0.8], [6, 1], [8, 1.25], [10, 1.5], [12, 1.75], [14, 2], [16, 2], [20, 2.5], [24, 3], [30, 3.5]];
const M_FINE = [[8, 1], [10, 1.25], [12, 1.25], [12, 1.5], [14, 1.5], [16, 1.5], [20, 1.5], [24, 2], [30, 2]];

const SERIES = {
  unc: { label: 'Inch coarse (UNC)', list: UNC.map((r) => ({ key: r[0], name: r[0], dia: r[1], tpi: r[2], drill: r[3], drillIn: r[4] })), sfx: 'UNC' },
  unf: { label: 'Inch fine (UNF)', list: UNF.map((r) => ({ key: r[0], name: r[0], dia: r[1], tpi: r[2], drill: r[3], drillIn: r[4] })), sfx: 'UNF' },
  mc: { label: 'Metric coarse', list: M_COARSE.map(([d, p]) => ({ key: `M${d}x${p}`, name: `M${d}x${p}`, dmm: d, p })), metric: true },
  mf: { label: 'Metric fine', list: M_FINE.map(([d, p]) => ({ key: `M${d}x${p}`, name: `M${d}x${p}`, dmm: d, p })), metric: true },
  custom: { label: 'Custom / other (UN, UNEF, NPT…)', list: [], custom: true },
};

/** Opens the picker. start = { qty, through, depth (mm) } fills those in. Returns the callout text, or null if cancelled. */
export function threadDialog(doc, start = null) {
  return new Promise((resolve) => {
    const inch = doc.units === 'in';
    const back = document.createElement('div');
    back.className = 'modal-back';
    back.innerHTML = `<div class="modal" style="width:520px"><header><span>Thread callout</span><button data-x>✕</button></header>
    <div class="body">
      <p class="help-text">For threads you didn't model. Pick the thread and the app writes the callout. You can still edit the text afterwards.</p>
      <div class="row"><label>Type</label><select data-f="kind">
        <option value="int">Tapped hole (internal)</option><option value="ext">Threaded shaft (external)</option></select></div>
      <div class="row"><label>Series</label><select data-f="series">${Object.entries(SERIES).map(([k, s]) => `<option value="${k}">${s.label}</option>`).join('')}</select></div>
      <div class="row" data-show="std"><label>Size</label><select data-f="size"></select></div>
      <div data-show="custom">
        <div class="row"><label>Thread</label><input type="text" data-f="ctext" placeholder="e.g. 1 3/4-12 UN-2B or 1/8-27 NPT"></div>
        ${symbolBar('ctext')}
        <p class="help-text">Type it exactly as it should read on the drawing.</p>
      </div>
      <div class="row" data-show="cls"><label>Class</label><select data-f="cls"></select></div>
      <div class="row"><label>Length</label><select data-f="depthKind">
        <option value="thru">THRU (all the way)</option><option value="deep">Depth…</option><option value="none">Don't say</option></select>
        <input type="number" step="any" data-f="depth" style="width:90px" placeholder="${inch ? '.750' : '12'}"> <span>${doc.units}</span></div>
      <div class="row"><label>Quantity</label><input type="number" min="1" data-f="qty" value="1" style="width:70px"> <span class="help-text">e.g. 4 for "4X"</span></div>
      <div class="row check" data-show="drill"><label><input type="checkbox" data-f="drill"> Add tap drill line</label></div>
      <div class="row check" data-show="drill"><label><input type="checkbox" data-f="drillDepth"> Drill deeper than the thread by</label>
        <input type="number" step="any" data-f="extra" style="width:80px" value="${inch ? '0.125' : '3'}"> <span>${doc.units}</span></div>
      <h4 style="margin:14px 0 6px;font-size:11px;letter-spacing:.8px;text-transform:uppercase;color:var(--muted)">Preview</h4>
      <pre data-prev style="background:#fff;color:#000;padding:10px 12px;border-radius:6px;margin:0;font-family:Arial;font-size:14px;min-height:40px;white-space:pre-wrap"></pre>
    </div>
    <footer><button data-x>Cancel</button><button class="primary" data-ok>Use this</button></footer></div>`;
    document.getElementById('modal-root').appendChild(back);
    const $ = (s) => back.querySelector(s);
    const F = (k) => $(`[data-f="${k}"]`);
    F('series').value = inch ? 'unc' : 'mc';
    F('size').innerHTML = '';

    const fmt = (inchVal) => (inch ? fmtNumber(inchVal, 3, doc.fmt.leading_zero) : fmtNumber(inchVal * 25.4, 1, true));

    function fillSizes() {
      const s = SERIES[F('series').value];
      const prev = F('size').value;
      F('size').innerHTML = s.list.map((t) => `<option value="${esc(t.key)}">${esc(t.name)}</option>`).join('');
      const def = s.metric ? 'M8x1.25' : s === SERIES.unc ? '1/2-13' : '1/2-20';
      F('size').value = s.list.some((t) => t.key === prev) ? prev : (s.list.some((t) => t.key === def) ? def : (s.list[0]?.key || ''));
      fillClass();
    }
    function fillClass() {
      const s = SERIES[F('series').value];
      const ext = F('kind').value === 'ext';
      const opts = s.metric ? (ext ? ['6g', '4g6g', '6h'] : ['6H', '5H', '7H']) : (ext ? ['2A', '3A', '1A'] : ['2B', '3B', '1B']);
      F('cls').innerHTML = opts.map((o) => `<option>${o}</option>`).join('');
    }
    function build() {
      const s = SERIES[F('series').value];
      const ext = F('kind').value === 'ext';
      const t = s.list.find((x) => x.key === F('size').value);
      const qty = Math.max(1, parseInt(F('qty').value, 10) || 1);
      const q = qty > 1 ? `${qty}X ` : '';
      let thread;
      if (s.custom) thread = F('ctext').value.trim() || '(type the thread)';
      else if (s.metric) thread = `${t.name}-${F('cls').value}`;
      else thread = `${t.name} ${s.sfx}-${F('cls').value}`;
      const dk = F('depthKind').value;
      const dv = parseFloat(F('depth').value);
      const toIn = (v) => (inch ? v : v / 25.4);
      let len = '';
      if (dk === 'thru') len = ' THRU';
      else if (dk === 'deep' && dv > 0) len = ext ? ` x ${fmt(toIn(dv))} LONG` : ` x ${fmt(toIn(dv))} DEEP`;
      const lines = [];
      if (!ext && !s.custom && F('drill').checked) {
        let drill;
        if (s.metric) { const dmm = t.dmm - t.p; drill = inch ? `Ø${fmt(dmm / 25.4)} DRILL` : `Ø${+dmm.toFixed(2)} DRILL`; }
        else drill = `${t.drill} (${fmtNumber(t.drillIn, 3, doc.fmt.leading_zero)}) DRILL`;
        let dl = '';
        if (dk === 'thru') dl = ' THRU';
        else if (dk === 'deep' && dv > 0) {
          const extra = F('drillDepth').checked ? (parseFloat(F('extra').value) || 0) : 0;
          dl = ` x ${fmt(toIn(dv + extra))} DEEP`;
        }
        lines.push(q + drill + dl);
        lines.push(thread + len);
      } else lines.push(q + thread + len);
      return lines.join('\n');
    }
    function refresh() {
      const s = SERIES[F('series').value];
      const ext = F('kind').value === 'ext';
      back.querySelector('[data-show="std"]').classList.toggle('hidden', !!s.custom);
      back.querySelector('[data-show="custom"]').classList.toggle('hidden', !s.custom);
      back.querySelector('[data-show="cls"]').classList.toggle('hidden', !!s.custom);
      back.querySelectorAll('[data-show="drill"]').forEach((el) => el.classList.toggle('hidden', ext || !!s.custom));
      F('depth').classList.toggle('hidden', F('depthKind').value !== 'deep');
      $('[data-prev]').textContent = build();
    }
    back.addEventListener('change', (e) => {
      if (e.target === F('series')) fillSizes();
      if (e.target === F('kind')) fillClass();
      refresh();
    });
    back.addEventListener('input', refresh);
    back.addEventListener('keydown', (e) => { e.stopPropagation(); if (e.key === 'Escape') done(null); });
    const done = (v) => { back.remove(); resolve(v); };
    back.addEventListener('click', (e) => {
      if (e.target.closest('[data-x]')) done(null);
      if (e.target.closest('[data-ok]')) done(build());
    });
    if (start) {
      F('qty').value = start.qty || 1;
      if (!start.through && start.depth) { F('depthKind').value = 'deep'; F('depth').value = +(start.depth / (inch ? 25.4 : 1)).toFixed(inch ? 3 : 1); }
    }
    fillSizes();
    refresh();
  });
}
