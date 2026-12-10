// The Text tab of the IT2 workspace: any number of texts on the current area, each with its own
// font, size, spacing, offset, position, copies and color, drawn over the area's texture (or on
// their own). The texts are placements in Paint 3D (studio.putText); this panel edits them and
// keeps them per part and area for the next visit.

import { ringText, MASK_HEX, LINE_FONTS, fontGroups, foldVariants, fontAvailable, IT2_FONT, loadIt2Font } from "./text.js";

const $ = (id) => document.getElementById(id);
const KEY = "it2.texts";
const DEFAULT = { text: "", font: IT2_FONT, bold: true, italic: false, height: 7, spacing: 0, offset: 0, copies: 1, flip: false, color: "#111111", stroke: false, strokeColor: "#ffffff", mask: false };
const isLine = (font) => LINE_FONTS.some((f) => f.id === font);
const fontName = (font) => LINE_FONTS.find((f) => f.id === font)?.name || (font === IT2_FONT ? "Adventor (Avant Garde)" : font);
const uid = () => (crypto.randomUUID ? crypto.randomUUID() : `${Date.now().toString(36)}${Math.random().toString(36).slice(2)}`);
const css = (spec) => ({
  fontFamily: isLine(spec.font) ? "" : `"${spec.font}", sans-serif`,
  fontWeight: !isLine(spec.font) && spec.bold ? "bold" : "",
  fontStyle: !isLine(spec.font) && spec.italic ? "italic" : "",
});

