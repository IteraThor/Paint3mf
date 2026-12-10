// Paint 3D: place artwork from a library on an STL / STEP model and export a multi-color 3MF.
//
// The model stays unpainted while you work. Each placement (a library artwork, where it sits on
// the model, its size and turn) is drawn over the model by an overlay of its own, projected the
// same way the bake projects it, so it can be moved, resized, hidden or removed at any time.
// Export bakes the visible placements in order (later ones paint over earlier ones): the geometry
// worker cuts the triangles along the artwork outlines and gives each piece its filament.
// A placement can also wrap around edges (unfold.js): then the overlay has a geometry of its own,
// the triangles it covers with their unfolded coordinates, and the bake gets the same coordinates.
//
// Filaments follow the artwork: each artwork color goes to a target (its own color, another
// filament's color, the model's base filament, or not painted), and the filaments are the base
// color plus every distinct target color of the visible placements.

import * as THREE from "three";
import { OrbitControls } from "../vendor/three/addons/OrbitControls.js";
import { STLLoader } from "../vendor/three/addons/STLLoader.js";
import { parseArt, drawArt } from "./art.js";
import { build3mf } from "./export3mf.js";
import { surface, unfold } from "./unfold.js";
import * as store from "./library-store.js";
import { toast, typing, prefs } from "../ui.js";

const $ = (id) => document.getElementById(id);
const MAX_FILAMENTS = 16;
const AMS_SLOTS = 4;
const TEX_SIZE = 2048;
const THUMB_SIZE = 160;

// --- State ---------------------------------------------------------------------------------

let mesh = null;  // {pos: Float64Array, tri: Uint32Array, fil: Uint8Array}, unpainted
let meshSurface = null;  // its neighbors and flat faces (unfold.js), made when something first wraps
let meshGen = 0;  // bumped for every model opened
let modelName = "model";
let baseColor = prefs.get("baseColor", "#d6d3cc");
// Library items: {id, name, svg, created, art (parseArt), map: {hex: 0 | "base" | "#rrggbb"} (only
// colors not painted in their own color), source (to edit it again in Vectorize, or null), rev
// (vectorizer revision it came from), version (bumped on every change), thumbUrl, texture}.
const library = [];
let selectedItemId = null;
let pendingPlace = null;  // an item to place as soon as a model is open
let pendingTiles = 0;  // images still being vectorized for the library
// Placements: {id, itemId, C, N, U0, V0 (Vector3), tri (the triangle C is on), angle, size, depth,
// maxAngle, mirror, wrap, hidden, overlay (Mesh), wrapped (unfold() result, see wrapOf)}, in paint
// order.
let placements = [];
let selectedId = null;
let placementSeq = 0;
let undoStack = [];
let redoStack = [];
// Set by the vectorizer (app.js), see connect().
let vector = { getSvg: async () => null, revision: () => 0, linkedId: () => null, link: () => {}, edit: () => {} };

// IT2 mode (#it2, it2/it2.js): textures made for a known part's areas instead of the library.
// Texture items are library items with preset: true (not saved, shown only in IT2 mode); a
// placement with an area (its id) sits exactly on that area and is not moved or resized by hand.
// An area holds one texture and, painted over it, one text (slot "text", its item textFor: the
// area's id; not a tile in the library).
let it2 = false;
const changeListeners = [];  // see onChange()
const notify = () => changeListeners.forEach((fn) => fn());
let areas = [];  // the model's areas: {id, name, kind: "ring", z, rIn, rOut}
let currentArea = null;

const byId = (id) => library.find((i) => i.id === id);
const selected = () => placements.find((p) => p.id === selectedId) || null;
const uid = () => (crypto.randomUUID ? crypto.randomUUID() : `${Date.now().toString(36)}${Math.random().toString(36).slice(2)}`);
const displayName = (name) => name.replace(/\.[^.]+$/, "") || "artwork";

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

const VERTEX = /* glsl */ `
  attribute vec3 aFaceN;
  varying vec3 vPos;
  varying vec3 vN;
  #ifdef WRAP
  attribute vec2 aUV;
  varying vec2 vUV;
  #endif
  void main() {
    vPos = position;
    vN = aFaceN;
    #ifdef WRAP
    vUV = aUV;
    #endif
    gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
  }`;
const LIGHT = /* glsl */ `
  float shade(vec3 n, vec3 p) { return 0.38 + 0.62 * abs(dot(n, normalize(uCam - p))); }`;

const baseMaterial = new THREE.ShaderMaterial({
  uniforms: { uBase: { value: new THREE.Color(baseColor) }, uCam: { value: camera.position } },
  vertexShader: VERTEX,
  fragmentShader: /* glsl */ `
    uniform vec3 uBase;
    uniform vec3 uCam;
    varying vec3 vPos;
    varying vec3 vN;
    ${LIGHT}
    void main() {
      gl_FragColor = vec4(uBase * shade(normalize(vN), vPos), 1.0);
      #include <colorspace_fragment>
    }`,
});

// One per placement: the artwork where it lands on the surface, nothing elsewhere. Same
// projection as the bake (geometry-worker.js); wrapped (WRAP), the unfolded coordinates come with
// the triangles.
const OVERLAY = /* glsl */ `
  uniform vec3 uCam, uC, uU, uV, uN;
  uniform float uK, uDepth, uCosMin;
  uniform vec4 uVB;
  uniform sampler2D uTex;
  varying vec3 vPos;
  varying vec3 vN;
  #ifdef WRAP
  varying vec2 vUV;
  #endif
  ${LIGHT}
  void main() {
    vec3 n = normalize(vN);
    #ifdef WRAP
    vec2 uv = vUV;
    #else
    vec3 d = vPos - uC;
    if (dot(n, uN) < uCosMin || abs(dot(d, uN)) > uDepth) discard;
    float x = uVB.z * 0.5 + dot(d, uU) * uK;
    float y = uVB.w * 0.5 - dot(d, uV) * uK;
    vec2 uv = vec2(x / uVB.z, 1.0 - y / uVB.w);
    #endif
    if (uv.x < 0.0 || uv.x > 1.0 || uv.y < 0.0 || uv.y > 1.0) discard;
    vec4 t = texture2D(uTex, uv);
    if (t.a < 0.004) discard;
    gl_FragColor = vec4(t.rgb * shade(n, vPos), t.a);
    #include <colorspace_fragment>
  }`;

const model = new THREE.Mesh(new THREE.BufferGeometry(), baseMaterial);
model.visible = false;
scene.add(model);

const placeholder = new THREE.DataTexture(new Uint8Array(4), 1, 1);
placeholder.needsUpdate = true;

const frameMat = new THREE.LineBasicMaterial({ color: 0xe8590c, depthTest: false, transparent: true, opacity: 0.9 });
const frame = new THREE.LineLoop(new THREE.BufferGeometry(), frameMat);
frame.renderOrder = 1000;
frame.visible = false;
scene.add(frame);
// Wrapped, the flat frame (which the handles sit on) is drawn faintly next to the outline on the surface.
const frameFaintMat = new THREE.LineBasicMaterial({ color: 0xe8590c, depthTest: false, transparent: true, opacity: 0.35 });
// The outline of a wrapped placement, drawn on the surface.
const wrapFrame = new THREE.LineSegments(new THREE.BufferGeometry(), frameMat);
wrapFrame.renderOrder = 1000;
wrapFrame.visible = false;
scene.add(wrapFrame);

let renderQueued = false;
function requestRender() {
  if (renderQueued) return;
  renderQueued = true;
  requestAnimationFrame(() => {
    renderQueued = false;
    renderer.render(scene, camera);
    updateGizmo();
  });
}

const view = { w: 1, h: 1 };  // the 3D view's size in CSS pixels
new ResizeObserver(() => {
  const w = viewport.clientWidth, h = viewport.clientHeight;
  if (!w || !h) return;
  view.w = w;
  view.h = h;
  renderer.setSize(w, h);
  camera.aspect = w / h;
  camera.updateProjectionMatrix();
  requestRender();
}).observe(viewport);

// Non-indexed render geometry with flat face normals.
function buildGeometry() {
  const { pos, tri } = mesh;
  const nt = tri.length / 3;
  const P = new Float32Array(nt * 9), N = new Float32Array(nt * 9);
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
    }
  }
  const g = new THREE.BufferGeometry();
  g.setAttribute("position", new THREE.BufferAttribute(P, 3));
  g.setAttribute("aFaceN", new THREE.BufferAttribute(N, 3));
  g.computeBoundingBox();
  g.computeBoundingSphere();
  model.geometry.dispose();
  model.geometry = g;
  model.visible = true;
  for (const p of placements) if (!p.wrap) p.overlay.geometry = g;
  requestRender();
}

