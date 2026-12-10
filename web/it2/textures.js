// Textures for a flat ring-shaped area (an IT2 part's face): each one is an SVG made for that
// exact band, from radius rIn to rOut (mm), centered in its viewBox (1 unit = 1 mm). Angle 0 is the
// top of the artwork, going clockwise. No shape and no gap between shapes is thinner than 0.4 mm,
// so everything prints with a 0.4 mm nozzle. Some cover the whole face; others are shapes with the part's own color showing
// around them.
//
// ringTexture(id, rIn, rOut) returns {svg, thumb}: thumb is the same artwork with its viewBox on a
// short piece of the band at the top, for the tile (the whole ring would be a thin circle); colors:
// how many colors it uses.

import ClipperLib from "../vendor/clipper.mjs";

export const OVER = 1.5;  // drawn a little past the band edges, so the whole face is covered
const BOARD = [20, 1, 18, 4, 13, 6, 10, 15, 2, 17, 3, 19, 7, 16, 8, 11, 14, 9, 12, 5];

// In menu order within each group; the groups (1 color, 2 colors, …) come from the colors a
// texture actually uses, see ringTexture().
export const RING_TEXTURES = [
  // One color: shapes on the part's own color
  { id: "darts", name: "Darts", make: darts },
  { id: "numbers1", name: "Numbers", make: numbersOnly },
  { id: "numbersBold", name: "Numbers bold", make: (g) => fontNumbers(g, BOLD) },
  { id: "numbersModern", name: "Numbers modern", make: (g) => fontNumbers(g, MODERN) },
  { id: "wires", name: "Segment wires", make: wires },
  { id: "crosshairs", name: "Crosshairs", make: crosshairs },
  { id: "zigzag", name: "Zigzag", make: zigzag },
  { id: "polka", name: "Polka dots", make: polka },
  { id: "stripes", name: "Stripes", make: stripes },
  { id: "chevrons", name: "Chevrons", make: chevrons },
  { id: "teeth", name: "Teeth", make: teeth },
  { id: "stars", name: "Stars", make: stars },
  { id: "pinstripes", name: "Pinstripes", make: pinstripes },
  { id: "ripples", name: "Ripples", make: ripples },
  // One color, geometric line art
  { id: "greekkey", name: "Greek key", make: greekKey },
  { id: "lattice", name: "Lattice", make: lattice },
  { id: "chain", name: "Chain", make: chain },
  { id: "deco", name: "Deco fans", make: decoFans },
  { id: "truss", name: "Truss", make: truss },
  { id: "herringbone", name: "Herringbone", make: herringbone },
  { id: "hexlines", name: "Hex lines", make: hexLines },
  { id: "braid", name: "Braid", make: braid },
  { id: "diamonds", name: "Diamonds", make: diamonds },
  { id: "frames", name: "Frames", make: frames },
  // Two colors
  { id: "segments2", name: "Segments", make: segments2 },
  { id: "numbers", name: "Board numbers", make: numbers },
  { id: "darts2", name: "Darts", make: darts2 },
  { id: "bezel", name: "Bezel", make: bezel },
  { id: "checkered", name: "Checkered", make: checkered },
  { id: "racing", name: "Racing stripes", make: racing },
  { id: "chevrons2", name: "Chevrons", make: chevrons2 },
  { id: "polka2", name: "Polka dots", make: polka2 },
  { id: "carbon", name: "Carbon", make: carbon },
  { id: "honeycomb", name: "Honeycomb", make: honeycomb },
  { id: "wood", name: "Wood", make: wood },
  { id: "halftone", name: "Halftone", make: halftone },
  // Three colors
  { id: "board", name: "Board", make: board },
  { id: "fire", name: "Fire", make: fire },
  { id: "tricolor", name: "Tricolor", make: tricolor },
  { id: "mosaic", name: "Mosaic", make: mosaic },
  { id: "confetti", name: "Confetti", make: confetti },
  { id: "wave", name: "Wave", make: wave },
  // Four colors
  { id: "segments", name: "Dart segments", make: segments },
  { id: "flames", name: "Flames", make: flames },
];
export const groupName = (colors) => (colors === 1 ? "1 color" : `${colors} colors`);
export const INK = "#111111";  // the one color (its filament can be changed)

export function ringTexture(id, rIn, rOut) {
  const t = RING_TEXTURES.find((x) => x.id === id);
  const size = Math.ceil(2 * (rOut + OVER + 2));
  const g = new Geo(size / 2, rIn, rOut);
  const layers = t.make(g);
  const colors = new Set(layers.map((l) => l[0].toLowerCase())).size;
  const body = layers.map(([color, d, evenodd]) => `<path fill="${color}"${evenodd ? ' fill-rule="evenodd"' : ""} d="${d}"/>`).join("");
  const svg = (vb) => `<svg xmlns="http://www.w3.org/2000/svg" viewBox="${vb}">${body}</svg>`;
  const s = Math.min(size, (rOut - rIn) * 2.4);
  const thumbVb = [size / 2 - s / 2, size / 2 - (rIn + rOut) / 2 - s / 2, s, s].map((v) => v.toFixed(2)).join(" ");
  return { svg: svg(`0 0 ${size} ${size}`), thumb: svg(thumbVb), colors };
}

// Polar drawing helpers for one band.
export class Geo {
  constructor(c, rIn, rOut) {
    Object.assign(this, { c, rIn, rOut, mid: (rIn + rOut) / 2, band: rOut - rIn, r0: rIn - OVER, r1: rOut + OVER });
  }
  // (radius mm, angle degrees clockwise from the top) to SVG coordinates.
  pt(r, a) {
    const t = (a * Math.PI) / 180;
    return [this.c + r * Math.sin(t), this.c - r * Math.cos(t)];
  }
  // du mm along the ring (clockwise) and dv mm outward from (r, a).
  local(r, a, du, dv) {
    return this.pt(r + dv, a + ((du / r) * 180) / Math.PI);
  }
  arc(r, a0, a1, step = 0.5) {
    const n = Math.max(2, Math.floor(Math.abs(a1 - a0) / step) + 1);
    return Array.from({ length: n }, (_, i) => this.pt(r, a0 + ((a1 - a0) * i) / (n - 1)));
  }
  sector(r0, r1, a0, a1) {
    return poly([...this.arc(r1, a0, a1), ...this.arc(r0, a1, a0)]);
  }
  annulus(r0 = this.r0, r1 = this.r1) {
    return `${poly(this.arc(r1, 0, 360).slice(0, -1))} ${poly(this.arc(r0, 360, 0).slice(0, -1))}`;
  }
}
const poly = (pts) => "M" + pts.map(([x, y]) => `${x.toFixed(3)},${y.toFixed(3)}`).join(" L") + " Z";

// A small seeded random generator, so a texture looks the same every time.
function rng(seed) {
  return () => {
    seed = (seed * 1664525 + 1013904223) >>> 0;
    return seed / 4294967296;
  };
}

