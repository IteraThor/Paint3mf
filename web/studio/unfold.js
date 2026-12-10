// "Wrap around edges": artwork laid onto the surface like a sticker instead of projected along one
// direction, so it follows the surface over edges and around curves.
//
// The surface around the artwork's center is unfolded into the artwork's plane, nearest first:
// each triangle is turned flat about the edge it shares with one already laid out, so lengths and
// angles along the surface are kept. A flat face of the model (coplanar triangles) is laid out in
// one piece from the edge where the artwork first reaches it, so on a box each side shows the
// straight continuation over its own edge, and nothing comes around a corner onto it from another
// edge. Every triangle gets coordinates of its own for its three corners (a along U, b along V, in
// mm from the center), which the preview (studio.js) and the bake (geometry-worker.js) both use.
//
// Where the surface cannot lie flat, two ways around a vertex do not meet. A small gap (a smooth
// curved surface) is closed by moving the vertex to where it was put first; a big one (the corner
// of a box) stays a seam, and the artwork is cut along it there.

// What unfold() needs to know about a mesh: nb[3t + e], the triangle on the other side of the edge
// from corner e to corner e + 1 of triangle t (-1: an open edge, or one shared by more than two
// triangles), and the flat faces: patch[t], and the triangles of patch p in
// members[first[p] .. first[p + 1]).
export function surface(pos, tri) {
  const n = tri.length, nt = n / 3, nv = pos.length / 3;
  const start = new Uint32Array(nv + 1);  // half-edges grouped by their first vertex
  for (let h = 0; h < n; h++) start[tri[h] + 1]++;
  for (let v = 0; v < nv; v++) start[v + 1] += start[v];
  const fill = start.slice(0, nv);
  const out = new Uint32Array(n);
  for (let h = 0; h < n; h++) out[fill[tri[h]]++] = h;
  const head = (h) => tri[h - (h % 3) + ((h % 3) + 1) % 3];  // the vertex a half-edge goes to
  const nb = new Int32Array(n).fill(-1);
  for (let h = 0; h < n; h++) {
    const a = tri[h], b = head(h);
    let other = -1, back = 0, same = 0;
    for (let i = start[b]; i < start[b + 1]; i++)
      if (head(out[i]) === a) {
        other = out[i];
        back++;
      }
    for (let i = start[a]; i < start[a + 1]; i++) if (head(out[i]) === b) same++;
    if (back === 1 && same === 1) nb[h] = (other / 3) | 0;
  }

  // Flat faces: neighbors facing the same way as the face's first triangle (within ~0.25°).
  const nrm = new Float64Array(3 * nt);
  for (let t = 0; t < nt; t++) {
    const n3 = normal(pos, tri, t);
    if (n3) nrm.set(n3, 3 * t);
  }
  const patch = new Int32Array(nt).fill(-1);
  const members = new Int32Array(nt);
  const first = [0];
  let np = 0, filled = 0;
  for (let s = 0; s < nt; s++) {
    if (patch[s] >= 0) continue;
    patch[s] = np;
    members[filled++] = s;
    const rx = nrm[3 * s], ry = nrm[3 * s + 1], rz = nrm[3 * s + 2];
    if (rx || ry || rz)
      for (let i = filled - 1; i < filled; i++) {
        const t = members[i];
        for (let e = 0; e < 3; e++) {
          const u = nb[3 * t + e];
          if (u < 0 || patch[u] >= 0) continue;
          if (nrm[3 * u] * rx + nrm[3 * u + 1] * ry + nrm[3 * u + 2] * rz < 0.99999) continue;
          patch[u] = np;
          members[filled++] = u;
        }
      }
    first.push(filled);
    np++;
  }
  return { nb, patch, members, first: Int32Array.from(first) };
}

// Scratch arrays per mesh (marked with a generation number, so nothing is cleared between calls).
const scratch = new WeakMap();

