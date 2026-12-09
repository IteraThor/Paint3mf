// Paint 3D: place vectorized artwork on an STL / STEP model and export a multi-color 3MF.
//
// The model is one indexed mesh {pos, tri, fil} with a filament number per triangle. The artwork
// is previewed live by the shader (projected onto the surface the same way the bake projects it);
// "Apply paint" bakes it: the geometry worker cuts the triangles along the artwork outlines and
// gives each piece its filament.

import * as THREE from "three";
import { OrbitControls } from "../vendor/three/addons/OrbitControls.js";
import { STLLoader } from "../vendor/three/addons/STLLoader.js";
import { parseArt, drawArt } from "./art.js";
import { build3mf } from "./export3mf.js";

const $ = (id) => document.getElementById(id);
const MAX_FILAMENTS = 16;
const BASE_COLOR = "#d6d3cc";

// --- State ---------------------------------------------------------------------------------

let mesh = null;  // {pos: Float64Array, tri: Uint32Array, fil: Uint8Array}
let history = [];
let modelName = "model";
let art = null;  // parseArt() result, colors[].fil = filament (0 = skip)
const filaments = [BASE_COLOR];  // filament n is filaments[n - 1]
const decal = {
  placed: false,
  C: new THREE.Vector3(),
  N: new THREE.Vector3(0, 0, 1),
  U0: new THREE.Vector3(1, 0, 0),
  V0: new THREE.Vector3(0, 1, 0),
  angle: 0,
  size: 40,
  depth: 10,
  maxAngle: 75,
  mirror: false,
};
let svgSource = null;  // () => Promise<{svg, name} | null>, set by the vectorizer

// --- Geometry worker -------------------------------------------------------------------------

const worker = new Worker(new URL("./geometry-worker.js", import.meta.url), { type: "module" });
const pending = new Map();
let reqId = 0;
worker.onmessage = (e) => {
  const p = pending.get(e.data.id);
  if (!p) return;
  pending.delete(e.data.id);
  if (e.data.error) p.reject(new Error(e.data.error));
  else p.resolve(e.data);
};
worker.onerror = (e) => {
  for (const p of pending.values()) p.reject(new Error(e.message || "Geometry worker failed"));
  pending.clear();
};
function call(msg, transfer = []) {
  return new Promise((resolve, reject) => {
    const id = ++reqId;
    pending.set(id, { resolve, reject });
    worker.postMessage({ ...msg, id }, transfer);
  });
}

// --- Scene -----------------------------------------------------------------------------------

const viewport = $("viewport");
const renderer = new THREE.WebGLRenderer({ antialias: true, alpha: true });
renderer.setPixelRatio(Math.min(2, window.devicePixelRatio));
renderer.setClearColor(0x000000, 0);
viewport.prepend(renderer.domElement);

const scene = new THREE.Scene();
const camera = new THREE.PerspectiveCamera(35, 1, 0.1, 20000);
camera.up.set(0, 0, 1);
camera.position.set(120, -160, 110);
const controls = new OrbitControls(camera, renderer.domElement);
controls.mouseButtons = { LEFT: THREE.MOUSE.ROTATE, MIDDLE: THREE.MOUSE.DOLLY, RIGHT: THREE.MOUSE.PAN };
controls.addEventListener("change", requestRender);

const grid = new THREE.GridHelper(256, 26, 0x9a968f, 0xcfccc5);
grid.rotation.x = Math.PI / 2;
grid.material.transparent = true;
grid.material.opacity = 0.45;
scene.add(grid);

