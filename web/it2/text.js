// Text along a flat ring-shaped area (an IT2 part's face), as an SVG made for that band like the
// ring textures (textures.js: 1 unit = 1 mm, the ring centered in the viewBox).
//
// Two kinds of font: the built-in single-line fonts (center lines drawn with round ends), and any
// font the browser has (installed on this computer, or loaded from a font file): the text is drawn
// on a canvas large and traced back into outlines. Either way the result is cleaned up for
// printing: no stroke and no gap thinner than 0.4 mm (thinner parts are dropped and reported).

import ClipperLib from "../vendor/clipper.mjs";
import { Geo, OVER, INK, UM, uvPaths, closeGaps, openUp, intersect, grow } from "./textures.js";

const { Clipper, ClipperOffset, PolyFillType, JoinType, EndType } = ClipperLib;

// A stroke font: each glyph is center lines on a frame 10 high (0 = baseline, y up), W wide,
// drawn with round ends and joints. Capitals only (lower case is drawn as capitals).
const STROKE_FONT = (() => {
  const L = (...pts) => pts;
  const E = (cx, cy, rx, ry, a0, a1) => {
    const n = Math.max(2, Math.ceil(Math.abs(a1 - a0) / 6));
    return Array.from({ length: n + 1 }, (_, i) => {
      const t = ((a0 + ((a1 - a0) * i) / n) * Math.PI) / 180;
      return [cx + rx * Math.cos(t), cy + ry * Math.sin(t)];
    });
  };
  const at = (cx, cy, rx, ry, a) => E(cx, cy, rx, ry, a, a)[0];
  const dot = (x, y) => L([x, y], [x, y + 0.01]);
  const O = (w) => E(w / 2, 5, w / 2, 5, 0, 360);
  const s5 = at(2.6, 3.2, 2.7, 3.2, 135);
  const g = (W, ...strokes) => ({ W, strokes });
  return {
    A: g(6, L([0, 0], [3, 10], [6, 0]), L([1.05, 3.5], [4.95, 3.5])),
    B: g(5.5, [[0, 5], [0, 10], [3, 10], ...E(3, 7.5, 2.5, 2.5, 90, -90), [0, 5], [0, 0], [3, 0], ...E(3, 2.5, 2.5, 2.5, -90, 90)]),
    C: g(6, E(3.3, 5, 3.3, 5, 45, 315)),
    D: g(6, [[2, 0], [0, 0], [0, 10], [2, 10], ...E(2, 5, 4, 5, 90, -90)]),
    E: g(5, L([5, 10], [0, 10], [0, 0], [5, 0]), L([0, 5], [4, 5])),
    F: g(5, L([5, 10], [0, 10], [0, 0]), L([0, 5], [4, 5])),
    G: g(6.4, [...E(3.2, 5, 3.2, 5, 50, 360)], L([3.6, 5], [6.4, 5])),
    H: g(5, L([0, 0], [0, 10]), L([5, 0], [5, 10]), L([0, 5], [5, 5])),
    I: g(0, L([0, 0], [0, 10])),
    J: g(5, [[5, 10], ...E(2.5, 3, 2.5, 3, 0, -180)]),
    K: g(5, L([0, 0], [0, 10]), L([5, 10], [0, 4]), L([1.7, 6.04], [5, 0])),
    L: g(4.5, L([0, 10], [0, 0], [4.5, 0])),
    M: g(6.5, L([0, 0], [0, 10], [3.25, 3], [6.5, 10], [6.5, 0])),
    N: g(5, L([0, 0], [0, 10], [5, 0], [5, 10])),
    O: g(6.6, O(6.6)),
    P: g(5, [[0, 0], [0, 10], [2.5, 10], ...E(2.5, 7.5, 2.5, 2.5, 90, -90), [0, 5]]),
    Q: g(6.6, O(6.6), L([3.9, 2.6], [6.6, 0])),
    R: g(5, [[0, 0], [0, 10], [2.5, 10], ...E(2.5, 7.5, 2.5, 2.5, 90, -90), [0, 5]], L([2.5, 5], [5, 0])),
    S: g(5.2, [...E(2.6, 7.5, 2.6, 2.5, 30, 270), ...E(2.6, 2.5, 2.6, 2.5, 90, -150)]),
    T: g(6, L([0, 10], [6, 10]), L([3, 10], [3, 0])),
    U: g(5.2, [[0, 10], ...E(2.6, 3, 2.6, 3, 180, 360), [5.2, 10]]),
    V: g(6, L([0, 10], [3, 0], [6, 10])),
    W: g(8.4, L([0, 10], [2.1, 0], [4.2, 7], [6.3, 0], [8.4, 10])),
    X: g(5.5, L([0, 0], [5.5, 10]), L([0, 10], [5.5, 0])),
    Y: g(6, L([0, 10], [3, 5], [6, 10]), L([3, 5], [3, 0])),
    Z: g(5.5, L([0, 10], [5.5, 10], [0, 0], [5.5, 0])),
    Ä: g(6, L([0, 0], [3, 10], [6, 0]), L([1.05, 3.5], [4.95, 3.5]), dot(1.6, 12.4), dot(4.4, 12.4)),
    Ö: g(6.6, O(6.6), dot(1.9, 12.4), dot(4.7, 12.4)),
    Ü: g(5.2, [[0, 10], ...E(2.6, 3, 2.6, 3, 180, 360), [5.2, 10]], dot(1.2, 12.4), dot(4, 12.4)),
    0: g(5.6, O(5.6)),
    1: g(1.8, L([0, 8], [1.8, 10], [1.8, 0])),
    2: g(5.2, [...E(2.6, 7.4, 2.6, 2.6, 160, -30), [0, 0], [5.2, 0]]),
    3: g(5.1, E(2.5, 7.5, 2.5, 2.5, 150, -90), E(2.5, 2.5, 2.6, 2.5, 90, -150)),
    4: g(5.5, L([4, 0], [4, 10], [0, 3], [5.5, 3])),
    5: g(5.3, [[5, 10], [0.5, 10], s5, ...E(2.6, 3.2, 2.7, 3.2, 135, -150)]),
    6: g(5.4, E(2.7, 3.2, 2.7, 3.2, 0, 360), L([0.05, 3.5], [3.6, 10])),
    7: g(5.2, L([0, 10], [5.2, 10], [1.8, 0])),
    8: g(5.2, E(2.6, 7.6, 2.3, 2.4, 0, 360), E(2.6, 2.6, 2.6, 2.6, 0, 360)),
    9: g(5.4, E(2.7, 6.8, 2.7, 3.2, 0, 360), L([5.35, 6.5], [1.8, 0])),
    " ": g(3.2),
    ".": g(0, dot(0, 0)),
    "·": g(0, dot(0, 5)),
    "*": g(5, L([2.5, 2], [2.5, 8]), L([0, 3.5], [5, 6.5]), L([0, 6.5], [5, 3.5])),
    ",": g(0.6, L([0.6, 0.4], [0, -1.6])),
    "!": g(0, L([0, 10], [0, 3.4]), dot(0, 0)),
    "?": g(5, [...E(2.5, 7.5, 2.5, 2.5, 160, -60), [2.5, 3.4]], dot(2.5, 0)),
    ":": g(0, dot(0, 1), dot(0, 6.5)),
    "-": g(3.5, L([0, 5], [3.5, 5])),
    "+": g(5, L([0, 5], [5, 5]), L([2.5, 2.5], [2.5, 7.5])),
    "'": g(0, L([0, 10], [0, 7])),
    "/": g(4, L([0, 0], [4, 10])),
    "#": g(6, L([1.5, 0], [2.5, 10]), L([3.5, 0], [4.5, 10]), L([0, 3.3], [6, 3.3]), L([0, 6.7], [6, 6.7])),
  };
})();
const textChar = (ch) => (ch === "ß" ? "SS" : ch.toUpperCase());