// 20 black / cream wedges lined up with the board (20 at the top), red / green "double" stripe outside.
function segments(g) {
  const black = [], cream = [], red = [], green = [];
  const split = g.rOut - Math.min(3.2, g.band * 0.25);
  for (let k = 0; k < 20; k++) {
    const a0 = k * 18 - 9, a1 = k * 18 + 9;
    (k % 2 ? cream : black).push(g.sector(g.r0, split, a0, a1));
    (k % 2 ? green : red).push(g.sector(split, g.r1, a0, a1));
  }
  return [["#111111", black.join(" ")], ["#f1e4c3", cream.join(" ")], ["#c8102e", red.join(" ")], ["#00843d", green.join(" ")]];
}

// White numbers in board order on black, each centered on its segment, thin lines between.
const FONT = {
  0: ["01110", "10001", "10011", "10101", "11001", "10001", "01110"],
  1: ["00100", "01100", "00100", "00100", "00100", "00100", "01110"],
  2: ["01110", "10001", "00001", "00010", "00100", "01000", "11111"],
  3: ["11110", "00001", "00001", "01110", "00001", "00001", "11110"],
  4: ["00010", "00110", "01010", "10010", "11111", "00010", "00010"],
  5: ["11111", "10000", "11110", "00001", "00001", "10001", "01110"],
  6: ["00110", "01000", "10000", "11110", "10001", "10001", "01110"],
  7: ["11111", "00001", "00010", "00100", "01000", "01000", "01000"],
  8: ["01110", "10001", "10001", "01110", "10001", "10001", "01110"],
  9: ["01110", "10001", "10001", "01111", "00001", "00010", "01100"],
};
function numbers(g) {
  const white = boardDigits(g);
  const half = ((0.5 / g.mid) * 180) / Math.PI;  // 1 mm wide lines
  for (let k = 0; k < 20; k++) white.push(g.sector(g.r0, g.r1, k * 18 - 9 - half, k * 18 - 9 + half));
  return [["#111111", g.annulus(), true], ["#f5f5f5", white.join(" ")]];
}
function boardDigits(g) {
  const px = Math.min(1.5, (g.band * 0.78) / 7);
  const white = [];
  BOARD.forEach((n, k) => {
    const text = String(n), a = k * 18;
    const w = text.length * 6 * px - px;
    [...text].forEach((ch, i) => {
      FONT[ch].forEach((bits, row) => {
        for (let c = 0; c < 5; ) {
          if (bits[c] !== "1") {
            c++;
            continue;
          }
          let e = c;
          while (e < 5 && bits[e] === "1") e++;  // a run of pixels is one bar
          // widened 0.2 px each side: pixels that touch only at a corner overlap 0.4 px (printable)
          const u0 = -w / 2 + i * 6 * px + (c - 0.2) * px, u1 = -w / 2 + i * 6 * px + (e + 0.2) * px;
          const v1 = 3.5 * px - row * px, v0 = v1 - px;
          white.push(poly([g.local(g.mid, a, u0, v0), g.local(g.mid, a, u1, v0), g.local(g.mid, a, u1, v1), g.local(g.mid, a, u0, v1)]));
          c = e;
        }
      });
    });
  });
  return white;
}

// Two rows of black / white squares.
function checkered(g) {
  const n = 2 * Math.round((Math.PI * g.mid) / (g.band / 2));
  const step = 360 / n;
  const black = [], white = [];
  [[g.r0, g.mid], [g.mid, g.r1]].forEach(([r0, r1], row) => {
    for (let k = 0; k < n; k++) ((k + row) % 2 ? white : black).push(g.sector(r0, r1, k * step, (k + 1) * step));
  });
  return [["#f5f5f5", white.join(" ")], ["#111111", black.join(" ")]];
}

// A 2 x 2 twill of dark and lighter gray cells.
function carbon(g) {
  const rows = 3, cell = g.band / rows;
  const n = 4 * Math.floor((2 * Math.PI * g.mid) / cell / 4);
  const step = 360 / n;
  const dark = [], light = [];
  for (let row = 0; row < rows; row++) {
    const r0 = row ? g.rIn + row * cell : g.r0;
    const r1 = row === rows - 1 ? g.r1 : g.rIn + (row + 1) * cell;
    for (let k = 0; k < n; k++) ((k + row) % 4 < 2 ? dark : light).push(g.sector(r0, r1, k * step, (k + 1) * step));
  }
  return [["#1b1b1b", dark.join(" ")], ["#4a4a4a", light.join(" ")]];
}

// Gold hexagons with black gaps.
function honeycomb(g) {
  const s = 3.6, gap = 0.9;
  const pu = Math.sqrt(3) * s, pv = 1.5 * s, rr = s - gap / Math.sqrt(3);
  const hexes = [];
  const rows = Math.ceil(g.band / pv / 2) + 1;
  // The same number of cells in every row, so each row stays half a cell over from the next all
  // the way around (a count per row's own length drifts, and the cells pile up in places).
  const n = Math.round((2 * Math.PI * g.mid) / pu);
  for (let row = -rows; row <= rows; row++) {
    const r = g.mid + row * pv;
    if (r - s > g.r1 || r + s < g.r0) continue;
    for (let k = 0; k < n; k++) {
      const a = ((k + (row % 2 ? 0.5 : 0)) * 360) / n;
      const pts = [];
      for (let j = 0; j < 6; j++) pts.push(g.local(r, a, rr * Math.sin((j * Math.PI) / 3), rr * Math.cos((j * Math.PI) / 3)));
      hexes.push(poly(pts));
    }
  }
  return [["#111111", g.annulus(), true], ["#f2a900", hexes.join(" ")]];
}

// Teal inside, navy outside, a white ribbon between them.
function wave(g) {
  const amp = Math.min(3.6, g.band * 0.27);
  const edge = (off) => Array.from({ length: 1440 }, (_, i) => g.pt(g.mid + off + amp * Math.sin((i * 0.25 * 40 * Math.PI) / 180), i * 0.25));
  const teal = `${poly(edge(-0.6))} ${poly(g.arc(g.r0, 360, 0).slice(0, -1))}`;
  const navy = `${poly(g.arc(g.r1, 0, 360).slice(0, -1))} ${poly(edge(0.6).reverse())}`;
  return [["#f5f5f5", g.annulus(), true], ["#00a19a", teal, true], ["#14265c", navy, true]];
}

// Hot-rod flames streaming around the ring, on black: groups of licks, each a rounded head that
// tapers into a curling tongue, red with an orange and a yellow core. Every group is different.
function flames(g) {
  return [["#111111", g.annulus(), true], ...flameLayers(g)];
}

