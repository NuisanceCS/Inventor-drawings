// 3D dialog for choosing any view orientation.
import * as THREE from 'three';
import { TrackballControls } from '../vendor/TrackballControls.js';
import { api, SCALES, scaleLabel } from './util.js';

export const STD_VIEWS = {
  Front: { eye: [0, 0, 1], up: [0, 1, 0] },
  Back: { eye: [0, 0, -1], up: [0, 1, 0] },
  Top: { eye: [0, 1, 0], up: [0, 0, -1] },
  Bottom: { eye: [0, -1, 0], up: [0, 0, 1] },
  Right: { eye: [1, 0, 0], up: [0, 1, 0] },
  Left: { eye: [-1, 0, 0], up: [0, 1, 0] },
  'Iso top-right': { eye: [1, 1, 1], up: [0, 1, 0] },
  'Iso top-left': { eye: [-1, 1, 1], up: [0, 1, 0] },
  'Iso bottom-right': { eye: [1, -1, 1], up: [0, 1, 0] },
  'Iso bottom-left': { eye: [-1, -1, 1], up: [0, 1, 0] },
};

const meshCache = {};

/**
 * Opens the picker. opts: { modelId, models: [{ref,name,id}], eye, up, scale, hidden, tangent, shaded, title, okText }
 * Resolves to { eye, up, scale, hidden, tangent, shaded, modelRef } or null.
 */
