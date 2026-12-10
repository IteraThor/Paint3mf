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
    if (!(await studio.loadModelUrl(m.file, m.file.split("/").pop()))) {
      if (model) modelSel.value = model.id;  // stayed on the one before (or it failed)
      if (model) text.show(model, area);
      return;
    }
    model = m;
    localStorage.setItem("it2.model", m.id);
    areaSel.replaceChildren(...m.areas.map((a) => new Option(a.name, a.id)));
    areaSel.hidden = m.areas.length < 2;
    studio.setGuides(armBoxes(m.cameraArms));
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

function texturesFor(area) {
  if (area.kind !== "ring") return [];
  // Grouped by how many colors they use (fewest first), in list order within a group.
  return RING_TEXTURES.map((t) => {
    const made = ringTexture(t.id, area.rIn, area.rOut);
    return { key: `${area.kind}:${area.rIn}:${area.rOut}:${t.id}`, name: t.name, group: groupName(made.colors), ...made };
  }).sort((a, b) => a.colors - b.colors);
}
