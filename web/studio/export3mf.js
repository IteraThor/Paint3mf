// 3MF export with per-triangle filament painting.
//
// Each triangle's filament is written the way the slicers store their own multi-material
// painting (TriangleSelector serialization of an unsplit triangle):
//   paint_color="…"                  Bambu Studio, OrcaSlicer
//   slic3rpe:mmu_segmentation="…"    PrusaSlicer
// Filament 1 is the object's own filament and needs no attribute.
//
// Two layouts:
//   "bambu"  a Bambu Studio project: Bambu's file layout plus project settings (printer, process
//            and one filament per color), so the slicer opens it with the right filament count
//            and colors. A plain 3MF is imported as geometry only and keeps the slicer's current
//            filaments, which loses every painted filament beyond those.
//   "plain"  a plain 3MF for PrusaSlicer and other slicers.

import { zipSync, strToU8 } from "../vendor/three/addons/fflate.module.js";

// State n (= filament n) of an unsplit triangle: 2 bits "00" (no split) followed by the state,
// "01"/"10" for 1 and 2, "11" + 4 bits of n-3 for 3..16, written as hex nibbles, last first.
export function paintCode(n) {
  if (n <= 1) return "";
  if (n === 2) return "8";
  return (n - 3).toString(16).toUpperCase() + "C";
}

const num = (x) => {
  const s = (Math.round(x * 1e5) / 1e5).toString();
  return s === "-0" ? "0" : s;
};

