// Mesh work for the 3D paint studio, off the main thread.
//
//   weld: triangle soup (STL / STEP) -> indexed mesh with shared vertices, with the faces a closed
//         surface cannot have removed and small holes closed (cleanFaces(), closeHoles()).
//   bake: stamp a decal (artwork regions, one filament per region) onto the mesh. Every triangle
//         under the decal is cut along the artwork's outlines, so each piece has one filament and
//         the mesh stays watertight (no T-junctions, see rebuild(); then cleanFaces()).
//
// The decal is a planar projection along the surface normal N at its center C: a mesh point p maps
// to artwork (SVG) coordinates x = cx + (p-C)·U * k, y = cy - (p-C)·V * k. Only triangles facing
// the decal (normal within the angle limit) and within +-depth of its plane are painted.
// Wrapped around edges (decal.wrap), the surface is unfolded instead (unfold.js): each triangle it
// reaches comes with its corners' (a, b) in place of (p-C)·U, (p-C)·V, and only those are painted.
// Coordinates are kept per triangle corner: across a seam of the unfolding the same vertex has
// different ones in the triangles on either side.
// Polygon clipping happens in integer coordinates (Clipper), 1 unit = 1e-6 of the artwork size.

import ClipperLib from "../vendor/clipper.mjs";
import { ShapeUtils, Vector2 } from "../vendor/three/three.module.js";

const { Clipper, PolyTree, ClipType, PolyType, PolyFillType } = ClipperLib;
const NONZERO = PolyFillType.pftNonZero;
const SNAP = 1.5;  // integer units: a point this close to a triangle edge lies on it

if (typeof self !== "undefined") self.onmessage = (e) => {
  const msg = e.data;
  try {
    if (msg.type === "weld") {
      const out = weld(msg.positions);
      self.postMessage({ id: msg.id, ...out }, [out.pos.buffer, out.tri.buffer]);
    } else if (msg.type === "bake") {
      const out = bake(msg);
      self.postMessage({ id: msg.id, ...out }, [out.pos.buffer, out.tri.buffer, out.fil.buffer]);
    }
  } catch (err) {
    self.postMessage({ id: msg.id, error: String(err && err.stack || err) });
  }
};

// --- Weld ------------------------------------------------------------------------------------

export function weld(soup) {
  const n = soup.length / 3;
  const map = new Map();
  const pos = [];
  const idx = new Uint32Array(n);
  const q = 1e5;  // 0.01 µm grid
  for (let i = 0; i < n; i++) {
    const x = soup[3 * i], y = soup[3 * i + 1], z = soup[3 * i + 2];
    const key = `${Math.round(x * q)},${Math.round(y * q)},${Math.round(z * q)}`;
    let v = map.get(key);
    if (v === undefined) {
      v = pos.length / 3;
      map.set(key, v);
      pos.push(x, y, z);
    }
    idx[i] = v;
  }
  // Triangles that collapse when their corners are welded are dropped here (cleanFaces() would
  // too; they are normal in STL files and not worth reporting).
  const welded = [];
  for (let t = 0; t < n / 3; t++) {
    const a = idx[3 * t], b = idx[3 * t + 1], c = idx[3 * t + 2];
    if (a !== b && b !== c && c !== a) welded.push(a, b, c);
  }
  const clean = cleanFaces(welded);
  const kept = [];
  for (let t = 0; t < clean.keep.length; t++) if (clean.keep[t]) kept.push(welded[3 * t], welded[3 * t + 1], welded[3 * t + 2]);
  const holes = closeHoles(pos, kept);
  const tri = new Uint32Array(kept.length + holes.tri.length);
  tri.set(kept);
  tri.set(holes.tri, kept.length);
  return {
    pos: new Float64Array(pos),
    tri,
    repaired: { mirrored: clean.mirrored, duplicate: clean.duplicate, holes: holes.closed, open: holes.open },
  };
}

// --- Clean-up --------------------------------------------------------------------------------

// Faces a closed surface cannot have, found from their corners alone (no vertex moves):
//  - a triangle that repeats a corner: it has no area, and its edges only pair with each other;
//  - a triangle and its mirror image (the same corners, opposite winding): a fin of no thickness.
//    Its edges are shared by four triangles, which slicers report as non-manifold edges. Clipper
//    can return a piece whose hole touches its outline along a run of points, and earcut fills
//    that slit with such a pair; some STL files have them too. Removing both leaves every edge
//    paired as it was;
//  - further copies of a triangle with the same winding.
// tri: vertex indices, 3 per triangle. Returns {keep: 1/0 per triangle, degenerate, mirrored,
// duplicate} (mirrored counts triangles, two per fin).
export function cleanFaces(tri) {
  const n = tri.length / 3;
  const keep = new Uint8Array(n).fill(1);
  const faces = new Map();  // corners, smallest first -> {up, down}: the triangles of each winding
  let degenerate = 0, mirrored = 0, duplicate = 0;
  for (let t = 0; t < n; t++) {
    const a = tri[3 * t], b = tri[3 * t + 1], c = tri[3 * t + 2];
    if (a === b || b === c || c === a) {
      keep[t] = 0;
      degenerate++;
      continue;
    }
    // Rotated to start at the smallest corner; the order of the other two is the winding.
    const [p, q, r] = a < b && a < c ? [a, b, c] : b < c ? [b, c, a] : [c, a, b];
    const up = q < r;
    const key = up ? `${p},${q},${r}` : `${p},${r},${q}`;
    const f = faces.get(key);
    if (!f) faces.set(key, up ? { up: [t], down: [] } : { up: [], down: [t] });
    else (up ? f.up : f.down).push(t);
  }
  for (const f of faces.values()) {
    if (f.up.length + f.down.length < 2) continue;
    const pairs = Math.min(f.up.length, f.down.length);
    for (let i = 0; i < pairs; i++) keep[f.up[i]] = keep[f.down[i]] = 0;
    mirrored += 2 * pairs;
    // Of the copies left over (all with one winding), one stays.
    const rest = f.up.length > pairs ? f.up : f.down;
    for (let i = pairs + 1; i < rest.length; i++) keep[rest[i]] = 0;
    duplicate += Math.max(0, rest.length - pairs - 1);
  }
  return { keep, degenerate, mirrored, duplicate };
}