// --- Fonts -------------------------------------------------------------------------------------

// The built-in single-line fonts: stroke width as a share of the capital height.
export const LINE_FONTS = [
  { id: "line", name: "IT2 Line", k: 0.14 },
  { id: "line-bold", name: "IT2 Line Bold", k: 0.2 },
  { id: "line-heavy", name: "IT2 Line Heavy", k: 0.27 },
];
const lineFont = (id) => LINE_FONTS.find((f) => f.id === id);

// The IT2 font: TeX Gyre Adventor, a free version of ITC Avant Garde Gothic (the IT2 lettering),
// in fonts/ with the page (GUST Font License, see NOTICE.md), so it is there on every computer.
export const IT2_FONT = "TeX Gyre Adventor";
let it2Font = null;
export function loadIt2Font() {
  it2Font ??= Promise.all([["regular", "400", "normal"], ["bold", "700", "normal"], ["italic", "400", "italic"], ["bolditalic", "700", "italic"]].map(async ([file, weight, style]) => {
    const face = new FontFace(IT2_FONT, `url("${new URL(`./fonts/texgyreadventor-${file}.otf`, import.meta.url)}")`, { weight, style });
    await face.load();
    document.fonts.add(face);
  })).catch((err) => console.warn("The IT2 font did not load:", err));
  return it2Font;
}