// The red, orange and yellow layers of the flames (see flames); made once per band (Fire uses them too).
const flameCache = new Map();
function flameLayers(g) {
  const key = `${g.rIn}:${g.rOut}`;
  if (!flameCache.has(key)) flameCache.set(key, makeFlames(g));
  return flameCache.get(key);
}
function makeFlames(g) {
  const rnd = rng(17);
  const len = 2 * Math.PI * g.mid, edge = g.band / 2 - 0.6;  // licks keep 0.6 mm in from the edges
  const D = 1.0;  // each core sits this far in from the layer around it
  const layers = [[], [], []];
  // one lick: head at (u0, v0), streaming back (counterclockwise) for L mm
  const lick = (u0, v0, L, H, A, waves, ph, curl) => {
    const N = Math.ceil(L / 0.6), nose = Math.min(0.4, (1.2 * H) / L);
    const center = [], half = [];
    for (let i = 0; i <= N; i++) {
      const t = i / N;
      const h = t < nose ? H * Math.sqrt(1 - ((nose - t) / nose) ** 2) : H * (1 - ((t - nose) / (1 - nose)) ** 1.6);  // fat, then to a point
      let v = v0 + A * Math.sin(Math.PI * waves * t + ph) * Math.min(1, t * 2) * (0.6 + 0.6 * t) + curl * t ** 3;  // waving more toward the tip
      v = Math.max(-edge + h, Math.min(edge - h, v));
      center.push([u0 - t * L, v]);
      half.push(h);
    }
    layers.forEach((out, k) => {
      // this layer: the lick shrunk by k * D, cut off where it gets thinner than 0.6 mm
      const idx = half.map((h, i) => (h - k * D >= 0.3 ? i : -1)).filter((i) => i >= 0);
      if (idx.length < 3) return;
      const left = [], right = [];
      for (const i of idx) {
        const [ua, va] = center[Math.max(0, i - 1)], [ub, vb] = center[Math.min(N, i + 1)];
        const l = Math.hypot(ub - ua, vb - va) || 1, w = half[i] - k * D;
        const nu = (-(vb - va) / l) * w, nv = ((ub - ua) / l) * w;
        left.push([center[i][0] + nu, center[i][1] + nv]);
        right.push([center[i][0] - nu, center[i][1] - nv]);
      }
      out.push([...left, ...right.reverse()]);
    });
  };
  const n = Math.max(3, Math.round(len / 70)), P = len / n;
  for (let k = 0; k < n; k++) {
    const u = k * P + (rnd() - 0.5) * 10;
    const count = 4 + Math.floor(rnd() * 2);
    for (let j = 0; j < count; j++) {
      // heads fanned across the band and fused into one front; the middle ones longest
      const f = count === 1 ? 0 : j / (count - 1) - 0.5;  // -0.5 … 0.5 across the band
      const H = 2.5 + rnd() * 0.9 - Math.abs(f) * 0.8;
      const L = (75 - Math.abs(f) * 50) * (0.75 + rnd() * 0.5);
      lick(u - Math.abs(f) * 10 - rnd() * 4, f * 8.5 + (rnd() - 0.5), L, H,
        2 + rnd() * 1.6, 1 + rnd() * 0.7, rnd() * 6.3, (rnd() - 0.5) * 5);
    }
  }
  // Where tongues cross, their outlines and cores leave slivers far too thin to print. So each color
  // is merged into one shape and cleaned up: gaps and pieces under 0.6 mm are filled in or rounded
  // away, and every core keeps 0.6 mm inside the color around it.
  const [red, orange, yellow] = cleanNested(layers, len, edge, 0.3, 0.6);
  return [["#c8102e", uvPaths(g, red), true], ["#ff6a13", uvPaths(g, orange), true], ["#ffd100", uvPaths(g, yellow), true]];
}

// --- Cleaning shapes up for printing (Clipper, in µm) ----------------------------------------

const { Clipper, ClipperOffset, ClipType, PolyType, PolyFillType, JoinType, EndType } = ClipperLib;
export const UM = 1000;

function clipOp(a, b, type) {
  const c = new Clipper();
  c.AddPaths(a, PolyType.ptSubject, true);
  if (b) c.AddPaths(b, PolyType.ptClip, true);
  const out = [];
  c.Execute(type, out, PolyFillType.pftNonZero, PolyFillType.pftNonZero);
  return out;
}
const unite = (a) => clipOp(a, null, ClipType.ctUnion);
export const intersect = (a, b) => clipOp(a, b, ClipType.ctIntersection);
// The shape grown by d mm (shrunk, for d < 0), with round corners.
export function grow(paths, d) {
  const o = new ClipperOffset(2, 0.01 * UM);
  o.AddPaths(Clipper.CleanPolygons(paths, 0.002 * UM), JoinType.jtRound, EndType.etClosedPolygon);
  const out = [];
  o.Execute(out, d * UM);
  return Clipper.CleanPolygons(out, 0.002 * UM);
}
export const closeGaps = (p, r) => grow(grow(p, r), -r);  // fills in gaps narrower than 2r
export const openUp = (p, r) => grow(grow(p, -r), r);  // drops anything thinner than 2r

// Nested layers (u, v polygons, mm; each painted over the one before) cleaned up: every visible
// piece of every layer, and of the background, at least 2r thick, each layer at least m inside the
// one before, and the first within v = ±edge. The band is len mm long and closes on itself.
function cleanNested(layers, len, edge, r, m) {
  // X is v and Y is u: Clipper sweeps along Y, and the band is long and narrow (much faster this way)
  const window = (u0, u1, v) => [[{ X: -v * UM, Y: u0 * UM }, { X: -v * UM, Y: u1 * UM }, { X: v * UM, Y: u1 * UM }, { X: v * UM, Y: u0 * UM }]];
  const out = [];
  let outer = window(-len, 2 * len, edge);
  for (const polys of layers) {
    // a shape across the seam also one turn on, so the cleanup sees both sides of it
    const paths = [];
    for (const pts of polys) {
      const us = pts.map(([u]) => u), lo = Math.min(...us), hi = Math.max(...us);
      const shifts = [0];
      if (lo < 5) shifts.push(len);
      if (hi > len - 5) shifts.push(-len);
      for (const shift of shifts) {
        const p = pts.map(([u, v]) => ({ X: Math.round(v * UM), Y: Math.round((u + shift) * UM) }));
        if (!Clipper.Orientation(p)) p.reverse();
        paths.push(p);
      }
    }
    let shape = closeGaps(openUp(Clipper.SimplifyPolygons(Clipper.CleanPolygons(paths, 0.002 * UM), PolyFillType.pftNonZero), r), r);
    shape = openUp(intersect(shape, outer), r);
    out.push(shape);
    outer = grow(shape, -m);
  }
  return out.map((shape) => intersect(shape, window(0, len, 2 * edge)));
}

// Clipper paths (X = v, Y = u, µm; see cleanNested) as SVG path data, following the ring's curve.
export function uvPaths(g, paths) {
  return paths.map((p) => {
    const pts = [];
    p.forEach((a, i) => {
      const b = p[(i + 1) % p.length];
      const u0 = a.Y / UM, v0 = a.X / UM, u1 = b.Y / UM, v1 = b.X / UM;
      const n = Math.max(1, Math.ceil(Math.abs(u1 - u0) / 1.5));
      for (let j = 0; j < n; j++) pts.push(g.local(g.mid, 0, u0 + ((u1 - u0) * j) / n, v0 + ((v1 - v0) * j) / n));
    });
    return poly(pts);
  }).join(" ");
}