// Small holes in the model (a missing triangle, a crack left by the CAD export) are closed: a loop
// of edges with a triangle on one side only gets triangles across it, wound like the surface
// around it. Bigger openings are left alone: they may be meant, and a flat patch would not follow
// the surface. Returns {tri: the new triangles, closed, open: loops left open}.
const MAX_HOLE_EDGES = 64;
export function closeHoles(pos, tri) {
  const nv = pos.length / 3;
  const half = new Map();  // directed edge a -> b (key a * nv + b) -> count
  for (let t = 0; t < tri.length; t += 3)
    for (let e = 0; e < 3; e++) {
      const k = tri[t + e] * nv + tri[t + ((e + 1) % 3)];
      half.set(k, (half.get(k) || 0) + 1);
    }
  // An edge a -> b without a partner: the hole needs b -> a.
  const next = new Map();  // b -> [a, ...]
  for (const [k, count] of half) {
    if (count !== 1) continue;
    const a = Math.floor(k / nv), b = k - a * nv;
    if (half.has(b * nv + a)) continue;
    if (!next.has(b)) next.set(b, []);
    next.get(b).push(a);
  }
  const out = [];
  let closed = 0, open = 0;
  for (const [start, outs] of next) {
    while (outs.length) {
      const loop = [start];
      const seen = new Set(loop);
      let v = outs.pop();
      let simple = true;
      while (v !== start && loop.length <= MAX_HOLE_EDGES) {
        const o = next.get(v);
        if (!o || !o.length) break;
        if (seen.has(v)) simple = false;
        seen.add(v);
        loop.push(v);
        v = o.pop();
      }
      // Only simple loops (each corner once) are closed: a loop through a corner twice would get
      // triangles that repeat a corner.
      if (v !== start || loop.length < 3 || loop.length > MAX_HOLE_EDGES || !simple) {
        open++;
        continue;
      }
      const faces = fillLoop(pos, loop);
      if (!faces) {
        open++;
        continue;
      }
      out.push(...faces);
      closed++;
    }
  }
  return { tri: out, closed, open };
}

// Triangles across a loop of vertices, each wound like the loop (so they contain its edges
// loop[i] -> loop[i + 1]). The loop is laid flat on the plane that fits it best.
function fillLoop(pos, loop) {
  const L = loop.length;
  if (L === 3) return loop.slice();
  const P = (v, k) => pos[3 * v + k];
  let nx = 0, ny = 0, nz = 0;  // Newell normal
  for (let i = 0; i < L; i++) {
    const p = loop[i], q = loop[(i + 1) % L];
    nx += (P(p, 1) - P(q, 1)) * (P(p, 2) + P(q, 2));
    ny += (P(p, 2) - P(q, 2)) * (P(p, 0) + P(q, 0));
    nz += (P(p, 0) - P(q, 0)) * (P(p, 1) + P(q, 1));
  }
  const nl = Math.hypot(nx, ny, nz);
  if (!nl) return null;
  (nx /= nl), (ny /= nl), (nz /= nl);
  // u perpendicular to n (crossed with the axis n is least along), w = n × u.
  const ax = Math.abs(nx), ay = Math.abs(ny), az = Math.abs(nz);
  const [ex, ey, ez] = ax <= ay && ax <= az ? [1, 0, 0] : ay <= az ? [0, 1, 0] : [0, 0, 1];
  let ux = ny * ez - nz * ey, uy = nz * ex - nx * ez, uz = nx * ey - ny * ex;
  const ul = Math.hypot(ux, uy, uz);
  (ux /= ul), (uy /= ul), (uz /= ul);
  const wx = ny * uz - nz * uy, wy = nz * ux - nx * uz, wz = nx * uy - ny * ux;
  const flat = loop.map((v) => new Vector2(
    P(v, 0) * ux + P(v, 1) * uy + P(v, 2) * uz,
    P(v, 0) * wx + P(v, 1) * wy + P(v, 2) * wz,
  ));
  const faces = ShapeUtils.triangulateShape(flat, []);
  if (faces.length !== L - 2) return null;  // not a polygon earcut could fill completely
  // Earcut may wind its triangles the other way than the loop runs.
  let loopArea = 0, faceArea = 0;
  for (let i = 0; i < L; i++) {
    const p = flat[i], q = flat[(i + 1) % L];
    loopArea += p.x * q.y - q.x * p.y;
  }
  for (const [a, b, c] of faces)
    faceArea += (flat[b].x - flat[a].x) * (flat[c].y - flat[a].y) - (flat[c].x - flat[a].x) * (flat[b].y - flat[a].y);
  const flip = Math.sign(faceArea) !== Math.sign(loopArea);
  const out = [];
  for (const [a, b, c] of faces) out.push(loop[a], ...(flip ? [loop[c], loop[b]] : [loop[b], loop[c]]));
  return out;
}

// --- Artwork regions ---------------------------------------------------------------------------

// Clipper helpers.
function run(type, subject, clip, subjFill = NONZERO, clipFill = NONZERO) {
  const c = new Clipper(Clipper.ioPreserveCollinear);
  if (subject.length) c.AddPaths(subject, PolyType.ptSubject, true);
  if (clip && clip.length) c.AddPaths(clip, PolyType.ptClip, true);
  const out = [];
  c.Execute(type, out, subjFill, clipFill);
  return out;
}
const union = (paths, fill = NONZERO) => run(ClipType.ctUnion, paths, null, fill);
const netArea = (paths) => paths.reduce((s, p) => s + Clipper.Area(p), 0);

// paths: [{fil, rule, rings: [Float64Array x,y,...]}] in document order (later paints over
// earlier). Returns {S, regions: Map fil -> Paths} with disjoint regions, in integer coordinates.
let regionCache = { key: null, value: null };