// One font per look, by kind (fonts that look alike are left out: Bold and Italic give the
// weights). Each entry is the same look under the names Windows and macOS give it: the first one
// this browser has is shown.
const FONT_LOOKS = [
  ["Sans serif", [
    ["Arial", "Helvetica Neue", "Helvetica"], ["Arial Black", "Segoe UI Black"], ["Verdana"], ["Bahnschrift", "DIN Alternate"],
    ["Century Gothic", "Futura", "Avenir Next", "Avenir"], ["Franklin Gothic Medium", "Arial Narrow"], ["Gill Sans MT", "Gill Sans", "Optima"],
    ["Tw Cen MT"], ["Arial Rounded MT Bold"],
  ]],
  ["Serif", [
    ["Times New Roman", "Times"], ["Georgia"], ["Palatino Linotype", "Palatino", "Book Antiqua"], ["Rockwell"], ["Cooper Black"],
    ["Bodoni MT", "Didot"], ["Baskerville Old Face", "Baskerville"], ["Garamond"], ["Elephant"],
  ]],
  ["Script and handwriting", [
    ["Segoe Script", "Snell Roundhand"], ["Ink Free", "Marker Felt"], ["Comic Sans MS", "Chalkboard"], ["MV Boli", "Noteworthy"], ["Gabriola"],
    ["Brush Script MT"], ["Lucida Handwriting", "Apple Chancery"], ["Edwardian Script ITC", "Zapfino"], ["Mistral"], ["Bradley Hand ITC", "Bradley Hand"],
    ["Freestyle Script"], ["Kristen ITC"], ["Vladimir Script"], ["Rage Italic"], ["Pristina"],
  ]],
  ["Display", [
    ["Impact"], ["Stencil"], ["Old English Text MT"], ["Algerian"], ["Bauhaus 93"], ["Broadway"], ["Showcard Gothic"], ["Jokerman"],
    ["Chiller"], ["Papyrus"], ["Copperplate Gothic Bold", "Copperplate"], ["Wide Latin"], ["Ravie"], ["Snap ITC"], ["Magneto"],
    ["Playbill"], ["Agency FB"], ["Herculanum", "Trattatello"], ["Curlz MT"], ["Goudy Stout"], ["Castellar"], ["Blackadder ITC"],
  ]],
  ["Monospace", [["Consolas", "Menlo", "SF Mono", "Cascadia Code", "Monaco"], ["Courier New", "Courier"], ["OCR A Extended"]]],
];
// The fonts to offer, by kind: [[kind, [family, …]], …].
export function fontGroups() {
  const seen = [];
  return FONT_LOOKS.map(([kind, looks]) => [kind, looks.map((names) => names.find(fontAvailable)).filter((f) => {
    // a name that is only another font under a second name (Helvetica on Windows is Arial)
    if (!f || seen.some((g) => sameLook(f, g))) return false;
    seen.push(f);
    return true;
  })]);
}