// pos, tri: the mesh; surf: surface(); C: the center (a point on triangle `start`); U, V: the
// artwork's right and up directions (unit, perpendicular); w, h: its size in mm. Returns
// {tris: the triangles the artwork reaches, ab: Float64Array, 6 per triangle: a, b of its corners
// in the order of tri}. Triangles are laid out until the artwork's rectangle is covered.
export function unfold(pos, tri, surf, { C, U, V, start, w, h }) {
  const nt = tri.length / 3, nv = pos.length / 3;
  const { nb, patch, members, first } = surf;
  let s = scratch.get(surf);
  if (!s) {
    const np = first.length - 1;
    s = { gen: 0, doneT: new Uint32Array(nt), seenV: new Uint32Array(nv), vab: new Float64Array(2 * nv), seenP: new Uint32Array(np) };
    scratch.set(surf, s);
  }
  const gen = ++s.gen;
  const { doneT, seenV, vab, seenP } = s;
  const empty = { tris: new Int32Array(0), ab: new Float64Array(0) };
  if (!(start >= 0 && start < nt)) return empty;

  // The artwork's frame laid onto the start triangle's plane (keeping which side is up and whether
  // it is mirrored).
  const P = (v, k) => pos[3 * v + k];
  const n = normal(pos, tri, start);
  if (!n) return empty;
  let u = sub(U, scale(n, dot(U, n)));
  if (Math.hypot(...u) < 1e-3) u = cross(sub(V, scale(n, dot(V, n))), n);  // U along the normal: from V
  const ul = Math.hypot(...u);
  if (!ul) return empty;
  u = u.map((x) => x / ul);
  const hand = dot(cross(U, V), n) < 0 ? -1 : 1;
  const v = scale(cross(n, u), hand);

  // Candidates: a triangle with its corners laid out, keyed by its distance from the center.
  const STRIDE = 8;  // t, new corner (-1: none; + 3: put back once), a0, b0, a1, b1, a2, b2
  let pool = new Float64Array(STRIDE * 1024), used = 0;
  let hk = new Float64Array(1024), hi = new Int32Array(1024), size = 0;
  const push = (t, m, q, key) => {
    if ((used + 1) * STRIDE > pool.length) {
      const p2 = new Float64Array(pool.length * 2);
      p2.set(pool);
      pool = p2;
    }
    const o = used * STRIDE;
    pool[o] = t;
    pool[o + 1] = m;
    pool.set(q, o + 2);
    if (size === hk.length) {
      const k2 = new Float64Array(size * 2), i2 = new Int32Array(size * 2);
      k2.set(hk);
      i2.set(hi);
      hk = k2;
      hi = i2;
    }
    let i = size++;
    while (i > 0) {
      const parent = (i - 1) >> 1;
      if (hk[parent] <= key) break;
      hk[i] = hk[parent];
      hi[i] = hi[parent];
      i = parent;
    }
    hk[i] = key;
    hi[i] = used++;
  };
  let popped = 0;  // key of the last pop
  const pop = () => {
    const top = hi[0];
    popped = hk[0];
    const key = hk[--size], idx = hi[size];
    let i = 0;
    for (;;) {
      let c = 2 * i + 1;
      if (c >= size) break;
      if (c + 1 < size && hk[c + 1] < hk[c]) c++;
      if (hk[c] >= key) break;
      hk[i] = hk[c];
      hi[i] = hi[c];
      i = c;
    }
    hk[i] = key;
    hi[i] = idx;
    return top;
  };

  const q0 = [];
  for (let k = 0; k < 3; k++) {
    const c = tri[3 * start + k];
    const d = [P(c, 0) - C[0], P(c, 1) - C[1], P(c, 2) - C[2]];
    q0.push(dot(d, u), dot(d, v));
  }
  push(start, -1, q0, 0);

  const hw = w / 2, hh = h / 2, margin = 1e-3 * Math.max(w, h);
  const outT = [], outAB = [];
  const MAX = 4e6;

  const under = (q) =>
    Math.max(q[0], q[2], q[4]) >= -hw - margin && Math.min(q[0], q[2], q[4]) <= hw + margin &&
    Math.max(q[1], q[3], q[5]) >= -hh - margin && Math.min(q[1], q[3], q[5]) <= hh + margin;

  // Triangle t laid out with corners q: kept if it is under the artwork, and then its neighbors
  // (outside its flat face, which is laid out already) become candidates.
  const place = (t, q) => {
    doneT[t] = gen;
    for (let k = 0; k < 3; k++) {
      const vk = tri[3 * t + k];
      if (seenV[vk] === gen) continue;
      seenV[vk] = gen;
      vab[2 * vk] = q[2 * k];
      vab[2 * vk + 1] = q[2 * k + 1];
    }
    if (!under(q)) return;
    outT.push(t);
    for (let k = 0; k < 6; k++) outAB.push(q[k]);
    for (let e = 0; e < 3; e++) {
      const nbT = nb[3 * t + e];
      if (nbT < 0 || doneT[nbT] === gen || patch[nbT] === patch[t]) continue;
      const ia = tri[3 * t + e], ib = tri[3 * t + ((e + 1) % 3)];
      const Ax = q[2 * e], Ay = q[2 * e + 1];
      const Bx = q[2 * ((e + 1) % 3)], By = q[2 * ((e + 1) % 3) + 1];
      const Xx = q[2 * ((e + 2) % 3)], Xy = q[2 * ((e + 2) % 3) + 1];
      let ka = -1, kb = -1, kc = -1;
      for (let k = 0; k < 3; k++) {
        const vk = tri[3 * nbT + k];
        if (vk === ia) ka = k;
        else if (vk === ib) kb = k;
        else kc = k;
      }
      if (ka < 0 || kb < 0 || kc < 0) continue;
      const ic = tri[3 * nbT + kc];
      // The third corner in 3D: how far along the edge, and how far off it.
      const abx = P(ib, 0) - P(ia, 0), aby = P(ib, 1) - P(ia, 1), abz = P(ib, 2) - P(ia, 2);
      const L2 = abx * abx + aby * aby + abz * abz;
      if (!L2) continue;
      const dx = P(ic, 0) - P(ia, 0), dy = P(ic, 1) - P(ia, 1), dz = P(ic, 2) - P(ia, 2);
      const along = (dx * abx + dy * aby + dz * abz) / L2;
      const off = Math.hypot(dx - along * abx, dy - along * aby, dz - along * abz);
      // Flat: on the other side of the edge than this triangle's third corner.
      const ex = Bx - Ax, ey = By - Ay, el = Math.hypot(ex, ey);
      if (!el) continue;
      const side = ex * (Xy - Ay) - ey * (Xx - Ax) > 0 ? -1 : 1;
      const Cx = Ax + along * ex + (side * off * -ey) / el, Cy = Ay + along * ey + (side * off * ex) / el;
      const nq = [0, 0, 0, 0, 0, 0];
      nq[2 * ka] = Ax;
      nq[2 * ka + 1] = Ay;
      nq[2 * kb] = Bx;
      nq[2 * kb + 1] = By;
      nq[2 * kc] = Cx;
      nq[2 * kc + 1] = Cy;
      push(nbT, kc, nq, distToTriangle(Ax, Ay, Bx, By, Cx, Cy));
    }
  };

  const q = new Float64Array(6);
  while (size && outT.length < MAX) {
    const o = pop() * STRIDE;
    const t = pool[o];
    if (doneT[t] === gen) continue;
    for (let k = 0; k < 6; k++) q[k] = pool[o + 2 + k];
    const m = pool[o + 1] % 3, again = pool[o + 1] >= 3;
    // The corner this triangle placed itself: where the vertex already is, if that is close. If it
    // is far (two ways around a corner of the surface meet here), the triangle waits a little: a
    // neighbor that agrees with the vertex may still lay it out, so each side of the seam stays in
    // one piece instead of alternating triangle by triangle.
    if (m >= 0) {
      const vm = tri[3 * t + m];
      if (seenV[vm] === gen) {
        const a = (m + 1) % 3, b = (m + 2) % 3;
        const ex = q[2 * b] - q[2 * a], ey = q[2 * b + 1] - q[2 * a + 1], el = Math.hypot(ex, ey);
        const height = el ? Math.abs(ex * (q[2 * m + 1] - q[2 * a + 1]) - ey * (q[2 * m] - q[2 * a])) / el : 0;
        const off = Math.hypot(vab[2 * vm] - q[2 * m], vab[2 * vm + 1] - q[2 * m + 1]);
        if (off < 0.25 * height) {
          q[2 * m] = vab[2 * vm];
          q[2 * m + 1] = vab[2 * vm + 1];
        } else if (!again) {
          push(t, m + 3, q, popped + off);
          continue;
        }
      }
    }
    const p = patch[t];
    if (first[p + 1] - first[p] === 1) {
      place(t, q);
      continue;
    }
    // A flat face: as one piece, turned and moved so that the edge it was reached over first
    // (corners ia, ib) lands where it is in the triangle laid out above. Only once: what lies
    // outside the artwork that way is not painted.
    if (seenP[p] === gen) continue;
    seenP[p] = gen;
    const ia = m >= 0 ? (m + 1) % 3 : 0, ib = m >= 0 ? (m + 2) % 3 : 1, ix = 3 - ia - ib;
    const A = tri[3 * t + ia], B = tri[3 * t + ib], X = tri[3 * t + ix];
    const e1 = [P(B, 0) - P(A, 0), P(B, 1) - P(A, 1), P(B, 2) - P(A, 2)];
    const L = Math.hypot(...e1);
    const f1x = q[2 * ib] - q[2 * ia], f1y = q[2 * ib + 1] - q[2 * ia + 1], fl = Math.hypot(f1x, f1y);
    const fn = normal(pos, tri, t);
    if (!L || !fl || !fn) {
      place(t, q);
      continue;
    }
    const k = fl / L;  // 1, unless the corners were moved to close a gap
    const d1 = e1.map((x) => x / L), d2 = cross(fn, d1);
    const xa = [P(X, 0) - P(A, 0), P(X, 1) - P(A, 1), P(X, 2) - P(A, 2)];
    const flip = Math.sign(dot(xa, d2)) * Math.sign(f1x * (q[2 * ix + 1] - q[2 * ia + 1]) - f1y * (q[2 * ix] - q[2 * ia])) < 0;
    const gx = (-f1y / fl) * (flip ? -1 : 1), gy = (f1x / fl) * (flip ? -1 : 1);
    const ax = q[2 * ia], ay = q[2 * ia + 1];
    const lay = new Float64Array(6);
    for (let i = first[p]; i < first[p + 1]; i++) {
      const pt = members[i];
      if (doneT[pt] === gen) continue;
      for (let c = 0; c < 3; c++) {
        const vc = tri[3 * pt + c];
        const r = [P(vc, 0) - P(A, 0), P(vc, 1) - P(A, 1), P(vc, 2) - P(A, 2)];
        const s1 = dot(r, d1) * k, s2 = dot(r, d2) * k;
        lay[2 * c] = ax + s1 * (f1x / fl) + s2 * gx;
        lay[2 * c + 1] = ay + s1 * (f1y / fl) + s2 * gy;
      }
      if (under(lay)) place(pt, lay);
    }
  }
  return { tris: Int32Array.from(outT), ab: Float64Array.from(outAB) };
}