// Dark grain lines wandering along a light wood band, breaking off now and then.
function wood(g) {
  const rnd = rng(7);
  const lines = [];
  // All lines follow one shared wave (0.5 mm), each with a small wobble of its own (0.25 mm), so
  // neighbours never cross. Lines are up to 1.4 mm wide: centered 2 mm in from the edges and 2.4 mm
  // apart they keep at least 0.5 mm of the light wood between them and to the edges.
  const flow = [rnd() * 6.3, rnd() * 6.3];
  const shared = (x) => 0.3 * Math.sin(3 * x + flow[0]) + 0.2 * Math.sin(11 * x + flow[1]);
  const span = g.band - 4;
  const count = Math.max(2, Math.floor(span / 2.4) + 1);
  for (let i = 0; i < count; i++) {
    const base = g.rIn + 2 + (i * span) / (count - 1);
    const ph = rnd() * 6.3;
    const width = 0.9 + rnd() * 0.5;
    const rAt = (a) => {
      const x = (a * Math.PI) / 180;
      return base + shared(x) + 0.25 * Math.sin(29 * x + ph);
    };
    const start = rnd() * 360;
    for (let a = start; a < start + 360 - 6; ) {
      const length = Math.min(25 + rnd() * 45, start + 360 - 3 - a);  // never closer than 3° to the first
      const seg = Array.from({ length: Math.floor(length / 0.5) }, (_, j) => a + j * 0.5);
      if (seg.length > 4) {
        // tapering ends, but never thinner than 0.6 mm: they end blunt
        const taper = (j) => Math.max(0.6 / width, Math.min(1, j / 8, (seg.length - 1 - j) / 8));
        const outer = seg.map((s, j) => g.pt(rAt(s) + (width / 2) * taper(j), s));
        const inner = seg.map((s, j) => g.pt(rAt(s) - (width / 2) * taper(j), s));
        lines.push(poly([...outer, ...inner.reverse()]));
      }
      a += length + 3 + rnd() * 12;
    }
  }
  return [["#c8955a", g.annulus(), true], ["#6b3e1f", lines.join(" ")]];
}

// Blue dots on black that grow and shrink twice around the ring.
function halftone(g) {
  const pitch = 4.5;
  const dots = [];
  const rows = Math.max(1, Math.round(g.band / pitch));
  const n = Math.round((2 * Math.PI * g.mid) / pitch);  // the same in every row, so the stagger holds
  for (let row = 0; row < rows; row++) {
    const r = g.rIn + g.band / rows / 2 + (row * g.band) / rows;
    for (let k = 0; k < n; k++) {
      const a = ((k + (row % 2 ? 0.5 : 0)) * 360) / n;
      const d = 0.9 + 2.7 * (0.5 + 0.5 * Math.cos((2 * a * Math.PI) / 180));
      const pts = [];
      for (let j = 0; j < 12; j++) pts.push(g.local(r, a, (d / 2) * Math.cos((j * Math.PI) / 6), (d / 2) * Math.sin((j * Math.PI) / 6)));
      dots.push(poly(pts));
    }
  }
  return [["#111111", g.annulus(), true], ["#00b5e2", dots.join(" ")]];
}

// A watch-style scale: white ticks on black, long ones on the segment edges.
function bezel(g) {
  const ticks = [];
  const deg = (mm) => ((mm / 2 / g.mid) * 180) / Math.PI;
  for (let k = 0; k < 180; k++) {
    const a = k * 2 - 9;
    if (k % 9 === 0) ticks.push(g.sector(g.r0, g.r1, a - deg(2.4), a + deg(2.4)));
    else if (k % 3 === 0) ticks.push(g.sector(g.rOut - g.band * 0.52, g.r1, a - deg(1.6), a + deg(1.6)));
    else ticks.push(g.sector(g.rOut - g.band * 0.3, g.r1, a - deg(1.6), a + deg(1.6)));
  }
  return [["#111111", g.annulus(), true], ["#f5f5f5", ticks.join(" ")]];
}

// --- One color -----------------------------------------------------------------------------

// A shape in local coordinates (u mm along the ring clockwise, v mm outward) at (r, a).
const shape = (g, r, a, pts) => poly(pts.map(([u, v]) => g.local(r, a, u, v)));
const circle = (g, r, a, rad, n = 20) => shape(g, r, a, Array.from({ length: n }, (_, j) => [rad * Math.cos((2 * Math.PI * j) / n), rad * Math.sin((2 * Math.PI * j) / n)]));
const ring = (g, r, a, r0, r1) => `${circle(g, r, a, r1, 28)} ${shape(g, r, a, Array.from({ length: 28 }, (_, j) => [r0 * Math.cos((-2 * Math.PI * j) / 28), r0 * Math.sin((-2 * Math.PI * j) / 28)]))}`;

// Darts flying clockwise around the ring, one on each segment's center and one on each edge.
function darts(g) {
  const s = Math.min(1, g.band / 13.5);
  const half = [[13, 0.25], [8.5, 0.55], [8, 1.25], [1.5, 1.25], [1, 0.5], [-5, 0.5], [-8.5, 4.6], [-13, 4.6], [-11, 0.5]].map(([u, v]) => [u * s, v * s]);
  const pts = [...half, ...half.slice().reverse().map(([u, v]) => [u, -v])];  // the top, mirrored; a flat tip
  const out = [];
  for (let k = 0; k < 40; k++) out.push(shape(g, g.mid, k * 9, pts));
  return [[INK, out.join(" ")]];
}
// The same darts, the flights in a second color.
function darts2(g) {
  const s = Math.min(1, g.band / 13.5);
  const flight = [[-4.5, 0], [-8.5, 4.6], [-13, 4.6], [-11, 0], [-13, -4.6], [-8.5, -4.6]].map(([u, v]) => [u * s, v * s]);
  const half = [[13, 0.25], [8.5, 0.55], [8, 1.25], [1.5, 1.25], [1, 0.5], [-7, 0.5]].map(([u, v]) => [u * s, v * s]);
  const body = [...half, ...half.slice().reverse().map(([u, v]) => [u, -v])];
  const flights = [], bodies = [];
  for (let k = 0; k < 40; k++) {
    flights.push(shape(g, g.mid, k * 9, flight));
    bodies.push(shape(g, g.mid, k * 9, body));
  }
  return [["#c8102e", flights.join(" ")], [INK, bodies.join(" ")]];
}


// The board numbers alone.
function numbersOnly(g) {
  return [[INK, boardDigits(g).join(" ")]];
}

// The board's wires: lines on the segment edges between two thin rings.
function wires(g) {
  const w = 1.0, inset = 1.6;
  const half = ((w / 2 / g.mid) * 180) / Math.PI;
  const rings = [g.annulus(g.rIn + inset, g.rIn + inset + w), g.annulus(g.rOut - inset - w, g.rOut - inset)];
  const lines = [];
  for (let k = 0; k < 20; k++) lines.push(g.sector(g.rIn + inset, g.rOut - inset, k * 18 - 9 - half, k * 18 - 9 + half));
  // separate paths: where they cross, one fill rule would cut holes
  return [[INK, rings.join(" "), true], [INK, lines.join(" ")]];
}

// Crosshairs (a ring with four ticks) on each segment's center.
function crosshairs(g) {
  const R = Math.min(5, g.band / 2 - 0.9);
  const rings = [], out = [];
  for (let k = 0; k < 20; k++) {
    const a = k * 18;
    rings.push(ring(g, g.mid, a, R - 1, R));
    for (const [du, dv] of [[1, 0], [-1, 0], [0, 1], [0, -1]]) {
      const [a0, a1] = [R * 0.25, R + 1.3];
      const w = 0.5;
      const p = dv ? [[-w, a0], [w, a0], [w, a1], [-w, a1]] : [[a0, -w], [a1, -w], [a1, w], [a0, w]];
      out.push(shape(g, g.mid, a, p.map(([u, v]) => [u * (du || 1), v * (dv || 1)])));
    }
  }
  return [[INK, rings.join(" "), true], [INK, out.join(" ")]];
}