export function pickView(opts) {
  return new Promise((resolve) => {
    const root = document.getElementById('modal-root');
    const back = document.createElement('div');
    back.className = 'modal-back';
    const models = opts.models || [];
    back.innerHTML = `
    <div class="modal">
      <header><span>${opts.title || 'New view: pick the angle'}</span><button data-x>✕</button></header>
      <div class="body">
        <div class="picker">
          <canvas></canvas>
          <div class="side">
            ${models.length > 1 ? `<div><h4>Model</h4><select data-model style="width:100%">${models.map((m) => `<option value="${m.ref}">${m.name}</option>`).join('')}</select></div>` : ''}
            <div><h4>Start from</h4><div class="grid">${Object.keys(STD_VIEWS).map((k) => `<button data-std="${k}">${k}</button>`).join('')}</div></div>
            <div><h4>Rotate in steps</h4>
              <div class="row"><label style="width:auto">Step</label>
                <select data-step><option>5</option><option selected>15</option><option>30</option><option>45</option><option>90</option></select>°</div>
              <div class="grid">
                <button data-rot="tilt:1" title="Tip the top toward you">Tilt ▲</button>
                <button data-rot="tilt:-1" title="Tip the top away">Tilt ▼</button>
                <button data-rot="turn:-1" title="Spin left about the vertical">Turn ◀</button>
                <button data-rot="turn:1" title="Spin right about the vertical">Turn ▶</button>
                <button data-rot="roll:1" title="Rotate on paper counter-clockwise">Roll ⟲</button>
                <button data-rot="roll:-1" title="Rotate on paper clockwise">Roll ⟳</button>
              </div>
            </div>
            <p class="help-text">Drag to spin freely. Right-drag to pan, wheel to zoom (zoom here doesn't change the drawing scale).</p>
            <div><h4>View options</h4>
              <div class="row"><label style="width:60px">Scale</label><select data-scale>${opts.allowAuto ? '<option value="auto">Auto (fit sheet)</option>' : ''}${SCALES.map((s) => `<option value="${s}">${scaleLabel(s)}</option>`).join('')}</select></div>
              <div class="row check"><label><input type="checkbox" data-shaded> Shaded</label></div>
              <div class="row check"><label><input type="checkbox" data-hidden> Show hidden lines</label></div>
              <div class="row check"><label><input type="checkbox" data-tangent> Show tangent edges</label></div>
            </div>
          </div>
        </div>
      </div>
      <footer><button data-x>Cancel</button><button class="primary" data-ok>${opts.okText || 'Place this view'}</button></footer>
    </div>`;
    root.appendChild(back);
    const $ = (s) => back.querySelector(s);
    const canvas = $('canvas');
    const scaleSel = $('[data-scale]');
    const autoScale = opts.scale ?? null;
    if (autoScale) {
      let best = SCALES[0], bd = Infinity;
      for (const s of SCALES) { const dd = Math.abs(Math.log(s / autoScale)); if (dd < bd) { bd = dd; best = s; } }
      scaleSel.value = String(best);
    } else scaleSel.value = opts.allowAuto ? 'auto' : '1';
    $('[data-shaded]').checked = !!opts.shaded;
    $('[data-hidden]').checked = !!opts.hidden;
    $('[data-tangent]').checked = opts.tangent !== false;

    const renderer = new THREE.WebGLRenderer({ canvas, antialias: true });
    renderer.setPixelRatio(window.devicePixelRatio);
    renderer.setSize(640, 480, false);
    renderer.setClearColor(0xeef1f4);
    const scene = new THREE.Scene();
    scene.add(new THREE.AmbientLight(0xffffff, 1.6));
    const camLight = new THREE.DirectionalLight(0xffffff, 1.8);
    scene.add(camLight);
    const aspect = 640 / 480;
    const camera = new THREE.OrthographicCamera(-1, 1, 1, -1, -1e5, 1e5);
    let controls, target = new THREE.Vector3(), radius = 50, group = null, axes = null;

    function setOrtho() {
      const h = radius * 1.25;
      camera.left = -h * aspect; camera.right = h * aspect; camera.top = h; camera.bottom = -h;
      camera.updateProjectionMatrix();
    }

    function setView(eye, up) {
      const e = new THREE.Vector3(...eye).normalize();
      camera.position.copy(target).addScaledVector(e, radius * 4);
      camera.up.set(...up).normalize();
      camera.lookAt(target);
      if (controls) controls.target.copy(target);
    }

    function getView() {
      const eye = camera.position.clone().sub(target).normalize();
      const up = camera.up.clone();
      up.addScaledVector(eye, -up.dot(eye)).normalize();
      const clean = (v) => [v.x, v.y, v.z].map((c) => (Math.abs(c) < 1e-9 ? 0 : +c.toFixed(9)));
      return { eye: clean(eye), up: clean(up) };
    }

    function rotate(kind, sign) {
      const step = (+$('[data-step]').value * Math.PI / 180) * sign;
      const eye = camera.position.clone().sub(target);
      const fwd = eye.clone().normalize();
      const up = camera.up.clone().normalize();
      const right = new THREE.Vector3().crossVectors(up, fwd).normalize();
      const axis = kind === 'tilt' ? right : kind === 'turn' ? up : fwd;
      const q = new THREE.Quaternion().setFromAxisAngle(axis, kind === 'tilt' ? -step : step);
      eye.applyQuaternion(q);
      camera.up.applyQuaternion(q);
      camera.position.copy(target).add(eye);
      camera.lookAt(target);
    }

    async function loadModel(ref) {
      const m = models.find((x) => x.ref === ref) || { id: opts.modelId };
      const id = m.id;
      if (!meshCache[id]) meshCache[id] = await api(`/api/mesh?model_id=${id}`);
      const data = meshCache[id];
      if (group) scene.remove(group);
      group = new THREE.Group();
      const geo = new THREE.BufferGeometry();
      geo.setAttribute('position', new THREE.Float32BufferAttribute(data.positions, 3));
      geo.setIndex(data.indices);
      geo.computeVertexNormals();
      group.add(new THREE.Mesh(geo, new THREE.MeshStandardMaterial({
        color: 0xb9c3cf, metalness: 0.1, roughness: 0.65, polygonOffset: true, polygonOffsetFactor: 1, polygonOffsetUnits: 1, side: THREE.DoubleSide,
      })));
      const segs = [];
      for (const pl of data.edges) for (let i = 1; i < pl.length; i++) segs.push(...pl[i - 1], ...pl[i]);
      const lg = new THREE.BufferGeometry();
      lg.setAttribute('position', new THREE.Float32BufferAttribute(segs, 3));
      group.add(new THREE.LineSegments(lg, new THREE.LineBasicMaterial({ color: 0x1a1d21 })));
      scene.add(group);
      const [x0, y0, z0, x1, y1, z1] = data.bbox;
      target.set((x0 + x1) / 2, (y0 + y1) / 2, (z0 + z1) / 2);
      radius = Math.hypot(x1 - x0, y1 - y0, z1 - z0) / 2 || 10;
      if (axes) scene.remove(axes);
      axes = new THREE.AxesHelper(radius * 0.35);
      axes.position.set(x0, y0, z0);
      scene.add(axes);
      setOrtho();
      const v0 = getView();
      setView(opts.eye || v0.eye, opts.up || v0.up);
    }

    controls = new TrackballControls(camera, canvas);
    controls.rotateSpeed = 3.0;
    controls.zoomSpeed = 1.2;
    controls.staticMoving = true;
    let alive = true;
    (function loop() {
      if (!alive) return;
      controls.update();
      camLight.position.copy(camera.position);
      renderer.render(scene, camera);
      requestAnimationFrame(loop);
    })();

    camera.position.set(0, 0, 200);
    setView(opts.eye || STD_VIEWS['Iso top-right'].eye, opts.up || STD_VIEWS['Iso top-right'].up);
    const firstRef = opts.modelRef || (models[0] && models[0].ref);
    if (models.length > 1) $('[data-model]').value = firstRef;
    loadModel(firstRef).then(() => {
      setView(opts.eye || STD_VIEWS['Iso top-right'].eye, opts.up || STD_VIEWS['Iso top-right'].up);
    }).catch((e) => { alert(e.message); });

    back.addEventListener('click', (ev) => {
      const b = ev.target.closest('button');
      if (!b) return;
      if (b.dataset.std) { const s = STD_VIEWS[b.dataset.std]; setView(s.eye, s.up); camera.zoom = 1; camera.updateProjectionMatrix(); }
      if (b.dataset.rot) { const [k, s] = b.dataset.rot.split(':'); rotate(k, +s); }
      if (b.hasAttribute('data-x')) finish(null);
      if (b.hasAttribute('data-ok')) {
        const v = getView();
        finish({ ...v, scale: scaleSel.value === 'auto' ? 'auto' : +scaleSel.value, hidden: $('[data-hidden]').checked, tangent: $('[data-tangent]').checked, shaded: $('[data-shaded]').checked,
          modelRef: models.length > 1 ? $('[data-model]').value : firstRef });
      }
    });
    const sel = $('[data-model]');
    if (sel) sel.addEventListener('change', () => loadModel(sel.value));
    const onKey = (e) => { if (e.key === 'Escape') finish(null); };
    window.addEventListener('keydown', onKey);

    function finish(val) {
      alive = false;
      window.removeEventListener('keydown', onKey);
      controls.dispose();
      renderer.dispose();
      back.remove();
      resolve(val);
    }
  });
}