// Font families as "All my fonts" lists them, with the weights and widths of a family (Light,
// SemiBold, Condensed, …) folded into the family when it is there too.
const STYLE_WORDS = /\s+(thin|hairline|extra ?light|ultra ?light|light|semi ?light|book|regular|normal|medium|semi ?bold|demi ?bold|demi|bold|extra ?bold|ultra ?bold|heavy|black|extra ?black|ultra ?black|condensed|semi ?condensed|extra ?condensed|cond|narrow|compressed|expanded|extended|wide|italic|oblique|display|text|caption|small|subhead|banner|[a-z]?light|sb|eb|xb|ul|lt|md|bd|bk|blk|cn|xcn)$/i;
export function foldVariants(families) {
  const base = (f) => {
    while (STYLE_WORDS.test(f)) f = f.replace(STYLE_WORDS, "");
    return f.toLowerCase();
  };
  // one per family: its plain name when there is one, else the shortest
  const best = new Map();
  for (const f of families) {
    const b = base(f), had = best.get(b);
    if (!had || f.length < had.length) best.set(b, f);
  }
  const keep = new Set(best.values());
  return families.filter((f) => keep.has(f));
}

// Two family names that draw exactly alike (one is the other under another name).
function sameLook(a, b) {
  const s = "Hamburgefonstiv QWR 2026";
  probe.font = `40px "${a}", monospace`;
  const wa = probe.measureText(s).width;
  probe.font = `40px "${b}", monospace`;
  return Math.abs(probe.measureText(s).width - wa) < 0.01;
}

// Whether the browser can draw this font family (it is installed or loaded): its letters measure
// differently from all three fallbacks.
const probe = document.createElement("canvas").getContext("2d");
export function fontAvailable(family) {
  if (lineFont(family)) return true;
  const s = "mmmmmmmmmmlli WQ@#0123 Hamburgefonstiv";
  return ["monospace", "serif", "sans-serif"].some((fb) => {
    probe.font = `72px ${fb}`;
    const a = probe.measureText(s).width;
    probe.font = `72px "${family}", ${fb}`;
    return probe.measureText(s).width !== a;
  });
}

// --- Laying the text out (mm, x along the ring, y up, centered on the ink) --------------------

// The text in a single-line font: {paths (Clipper, X = y, Y = x, µm), w, h, missing}.
function lineText(spec, font) {
  const chars = [...spec.text].flatMap((ch) => [...textChar(ch)]);
  const missing = [...new Set(chars.filter((c) => !STROKE_FONT[c]))];
  const k = spec.height / 10, w = Math.max(0.8, spec.height * font.k), gap = Math.max(0.6, 0.12 * spec.height) + (spec.spacing || 0);
  const lines = [];
  let x = 0;
  const shown = chars.filter((c) => STROKE_FONT[c]);
  shown.forEach((c, i) => {
    const gl = STROKE_FONT[c];
    for (const s of gl.strokes) lines.push(s.map(([gx, gy]) => [x + gx * k, gy * k]));
    x += gl.W * k + (i < shown.length - 1 ? w + gap : 0);
  });
  if (!lines.length) return { paths: [], missing };
  const o = new ClipperOffset(2, 0.01 * UM);
  o.AddPaths(lines.map((s) => s.map(([px, py]) => ({ X: Math.round(py * UM), Y: Math.round(px * UM) }))), JoinType.jtRound, EndType.etOpenRound);
  const out = [];
  o.Execute(out, (w / 2) * UM);
  return { paths: Clipper.SimplifyPolygons(out, PolyFillType.pftNonZero), missing };
}

