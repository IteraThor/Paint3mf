import { toast, typing, prefs } from "./ui.js";

const STAGES = {
  classify: { label: "Analyzing image", from: 0.0, to: 0.08 },
  palettes: { label: "Finding colors", from: 0.08, to: 0.15 },
  segment: { label: "Segmenting", from: 0.15, to: 0.4 },
  trace: { label: "Tracing boundaries", from: 0.4, to: 0.45 },
  smooth: { label: "Smoothing contours", from: 0.45, to: 0.95 },
  bezier: { label: "Fitting curves", from: 0.95, to: 0.98 },
  export: { label: "Writing SVG", from: 0.98, to: 1.0 },
};

const $ = (id) => document.getElementById(id);
const drop = $("drop");
const fileInput = $("file");
const work = $("work");
const panes = $("panes");
const result = $("result");
const downloadBtn = $("download");
// The two areas of the page: 1. Vectorize and 2. Paint 3D.
const areas = { vector: $("vectorize"), paint: $("studio") };

let worker = null;
let jobId = 0;
let currentSvg = null;
let currentName = "image";
let originalUrl = null;

// Bumped by every new result and every edit. Paint 3D compares it with the revision its artwork
// came from and re-reads the artwork when it changed.
let vectorRev = 0;

function startWorker() {
  if (worker) worker.terminate();
  worker = new Worker(new URL("./worker.js", import.meta.url), { type: "module" });
  worker.onmessage = onWorkerMessage;
  // Exports waiting on the old worker never get an answer.
  for (const resolve of exports.values()) resolve(null);
  exports.clear();
}

function setProgress(fraction, text) {
  $("bar-fill").style.width = `${Math.round(fraction * 100)}%`;
  $("stage").textContent = text;
  if (waiter && studio && converting) studio.setPending(queue.length + 1, `Vectorizing ${Math.round(fraction * 100)}%`);
}

function onWorkerMessage(event) {
  const msg = event.data;
  if (exports.has(msg.id)) {
    const resolve = exports.get(msg.id);
    exports.delete(msg.id);
    if (msg.type === "error") toast(`Could not write the SVG: ${msg.message}`, { error: true });
    resolve(msg.type === "exported" ? msg.svg : null);
    return;
  }
  if (msg.id !== jobId) return;
  if (msg.type === "progress") {
    const s = STAGES[msg.stage] || { label: msg.stage, from: 0, to: 1 };
    setProgress(s.from + (s.to - s.from) * msg.fraction, `${s.label}…`);
  } else if (msg.type === "done") {
    converting = false;
    currentSvg = msg.svg;
    window.__lastSvg = msg.svg;  // read by tests/browser_check.mjs
    result.innerHTML = msg.svg;
    result.classList.remove("stale");
    $("colorchips").classList.remove("busy");
    const svgEl = result.querySelector("svg");
    if (svgEl) {
      svgEl.removeAttribute("width");
      svgEl.removeAttribute("height");
    }
    const i = msg.info;
    setupEditing(i);
    if (i.width !== msg.width || i.height !== msg.height)
      $("fdims").textContent = `${msg.width} × ${msg.height}px, vectorized at ${i.width} × ${i.height}px`;
    else $("fdims").textContent = `${msg.width} × ${msg.height}px`;
    const kind = { 0: "Photo", 1: "Logo, anti-aliased", 2: "Logo, hard edges" }[i.classification[0]] || "";
    const quality = ["high", "medium", "low"][i.classification[1]] || "";
    $("summary").textContent = `· ${kind}, ${quality} detail · ${i.shapes} shapes · ${i.curves} curves`;
    $("autonote").textContent = colorsChoice ? "" : msg.colors ? `Auto picked ${msg.colors}` : "Auto: full color";
    updateSizeNote(msg.width * msg.height);
    setProgress(1, `Done in ${((performance.now() - started) / 1000).toFixed(1)} s`);
    $("progress").classList.add("done");
    downloadBtn.disabled = false;
    $("exportmore").disabled = false;
    $("to3d").disabled = false;
    if (restoring) restoreEdits();
    if (waiter) {
      const w = waiter;
      waiter = null;
      w(true);
    }
  } else if (msg.type === "error") {
    converting = false;
    restoring = null;
    result.classList.remove("stale");
    $("colorchips").classList.remove("busy");
    setProgress(0, `Failed: ${msg.message}`);
    $("progress").classList.add("error");
    toast(`Could not vectorize ${currentFile?.name || "this image"}: ${msg.message}`, { error: true });
    if (waiter) {
      const w = waiter;
      waiter = null;
      w(false);
    }
  }
}

let started = 0;

// Image size limits. Large images are shrunk to SMALL_MAX_PIXELS first (fast, and plenty for most
// artwork); "Use full size" converts again with the memory cap of capImageSize, which is
// 20 megapixels on any machine with enough memory.
const SMALL_MAX_PIXELS = 1600000;
const LARGE_MAX_PIXELS = 20000000;

let currentFile = null;
let currentMaxPixels = SMALL_MAX_PIXELS;
let converting = false;
let colorsChoice = 0;  // 0 = Auto; kept for the next image of this visit
// The Paint 3D library item this image is (edits here update it), or null.
let linkedItemId = null;
// Edits to put back once the conversion is done ("Edit in Vectorize"): {itemId, orig, removed, color}.
let restoring = null;

const isImage = (f) => /^image\/(?!svg)/.test(f.type) || /\.(png|jpe?g|bmp|gif|webp|tga)$/i.test(f.name);

function updateSizeNote(pixels) {
  const note = $("sizenote");
  const big = pixels > SMALL_MAX_PIXELS;
  note.hidden = !big;
  if (!big) return;
  const mp = (pixels / 1e6).toFixed(1);
  if (currentMaxPixels === SMALL_MAX_PIXELS) {
    note.innerHTML = `Shrunk from ${mp} MP for speed. <button type="button" class="link">Use full size</button> (slower, more detail)`;
    note.querySelector("button").onclick = () => convertAgain({ maxPixels: LARGE_MAX_PIXELS });
  } else {
    note.innerHTML = `Full size (${mp} MP). <button type="button" class="link">Shrink</button> (faster, smoother)`;
    note.querySelector("button").onclick = () => convertAgain({ maxPixels: SMALL_MAX_PIXELS });
  }
}

// Shows the Vectorize work area (in place of the upload box).
function showWork() {
  drop.hidden = true;
  work.hidden = false;
  areas.vector.classList.remove("empty");
}