const palette = Array.from({ length: MAX_FILAMENTS }, () => new THREE.Color());
const placeholder = new THREE.DataTexture(new Uint8Array(4), 1, 1);
placeholder.needsUpdate = true;
const uniforms = {
  uPalette: { value: palette },
  uCam: { value: camera.position },
  uDecalOn: { value: false },
  uC: { value: decal.C },
  uU: { value: new THREE.Vector3() },
  uV: { value: new THREE.Vector3() },
  uN: { value: decal.N },
  uK: { value: 1 },
  uVB: { value: new THREE.Vector4(0, 0, 1, 1) },
  uDepth: { value: 1 },
  uCosMin: { value: 0 },
  uTex: { value: placeholder },
};
const material = new THREE.ShaderMaterial({
  uniforms,
  vertexShader: /* glsl */ `
    attribute vec3 aFaceN;
    attribute float aFil;
    varying vec3 vPos;
    varying vec3 vN;
    varying float vFil;
    void main() {
      vPos = position;
      vN = aFaceN;
      vFil = aFil;
      gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
    }`,
  fragmentShader: /* glsl */ `
    uniform vec3 uPalette[${MAX_FILAMENTS}];
    uniform vec3 uCam;
    uniform bool uDecalOn;
    uniform vec3 uC, uU, uV, uN;
    uniform float uK, uDepth, uCosMin;
    uniform vec4 uVB;
    uniform sampler2D uTex;
    varying vec3 vPos;
    varying vec3 vN;
    varying float vFil;
    void main() {
      vec3 n = normalize(vN);
      vec3 base = uPalette[int(vFil + 0.5) - 1];
      if (uDecalOn) {
        // Same projection as the bake (geometry-worker.js).
        vec3 d = vPos - uC;
        if (dot(n, uN) >= uCosMin && abs(dot(d, uN)) <= uDepth) {
          float x = uVB.z * 0.5 + dot(d, uU) * uK;
          float y = uVB.w * 0.5 - dot(d, uV) * uK;
          vec2 uv = vec2(x / uVB.z, 1.0 - y / uVB.w);
          if (uv.x >= 0.0 && uv.x <= 1.0 && uv.y >= 0.0 && uv.y <= 1.0) {
            vec4 t = texture2D(uTex, uv);
            base = mix(base, t.rgb, t.a);
          }
        }
      }
      vec3 view = normalize(uCam - vPos);
      float light = 0.38 + 0.62 * abs(dot(n, view));
      gl_FragColor = vec4(base * light, 1.0);
      #include <colorspace_fragment>
    }`,
});
const model = new THREE.Mesh(new THREE.BufferGeometry(), material);
model.visible = false;
scene.add(model);

const frameMat = new THREE.LineBasicMaterial({ color: 0xe8590c, depthTest: false, transparent: true, opacity: 0.9 });
const frame = new THREE.LineLoop(new THREE.BufferGeometry(), frameMat);
frame.renderOrder = 10;
frame.visible = false;
scene.add(frame);

let renderQueued = false;
function requestRender() {
  if (renderQueued) return;
  renderQueued = true;
  requestAnimationFrame(() => {
    renderQueued = false;
    renderer.render(scene, camera);
  });
}

new ResizeObserver(() => {
  const w = viewport.clientWidth, h = viewport.clientHeight;
  if (!w || !h) return;
  renderer.setSize(w, h);
  camera.aspect = w / h;
  camera.updateProjectionMatrix();
  requestRender();
}).observe(viewport);

function updatePalette() {
  filaments.forEach((hex, i) => palette[i].set(hex));
  requestRender();
}