// A zigzag ribbon running between the edges.
function zigzag(g) {
  const amp = g.band / 2 - 2.2, w = 1.6, period = 12;
  const n = Math.round((2 * Math.PI * g.mid) / period) * 2;
  const top = [], bottom = [];
  for (let i = 0; i < n; i++) {
    const a = (i * 360) / n, v = i % 2 ? amp : -amp;
    top.push(g.pt(g.mid + v + w / 2, a));
    bottom.push(g.pt(g.mid + v - w / 2, a));
  }
  return [[INK, `${poly(top)} ${poly(bottom.reverse())}`, true]];
}

// Staggered dots in three rows.
function polka(g) {
  const pitch = g.band / 3, d = pitch * 0.55;
  const out = [];
  const n = Math.round((2 * Math.PI * g.mid) / (pitch * 1.6));  // the same in every row, so the stagger holds
  for (let row = 0; row < 3; row++) {
    const r = g.rIn + pitch / 2 + row * pitch;
    for (let k = 0; k < n; k++) out.push(circle(g, r, ((k + (row % 2) / 2) * 360) / n, d / 2, 16));
  }
  return [[INK, out.join(" ")]];
}

// Slanted stripes across the band.
function stripes(g) {
  const w = 2.4, pitch = 6, slant = g.band + 2 * OVER;
  const n = Math.round((2 * Math.PI * g.mid) / pitch);
  const out = [];
  for (let k = 0; k < n; k++) {
    const a = (k * 360) / n;
    out.push(shape(g, g.r0, a, [[0, 0], [w, 0], [w + slant, slant], [slant, slant]]));
  }
  return [[INK, out.join(" ")]];
}

// Arrow heads pointing clockwise.
function chevrons(g) {
  const h = g.band / 2 - 1.4, w = 2.2, pitch = 9;
  const n = Math.round((2 * Math.PI * g.mid) / pitch);
  const out = [];
  for (let k = 0; k < n; k++) out.push(shape(g, g.mid, (k * 360) / n, [[0, h], [w, h], [w + h, 0], [w, -h], [0, -h], [h, 0]]));
  return [[INK, out.join(" ")]];
}

// Triangles along both edges, the outer row between the inner ones.
function teeth(g) {
  const h = g.band * 0.42, base = 7;
  const out = [];
  for (const [r, dir, off] of [[g.r0, 1, 0], [g.r1, -1, 0.5]]) {
    const n = Math.round((2 * Math.PI * r) / base);
    for (let k = 0; k < n; k++) out.push(shape(g, r, ((k + off) * 360) / n, [[-base / 2, 0], [0, dir * (h + OVER)], [base / 2, 0]]));
  }
  return [[INK, out.join(" ")]];
}

// Five-pointed stars of a few sizes, scattered.
function stars(g) {
  const rnd = rng(11);
  const out = [];
  const n = Math.round((2 * Math.PI * g.mid) / 14), len = 2 * Math.PI * g.mid;
  const placed = [];  // [u, v, R]: stars keep 0.8 mm apart, so no gap between them is too thin to print
  for (let k = 0; k < n; k++) {
    let R, v, a, tries = 0;
    do {
      R = 2.6 + rnd() * 2.2;
      v = (rnd() - 0.5) * (g.band - 2 * R - 1);
      a = ((k + rnd() * 0.6) * 360) / n;
    } while (++tries < 40 && placed.some(([u2, v2, R2]) => {
      const du = Math.abs((((a / 360) * len - u2 + len / 2) % len + len) % len - len / 2);
      return Math.hypot(du, v - v2) < R + R2 + 0.8;
    }));
    if (tries >= 40) continue;
    placed.push([(a / 360) * len, v, R]);
    const spin = rnd() * 72;
    const pts = [];
    for (let j = 0; j < 10; j++) {
      const t = ((spin + j * 36) * Math.PI) / 180, rr = j % 2 ? R * 0.45 : R;
      pts.push([rr * Math.sin(t), rr * Math.cos(t)]);
    }
    out.push(shape(g, g.mid + v, a, pts));
  }
  return [[INK, out.join(" ")]];
}

// Three thin rings, the middle one bolder.
function pinstripes(g) {
  const m = g.mid;
  return [[INK, [g.annulus(g.rIn + 1.4, g.rIn + 2.4), g.annulus(m - 0.9, m + 0.9), g.annulus(g.rOut - 2.4, g.rOut - 1.4)].join(" "), true]];
}

// Thin lines rippling along the ring, like a contour map.
function ripples(g) {
  // A line swings 1.4 mm either way and is 1 mm wide: centered at least 2.5 mm in from the edges it
  // keeps 0.6 mm of the part's color to them; 2.9 mm apart, neighbours keep 0.5 mm between them.
  const span = g.band - 5;
  const count = Math.max(2, Math.floor(span / 2.9) + 1);
  const out = [];
  for (let i = 0; i < count; i++) {
    const base = g.rIn + 2.5 + (i * span) / (count - 1);
    const at = (a, side) => {
      const x = (a * Math.PI) / 180;
      const off = 0.9 * Math.sin(7 * x + i * 0.5) + 0.5 * Math.sin(23 * x + i * 0.9);
      return g.pt(base + off + side * 0.5, a);
    };
    const outer = [], inner = [];
    for (let j = 0; j < 1440; j++) {
      outer.push(at(j * 0.25, 1));
      inner.push(at(j * 0.25, -1));
    }
    out.push(`${poly(outer)} ${poly(inner.reverse())}`);
  }
  return [[INK, out.join(" "), true]];
}

// --- Two colors ------------------------------------------------------------------------------

// 20 black / cream wedges, lined up with the board.
function segments2(g) {
  const black = [], cream = [];
  for (let k = 0; k < 20; k++) (k % 2 ? cream : black).push(g.sector(g.r0, g.r1, k * 18 - 9, k * 18 + 9));
  return [["#111111", black.join(" ")], ["#f1e4c3", cream.join(" ")]];
}


// A wide stripe down the middle between two thin ones.
function racing(g) {
  const w = g.band * 0.34;
  return [
    ["#c8102e", g.annulus(g.mid - w / 2, g.mid + w / 2), true],
    [INK, `${g.annulus(g.mid - w / 2 - 2.2, g.mid - w / 2 - 1.1)} ${g.annulus(g.mid + w / 2 + 1.1, g.mid + w / 2 + 2.2)}`, true],
  ];
}

// Arrow heads pointing clockwise, taking turns in two colors.
function chevrons2(g) {
  const h = g.band / 2 - 1.4, w = 2.2, pitch = 9;
  const n = 2 * Math.round((2 * Math.PI * g.mid) / pitch / 2);
  const a = [], b = [];
  for (let k = 0; k < n; k++) (k % 2 ? b : a).push(shape(g, g.mid, (k * 360) / n, [[0, h], [w, h], [w + h, 0], [w, -h], [0, -h], [h, 0]]));
  return [[INK, a.join(" ")], ["#c8102e", b.join(" ")]];
}