// A new image file: show it and convert it. link: the library item it is (see linkedItemId).
async function handleFile(file, { maxPixels = SMALL_MAX_PIXELS, link = null } = {}) {
  if (!file) return;
  if (!isImage(file)) {
    toast("Please choose an image file (PNG, JPEG, BMP, GIF or WebP).", { error: true });
    return;
  }
  // The library item being edited keeps the edits made since Paint 3D last looked.
  if (linkedItemId && studio) await studio.syncLinked();
  setLink(link);
  currentName = file.name.replace(/\.[^.]+$/, "") || "image";
  currentFile = file;
  currentMaxPixels = maxPixels;
  currentSvg = null;
  edits = null;
  $("editpanel").hidden = true;
  downloadBtn.disabled = true;
  $("exportmore").disabled = true;
  $("to3d").disabled = true;
  result.innerHTML = "";
  $("summary").textContent = "";
  $("sizenote").hidden = true;
  if (originalUrl) URL.revokeObjectURL(originalUrl);
  originalUrl = URL.createObjectURL(file);
  const img = $("original");
  img.src = originalUrl;
  img.onload = () => {
    if (!currentSvg) $("fdims").textContent = `${img.naturalWidth} × ${img.naturalHeight}px`;
  };
  $("fname").textContent = file.name;
  $("fname").title = file.name;
  showWork();
  convert();
}

// Converts currentFile with the current color choice and size limit.
async function convert() {
  $("progress").classList.remove("done", "error");
  setProgress(0, "Loading engine…");
  const bytes = await currentFile.arrayBuffer();
  jobId += 1;
  started = performance.now();
  // A conversion still running cannot be interrupted inside the engine; restart the worker instead.
  if (!worker || converting) startWorker();
  converting = true;
  worker.postMessage({ id: jobId, name: currentFile.name, bytes, maxPixels: currentMaxPixels, colors: colorsChoice }, [bytes]);
}

// The same image again with another color count or size. The old result stays on screen (faded)
// until the new one is ready. Returns false when the user keeps the edits instead.
function convertAgain({ colors = colorsChoice, maxPixels = currentMaxPixels } = {}) {
  if (!currentFile) return false;
  if (edits && hasEdits() && !confirm("Converting again discards your edits. Continue?")) return false;
  cancelQueue();
  colorsChoice = colors;
  currentMaxPixels = maxPixels;
  if (result.querySelector("svg")) result.classList.add("stale");
  $("colorchips").classList.add("busy");
  convert();
  return true;
}

// Colors: one click converts again.
function showColorsChoice() {
  for (const b of $("colorchips").querySelectorAll("button")) {
    const on = Number(b.dataset.colors) === colorsChoice;
    b.classList.toggle("on", on);
    b.setAttribute("aria-checked", String(on));
    b.setAttribute("role", "radio");
  }
}
$("colorchips").addEventListener("click", (e) => {
  const b = e.target.closest("button[data-colors]");
  if (!b) return;
  const n = Number(b.dataset.colors);
  if (n === colorsChoice && !converting) return;
  if (!convertAgain({ colors: n })) return;
  showColorsChoice();
});
showColorsChoice();

$("browse").addEventListener("click", (e) => {
  e.stopPropagation();
  fileInput.click();
});
drop.addEventListener("click", (e) => {
  if (e.target.closest("button")) return;
  fileInput.click();
});
drop.addEventListener("keydown", (e) => {
  if (e.target !== drop) return;
  if (e.key === "Enter" || e.key === " ") {
    e.preventDefault();
    fileInput.click();
  }
});
fileInput.addEventListener("change", () => {
  const files = [...fileInput.files];
  fileInput.value = "";
  if (files.length) openFiles(files, { area: "vector" });
});
$("another").addEventListener("click", () => fileInput.click());

// --- The two areas ---------------------------------------------------------------------------
//
// Both are on the page at once. The one clicked last is "active": keyboard shortcuts, paste and
// Ctrl+S / Ctrl+O go to it, and it has the orange outline.

let area = "vector";

function setArea(name) {
  if (name === area) return;
  area = name;
  for (const [key, el] of Object.entries(areas)) el.classList.toggle("active", key === name);
  document.body.dataset.area = name;  // read by studio.js for its keys
  toggleMenu(false);
}
for (const [name, el] of Object.entries(areas)) {
  el.addEventListener("pointerdown", () => setArea(name), true);
  el.addEventListener("focusin", () => setArea(name));
}

// Makes an area active and, when the areas are stacked (narrow window), scrolls it into view.
function showArea(name) {
  setArea(name);
  const r = areas[name].getBoundingClientRect();
  if (r.top < -1 || r.top > innerHeight * 0.5) areas[name].scrollIntoView({ behavior: "smooth", block: "start" });
}

// The area under a client point (files dropped outside both go to the active one).
function areaAt(x, y) {
  const el = document.elementFromPoint(x, y);
  return el?.closest("#studio") ? "paint" : el?.closest("#vectorize") ? "vector" : area;
}

// Splitter between the areas: drag to give one more room, double-click to reset.
const desk = $("desk");
const splitter = $("splitter");
function setSplit(f, save = false) {
  f = Math.min(0.7, Math.max(0.3, Number.isFinite(f) ? f : 0.5));
  desk.style.setProperty("--left", `${f}fr`);
  desk.style.setProperty("--right", `${1 - f}fr`);
  splitter.setAttribute("aria-valuenow", String(Math.round(f * 100)));
  if (save) prefs.set("split", f.toFixed(3));
  return f;
}
let split = setSplit(Number(prefs.get("split", 0.5)));
splitter.addEventListener("pointerdown", (e) => {
  if (e.button !== 0) return;
  e.preventDefault();
  splitter.setPointerCapture(e.pointerId);
  splitter.classList.add("dragging");
  document.body.classList.add("splitting");
  const left = areas.vector.getBoundingClientRect().left;
  const total = areas.paint.getBoundingClientRect().right - left - splitter.offsetWidth;
  const move = (ev) => (split = setSplit((ev.clientX - left - splitter.offsetWidth / 2) / total));
  const up = () => {
    splitter.removeEventListener("pointermove", move);
    splitter.removeEventListener("pointerup", up);
    splitter.removeEventListener("pointercancel", up);
    splitter.classList.remove("dragging");
    document.body.classList.remove("splitting");
    setSplit(split, true);
  };
  splitter.addEventListener("pointermove", move);
  splitter.addEventListener("pointerup", up);
  splitter.addEventListener("pointercancel", up);
});
splitter.addEventListener("dblclick", () => (split = setSplit(0.5, true)));
splitter.addEventListener("keydown", (e) => {
  const step = { ArrowLeft: -0.02, ArrowRight: 0.02 }[e.key];
  if (!step) return;
  e.preventDefault();
  e.stopPropagation();
  split = setSplit(split + step, true);
});