// minFeature: artwork detail finer than this (integer units) is dropped. Far below what a printer
// can show, it would only make slivers. The outlines are simplified together (simplifyShared()),
// so that shapes which share an outline still share it afterwards.
function buildRegions(art, minFeature) {
  const cacheKey = art.key + "@" + Math.round(minFeature);
  if (regionCache.key === cacheKey) return regionCache.value;
  const vb = art.viewBox;
  const S = 1e6 / Math.max(vb[2], vb[3]);
  const g = Math.max(1, Math.round(minFeature));
  // Points on a grid of g (a run of points in one cell becomes one point).
  const ringsOf = art.paths.map((p) => p.rings.map((r) => {
    const ring = [];
    for (let i = 0; i < r.length; i += 2) {
      const X = Math.round(((r[i] - vb[0]) * S) / g) * g, Y = Math.round(((r[i + 1] - vb[1]) * S) / g) * g;
      const last = ring[ring.length - 1];
      if (!last || last.X !== X || last.Y !== Y) ring.push({ X, Y });
    }
    while (ring.length > 1 && ring[0].X === ring[ring.length - 1].X && ring[0].Y === ring[ring.length - 1].Y) ring.pop();
    return ring;
  }).filter((r) => r.length >= 3));
  if (g > 1) simplifyShared(ringsOf.flat(), g);
  const norm = [];
  art.paths.forEach((p, i) => {
    const rings = ringsOf[i].filter((r) => r.length >= 3);
    const fill = p.rule === "evenodd" ? PolyFillType.pftEvenOdd : NONZERO;
    const paths = union(rings, fill);
    if (paths.length) norm.push({ fil: p.fil, paths });
  });
  // Runs of consecutive paths with the same filament.
  const runs = [];
  for (const p of norm) {
    const last = runs[runs.length - 1];
    if (last && last.fil === p.fil) last.paths.push(...p.paths);
    else runs.push({ fil: p.fil, paths: [...p.paths] });
  }
  for (const r of runs) r.paths = union(r.paths);
  const regions = new Map();
  const all = union(runs.flatMap((r) => r.paths));
  const total = runs.reduce((s, r) => s + netArea(r.paths), 0);
  if (total <= netArea(all) * 1.0005 + 1) {
    // Runs do not overlap (the vectorizer's output tiles the image): no occlusion to resolve.
    for (const r of runs) {
      if (!regions.has(r.fil)) regions.set(r.fil, []);
      regions.get(r.fil).push(...r.paths);
    }
  } else {
    // Painter's order: walk from the top, each run only keeps what nothing above it covers.
    let covered = [];
    for (let i = runs.length - 1; i >= 0; i--) {
      const r = runs[i];
      const visible = covered.length ? run(ClipType.ctDifference, r.paths, covered) : r.paths;
      covered = union([...covered, ...r.paths]);
      if (!regions.has(r.fil)) regions.set(r.fil, []);
      regions.get(r.fil).push(...visible);
    }
  }
  // Strictly disjoint: simplified outlines of neighboring shapes can overlap by a hair, and two
  // pieces covering the same spot would fold the surface. The filament painted last wins.
  const order = [...regions.keys()].sort((p, q) => lastRun(q) - lastRun(p));
  function lastRun(f) {
    for (let i = runs.length - 1; i >= 0; i--) if (runs[i].fil === f) return i;
    return -1;
  }
  let taken = [];
  for (const f of order) {
    let paths = union(regions.get(f));
    if (taken.length) paths = run(ClipType.ctDifference, paths, taken);
    taken = union([...taken, ...paths]);
    if (paths.length) regions.set(f, paths);
    else regions.delete(f);
  }
  insertTouchingPoints([...regions.values()].flat());

  // Tiles: a triangle only clips against the region pieces under it.
  let verts = 0;
  for (const paths of regions.values()) for (const p of paths) verts += p.length;
  const T = verts > 20000 ? 8 : 1;
  const W = Math.round(vb[2] * S), H = Math.round(vb[3] * S);
  const tiles = [];  // [ty*T+tx] -> Map fil -> Paths
  const bbox = { x0: Infinity, y0: Infinity, x1: -Infinity, y1: -Infinity };
  for (const paths of regions.values())
    for (const p of paths)
      for (const pt of p) {
        if (pt.X < bbox.x0) bbox.x0 = pt.X;
        if (pt.X > bbox.x1) bbox.x1 = pt.X;
        if (pt.Y < bbox.y0) bbox.y0 = pt.Y;
        if (pt.Y > bbox.y1) bbox.y1 = pt.Y;
      }
  for (let ty = 0; ty < T; ty++)
    for (let tx = 0; tx < T; tx++) {
      const m = new Map();
      if (T === 1) {
        for (const [f, paths] of regions) m.set(f, paths);
      } else {
        // Tiles on the border extend far out so nothing outside the view box is lost.
        const x0 = tx === 0 ? -1e9 : Math.round((tx * W) / T), x1 = tx === T - 1 ? 1e9 : Math.round(((tx + 1) * W) / T);
        const y0 = ty === 0 ? -1e9 : Math.round((ty * H) / T), y1 = ty === T - 1 ? 1e9 : Math.round(((ty + 1) * H) / T);
        const rect = [[{ X: x0, Y: y0 }, { X: x1, Y: y0 }, { X: x1, Y: y1 }, { X: x0, Y: y1 }]];
        for (const [f, paths] of regions) {
          const piece = run(ClipType.ctIntersection, paths, rect);
          if (piece.length) m.set(f, piece);
        }
      }
      tiles.push(m);
    }
  const value = { S, W, H, T, tiles, bbox, fils: [...regions.keys()] };
  regionCache = { key: cacheKey, value };
  return value;
}

// Simplify outlines (Douglas-Peucker, tolerance tol) without opening gaps between the shapes that
// share them. Each outline is cut into chains at its junctions, the points where it meets more than
// one other outline (where the points next to it are not just one before and one after). A chain
// is simplified once, in a fixed direction, and every ring running along it gets that result, so
// the shapes on either side keep the same points. (Simplifying each ring on its own, as
// Clipper.CleanPolygon does, keeps different points on either side: on detailed artwork with thin
// lines that opened gaps, painted in the model's color, and overlaps, painted in the wrong one.)
// rings: [[{X, Y}]] closed, no point repeated next to itself; changed in place.
function simplifyShared(rings, tol) {
  const key = (p) => p.X + "," + p.Y;
  const keys = rings.map((r) => r.map(key));
  const nbrs = new Map();  // point -> the points next to it in any ring
  keys.forEach((k) => {
    for (let i = 0; i < k.length; i++) {
      let s = nbrs.get(k[i]);
      if (!s) nbrs.set(k[i], (s = new Set()));
      s.add(k[(i + k.length - 1) % k.length]);
      s.add(k[(i + 1) % k.length]);
    }
  });
  const junction = (k) => nbrs.get(k).size !== 2;
  const done = new Map();  // chain (first two points in its fixed direction) -> simplified points
  const tol2 = tol * tol;
  const dp = (pts) => {
    // Iterative Douglas-Peucker; keeps both ends.
    const keep = new Uint8Array(pts.length);
    keep[0] = keep[pts.length - 1] = 1;
    const stack = [[0, pts.length - 1]];
    while (stack.length) {
      const [a, b] = stack.pop();
      const A = pts[a], B = pts[b];
      const dx = B.X - A.X, dy = B.Y - A.Y, L2 = dx * dx + dy * dy;
      let far = -1, farD = tol2;
      for (let i = a + 1; i < b; i++) {
        const P = pts[i];
        const d2 = L2 ? ((P.X - A.X) * dy - (P.Y - A.Y) * dx) ** 2 / L2 : (P.X - A.X) ** 2 + (P.Y - A.Y) ** 2;
        if (d2 > farD) (farD = d2), (far = i);
      }
      if (far < 0) continue;
      keep[far] = 1;
      stack.push([a, far], [far, b]);
    }
    return pts.filter((_, i) => keep[i]);
  };
  rings.forEach((ring, r) => {
    const k = keys[r], n = ring.length;
    let starts = [];
    for (let i = 0; i < n; i++) if (junction(k[i])) starts.push(i);
    if (!starts.length) {
      // A ring that meets no other outline, or follows one all the way round: both start at the
      // same point, the lowest.
      let lo = 0;
      for (let i = 1; i < n; i++) if (ring[i].X < ring[lo].X || (ring[i].X === ring[lo].X && ring[i].Y < ring[lo].Y)) lo = i;
      starts = [lo];
    }
    const out = [];
    for (let s = 0; s < starts.length; s++) {
      const a = starts[s], b = s + 1 < starts.length ? starts[s + 1] : starts[0] + n;
      const chain = [];
      for (let i = a; i <= b; i++) chain.push(i % n);
      // The fixed direction: from the end whose first two points sort lower.
      const fwd = k[chain[0]] + "|" + k[chain[1]], bwd = k[chain[chain.length - 1]] + "|" + k[chain[chain.length - 2]];
      const forward = fwd <= bwd;
      let simple = done.get(forward ? fwd : bwd);
      if (!simple) {
        const pts = chain.map((i) => ring[i]);
        if (!forward) pts.reverse();
        simple = chain.length > 2 ? dp(pts) : pts;
        done.set(forward ? fwd : bwd, simple);
      }
      const seq = forward ? simple : [...simple].reverse();
      for (let i = 0; i < seq.length - 1; i++) out.push(seq[i]);  // the end is the next chain's start
    }
    ring.length = 0;
    for (const p of out) ring.push({ X: p.X, Y: p.Y });
  });
}

