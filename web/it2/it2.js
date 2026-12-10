// IteraThor IT2 workspace (the page opened as …/#it2): Paint 3D alone, with the IT2 parts that
// come with the page in a menu instead of opening a file, and textures made for each part's
// areas: click one and it sits exactly on the area.

import { IT2_MODELS } from "./models.js";
import { RING_TEXTURES, groupName, ringTexture } from "./textures.js";
import { textPanel } from "./text-panel.js";

const $ = (id) => document.getElementById(id);

export async function start(studio) {
  studio.setIt2();
  document.title = "IteraThor IT2 · Paint3MF";
  $("paint-title").textContent = "IteraThor IT2";
  document.querySelector(".tagline").textContent = "Pick a part, click a texture, add text, export a multi-color 3MF.";
  document.querySelector('[data-sec="library"] h3').textContent = "Textures";

  const modelSel = $("it2model"), areaSel = $("it2area");
  modelSel.replaceChildren(...IT2_MODELS.map((m) => new Option(m.name, m.id)));
  const saved = localStorage.getItem("it2.model");
  if (IT2_MODELS.some((m) => m.id === saved)) modelSel.value = saved;

  let model = null, area = null;
  async function open(id) {
    const m = IT2_MODELS.find((x) => x.id === id);
    text.pause();
    if (!(await studio.loadModelUrl(m.file, m.file.split("/").pop(), m.turn || 0))) {
      if (model) modelSel.value = model.id;  // stayed on the one before (or it failed)
      if (model) text.show(model, area);
      return;
    }
    model = m;
    localStorage.setItem("it2.model", m.id);
    areaSel.replaceChildren(...m.areas.map((a) => new Option(a.name, a.id)));
    areaSel.hidden = m.areas.length < 2;
    studio.setGuides([...armBoxes(m.cameraArms), ...board(m)]);
    useArea(m.areas[0]);
  }
  function useArea(a) {
    area = a;
    studio.setAreas(model.areas, area);
    studio.setTextures(area ? texturesFor(area) : []);
    text.show(model, area);
  }
  modelSel.addEventListener("change", () => open(modelSel.value));
  areaSel.addEventListener("change", () => useArea(model.areas.find((a) => a.id === areaSel.value)));
  const text = textPanel(studio);
  // Textures and Text: two tabs over the panel (the sections below them stay).
  const tabs = { textures: $("tabtextures"), text: $("tabtext") };
  const showTab = (name) => {
    document.documentElement.dataset.it2tab = name;
    for (const [k, b] of Object.entries(tabs)) b.setAttribute("aria-selected", String(k === name));
    localStorage.setItem("it2.tab", name);
  };
  for (const [k, b] of Object.entries(tabs)) b.addEventListener("click", () => showTab(k));
  showTab(localStorage.getItem("it2.tab") === "text" ? "text" : "textures");
  text.onPick(() => showTab("text"));
  await open(modelSel.value);
}

// Thin boxes on the floor, from the outer wall outward, one per camera arm.
function armBoxes(arms) {
  if (!arms) return [];
  const h = 1, mid = arms.r + arms.d / 2;
  return arms.angles.map((a) => {
    const t = (a * Math.PI) / 180;
    return { x: mid * Math.sin(t), y: mid * Math.cos(t), z: h / 2, w: arms.w, d: arms.d, h, angle: a };
  });
}

// A plain dartboard lying in the middle of a ring part, at real size (451 mm), 20 straight up
// (+Y, 12 o'clock) and so 11 at 9 o'clock. Only drawn to show what the ring goes around.
function board(m) {
  const ring = m.areas.find((a) => a.kind === "ring");
  if (!ring) return [];
  const R = 225.5, px = 1024, k = px / (2 * R), c = px / 2;
  const cv = document.createElement("canvas");
  cv.width = cv.height = px;
  const g = cv.getContext("2d");
  const circle = (r) => {
    g.beginPath();
    g.arc(c, c, r * k, 0, 2 * Math.PI);
  };
  // board, then the scoring area a touch lighter, the double and treble bands lighter again
  circle(R);
  g.fillStyle = "rgba(20, 20, 20, 0.55)";
  g.fill();
  circle(170);
  g.fillStyle = "rgba(255, 255, 255, 0.04)";
  g.fill();
  for (const [a, b] of [[162, 170], [99, 107]]) {
    g.beginPath();
    g.arc(c, c, b * k, 0, 2 * Math.PI);
    g.arc(c, c, a * k, 0, 2 * Math.PI, true);
    g.fillStyle = "rgba(255, 255, 255, 0.07)";
    g.fill();
  }
  g.strokeStyle = "rgba(200, 200, 200, 0.35)";
  g.lineWidth = 1.5;
  for (const r of [170, 162, 107, 99, 15.9, 6.35]) {
    circle(r);
    g.stroke();
  }
  // the 20 segments' wires, 9° either side of each number (20 at the top)
  g.beginPath();
  for (let i = 0; i < 20; i++) {
    const t = ((9 + 18 * i) * Math.PI) / 180;
    g.moveTo(c + 15.9 * k * Math.sin(t), c - 15.9 * k * Math.cos(t));
    g.lineTo(c + 170 * k * Math.sin(t), c - 170 * k * Math.cos(t));
  }
  g.stroke();
  circle(6.35);
  g.fillStyle = "rgba(200, 200, 200, 0.2)";
  g.fill();
  // the numbers, clockwise from 20 at the top, upright like on a real board
  g.fillStyle = "rgba(220, 220, 220, 0.55)";
  g.font = `600 ${Math.round(24 * k)}px system-ui, sans-serif`;
  g.textAlign = "center";
  g.textBaseline = "middle";
  [20, 1, 18, 4, 13, 6, 10, 15, 2, 17, 3, 19, 7, 16, 8, 11, 14, 9, 12, 5].forEach((n, i) => {
    const t = (18 * i * Math.PI) / 180, r = 196 * k;
    g.fillText(String(n), c + r * Math.sin(t), c - r * Math.cos(t));
  });
  return [{ canvas: cv, x: 0, y: 0, z: 0.3, size: 2 * R, angle: 0 }];
}

function texturesFor(area) {
  if (area.kind !== "ring") return [];
  // Grouped by how many colors they use (fewest first), in list order within a group.
  return RING_TEXTURES.map((t) => {
    const made = ringTexture(t.id, area.rIn, area.rOut);
    return { key: `${area.kind}:${area.rIn}:${area.rOut}:${t.id}`, name: t.name, group: groupName(made.colors), ...made };
  }).sort((a, b) => a.colors - b.colors);
}