// Non-indexed render geometry: flat face normals and a filament per vertex.
function buildGeometry() {
  const { pos, tri, fil } = mesh;
  const nt = tri.length / 3;
  const P = new Float32Array(nt * 9), N = new Float32Array(nt * 9), F = new Float32Array(nt * 3);
  for (let t = 0; t < nt; t++) {
    const a = 3 * tri[3 * t], b = 3 * tri[3 * t + 1], c = 3 * tri[3 * t + 2];
    const ux = pos[b] - pos[a], uy = pos[b + 1] - pos[a + 1], uz = pos[b + 2] - pos[a + 2];
    const vx = pos[c] - pos[a], vy = pos[c + 1] - pos[a + 1], vz = pos[c + 2] - pos[a + 2];
    let nx = uy * vz - uz * vy, ny = uz * vx - ux * vz, nz = ux * vy - uy * vx;
    const l = Math.hypot(nx, ny, nz) || 1;
    nx /= l;
    ny /= l;
    nz /= l;
    for (let k = 0; k < 3; k++) {
      const v = [a, b, c][k], o = 9 * t + 3 * k;
      P[o] = pos[v];
      P[o + 1] = pos[v + 1];
      P[o + 2] = pos[v + 2];
      N[o] = nx;
      N[o + 1] = ny;
      N[o + 2] = nz;
      F[3 * t + k] = fil[t];
    }
  }
  const g = new THREE.BufferGeometry();
  g.setAttribute("position", new THREE.BufferAttribute(P, 3));
  g.setAttribute("aFaceN", new THREE.BufferAttribute(N, 3));
  g.setAttribute("aFil", new THREE.BufferAttribute(F, 1));
  g.computeBoundingBox();
  g.computeBoundingSphere();
  model.geometry.dispose();
  model.geometry = g;
  model.visible = true;
  requestRender();
}

function fitCamera() {
  const box = model.geometry.boundingBox;
  const size = box.getSize(new THREE.Vector3());
  const center = box.getCenter(new THREE.Vector3());
  const r = Math.max(size.x, size.y, size.z, 1);
  controls.target.copy(center);
  camera.position.copy(center).add(new THREE.Vector3(0.9, -1.25, 0.85).multiplyScalar(r * 1.35));
  camera.near = r / 500;
  camera.far = r * 100;
  camera.updateProjectionMatrix();
  const gs = Math.max(256, Math.ceil((Math.max(size.x, size.y) * 1.5) / 10) * 10);
  grid.scale.setScalar(gs / 256);
  controls.update();
  requestRender();
}

// --- Busy / status -------------------------------------------------------------------------

function busy(text) {
  $("busy").hidden = !text;
  $("busytext").textContent = text || "";
}
function status(text, error = false) {
  const el = $("studiostatus");
  el.textContent = text;
  el.classList.toggle("error", error);
}

// --- Model loading ---------------------------------------------------------------------------

async function readStep(buffer) {
  const w = new Worker(new URL("../vendor/occt/occt-import-js-worker.js", import.meta.url));
  try {
    const result = await new Promise((resolve, reject) => {
      w.onmessage = (e) => resolve(e.data);
      w.onerror = (e) => reject(new Error(e.message || "STEP reader failed to load"));
      w.postMessage({
        format: "step",
        buffer: new Uint8Array(buffer),
        params: { linearUnit: "millimeter", linearDeflectionType: "bounding_box_ratio", linearDeflection: 0.0008, angularDeflection: 0.3 },
      });
    });
    if (!result || !result.success) throw new Error("This STEP file could not be read.");
    let n = 0;
    for (const m of result.meshes) n += m.index.array.length;
    const soup = new Float32Array(n * 3);
    let o = 0;
    for (const m of result.meshes) {
      const p = m.attributes.position.array, idx = m.index.array;
      for (let i = 0; i < idx.length; i++) {
        soup[o++] = p[3 * idx[i]];
        soup[o++] = p[3 * idx[i] + 1];
        soup[o++] = p[3 * idx[i] + 2];
      }
    }
    return soup;
  } finally {
    w.terminate();
  }
}