// Staggered dots, the middle row in a second color.
function polka2(g) {
  const pitch = g.band / 3, d = pitch * 0.55;
  const a = [], b = [];
  const n = Math.round((2 * Math.PI * g.mid) / (pitch * 1.6));
  for (let row = 0; row < 3; row++) {
    const r = g.rIn + pitch / 2 + row * pitch;
    for (let k = 0; k < n; k++) (row === 1 ? b : a).push(circle(g, r, ((k + (row % 2) / 2) * 360) / n, d / 2, 16));
  }
  return [[INK, a.join(" ")], ["#c8102e", b.join(" ")]];
}

// --- Three colors ----------------------------------------------------------------------------

// Black / cream wedges with a red "double" ring along the outer edge.
function board(g) {
  const split = g.rOut - Math.min(3.2, g.band * 0.25);
  const black = [], cream = [];
  for (let k = 0; k < 20; k++) (k % 2 ? cream : black).push(g.sector(g.r0, split, k * 18 - 9, k * 18 + 9));
  return [["#111111", black.join(" ")], ["#f1e4c3", cream.join(" ")], ["#c8102e", g.annulus(split, g.r1), true]];
}

// The flames without the black behind them: red, orange and yellow on the part's color.
function fire(g) {
  return flameLayers(g);
}

// Three bands, like a flag wrapped around the ring.
function tricolor(g) {
  const a = g.rIn + g.band / 3, b = g.rIn + (2 * g.band) / 3;
  return [["#14265c", g.annulus(g.r0, a), true], ["#f5f5f5", g.annulus(a, b), true], ["#c8102e", g.annulus(b, g.r1), true]];
}

// Triangles filling the band, in three colors.
function mosaic(g) {
  const rnd = rng(5);
  const colors = ["#14265c", "#00a19a", "#f2a900"];
  const out = colors.map(() => []);
  const n = Math.round((2 * Math.PI * g.mid) / 8);
  const step = 360 / n;
  for (const [r0, r1] of [[g.r0, g.mid], [g.mid, g.r1]]) {
    for (let k = 0; k < n; k++) {
      const a = k * step;
      // each cell: two triangles split along its diagonal
      const up = poly([g.pt(r0, a), g.pt(r0, a + step), g.pt(r1, a + step)]);
      const down = poly([g.pt(r0, a), g.pt(r1, a + step), g.pt(r1, a)]);
      let c1 = Math.floor(rnd() * 3), c2 = Math.floor(rnd() * 3);
      if (c2 === c1) c2 = (c2 + 1) % 3;
      out[c1].push(up);
      out[c2].push(down);
    }
  }
  return colors.map((c, i) => [c, out[i].join(" ")]);
}

// Small circles, squares and triangles scattered in three colors, never touching.
function confetti(g) {
  const rnd = rng(3);
  const colors = ["#c8102e", "#0057b8", "#ffd100"];
  const out = colors.map(() => []);
  const placed = [];  // [u, v, radius] in mm along the ring / outward
  const len = 2 * Math.PI * g.mid;
  for (let tries = 0; tries < 6000 && placed.length < len / 3.2; tries++) {
    const R = 1.1 + rnd() * 1.1;
    const u = rnd() * len, v = (rnd() - 0.5) * (g.band - 2 * R - 1.2);  // 0.6 mm from the edges
    const near = (p) => Math.abs(((u - p[0] + len / 2) % len + len) % len - len / 2) < R + p[2] + 0.9 && Math.abs(v - p[1]) < R + p[2] + 0.9;
    if (placed.some(near)) continue;
    placed.push([u, v, R]);
    const a = (u / len) * 360, spin = rnd() * Math.PI, kind = placed.length % 3;
    const sides = kind === 0 ? 16 : kind === 1 ? 4 : 3;
    const pts = Array.from({ length: sides }, (_, j) => [R * Math.cos(spin + (2 * Math.PI * j) / sides), R * Math.sin(spin + (2 * Math.PI * j) / sides)]);
    out[Math.floor(rnd() * 3)].push(shape(g, g.mid + v, a, pts));
  }
  return colors.map((c, i) => [c, out[i].join(" ")]);
}

// --- Line art --------------------------------------------------------------------------------
//
// Drawn in (u, v): u mm along the middle of the band (clockwise from the top), v mm outward from
// it; the band runs from v = -band / 2 to +band / 2. Lines are LINE mm wide. Every outline is turned
// the same way round (holes the other way), so one path with the nonzero rule is the union of all
// of them: where lines cross they just merge.

const LINE = 1.0;

// A polygon in (u, v), as SVG path data turned clockwise on screen (sign 1) or the other way (-1).
// dense: the points are already close together (a loop all the way round: its closing edge, from
// u near the full length back to 0, is short on the ring and must not be filled in).
function uvPoly(g, pts, sign = 1, dense = false) {
  const out = [];
  for (let i = 0; i < pts.length; i++) {
    const [u0, v0] = pts[i], [u1, v1] = pts[(i + 1) % pts.length];
    const n = dense ? 1 : Math.max(1, Math.ceil(Math.abs(u1 - u0) / 1.5));  // long runs along the ring follow its curve
    for (let j = 0; j < n; j++) out.push(g.local(g.mid, 0, u0 + ((u1 - u0) * j) / n, v0 + ((v1 - v0) * j) / n));
  }
  let area = 0;
  for (let i = 0; i < out.length; i++) {
    const [x0, y0] = out[i], [x1, y1] = out[(i + 1) % out.length];
    area += x0 * y1 - x1 * y0;
  }
  if (Math.sign(area) !== sign) out.reverse();
  return poly(out);
}

// A straight line from (u0, v0) to (u1, v1) with square ends reaching LINE / 2 past both points,
// so lines meeting at a point join without a notch.
function line(g, u0, v0, u1, v1, w = LINE) {
  const l = Math.hypot(u1 - u0, v1 - v0) || 1;
  const du = ((u1 - u0) / l) * (w / 2), dv = ((v1 - v0) / l) * (w / 2);
  return uvPoly(g, [[u0 - du - dv, v0 - dv + du], [u1 + du - dv, v1 + dv + du], [u1 + du + dv, v1 + dv - du], [u0 - du + dv, v0 - dv - du]]);
}
// A line through several points.
const polyline = (g, pts, w = LINE) => pts.slice(1).map((p, i) => line(g, ...pts[i], ...p, w)).join(" ");

// A smooth open curve (points close together), as a band LINE wide.
function curve(g, pts, w = LINE) {
  const left = [], right = [];
  pts.forEach(([u, v], i) => {
    const [ua, va] = pts[Math.max(0, i - 1)], [ub, vb] = pts[Math.min(pts.length - 1, i + 1)];
    const l = Math.hypot(ub - ua, vb - va) || 1;
    const nu = (-(vb - va) / l) * (w / 2), nv = ((ub - ua) / l) * (w / 2);
    left.push([u + nu, v + nv]);
    right.push([u - nu, v - nv]);
  });
  return uvPoly(g, [...left, ...right.reverse()]);
}

// The outline of a regular polygon (or, with many sides, a circle) of circumradius R around (u, v):
// a ring LINE wide, centered on the outline.
function outline(g, u, v, R, sides, turn = 0, w = LINE) {
  const ring = (rr) => Array.from({ length: sides }, (_, j) => {
    const t = turn + (2 * Math.PI * j) / sides;
    return [u + rr * Math.sin(t), v + rr * Math.cos(t)];
  });
  const k = w / 2 / Math.cos(Math.PI / sides);  // half the line, measured to the corners
  return `${uvPoly(g, ring(R + k), 1)} ${uvPoly(g, ring(R - k), -1)}`;
}

