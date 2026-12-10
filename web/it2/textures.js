// Textures for a flat ring-shaped area (an IT2 part's face): each one is an SVG made for that
// exact band, from radius rIn to rOut (mm), centered in its viewBox (1 unit = 1 mm). Angle 0 is the
// top of the artwork, going clockwise. Nothing is thinner than ~0.9 mm, so every shape prints with
// a 0.4 mm nozzle, and each uses 2 to 4 colors.
//
// ringTexture(id, rIn, rOut) returns {svg, thumb}: thumb is the same artwork with its viewBox on a
// short piece of the band at the top, for the tile (the whole ring would be a thin circle).

const OVER = 1.5;  // drawn a little past the band edges, so the whole face is covered
const BOARD = [20, 1, 18, 4, 13, 6, 10, 15, 2, 17, 3, 19, 7, 16, 8, 11, 14, 9, 12, 5];

export const RING_TEXTURES = [
  { id: "segments", name: "Dart segments", make: segments },
  { id: "numbers", name: "Board numbers", make: numbers },
  { id: "checkered", name: "Checkered", make: checkered },
  { id: "carbon", name: "Carbon", make: carbon },
  { id: "honeycomb", name: "Honeycomb", make: honeycomb },
  { id: "wave", name: "Wave", make: wave },
  { id: "flames", name: "Flames", make: flames },
  { id: "wood", name: "Wood", make: wood },
  { id: "halftone", name: "Halftone", make: halftone },
  { id: "bezel", name: "Bezel", make: bezel },
];

export function ringTexture(id, rIn, rOut) {
  const t = RING_TEXTURES.find((x) => x.id === id);
  const size = Math.ceil(2 * (rOut + OVER + 2));
  const g = new Geo(size / 2, rIn, rOut);
  const body = t.make(g).map(([color, d, evenodd]) => `<path fill="${color}"${evenodd ? ' fill-rule="evenodd"' : ""} d="${d}"/>`).join("");
  const svg = (vb) => `<svg xmlns="http://www.w3.org/2000/svg" viewBox="${vb}">${body}</svg>`;
  const s = Math.min(size, (rOut - rIn) * 2.4);
  const thumbVb = [size / 2 - s / 2, size / 2 - (rIn + rOut) / 2 - s / 2, s, s].map((v) => v.toFixed(2)).join(" ");
  return { svg: svg(`0 0 ${size} ${size}`), thumb: svg(thumbVb) };
}

// Polar drawing helpers for one band.
class Geo {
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
          const u0 = -w / 2 + i * 6 * px + c * px, u1 = -w / 2 + i * 6 * px + e * px;
          const v1 = 3.5 * px - row * px, v0 = v1 - px;
          white.push(poly([g.local(g.mid, a, u0, v0), g.local(g.mid, a, u1, v0), g.local(g.mid, a, u1, v1), g.local(g.mid, a, u0, v1)]));
          c = e;
        }
      });
    });
  });
  const half = ((0.5 / g.mid) * 180) / Math.PI;  // 1 mm wide lines
  for (let k = 0; k < 20; k++) white.push(g.sector(g.r0, g.r1, k * 18 - 9 - half, k * 18 - 9 + half));
  return [["#111111", g.annulus(), true], ["#f5f5f5", white.join(" ")]];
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
  for (let row = -rows; row <= rows; row++) {
    const r = g.mid + row * pv;
    if (r - s > g.r1 || r + s < g.r0) continue;
    const n = Math.floor((2 * Math.PI * r) / pu);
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

// Red, orange and yellow flames licking clockwise around the ring, on black.
function flames(g) {
  const n = Math.max(12, Math.round((2 * Math.PI * g.rIn) / 31));
  const layers = [["#c8102e", 1, 1, []], ["#ff6a13", 0.72, 0.7, []], ["#ffd100", 0.45, 0.45, []]];
  for (let k = 0; k < n; k++) {
    const a = (k * 360) / n;
    for (const [, length, width, out] of layers) {
      const w = ((2 * Math.PI * g.rIn) / n) * 1.25 * width;
      const L = (g.band + OVER) * length;
      const left = [], right = [];
      for (let i = 0; i < 25; i++) {
        const t = i / 24;
        const half = (w / 2) * (1 - t) ** 0.9;
        const lean = 9 * t ** 1.6 * length;  // the tip curls clockwise
        const wob = 0.6 * Math.sin(t * 9 + k);
        left.push(g.local(g.r0, a, lean - half + wob, t * L));
        right.push(g.local(g.r0, a, lean + half + wob, t * L));
      }
      out.push(poly([...left, ...right.reverse()]));
    }
  }
  return [["#111111", g.annulus(), true], ...layers.map(([color, , , out]) => [color, out.join(" ")])];
}

// Dark grain lines wandering along a light wood band, breaking off now and then.
function wood(g) {
  const rnd = rng(7);
  const lines = [];
  const count = Math.max(3, Math.round(g.band / 2));
  for (let i = 0; i < count; i++) {
    const base = g.rIn + 0.8 + (i * (g.band - 1.6)) / (count - 1);
    const ph = [rnd() * 6.3, rnd() * 6.3, rnd() * 6.3];
    const width = 0.9 + rnd() * 0.5;
    const rAt = (a) => {
      const x = (a * Math.PI) / 180;
      return base + 0.9 * Math.sin(3 * x + ph[0]) + 0.6 * Math.sin(11 * x + ph[1]) + 0.35 * Math.sin(29 * x + ph[2]);
    };
    const start = rnd() * 360;
    for (let a = start; a < start + 360; ) {
      const length = 25 + rnd() * 45;
      const seg = Array.from({ length: Math.floor(length / 0.5) }, (_, j) => a + j * 0.5);
      if (seg.length > 4) {
        const taper = (j) => Math.min(1, j / 8, (seg.length - 1 - j) / 8);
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
  for (let row = 0; row < rows; row++) {
    const r = g.rIn + g.band / rows / 2 + (row * g.band) / rows;
    const n = Math.floor((2 * Math.PI * r) / pitch);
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