// --- Opening files: drop anywhere, paste, Ctrl+O --------------------------------------------
//
// One image for Vectorize is vectorized there. STL / STEP models go to Paint 3D, and so does
// artwork meant for Paint 3D, several images at once or images together with a model: images are
// vectorized one after another (background left out) and added to the library with the SVGs.

const kindOf = (f) =>
  /\.(stl|step|stp)$/i.test(f.name) ? "model" : /\.svg$/i.test(f.name) || f.type === "image/svg+xml" ? "svg" : isImage(f) ? "image" : null;

// at: the client point the files were dropped at (artwork dropped on the model goes there).
// target: the area they are meant for.
async function openFiles(files, { at = null, area: target = area } = {}) {
  const model = files.find((f) => kindOf(f) === "model");
  const art = files.filter((f) => kindOf(f) === "svg" || kindOf(f) === "image");
  if (!model && !art.length) {
    toast("This file type can't be opened here. Use an image, an SVG, or an STL or STEP model.", { error: true });
    return;
  }
  if (!model && target === "vector" && art.length === 1 && kindOf(art[0]) === "image") {
    cancelQueue();
    showArea("vector");
    handleFile(art[0]);
    return;
  }
  if (!(await loadStudio())) return;
  showArea("paint");
  // One artwork goes on the model as well (once the model is open, when it comes with one).
  if (art.length) addToLibrary(art, { place: art.length === 1, at: model ? null : at });
  if (model) await studio.loadModelFile(model);
}

// --- The Paint 3D library ----------------------------------------------------------------------

const queue = [];  // images waiting to be vectorized for the library: {file, place, at}
let queueRunning = false;
let waiter = null;  // resolves with true / false when the conversion for the queue is done / failed

function setLink(id) {
  linkedItemId = id;
  $("libbadge").hidden = !id;
}

// The library item being edited here follows the edits (shortly after each one), so the model in
// Paint 3D shows them right away.
let syncTimer = 0;
function scheduleSync() {
  clearTimeout(syncTimer);
  if (linkedItemId && studio) syncTimer = setTimeout(() => studio.syncLinked(), 250);
}

// Edits in Vectorize that would be lost by opening another image there.
const unsavedEdits = () => !linkedItemId && edits && !converting && hasEdits();

async function addToLibrary(files, { place = false, at = null } = {}) {
  const images = files.filter((f) => kindOf(f) === "image");
  if (images.length && unsavedEdits() && !confirm("The image in Vectorize has edits that are not in the library. Open these images instead?")) {
    files = files.filter((f) => kindOf(f) === "svg");
    images.length = 0;
  }
  for (const f of files) {
    if (kindOf(f) === "svg") studio.addArtwork({ name: f.name, svg: await f.text() }, { place, at });
  }
  if (!images.length) return;
  queue.push(...images.map((file) => ({ file, place, at })));
  if (queueRunning) studio.setPending(queue.length + 1);
  else runQueue();
}

async function runQueue() {
  queueRunning = true;
  let added = 0, lastBg = false;
  try {
    while (queue.length) {
      const job = queue.shift();
      studio.setPending(queue.length + 1);
      const ok = await new Promise((resolve) => {
        waiter = resolve;
        handleFile(job.file);
      });
      if (!ok) continue;
      // Artwork for a model rarely wants its background rectangle.
      lastBg = removeBackground({ quiet: true }) > 0;
      const got = await svgForStudio();
      if (got && studio.addArtwork(got, { place: job.place, at: job.at, link: true })) added++;
    }
  } finally {
    queueRunning = false;
    waiter = null;
    studio.setPending(0);
  }
  if (added === 1 && lastBg)
    toast("Vectorized and added to the library. The background was left out.", {
      action: "Keep background",
      onAction: () => {
        undo();
        studio.syncLinked();
      },
    });
  else if (added > 1) toast(`${added} images vectorized and added to the library, backgrounds left out. Edit in Vectorize changes one.`);
}

// Opening another image in Vectorize stops the images still waiting for the library.
function cancelQueue() {
  if (!queueRunning) return;
  const n = queue.length + 1;
  queue.length = 0;
  const w = waiter;
  waiter = null;
  w?.(false);
  toast(`Stopped vectorizing ${n === 1 ? "an image" : `${n} images`} for the library.`);
}

// "Edit in Vectorize": the item's image is vectorized again with the same settings and its edits
// are put back.
async function editItem(item) {
  const s = item.source;
  if (!s) return;
  if (linkedItemId === item.id && currentSvg) {
    showArea("vector");
    return;
  }
  if (unsavedEdits() && !confirm("The image in Vectorize has edits that are not in the library. Open this one instead?")) return;
  cancelQueue();
  colorsChoice = s.colors;
  showColorsChoice();
  showArea("vector");
  restoring = { itemId: item.id, orig: s.orig, removed: s.removed, color: s.color };
  handleFile(new File([s.blob], s.name, { type: s.type }), { maxPixels: s.maxPixels, link: item.id });
}

function restoreEdits() {
  const r = restoring;
  restoring = null;
  if (r.itemId !== linkedItemId) return;
  // Only when the image came out the same as before (the edits are per shape).
  const same = r.orig.length === edits.n && r.orig.every((c, k) => c === edits.orig[k]);
  if (same) {
    edits.removed.set(r.removed);
    r.color.forEach((c, k) => (edits.color[k] = c));
    refresh();
  } else if (r.removed.some((b) => b) || r.color.some((c, k) => c !== r.orig[k])) {
    toast("The earlier edits could not be put back (the image came out differently). Edits you make now update the library artwork.", { error: true, timeout: 10000 });
  }
  // Paint 3D keeps its artwork until something is changed here.
  studio?.setItemRev(r.itemId, vectorRev);
}

// Files dragged over the window: both areas show what a drop there does, the one under the
// pointer is highlighted.
let dragDepth = 0;
const hasFiles = (e) => [...(e.dataTransfer?.types || [])].includes("Files");
function showDropTargets(on, x, y) {
  document.body.classList.toggle("filedrag", on);
  const over = on ? areaAt(x, y) : null;
  for (const [key, el] of Object.entries(areas)) el.classList.toggle("droptarget", key === over);
}
window.addEventListener("dragenter", (e) => {
  if (!hasFiles(e)) return;
  e.preventDefault();
  dragDepth++;
  showDropTargets(true, e.clientX, e.clientY);
});
window.addEventListener("dragover", (e) => {
  if (!hasFiles(e)) return;
  e.preventDefault();
  e.dataTransfer.dropEffect = "copy";
  showDropTargets(true, e.clientX, e.clientY);
});
window.addEventListener("dragleave", (e) => {
  if (!hasFiles(e)) return;
  dragDepth = Math.max(0, dragDepth - 1);
  if (!dragDepth) showDropTargets(false);
});
window.addEventListener("drop", (e) => {
  if (!hasFiles(e)) return;
  e.preventDefault();
  dragDepth = 0;
  showDropTargets(false);
  openFiles([...e.dataTransfer.files], { at: { x: e.clientX, y: e.clientY }, area: areaAt(e.clientX, e.clientY) });
});