// A full ring LINE wide at v (a border line).
function border(g, v, w = LINE) {
  const len = 2 * Math.PI * g.mid, n = Math.ceil(len / 1.5);
  const at = (dv) => Array.from({ length: n }, (_, j) => [(j * len) / n, v + dv]);
  return `${uvPoly(g, at(w / 2), 1, true)} ${uvPoly(g, at(-w / 2), -1, true)}`;
}

// How many repeats of about `pitch` mm fit around the ring exactly (even, so alternating works).
const repeats = (g, pitch) => 2 * Math.max(1, Math.round((Math.PI * g.mid) / pitch));
const lineArt = (parts) => [[INK, parts.join(" ")]];

// Greek key: hooks rising from the lower border, under an upper border.
function greekKey(g) {
  const H = g.band / 2, vb = -H + 1.4, vt = H - 1.4;  // the two borders
  const q = (vt - vb - LINE) / 3.4;  // grid step of the hook
  const n = repeats(g, 5 * q), P = (2 * Math.PI * g.mid) / n;
  const parts = [border(g, vb), border(g, vt)];
  for (let k = 0; k < n; k++) {
    const u = k * P, y = (j) => vb + j * q;
    parts.push(polyline(g, [[u, y(0)], [u, y(3)], [u + 3 * q, y(3)], [u + 3 * q, y(1)], [u + 1.5 * q, y(1)]]));
  }
  return lineArt(parts);
}

// Two sets of slanted lines crossing between two borders.
function lattice(g) {
  const H = g.band / 2 - 1.4;
  const n = repeats(g, 7), P = (2 * Math.PI * g.mid) / n;
  const parts = [border(g, -H), border(g, H)];
  for (let k = 0; k < n; k++) {
    const u = k * P;
    parts.push(line(g, u - H, -H, u + H, H), line(g, u + H, -H, u - H, H));
  }
  return lineArt(parts);
}

// Rings linked like a chain.
function chain(g) {
  const R = Math.min(4.2, g.band / 2 - 1.5);
  const n = repeats(g, R * 1.45), P = (2 * Math.PI * g.mid) / n;
  const parts = [];
  for (let k = 0; k < n; k++) parts.push(outline(g, k * P, 0, R, 40));
  return lineArt(parts);
}

// Art deco fans: nested half circles standing on the lower border.
function decoFans(g) {
  const H = g.band / 2, base = -H + 1.2;
  const R = H * 2 - 3.2;  // the biggest arc reaches near the top edge
  const n = repeats(g, R * 1.6), P = (2 * Math.PI * g.mid) / n;
  const parts = [border(g, base)];
  for (let k = 0; k < n; k++) {
    for (const rr of [R, R - 2.4, R - 4.8].filter((x) => x > 1.5)) {
      const pts = [];
      for (let j = 0; j <= 36; j++) {
        const t = -Math.PI / 2 + (Math.PI * j) / 36;
        pts.push([k * P + rr * Math.sin(t), base + rr * Math.cos(t)]);
      }
      parts.push(curve(g, pts));
    }
  }
  return lineArt(parts);
}

// A bridge truss: two borders with diagonals zigzagging between them.
function truss(g) {
  const H = g.band / 2 - 1.4;
  const n = repeats(g, 2 * H * 1.15), P = (2 * Math.PI * g.mid) / n;
  const parts = [border(g, -H), border(g, H)];
  for (let k = 0; k < n; k++) {
    const u = k * P;
    parts.push(k % 2 ? line(g, u, -H, u + P, H) : line(g, u, H, u + P, -H), line(g, u, -H, u, H, 0.9));
  }
  return lineArt(parts);
}

// Herringbone: two rows of short slanted lines, leaning opposite ways.
function herringbone(g) {
  const H = g.band / 2 - 1.2, L = H - 0.8;
  const n = repeats(g, 3.4), P = (2 * Math.PI * g.mid) / n;
  const parts = [];
  for (let k = 0; k < n; k++) {
    const u = k * P;
    parts.push(line(g, u, 0.6, u + L * 0.8, 0.6 + L * 0.8), line(g, u, -0.6, u + L * 0.8, -0.6 - L * 0.8));
  }
  return lineArt(parts);
}

// Hexagon outlines in a honeycomb (shared edges merge into one line).
function hexLines(g) {
  const n = Math.round((2 * Math.PI * g.mid) / (Math.sqrt(3) * 3.4)), P = (2 * Math.PI * g.mid) / n;
  const s = P / Math.sqrt(3), pv = 1.5 * s;  // cells exactly P wide, so neighbours share their edges
  const parts = [];
  for (let row = -2; row <= 2; row++) {
    const v = row * pv;
    if (Math.abs(v) - s > g.band / 2 + OVER) continue;
    for (let k = 0; k < n; k++) parts.push(outline(g, (k + (row % 2 ? 0.5 : 0)) * P, v, s, 6));
  }
  // a border along each edge (half of it past the edge): the cells the edge cuts end on it
  parts.push(border(g, g.band / 2, 2 * LINE), border(g, -g.band / 2, 2 * LINE));
  return lineArt(parts);
}

// Three wavy lines weaving over and under each other.
function braid(g) {
  const A = g.band / 2 - 2;
  const n = repeats(g, 16), P = (2 * Math.PI * g.mid) / n;
  const len = n * P, parts = [];
  for (let i = 0; i < 3; i++) {
    const pts = [];
    for (let j = -2; j <= n * 24 + 2; j++) {
      const u = (j * len) / (n * 24);
      pts.push([u, A * Math.sin((2 * Math.PI * u) / P + (i * 2 * Math.PI) / 3)]);
    }
    parts.push(curve(g, pts));
  }
  return lineArt(parts);
}

// Diamonds tip to tip, a smaller one inside each.
function diamonds(g) {
  const H = g.band / 2 - 1.2;
  const n = repeats(g, H * 2), P = (2 * Math.PI * g.mid) / n;
  const parts = [];
  for (let k = 0; k < n; k++) {
    const u = k * P;
    parts.push(polyline(g, [[u - P / 2, 0], [u, H], [u + P / 2, 0], [u, -H], [u - P / 2, 0]]));
    parts.push(polyline(g, [[u - P / 4.2, 0], [u, H / 2.1], [u + P / 4.2, 0], [u, -H / 2.1], [u - P / 4.2, 0]]));
  }
  return lineArt(parts);
}

// Squares inside squares, in a row.
function frames(g) {
  const H = g.band / 2 - 1.2;
  const n = repeats(g, 2 * H + 3), P = (2 * Math.PI * g.mid) / n;
  const parts = [];
  for (let k = 0; k < n; k++) {
    const u = k * P;
    for (const h of [H, H - 2.3, H - 4.6].filter((x) => x > 0.8)) parts.push(polyline(g, [[u - h, -h], [u - h, h], [u + h, h], [u + h, -h], [u - h, -h]]));
  }
  return lineArt(parts);
}