// Unit normal of triangle t, or null when it has no area.
function normal(pos, tri, t) {
  const a = 3 * tri[3 * t], b = 3 * tri[3 * t + 1], c = 3 * tri[3 * t + 2];
  const e1 = [pos[b] - pos[a], pos[b + 1] - pos[a + 1], pos[b + 2] - pos[a + 2]];
  const e2 = [pos[c] - pos[a], pos[c + 1] - pos[a + 1], pos[c + 2] - pos[a + 2]];
  const n = cross(e1, e2), l = Math.hypot(...n);
  return l ? n.map((x) => x / l) : null;
}

// Distance from the origin to a triangle in the plane (0 when it covers the origin).
function distToTriangle(ax, ay, bx, by, cx, cy) {
  const s1 = ax * by - ay * bx, s2 = bx * cy - by * cx, s3 = cx * ay - cy * ax;
  if ((s1 >= 0 && s2 >= 0 && s3 >= 0) || (s1 <= 0 && s2 <= 0 && s3 <= 0)) return 0;
  return Math.min(distToSegment(ax, ay, bx, by), distToSegment(bx, by, cx, cy), distToSegment(cx, cy, ax, ay));
}
function distToSegment(ax, ay, bx, by) {
  const ex = bx - ax, ey = by - ay, l2 = ex * ex + ey * ey;
  const t = l2 ? Math.min(1, Math.max(0, -(ax * ex + ay * ey) / l2)) : 0;
  return Math.hypot(ax + t * ex, ay + t * ey);
}

const dot = (p, q) => p[0] * q[0] + p[1] * q[1] + p[2] * q[2];
const cross = (p, q) => [p[1] * q[2] - p[2] * q[1], p[2] * q[0] - p[0] * q[2], p[0] * q[1] - p[1] * q[0]];
const sub = (p, q) => [p[0] - q[0], p[1] - q[1], p[2] - q[2]];
const scale = (p, k) => [p[0] * k, p[1] * k, p[2] * k];