// Where two regions meet, both outlines must have the same vertices: a vertex of one lying inside
// an edge of the other (rounding of an intersection) becomes a vertex of that edge too. Otherwise
// the pieces cut from them later would not share their corners and the surface would get gaps.
function insertTouchingPoints(rings) {
  const CELL = 256;
  const grid = new Map();
  const cell = (x, y) => `${Math.floor(x / CELL)},${Math.floor(y / CELL)}`;
  for (const r of rings)
    for (const p of r) {
      const k = cell(p.X, p.Y);
      if (!grid.has(k)) grid.set(k, []);
      grid.get(k).push(p);
    }
  for (const r of rings) {
    const out = [];
    for (let i = 0; i < r.length; i++) {
      const a = r[i], b = r[(i + 1) % r.length];
      out.push(a);
      const dx = b.X - a.X, dy = b.Y - a.Y, L2 = dx * dx + dy * dy;
      if (!L2) continue;
      const L = Math.sqrt(L2);
      const found = [];
      const seen = new Set();
      // Walk the cells along the edge (with their neighbors).
      const steps = Math.ceil(L / (CELL / 2)) + 1;
      for (let s = 0; s <= steps; s++) {
        const cx = Math.floor((a.X + (dx * s) / steps) / CELL), cy = Math.floor((a.Y + (dy * s) / steps) / CELL);
        for (let ox = -1; ox <= 1; ox++)
          for (let oy = -1; oy <= 1; oy++) {
            const k = `${cx + ox},${cy + oy}`;
            if (seen.has(k)) continue;
            seen.add(k);
            for (const p of grid.get(k) || []) {
              if ((p.X === a.X && p.Y === a.Y) || (p.X === b.X && p.Y === b.Y)) continue;
              const u = ((p.X - a.X) * dx + (p.Y - a.Y) * dy) / L2;
              if (u * L < 0.5 || (1 - u) * L < 0.5) continue;
              if (Math.abs((p.X - a.X) * dy - (p.Y - a.Y) * dx) / L > 0.75) continue;
              found.push([u, p]);
            }
          }
      }
      found.sort((p, q) => p[0] - q[0]);
      let last = null;
      for (const [, p] of found) {
        if (last && last.X === p.X && last.Y === p.Y) continue;
        out.push({ X: p.X, Y: p.Y });
        last = p;
      }
    }
    if (out.length !== r.length) r.splice(0, r.length, ...out);
  }
}

// Region pieces of filament f (or of every filament, f = null) under an integer bbox.
function gather(R, f, x0, y0, x1, y1) {
  const { T, W, H, tiles } = R;
  const clampT = (v, size) => Math.min(T - 1, Math.max(0, Math.floor((v * T) / size)));
  const tx0 = clampT(x0, W), tx1 = clampT(x1, W), ty0 = clampT(y0, H), ty1 = clampT(y1, H);
  const out = [];
  for (let ty = ty0; ty <= ty1; ty++)
    for (let tx = tx0; tx <= tx1; tx++) {
      const m = tiles[ty * T + tx];
      if (f === null) for (const paths of m.values()) out.push(...paths);
      else if (m.has(f)) out.push(...m.get(f));
    }
  return out;
}

// PolyTree -> [{outer, holes}]
function exPolygons(tree) {
  const out = [];
  const walk = (node) => {
    for (const child of node.Childs()) {
      if (child.IsHole()) continue;
      const holes = [];
      for (const h of child.Childs()) {
        holes.push(h.Contour());
        walk(h);
      }
      out.push({ outer: child.Contour(), holes });
    }
  };
  walk(tree);
  return out;
}

function clipTree(type, subject, clip) {
  const c = new Clipper(Clipper.ioPreserveCollinear);
  c.StrictlySimple = true;  // no polygon touching itself: earcut needs simple rings
  c.AddPaths(subject, PolyType.ptSubject, true);
  c.AddPaths(clip, PolyType.ptClip, true);
  const tree = new PolyTree();
  c.Execute(type, tree, NONZERO, NONZERO);
  return exPolygons(tree);
}

const polyArea = (p) => Math.abs(Clipper.Area(p));
const exArea = (list) => list.reduce((s, e) => s + polyArea(e.outer) - e.holes.reduce((h, q) => h + polyArea(q), 0), 0);

// --- Bake ----------------------------------------------------------------------------------