const esc = (s) => String(s).replace(/[<>&"]/g, (c) => ({ "<": "&lt;", ">": "&gt;", "&": "&amp;", '"': "&quot;" })[c]);

const concat = (parts) => {
  // Encode piecewise: one huge string can exceed engine limits.
  const encoded = parts.map((p) => strToU8(p));
  const out = new Uint8Array(encoded.reduce((s, a) => s + a.length, 0));
  let o = 0;
  for (const a of encoded) {
    out.set(a, o);
    o += a.length;
  }
  return out;
};

// <vertices>…</triangles> of the mesh, as string chunks. paintAttr(code) gives the attribute text.
function meshParts(mesh, paintAttr, indent) {
  const { pos, tri, fil } = mesh;
  const parts = [`${indent}<mesh>\n${indent} <vertices>\n`];
  const chunk = [];
  const flush = () => {
    parts.push(chunk.join(""));
    chunk.length = 0;
  };
  for (let v = 0; v < pos.length / 3; v++) {
    chunk.push(`${indent}  <vertex x="${num(pos[3 * v])}" y="${num(pos[3 * v + 1])}" z="${num(pos[3 * v + 2])}"/>\n`);
    if (chunk.length >= 20000) flush();
  }
  flush();
  parts.push(`${indent} </vertices>\n${indent} <triangles>\n`);
  for (let t = 0; t < tri.length / 3; t++) {
    const code = paintCode(fil[t]);
    chunk.push(`${indent}  <triangle v1="${tri[3 * t]}" v2="${tri[3 * t + 1]}" v3="${tri[3 * t + 2]}"${code ? paintAttr(code) : ""}/>\n`);
    if (chunk.length >= 20000) flush();
  }
  flush();
  parts.push(`${indent} </triangles>\n${indent}</mesh>\n`);
  return parts;
}

const RELS = `<?xml version="1.0" encoding="UTF-8"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
 <Relationship Target="/3D/3dmodel.model" Id="rel0" Type="http://schemas.microsoft.com/3dmanufacturing/2013/01/3dmodel"/>
</Relationships>`;

const CONTENT_TYPES = `<?xml version="1.0" encoding="UTF-8"?>
<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">
 <Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>
 <Default Extension="model" ContentType="application/vnd.ms-package.3dmanufacturing-3dmodel+xml"/>
 <Default Extension="config" ContentType="text/xml"/>
</Types>`;

// mesh: {pos: Float64Array, tri: Uint32Array, fil: Uint8Array}; filaments: ["#rrggbb", ...]
// bambu: the settings template (bambu-p1s.json), required for layout "bambu".
export function build3mf(mesh, { name = "Painted model", filaments = [], layout = "plain", bambu = null } = {}) {
  return layout === "bambu" ? buildBambu(mesh, name, filaments, bambu) : buildPlain(mesh, name, filaments);
}

function buildPlain(mesh, name, filaments) {
  const parts = [`<?xml version="1.0" encoding="UTF-8"?>
<model unit="millimeter" xml:lang="en-US" xmlns="http://schemas.microsoft.com/3dmanufacturing/core/2015/02" xmlns:slic3rpe="http://schemas.slic3r.org/3mf/2017/06">
 <metadata name="Title">${esc(name)}</metadata>
 <metadata name="Application">Vectorizer</metadata>
 <metadata name="Description">${esc("Filaments: " + filaments.map((h, i) => `${i + 1}=${h}`).join(", "))}</metadata>
 <resources>
  <object id="1" name="${esc(name)}" type="model">
`];
  parts.push(...meshParts(mesh, (c) => ` paint_color="${c}" slic3rpe:mmu_segmentation="${c}"`, "   "));
  parts.push(`  </object>
 </resources>
 <build>
  <item objectid="1"/>
 </build>
</model>
`);
  return zipSync(
    {
      "[Content_Types].xml": strToU8(CONTENT_TYPES),
      "_rels/.rels": strToU8(RELS),
      "3D/3dmodel.model": concat(parts),
    },
    { level: 6 },
  );
}

// Project settings for n filaments with the given colors: every per-filament setting of the
// template (written for one filament) repeated n times, the way Bambu Studio writes them.
export function bambuSettings(tpl, colors) {
  const n = colors.length;
  const s = structuredClone(tpl.settings);
  for (const k of tpl.perFilament) {
    if (Array.isArray(s[k])) s[k] = Array.from({ length: n }, () => s[k]).flat();
  }
  s.filament_colour = colors.map((c) => c.toUpperCase());
  s.filament_self_index = Array.from({ length: n * tpl.variants }, (_, i) => String(Math.floor(i / tpl.variants) + 1));
  // [process, filament 1..n, printer]
  for (const k of ["different_settings_to_system", "inherits_group"]) {
    const v = s[k];
    s[k] = [v[0], ...Array(n).fill(""), v[v.length - 1]];
  }
  s.flush_volumes_matrix = Array.from({ length: n * n }, (_, i) => (i % (n + 1) === 0 ? "0" : "280"));
  s.flush_volumes_vector = Array(2 * n).fill("140");
  return s;
}

const rectOf = (list) => {
  const pts = list.map((p) => p.split("x").map(Number));
  const xs = pts.map((p) => p[0]), ys = pts.map((p) => p[1]);
  return [Math.min(...xs), Math.min(...ys), Math.max(...xs), Math.max(...ys)];
};
const overlaps = (a, b) => a[0] < b[2] && b[0] < a[2] && a[1] < b[3] && b[1] < a[3];

// Position of the prime tower (wipe_tower_x/y = its front-left corner) for n filaments, or null to
// keep the template's. Bambu grows the tower with the filament count and the print height (rib
// walls, brim): measured 44 × 70 mm for 4 filaments on a 210 mm part, from (x - 2.5, y - 5). The
// template's back-left default then runs off the bed, and Bambu refuses to slice
// (CLI_GCODE_PATH_OUTSIDE). Keep the default when it fits, else take the nearest free spot.
export function primeTowerPosition(settings, objectRect, n) {
  if (n < 2 || settings.enable_prime_tower === "0") return null;
  const bed = rectOf(settings.printable_area || ["0x0", "256x256"]);
  const excluded = settings.bed_exclude_area?.length ? [rectOf(settings.bed_exclude_area)] : [];
  const w = Number(settings.prime_tower_width) || 35;
  const footprint = (x, y) => [x - 5, y - 8, x + w + 10, y + 20 + 14 * n];
  const keepOut = [objectRect[0] - 10, objectRect[1] - 10, objectRect[2] + 10, objectRect[3] + 10];
  const fits = (x, y) => {
    const f = footprint(x, y);
    return f[0] >= bed[0] + 2 && f[1] >= bed[1] + 2 && f[2] <= bed[2] - 2 && f[3] <= bed[3] - 2 &&
      !overlaps(f, keepOut) && !excluded.some((e) => overlaps(f, e));
  };
  const x0 = Number(settings.wipe_tower_x?.[0] ?? 15), y0 = Number(settings.wipe_tower_y?.[0] ?? 220);
  if (fits(x0, y0)) return null;
  let best = null, bestD = Infinity;
  for (let x = bed[0]; x <= bed[2]; x += 5)
    for (let y = bed[1]; y <= bed[3]; y += 5) {
      const d = Math.hypot(x - x0, y - y0);
      if (d < bestD && fits(x, y)) (best = [x, y]), (bestD = d);
    }
  return best;
}

function buildBambu(mesh, name, filaments, tpl) {
  if (!tpl) throw new Error("Bambu settings template missing.");
  const settings = bambuSettings(tpl, filaments.length ? filaments : ["#FFFFFF"]);
  const version = settings.version || "02.08.02.60";
  const date = new Date().toISOString().slice(0, 10);

  // Middle of the bed (printable_area: ["0x0", "256x0", "256x256", "0x256"]).
  const pts = (settings.printable_area || ["0x0", "256x256"]).map((p) => p.split("x").map(Number));
  const cx = (Math.min(...pts.map((p) => p[0])) + Math.max(...pts.map((p) => p[0]))) / 2;
  const cy = (Math.min(...pts.map((p) => p[1])) + Math.max(...pts.map((p) => p[1]))) / 2;

  // The mesh is centered in x/y with its lowest point at z = 0; the build item moves it onto the bed.
  const { pos } = mesh;
  let zmin = Infinity;
  const lo = [Infinity, Infinity], hi = [-Infinity, -Infinity];
  for (let i = 0; i < pos.length; i += 3) {
    if (pos[i + 2] < zmin) zmin = pos[i + 2];
    for (let k = 0; k < 2; k++) {
      if (pos[i + k] < lo[k]) lo[k] = pos[i + k];
      if (pos[i + k] > hi[k]) hi[k] = pos[i + k];
    }
  }
  if (!isFinite(zmin)) zmin = 0;

  const tower = isFinite(lo[0]) && primeTowerPosition(settings, [cx + lo[0], cy + lo[1], cx + hi[0], cy + hi[1]], filaments.length);
  if (tower) {
    settings.wipe_tower_x = [num(tower[0])];
    settings.wipe_tower_y = [num(tower[1])];
  }

  const NS = `xmlns="http://schemas.microsoft.com/3dmanufacturing/core/2015/02" xmlns:BambuStudio="http://schemas.bambulab.com/package/2021" xmlns:p="http://schemas.microsoft.com/3dmanufacturing/production/2015/06" requiredextensions="p"`;

  const objectModel = [`<?xml version="1.0" encoding="UTF-8"?>
<model unit="millimeter" xml:lang="en-US" ${NS}>
 <metadata name="BambuStudio:3mfVersion">1</metadata>
 <resources>
  <object id="1" p:UUID="00010000-81cb-4c03-9d28-80fed5dfa1dc" type="model">
`];
  objectModel.push(...meshParts(mesh, (c) => ` paint_color="${c}"`, "   "));
  objectModel.push(`  </object>
 </resources>
 <build/>
</model>
`);

  const mainModel = `<?xml version="1.0" encoding="UTF-8"?>
<model unit="millimeter" xml:lang="en-US" ${NS}>
 <metadata name="Application">BambuStudio-${esc(version)}</metadata>
 <metadata name="BambuStudio:3mfVersion">1</metadata>
 <metadata name="CreationDate">${date}</metadata>
 <metadata name="ModificationDate">${date}</metadata>
 <metadata name="Title">${esc(name)}</metadata>
 <metadata name="Description">${esc("Painted with Vectorizer. Filaments: " + filaments.map((h, i) => `${i + 1}=${h}`).join(", "))}</metadata>
 <resources>
  <object id="2" p:UUID="00000001-61cb-4c03-9d28-80fed5dfa1dc" type="model">
   <components>
    <component p:path="/3D/Objects/object_1.model" objectid="1" p:UUID="00010000-b206-40ff-9872-83e8017abed1" transform="1 0 0 0 1 0 0 0 1 0 0 0"/>
   </components>
  </object>
 </resources>
 <build p:UUID="2c7c17d8-22b5-4d84-8835-1976022ea369">
  <item objectid="2" p:UUID="00000002-b1ec-4553-aec9-835e5b724bb4" transform="1 0 0 0 1 0 0 0 1 ${num(cx)} ${num(cy)} ${num(-zmin)}" printable="1"/>
 </build>
</model>
`;

  const modelRels = `<?xml version="1.0" encoding="UTF-8"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
 <Relationship Target="/3D/Objects/object_1.model" Id="rel-1" Type="http://schemas.microsoft.com/3dmanufacturing/2013/01/3dmodel"/>
</Relationships>`;

  const faces = mesh.tri.length / 3;
  const modelSettings = `<?xml version="1.0" encoding="UTF-8"?>
<config>
  <object id="2">
    <metadata key="name" value="${esc(name)}"/>
    <metadata key="extruder" value="1"/>
    <metadata face_count="${faces}"/>
    <part id="1" subtype="normal_part">
      <metadata key="name" value="${esc(name)}"/>
      <metadata key="matrix" value="1 0 0 0 0 1 0 0 0 0 1 0 0 0 0 1"/>
      <mesh_stat face_count="${faces}" edges_fixed="0" degenerate_facets="0" facets_removed="0" facets_reversed="0" backwards_edges="0"/>
    </part>
  </object>
  <plate>
    <metadata key="plater_id" value="1"/>
    <metadata key="plater_name" value=""/>
    <metadata key="locked" value="false"/>
    <model_instance>
      <metadata key="object_id" value="2"/>
      <metadata key="instance_id" value="0"/>
      <metadata key="identify_id" value="1"/>
    </model_instance>
  </plate>
  <assemble>
  </assemble>
</config>
`;

  return zipSync(
    {
      "[Content_Types].xml": strToU8(CONTENT_TYPES),
      "_rels/.rels": strToU8(RELS),
      "3D/3dmodel.model": strToU8(mainModel),
      "3D/_rels/3dmodel.model.rels": strToU8(modelRels),
      "3D/Objects/object_1.model": concat(objectModel),
      "Metadata/model_settings.config": strToU8(modelSettings),
      "Metadata/project_settings.config": strToU8(JSON.stringify(settings, null, 4)),
    },
    { level: 6 },
  );
}