// --- Number fonts ----------------------------------------------------------------------------
//
// Digits drawn as strokes in a box W wide and H tall (x to the right, y up), stroke w wide:
// "line" strokes are straight segments (square ends, or round with round: true), "arc" strokes
// are pieces of circles (degrees, counterclockwise from +x; a1 < a0 goes clockwise), "ring" is a
// whole circle. Shapes overlap freely: they are merged (see Line art).

const arcPts = (cx, cy, r, a0, a1) => {
  const n = Math.max(2, Math.ceil(Math.abs(a1 - a0) / 8));
  return Array.from({ length: n + 1 }, (_, i) => {
    const t = ((a0 + ((a1 - a0) * i) / n) * Math.PI) / 180;
    return [cx + r * Math.cos(t), cy + r * Math.sin(t)];
  });
};

// Heavy squared digits: straight strokes on a 4 x 8 frame, square corners.
const BOLD = (() => {
  const w = 2, x0 = 1, x1 = 5, y0 = 1, ym = 5, y1 = 9;
  const L = (...pts) => ({ line: pts });
  return {
    W: 6, H: 10, w, gap: 1.3,
    0: [L([x0, y0], [x1, y0], [x1, y1], [x0, y1], [x0, y0])],
    1: [L([2.2, y1 - 1.6], [3.6, y1], [3.6, y0])],
    2: [L([x0, y1], [x1, y1], [x1, ym], [x0, ym], [x0, y0], [x1, y0])],
    3: [L([x0, y1], [x1, y1], [x1, y0], [x0, y0]), L([x0 + 1, ym], [x1, ym])],
    4: [L([x0, y1], [x0, ym], [x1, ym]), L([x1, y1], [x1, y0])],
    5: [L([x1, y1], [x0, y1], [x0, ym], [x1, ym], [x1, y0], [x0, y0])],
    6: [L([x1, y1], [x0, y1], [x0, y0], [x1, y0], [x1, ym], [x0, ym])],
    7: [L([x0, y1], [x1, y1], [x1, y0])],
    8: [L([x0, y0], [x1, y0], [x1, y1], [x0, y1], [x0, y0]), L([x0, ym], [x1, ym])],
    9: [L([x1, ym], [x0, ym], [x0, y1], [x1, y1], [x1, y0], [x0, y0])],
  };
})();

// Rounded geometric sans: round bowls, round stroke ends.
const MODERN = (() => {
  const w = 1.7, W = 6.4, H = 10, h = w / 2;
  const x0 = h, x1 = W - h, y0 = h, y1 = H - h, cx = W / 2;
  const R = (x1 - x0) / 2;  // a full-width bowl
  const r = (y1 - y0) / 4;  // a half-height bowl (3, 8)
  const L = (...pts) => ({ line: pts, round: true });
  const A = (x, y, rr, a0, a1) => ({ arc: [x, y, rr, a0, a1] });
  const O = (x, y, rr) => ({ ring: [x, y, rr] });
  const s5 = arcPts(cx, y0 + 2.5, 2.5, 130, 130)[0];  // where the 5's bowl starts
  return {
    W, H, w, gap: 1.2,
    0: [A(cx, y1 - R, R, 180, 0), A(cx, y0 + R, R, 0, -180), L([x0, y1 - R], [x0, y0 + R]), L([x1, y1 - R], [x1, y0 + R])],
    1: [L([cx - 1.6, y1 - 1.7], [cx + 0.4, y1], [cx + 0.4, y0])],
    2: [A(cx, y1 - R, R, 160, -35), L(arcPts(cx, y1 - R, R, -35, -35)[0], [x0, y0], [x1, y0])],
    3: [A(cx, y1 - r, r * 1.05, 150, -90), A(cx, y0 + r, r * 1.12, 90, -150)],
    4: [L([x1 - 1.3, y0], [x1 - 1.3, y1], [x0, y0 + 3.2], [x1, y0 + 3.2])],
    5: [L([x1, y1], [x0 + 0.5, y1], s5), A(cx, y0 + 2.5, 2.5, 130, -150)],
    6: [O(cx, y0 + R, R), L([x0 + 0.05, y0 + R + 0.4], [cx + 1.1, y1])],
    7: [L([x0, y1], [x1, y1], [cx - 0.5, y0])],
    8: [O(cx, y1 - r * 0.95, r * 0.95), O(cx, y0 + r * 1.05, r * 1.05)],
    9: [O(cx, y1 - R, R), L([x1 - 0.05, y1 - R - 0.4], [cx - 1.1, y0])],
  };
})();

function disc(g, u, v, rad) {
  return uvPoly(g, Array.from({ length: 16 }, (_, j) => [u + rad * Math.cos((j * Math.PI) / 8), v + rad * Math.sin((j * Math.PI) / 8)]));
}

// One number centered at angle a, upright (its top outward).
function drawNumber(g, font, text, a) {
  const { W, H, w, gap } = font;
  const total = text.length * W + (text.length - 1) * gap;
  const uc = ((a * Math.PI) / 180) * g.mid;
  const parts = [];
  [...text].forEach((ch, i) => {
    const ox = uc - total / 2 + i * (W + gap);
    const at = ([x, y]) => [ox + x, y - H / 2];
    for (const st of font[ch]) {
      if (st.line) {
        const pts = st.line.map(at);
        if (st.round) {
          // flat-ended pieces with a disc on every point: round ends and joints
          pts.slice(1).forEach((p, k) => parts.push(lineFlat(g, ...pts[k], ...p, w)));
          for (const p of pts) parts.push(disc(g, ...p, w / 2));
        } else parts.push(polyline(g, pts, w));
      } else if (st.arc) {
        const pts = arcPts(...st.arc).map(at);
        parts.push(curve(g, pts, w), disc(g, ...pts[0], w / 2), disc(g, ...pts.at(-1), w / 2));
      } else if (st.ring) {
        const [x, y, rr] = st.ring;
        parts.push(outline(g, ...at([x, y]), rr, 40, 0, w));
      }
    }
  });
  return parts;
}

// A straight stroke that ends flat at both points (for round ends, a disc goes on each).
function lineFlat(g, u0, v0, u1, v1, w = LINE) {
  const l = Math.hypot(u1 - u0, v1 - v0) || 1;
  const nu = (-(v1 - v0) / l) * (w / 2), nv = ((u1 - u0) / l) * (w / 2);
  return uvPoly(g, [[u0 + nu, v0 + nv], [u1 + nu, v1 + nv], [u1 - nu, v1 - nv], [u0 - nu, v0 - nv]]);
}

function fontNumbers(g, font) {
  const scale = Math.min(1, (g.band - 2.6) / font.H);  // fits narrower bands too
  const f = scale === 1 ? font : scaleFont(font, scale);
  return [[INK, BOARD.flatMap((n, k) => drawNumber(g, f, String(n), k * 18)).join(" ")]];
}
function scaleFont(font, k) {
  const sc = (p) => p.map((x) => x * k);
  const out = { W: font.W * k, H: font.H * k, w: font.w, gap: font.gap * k };
  for (let d = 0; d <= 9; d++)
    out[d] = font[d].map((st) => st.line ? { ...st, line: st.line.map(sc) } : st.arc ? { arc: [...sc(st.arc.slice(0, 3)), st.arc[3], st.arc[4]] } : { ring: sc(st.ring) });
  return out;
}