document.addEventListener("paste", (e) => {
  if (typing(e)) return;
  const items = [...(e.clipboardData?.items || [])];
  const item = items.find((i) => i.kind === "file" && i.type.startsWith("image/") && i.type !== "image/svg+xml");
  if (item) {
    e.preventDefault();
    const f = item.getAsFile();
    const ext = (item.type.split("/")[1] || "png").replace("jpeg", "jpg");
    openFiles([new File([f], f.name && f.name !== "image.png" ? f.name : `pasted.${ext}`, { type: item.type })]);
    return;
  }
  const text = e.clipboardData?.getData("text/plain") || "";
  if (/^\s*(<\?xml[^>]*>\s*)?(<!--[\s\S]*?-->\s*)*(<!DOCTYPE[^>]*>\s*)?<svg[\s>]/i.test(text)) {
    e.preventDefault();
    loadStudio().then((ok) => {
      if (!ok) return;
      showArea("paint");
      studio.addArtwork({ name: "pasted.svg", svg: text }, { place: true });
    });
  }
});

// --- Download, copy, PNG -------------------------------------------------------------------

// Shapes that touch share their edges exactly, but a renderer anti-aliases each <path> on its own:
// along a shared edge both shapes only partly cover the edge pixels and the background shows
// through as a hairline. Once the shapes have the same color (e.g. the bands of a gradient merged
// into one color) those hairlines look like cuts. Written as one <path>, a shared edge is drawn
// twice in opposite directions and cancels out, so the seam disappears.
const PATH_LINE = /(\r?\n)<path fill="(#[0-9a-f]{6})" opacity="([\d.]+)" d="([^"]*)" \/>/g;

function mergeSameFillPaths(svg) {
  const groups = new Map();
  for (const [, , fill, opacity, d] of svg.matchAll(PATH_LINE)) {
    const key = `${fill} ${opacity}`;
    if (!groups.has(key)) groups.set(key, []);
    groups.get(key).push(d);
  }
  const written = new Set();
  return svg.replace(PATH_LINE, (line, nl, fill, opacity) => {
    const key = `${fill} ${opacity}`;
    if (written.has(key)) return "";
    written.add(key);
    return `${nl}<path fill="${fill}" opacity="${opacity}" d="${groups.get(key).join("")}" />`;
  });
}

function saveBlob(blob, name) {
  const a = document.createElement("a");
  a.href = URL.createObjectURL(blob);
  a.download = name;
  a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 1000);
}

function saveSvg(svg) {
  window.__savedSvg = svg;  // read by tests/remove_bg_check.mjs
  // The SVG text is ASCII with CRLF line endings, exactly as the engine's SVG writer produces it.
  saveBlob(new Blob([svg], { type: "image/svg+xml" }), `${currentName}.svg`);
}

// The SVG as it would be downloaded (with the edits applied); null before a conversion is done.
const exports = new Map();  // export job id -> resolve
let exportSeq = 0;
function finalSvg() {
  if (!currentSvg || !edits || converting) return Promise.resolve(null);
  if (!hasEdits()) return Promise.resolve(mergeSameFillPaths(currentSvg));
  // Edited: the engine writes the SVG (same writer and number format as the unedited result).
  return new Promise((resolve) => {
    const id = `export-${++exportSeq}`;
    exports.set(id, (svg) => resolve(svg && mergeSameFillPaths(svg)));
    const colors = new Uint32Array(edits.n);
    for (let r = 0; r < edits.n; r++)
      if (edits.color[r] && edits.color[r] !== edits.orig[r]) colors[r] = 0x1000000 | parseInt(edits.color[r].slice(1), 16);
    worker.postMessage({ id, kind: "export", flags: edits.removed.slice(), colors });
  });
}

async function download() {
  const svg = await finalSvg();
  if (svg) saveSvg(svg);
}
downloadBtn.addEventListener("click", download);

async function copySvg() {
  const svg = await finalSvg();
  if (!svg) return;
  try {
    await navigator.clipboard.writeText(svg);
    toast("SVG code copied to the clipboard.");
  } catch {
    toast("The browser did not allow copying. Use Download SVG instead.", { error: true });
  }
}

async function downloadPng() {
  const svg = await finalSvg();
  const vb = result.querySelector("svg")?.viewBox.baseVal;
  if (!svg || !vb?.width) return;
  // Twice the original image size (at least 2048 px on the long side, at most 8192).
  const img0 = $("original");
  const long = Math.min(8192, Math.max(2048, 2 * Math.max(img0.naturalWidth, img0.naturalHeight)));
  const scale = long / Math.max(vb.width, vb.height);
  const w = Math.round(vb.width * scale), h = Math.round(vb.height * scale);
  const sized = svg.replace(/<svg\b[^>]*>/, (tag) =>
    tag.replace(/\swidth="[^"]*"/, ` width="${w}"`).replace(/\sheight="[^"]*"/, ` height="${h}"`));
  const url = URL.createObjectURL(new Blob([sized], { type: "image/svg+xml" }));
  try {
    const img = new Image();
    img.src = url;
    await img.decode();
    const canvas = document.createElement("canvas");
    canvas.width = w;
    canvas.height = h;
    canvas.getContext("2d").drawImage(img, 0, 0, w, h);
    const blob = await new Promise((r) => canvas.toBlob(r, "image/png"));
    if (!blob) throw new Error("too large");
    saveBlob(blob, `${currentName}.png`);
  } catch (err) {
    toast(`Could not make the PNG (${err.message}).`, { error: true });
  } finally {
    URL.revokeObjectURL(url);
  }
}

function toggleMenu(open = $("exportmenu").hidden) {
  $("exportmenu").hidden = !open;
  $("exportmore").setAttribute("aria-expanded", String(open));
  if (open) $("exportmenu").querySelector("button").focus();
}
$("exportmore").addEventListener("click", (e) => {
  e.stopPropagation();
  toggleMenu();
});
document.addEventListener("click", (e) => {
  if (!$("exportmenu").hidden && !e.target.closest("#exportsplit")) toggleMenu(false);
});
$("exportmenu").addEventListener("keydown", (e) => {
  if (e.key === "Escape") {
    toggleMenu(false);
    $("exportmore").focus();
  }
});
$("copysvg").addEventListener("click", () => {
  toggleMenu(false);
  copySvg();
});
$("downloadpng").addEventListener("click", () => {
  toggleMenu(false);
  downloadPng();
});

