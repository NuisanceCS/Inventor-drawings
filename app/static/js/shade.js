// Shaded views: a picture of the part's surfaces, rendered in exactly the same projection as the
// view's lines and laid underneath them.
import * as THREE from 'three';
import { api, frame, cutOf } from './util.js';

const PX_PER_MM = 12;   // on paper (about 300 dpi)
const MAX_PX = 3000;

// Light comes from the upper right of the sheet whatever the view angle: faces square to the paper
// are mid grey, ones tipped up are lighter, ones tipped down darker (never too dark for black lines).
const material = new THREE.ShaderMaterial({
  side: THREE.DoubleSide,
  vertexShader: 'varying vec3 n; void main() { n = normalMatrix * normal; gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0); }',
  fragmentShader: `varying vec3 n;
    void main() {
      vec3 f = normalize(n) * (gl_FrontFacing ? 1.0 : -1.0);
      float g = 0.46 + 0.42 * (0.5 + 0.5 * dot(f, normalize(vec3(0.45, 0.85, 0.25))));
      gl_FragColor = vec4(vec3(g), 1.0);
    }`,
});

let renderer = null;
const meshes = new Map(); // model + section -> promise of { geo, reach }; oldest dropped first

function loadMesh(modelId, section) {
  const key = JSON.stringify([modelId, section || null]);
  let p = meshes.get(key);
  if (!p) {
    p = api('/api/mesh', { model_id: modelId, section: section || null }).then((d) => {
      const geo = new THREE.BufferGeometry();
      geo.setAttribute('position', new THREE.Float32BufferAttribute(d.positions, 3));
      geo.setIndex(d.indices);
      geo.setAttribute('normal', new THREE.Float32BufferAttribute(d.normals, 3));
      const [x0, y0, z0, x1, y1, z1] = d.bbox;
      const reach = Math.hypot(Math.max(Math.abs(x0), Math.abs(x1)), Math.max(Math.abs(y0), Math.abs(y1)), Math.max(Math.abs(z0), Math.abs(z1))) + 1;
      return { geo, reach };
    });
    p.catch(() => meshes.delete(key));
  }
  meshes.delete(key);
  meshes.set(key, p);
  if (meshes.size > 16) {
    const [old, q] = meshes.entries().next().value;
    meshes.delete(old);
    q.then((m) => m.geo.dispose(), () => {});
  }
  return p;
}

/** Render part of a view ([x0, y0, x1, y1] in its own 2D coordinates) to a PNG with a clear background. */
function renderPng(mesh, eye, up, [x0, y0, x1, y1], w, h) {
  if (!renderer || renderer.getContext().isContextLost()) {
    renderer = new THREE.WebGLRenderer({ antialias: true, alpha: true, preserveDrawingBuffer: true });
    renderer.setPixelRatio(1);
    renderer.setClearColor(0, 0);
  }
  const f = frame(eye, up);
  const cam = new THREE.OrthographicCamera(x0, x1, y1, y0, -mesh.reach, mesh.reach);
  cam.matrixAutoUpdate = false;
  cam.matrix.makeBasis(new THREE.Vector3(...f.right), new THREE.Vector3(...f.up), new THREE.Vector3(...f.eye));
  cam.matrixWorld.copy(cam.matrix);
  const scene = new THREE.Scene();
  scene.add(new THREE.Mesh(mesh.geo, material));
  renderer.setSize(w, h, false);
  renderer.render(scene, cam);
  return renderer.domElement.toDataURL('image/png');
}

/** The view whose angle and cut a view shows (a detail shows its parent's). */
const source = (v, doc) => (v.kind === 'detail' ? doc.views.find((x) => x.id === v.parent) : v);
const angleKey = (v, rt) => JSON.stringify([rt.models[v.model]?.id, v.eye, v.up, cutOf(v)]);

/** The finished picture for a view, if there is one for its current angle: { region, url, els }. */
export function shadeFor(v, doc, rt) {
  const s = v.shaded && source(v, doc);
  const r = s && rt.shades[v.id];
  return r && r.angle === angleKey(s, rt) ? r : null;
}

/** Make the pictures that are missing or out of date. Returns true if any changed. */
export async function ensureShades(doc, rt) {
  let changed = false;
  for (const v of doc.views) {
    const s = v.shaded && source(v, doc);
    const data = s && rt.data(v);
    const id = s && rt.models[s.model]?.id;
    if (!data || !id) continue;
    let region;
    if (v.kind === 'detail') {
      const { c, r } = v.detail;
      region = [c[0] - r, c[1] - r, c[0] + r, c[1] + r];
    } else {
      const pad = 1 / v.scale;
      const [x0, y0, x1, y1] = data.bounds;
      region = [x0 - pad, y0 - pad, x1 + pad, y1 + pad];
    }
    const W = region[2] - region[0], H = region[3] - region[1];
    const k = Math.min(PX_PER_MM * v.scale, MAX_PX / Math.max(W, H));
    const w = Math.max(1, Math.round(W * k)), h = Math.max(1, Math.round(H * k));
    const angle = angleKey(s, rt), key = JSON.stringify([angle, region, w, h]);
    if (rt.shades[v.id]?.key === key) continue;
    const { eye, up } = s;
    const mesh = await loadMesh(id, cutOf(s));
    rt.shades[v.id] = { key, angle, region, url: renderPng(mesh, eye, up, region, w, h), els: [] };
    changed = true;
  }
  return changed;
}

/** Put the pictures into freshly drawn sheet markup. The same <image> elements are reused so they never flicker. */
export function attachShades(root, rt) {
  const used = {}; // a broken view shows its picture once per piece
  for (const g of root.querySelectorAll('[data-shade]')) {
    const id = g.dataset.shade, r = rt.shades[id];
    if (!r) continue;
    const n = used[id] = (used[id] ?? -1) + 1;
    let el = r.els[n];
    if (!el) {
      el = r.els[n] = document.createElementNS('http://www.w3.org/2000/svg', 'image');
      el.setAttribute('preserveAspectRatio', 'none');
      el.setAttribute('href', r.url);
    }
    ['x', 'y', 'width', 'height'].forEach((a, i) => el.setAttribute(a, g.dataset.box.split(' ')[i]));
    g.appendChild(el);
  }
}