async function loadModel(file) {
  const ext = (file.name.match(/\.([^.]+)$/) || [])[1]?.toLowerCase();
  if (!["stl", "step", "stp"].includes(ext)) {
    status("Please choose an STL or STEP (.step, .stp) file.", true);
    return;
  }
  if (mesh && history.length && !confirm("Load a new model? The paint on the current one is discarded.")) return;
  try {
    busy(ext === "stl" ? "Reading STL…" : "Reading STEP (the first time loads a 7 MB reader)…");
    const buffer = await file.arrayBuffer();
    let soup;
    if (ext === "stl") soup = new Float32Array(new STLLoader().parse(buffer).getAttribute("position").array);
    else soup = await readStep(buffer);
    if (!soup.length) throw new Error("The file has no triangles.");
    busy("Preparing mesh…");
    const { pos, tri } = await call({ type: "weld", positions: soup }, [soup.buffer]);
    // On the plate: centered in X/Y, bottom at Z = 0.
    const min = [Infinity, Infinity, Infinity], max = [-Infinity, -Infinity, -Infinity];
    for (let i = 0; i < pos.length; i++) {
      const k = i % 3;
      if (pos[i] < min[k]) min[k] = pos[i];
      if (pos[i] > max[k]) max[k] = pos[i];
    }
    const shift = [-(min[0] + max[0]) / 2, -(min[1] + max[1]) / 2, -min[2]];
    for (let i = 0; i < pos.length; i++) pos[i] += shift[i % 3];
    mesh = { pos, tri, fil: new Uint8Array(tri.length / 3).fill(1) };
    history = [];
    modelName = file.name.replace(/\.[^.]+$/, "") || "model";
    decal.placed = false;
    const dims = [0, 1, 2].map((k) => (max[k] - min[k]).toFixed(1)).join(" × ");
    $("modelinfo").textContent = `${file.name} · ${(tri.length / 3).toLocaleString()} triangles · ${dims} mm`;
    $("viewdrop").hidden = true;
    buildGeometry();
    fitCamera();
    if (art) decal.size = defaultSize();
    syncControls();
    status(art ? "Click the model to place the artwork." : "Now choose the artwork to paint.");
  } catch (err) {
    console.error(err);
    status(`Could not load the model: ${err.message}`, true);
  } finally {
    busy(null);
    updateButtons();
  }
}

// --- Artwork -------------------------------------------------------------------------------

function nearestFilament(hex) {
  const c = new THREE.Color(hex);
  let best = 1, bestD = Infinity;
  filaments.forEach((h, i) => {
    const d = new THREE.Color(h);
    const dist = (d.r - c.r) ** 2 + (d.g - c.g) ** 2 + (d.b - c.b) ** 2;
    if (dist < bestD) (bestD = dist), (best = i + 1);
  });
  return best;
}

function defaultSize() {
  if (!mesh) return 40;
  const s = model.geometry.boundingBox.getSize(new THREE.Vector3());
  return Math.max(5, Math.round(Math.min(Math.max(s.x, s.y, s.z) * 0.4, 120)));
}

function setArt(svgText, name) {
  try {
    art = parseArt(svgText, name);
  } catch (err) {
    status(`Could not use this SVG: ${err.message}`, true);
    return;
  }
  // Each color gets the filament of the same color, a new filament, or (beyond 16) the closest.
  for (const c of art.colors) {
    const same = filaments.indexOf(c.hex);
    if (same >= 0) c.fil = same + 1;
    else if (filaments.length < MAX_FILAMENTS) {
      filaments.push(c.hex);
      c.fil = filaments.length;
    } else c.fil = nearestFilament(c.hex);
  }
  decal.size = defaultSize();
  decal.depth = Math.max(2, Math.round(decal.size * 0.25));
  decal.placed = false;
  $("artname").textContent = name;
  updatePalette();
  renderArtwork();
  renderFilaments();
  syncControls();
  updateButtons();
  status(mesh ? "Click the model to place the artwork." : "Now open the model to paint.");
}