// --- Paint 3D (studio/studio.js) ----------------------------------------------------------------

let studio = null;
let studioLoading = null;

// The vectorized image for Paint 3D: the SVG with the edits applied, and what is needed to open it
// in Vectorize again (the image, settings and edits).
async function svgForStudio() {
  const rev = vectorRev;
  const svg = await finalSvg();
  if (!svg) return null;
  const source = {
    blob: currentFile, name: currentFile.name, type: currentFile.type, colors: colorsChoice, maxPixels: currentMaxPixels,
    orig: edits.orig.slice(), removed: edits.removed.slice(), color: edits.color.slice(),
  };
  return { svg, name: `${currentName}.svg`, rev, source };
}

// Loaded when the page opens (the 3D view is part of it). Resolves to null when it could not be
// loaded (e.g. no WebGL).
function loadStudio() {
  studioLoading ??= import("./studio/studio.js")
    .then((mod) => {
      mod.connect({
        getSvg: svgForStudio,
        revision: () => (currentSvg && edits && !converting ? vectorRev : 0),
        linkedId: () => linkedItemId,
        link: setLink,
        edit: editItem,
        addFiles: (files) => addToLibrary(files),
      });
      studio = mod;
      return mod;
    })
    .catch((err) => {
      console.error(err);
      toast(`The 3D painter could not be loaded: ${err.message}`, { error: true });
      const title = $("viewdrop").querySelector(".vd-title");
      title.textContent = `Paint 3D could not be loaded: ${err.message}`;
      $("viewdrop").disabled = true;
      studioLoading = null;  // the next use tries again
      return null;
    });
  return studioLoading;
}

$("to3d").addEventListener("click", async () => {
  const bg = findBackground();
  if (!(await loadStudio())) return;
  clearTimeout(syncTimer);
  showArea("paint");
  await studio.useVectorized();
  if (bg?.changes.length)
    toast("The artwork still has its background, so it will be painted as a rectangle.", {
      action: "Remove background",
      onAction: () => removeBackground(),  // the library artwork follows (scheduleSync)
    });
});

// --- Editing: remove background, recolor, merge colors, paint shapes ------------------------
//
// Every edit is a list of changes {region, key: "color" | "removed", before, after} so a single
// undo/redo history covers all tools. Removing a shape works like the engine's
// the export settings (the shape is left out of the export, the hole it cut into
// its parent stays). Color edits only change fills; opacity and geometry stay as vectorized.

let edits = null;  // {n, orig[], color[], removed: Uint8Array, undo[], redo[]}
let tool = "select";

const pathsOf = () => [...result.querySelectorAll("path")];
const pathsByRegion = new Map();

function hasEdits() {
  return edits.removed.some((b) => b) || edits.color.some((c, r) => c && c !== edits.orig[r]);
}

function setupEditing(info) {
  const n = info.shapes;
  edits = { n, orig: new Array(n).fill(null), color: new Array(n).fill(null), removed: new Uint8Array(n), undo: [], redo: [] };
  pathsByRegion.clear();
  checked.clear();
  pathsOf().forEach((p, k) => {
    const r = info.pathRegions[k];
    p.dataset.region = r;
    pathsByRegion.set(r, p);
    edits.orig[r] = edits.color[r] = p.getAttribute("fill").toLowerCase();
  });
  $("editpanel").hidden = false;
  setTool(tool);
  refresh();
}

function applyChanges(changes, useAfter) {
  for (const c of changes) edits[c.key][c.region] = useAfter ? c.after : c.before;
}

function commit(changes) {
  if (!edits || converting) return false;
  changes = changes.filter((c) => c.before !== c.after);
  if (!changes.length) return false;
  applyChanges(changes, true);
  edits.undo.push(changes);
  edits.redo = [];
  refresh();
  return true;
}

function undo() {
  const ch = edits?.undo.pop();
  if (!ch) return;
  applyChanges(ch, false);
  edits.redo.push(ch);
  refresh();
}

function redo() {
  const ch = edits?.redo.pop();
  if (!ch) return;
  applyChanges(ch, true);
  edits.undo.push(ch);
  refresh();
}

// Colors in use, most shapes first; colors whose shapes are all removed come last (hidden).
function palette() {
  const groups = new Map();
  for (const [r] of pathsByRegion) {
    const c = edits.color[r];
    if (!groups.has(c)) groups.set(c, { color: c, regions: [], visible: 0 });
    const g = groups.get(c);
    g.regions.push(r);
    if (!edits.removed[r]) g.visible++;
  }
  return [...groups.values()].sort((a, b) => b.visible - a.visible || b.regions.length - a.regions.length);
}

function refresh() {
  vectorRev++;
  for (const [r, p] of pathsByRegion) {
    p.setAttribute("fill", edits.color[r]);
    p.classList.toggle("removed", edits.removed[r] === 1);
  }
  renderUnderlay();
  $("undo").disabled = edits.undo.length === 0;
  $("redo").disabled = edits.redo.length === 0;
  $("resetedits").disabled = !hasEdits();
  renderPalette();
  updateHint();
  scheduleSync();
}

// The preview keeps one <path> per shape so shapes stay clickable. To hide the seams between
// same-color shapes (see mergeSameFillPaths), an underlay below them draws every color used by
// more than one opaque shape as a single path; the seams then show that same color instead of the
// background.
const SVG_NS = "http://www.w3.org/2000/svg";
let underlayFrame = 0;

function renderUnderlay() {
  const svgEl = result.querySelector("svg");
  if (!svgEl) return;
  let layer = svgEl.querySelector("g.underlay");
  if (!layer) {
    layer = document.createElementNS(SVG_NS, "g");
    layer.setAttribute("class", "underlay");
    svgEl.prepend(layer);
  }
  const byFill = new Map();
  for (const [r, p] of pathsByRegion) {
    if (edits.removed[r] || p.getAttribute("opacity") !== "1.00") continue;
    const fill = p.getAttribute("fill");
    if (!byFill.has(fill)) byFill.set(fill, []);
    byFill.get(fill).push(p.getAttribute("d"));
  }
  const merged = [];
  for (const [fill, ds] of byFill) {
    if (ds.length < 2) continue;
    const path = document.createElementNS(SVG_NS, "path");
    path.setAttribute("fill", fill);
    path.setAttribute("d", ds.join(""));
    merged.push(path);
  }
  layer.replaceChildren(...merged);
}

function scheduleUnderlay() {
  if (underlayFrame) return;
  underlayFrame = requestAnimationFrame(() => {
    underlayFrame = 0;
    renderUnderlay();
  });
}