// The text in a browser font, drawn on a canvas with its capitals CAP pixels high and traced.
const CAP = 120;
function fontText(spec) {
  const c = document.createElement("canvas");
  const g = c.getContext("2d");
  const style = `${spec.italic ? "italic " : ""}${spec.bold ? "bold " : ""}`;
  const family = `"${spec.font}", sans-serif`;
  g.font = `${style}100px ${family}`;
  const capH = g.measureText("H").actualBoundingBoxAscent || 70;
  let px = (100 * CAP) / capH;
  const mmPerPx = spec.height / CAP;
  const setup = () => {
    g.font = `${style}${px}px ${family}`;
    g.letterSpacing = `${(spec.spacing || 0) / mmPerPx}px`;
    g.textBaseline = "alphabetic";
  };
  setup();
  const m = g.measureText(spec.text);
  const pad = 4;
  const left = Math.ceil(m.actualBoundingBoxLeft) + pad, asc = Math.ceil(m.actualBoundingBoxAscent) + pad;
  const W = Math.min(32000, left + Math.ceil(m.actualBoundingBoxRight) + pad), H = asc + Math.ceil(m.actualBoundingBoxDescent) + pad;
  if (W <= 2 * pad || H <= 2 * pad) return { paths: [], missing: [] };
  c.width = W;
  c.height = H;
  setup();  // resizing resets the context
  g.fillStyle = "#000";
  g.fillText(spec.text, left, asc);
  const alpha = g.getImageData(0, 0, W, H).data;
  // Contours at half coverage, in mm: x along, y up (from the baseline).
  const loops = marchingSquares(alpha, W, H).map((pts) =>
    pts.map(([x, y]) => ({ X: Math.round((asc - y) * mmPerPx * UM), Y: Math.round((x - left) * mmPerPx * UM) })));
  const paths = Clipper.SimplifyPolygons(Clipper.CleanPolygons(loops, 0.015 * UM), PolyFillType.pftEvenOdd);
  return { paths, missing: [] };
}

// Closed outlines where the alpha channel (RGBA bytes, w × h) crosses half coverage, in pixels
// (pixel centers at whole numbers), along the edges between pixel centers.
function marchingSquares(data, w, h) {
  const a = (x, y) => (x < 0 || y < 0 || x >= w || y >= h ? 0 : data[4 * (y * w + x) + 3] / 255);
  // A point on an edge where the value crosses 0.5: horizontal edges "h" (x → x+1), vertical "v".
  const pts = new Map();
  const cross = (kind, x, y) => {
    const key = `${kind}${x},${y}`;
    if (!pts.has(key)) {
      const va = a(x, y), vb = kind === "h" ? a(x + 1, y) : a(x, y + 1);
      const t = Math.min(1, Math.max(0, (0.5 - va) / (vb - va)));
      pts.set(key, kind === "h" ? [x + t, y] : [x, y + t]);
    }
    return key;
  };
  const links = new Map();  // edge key → the edge keys it is joined to
  const join = (p, q) => {
    if (!links.has(p)) links.set(p, []);
    if (!links.has(q)) links.set(q, []);
    links.get(p).push(q);
    links.get(q).push(p);
  };
  for (let y = -1; y < h; y++) {
    for (let x = -1; x < w; x++) {
      const tl = a(x, y) >= 0.5, tr = a(x + 1, y) >= 0.5, br = a(x + 1, y + 1) >= 0.5, bl = a(x, y + 1) >= 0.5;
      if (tl === tr && tr === br && br === bl) continue;
      const e = [];
      const T = tl !== tr ? cross("h", x, y) : null, B = bl !== br ? cross("h", x, y + 1) : null;
      const L = tl !== bl ? cross("v", x, y) : null, R = tr !== br ? cross("v", x + 1, y) : null;
      for (const k of [T, R, B, L]) if (k) e.push(k);
      if (e.length === 2) join(e[0], e[1]);
      else {
        // a saddle: the middle decides which corners are joined
        const mid = (a(x, y) + a(x + 1, y) + a(x + 1, y + 1) + a(x, y + 1)) / 4 >= 0.5;
        if (mid === tl) (join(T, R), join(L, B));
        else (join(T, L), join(R, B));
      }
    }
  }
  const loops = [], used = new Set();
  for (const start of links.keys()) {
    if (used.has(start)) continue;
    const loop = [];
    let prev = null, cur = start;
    while (cur && !used.has(cur)) {
      used.add(cur);
      loop.push(pts.get(cur));
      const next = links.get(cur).find((k) => k !== prev && !used.has(k)) ?? null;
      prev = cur;
      cur = next;
    }
    if (loop.length > 2) loops.push(loop);
  }
  return loops;
}

