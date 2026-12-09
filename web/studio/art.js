// Artwork for the 3D paint studio: an SVG turned into filled polygon rings, one entry per path, in
// paint order. Curves are flattened here; the geometry worker does the polygon clipping.

import { SVGLoader } from "../vendor/three/addons/SVGLoader.js";

let nextId = 1;

export function parseArt(svgText, name = "artwork") {
  const doc = new DOMParser().parseFromString(svgText, "image/svg+xml");
  const root = doc.documentElement;
  if (!root || root.nodeName.toLowerCase() !== "svg") throw new Error("Not an SVG file.");

  const data = new SVGLoader().parse(svgText);
  const paths = [];
  const bounds = { x0: Infinity, y0: Infinity, x1: -Infinity, y1: -Infinity };
  for (const p of data.paths) {
    const style = p.userData?.style || {};
    if (!style.fill || style.fill === "none" || style.fill === "transparent") continue;
    const alpha = (style.fillOpacity ?? 1) * (style.opacity ?? 1);
    if (alpha < 0.5) continue;  // filament is opaque: faint shapes (anti-aliasing) are left out
    const rings = [];
    for (const sp of p.subPaths) {
      const pts = sp.getPoints(24);
      if (pts.length < 3) continue;
      const ring = new Float64Array(pts.length * 2);
      pts.forEach((v, i) => {
        ring[2 * i] = v.x;
        ring[2 * i + 1] = v.y;
        if (v.x < bounds.x0) bounds.x0 = v.x;
        if (v.x > bounds.x1) bounds.x1 = v.x;
        if (v.y < bounds.y0) bounds.y0 = v.y;
        if (v.y > bounds.y1) bounds.y1 = v.y;
      });
      rings.push(ring);
    }
    if (!rings.length) continue;
    paths.push({ hex: "#" + p.color.getHexString(), rule: style.fillRule === "evenodd" ? "evenodd" : "nonzero", rings });
  }
  if (!paths.length) throw new Error("The SVG has no filled shapes.");

  let viewBox = (root.getAttribute("viewBox") || "").trim().split(/[\s,]+/).map(Number);
  if (viewBox.length !== 4 || !(viewBox[2] > 0) || !(viewBox[3] > 0)) {
    const w = parseFloat(root.getAttribute("width")), h = parseFloat(root.getAttribute("height"));
    viewBox = w > 0 && h > 0 ? [0, 0, w, h] : [bounds.x0, bounds.y0, bounds.x1 - bounds.x0, bounds.y1 - bounds.y0];
  }

  // Colors, most-used first.
  const byHex = new Map();
  for (const p of paths) byHex.set(p.hex, (byHex.get(p.hex) || 0) + 1);
  const colors = [...byHex].sort((a, b) => b[1] - a[1]).map(([hex, count]) => ({ hex, count, fil: 0 }));
  return { id: nextId++, name, viewBox, paths, colors };
}

// Draw the artwork as it will be painted: colorOf(hex) gives the color each artwork color is
// painted in (its filament's), or null for colors that are not painted. Returns a canvas
// (transparent background); pass one to draw into it again.
export function drawArt(art, colorOf, maxSize = 2048, canvas = document.createElement("canvas")) {
  const [vx, vy, vw, vh] = art.viewBox;
  const scale = maxSize / Math.max(vw, vh);
  canvas.width = Math.max(1, Math.round(vw * scale));
  canvas.height = Math.max(1, Math.round(vh * scale));
  const g = canvas.getContext("2d");
  g.setTransform(scale, 0, 0, scale, -vx * scale, -vy * scale);
  for (const p of art.paths) {
    const color = colorOf(p.hex);
    if (!color) continue;
    const path = new Path2D();
    for (const r of p.rings) {
      path.moveTo(r[0], r[1]);
      for (let i = 2; i < r.length; i += 2) path.lineTo(r[i], r[i + 1]);
      path.closePath();
    }
    g.fillStyle = color;
    g.fill(path, p.rule);
  }
  return canvas;
}