export function textPanel(studio) {
  const saved = (() => {
    try {
      return JSON.parse(localStorage.getItem(KEY)) || {};
    } catch {
      return {};
    }
  })();
  const el = {
    list: $("textlist"), count: $("textcount"), add: $("textadd"), ed: $("texted"), text: $("ttext"), q: $("tfontq"), fonts: $("tfontlist"),
    local: $("tfontlocal"), file: $("tfontfile"), input: $("tfontinput"), bold: $("tbold"), italic: $("titalic"), flip: $("tflip"),
    color: $("tcolor"), stroke: $("tstroke"), strokeColor: $("tstrokecolor"), mask: $("tmask"), hint: $("thint"),
  };
  const sliders = { height: ["th", "thn"], spacing: ["tsp", "tspn"], offset: ["toff", "toffn"], copies: ["tcopies", "tcopiesn"] };
  const pos = [$("tpos"), $("tposn")];
  let area = null, start = 0, at = null, paused = true, timer = 0, current = null, onPick = () => {};
  let font = DEFAULT.font;  // of the text being edited
  let localFonts = [], fileFonts = [];
  const fontsReady = Promise.all([loadIt2Font(), loadFileFonts()]).then(([, list]) => {
    fileFonts = list;
    renderFonts();
  });
  const installed = fontGroups();

  // --- The fields ------------------------------------------------------------------------------

  const read = () => {
    const spec = { text: el.text.value, font, bold: el.bold.checked, italic: el.italic.checked, flip: el.flip.checked, color: el.color.value,
      stroke: el.stroke.checked, strokeColor: el.strokeColor.value, mask: el.mask.checked };
    for (const [k, [, num]] of Object.entries(sliders)) spec[k] = Number($(num).value) || 0;
    spec.height = Math.max(1, spec.height || DEFAULT.height);
    spec.copies = Math.max(1, Math.round(spec.copies));
    return spec;
  };
  function fill(t) {
    const s = { ...DEFAULT, ...t.spec };
    el.text.value = s.text;
    font = s.font;
    el.bold.checked = s.bold;
    el.italic.checked = s.italic;
    el.flip.checked = s.flip;
    el.color.value = s.color;
    el.stroke.checked = s.stroke;
    el.strokeColor.value = s.strokeColor;
    el.mask.checked = s.mask;
    for (const [k, [range, num]] of Object.entries(sliders)) $(range).value = $(num).value = s[k];
    pos[0].value = pos[1].value = Math.round(t.angle);
    styleFields();
    renderFonts();
    el.fonts.querySelector('[aria-selected="true"]')?.scrollIntoView({ block: "nearest" });
    hint("");
  }
  function styleFields() {
    const line = isLine(font);
    el.bold.disabled = el.italic.disabled = line;
    el.strokeColor.disabled = !el.stroke.checked;
    el.bold.parentElement.title = el.italic.parentElement.title = line ? "The IT2 Line fonts come in their own weights" : "";
    Object.assign(el.text.style, css({ font, bold: el.bold.checked, italic: el.italic.checked }));
  }
  function hint(msg, warn = false) {
    el.hint.textContent = msg;
    el.hint.hidden = !msg;
    el.hint.classList.toggle("warn", warn);
  }

  // Draws a text and puts it on the area. angle: where a new one goes. False when nothing to show.
  function draw(id, spec, angle) {
    if (!area || area.kind !== "ring") return false;
    const made = ringText(area.rIn, area.rOut, spec);
    if (made.empty) return false;
    studio.putText(id, { name: `Text “${spec.text.trim()}”`, svg: made.svg, thumb: made.thumb, spec, from: made.from, to: made.to, angle, base: [MASK_HEX] });
    return made;
  }
  function edit() {
    clearTimeout(timer);
    if (!current) return;
    const spec = read();
    styleFields();
    if (!spec.text.trim()) return hint("Type something, or take it off with ×.", true);
    if (!isLine(spec.font) && !fontAvailable(spec.font)) return hint(`${spec.font} is not on this computer: pick another font.`, true);
    const made = draw(current, spec);
    if (!made) return hint(made === false && isLine(spec.font) ? "None of these characters are in the IT2 Line fonts." : "Nothing to draw.", true);
    const notes = [];
    if (made.missing.length) notes.push(`Not in this font, left out: ${made.missing.join(" ")}`);
    if (made.height < spec.height - 0.05) notes.push(`Made ${made.height.toFixed(1)} mm high: that is all the face holds.`);
    if (Math.abs(made.offset - spec.offset) > 0.05) notes.push(`Offset ${made.offset.toFixed(1)} mm: as far as it goes at this height.`);
    if (made.thicker && made.thin <= 0.02) notes.push(`Thin strokes thickened by ${made.thicker.toFixed(2)} mm so they print.`);
    if (made.thin > 0.02) notes.push(`${Math.round(made.thin * 100)}% of the letters is thinner than 0.4 mm and left out: try Bold, a bigger height or a sturdier font.`);
    if (!made.fits) notes.push(spec.copies > 1 ? "Too long for this many copies: they run into each other." : "Too long: it runs into itself.");
    hint(notes.join(" "), notes.length > 0);
    renderFonts();
  }
  const later = () => {
    clearTimeout(timer);
    timer = setTimeout(edit, 160);
  };
  el.text.addEventListener("input", later);
  for (const x of [el.bold, el.italic, el.flip, el.color, el.stroke, el.strokeColor, el.mask]) x.addEventListener("input", edit);
  for (const [range, num] of Object.values(sliders)) {
    $(range).addEventListener("input", () => (($(num).value = $(range).value), later()));
    $(num).addEventListener("input", () => (($(range).value = $(num).value), later()));
  }
  for (const [a, b] of [pos, [...pos].reverse()])
    a.addEventListener("input", () => {
      b.value = a.value;
      if (current && a.value !== "" && Number.isFinite(Number(a.value))) studio.setTextAngle(current, Number(a.value));
    });

  // --- Fonts -----------------------------------------------------------------------------------

  function renderFonts() {
    const q = el.q.value.trim().toLowerCase();
    const sample = el.text.value.trim() || null;
    const groups = [
      ["IT2", [IT2_FONT]],
      ["Built in: single line, always printable", LINE_FONTS.map((f) => f.id)],
      ["Your font files", fileFonts],
      ...installed,
      ["On this computer", localFonts],
    ];
    if (!groups.some(([, l]) => l.includes(font))) groups.splice(1, 0, ["In use", [font]]);
    const out = [];
    for (const [name, list] of groups) {
      const shown = list.filter((f) => !q || fontName(f).toLowerCase().includes(q));
      if (!shown.length) continue;
      const h = document.createElement("div");
      h.className = "fg";
      h.textContent = name;
      out.push(h);
      for (const f of shown) {
        const b = document.createElement("button");
        b.type = "button";
        b.setAttribute("role", "option");
        b.setAttribute("aria-selected", String(f === font));
        b.innerHTML = `<span class="fs"></span><span class="fn"></span>`;
        const fs = b.querySelector(".fs");
        fs.textContent = sample || fontName(f);
        if (!isLine(f)) fs.style.fontFamily = `"${f}", sans-serif`;
        else fs.style.fontWeight = f === "line" ? "500" : f === "line-bold" ? "700" : "900";
        b.querySelector(".fn").textContent = sample || isLine(f) ? fontName(f) : "";
        b.title = fontName(f);
        b.addEventListener("click", () => {
          font = f;
          renderFonts();
          edit();
        });
        out.push(b);
      }
    }
    if (!out.length) {
      const none = document.createElement("div");
      none.className = "none";
      none.textContent = "No font with that name. Try All my fonts, or load a font file.";
      out.push(none);
    }
    const top = el.fonts.scrollTop;
    el.fonts.replaceChildren(...out);
    el.fonts.scrollTop = top;
  }
  el.q.addEventListener("input", renderFonts);
  el.local.hidden = !("queryLocalFonts" in window);
  el.local.addEventListener("click", async () => {
    try {
      const list = await window.queryLocalFonts();
      const shown = new Set(installed.flatMap(([, l]) => l));
      localFonts = foldVariants([...new Set(list.map((f) => f.family))].sort((a, b) => a.localeCompare(b))).filter((f) => !shown.has(f));
      el.local.hidden = true;
      renderFonts();
    } catch {
      hint("The browser did not give the list of fonts (it needs your permission).", true);
    }
  });
  el.file.addEventListener("click", () => el.input.click());
  el.input.addEventListener("change", async () => {
    const files = [...el.input.files];
    el.input.value = "";
    for (const f of files) {
      const family = f.name.replace(/\.[^.]+$/, "");
      try {
        const data = await f.arrayBuffer();
        await addFont(family, data);
        await storeFont(family, data);
        if (!fileFonts.includes(family)) fileFonts.push(family);
        font = family;
      } catch (err) {
        hint(`Could not read ${f.name} as a font.`, true);
        console.warn(err);
      }
    }
    renderFonts();
    edit();
  });

  // --- The list --------------------------------------------------------------------------------

  function renderList(list) {
    el.count.textContent = list.length ? String(list.length) : "";
    el.list.replaceChildren(
      ...list.map((t) => {
        const li = document.createElement("li");
        li.className = `${t.id === current ? "on" : ""}${t.hidden ? " off" : ""}`;
        li.innerHTML = `<span class="tl"></span><button type="button" class="del" title="Take it off">×</button>`;
        const tl = li.querySelector(".tl");
        const span = document.createElement("span");
        span.textContent = t.spec.text;
        Object.assign(span.style, css(t.spec));
        const small = document.createElement("small");
        small.textContent = fontName(t.spec.font);
        tl.append(span, small);
        li.addEventListener("click", () => {
          current = t.id;
          fill(t);
          studio.selectText(t.id);
        });
        li.querySelector(".del").addEventListener("click", (e) => {
          e.stopPropagation();
          studio.putText(t.id, null);
        });
        return li;
      }),
    );
    el.ed.hidden = !current;
    el.add.textContent = list.length ? "+ Add another text" : "+ Add text";
  }

  // After every change in Paint 3D: the list, the text being edited, saved for the next visit.
  function sync() {
    if (paused || !area) return;
    const list = studio.areaTexts();
    const sel = list.find((t) => t.selected);
    if (sel && sel.id !== current) {
      current = sel.id;
      fill(sel);
      onPick();
    }
    if (current && !list.some((t) => t.id === current)) current = null;
    const t = list.find((x) => x.id === current);
    if (t && document.activeElement !== pos[1]) pos[0].value = pos[1].value = Math.round(t.angle);
    renderList(list);
    saved[at] = list.map((x) => ({ id: x.id, spec: x.spec, angle: x.angle }));
    localStorage.setItem(KEY, JSON.stringify(saved));
  }
  studio.onChange(sync);

  el.add.addEventListener("click", () => {
    if (!area) return;
    const list = studio.areaTexts();
    const last = list.find((t) => t.id === current) || list.at(-1);
    // the look of the last one
    const spec = { ...DEFAULT, ...(last && { ...last.spec, offset: 0, copies: 1 }), text: "Text" };
    const id = uid();
    if (!draw(id, spec, start)) return;
    // All the texts evenly round the ring, clockwise in the order they were added, the first one
    // on the leg (camera arm): 2 texts 180° apart, 3 texts 120°, …
    const n = list.length + 1, base = start;
    studio.setTextAngles(Object.fromEntries([...list.map((t) => t.id), id].map((tid, i) => [tid, base - (i * 360) / n])));
    studio.selectText(id);
    el.text.focus();
    el.text.select();
  });

  return {
    // Before another model opens: its placements go, the saved texts stay.
    pause() {
      paused = true;
    },
    // The area of a part is open: its saved texts back on it.
    async show(model, a) {
      await fontsReady;
      area = a;
      // the first text goes centered on a camera arm when the part has them (Position turns
      // counterclockwise, the arms are given clockwise)
      start = model.cameraArms ? -model.cameraArms.angles[0] : a?.angle ?? 0;
      at = a ? `${model.id}:${a.id}` : null;
      current = null;
      el.list.closest(".sec").hidden = a?.kind !== "ring";
      if (a?.kind === "ring") {
        const lim = Math.floor((a.rOut - a.rIn) / 2 * 10) / 10;
        for (const id of ["toff", "toffn"]) Object.assign($(id), { min: -lim, max: lim });
      }
      const have = new Set(studio.areaTexts().map((t) => t.id));
      for (const t of (at && saved[at]) || []) if (!have.has(t.id) && t.spec?.text?.trim()) draw(t.id, { ...DEFAULT, ...t.spec }, t.angle);
      paused = false;
      sync();
      renderFonts();
    },
    // fn() when a text gets selected on the model (to show this tab).
    onPick(fn) {
      onPick = fn;
    },
  };
}