const areaOf = (paths) => paths.reduce((s, p) => s + Clipper.Area(p), 0) / UM / UM;

// --- The SVG ------------------------------------------------------------------------------------

// spec: {text, font (a LINE_FONTS id or a font family), bold, italic, height (of the capitals,
// mm), spacing (extra between letters, mm), offset (the text's middle from the band's middle,
// outward, mm), copies (evenly around), flip (tops of the letters inward), color}. The text is
// centered on the top of the artwork (angle 0); a placement turns it.
// Returns {svg, thumb, empty, height (as drawn: smaller when the face holds less), offset (as
// drawn), fits (false when the copies run into each other), missing (characters left out), thicker
// (mm the letters were thickened by to print), thin (share of the letters still too thin to print,
// left out), from / to (the angles, degrees
// clockwise from the top, each copy covers: from[i]..to[i])}.
const STROKE = 0.8;  // mm: two lines of a 0.4 mm nozzle
const MASK = 2;  // mm the mask reaches past the letters (or their stroke)
// The mask's color in the SVG: painted in the model's own filament (the studio maps it to the
// base), so no texture shows under and around the text.
export const MASK_HEX = "#fe01fe";

export function ringText(rIn, rOut, spec) {
  const g = new Geo(Math.ceil(2 * (rOut + OVER + 2)) / 2, rIn, rOut);
  let s = { height: 7, spacing: 0, offset: 0, copies: 1, flip: false, color: INK, font: "line", stroke: false, strokeColor: "#ffffff", mask: false, ...spec };
  const sw = s.stroke ? STROKE : 0;
  const room = g.band - 1.2 - 2 * sw;  // the letters (and their stroke) stay 0.6 mm inside the face
  const lf = lineFont(s.font);
  const draw = (sp) => (lf ? lineText(sp, lf) : fontText(sp));
  let t = draw(s);
  let b = bounds(t.paths);
  let height = s.height;
  if (b && b.h > room) {
    // too high for the face: smaller, to just fit
    height = Math.max(1, (s.height * room) / b.h * 0.995);
    t = draw({ ...s, height });
    b = bounds(t.paths);
  }
  const res = { empty: true, height, offset: 0, fits: true, missing: t.missing, thin: 0, from: [], to: [] };
  if (!b) return { ...res, ...svgOf(g, "", s.color) };
  // Centered on the ink, moved out by the offset (as far as the face allows).
  const maxOff = Math.max(0, (room - b.h) / 2);
  const off = Math.max(-maxOff, Math.min(maxOff, s.offset || 0));
  const dx = -(b.x0 + b.x1) / 2, dy = -(b.y0 + b.y1) / 2;
  const sign = s.flip ? -1 : 1;
  let shape = t.paths.map((p) => p.map(({ X, Y }) => ({ X: Math.round(sign * (X + dy * UM) + off * UM), Y: Math.round(sign * (Y + dx * UM)) })));
  // Printable: nothing thinner than 0.4 mm, no gap narrower than that. Thin parts (hairlines,
  // serifs) are first thickened a little, as little as keeps them; what is still too thin goes.
  let thin = 0, thicker = 0;
  for (const d of [0, 0.06, 0.12, 0.18]) {
    const grown = d ? grow(shape, d) : shape;
    const before = areaOf(grown), out = closeGaps(openUp(grown, 0.2), 0.2);
    thin = before > 0 ? Math.max(0, 1 - areaOf(out) / before) : 0;
    thicker = d;
    if (thin < 0.015 || d === 0.18) {
      shape = out;
      break;
    }
  }
  const half = (g.band / 2) * UM, band = [[{ X: -half, Y: -1e9 }, { X: -half, Y: 1e9 }, { X: half, Y: 1e9 }, { X: half, Y: -1e9 }]];
  // The stroke: the letters grown by its width (holes too small to print filled in), painted
  // under them, so only the ring around them shows.
  const outline = sw ? intersect(closeGaps(grow(shape, sw), 0.2), band) : [];
  // The mask: one rounded patch over the letters and MASK mm around them, the gaps between
  // the letters filled in.
  const mw = s.mask ? sw + MASK : 0;
  const patch = mw ? intersect(closeGaps(grow(shape, mw), 4), band) : [];
  shape = intersect(shape, band);
  const len = 2 * Math.PI * g.mid, n = Math.max(1, Math.round(s.copies));
  const span = b.x1 - b.x0;
  const all = [], rim = [], under = [];
  for (let c = 0; c < n; c++) {
    const du = Math.round(((c * len) / n) * UM);
    for (const p of shape) all.push(p.map(({ X, Y }) => ({ X, Y: Y + du })));
    for (const p of outline) rim.push(p.map(({ X, Y }) => ({ X, Y: Y + du })));
    for (const p of patch) under.push(p.map(({ X, Y }) => ({ X, Y: Y + du })));
    const mid = (c * 360) / n, half = (((span / 2 + Math.max(sw, mw)) / g.mid) * 180) / Math.PI;
    res.from.push(mid - half);
    res.to.push(mid + half);
  }
  return {
    ...res,
    ...svgOf(g, all.length ? uvPaths(g, all) : "", s.color, Math.min(span + 2 * Math.max(sw, mw), len / 2), rim.length ? uvPaths(g, rim) : "", s.strokeColor, under.length ? uvPaths(g, under) : ""),
    empty: !all.length,
    offset: off,
    fits: n * (span + 2 * sw + 1.5) <= len,
    thin,
    thicker,
  };
}