// orig (wrapped decals): for each triangle, the triangle of the unpainted mesh (origPos, origTri)
// it was cut from by earlier bakes, or null when tri is that mesh. decal.wrap.tris / .ab refer to
// the unpainted mesh.
export function bake({ pos, tri, fil, decal, art, orig = null, origPos = null, origTri = null }) {
  const t0 = performance.now();
  const { C, U, V, N, size, depth, cosMin } = decal;
  const vb = art.viewBox;
  const k = vb[2] / size;  // artwork units per mm
  const MIN_FEATURE_MM = 0.01;
  const R = buildRegions(art, MIN_FEATURE_MM * k * (1e6 / Math.max(vb[2], vb[3])));
  const nv = pos.length / 3, nt = tri.length / 3;
  const S = R.S;
  const toX = (a) => Math.round((vb[2] / 2 + a * k) * S), toY = (b) => Math.round((vb[3] / 2 - b * k) * S);

  // Per triangle corner: integer artwork coordinates. reach: the triangles the decal may paint.
  const CX = new Float64Array(3 * nt), CY = new Float64Array(3 * nt);
  const reach = new Uint8Array(nt);
  if (decal.wrap) {
    const { tris, ab } = decal.wrap;
    const at = new Int32Array(orig ? origTri.length / 3 : nt).fill(-1);
    for (let j = 0; j < tris.length; j++) at[tris[j]] = j;
    for (let t = 0; t < nt; t++) {
      const o = orig ? orig[t] : t, j = at[o];
      if (j < 0) continue;
      reach[t] = 1;
      for (let m = 0; m < 3; m++) {
        let a = ab[6 * j + 2 * m], b = ab[6 * j + 2 * m + 1];
        if (orig) {
          // A piece of the unpainted triangle: its corners from theirs.
          const l = barycentric(origPos, origTri, o, pos, tri[3 * t + m]);
          a = l[0] * ab[6 * j] + l[1] * ab[6 * j + 2] + l[2] * ab[6 * j + 4];
          b = l[0] * ab[6 * j + 1] + l[1] * ab[6 * j + 3] + l[2] * ab[6 * j + 5];
        }
        CX[3 * t + m] = toX(a);
        CY[3 * t + m] = toY(b);
      }
    }
  } else {
    // Per vertex: artwork coordinates and distance from the decal plane.
    const X = new Float64Array(nv), Y = new Float64Array(nv), D = new Float64Array(nv);
    for (let v = 0; v < nv; v++) {
      const dx = pos[3 * v] - C[0], dy = pos[3 * v + 1] - C[1], dz = pos[3 * v + 2] - C[2];
      X[v] = toX(dx * U[0] + dy * U[1] + dz * U[2]);
      Y[v] = toY(dx * V[0] + dy * V[1] + dz * V[2]);
      D[v] = dx * N[0] + dy * N[1] + dz * N[2];
    }
    for (let t = 0; t < nt; t++) {
      const i0 = tri[3 * t], i1 = tri[3 * t + 1], i2 = tri[3 * t + 2];
      for (let m = 0; m < 3; m++) {
        CX[3 * t + m] = X[tri[3 * t + m]];
        CY[3 * t + m] = Y[tri[3 * t + m]];
      }
      // Facing and depth.
      const ax = pos[3 * i1] - pos[3 * i0], ay = pos[3 * i1 + 1] - pos[3 * i0 + 1], az = pos[3 * i1 + 2] - pos[3 * i0 + 2];
      const bx = pos[3 * i2] - pos[3 * i0], by = pos[3 * i2 + 1] - pos[3 * i0 + 1], bz = pos[3 * i2 + 2] - pos[3 * i0 + 2];
      const nx = ay * bz - az * by, ny = az * bx - ax * bz, nz = ax * by - ay * bx;
      const nl = Math.hypot(nx, ny, nz);
      if (nl === 0 || (nx * N[0] + ny * N[1] + nz * N[2]) / nl < cosMin) continue;
      const dmin = Math.min(D[i0], D[i1], D[i2]), dmax = Math.max(D[i0], D[i1], D[i2]);
      if (dmin > depth || dmax < -depth) continue;
      reach[t] = 1;
    }
  }

  const newPos = [];  // appended vertices (x, y, z)
  let nextV = nv;
  const addVertex = (x, y, z) => {
    newPos.push(x, y, z);
    return nextV++;
  };

  // Points on original edges, shared by both triangles of the edge: key "lo_hi" -> [{s, v}],
  // s measured from vertex lo to vertex hi.
  const edgePts = new Map();
  const edgeKey = (i, j) => (i < j ? `${i}_${j}` : `${j}_${i}`);

  const outFil = Uint8Array.from(fil);
  const split = new Map();  // t -> {pieces: [{fil, outer: [lv], holes: [[lv]]}], interior: [lv]}
  const margin = 2;
  const { bbox } = R;
  let candidates = 0;
  let debug = null;  // pieces of triangle decal.debugTri (diagnostics)

  for (let t = 0; t < nt; t++) {
    if (!reach[t]) continue;
    const i0 = tri[3 * t], i1 = tri[3 * t + 1], i2 = tri[3 * t + 2];
    // This triangle's corners in artwork coordinates.
    const TX = [CX[3 * t], CX[3 * t + 1], CX[3 * t + 2]], TY = [CY[3 * t], CY[3 * t + 1], CY[3 * t + 2]];
    const x0 = Math.min(...TX), x1 = Math.max(...TX);
    const y0 = Math.min(...TY), y1 = Math.max(...TY);
    if (x1 < bbox.x0 - margin || x0 > bbox.x1 + margin || y1 < bbox.y0 - margin || y0 > bbox.y1 + margin) continue;
    const den = (TX[1] - TX[0]) * (TY[2] - TY[0]) - (TX[2] - TX[0]) * (TY[1] - TY[0]);
    if (den === 0) continue;
    candidates++;

    // A sliver a few units thin (left by an earlier stamp) cannot be cut reliably: its points are
    // near more than one edge at once. Give it the color at its center instead.
    const longest = Math.max(
      Math.hypot(TX[1] - TX[0], TY[1] - TY[0]), Math.hypot(TX[2] - TX[1], TY[2] - TY[1]), Math.hypot(TX[0] - TX[2], TY[0] - TY[2]));
    if (Math.abs(den) / longest < 4) {
      const c = { X: Math.round((TX[0] + TX[1] + TX[2]) / 3), Y: Math.round((TY[0] + TY[1] + TY[2]) / 3) };
      for (const f of R.fils) {
        let wind = 0;
        for (const p of gather(R, f, c.X, c.Y, c.X, c.Y)) if (Clipper.PointInPolygon(c, p) !== 0) wind += Clipper.Orientation(p) ? 1 : -1;
        if (wind > 0) {
          outFil[t] = f;
          break;
        }
      }
      continue;
    }

    const triPath = [[{ X: TX[0], Y: TY[0] }, { X: TX[1], Y: TY[1] }, { X: TX[2], Y: TY[2] }]];
    const triArea = Math.abs(den) / 2;
    const pieces = [];
    let coveredArea = 0;
    let onlyFil = -1;
    for (const f of R.fils) {
      const sub = gather(R, f, x0, y0, x1, y1);
      if (!sub.length) continue;
      const res = clipTree(ClipType.ctIntersection, sub, triPath);
      if (!res.length) continue;
      const area = exArea(res);
      if (area <= 0) continue;
      coveredArea += area;
      onlyFil = pieces.length ? -2 : f;
      for (const e of res) pieces.push({ fil: f, ...e });
    }
    if (!pieces.length) continue;  // nothing painted here
    if (onlyFil >= 0 && Math.abs(coveredArea - triArea) <= triArea * 1e-9 + 0.5) {
      outFil[t] = onlyFil;  // the whole triangle is one color
      continue;
    }
    // The rest keeps the triangle's filament: the triangle minus exactly the pieces found above,
    // so it shares their vertices (clipping against the regions again can round differently).
    // Where pieces meet the triangle's edges their (rounded) points are put into the triangle's
    // outline too, else thin slivers would open along the edges.
    const ring = [];
    for (let m = 0; m < 3; m++) {
      const ax = TX[m], ay = TY[m], bx = TX[(m + 1) % 3], by = TY[(m + 1) % 3];
      ring.push({ X: ax, Y: ay });
      const ex = bx - ax, ey = by - ay, L2 = ex * ex + ey * ey, L = Math.sqrt(L2);
      const along = [];
      const seen = new Set();
      for (const p of pieces)
        for (const r of [p.outer, ...p.holes])
          for (const pt of r) {
            const u = ((pt.X - ax) * ex + (pt.Y - ay) * ey) / L2;
            if (u * L < SNAP || (1 - u) * L < SNAP) continue;
            if (Math.abs((pt.X - ax) * ey - (pt.Y - ay) * ex) / L >= SNAP) continue;
            const key = pt.X + "," + pt.Y;
            if (seen.has(key)) continue;
            seen.add(key);
            along.push([u, pt]);
          }
      along.sort((p, q) => p[0] - q[0]);
      for (const [, pt] of along) ring.push({ X: pt.X, Y: pt.Y });
    }
    const covered = pieces.flatMap((p) => [p.outer, ...p.holes]);
    for (const e of clipTree(ClipType.ctDifference, [ring], covered)) pieces.push({ fil: fil[t], ...e });
    if (decal.debugTri === t) debug = pieces.map((p) => ({ fil: p.fil, outer: p.outer.map((q) => [q.X, q.Y]), holes: p.holes.map((h) => h.map((q) => [q.X, q.Y])) }));

    // Local vertices for this triangle's pieces.
    const ids = [i0, i1, i2];
    const len = [0, 1, 2].map((m) => Math.hypot(TX[(m + 2) % 3] - TX[(m + 1) % 3], TY[(m + 2) % 3] - TY[(m + 1) % 3]));
    const interior = new Map();  // "X,Y" -> lv
    const toLocal = (pt) => {
      const px = pt.X - TX[0], py = pt.Y - TY[0];
      let b1 = (px * (TY[2] - TY[0]) - (TX[2] - TX[0]) * py) / den;
      let b2 = ((TX[1] - TX[0]) * py - px * (TY[1] - TY[0])) / den;
      const b = [1 - b1 - b2, b1, b2];
      // Near a corner (the same test in every triangle around it, so they agree).
      for (let m = 0; m < 3; m++)
        if (Math.hypot(pt.X - TX[m], pt.Y - TY[m]) < SNAP) return { corner: m, v: ids[m], x: TX[m], y: TY[m] };
      // Near an edge: the nearest one (the edge opposite corner m).
      let m = -1, best = SNAP;
      for (let q = 0; q < 3; q++) {
        const d = (Math.abs(b[q]) * Math.abs(den)) / len[q];
        if (d < best) (best = d), (m = q);
      }
      if (m >= 0) {
        const ca = (m + 1) % 3, cb = (m + 2) % 3, ia = ids[ca], ib = ids[cb];
        // Parameter of the point's projection onto the edge a -> b.
        const ex = TX[cb] - TX[ca], ey = TY[cb] - TY[ca];
        const u = Math.min(1, Math.max(0, ((pt.X - TX[ca]) * ex + (pt.Y - TY[ca]) * ey) / (ex * ex + ey * ey)));
        const lo = Math.min(ia, ib), hi = Math.max(ia, ib);
        const s = hi === ib ? u : 1 - u;
        const key = edgeKey(ia, ib);
        let list = edgePts.get(key);
        if (!list) edgePts.set(key, (list = []));
        // Both triangles of the edge (and every Clipper result of this one) share the point.
        let hit = list.find((p) => Math.abs(p.s - s) * len[m] < SNAP);
        if (!hit) {
          const v = addVertex(
            pos[3 * lo] * (1 - s) + pos[3 * hi] * s,
            pos[3 * lo + 1] * (1 - s) + pos[3 * hi + 1] * s,
            pos[3 * lo + 2] * (1 - s) + pos[3 * hi + 2] * s,
          );
          hit = { s, v };
          list.push(hit);
        }
        return { edgeOf: m, v: hit.v, x: pt.X, y: pt.Y };
      }
      // The same point (pieces share the vertices of the region outlines exactly).
      const MERGE = 0.5;
      const gx = Math.floor(pt.X / 4), gy = Math.floor(pt.Y / 4);
      let lv = null;
      for (let dx = -1; dx <= 1 && !lv; dx++)
        for (let dy = -1; dy <= 1 && !lv; dy++)
          for (const q of interior.get(`${gx + dx},${gy + dy}`) || [])
            if (Math.hypot(q.x - pt.X, q.y - pt.Y) < MERGE) {
              lv = q;
              break;
            }
      if (!lv) {
        const key = `${gx},${gy}`;
        const v = addVertex(
          b[0] * pos[3 * i0] + b[1] * pos[3 * i1] + b[2] * pos[3 * i2],
          b[0] * pos[3 * i0 + 1] + b[1] * pos[3 * i1 + 1] + b[2] * pos[3 * i2 + 1],
          b[0] * pos[3 * i0 + 2] + b[1] * pos[3 * i1 + 2] + b[2] * pos[3 * i2 + 2],
        );
        lv = { v, x: pt.X, y: pt.Y };
        if (!interior.has(key)) interior.set(key, []);
        interior.get(key).push(lv);
      }
      return lv;
    };
    const local = pieces.map((p) => ({ fil: p.fil, outer: p.outer.map(toLocal), holes: p.holes.map((h) => h.map(toLocal)) }));
    split.set(t, { pieces: local, interior: [...interior.values()].flat() });
  }

  // Triangles to rebuild: the split ones and every triangle with new points on its edges.
  const affected = new Set(split.keys());
  if (edgePts.size)
    for (let t = 0; t < nt; t++) {
      if (affected.has(t)) continue;
      const a = tri[3 * t], b = tri[3 * t + 1], c = tri[3 * t + 2];
      if (edgePts.has(edgeKey(a, b)) || edgePts.has(edgeKey(b, c)) || edgePts.has(edgeKey(c, a))) affected.add(t);
    }

  const outTri = [];
  const outF = [];
  const outSrc = [];  // source triangle of each output triangle (for diagnostics)
  let newTris = 0;
  for (let t = 0; t < nt; t++) {
    if (!affected.has(t)) {
      outTri.push(tri[3 * t], tri[3 * t + 1], tri[3 * t + 2]);
      outF.push(outFil[t]);
      outSrc.push(t);
      continue;
    }
    const tris = rebuild(t, tri, split.get(t), edgePts, edgeKey, CX, CY, outFil[t]);
    for (const [a, b, c, f] of tris) {
      outTri.push(a, b, c);
      outF.push(f);
      outSrc.push(t);
    }
    newTris += tris.length;
  }

  // Degenerate pieces can still fold the surface (a fin of two mirrored triangles, a triangle
  // repeating a corner): they have no area, so removing them changes nothing that prints.
  const clean = cleanFaces(outTri);
  const kept = clean.keep.reduce((s, k) => s + k, 0);
  const finalTri = new Uint32Array(3 * kept), finalFil = new Uint8Array(kept), finalSrc = new Uint32Array(kept);
  for (let t = 0, o = 0; t < clean.keep.length; t++) {
    if (!clean.keep[t]) continue;
    finalTri.set(outTri.slice(3 * t, 3 * t + 3), 3 * o);
    finalFil[o] = outF[t];
    finalSrc[o++] = outSrc[t];
  }

  const allPos = new Float64Array(pos.length + newPos.length);
  allPos.set(pos);
  allPos.set(newPos, pos.length);
  return {
    pos: allPos,
    tri: finalTri,
    fil: finalFil,
    src: finalSrc,
    stats: {
      candidates, split: split.size, rebuilt: affected.size, newTris, ms: Math.round(performance.now() - t0), debug,
      removed: { degenerate: clean.degenerate, mirrored: clean.mirrored, duplicate: clean.duplicate },
    },
  };
}