// --- Font files, kept in this browser (IndexedDB) ---------------------------------------------

function fontDb() {
  return new Promise((resolve, reject) => {
    const r = indexedDB.open("it2-fonts", 1);
    r.onupgradeneeded = () => r.result.createObjectStore("fonts", { keyPath: "family" });
    r.onsuccess = () => resolve(r.result);
    r.onerror = () => reject(r.error);
  });
}
async function storeFont(family, data) {
  const db = await fontDb();
  await new Promise((resolve, reject) => {
    const tx = db.transaction("fonts", "readwrite");
    tx.objectStore("fonts").put({ family, data });
    tx.oncomplete = resolve;
    tx.onerror = () => reject(tx.error);
  });
}
async function addFont(family, data) {
  const face = new FontFace(family, data);
  await face.load();
  document.fonts.add(face);
}
// The font files loaded before, ready to draw with: their family names.
async function loadFileFonts() {
  try {
    const db = await fontDb();
    const all = await new Promise((resolve, reject) => {
      const r = db.transaction("fonts").objectStore("fonts").getAll();
      r.onsuccess = () => resolve(r.result);
      r.onerror = () => reject(r.error);
    });
    const out = [];
    for (const { family, data } of all) {
      try {
        await addFont(family, data);
        out.push(family);
      } catch (err) {
        console.warn("Font skipped:", family, err);
      }
    }
    return out.sort((a, b) => a.localeCompare(b));
  } catch {
    return [];
  }
}