let artTexture = null;
function renderArtwork() {
  const list = $("artcolors");
  const thumb = $("artthumb");
  if (!art) {
    list.replaceChildren();
    thumb.replaceChildren();
    return;
  }
  const hexOf = (f) => filaments[f - 1];
  const canvas = drawArt(art, hexOf, 2048);
  if (artTexture) artTexture.dispose();
  artTexture = new THREE.CanvasTexture(canvas);
  artTexture.colorSpace = THREE.SRGBColorSpace;
  artTexture.anisotropy = 4;
  uniforms.uTex.value = artTexture;
  const small = drawArt(art, hexOf, 320);
  small.className = "artcanvas";
  thumb.replaceChildren(small);

  list.replaceChildren(
    ...art.colors.map((c) => {
      const li = document.createElement("li");
      const options = [`<option value="0">Don't paint</option>`]
        .concat(filaments.map((h, i) => `<option value="${i + 1}">Filament ${i + 1}${i === 0 ? " (model)" : ""}</option>`))
        .concat(filaments.length < MAX_FILAMENTS ? [`<option value="new">New filament</option>`] : []);
      li.innerHTML = `
        <span class="swatch" title="Color in the artwork"></span>
        <span class="hex">${c.hex}</span>
        <span class="arrow" aria-hidden="true">→</span>
        <span class="swatch target" title="Filament color"></span>
        <select aria-label="Filament for ${c.hex}">${options.join("")}</select>`;
      li.querySelector(".swatch").style.background = c.hex;
      const target = li.querySelector(".target");
      target.style.background = c.fil ? filaments[c.fil - 1] : "transparent";
      target.classList.toggle("none", !c.fil);
      const sel = li.querySelector("select");
      sel.value = String(c.fil);
      sel.addEventListener("change", () => {
        if (sel.value === "new") {
          filaments.push(c.hex);
          c.fil = filaments.length;
          updatePalette();
          renderFilaments();
        } else c.fil = Number(sel.value);
        renderArtwork();
        requestRender();
      });
      return li;
    }),
  );
  updateDecalUniforms();
}

function renderFilaments() {
  const used = new Set(mesh ? mesh.fil : []);
  if (art) for (const c of art.colors) used.add(c.fil);
  $("filaments").replaceChildren(
    ...filaments.map((hex, i) => {
      const li = document.createElement("li");
      li.innerHTML = `
        <label class="swatch" title="Change this filament's color"><input type="color" value="${hex}"></label>
        <span>Filament ${i + 1}</span>
        <span class="dim">${i === 0 ? "model" : used.has(i + 1) ? "" : "unused"}</span>`;
      const sw = li.querySelector(".swatch");
      sw.style.background = hex;
      const input = li.querySelector("input");
      input.addEventListener("input", () => {
        filaments[i] = input.value.toLowerCase();
        sw.style.background = filaments[i];
        updatePalette();
      });
      input.addEventListener("change", () => renderArtwork());
      return li;
    }),
  );
}

// --- Decal placement -----------------------------------------------------------------------

function basis() {
  const a = (decal.angle * Math.PI) / 180;
  const U = decal.U0.clone().multiplyScalar(Math.cos(a)).addScaledVector(decal.V0, Math.sin(a));
  const V = decal.V0.clone().multiplyScalar(Math.cos(a)).addScaledVector(decal.U0, -Math.sin(a));
  if (decal.mirror) U.negate();
  return { U, V };
}

function heightOf(size) {
  return art ? (size * art.viewBox[3]) / art.viewBox[2] : size;
}

// Move the decal to point/normal. fresh: pick "up" anew (world Z, or the screen's up on
// horizontal faces); otherwise carry the current up direction along.
function placeAt(point, normal, fresh) {
  decal.C.copy(point);
  decal.N.copy(normal).normalize();
  let ref;
  if (fresh) {
    ref = Math.abs(decal.N.z) < 0.95 ? new THREE.Vector3(0, 0, 1) : new THREE.Vector3(0, 1, 0).applyQuaternion(camera.quaternion);
  } else ref = decal.V0.clone();
  ref.addScaledVector(decal.N, -ref.dot(decal.N));
  if (ref.lengthSq() < 1e-8) ref = new THREE.Vector3(1, 0, 0).addScaledVector(decal.N, -decal.N.x);
  decal.V0.copy(ref.normalize());
  decal.U0.crossVectors(decal.V0, decal.N).normalize();
  decal.placed = true;
  updateDecalUniforms();
  updateButtons();
}