function fitCamera() {
  if (!mesh) return;
  const box = model.geometry.boundingBox;
  const size = box.getSize(new THREE.Vector3());
  const center = box.getCenter(new THREE.Vector3());
  const r = Math.max(size.x, size.y, size.z, 1);
  controls.target.copy(center);
  // IT2 parts (flat rings): from above, tipped 20° toward the front, +Y up on screen.
  // Far enough that the part takes about two thirds of the view's height or width, whichever is less.
  if (it2) {
    const tanV = Math.tan(THREE.MathUtils.degToRad(camera.fov / 2)), tanH = tanV * camera.aspect;
    const dist = (Math.max(size.x, size.y) * 0.76) / Math.min(tanV, tanH);
    camera.position.copy(center).add(new THREE.Vector3(0, -0.34, 0.94).multiplyScalar(dist));
  }
  else camera.position.copy(center).add(new THREE.Vector3(0.9, -1.25, 0.85).multiplyScalar(r * 1.35));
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

// A message stays for a while; otherwise the status line shows what to do next.
let sayUntil = 0;
function say(text, error = false) {
  const el = $("studiostatus");
  el.textContent = text;
  el.classList.toggle("error", error);
  sayUntil = performance.now() + (error ? 8000 : 5000);
}
function showHint() {
  if (performance.now() < sayUntil) return;
  const el = $("studiostatus");
  el.classList.remove("error");
  el.textContent = !mesh ? ""
    : it2 ? (selected()?.slot === "text" ? "Turn the text with the Rotation slider or Q / E. Change it under Text." : selected()?.area ? "Turn it with the Rotation slider or Q / E. Pick another texture to swap it." : `Pick a texture for the ${currentArea?.name.toLowerCase() || "part"}.`)
    : !library.length && !pendingTiles ? "Add artwork: use Add to Paint 3D in Vectorize, or drop images or SVGs here."
    : !placements.length ? "Drag artwork from the library onto the model, or double-click it."
    : selected() ? "Drag to move it (Shift: stay on its plane), a corner to resize it, the round handle to turn it. Del: remove."
    : "Click artwork on the model to change it. Export when it looks right.";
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

// turn: degrees to turn the model clockwise seen from above, about its center (IT2 parts).
async function loadModel(file, turn = 0) {
  const ext = (file.name.match(/\.([^.]+)$/) || [])[1]?.toLowerCase();
  if (!["stl", "step", "stp"].includes(ext)) {
    toast("Please choose an STL or STEP (.step, .stp) file.", { error: true });
    return;
  }
  if (placements.length && !confirm(`Open another model? The ${placements.length} artwork placement${placements.length === 1 ? " is" : "s are"} removed (the library stays).`)) return;
  try {
    busy(ext === "stl" ? "Reading STL…" : "Reading STEP (the first time loads a 7 MB reader)…");
    const buffer = await file.arrayBuffer();
    let soup;
    if (ext === "stl") soup = new Float32Array(new STLLoader().parse(buffer).getAttribute("position").array);
    else soup = await readStep(buffer);
    if (!soup.length) throw new Error("The file has no triangles.");
    busy("Preparing mesh…");
    const { pos, tri, repaired } = await call({ type: "weld", positions: soup }, [soup.buffer]);
    // On the plate: centered in X/Y, bottom at Z = 0.
    const min = [Infinity, Infinity, Infinity], max = [-Infinity, -Infinity, -Infinity];
    for (let i = 0; i < pos.length; i++) {
      const k = i % 3;
      if (pos[i] < min[k]) min[k] = pos[i];
      if (pos[i] > max[k]) max[k] = pos[i];
    }
    const shift = [-(min[0] + max[0]) / 2, -(min[1] + max[1]) / 2, -min[2]];
    for (let i = 0; i < pos.length; i++) pos[i] += shift[i % 3];
    if (turn) {
      const c = Math.cos((turn * Math.PI) / 180), s = Math.sin((turn * Math.PI) / 180);
      for (let i = 0; i < pos.length; i += 3) {
        const x = pos[i], y = pos[i + 1];
        pos[i] = x * c + y * s;
        pos[i + 1] = y * c - x * s;
      }
    }
    mesh = { pos, tri, fil: new Uint8Array(tri.length / 3).fill(1) };
    meshSurface = null;
    meshGen++;
    modelName = file.name.replace(/\.[^.]+$/, "") || "model";
    for (const p of placements) disposePlacement(p);
    placements = [];
    selectedId = null;
    undoStack = [];
    redoStack = [];
    const dims = [0, 1, 2].map((k) => (max[k] - min[k]).toFixed(1)).join(" × ");
    $("modelname").textContent = file.name;
    $("modelname").title = file.name;
    $("modelinfo").textContent = `${(tri.length / 3).toLocaleString()} triangles · ${dims} mm`;
    $("openmodel").textContent = "Replace model…";
    $("viewdrop").hidden = true;
    buildGeometry();
    fitCamera();
    syncSliderRanges();
    refresh();
    // Defects of the file itself, which the slicer would report as non-manifold or open edges.
    const plural = (n, word) => `${n} ${word}${n === 1 ? "" : "s"}`;
    const fixed = [];
    if (repaired.mirrored + repaired.duplicate) fixed.push(`removed ${plural(repaired.mirrored + repaired.duplicate, "overlapping face")}`);
    if (repaired.holes) fixed.push(`closed ${plural(repaired.holes, "small hole")}`);
    if (fixed.length) toast(`Repaired the model: ${fixed.join(", ")}.`);
    if (repaired.open) toast(`The model has ${plural(repaired.open, "hole")} that could not be closed: the slicer may report open edges.`, { error: true });
    const waiting = pendingPlace && byId(pendingPlace);
    pendingPlace = null;
    if (waiting) placeItem(waiting);
  } catch (err) {
    console.error(err);
    say(`Could not load the model: ${err.message}`, true);
  } finally {
    busy(null);
    updateButtons();
  }
}

// --- Library -------------------------------------------------------------------------------

const target = (item, hex) => item.map[hex] ?? hex;
const colorOf = (item) => (hex) => {
  const t = target(item, hex);
  return t === 0 ? null : t === "base" ? baseColor : t;
};

function drawThumb(item) {
  item.thumbUrl = drawArt(item.thumbArt || item.art, colorOf(item), THUMB_SIZE).toDataURL();
}

// The big texture an overlay samples; only items on the model have one.
function ensureTexture(item) {
  if (item.texture) return item.texture;
  // texts: finer, small letters on a whole ring
  const tex = new THREE.CanvasTexture(drawArt(item.art, colorOf(item), item.textFor ? 2 * TEX_SIZE : TEX_SIZE));
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.anisotropy = 4;
  item.texture = tex;
  return tex;
}
function redrawItem(item) {
  drawThumb(item);
  if (item.texture) {
    item.texture.dispose();
    item.texture = null;
  }
  if (placements.some((p) => p.itemId === item.id)) {
    ensureTexture(item);
    for (const p of placements) if (p.itemId === item.id) updateOverlay(p);
  }
  requestRender();
}
function dropUnusedTextures() {
  for (const item of library)
    if (item.texture && !placements.some((p) => p.itemId === item.id)) {
      item.texture.dispose();
      item.texture = null;
    }
}

function persist(item) {
  if (item.preset) return;
  store.save({ id: item.id, name: item.name, svg: item.svg, created: item.created, map: item.map, source: item.source });
}

// Adds an artwork to the library. place: also put it on the model (at the client point `at` when
// that is on the model, else where the view looks; or as soon as a model is open). link: the
// vectorizer keeps editing it (edits there update it).
export function addArtwork({ name, svg, source = null, rev = 0 }, { place = false, at = null, link = false } = {}) {
  let art;
  try {
    art = parseArt(svg, name);
  } catch (err) {
    toast(`Could not use ${name}: ${err.message}`, { error: true });
    return null;
  }
  const item = { id: uid(), name: displayName(name), svg, created: Date.now(), art, map: {}, source, rev, version: 1, thumbUrl: "", texture: null };
  drawThumb(item);
  library.push(item);
  persist(item);
  if (link) vector.link(item.id);
  selectedItemId = item.id;
  flashTile(item.id);
  refresh();
  if (place) {
    if (mesh) placeItem(item, { at });
    else pendingPlace = item.id;
  }
  return item;
}

// The vectorizer's result changed: the item takes the new artwork, keeping its color choices.
function updateItem(item, got) {
  let art;
  try {
    art = parseArt(got.svg, got.name);
  } catch (err) {
    toast(`Could not update ${item.name}: ${err.message}`, { error: true });
    return;
  }
  const map = {};
  for (const c of art.colors) if (item.map[c.hex] !== undefined) map[c.hex] = item.map[c.hex];
  Object.assign(item, { svg: got.svg, art, map, rev: got.rev, source: got.source ?? item.source, version: item.version + 1 });
  redrawItem(item);
  persist(item);
  refresh();
}

function deleteItem(item) {
  const uses = placements.filter((p) => p.itemId === item.id).length;
  if (uses && !confirm(`Delete "${item.name}" from the library? It is also taken off the model (${uses}×).`)) return;
  for (const p of placements.filter((q) => q.itemId === item.id)) disposePlacement(p);
  placements = placements.filter((p) => p.itemId !== item.id);
  // Undo must not bring back placements of an artwork that is gone.
  const keep = (snap) => snap.filter((s) => s.itemId !== item.id);
  undoStack = undoStack.map(keep);
  redoStack = redoStack.map(keep);
  if (!placements.some((p) => p.id === selectedId)) selectedId = null;
  library.splice(library.indexOf(item), 1);
  item.texture?.dispose();
  store.remove(item.id);
  if (vector.linkedId() === item.id) vector.link(null);
  if (selectedItemId === item.id) selectedItemId = null;
  if (pendingPlace === item.id) pendingPlace = null;
  refresh();
}

function selectItem(id) {
  selectedItemId = id;
  renderLibrary();
}

// A tile that just arrived (or was just used) glows for a moment so the eye finds it. The library
// is redrawn often; the animation goes on where it was (negative delay) instead of restarting.
const FLASH_MS = 1400;
let flash = { id: null, at: 0 };
function flashTile(id) {
  flash = { id, at: performance.now() };
}

// Placeholder tiles while images are being vectorized for the library; text: the first one's.
let pendingText = "";
export function setPending(n, text = "Vectorizing…") {
  if (n === pendingTiles && text !== pendingText) {
    pendingText = text;
    const first = $("libgrid").querySelector(".tile.busy .tname");
    if (first) first.textContent = text;
    return;
  }
  pendingTiles = n;
  pendingText = text;
  renderLibrary();
  showHint();
}

const foldedGroups = new Set();  // texture groups folded away

function renderLibrary() {
  const shown = library.filter((item) => !!item.preset === it2 && !item.textFor);
  const tiles = [];
  shown.forEach((item, i) => {
    // Textures: a heading where a group starts; click it to fold the group away.
    if (item.preset && item.group && item.group !== shown[i - 1]?.group) {
      const h = document.createElement("button");
      h.type = "button";
      h.className = "libgroup";
      h.setAttribute("aria-expanded", String(!foldedGroups.has(item.group)));
      h.textContent = `${item.group} (${shown.filter((x) => x.group === item.group).length})`;
      h.addEventListener("click", () => {
        if (!foldedGroups.delete(item.group)) foldedGroups.add(item.group);
        renderLibrary();
      });
      tiles.push(h);
    }
    if (!(item.preset && foldedGroups.has(item.group))) tiles.push(libTile(item));
  });
  for (let i = 0; i < pendingTiles; i++) {
    const b = document.createElement("div");
    b.className = "tile busy";
    b.innerHTML = `<span class="thumb checker"><span class="spinner"></span></span><span class="tname"></span>`;
    b.querySelector(".tname").textContent = i ? "Waiting…" : pendingText;
    tiles.push(b);
  }
  $("libgrid").replaceChildren(...tiles, $("libadd"));
  $("libcount").textContent = shown.length ? String(shown.length) : "";
  renderDetail();
}

function libTile(item) {
  const uses = placements.filter((p) => p.itemId === item.id).length;
  const b = document.createElement("button");
  b.type = "button";
  b.className = `tile${item.id === selectedItemId ? " on" : ""}`;
  b.title = item.preset ? `${item.name}: click to put it on the ${currentArea?.name.toLowerCase() || "part"}` : `${item.name}: drag onto the model, or double-click`;
  b.innerHTML = `<span class="thumb checker"><img alt="" draggable="false"></span><span class="tname"></span>${uses ? `<span class="uses" title="On the model ${uses}×">${uses}</span>` : ""}`;
  b.querySelector("img").src = item.thumbUrl;
  b.querySelector(".tname").textContent = item.name;
  const since = performance.now() - flash.at;
  if (item.id === flash.id && since < FLASH_MS) {
    b.classList.add("flash");
    b.style.animationDelay = `${-since}ms`;
  }
  if (item.preset) {
    // A texture is shown on the part's color, the way it looks on the model.
    const thumb = b.querySelector(".thumb");
    thumb.classList.remove("checker");
    thumb.style.background = baseColor;
    b.addEventListener("click", () => applyToArea(item));
    return b;
  }
  b.addEventListener("click", () => selectItem(item.id));
  b.addEventListener("dblclick", () => placeItem(item));
  b.addEventListener("pointerdown", (e) => startTileDrag(e, item));
  return b;
}

function renderDetail() {
  const item = byId(selectedItemId);
  $("libdetail").hidden = !item;
  if (!item) return;
  const uses = placements.filter((p) => p.itemId === item.id).length;
  $("libname").textContent = item.name;
  $("libname").title = item.name;
  $("libuses").textContent = uses ? `on the model ${uses}×` : "not on the model";
  $("libedit").hidden = !item.source;
  $("libplace").disabled = !mesh;
  const list = filamentList();
  $("artcolors").replaceChildren(
    ...item.art.colors.map((c) => {
      const t = target(item, c.hex);
      const li = document.createElement("li");
      const opts = [[0, "Don't paint"], ["base", "Filament 1 (model)"]];
      list.slice(1).forEach((hex, i) => opts.push([hex, `Filament ${i + 2}`]));
      if (!list.includes(c.hex)) opts.push([c.hex, "New filament"]);
      if (t !== 0 && t !== "base" && t !== c.hex && !list.includes(t)) opts.push([t, `New filament ${t}`]);
      li.innerHTML = `
        <span class="swatch" title="Color in the artwork"></span>
        <span class="hex">${c.hex}</span>
        <span class="arrow" aria-hidden="true">→</span>
        <span class="swatch target" title="Filament color"></span>
        <select aria-label="Filament for ${c.hex}"></select>`;
      li.querySelector(".swatch").style.background = c.hex;
      const sw = li.querySelector(".target");
      const shown = colorOf(item)(c.hex);
      sw.style.background = shown || "transparent";
      sw.classList.toggle("none", !shown);
      const sel = li.querySelector("select");
      for (const [value, label] of opts) sel.add(new Option(label, String(value)));
      sel.value = String(t);
      sel.addEventListener("change", () => {
        const v = sel.value === "0" ? 0 : sel.value;
        if (v === c.hex) delete item.map[c.hex];
        else item.map[c.hex] = v;
        item.version++;
        redrawItem(item);
        persist(item);
        refresh();
      });
      return li;
    }),
  );
}

$("libadd").addEventListener("click", () => $("libfile").click());
$("libfile").addEventListener("change", () => {
  const files = [...$("libfile").files];
  $("libfile").value = "";
  if (files.length) vector.addFiles(files);
});
$("libplace").addEventListener("click", () => {
  const item = byId(selectedItemId);
  if (item) placeItem(item);
});
$("libedit").addEventListener("click", () => {
  const item = byId(selectedItemId);
  if (item?.source) vector.edit(item);
});
$("libdelete").addEventListener("click", () => {
  const item = byId(selectedItemId);
  if (item) deleteItem(item);
});

async function loadLibrary() {
  const records = await store.loadAll();
  const loaded = [];
  for (const r of records.sort((a, b) => a.created - b.created)) {
    if (library.some((i) => i.id === r.id)) continue;
    try {
      const item = { ...r, map: r.map || {}, source: r.source || null, art: parseArt(r.svg, r.name), rev: 0, version: 1, thumbUrl: "", texture: null };
      drawThumb(item);
      loaded.push(item);
    } catch (err) {
      console.warn("Library item skipped:", r.name, err);
    }
  }
  library.unshift(...loaded);
  refresh();
}

// --- Filaments -------------------------------------------------------------------------------

function filamentList() {
  const list = [baseColor];
  for (const p of placements) {
    if (p.hidden) continue;
    const item = byId(p.itemId);
    for (const c of item.art.colors) {
      const t = target(item, c.hex);
      if (t && t !== "base" && !list.includes(t)) list.push(t);
    }
  }
  return list;
}
const filNumber = (item, hex, list) => {
  const t = target(item, hex);
  return t === 0 ? 0 : t === "base" ? 1 : list.indexOf(t) + 1;
};

// A filament's color changed: every artwork color going to it follows.
function recolorFilament(index, from, to) {
  if (index === 0) {
    baseColor = to;
    baseMaterial.uniforms.uBase.value.set(to);
    prefs.set("baseColor", to);
    for (const item of library) if (Object.values(item.map).includes("base")) redrawItem(item);
  } else {
    for (const item of library) {
      let hit = false;
      for (const c of item.art.colors)
        if (target(item, c.hex) === from) {
          item.map[c.hex] = to;
          hit = true;
        }
      if (hit) {
        item.version++;
        redrawItem(item);
      }
    }
  }
  requestRender();
}

function renderFilaments() {
  const list = filamentList();
  $("filaments").replaceChildren(
    ...list.map((hex, i) => {
      const li = document.createElement("li");
      li.innerHTML = `
        <label class="swatch" title="Change this filament's color"><input type="color" value="${hex}"></label>
        <span>Filament ${i + 1}</span>
        <span class="dim">${i === 0 ? "model" : ""}</span>`;
      const sw = li.querySelector(".swatch");
      sw.style.background = hex;
      const input = li.querySelector("input");
      let from = hex, frame = 0;
      input.addEventListener("input", () => {
        cancelAnimationFrame(frame);
        frame = requestAnimationFrame(() => {
          const to = input.value.toLowerCase();
          if (to === from) return;
          recolorFilament(i, from, to);
          from = to;
          sw.style.background = to;
        });
      });
      input.addEventListener("change", () => {
        for (const item of library) persist(item);
        refresh();
      });
      return li;
    }),
  );
  $("filcount").textContent = `${list.length} in use`;
  $("amsnote").hidden = list.length <= AMS_SLOTS;
  $("amsnote").textContent = list.length > MAX_FILAMENTS
    ? `${list.length} filaments: the slicer takes at most ${MAX_FILAMENTS}. Select an artwork in the library and send some of its colors to an existing filament.`
    : `More than ${AMS_SLOTS} filaments: one AMS holds ${AMS_SLOTS}. To use fewer, select an artwork in the library and send some of its colors to an existing filament.`;
}

// --- Placements ------------------------------------------------------------------------------

function makeOverlay() {
  const material = new THREE.ShaderMaterial({
    uniforms: {
      uCam: { value: camera.position },
      uC: { value: new THREE.Vector3() },
      uU: { value: new THREE.Vector3() },
      uV: { value: new THREE.Vector3() },
      uN: { value: new THREE.Vector3() },
      uK: { value: 1 },
      uVB: { value: new THREE.Vector4(0, 0, 1, 1) },
      uDepth: { value: 1 },
      uCosMin: { value: 0 },
      uTex: { value: placeholder },
    },
    vertexShader: VERTEX,
    fragmentShader: OVERLAY,
    transparent: true,
    depthWrite: false,
    polygonOffset: true,
    polygonOffsetFactor: -1,
    polygonOffsetUnits: -4,
  });
  const m = new THREE.Mesh(model.geometry, material);
  scene.add(m);
  return m;
}

// A width that suits the model: 40% of its largest size, but no wider than 80% of its middle size
// (so a tall, narrow part gets artwork that fits across it). The same artwork again: its last size.
function sizeFor(item) {
  const last = placements.findLast((p) => p.itemId === item.id);
  if (last) return last.size;
  if (!mesh) return 40;
  const s = model.geometry.boundingBox.getSize(new THREE.Vector3());
  const [, mid, big] = [s.x, s.y, s.z].sort((a, b) => a - b);
  return Math.max(5, Math.round(Math.min(big * 0.4, mid * 0.8, 120)));
}

function newPlacement(item, src = null) {
  const v = (a, d) => new THREE.Vector3(...(a || d));
  const size = src?.size ?? sizeFor(item);
  const p = {
    id: src?.id ?? `p${++placementSeq}`,
    itemId: item.id,
    C: v(src?.C, [0, 0, 0]),
    N: v(src?.N, [0, 0, 1]),
    U0: v(src?.U0, [1, 0, 0]),
    V0: v(src?.V0, [0, 1, 0]),
    angle: src?.angle ?? 0,
    size,
    depth: src?.depth ?? Math.max(2, Math.round(size * 0.25)),
    maxAngle: src?.maxAngle ?? 75,
    mirror: src?.mirror ?? false,
    wrap: src?.wrap ?? false,
    flat: src?.flat ?? false,
    area: src?.area ?? null,
    slot: src?.slot ?? null,
    textId: src?.textId ?? null,
    tri: src?.tri ?? -1,
    hidden: src?.hidden ?? false,
    wrapped: null,
  };
  ensureTexture(item);
  p.overlay = makeOverlay();
  return p;
}

function disposePlacement(p) {
  scene.remove(p.overlay);
  p.overlay.material.dispose();
  if (p.overlay.geometry !== model.geometry) p.overlay.geometry.dispose();
}

function basis(p) {
  const a = (p.angle * Math.PI) / 180;
  const U = p.U0.clone().multiplyScalar(Math.cos(a)).addScaledVector(p.V0, Math.sin(a));
  const V = p.V0.clone().multiplyScalar(Math.cos(a)).addScaledVector(p.U0, -Math.sin(a));
  if (p.mirror) U.negate();
  return { U, V };
}

const heightOf = (p) => {
  const vb = byId(p.itemId).art.viewBox;
  return (p.size * vb[3]) / vb[2];
};

// Move a placement to point/normal (on triangle face, when known). fresh: pick "up" anew (world Z,
// or the screen's up on horizontal faces); otherwise carry its current up direction along.
function orient(p, point, normal, fresh, face = p.tri) {
  p.C.copy(point);
  p.tri = face;
  p.N.copy(normal).normalize();
  let ref;
  if (fresh) {
    ref = Math.abs(p.N.z) < 0.95 ? new THREE.Vector3(0, 0, 1) : new THREE.Vector3(0, 1, 0).applyQuaternion(camera.quaternion);
  } else ref = p.V0.clone();
  ref.addScaledVector(p.N, -ref.dot(p.N));
  if (ref.lengthSq() < 1e-8) ref = new THREE.Vector3(1, 0, 0).addScaledVector(p.N, -p.N.x);
  p.V0.copy(ref.normalize());
  p.U0.crossVectors(p.V0, p.N).normalize();
}

function updateOverlay(p) {
  const item = byId(p.itemId);
  const u = p.overlay.material.uniforms;
  const { U, V } = basis(p);
  u.uC.value.copy(p.C);
  u.uN.value.copy(p.N);
  u.uU.value.copy(U);
  u.uV.value.copy(V);
  u.uK.value = item.art.viewBox[2] / p.size;
  u.uVB.value.set(...item.art.viewBox);
  u.uDepth.value = p.depth;
  u.uCosMin.value = Math.cos((p.maxAngle * Math.PI) / 180);
  u.uTex.value = ensureTexture(item);
  syncWrap(p);
  p.overlay.visible = !!mesh && !p.hidden;
  if (p.id === selectedId) updateFrame();
  requestRender();
}

// Where a wrapped placement lands: unfold() from its center, done again when it moved or changed.
function wrapOf(p) {
  if (!(p.tri >= 0 && p.tri < mesh.tri.length / 3)) p.tri = nearestTriangle(p.C);
  const { U, V } = basis(p);
  const h = heightOf(p);
  const key = [meshGen, p.tri, ...p.C.toArray(), ...U.toArray(), ...V.toArray(), p.size, h].join(",");
  if (p.wrapped?.key === key) return p.wrapped;
  meshSurface ??= surface(mesh.pos, mesh.tri);
  const w = unfold(mesh.pos, mesh.tri, meshSurface, { C: p.C.toArray(), U: U.toArray(), V: V.toArray(), start: p.tri, w: p.size, h });
  w.key = key;
  p.wrapped = w;
  return w;
}

// The triangle nearest to a point (for a placement that does not know its own).
function nearestTriangle(point) {
  const { pos, tri } = mesh;
  const t3 = new THREE.Triangle(), q = new THREE.Vector3();
  let best = 0, bestD = Infinity;
  for (let t = 0; t < tri.length / 3; t++) {
    t3.a.fromArray(pos, 3 * tri[3 * t]);
    t3.b.fromArray(pos, 3 * tri[3 * t + 1]);
    t3.c.fromArray(pos, 3 * tri[3 * t + 2]);
    const d = t3.closestPointToPoint(point, q).distanceToSquared(point);
    if (d < bestD) (bestD = d), (best = t);
  }
  return best;
}

// A wrapped overlay draws only the triangles the artwork covers, with their unfolded coordinates;
// otherwise it shares the model's geometry and projects in the shader.
function syncWrap(p) {
  const mat = p.overlay.material;
  const on = p.wrap && !!mesh;
  if (!!mat.defines.WRAP !== on) {
    if (on) mat.defines.WRAP = 1;
    else delete mat.defines.WRAP;
    mat.needsUpdate = true;
  }
  if (!on) {
    if (p.overlay.geometry !== model.geometry) {
      p.overlay.geometry.dispose();
      p.overlay.geometry = model.geometry;
    }
    return;
  }
  if (p.hidden) return;
  const w = wrapOf(p);
  if (p.overlay.geometry.userData.wrapped === w) return;
  const { pos, tri } = mesh;
  const faceN = model.geometry.getAttribute("aFaceN").array;
  const n = w.tris.length, h = heightOf(p);
  const P = new Float32Array(9 * n), N = new Float32Array(9 * n), UV = new Float32Array(6 * n);
  for (let j = 0; j < n; j++) {
    const t = w.tris[j];
    for (let k = 0; k < 3; k++) {
      const v = tri[3 * t + k], o = 9 * j + 3 * k;
      for (let c = 0; c < 3; c++) {
        P[o + c] = pos[3 * v + c];
        N[o + c] = faceN[9 * t + 3 * k + c];
      }
      UV[6 * j + 2 * k] = 0.5 + w.ab[6 * j + 2 * k] / p.size;
      UV[6 * j + 2 * k + 1] = 0.5 + w.ab[6 * j + 2 * k + 1] / h;
    }
  }
  const g = new THREE.BufferGeometry();
  g.setAttribute("position", new THREE.BufferAttribute(P, 3));
  g.setAttribute("aFaceN", new THREE.BufferAttribute(N, 3));
  g.setAttribute("aUV", new THREE.BufferAttribute(UV, 2));
  g.computeBoundingSphere();
  g.userData.wrapped = w;
  if (p.overlay.geometry !== model.geometry) p.overlay.geometry.dispose();
  p.overlay.geometry = g;
}

function updateFrame() {
  const p = selected();
  const shown = !!(p && mesh && !p.hidden && !p.area);  // on an area the texture shows where it is
  frame.visible = shown;
  frame.material = shown && p.wrap ? frameFaintMat : frameMat;
  wrapFrame.visible = shown && p.wrap;
  if (frame.visible) {
    const { U, V } = basis(p);
    const w = p.size / 2, h = heightOf(p) / 2;
    const pts = [[-w, h], [w, h], [w, -h], [-w, -h]].map(([a, b]) => p.C.clone().addScaledVector(U, a).addScaledVector(V, b));
    frame.geometry.dispose();
    frame.geometry = new THREE.BufferGeometry().setFromPoints(pts);
  }
  if (wrapFrame.visible) {
    wrapFrame.geometry.dispose();
    wrapFrame.geometry = new THREE.BufferGeometry().setFromPoints(wrapOutline(p));
  }
  requestRender();
}

// A wrapped placement's outline on the surface: its four sides, cut into one piece per triangle
// they cross (pairs of points, for LineSegments).
function wrapOutline(p) {
  const w = wrapOf(p), { pos, tri } = mesh;
  const hw = p.size / 2, hh = heightOf(p) / 2;
  const sides = [[-hw, hh, hw, hh], [hw, hh, hw, -hh], [hw, -hh, -hw, -hh], [-hw, -hh, -hw, hh]];
  const pts = [];
  for (let j = 0; j < w.tris.length; j++) {
    const q = w.ab.subarray(6 * j, 6 * j + 6);
    const area = (q[2] - q[0]) * (q[5] - q[1]) - (q[4] - q[0]) * (q[3] - q[1]);
    if (!area) continue;
    const sg = Math.sign(area);
    for (const [ax, ay, bx, by] of sides) {
      // The part of the side inside the triangle: f(s) >= 0 for each of its edges.
      let s0 = 0, s1 = 1;
      for (let e = 0; e < 3 && s0 < s1; e++) {
        const px = q[2 * e], py = q[2 * e + 1], ex = q[(2 * e + 2) % 6] - px, ey = q[(2 * e + 3) % 6] - py;
        const f0 = sg * (ex * (ay - py) - ey * (ax - px)), df = sg * (ex * (by - ay) - ey * (bx - ax));
        if (df > 0) s0 = Math.max(s0, -f0 / df);
        else if (df < 0) s1 = Math.min(s1, -f0 / df);
        else if (f0 < 0) s1 = -1;
      }
      if (s1 - s0 < 1e-9) continue;
      for (const s of [s0, s1]) {
        const x = ax + s * (bx - ax) - q[0], y = ay + s * (by - ay) - q[1];
        const l1 = (x * (q[5] - q[1]) - (q[4] - q[0]) * y) / area, l2 = ((q[2] - q[0]) * y - x * (q[3] - q[1])) / area;
        const pt = new THREE.Vector3();
        [1 - l1 - l2, l1, l2].forEach((l, k) => pt.addScaledVector(new THREE.Vector3().fromArray(pos, 3 * tri[3 * (w.tris[j]) + k]), l));
        pts.push(pt);
      }
    }
  }
  return pts;
}

const raycaster = new THREE.Raycaster();
function pickNdc(x, y) {
  if (!model.visible) return null;
  camera.updateMatrixWorld();  // the camera may have moved since the last frame (fitCamera)
  raycaster.setFromCamera(new THREE.Vector2(x, y), camera);
  return hitInfo(raycaster.intersectObject(model, false)[0], raycaster.ray.direction);
}
function pickRay(origin, dir) {
  if (!model.visible) return null;
  raycaster.set(origin, dir);
  return hitInfo(raycaster.intersectObject(model, false)[0], dir);
}
function hitInfo(hit, dir) {
  if (!hit) return null;
  const normal = new THREE.Vector3().fromBufferAttribute(model.geometry.getAttribute("aFaceN"), hit.face.a);
  // Hit from behind (inside a hollow part): use the side facing the viewer.
  if (normal.dot(dir) > 0) normal.negate();
  return { point: hit.point, normal, face: hit.faceIndex };
}
function pickClient(x, y) {
  const r = renderer.domElement.getBoundingClientRect();
  if (x < r.left || x > r.right || y < r.top || y > r.bottom) return null;
  return pickNdc(((x - r.left) / r.width) * 2 - 1, -((y - r.top) / r.height) * 2 + 1);
}
// Where the view looks at the model.
function viewHit() {
  for (const [x, y] of [[0, 0], [0, 0.15], [0, -0.15], [0.15, 0], [-0.15, 0], [0, 0.3], [0, -0.3]]) {
    const hit = pickNdc(x, y);
    if (hit) return hit;
  }
  return null;
}

function onPlacement(p, hit) {
  if (!hit || p.hidden) return false;
  if (p.wrap) {
    const w = wrapOf(p);
    w.index ??= new Map(Array.from(w.tris, (t, j) => [t, j]));
    const j = w.index.get(hit.face);
    if (j === undefined) return false;
    const corner = (k) => new THREE.Vector3().fromArray(mesh.pos, 3 * mesh.tri[3 * hit.face + k]);
    const l = THREE.Triangle.getBarycoord(hit.point, corner(0), corner(1), corner(2), new THREE.Vector3());
    if (!l) return false;
    const a = l.x * w.ab[6 * j] + l.y * w.ab[6 * j + 2] + l.z * w.ab[6 * j + 4];
    const b = l.x * w.ab[6 * j + 1] + l.y * w.ab[6 * j + 3] + l.z * w.ab[6 * j + 5];
    return Math.abs(a) <= p.size / 2 && Math.abs(b) <= heightOf(p) / 2;
  }
  if (p.slot === "text") {
    // only where its letters are (the texture under it is clicked everywhere else)
    const cw = THREE.MathUtils.radToDeg(Math.atan2(hit.point.x, hit.point.y));  // clockwise from +Y
    const a = (p.mirror ? -1 : 1) * (cw + p.angle);
    return byId(p.itemId).cover.some(([a0, a1]) => ((((a - a0 + 1) % 360) + 360) % 360) <= a1 - a0 + 2);
  }
  const { U, V } = basis(p);
  const d = hit.point.clone().sub(p.C);
  return Math.abs(d.dot(U)) <= p.size / 2 && Math.abs(d.dot(V)) <= heightOf(p) / 2 && Math.abs(d.dot(p.N)) <= p.depth;
}
function placementAt(hit) {
  for (let i = placements.length - 1; i >= 0; i--) if (onPlacement(placements[i], hit)) return placements[i];
  return null;
}

// Puts an artwork on the model: at the client point `at` when that is on the model, else where
// the view looks. Returns the placement.
const NO_MODEL = "Open a model first: drop an STL or STEP file on the 3D view.";
const PLACED = "Placed. Drag it to move it, a corner to resize it, the round handle to turn it.";

export function placeItem(item, { at = null } = {}) {
  if (!mesh) {
    toast(NO_MODEL, { error: true });
    return null;
  }
  const hit = (at && pickClient(at.x, at.y)) || viewHit();
  if (!hit) {
    toast("Turn the model so you can see it, then try again.", { error: true });
    return null;
  }
  checkpoint();
  const p = newPlacement(item);
  orient(p, hit.point, hit.normal, true, hit.face);
  placements.push(p);
  selectedId = p.id;
  selectedItemId = item.id;
  refresh();
  say(PLACED);
  return p;
}

function select(id) {
  selectedId = id;
  const p = selected();
  if (p) selectedItemId = p.itemId;
  refresh();
}

function removePlacement(p) {
  checkpoint();
  disposePlacement(p);
  placements = placements.filter((q) => q !== p);
  if (selectedId === p.id) selectedId = null;
  dropUnusedTextures();
  refresh();
}

// A copy next to the original (moved sideways along the surface when there is room).
function duplicate(p) {
  checkpoint();
  const item = byId(p.itemId);
  const q = newPlacement(item, { ...snapshotOf(p), id: undefined });
  const { U } = basis(p);
  const off = p.C.clone().addScaledVector(U, p.size * 0.6).addScaledVector(p.N, p.depth);
  const hit = pickRay(off, p.N.clone().negate());
  if (hit) orient(q, hit.point, hit.normal, false, hit.face);
  placements.push(q);
  selectedId = q.id;
  refresh();
}

// --- Undo / redo (placements only) -----------------------------------------------------------

const snapshotOf = (p) => ({
  id: p.id, itemId: p.itemId, C: p.C.toArray(), N: p.N.toArray(), U0: p.U0.toArray(), V0: p.V0.toArray(),
  tri: p.tri, angle: p.angle, size: p.size, depth: p.depth, maxAngle: p.maxAngle, mirror: p.mirror, wrap: p.wrap,
  flat: p.flat, area: p.area, slot: p.slot, textId: p.textId, hidden: p.hidden,
});
let lastTag = null, lastTime = 0;
// Call before a change. Changes with the same tag in quick succession (a slider drag, scrolling,
// held keys) are one undo step.
function checkpoint(tag = null) {
  const now = performance.now();
  if (tag && tag === lastTag && now - lastTime < 800) {
    lastTime = now;
    return;
  }
  lastTag = tag;
  lastTime = now;
  undoStack.push(placements.map(snapshotOf));
  if (undoStack.length > 100) undoStack.shift();
  redoStack = [];
}
function restore(snap) {
  for (const p of placements) disposePlacement(p);
  placements = snap.filter((s) => byId(s.itemId)).map((s) => newPlacement(byId(s.itemId), s));
  if (!placements.some((p) => p.id === selectedId)) selectedId = null;
  dropUnusedTextures();
  lastTag = null;
  refresh();
}
function undo() {
  if (!undoStack.length) return;
  redoStack.push(placements.map(snapshotOf));
  restore(undoStack.pop());
  say("Undone. Ctrl+Y brings it back.");
}
function redo() {
  if (!redoStack.length) return;
  undoStack.push(placements.map(snapshotOf));
  restore(redoStack.pop());
  say("Redone.");
}
$("undo3d").addEventListener("click", undo);
$("redo3d").addEventListener("click", redo);

// --- Panel ---------------------------------------------------------------------------------

const EYE = `<svg viewBox="0 0 20 20" aria-hidden="true"><path d="M2 10s3-5.5 8-5.5S18 10 18 10s-3 5.5-8 5.5S2 10 2 10z"/><circle cx="10" cy="10" r="2.5"/></svg>`;
const EYE_OFF = `<svg viewBox="0 0 20 20" aria-hidden="true"><path d="M3 3l14 14M8.2 5A8 8 0 0 1 10 4.5c5 0 8 5.5 8 5.5a14 14 0 0 1-2.4 3M12 15.2a7 7 0 0 1-2 .3c-5 0-8-5.5-8-5.5a14 14 0 0 1 3-3.6"/></svg>`;
const fmt = (v) => (Math.round(v * 10) / 10).toString();

// Top of the list = painted last (on top).
function renderLayers() {
  $("layers").replaceChildren(
    ...[...placements].reverse().map((p) => {
      const item = byId(p.itemId);
      const li = document.createElement("li");
      li.className = `${p.id === selectedId ? "on" : ""}${p.hidden ? " off" : ""}`;
      li.innerHTML = `<img alt=""><span class="lname"></span><span class="size">${fmt(p.size)} mm</span>
        <button type="button" class="eye" title="${p.hidden ? "Show" : "Hide"} (hidden artwork is not exported)">${p.hidden ? EYE_OFF : EYE}</button>
        <button type="button" class="del" title="Remove from the model">×</button>`;
      li.querySelector("img").src = item.thumbUrl;
      li.querySelector(".lname").textContent = item.name;
      li.addEventListener("click", () => select(p.id));
      li.querySelector(".eye").addEventListener("click", (e) => {
        e.stopPropagation();
        checkpoint();
        p.hidden = !p.hidden;
        refresh();
      });
      li.querySelector(".del").addEventListener("click", (e) => {
        e.stopPropagation();
        removePlacement(p);
      });
      return li;
    }),
  );
  $("placecount").textContent = placements.length ? String(placements.length) : "";
  $("layershint").hidden = placements.length > 0;
  $("layershint").textContent = !mesh ? "Open a model first." : it2 ? "Pick a texture above." : library.length ? "Drag artwork from the library onto the model." : "Add artwork to the library first.";
  const p = selected();
  $("placectl").hidden = !p;
  if (p) {
    $("selname").textContent = byId(p.itemId).name;
    $("artsize").textContent = `${fmt(p.size)} × ${fmt(heightOf(p))} mm`;
  }
}

const sliders = [
  ["size", "dsize", "dsizen"],
  ["angle", "drot", "drotn"],
  ["depth", "ddepth", "ddepthn"],
  ["maxAngle", "dmax", "dmaxn"],
];
for (const [key, range, num] of sliders) {
  const onInput = (src) => {
    const p = selected();
    const v = Number(src.value);
    if (!p || !Number.isFinite(v) || v <= 0 && key !== "angle") return;
    checkpoint(`${key}:${p.id}`);
    p[key] = v;
    if (src.id === range) $(num).value = v;
    else $(range).value = v;
    changed(p);
  };
  $(range).addEventListener("input", () => onInput($(range)));
  $(num).addEventListener("input", () => onInput($(num)));
}
function syncSliderRanges() {
  if (!mesh) return;
  const s = model.geometry.boundingBox.getSize(new THREE.Vector3());
  const big = Math.ceil(Math.max(s.x, s.y, s.z) * 1.5);
  $("dsize").max = Math.max(50, big);
  $("ddepth").max = Math.max(20, big);
}
function syncControls() {
  const p = selected();
  if (!p) return;
  for (const [key, range, num] of sliders) {
    $(range).value = p[key];
    if (document.activeElement !== $(num)) $(num).value = p[key];
  }
  $("dmirror").checked = p.mirror;
  $("dwrap").checked = p.wrap;
  $("dflat").checked = p.flat;
  $("dadvanced").hidden = p.wrap;  // depth and angle limit only apply to the straight projection
  $("placectl").classList.toggle("locked", !!p.area);  // on an area: only rotation and mirror
}
$("dmirror").addEventListener("change", () => {
  const p = selected();
  if (!p) return;
  checkpoint();
  p.mirror = $("dmirror").checked;
  changed(p);
});
$("dwrap").addEventListener("change", () => {
  const p = selected();
  if (!p) return;
  checkpoint();
  p.wrap = $("dwrap").checked;
  changed(p);
});
$("dflat").addEventListener("change", () => {
  const p = selected();
  if (!p) return;
  checkpoint();
  p.flat = $("dflat").checked;
  changed(p);
});
$("faceview").addEventListener("click", () => selected() && faceCamera(selected()));
$("dupe").addEventListener("click", () => selected() && duplicate(selected()));

// A size or turn kept in range: size in 0.1 mm steps up to the slider's end, angle in whole
// degrees from -180 to 179.
function clampValue(key, v) {
  if (key === "size") return Math.min(Number($("dsize").max) || 1000, Math.max(0.5, Math.round(v * 10) / 10));
  if (key === "angle") return ((((Math.round(v) + 180) % 360) + 360) % 360) - 180;
  return v;
}
// Set a placement value from a key or the scroll wheel (kept in range, controls updated).
function setValue(p, key, v, tag) {
  checkpoint(tag);
  p[key] = clampValue(key, v);
  changed(p);
}
// Mirror or wrap on / off.
function toggle(p, key) {
  checkpoint();
  p[key] = !p[key];
  changed(p);
}

// Turn the placement to face the camera (projects straight along the view).
function faceCamera(p) {
  checkpoint();
  const dir = camera.getWorldDirection(new THREE.Vector3()).negate();
  p.V0.copy(new THREE.Vector3(0, 1, 0).applyQuaternion(camera.quaternion));
  orient(p, p.C.clone(), dir, false);
  changed(p);
}

// A placement moved or changed size: the cheap update (no list rebuilds).
function changed(p) {
  updateOverlay(p);
  notify();
  syncControls();
  $("artsize").textContent = `${fmt(p.size)} × ${fmt(heightOf(p))} mm`;
  const row = $("layers").children[placements.length - 1 - placements.indexOf(p)];
  if (row) row.querySelector(".size").textContent = `${fmt(p.size)} mm`;
}

function updateButtons() {
  $("undo3d").disabled = !undoStack.length;
  $("redo3d").disabled = !redoStack.length;
  $("export3mf").disabled = !mesh;
  $("libplace").disabled = !mesh;
  viewport.classList.toggle("empty", !mesh);
  // Without a model the drop box in the view is the way to open one (no header buttons).
  $("studio").classList.toggle("empty", !mesh);
}

// Everything after a change to the placements or the library.
function refresh() {
  // Texts always paint over the textures, whatever got there first (stable: each keeps its order).
  if (placements.some((p, i) => p.slot !== "text" && placements.slice(0, i).some((q) => q.slot === "text")))
    placements = [...placements.filter((p) => p.slot !== "text"), ...placements.filter((p) => p.slot === "text")];
  placements.forEach((p, i) => {
    p.overlay.renderOrder = i + 1;
    updateOverlay(p);
  });
  updateFrame();
  renderLayers();
  syncControls();
  renderLibrary();
  renderFilaments();
  updateButtons();
  showHint();
  notify();
}

// --- Pointer: select, drag, drop from the library --------------------------------------------

let drag = null;  // {id, p, moved} while moving a placement
let down = null;  // pointerdown position for click detection
const canvas = renderer.domElement;
canvas.addEventListener(
  "pointerdown",
  (e) => {
    if (e.button !== 0) return;
    down = { x: e.clientX, y: e.clientY };
    if (!mesh) return;
    const p = placementAt(pick(e));
    if (!p) return;
    if (p.id !== selectedId) select(p.id);
    if (p.area) {
      down.picked = true;  // the click selected it: letting go keeps it selected
      return;  // sits on its area: orbit as usual
    }
    // Where on the artwork it was grabbed, so a drag on its plane does not jump to the pointer.
    const hit0 = planeHit(p, e);
    drag = { id: e.pointerId, p, moved: false, grab: hit0 ? hit0.sub(p.C) : new THREE.Vector3() };
    canvas.setPointerCapture(e.pointerId);
    e.stopImmediatePropagation();  // not an orbit
    canvas.style.cursor = "grabbing";
  },
  { capture: true },
);
function pick(e) {
  return pickClient(e.clientX, e.clientY);
}
// Where the pointer's ray meets the plane a placement lies on (null when parallel or behind).
function planeHit(p, e) {
  const r = renderer.domElement.getBoundingClientRect();
  camera.updateMatrixWorld();
  raycaster.setFromCamera(new THREE.Vector2(((e.clientX - r.left) / r.width) * 2 - 1, -((e.clientY - r.top) / r.height) * 2 + 1), camera);
  return raycaster.ray.intersectPlane(new THREE.Plane().setFromNormalAndCoplanarPoint(p.N, p.C), new THREE.Vector3());
}
// Move a placement within its own plane: direction and up stay as they are. The triangle under
// the new center is kept when there is one on the plane (a wrap starts from it), else the old one.
function slideOnPlane(p, point, e) {
  p.C.copy(point);
  const hit = pick(e);
  if (hit && Math.abs(hit.point.clone().sub(point).dot(p.N)) < 1e-3 * (1 + p.size) && hit.normal.dot(p.N) > 0.999) {
    p.tri = hit.face;
  }
}
let moveQueued = null;
canvas.addEventListener("pointermove", (e) => {
  if (!mesh) return;
  const first = !moveQueued;
  moveQueued = e;
  if (!first) return;
  requestAnimationFrame(() => {
    const ev = moveQueued;
    moveQueued = null;
    if (drag) {
      // Kept on its plane (or Shift held): slide along the plane it is on, over holes and gaps,
      // instead of jumping to whatever surface is under the pointer.
      const flat = drag.p.flat !== ev.shiftKey;
      const hit = flat ? null : pick(ev);
      const onPlane = flat ? planeHit(drag.p, ev) : null;
      if (!hit && !onPlane) return;
      if (!drag.moved) {
        checkpoint();
        drag.moved = true;
      }
      if (onPlane) slideOnPlane(drag.p, onPlane.sub(drag.grab), ev);
      else orient(drag.p, hit.point, hit.normal, false, hit.face);
      changed(drag.p);
      return;
    }
    const hit = pick(ev);
    if (!ev.buttons) canvas.style.cursor = placementAt(hit) ? "grab" : "";
  });
});
canvas.addEventListener("pointerup", (e) => {
  if (drag) {
    drag = null;
    canvas.style.cursor = "grab";
    return;
  }
  if (e.button !== 0 || !down || Math.hypot(e.clientX - down.x, e.clientY - down.y) > 4) return;
  if (selectedId && !down.picked) select(null);  // a click on the model or the background: select none
});

// Dragging a library tile onto the model: while over the model the artwork is shown where it
// would land; let go to keep it there. Esc or letting go elsewhere cancels.
let tileDrag = null;  // {item, x0, y0, started, ghost, p (preview placement), before (undo snapshot)}
function startTileDrag(e, item) {
  if (e.button !== 0) return;
  e.preventDefault();  // no text selection
  tileDrag = { item, x0: e.clientX, y0: e.clientY, started: false, ghost: null, p: null, before: null };
  window.addEventListener("pointermove", moveTileDrag);
  window.addEventListener("pointerup", endTileDrag);
  window.addEventListener("pointercancel", cancelTileDrag);
}
function moveTileDrag(e) {
  const d = tileDrag;
  if (!d) return;
  if (!d.started) {
    if (Math.hypot(e.clientX - d.x0, e.clientY - d.y0) < 5) return;
    d.started = true;
    d.ghost = document.createElement("img");
    d.ghost.className = "dragghost";
    d.ghost.src = d.item.thumbUrl;
    document.body.append(d.ghost);
    document.body.classList.add("dragging-art");
  }
  const hit = mesh ? pickClient(e.clientX, e.clientY) : null;
  viewport.classList.toggle("dragover", !!hit);
  if (hit) {
    if (!d.p) {
      d.before = placements.map(snapshotOf);
      d.p = newPlacement(d.item);
      placements.push(d.p);
      d.p.overlay.renderOrder = placements.length;
      selectedId = d.p.id;
    }
    orient(d.p, hit.point, hit.normal, true, hit.face);
    updateOverlay(d.p);
    updateFrame();
  } else dropPreview();
  d.ghost.hidden = !!hit;
  d.ghost.style.transform = `translate(${e.clientX}px, ${e.clientY}px)`;
}
function dropPreview() {
  const d = tileDrag;
  if (!d?.p) return;
  disposePlacement(d.p);
  placements = placements.filter((q) => q !== d.p);
  selectedId = null;
  d.p = null;
  updateFrame();
}
function stopTileDrag() {
  window.removeEventListener("pointermove", moveTileDrag);
  window.removeEventListener("pointerup", endTileDrag);
  window.removeEventListener("pointercancel", cancelTileDrag);
  tileDrag?.ghost?.remove();
  document.body.classList.remove("dragging-art");
  viewport.classList.remove("dragover");
  tileDrag = null;
}
function endTileDrag(e) {
  const d = tileDrag;
  if (!d) return;
  if (d.p) {
    undoStack.push(d.before);
    redoStack = [];
    lastTag = null;
    selectedItemId = d.item.id;
    stopTileDrag();
    refresh();
    say(PLACED);
    return;
  }
  const overViewport = d.started && viewport.contains(document.elementFromPoint(e.clientX, e.clientY));
  stopTileDrag();
  if (overViewport) toast(mesh ? "Let go over the model to place it there." : NO_MODEL, { error: !mesh });
}
function cancelTileDrag() {
  dropPreview();
  stopTileDrag();
  refresh();
}

// Shift + scroll resizes the selected artwork, Alt + scroll turns it (plain scroll zooms the view).
viewport.addEventListener(
  "wheel",
  (e) => {
    const p = selected();
    if (!(e.shiftKey || e.altKey) || !p || !mesh || (p.area && !e.altKey)) return;
    e.preventDefault();
    e.stopPropagation();  // not a zoom
    const d = e.deltaY || e.deltaX;
    if (e.shiftKey) setValue(p, "size", p.size * Math.exp(-d * 0.0015), `wheel-size:${p.id}`);
    else setValue(p, "angle", p.angle + Math.sign(d) * 5, `wheel-angle:${p.id}`);
  },
  { capture: true, passive: false },
);

// --- Handles on the selected artwork ---------------------------------------------------------
//
// Drawn over the 3D view (HTML, not WebGL) and moved after every frame: the corner handles resize
// it about its center, the round one above its top edge turns it, and a small toolbar next to it
// holds the other actions. Dragging the artwork itself still moves it (canvas pointerdown).

const gizmo = $("gizmo");
const gzCorners = [...gizmo.querySelectorAll(".gz-corner")];
const gzRot = $("gzrot"), gzBar = $("gzbar"), gzStem = $("gzstem");
const RESIZE_CURSORS = ["ew-resize", "nwse-resize", "ns-resize", "nesw-resize"];
const MIN_BOX_PX = 26;  // a box smaller than this on screen gets no corner handles (it would be all handles)
const ROT_GAP_PX = 26;  // from the top edge to the round handle
let handleDrag = null;  // {kind: "size" | "angle", el, p, ...} while a handle is dragged

const toScreen = (v) => {
  const n = v.clone().project(camera);
  return { x: ((n.x + 1) / 2) * view.w, y: ((1 - n.y) / 2) * view.h, ok: n.z > -1 && n.z < 1 };
};

// A point of the placement's rectangle (a along U, b along V, in mm from its center), flat in
// the plane through its center. Wrapped artwork too: its corners on the surface can land on
// faces turned away, so the handles keep to the flat rectangle, which always reads as one box.
function rectPoint(p, a, b) {
  const { U, V } = basis(p);
  return p.C.clone().addScaledVector(U, a).addScaledVector(V, b);
}

const putAt = (el, x, y) => (el.style.transform = `translate(${x}px, ${y}px)`);

function updateGizmo() {
  const p = selected();
  const c = p && mesh && !p.hidden && !tileDrag && !p.area ? toScreen(p.C) : null;
  gizmo.hidden = !c?.ok;
  if (gizmo.hidden) return;
  const hw = p.size / 2, hh = heightOf(p) / 2;
  const corners = gzCorners.map((el) => toScreen(rectPoint(p, el.dataset.sx * hw, el.dataset.sy * hh)));
  const small = Math.min(Math.hypot(corners[0].x - corners[1].x, corners[0].y - corners[1].y),
    Math.hypot(corners[1].x - corners[2].x, corners[1].y - corners[2].y)) < MIN_BOX_PX;
  const shown = [c];
  gzCorners.forEach((el, i) => {
    const s = corners[i];
    el.hidden = (small && handleDrag?.el !== el) || !s.ok;
    if (el.hidden) return;
    putAt(el, s.x, s.y);
    // The resize arrow that points the way this corner goes.
    const deg = ((Math.atan2(s.y - c.y, s.x - c.x) * 180) / Math.PI + 202.5) % 180;
    el.style.cursor = RESIZE_CURSORS[Math.floor(deg / 45)];
    shown.push(s);
  });
  // The turn handle: above the middle of the top edge, the way "up" points in the artwork.
  const top = toScreen(rectPoint(p, 0, hh));
  let dx = top.x - c.x, dy = top.y - c.y;
  const l = Math.hypot(dx, dy);
  [dx, dy] = l > 1 ? [dx / l, dy / l] : [0, -1];
  const r = { x: top.x + dx * ROT_GAP_PX, y: top.y + dy * ROT_GAP_PX };
  gzRot.hidden = !top.ok;
  gzStem.style.display = top.ok ? "" : "none";
  putAt(gzRot, r.x, r.y);
  gzStem.setAttribute("x1", top.x);
  gzStem.setAttribute("y1", top.y);
  gzStem.setAttribute("x2", r.x);
  gzStem.setAttribute("y2", r.y);
  if (top.ok) shown.push(r);
  // The toolbar: under the box, or over it when there is no room below, always inside the view.
  $("gzread").textContent = `${fmt(p.size)} × ${fmt(heightOf(p))} mm · ${Math.round(p.angle)}°`;
  $("gzmirror").setAttribute("aria-pressed", String(p.mirror));
  $("gzwrap").setAttribute("aria-pressed", String(p.wrap));
  const xs = shown.map((s) => s.x), ys = shown.map((s) => s.y);
  const bw = gzBar.offsetWidth, bh = gzBar.offsetHeight, gap = 16, edge = 8;
  let by = Math.max(...ys) + gap;
  if (by + bh > view.h - edge) by = Math.min(...ys) - gap - bh;
  if (by < edge) by = view.h - bh - edge;
  const bx = Math.min(Math.max(edge, (Math.min(...xs) + Math.max(...xs)) / 2 - bw / 2), view.w - bw - edge);
  putAt(gzBar, bx, by);
}

// Where the pointer's ray meets the plane of the artwork (as it was when the drag began), as an
// offset from its center; null when that plane is seen almost edge-on.
function onPlane(x, y, d) {
  const r = canvas.getBoundingClientRect();
  raycaster.setFromCamera(new THREE.Vector2(((x - r.left) / r.width) * 2 - 1, -((y - r.top) / r.height) * 2 + 1), camera);
  const { origin, direction } = raycaster.ray;
  const den = direction.dot(d.N);
  if (Math.abs(den) < 0.2) return null;
  const t = d.C.clone().sub(origin).dot(d.N) / den;
  return t > 0 ? origin.clone().addScaledVector(direction, t).sub(d.C) : null;
}

function startHandleDrag(e, kind, el) {
  const p = selected();
  if (e.button !== 0 || !p) return;
  e.preventDefault();
  el.setPointerCapture(e.pointerId);
  camera.updateMatrixWorld();
  const { U, V } = basis(p);
  const d = { kind, el, p, moved: false, x0: e.clientX, y0: e.clientY, c0: toScreen(p.C), size0: p.size, angle0: p.angle, C: p.C.clone(), N: p.N.clone() };
  d.q0 = onPlane(e.clientX, e.clientY, d);
  if (kind === "size") {
    // Along the diagonal through the dragged corner, in the plane (or on screen when edge-on).
    const sx = Number(el.dataset.sx), sy = Number(el.dataset.sy), hh = heightOf(p) / 2;
    d.diag = U.multiplyScalar(sx * p.size / 2).addScaledVector(V, sy * hh);
    if (d.q0 && d.q0.dot(d.diag) <= 1e-6) d.q0 = null;
  } else d.facing = p.N.dot(camera.position.clone().sub(p.C)) >= 0 ? 1 : -1;
  handleDrag = d;
  el.classList.add("active");
  gizmo.classList.add("dragging");
}

let handleQueued = null;
function moveHandleDrag(e) {
  if (!handleDrag) return;
  const first = !handleQueued;
  handleQueued = e;
  if (first) requestAnimationFrame(applyHandleDrag);
}
function applyHandleDrag() {
  const e = handleQueued, d = handleDrag;
  handleQueued = null;
  if (!d || !e || !selected()) return;
  let v;
  if (d.kind === "size") {
    let s;
    if (d.q0) {
      const q = onPlane(e.clientX, e.clientY, d);
      if (!q) return;
      s = q.dot(d.diag) / d.q0.dot(d.diag);
    } else {
      const ax = d.x0 - d.c0.x, ay = d.y0 - d.c0.y, l2 = ax * ax + ay * ay;
      if (l2 < 4) return;
      s = ((e.clientX - d.c0.x) * ax + (e.clientY - d.c0.y) * ay) / l2;
    }
    v = clampValue("size", d.size0 * Math.max(0.02, s));
  } else {
    let turn;
    const q = d.q0 && onPlane(e.clientX, e.clientY, d);
    if (q) {
      const at = (o) => Math.atan2(o.dot(d.p.V0), o.dot(d.p.U0));
      turn = at(q) - at(d.q0);
    } else {
      // On screen (y down): counterclockwise there is counterclockwise seen from the front.
      const at = (x, y) => Math.atan2(y - d.c0.y, x - d.c0.x);
      turn = -d.facing * (at(e.clientX, e.clientY) - at(d.x0, d.y0));
    }
    v = d.angle0 + (turn * 180) / Math.PI;
    if (e.shiftKey) v = Math.round(v / 15) * 15;
    v = clampValue("angle", v);
  }
  const key = d.kind;
  if (v === d.p[key]) return;
  if (!d.moved) {
    checkpoint();  // the whole drag is one undo step
    d.moved = true;
  }
  d.p[key] = v;
  changed(d.p);
}
function endHandleDrag() {
  if (!handleDrag) return;
  if (handleQueued) applyHandleDrag();  // the last move, not yet drawn
  handleDrag.el.classList.remove("active");
  gizmo.classList.remove("dragging");
  handleDrag = null;
  requestRender();
}

for (const el of gzCorners) el.addEventListener("pointerdown", (e) => startHandleDrag(e, "size", el));
gzRot.addEventListener("pointerdown", (e) => startHandleDrag(e, "angle", gzRot));
for (const el of [...gzCorners, gzRot]) {
  el.addEventListener("pointermove", moveHandleDrag);
  el.addEventListener("pointerup", endHandleDrag);
  el.addEventListener("pointercancel", endHandleDrag);
  el.addEventListener("lostpointercapture", endHandleDrag);
}
gzRot.addEventListener("dblclick", () => {
  const p = selected();
  if (p && p.angle) setValue(p, "angle", 0);
});

const withSelected = (fn) => () => {
  const p = selected();
  if (p) fn(p);
};
$("gzmirror").addEventListener("click", withSelected((p) => toggle(p, "mirror")));
$("gzwrap").addEventListener("click", withSelected((p) => toggle(p, "wrap")));
$("gzface").addEventListener("click", withSelected(faceCamera));
$("gzdupe").addEventListener("click", withSelected(duplicate));
$("gzdel").addEventListener("click", withSelected(removePlacement));

// --- Export ----------------------------------------------------------------------------------

let bambuTemplate = null;
const loadBambuTemplate = async () =>
  (bambuTemplate ??= await fetch(new URL("./bambu-p1s.json", import.meta.url)).then((r) => {
    if (!r.ok) throw new Error("Bambu settings could not be loaded.");
    return r.json();
  }));

$("slicer").value = prefs.get("slicer", "bambu");
$("slicer").addEventListener("change", () => prefs.set("slicer", $("slicer").value));

// The model with every visible placement baked in, in order. Returns {mesh, filaments, missed}
// (missed: placements that painted nothing because they are not on the surface).
async function bakeAll(onProgress = () => {}) {
  const list = filamentList();
  const visible = placements.filter((p) => !p.hidden);
  let m = mesh;
  let missed = 0;
  for (let i = 0; i < visible.length; i++) {
    onProgress(i, visible.length);
    const p = visible[i], item = byId(p.itemId);
    const fils = item.art.colors.map((c) => filNumber(item, c.hex, list));
    const filOf = new Map(item.art.colors.map((c, k) => [c.hex, fils[k]]));
    const paths = item.art.paths.filter((path) => filOf.get(path.hex) > 0)
      .map((path) => ({ fil: filOf.get(path.hex), rule: path.rule, rings: path.rings }));
    if (!paths.length) continue;
    const { U, V } = basis(p);
    const v3 = (v) => [v.x, v.y, v.z];
    const decal = { C: v3(p.C), U: v3(U), V: v3(V), N: v3(p.N), size: p.size, depth: p.depth, cosMin: Math.cos((p.maxAngle * Math.PI) / 180) };
    // Wrapped: the unfolding of the unpainted mesh, and which of its triangles each one of m is part of.
    let from = {};
    if (p.wrap) {
      const w = wrapOf(p);
      decal.wrap = { tris: w.tris, ab: w.ab };
      if (m.orig) from = { orig: m.orig, origPos: mesh.pos, origTri: mesh.tri };
    }
    const out = await call({
      type: "bake",
      pos: m.pos,
      tri: m.tri,
      fil: m.fil,
      decal,
      art: { key: `${item.id}:${item.version}:${fils.join(",")}`, viewBox: item.art.viewBox, paths },
      ...from,
    });
    if (!(out.stats.split || out.stats.candidates)) missed++;
    const orig = m.orig;
    m = { pos: out.pos, tri: out.tri, fil: out.fil, orig: orig ? Uint32Array.from(out.src, (s) => orig[s]) : out.src };
  }
  return { mesh: m, filaments: list, missed };
}

async function exportModel() {
  if (!mesh) return;
  const list = filamentList();
  if (list.length > MAX_FILAMENTS) {
    say(`${list.length} filaments: the slicer takes at most ${MAX_FILAMENTS}. Send some artwork colors to an existing filament.`, true);
    return;
  }
  const layout = $("slicer").value;
  try {
    const baked = await bakeAll((i, n) => busy(`Painting ${i + 1} of ${n}…`));
    busy("Writing 3MF…");
    const bambu = layout === "bambu" ? await loadBambuTemplate() : null;
    await new Promise((r) => setTimeout(r, 30));
    // Every filament up to the highest one used, so the numbers match the slicer's.
    let count = 1;
    for (const f of baked.mesh.fil) if (f > count) count = f;
    const fils = baked.filaments.slice(0, count);
    const data = build3mf(baked.mesh, { name: modelName, filaments: fils, layout, bambu });
    const a = document.createElement("a");
    a.href = URL.createObjectURL(new Blob([data], { type: "model/3mf" }));
    a.download = `${modelName}-painted.3mf`;
    a.click();
    setTimeout(() => URL.revokeObjectURL(a.href), 2000);
    const listText = fils.map((h, i) => `${i + 1} = ${h}`).join(", ");
    const missed = baked.missed ? ` ${baked.missed} artwork${baked.missed === 1 ? " was" : "s were"} not on the surface and painted nothing.` : "";
    say(layout === "bambu"
      ? `Exported a Bambu project with ${count} filament${count === 1 ? "" : "s"} (${listText}), set up for a P1S.${missed}`
      : `Exported. In the slicer, set up ${count} filament${count === 1 ? "" : "s"}: ${listText}.${missed}`, !!baked.missed);
    toast(`Saved ${modelName}-painted.3mf`);
  } catch (err) {
    console.error(err);
    say(`Export failed: ${err.message}`, true);
  } finally {
    busy(null);
  }
}
$("export3mf").addEventListener("click", exportModel);

// --- Keyboard ------------------------------------------------------------------------------

// Only while Paint 3D is the active area (the one last clicked; app.js sets body[data-area]).
document.addEventListener("keydown", (e) => {
  if (document.body.dataset.area !== "paint" || e.defaultPrevented || typing(e) || $("help").open) return;
  const k = e.key;
  if (tileDrag) {
    if (k === "Escape") cancelTileDrag();
    e.preventDefault();
    return;
  }
  const p = selected();
  if (e.ctrlKey || e.metaKey) {
    const kl = k.toLowerCase();
    if (kl === "z" && !e.shiftKey) undo();
    else if (kl === "y" || (kl === "z" && e.shiftKey)) redo();
    else if (kl === "s" && !e.shiftKey) exportModel();
    else if (kl === "d" && p && !p.area) duplicate(p);
    else return;
    e.preventDefault();
    return;
  }
  if (e.altKey) return;
  const onButton = e.target.closest?.("button, summary, a");
  if (k === "Home") fitCamera();
  else if (k === "Tab" && placements.length && (e.target === document.body || e.target === canvas)) {
    const i = placements.indexOf(p);
    const n = placements.length;
    select(placements[(i + (e.shiftKey ? n - 1 : 1) + (i < 0 && e.shiftKey ? 1 : 0)) % n].id);
  } else if (k === "Escape" && p) select(null);
  else if (!p || (onButton && (k === "Enter" || k === " "))) return;
  else if (k === "Delete" || k === "Backspace") removePlacement(p);
  else if (p.area && "[{-_]}+=wWcCLl".includes(k)) return;  // size, wrap, face camera, plane: not on an area
  else if ("[{-_".includes(k)) setValue(p, "size", p.size / (e.shiftKey ? 1.01 : 1.1), `key-size:${p.id}`);
  else if ("]}+=".includes(k)) setValue(p, "size", p.size * (e.shiftKey ? 1.01 : 1.1), `key-size:${p.id}`);
  else if (k === "q" || k === "Q") setValue(p, "angle", p.angle - (e.shiftKey ? 1 : 15), `key-angle:${p.id}`);
  else if (k === "e" || k === "E") setValue(p, "angle", p.angle + (e.shiftKey ? 1 : 15), `key-angle:${p.id}`);
  else if (k === "m" || k === "M") toggle(p, "mirror");
  else if (k === "w" || k === "W") toggle(p, "wrap");
  else if (k === "l" || k === "L") toggle(p, "flat");
  else if (k === "c" || k === "C") faceCamera(p);
  else return;
  e.preventDefault();
});

// --- Files -----------------------------------------------------------------------------------

$("openmodel").addEventListener("click", () => $("modelfile").click());
$("viewdrop").addEventListener("click", () => $("modelfile").click());
$("modelfile").addEventListener("change", () => {
  const f = $("modelfile").files[0];
  $("modelfile").value = "";
  if (f) loadModel(f);
});

// --- IT2 mode (it2/it2.js) -------------------------------------------------------------------

export function setIt2() {
  it2 = true;
  refresh();
}

// Opens one of the models that come with the page, turned turn degrees clockwise seen from
// above. True when it is open.
export async function loadModelUrl(url, name, turn = 0) {
  try {
    busy("Loading model…");
    const res = await fetch(url);
    if (!res.ok) throw new Error(`${res.status} ${res.statusText}`);
    const buffer = await res.arrayBuffer();
    await loadModel(new File([buffer], name), turn);
  } catch (err) {
    busy(null);
    say(`Could not load the model: ${err.message}`, true);
    return false;
  }
  return !!mesh && modelName === displayName(name);
}

// The model's areas, and the one textures go on.
export function setAreas(list, current = list[0]) {
  areas = list;
  currentArea = current || null;
  refresh();
}

// Boxes drawn next to the model to show what sits around it (not part of the model, not
// exported, not clickable): [{x, y, z, w, d, h, angle}] in mm, centered on (x, y, z), w along
// the ring, d outward, turned angle degrees clockwise from +Y. Or a flat picture:
// {canvas, x, y, z, size, angle}.
const guides = new THREE.Group();
scene.add(guides);
const guideFill = new THREE.MeshBasicMaterial({ color: 0x8a7f8a, transparent: true, opacity: 0.08, depthWrite: false });
const guideEdge = new THREE.LineBasicMaterial({ color: 0x8a7f8a, transparent: true, opacity: 0.35 });
export function setGuides(list) {
  for (const c of guides.children) {
    c.geometry.dispose();
    if (c.userData.own) {
      c.material.map.dispose();
      c.material.dispose();
    }
  }
  guides.clear();
  for (const g of list) {
    if (g.canvas) {
      // A picture lying flat (facing up), size × size mm, its top turned angle degrees clockwise from +Y.
      const map = new THREE.CanvasTexture(g.canvas);
      map.colorSpace = THREE.SRGBColorSpace;
      map.anisotropy = renderer.capabilities.getMaxAnisotropy();
      const o = new THREE.Mesh(new THREE.PlaneGeometry(g.size, g.size), new THREE.MeshBasicMaterial({ map, transparent: true, depthWrite: false }));
      o.userData.own = true;
      o.position.set(g.x, g.y, g.z);
      o.rotation.z = -THREE.MathUtils.degToRad(g.angle);
      guides.add(o);
      continue;
    }
    const box = new THREE.BoxGeometry(g.w, g.d, g.h);
    const fill = new THREE.Mesh(box, guideFill);
    const edge = new THREE.LineSegments(new THREE.EdgesGeometry(box), guideEdge);
    for (const o of [fill, edge]) {
      o.position.set(g.x, g.y, g.z);
      o.rotation.z = -THREE.MathUtils.degToRad(g.angle);
      guides.add(o);
    }
  }
  requestRender();
}

// The textures for the current area: [{key, name, group, svg, thumb}] (shown under a heading per
// group, in order), replacing the ones before (and
// taking those off the model). A texture keeps its color choices while the page is open.
export function setTextures(list) {
  const keep = new Set(list.map((t) => t.key));
  for (const item of library.filter((i) => i.preset && !i.textFor)) if (!keep.has(item.key)) dropPreset(item);
  for (const t of list) {
    if (library.some((i) => i.preset && i.key === t.key)) continue;
    try {
      library.push(Object.assign(
        { id: uid(), key: t.key, name: t.name, group: t.group || "", svg: t.svg, created: Date.now(), map: {}, source: null, rev: 0, version: 1, thumbUrl: "", texture: null, preset: true },
        { art: parseArt(t.svg, t.name), thumbArt: parseArt(t.thumb, t.name) },
      ));
      drawThumb(library.at(-1));
    } catch (err) {
      console.warn("Texture skipped:", t.name, err);
    }
  }
  refresh();
}
function dropPreset(item) {
  for (const p of placements.filter((q) => q.itemId === item.id)) disposePlacement(p);
  placements = placements.filter((p) => p.itemId !== item.id);
  const keep = (snap) => snap.filter((s) => s.itemId !== item.id);
  undoStack = undoStack.map(keep);
  redoStack = redoStack.map(keep);
  if (!placements.some((p) => p.id === selectedId)) selectedId = null;
  library.splice(library.indexOf(item), 1);
  item.texture?.dispose();
  if (selectedItemId === item.id) selectedItemId = null;
}

// Puts a texture on the current area: exactly centered and sized, painting only that face. The
// texture already there is swapped (its turn kept).
function applyToArea(item) {
  const area = currentArea;
  if (!mesh || !area) {
    toast(mesh ? "This model has no area to put textures on." : "The model is still loading.", { error: true });
    return;
  }
  checkpoint();
  let p = placements.find((q) => q.area === area.id && !q.slot);
  if (p) p.itemId = item.id;
  else {
    p = onArea(item, area);
    // under the area's text
    const t = placements.findIndex((q) => q.area === area.id && q.slot === "text");
    placements.splice(t < 0 ? placements.length : t, 0, p);
  }
  selectedId = p.id;
  selectedItemId = item.id;
  dropUnusedTextures();
  flashTile(item.id);
  refresh();
}

function onArea(item, area, slot = null) {
  return newPlacement(item, {
    C: [0, 0, area.z], N: [0, 0, 1], U0: [1, 0, 0], V0: [0, 1, 0], tri: -1, angle: area.angle ?? 0,
    size: item.art.viewBox[2], depth: area.depth ?? 2, maxAngle: 30, area: area.id, slot,
  });
}

// Texts on the current area, over its texture (it2.js): each one a placement (slot "text", textId)
// with an item of its own (textFor: the text's id, spec: what it was drawn from, cover: the angles
// its letters cover; not a tile in the library). Typing in one text is one undo step.
//
// putText(id, t): t = {name, svg, thumb, spec, from, to} drawn for the area (from / to: the angles
// each copy covers, see it2/text.js), and angle: its turn when it is new; null takes it off.
// base: colors in it that go to the model's own filament unless changed (the text's mask).
export function putText(id, t) {
  const area = currentArea;
  if (!mesh || !area) return;
  let p = placements.find((q) => q.slot === "text" && q.textId === id);
  if (!t) {
    if (p) removePlacement(p);
    return;
  }
  let item = library.find((i) => i.textFor === id);
  let art, thumbArt;
  try {
    art = parseArt(t.svg, t.name);
    thumbArt = parseArt(t.thumb, t.name);
  } catch (err) {
    console.warn("Text skipped:", err);
    return;
  }
  const fields = { name: t.name, svg: t.svg, art, thumbArt, spec: t.spec, cover: t.from.map((a, i) => [a, t.to[i]]) };
  if (item) {
    // Colors the text no longer uses drop their filament choice.
    for (const hex of Object.keys(item.map)) if (!art.colors.some((c) => c.hex === hex)) delete item.map[hex];
    Object.assign(item, fields);
    for (const hex of t.base || []) if (item.map[hex] === undefined) item.map[hex] = "base";
    item.version++;
  } else {
    item = { id: uid(), key: `text:${id}`, group: "", created: Date.now(), map: {}, source: null, rev: 0, version: 1, thumbUrl: "", texture: null, preset: true, textFor: id, ...fields };
    for (const hex of t.base || []) item.map[hex] = "base";
    library.push(item);
  }
  checkpoint(`text:${id}`);
  if (!p) {
    p = onArea(item, area, "text");
    p.textId = id;
    if (Number.isFinite(t.angle)) p.angle = t.angle;
    placements.push(p);
    selectedId = p.id;
    selectedItemId = item.id;
  }
  p.itemId = item.id;
  redrawItem(item);
  refresh();
}
// The texts on the current area, in paint order: [{id, spec, angle, hidden, selected}].
export function areaTexts() {
  if (!currentArea) return [];
  return placements.filter((p) => p.slot === "text" && p.area === currentArea.id).map((p) => ({
    id: p.textId, spec: byId(p.itemId).spec, angle: p.angle, hidden: p.hidden, selected: p.id === selectedId, thumbUrl: byId(p.itemId).thumbUrl,
  }));
}
const textPlacement = (id) => placements.find((q) => q.slot === "text" && q.textId === id);
export function selectText(id) {
  const p = textPlacement(id);
  if (p) select(p.id);
}
// Turns a text to deg degrees (counterclockwise seen from above, like the Rotation slider).
export function setTextAngle(id, deg) {
  const p = textPlacement(id);
  if (p) setValue(p, "angle", deg, `angle:${p.id}`);
}
// Turns several texts at once, as part of the last change (one undo step with it): {id: deg}.
export function setTextAngles(angles) {
  for (const [id, deg] of Object.entries(angles)) {
    const p = textPlacement(id);
    if (p) p.angle = clampValue("angle", deg);
  }
  refresh();
}
// fn() after every change to the placements (to follow turns, removals and undo).
export const onChange = (fn) => changeListeners.push(fn);

// --- API for the vectorizer (app.js) ---------------------------------------------------------

// api: {getSvg() => Promise<{svg, name, rev, source} | null>, revision() => number (0 = no
// result), linkedId() / link(id): the library item the vectorizer is editing, edit(item): open it
// in Vectorize, addFiles(files): add images / SVGs to the library}. Both are on the page at once:
// app.js calls syncLinked() after each edit there.
export function connect(api) {
  vector = api;
  refresh();
}

// The library item being edited in Vectorize takes the latest result. Called by app.js shortly
// after every change there, so the model shows the edits while you make them.
export async function syncLinked() {
  const item = byId(vector.linkedId());
  const rev = vector.revision();
  if (!item || !rev || rev === item.rev) return;
  const got = await vector.getSvg();
  // The link may have moved to another image while the SVG was being written.
  if (got && vector.linkedId() === item.id && byId(item.id)) updateItem(item, got);
}

// "Add to Paint 3D" in Vectorize: the vectorized image goes into the library (or updates its
// library item) and onto the model if it is not there yet.
export async function useVectorized() {
  const got = await vector.getSvg();
  if (!got) return;
  let item = byId(vector.linkedId());
  if (item) {
    if (got.rev !== item.rev) updateItem(item, got);
    selectedItemId = item.id;
    const placed = placements.findLast((p) => p.itemId === item.id);
    if (placed) {
      // Already there: select it rather than stacking a copy on top.
      selectedId = placed.id;
      refresh();
      toast("Already on the model. Edits in Vectorize update it.", { action: "Add another", onAction: () => placeItem(item) });
      return;
    }
    if (mesh) placeItem(item);
    else pendingPlace = item.id;
    flashTile(item.id);
    refresh();
  } else item = addArtwork(got, { place: true, link: true });
  if (item && !mesh) toast("Added to the library. It goes on the model as soon as you open one.");
}

// The item's artwork matches vectorizer revision rev (it was just opened there again).
export function setItemRev(id, rev) {
  const item = byId(id);
  if (item) item.rev = rev;
}

export const loadModelFile = (file) => loadModel(file);
export const setBusy = (text) => busy(text);

// For tests (tests run in the page).
window.__studio = {
  get mesh() { return mesh; },
  get placements() { return placements; },
  get library() { return library; },
  filamentList, placeItem, addArtwork, bakeAll, build3mf, loadModel, select, undo, redo,
};

refresh();
loadLibrary();