function bounds(paths) {
  if (!paths.length) return null;
  let x0 = Infinity, x1 = -Infinity, y0 = Infinity, y1 = -Infinity;
  for (const p of paths)
    for (const { X, Y } of p) {
      if (Y < x0) x0 = Y;
      if (Y > x1) x1 = Y;
      if (X < y0) y0 = X;
      if (X > y1) y1 = X;
    }
  return { x0: x0 / UM, x1: x1 / UM, y0: y0 / UM, y1: y1 / UM, w: (x1 - x0) / UM, h: (y1 - y0) / UM };
}

// The SVG for the whole ring, and the tile: the first copy (on the top of the ring).
// stroke: the outline under the letters (its color strokeColor), mask: the patch under both
// (MASK_HEX), when there are.
function svgOf(g, d, color, span = 0, stroke = "", strokeColor = "", mask = "") {
  const size = 2 * g.c;
  const body = (d && mask ? `<path fill="${MASK_HEX}" d="${mask}"/>` : "") + (d && stroke ? `<path fill="${strokeColor}" d="${stroke}"/>` : "") + (d ? `<path fill="${color}" d="${d}"/>` : "");
  const svg = (vb) => `<svg xmlns="http://www.w3.org/2000/svg" viewBox="${vb}">${body}</svg>`;
  const s = Math.min(size, Math.max(g.band * 2.4, span + g.band));
  const vb = [g.c - s / 2, g.c - g.mid - s / 2, s, s].map((v) => v.toFixed(2)).join(" ");
  return { svg: svg(`0 0 ${size} ${size}`), thumb: svg(vb) };
}