function updateDecalUniforms() {
  const on = !!(art && decal.placed && mesh);
  uniforms.uDecalOn.value = on;
  frame.visible = on;
  if (on) {
    const { U, V } = basis();
    uniforms.uU.value.copy(U);
    uniforms.uV.value.copy(V);
    uniforms.uK.value = art.viewBox[2] / decal.size;
    uniforms.uVB.value.set(...art.viewBox);
    uniforms.uDepth.value = decal.depth;
    uniforms.uCosMin.value = Math.cos((decal.maxAngle * Math.PI) / 180);
    const w = decal.size / 2, h = heightOf(decal.size) / 2;
    const pts = [[-w, h], [w, h], [w, -h], [-w, -h]].map(([a, b]) => decal.C.clone().addScaledVector(U, a).addScaledVector(V, b));
    frame.geometry.dispose();
    frame.geometry = new THREE.BufferGeometry().setFromPoints(pts);
  }
  requestRender();
}

const raycaster = new THREE.Raycaster();
function pick(event) {
  if (!model.visible) return null;
  const r = renderer.domElement.getBoundingClientRect();
  const ndc = new THREE.Vector2(((event.clientX - r.left) / r.width) * 2 - 1, -((event.clientY - r.top) / r.height) * 2 + 1);
  raycaster.setFromCamera(ndc, camera);
  const hit = raycaster.intersectObject(model, false)[0];
  if (!hit) return null;
  const n = model.geometry.getAttribute("aFaceN");
  const normal = new THREE.Vector3().fromBufferAttribute(n, hit.face.a);
  // Clicked from behind (inside a hollow part): use the side facing the camera.
  if (normal.dot(raycaster.ray.direction) > 0) normal.negate();
  return { point: hit.point, normal };
}

function onDecal(hit) {
  if (!decal.placed || !art || !hit) return false;
  const { U, V } = basis();
  const d = hit.point.clone().sub(decal.C);
  return Math.abs(d.dot(U)) <= decal.size / 2 && Math.abs(d.dot(V)) <= heightOf(decal.size) / 2 && Math.abs(d.dot(decal.N)) <= decal.depth;
}

let drag = null;  // {id} while moving the decal
let down = null;  // pointerdown position for click detection
const canvas = renderer.domElement;
canvas.addEventListener(
  "pointerdown",
  (e) => {
    if (e.button !== 0) return;
    down = { x: e.clientX, y: e.clientY };
    if (!art || !mesh) return;
    const hit = pick(e);
    if (onDecal(hit)) {
      drag = { id: e.pointerId };
      canvas.setPointerCapture(e.pointerId);
      e.stopImmediatePropagation();  // not an orbit
      canvas.style.cursor = "grabbing";
    }
  },
  { capture: true },
);
let moveQueued = null;
canvas.addEventListener("pointermove", (e) => {
  if (!art || !mesh) return;
  const first = !moveQueued;
  moveQueued = e;
  if (!first) return;
  requestAnimationFrame(() => {
    const ev = moveQueued;
    moveQueued = null;
    const hit = pick(ev);
    if (drag) {
      if (hit) placeAt(hit.point, hit.normal, false);
    } else if (!ev.buttons) canvas.style.cursor = onDecal(hit) ? "grab" : hit ? "crosshair" : "";
  });
});
canvas.addEventListener("pointerup", (e) => {
  if (drag) {
    drag = null;
    canvas.style.cursor = "grab";
    return;
  }
  if (e.button !== 0 || !down || Math.hypot(e.clientX - down.x, e.clientY - down.y) > 4) return;
  if (!art || !mesh) return;
  const hit = pick(e);
  if (hit) {
    placeAt(hit.point, hit.normal, true);
    status("Drag the artwork to move it, then Apply paint.");
  }
});

// Turn the decal to face the camera (projects straight along the view).
function faceCamera() {
  if (!decal.placed) return;
  const dir = camera.getWorldDirection(new THREE.Vector3()).negate();
  decal.N.copy(dir);
  decal.V0.copy(new THREE.Vector3(0, 1, 0).applyQuaternion(camera.quaternion));
  placeAt(decal.C.clone(), dir, false);
}