// Barycentric coordinates of vertex v (of pos) in triangle o of (opos, otri), which it lies on.
function barycentric(opos, otri, o, pos, v) {
  const a = 3 * otri[3 * o], b = 3 * otri[3 * o + 1], c = 3 * otri[3 * o + 2];
  const e0 = [opos[b] - opos[a], opos[b + 1] - opos[a + 1], opos[b + 2] - opos[a + 2]];
  const e1 = [opos[c] - opos[a], opos[c + 1] - opos[a + 1], opos[c + 2] - opos[a + 2]];
  const d = [pos[3 * v] - opos[a], pos[3 * v + 1] - opos[a + 1], pos[3 * v + 2] - opos[a + 2]];
  const dot = (p, q) => p[0] * q[0] + p[1] * q[1] + p[2] * q[2];
  const d00 = dot(e0, e0), d01 = dot(e0, e1), d11 = dot(e1, e1), d20 = dot(d, e0), d21 = dot(d, e1);
  const den = d00 * d11 - d01 * d01;
  if (!den) return [1, 0, 0];
  const l1 = (d11 * d20 - d01 * d21) / den, l2 = (d00 * d21 - d01 * d20) / den;
  return [1 - l1 - l2, l1, l2];
}

// Rebuild triangle t from its pieces (or whole, when only its edges gained points) so that
// every point on its edges and every piece corner is a vertex of the triangles around it.
// CX, CY: artwork coordinates per triangle corner.
function rebuild(t, tri, sp, edgePts, edgeKey, CX, CY, wholeFil) {
  const ids = [tri[3 * t], tri[3 * t + 1], tri[3 * t + 2]];
  const X = [CX[3 * t], CX[3 * t + 1], CX[3 * t + 2]], Y = [CY[3 * t], CY[3 * t + 1], CY[3 * t + 2]];
  // Local vertex: {v, x, y, on: Map localEdge -> param} with local edge m from corner m to m+1.
  const corners = ids.map((v, m) => ({ v, x: X[m], y: Y[m], on: new Map([[m, 0], [(m + 2) % 3, 1]]) }));
  const edgeLists = [];  // localEdge -> [lv] sorted by param
  const byV = new Map(corners.map((c) => [c.v, c]));
  for (let m = 0; m < 3; m++) {
    const a = ids[m], b = ids[(m + 1) % 3];
    const list = (edgePts.get(edgeKey(a, b)) || []).map((p) => {
      const param = a < b ? p.s : 1 - p.s;
      let lv = byV.get(p.v);
      if (!lv) {
        const n = (m + 1) % 3;
        lv = { v: p.v, x: X[m] + (X[n] - X[m]) * param, y: Y[m] + (Y[n] - Y[m]) * param, on: new Map() };
        byV.set(p.v, lv);
      }
      lv.on.set(m, param);
      return lv;
    });
    list.sort((p, q) => p.on.get(m) - q.on.get(m));
    edgeLists.push(list);
  }
  const interior = [];
  for (const lv of sp ? sp.interior : []) {
    const own = { v: lv.v, x: lv.x, y: lv.y, on: new Map() };
    byV.set(lv.v, own);
    interior.push(own);
  }

  // Starting triangles.
  let work = [];
  if (!sp) {
    work.push([corners[0], corners[1], corners[2], wholeFil]);
  } else {
    const sign = Math.sign((X[1] - X[0]) * (Y[2] - Y[0]) - (X[2] - X[0]) * (Y[1] - Y[0]));
    // Snapping can merge neighboring points of a ring into one vertex: drop the repeats.
    const ring = (list) => {
      const r = [];
      for (const p of list) {
        const lv = byV.get(p.v);
        if (r[r.length - 1] !== lv) r.push(lv);
      }
      while (r.length > 1 && r[0] === r[r.length - 1]) r.pop();
      return r;
    };
    for (const piece of sp.pieces) {
      const outer = ring(piece.outer);
      if (outer.length < 3) continue;
      const holes = piece.holes.map(ring).filter((h) => h.length >= 3);
      const pts = [outer, ...holes].flat();
      const faces = ShapeUtils.triangulateShape(outer.map((p) => new Vector2(p.x, p.y)), holes.map((h) => h.map((p) => new Vector2(p.x, p.y))));
      // Earcut keeps one orientation for the whole polygon; turn the whole piece if needed (a
      // sliver ear along nearly collinear points may have a tiny opposite area: keep it as is).
      const tris = [];
      let total = 0;
      for (const [a, b, c] of faces) {
        const A = pts[a], B = pts[b], Cc = pts[c];
        if (A === B || B === Cc || Cc === A) continue;
        total += (B.x - A.x) * (Cc.y - A.y) - (Cc.x - A.x) * (B.y - A.y);
        tris.push([A, B, Cc]);
      }
      const flip = Math.sign(total) !== sign;
      for (const [A, B, Cc] of tris) work.push(flip ? [A, Cc, B, piece.fil] : [A, B, Cc, piece.fil]);
    }
  }

  // Repair, part 1: points on the original edges (shared with the neighboring triangles) must be
  // vertices here too. Topological: they are ordered along the edge, so this always ends.
  const onEdge = (p, q) => {
    for (const [m, tp] of p.on) {
      if (!q.on.has(m)) continue;
      const tq = q.on.get(m);
      const lo = Math.min(tp, tq), hi = Math.max(tp, tq);
      const found = edgeLists[m].filter((r) => r !== p && r !== q && r.on.get(m) > lo && r.on.get(m) < hi);
      if (tp > tq) found.reverse();
      return { m, found };
    }
    return null;
  };
  let out = [];
  while (work.length) {
    const tr = work.pop();
    let done = true;
    for (let e = 0; e < 3 && done; e++) {
      const p = tr[e], q = tr[(e + 1) % 3], r = tr[(e + 2) % 3];
      const hit = onEdge(p, q);
      if (!hit || !hit.found.length) continue;
      const chain = [p, ...hit.found, q];
      for (let i = 0; i + 1 < chain.length; i++) work.push([chain[i], chain[i + 1], r, tr[3]]);
      done = false;
    }
    if (done) out.push(tr);
  }

  // Part 2: inside the triangle, pieces from different Clipper runs can disagree on a vertex
  // (one keeps a point the other dropped as collinear). Such an edge has no partner edge; split
  // it at the vertices lying on it. Edges that do have a partner are left alone.
  if (sp && interior.length) {
    const near = (p, q, opp) => {
      const dx = q.x - p.x, dy = q.y - p.y, l2 = dx * dx + dy * dy;
      if (!l2) return [];
      const l = Math.sqrt(l2);
      const found = [];
      for (const r of interior) {
        if (r === p || r === q || r === opp) continue;
        const u = ((r.x - p.x) * dx + (r.y - p.y) * dy) / l2;
        if (u * l < 0.5 || (1 - u) * l < 0.5) continue;
        if (Math.abs((r.x - p.x) * dy - (r.y - p.y) * dx) / l > 1) continue;
        found.push([u, r]);
      }
      found.sort((a, b) => a[0] - b[0]);
      return found.map((f) => f[1]);
    };
    // One split at a time, keeping the edge counts current: two triangles never both fix the
    // same gap.
    const edges = new Map();
    const count = (tr, d) => {
      for (let e = 0; e < 3; e++) {
        const k = tr[e].v + "_" + tr[(e + 1) % 3].v;
        edges.set(k, (edges.get(k) || 0) + d);
      }
    };
    for (const tr of out) count(tr, 1);
    for (let round = 0; round < 64; round++) {
      let changed = false;
      const queue = out;
      out = [];
      while (queue.length) {
        const tr = queue.pop();
        let done = true;
        for (let e = 0; e < 3 && done; e++) {
          const p = tr[e], q = tr[(e + 1) % 3], r = tr[(e + 2) % 3];
          // Matched (as many reverse edges as edges): fine.
          if ((edges.get(q.v + "_" + p.v) || 0) >= edges.get(p.v + "_" + q.v) || onEdge(p, q)) continue;
          const mids = near(p, q, r);
          if (!mids.length) continue;
          count(tr, -1);
          const chain = [p, ...mids, q];
          for (let i = 0; i + 1 < chain.length; i++) {
            const nt = [chain[i], chain[i + 1], r, tr[3]];
            count(nt, 1);
            out.push(nt);
          }
          done = false;
        }
        if (done) out.push(tr);
        else changed = true;
      }
      if (!changed) break;
    }
  }
  if (sp) fillHoles(out, corners, edgeLists, wholeFil);
  return out.map((tr) => [tr[0].v, tr[1].v, tr[2].v, tr[3]]);
}