function updateHint() {
  const removed = edits.removed.reduce((a, b) => a + b, 0);
  const text = {
    select: "",
    remove: "Click a shape to remove it, click again to bring it back.",
    fill: "Click a shape to fill it with the color around it.",
    paint: "Click a shape to paint it.",
  }[tool];
  $("edithint").textContent = [text, removed ? `${removed} removed.` : ""].filter(Boolean).join(" ");
  $("summary").hidden = tool !== "select";
}

const checked = new Set();
const EYE = `<svg viewBox="0 0 20 20" aria-hidden="true"><path d="M2 10s3-5.5 8-5.5S18 10 18 10s-3 5.5-8 5.5S2 10 2 10z"/><circle cx="10" cy="10" r="2.5"/></svg>`;
const EYE_OFF = `<svg viewBox="0 0 20 20" aria-hidden="true"><path d="M3 3l14 14M8.2 5A8 8 0 0 1 10 4.5c5 0 8 5.5 8 5.5a14 14 0 0 1-2.4 3M12 15.2a7 7 0 0 1-2 .3c-5 0-8-5.5-8-5.5a14 14 0 0 1 3-3.6"/></svg>`;

function renderPalette() {
  const list = $("colorlist");
  const groups = palette();
  for (const c of [...checked]) if (!groups.some((g) => g.color === c && g.visible)) checked.delete(c);
  $("colorcount").textContent = `(${groups.filter((g) => g.visible).length})`;
  list.replaceChildren(
    ...groups.map((g) => {
      const li = document.createElement("li");
      const hidden = g.visible === 0;
      li.dataset.color = g.color;
      li.classList.toggle("hidden", hidden);
      const n = hidden ? g.regions.length : g.visible;
      li.innerHTML = `
        <input type="checkbox" class="pick" aria-label="Select ${g.color} for merging" ${hidden ? "disabled" : ""}>
        <label class="swatch" title="Change this color everywhere">
          <input type="color" value="${g.color}">
        </label>
        <button type="button" class="name" title="Paint with this color">${g.color}</button>
        <span class="count">${n} shape${n === 1 ? "" : "s"}</span>
        <button type="button" class="eye" title="${hidden ? "Show" : "Hide"} every shape of this color"
                aria-label="${hidden ? "Show" : "Hide"} ${g.color}">${hidden ? EYE_OFF : EYE}</button>`;
      li.querySelector(".swatch").style.background = g.color;
      const box = li.querySelector(".pick");
      box.checked = checked.has(g.color);
      box.addEventListener("change", () => {
        box.checked ? checked.add(g.color) : checked.delete(g.color);
        $("merge").disabled = checked.size < 2;
      });
      const picker = li.querySelector('input[type="color"]');
      picker.addEventListener("input", () => previewRecolor(g, picker.value));
      picker.addEventListener("change", () => finishRecolor(g, picker.value));
      li.querySelector(".name").addEventListener("click", () => {
        setPaintColor(g.color);
        setTool("paint");
      });
      li.querySelector(".eye").addEventListener("click", () => {
        const after = hidden ? 0 : 1;
        commit(g.regions.map((r) => ({ region: r, key: "removed", before: edits.removed[r], after })));
      });
      li.addEventListener("mouseenter", () => !hidden && highlightColor(g.color));
      li.addEventListener("mouseleave", () => highlightColor(null));
      return li;
    }),
  );
  $("merge").disabled = checked.size < 2;
}

function highlightColor(color) {
  result.classList.toggle("spot", color !== null);
  for (const [r, p] of pathsByRegion) p.classList.toggle("spotlit", color !== null && edits.color[r] === color);
}

function previewRecolor(group, value) {
  for (const r of group.regions) pathsByRegion.get(r).setAttribute("fill", value);
  scheduleUnderlay();
}

function finishRecolor(group, value) {
  value = value.toLowerCase();
  commit(group.regions.map((r) => ({ region: r, key: "color", before: edits.color[r], after: value })));
}

$("merge").addEventListener("click", () => {
  const groups = palette().filter((g) => checked.has(g.color));
  if (groups.length < 2) return;
  const target = groups[0].color;  // palette is sorted: the color used by the most shapes wins
  const changes = [];
  for (const g of groups.slice(1))
    for (const r of g.regions) changes.push({ region: r, key: "color", before: edits.color[r], after: target });
  checked.clear();
  commit(changes);
});

$("resetedits").addEventListener("click", () => {
  const changes = [];
  for (let r = 0; r < edits.n; r++) {
    if (edits.color[r] !== edits.orig[r]) changes.push({ region: r, key: "color", before: edits.color[r], after: edits.orig[r] });
    if (edits.removed[r]) changes.push({ region: r, key: "removed", before: 1, after: 0 });
  }
  commit(changes);
});

// --- Remove background -----------------------------------------------------------------------
//
// The background is the color that covers most of the image's edges. Points just inside the
// border are looked up in the visible shapes that reach an edge (topmost first); the shapes of the
// winning color that reach an edge are removed. Shapes of that color inside the artwork (the
// hole of an "O", a white highlight) stay, since they may be part of the design; the toast offers
// to remove them too.

// Shape geometry (getBBox) needs the result laid out; while the work area is hidden (images
// vectorized for the library before the first one is shown), lay it out invisibly.
function measured(fn) {
  if (!work.hidden) return fn();
  const { visibility, position, inset } = work.style;
  Object.assign(work.style, { visibility: "hidden", position: "absolute", inset: "0" });
  work.hidden = false;
  try {
    return fn();
  } finally {
    work.hidden = true;
    Object.assign(work.style, { visibility, position, inset });
  }
}

function findBackground() {
  return measured(findBackgroundNow);
}

function findBackgroundNow() {
  const svgEl = result.querySelector("svg");
  if (!edits || converting || !svgEl) return null;
  const vb = svgEl.viewBox.baseVal;
  const { x: X, y: Y, width: W, height: H } = vb;
  if (!(W > 0 && H > 0)) return null;
  const eps = Math.max(W, H) * 0.002 + 0.5;
  const edge = [];
  for (const [r, p] of pathsByRegion) {
    if (edits.removed[r]) continue;
    const b = p.getBBox();
    if (b.x <= X + eps || b.y <= Y + eps || b.x + b.width >= X + W - eps || b.y + b.height >= Y + H - eps) edge.push([r, p]);
  }
  edge.reverse();  // topmost first
  const inset = Math.min(1, W / 4, H / 4);
  const samples = [];
  const per = 60;
  for (let i = 0; i < per; i++) {
    const t = (i + 0.5) / per;
    samples.push([X + t * W, Y + inset], [X + t * W, Y + H - inset], [X + inset, Y + t * H], [X + W - inset, Y + t * H]);
  }
  const votes = new Map();
  let hits = 0;
  const pt = svgEl.createSVGPoint();
  for (const [x, y] of samples) {
    pt.x = x;
    pt.y = y;
    const hit = edge.find(([, p]) => p.isPointInFill(pt));
    if (!hit) continue;
    hits++;
    const c = edits.color[hit[0]];
    votes.set(c, (votes.get(c) || 0) + 1);
  }
  let color = null, n = 0;
  for (const [c, k] of votes) if (k > n) [color, n] = [c, k];
  if (!color || n < samples.length * 0.35) return { color: null, changes: [], transparent: hits < samples.length * 0.35 };
  const changes = edge.filter(([r]) => edits.color[r] === color).map(([r]) => ({ region: r, key: "removed", before: 0, after: 1 }));
  const inner = [...pathsByRegion.keys()].filter((r) => !edits.removed[r] && edits.color[r] === color && !changes.some((c) => c.region === r));
  return { color, changes, inner };
}