// --- Controls ------------------------------------------------------------------------------

const sliders = [
  ["size", "dsize", "dsizen"],
  ["angle", "drot", "drotn"],
  ["depth", "ddepth", "ddepthn"],
  ["maxAngle", "dmax", "dmaxn"],
];
for (const [key, range, num] of sliders) {
  const onInput = (src) => {
    const v = Number(src.value);
    if (!Number.isFinite(v)) return;
    decal[key] = v;
    if (src.id === range) $(num).value = v;
    else $(range).value = v;
    updateDecalUniforms();
  };
  $(range).addEventListener("input", () => onInput($(range)));
  $(num).addEventListener("input", () => onInput($(num)));
}
function syncControls() {
  if (mesh) {
    const s = model.geometry.boundingBox.getSize(new THREE.Vector3());
    const big = Math.ceil(Math.max(s.x, s.y, s.z) * 1.5);
    $("dsize").max = Math.max(50, big);
    $("ddepth").max = Math.max(20, big);
  }
  for (const [key, range, num] of sliders) {
    $(range).value = decal[key];
    $(num).value = decal[key];
  }
  $("dmirror").checked = decal.mirror;
}
$("dmirror").addEventListener("change", () => {
  decal.mirror = $("dmirror").checked;
  updateDecalUniforms();
});
$("faceview").addEventListener("click", faceCamera);

function updateButtons() {
  $("applypaint").disabled = !(mesh && art && decal.placed);
  $("faceview").disabled = !(mesh && art && decal.placed);
  $("undo3d").disabled = !history.length;
  $("export3mf").disabled = !mesh;
  $("usevector").disabled = !svgSource;
}

// Returns true when the paint was baked into the mesh.
async function applyPaint() {
  if (!mesh || !art || !decal.placed) return false;
  const map = new Map(art.colors.map((c) => [c.hex, c.fil]));
  const paths = art.paths.filter((p) => map.get(p.hex) > 0).map((p) => ({ fil: map.get(p.hex), rule: p.rule, rings: p.rings }));
  if (!paths.length) {
    status("Every color is set to Don't paint.", true);
    return false;
  }
  const { U, V } = basis();
  const v3 = (v) => [v.x, v.y, v.z];
  try {
    busy("Painting…");
    const out = await call({
      type: "bake",
      pos: mesh.pos,
      tri: mesh.tri,
      fil: mesh.fil,
      decal: {
        C: v3(decal.C), U: v3(U), V: v3(V), N: v3(decal.N),
        size: decal.size, depth: decal.depth, cosMin: Math.cos((decal.maxAngle * Math.PI) / 180),
      },
      art: { key: `${art.id}:${art.colors.map((c) => c.fil).join(",")}`, viewBox: art.viewBox, paths },
    });
    history.push(mesh);
    if (history.length > 20) history.shift();
    mesh = { pos: out.pos, tri: out.tri, fil: out.fil };
    decal.placed = false;
    updateDecalUniforms();
    buildGeometry();
    renderFilaments();
    const s = out.stats;
    status(s.split || s.candidates ? `Painted (${(mesh.tri.length / 3).toLocaleString()} triangles). Click to place it again, or export.` : "Nothing was painted: the artwork is not on the surface here.");
    return true;
  } catch (err) {
    console.error(err);
    status(`Painting failed: ${err.message}`, true);
    return false;
  } finally {
    busy(null);
    updateButtons();
  }
}
$("applypaint").addEventListener("click", applyPaint);

function undoPaint() {
  if (!history.length) return;
  mesh = history.pop();
  buildGeometry();
  renderFilaments();
  updateButtons();
  status("Undone.");
}
$("undo3d").addEventListener("click", undoPaint);
document.addEventListener("keydown", (e) => {
  if ($("studio").hidden || !(e.ctrlKey || e.metaKey) || e.key.toLowerCase() !== "z" || e.target.closest("input, select")) return;
  e.preventDefault();
  undoPaint();
});