// Part 3: a piece thinner than one integer unit can vanish in Clipper's rounding and leave a hole.
// Together with the triangle's outline (reversed), the triangles must pair up every edge; edges
// left over bound the holes, which are triangulated and get the filament of a triangle beside them.
function fillHoles(out, corners, edgeLists, defaultFil) {
  const key = (p, q) => p.v + "_" + q.v;
  const count = new Map();
  const owner = new Map();
  const add = (p, q, d, tr) => {
    const k = key(p, q);
    count.set(k, (count.get(k) || 0) + d);
    if (tr) owner.set(k, tr);
  };
  for (const tr of out) for (let e = 0; e < 3; e++) add(tr[e], tr[(e + 1) % 3], 1, tr);
  // The outline, reversed: what lies outside the triangle.
  const outline = [];
  for (let m = 0; m < 3; m++) outline.push(corners[m], ...edgeLists[m]);
  for (let i = 0; i < outline.length; i++) add(outline[(i + 1) % outline.length], outline[i], 1, null);
  // Needed edges: the reverse of every edge without a partner.
  const byV = new Map();
  const need = new Map();  // start lv -> [{to, fil}]
  for (const tr of out)
    for (let e = 0; e < 3; e++) {
      const p = tr[e], q = tr[(e + 1) % 3];
      byV.set(p.v, p);
      if ((count.get(key(q, p)) || 0) >= count.get(key(p, q))) continue;
      if (!need.has(q.v)) need.set(q.v, []);
      need.get(q.v).push({ from: q, to: p, fil: tr[3] });
    }
  for (let i = 0; i < outline.length; i++) {
    const q = outline[(i + 1) % outline.length], p = outline[i];
    // Outline edge q -> p (reversed) without a triangle edge p -> q: the hole needs p -> q.
    if ((count.get(key(p, q)) || 0) >= 1) continue;
    if (!need.has(p.v)) need.set(p.v, []);
    need.get(p.v).push({ from: p, to: q, fil: null });
  }
  if (!need.size) return;
  let guard = 0;
  for (const [start, list] of need) {
    while (list.length) {
      const loop = [];
      let fil = null;
      let e = list.pop();
      loop.push(e.from);
      fil = fil ?? e.fil;
      while (e.to.v !== start && ++guard < 1e6) {
        const next = need.get(e.to.v);
        if (!next || !next.length) break;
        e = next.pop();
        loop.push(e.from);
        fil = fil ?? e.fil;
      }
      if (e.to.v !== start || loop.length < 3) continue;
      // The loop runs the way the missing triangles do; earcut's triangles may run the other way.
      let loopArea = 0;
      for (let i = 0; i < loop.length; i++) {
        const p = loop[i], q = loop[(i + 1) % loop.length];
        loopArea += p.x * q.y - q.x * p.y;
      }
      const faces = ShapeUtils.triangulateShape(loop.map((p) => new Vector2(p.x, p.y)), []);
      let faceArea = 0;
      for (const [a, b, c] of faces) {
        const A = loop[a], B = loop[b], C = loop[c];
        faceArea += (B.x - A.x) * (C.y - A.y) - (C.x - A.x) * (B.y - A.y);
      }
      const flip = Math.sign(faceArea) !== Math.sign(loopArea);
      const f = fil ?? defaultFil;
      for (const [a, b, c] of faces) out.push(flip ? [loop[a], loop[c], loop[b], f] : [loop[a], loop[b], loop[c], f]);
    }
  }
}