// Returns the number of shapes removed.
function removeBackground({ quiet = false } = {}) {
  const bg = findBackground();
  if (!bg) return 0;
  if (!bg.changes.length) {
    if (!quiet) toast(bg.transparent ? "The background is already transparent." : "No single background color found along the edges. Use the Remove tool (R) to click shapes.");
    return 0;
  }
  commit(bg.changes);
  if (!quiet) {
    const more = bg.inner.length;
    toast(more ? `Background removed. ${more} more shape${more === 1 ? " has" : "s have"} that color inside the artwork.` : "Background removed.", more
      ? { action: `Remove ${more === 1 ? "it" : "those"} too`, onAction: () => commit(bg.inner.map((r) => ({ region: r, key: "removed", before: edits.removed[r], after: 1 }))) }
      : { action: "Undo", onAction: undo });
  }
  return bg.changes.length;
}
$("removebgall").addEventListener("click", () => removeBackground());

// The color that most of a shape's outline borders: points just outside the outline are looked up
// in the other visible shapes (topmost first). Returns null when the background borders it most,
// undefined when it cannot be told.
function surroundingColor(region) {
  const own = pathsByRegion.get(region);
  const others = [...pathsByRegion].filter(([r]) => r !== region && !edits.removed[r]).reverse();
  const len = own.getTotalLength();
  if (!(len > 0)) return undefined;
  const offset = 1.5;
  const samples = Math.min(200, Math.max(16, Math.round(len / 2)));
  const votes = new Map();
  for (let i = 0; i < samples; i++) {
    const at = (i / samples) * len, eps = Math.min(0.5, len / samples / 2);
    const p = own.getPointAtLength(at), a = own.getPointAtLength(Math.max(0, at - eps)), b = own.getPointAtLength(Math.min(len, at + eps));
    const tx = b.x - a.x, ty = b.y - a.y, tl = Math.hypot(tx, ty);
    if (!tl) continue;
    const nx = -ty / tl, ny = tx / tl;
    let q = null;
    for (const side of [1, -1]) {
      const pt = new DOMPoint(p.x + side * nx * offset, p.y + side * ny * offset);
      if (!own.isPointInFill(pt)) {
        q = pt;
        break;
      }
    }
    if (!q) continue;
    let key = null;
    for (const [r, path] of others) {
      if (path.isPointInFill(q)) {
        key = edits.color[r];
        break;
      }
    }
    votes.set(key, (votes.get(key) || 0) + 1);
  }
  let best, bestN = 0;
  for (const [key, n] of votes) if (n > bestN) [best, bestN] = [key, n];
  return bestN ? best : undefined;
}

function setPaintColor(hex) {
  $("paintcolor").value = hex;
  $("painthex").textContent = hex;
}
$("paintcolor").addEventListener("input", () => setPaintColor($("paintcolor").value.toLowerCase()));

function setTool(name) {
  tool = name;
  document.querySelectorAll(".tools .tool").forEach((b) => {
    b.classList.toggle("on", b.dataset.tool === name);
    b.setAttribute("aria-pressed", String(b.dataset.tool === name));
  });
  $("paintrow").hidden = name !== "paint";
  result.classList.toggle("editing", name !== "select");
  result.dataset.tool = name;
  if (edits) updateHint();
}
document.querySelectorAll(".tools .tool").forEach((b) => b.addEventListener("click", () => setTool(b.dataset.tool)));

$("undo").addEventListener("click", undo);
$("redo").addEventListener("click", redo);
result.addEventListener("click", (e) => {
  if (!edits || tool === "select" || converting) return;
  const path = e.target.closest("path");
  if (!path || path.dataset.region === undefined) return;
  const r = Number(path.dataset.region);
  if (tool === "remove") {
    commit([{ region: r, key: "removed", before: edits.removed[r], after: edits.removed[r] ^ 1 }]);
  } else if (tool === "fill") {
    const color = surroundingColor(r);
    if (color === undefined) return;
    const changes = [];
    if (color === null) {
      changes.push({ region: r, key: "removed", before: edits.removed[r], after: 1 });  // only background around it
    } else {
      changes.push({ region: r, key: "color", before: edits.color[r], after: color });
      if (edits.removed[r]) changes.push({ region: r, key: "removed", before: 1, after: 0 });
    }
    commit(changes);
  } else if (tool === "paint") {
    const changes = [{ region: r, key: "color", before: edits.color[r], after: $("paintcolor").value.toLowerCase() }];
    if (edits.removed[r]) changes.push({ region: r, key: "removed", before: 1, after: 0 });  // painting brings it back
    commit(changes);
  }
});

// --- Keyboard ------------------------------------------------------------------------------

function setView(name) {
  const b = document.querySelector(`.seg button[data-view="${name}"]`);
  if (!b) return;
  document.querySelectorAll(".seg button[data-view]").forEach((x) => x.classList.toggle("on", x === b));
  panes.className = `panes ${name}`;
  prefs.set("view", name);
  requestAnimationFrame(() => {
    const c = canvases.find((k) => contentOf(k));
    if (c) clampView(contentOf(c));
    applyView();
  });
}
document.querySelectorAll(".seg button[data-view]").forEach((b) => b.addEventListener("click", () => setView(b.dataset.view)));

const help = $("help");
const showHelp = () => (help.open ? help.close() : help.showModal());
$("helpbtn").addEventListener("click", showHelp);
$("helpclose").addEventListener("click", () => help.close());
help.addEventListener("click", (e) => {
  if (e.target === help) help.close();  // click on the backdrop
});