let bambuTemplate = null;
const loadBambuTemplate = async () =>
  (bambuTemplate ??= await fetch(new URL("./bambu-p1s.json", import.meta.url)).then((r) => {
    if (!r.ok) throw new Error("Bambu settings could not be loaded.");
    return r.json();
  }));

$("slicer").value = localStorage.getItem("vectorizer.slicer") || "bambu";
$("slicer").addEventListener("change", () => localStorage.setItem("vectorizer.slicer", $("slicer").value));

$("export3mf").addEventListener("click", async () => {
  if (!mesh) return;
  // The placed artwork is only a preview until it is applied; export what the viewport shows.
  if (art && decal.placed && !(await applyPaint())) return;
  const layout = $("slicer").value;
  busy("Writing 3MF…");
  try {
    const bambu = layout === "bambu" ? await loadBambuTemplate() : null;
    await new Promise((r) => setTimeout(r, 30));
    // Every filament up to the highest one used, so the numbers match the slicer's.
    const count = Math.max(1, ...mesh.fil);
    const fils = filaments.slice(0, count);
    const data = build3mf(mesh, { name: modelName, filaments: fils, layout, bambu });
    const a = document.createElement("a");
    a.href = URL.createObjectURL(new Blob([data], { type: "model/3mf" }));
    a.download = `${modelName}-painted.3mf`;
    a.click();
    setTimeout(() => URL.revokeObjectURL(a.href), 2000);
    const list = fils.map((h, i) => `${i + 1} = ${h}`).join(", ");
    status(layout === "bambu"
      ? `Exported a Bambu project with ${count} filaments (${list}), set up for a P1S. Change the printer or filament types in the slicer if needed.`
      : `Exported. In the slicer, set up ${count} filaments: ${list}.`);
  } catch (err) {
    console.error(err);
    status(`Export failed: ${err.message}`, true);
  } finally {
    busy(null);
  }
});

// --- Files -----------------------------------------------------------------------------------

$("openmodel").addEventListener("click", () => $("modelfile").click());
$("modelfile").addEventListener("change", () => {
  const f = $("modelfile").files[0];
  $("modelfile").value = "";
  if (f) loadModel(f);
});
$("opensvg").addEventListener("click", () => $("svgfile").click());
$("svgfile").addEventListener("change", async () => {
  const f = $("svgfile").files[0];
  $("svgfile").value = "";
  if (f) setArt(await f.text(), f.name);
});
$("usevector").addEventListener("click", async () => {
  if (!svgSource) return;
  const got = await svgSource();
  if (got) setArt(got.svg, got.name);
  else status("Vectorize an image first (Vectorize tab).", true);
});

for (const t of ["dragenter", "dragover"])
  viewport.addEventListener(t, (e) => {
    e.preventDefault();
    viewport.classList.add("over");
  });
for (const t of ["dragleave", "drop"])
  viewport.addEventListener(t, (e) => {
    e.preventDefault();
    viewport.classList.remove("over");
  });
viewport.addEventListener("drop", async (e) => {
  for (const f of e.dataTransfer.files) {
    if (/\.svg$/i.test(f.name) || f.type === "image/svg+xml") setArt(await f.text(), f.name);
    else await loadModel(f);
  }
});

// --- API for the vectorizer -----------------------------------------------------------------

export function setSvgSource(fn) {
  svgSource = fn;
  updateButtons();
}
export function useSvg(svg, name) {
  setArt(svg, name);
}
export function shown() {
  requestRender();
}

// For tests (tests run in the page): the current mesh.
window.__studio = { get mesh() { return mesh; }, get filaments() { return filaments; }, decal, placeAt, applyPaint, loadModel, setArt, build3mf };

updatePalette();
syncControls();
renderFilaments();
updateButtons();
status("Open an STL or STEP model and choose the artwork.");