document.addEventListener("keydown", (e) => {
  if (e.defaultPrevented || typing(e) || help.open) return;
  const mod = e.ctrlKey || e.metaKey;
  const k = e.key.toLowerCase();
  if (!mod && !e.altKey && e.key === "?") {
    e.preventDefault();
    showHelp();
    return;
  }
  if (mod && k === "o" && !e.shiftKey) {
    e.preventDefault();
    if (area === "paint" && studio) $("modelfile").click();
    else fileInput.click();
    return;
  }
  if (area === "paint") return;  // Paint 3D has its own keys (studio.js)
  if (mod) {
    if (k === "z" && !e.shiftKey) undo();
    else if (k === "y" || (k === "z" && e.shiftKey)) redo();
    else if (k === "s" && !e.shiftKey) download();
    else return;
    e.preventDefault();
    return;
  }
  if (e.altKey || work.hidden) return;
  if (e.target.closest?.("button") && (e.key === "Enter" || e.key === " ")) return;
  const tools = { v: "select", r: "remove", f: "fill", p: "paint" };
  if (tools[k] && edits) setTool(tools[k]);
  else if (e.key === "Escape" && edits) setTool("select");
  else if (k === "b" && edits) removeBackground();
  else if (["1", "2", "3"].includes(e.key)) setView(["side", "result", "outline"][Number(e.key) - 1]);
  else if (e.key === "+" || e.key === "=") zoomButton(1.5);
  else if (e.key === "-" || e.key === "_") zoomButton(1 / 1.5);
  else if (e.key === "0") resetView();
  else return;
  e.preventDefault();
});

// --- Zoom and pan, shared by the Original and Vector views ---------------------------------------
//
// One view {s, x, y} (scale, and translation in px) is written to both canvases as CSS variables,
// so whatever is zoomed or dragged in one pane is mirrored in the other.

const view = { s: 1, x: 0, y: 0 };
const MAX_ZOOM = 40;
const canvases = [...document.querySelectorAll(".canvas")];

function applyView() {
  for (const c of canvases) {
    c.style.setProperty("--zs", view.s);
    c.style.setProperty("--zx", `${view.x}px`);
    c.style.setProperty("--zy", `${view.y}px`);
  }
  $("zoomlevel").textContent = `${Math.round(view.s * 100)}%`;
}

// The content element of a canvas and its untransformed layout box (SVG elements have no offsetWidth).
function contentOf(canvas) {
  const el = canvas.querySelector(":scope > img, :scope > svg");
  if (!el) return null;
  const cs = getComputedStyle(el);
  const w = parseFloat(cs.width);
  const h = parseFloat(cs.height);
  if (!(w > 0 && h > 0)) return null;
  return { w, h, left: Math.max(0, (canvas.clientWidth - w) / 2), top: Math.max(0, (canvas.clientHeight - h) / 2) };
}

// Zoom to scale s keeping the point (px, py), in canvas coordinates, still under the cursor.
function zoomAt(canvas, s, px, py) {
  const el = contentOf(canvas);
  if (!el) return;
  s = Math.min(MAX_ZOOM, Math.max(1, s));
  const qx = px - el.left;
  const qy = py - el.top;
  view.x = qx - ((qx - view.x) / view.s) * s;
  view.y = qy - ((qy - view.y) / view.s) * s;
  view.s = s;
  clampView(el);
  applyView();
}

// Keep the zoomed content covering its pane (no panning off into empty space).
function clampView(el) {
  view.x = Math.min(0, Math.max(el.w * (1 - view.s), view.x));
  view.y = Math.min(0, Math.max(el.h * (1 - view.s), view.y));
}

function resetView() {
  view.s = 1;
  view.x = view.y = 0;
  applyView();
}

function zoomButton(factor) {
  const c = canvases.find((k) => k.offsetParent && contentOf(k));
  if (!c) return;
  zoomAt(c, view.s * factor, c.clientWidth / 2, c.clientHeight / 2);
}
$("zoomin").addEventListener("click", () => zoomButton(1.5));
$("zoomout").addEventListener("click", () => zoomButton(1 / 1.5));
$("zoomfit").addEventListener("click", resetView);

let drag = null;
let dragged = false;

for (const canvas of canvases) {
  canvas.addEventListener("wheel", (e) => {
    e.preventDefault();
    const r = canvas.getBoundingClientRect();
    zoomAt(canvas, view.s * Math.exp(-e.deltaY * 0.0015), e.clientX - r.left, e.clientY - r.top);
  }, { passive: false });

  canvas.addEventListener("pointerdown", (e) => {
    if (e.button !== 0) return;
    e.preventDefault();  // no native image/text drag
    drag = { id: e.pointerId, sx: e.clientX, sy: e.clientY, vx: view.x, vy: view.y };
    dragged = false;
  });
  canvas.addEventListener("pointermove", (e) => {
    if (!drag || drag.id !== e.pointerId) return;
    const dx = e.clientX - drag.sx;
    const dy = e.clientY - drag.sy;
    if (!dragged && Math.hypot(dx, dy) < 4) return;
    if (!dragged) {
      dragged = true;
      canvas.setPointerCapture(e.pointerId);
      canvas.classList.add("panning");
    }
    const el = contentOf(canvas);
    if (!el) return;
    view.x = drag.vx + dx;
    view.y = drag.vy + dy;
    clampView(el);
    applyView();
  });
  const endDrag = (e) => {
    if (!drag || drag.id !== e.pointerId) return;
    canvas.classList.remove("panning");
    drag = null;
  };
  canvas.addEventListener("pointerup", endDrag);
  canvas.addEventListener("pointercancel", endDrag);
  canvas.addEventListener("dblclick", resetView);
  canvas.addEventListener("dragstart", (e) => e.preventDefault());
}

// A drag that panned must not also count as a click with the Remove/Paint tools.
result.addEventListener("click", (e) => {
  if (dragged) {
    e.stopImmediatePropagation();
    dragged = false;
  }
}, true);

// The panes change size with the window, the splitter and the view buttons.
new ResizeObserver(() => {
  const c = canvases.find((k) => contentOf(k));
  if (c) clampView(contentOf(c));
  applyView();
}).observe(panes);

// A new image starts unzoomed.
$("original").addEventListener("load", resetView);

// Settings sections remember whether they are open.
for (const sec of document.querySelectorAll("details.sec[data-sec]")) {
  const key = `open.${sec.dataset.sec}`;
  if (prefs.get(key, "1") === "0") sec.open = false;
  sec.addEventListener("toggle", () => prefs.set(key, sec.open ? "1" : "0"));
}

startWorker();
setView(prefs.get("view", "side"));
// …/#it2: the IteraThor IT2 workspace, Paint 3D alone with the IT2 parts (it2/it2.js).
const IT2 = location.hash === "#it2";
addEventListener("hashchange", () => {
  if ((location.hash === "#it2") !== IT2) location.reload();
});
if (IT2) {
  setArea("paint");
  Promise.all([loadStudio(), import("./it2/it2.js")]).then(([mod, it2]) => mod && it2.start(mod));
} else loadStudio();
