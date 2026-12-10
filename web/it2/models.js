// The IteraThor IT2 parts that come with the page, and the areas textures go on.
//
// Coordinates are those of Paint 3D once the model is open: centered in X / Y, bottom at Z = 0.
// An area of kind "ring" is a flat ring-shaped face facing up (+Z) at height z, centered on the
// model, from radius rIn to rOut (mm); depth: how far above / below z still gets painted; angle:
// the rotation a texture starts at (degrees, counterclockwise seen from above).
//
// Ring textures have 20 at their top and the dartboard numbers clockwise from there, 18° apart.

export const IT2_MODELS = [
  {
    id: "diy-ring",
    name: "DIY Ring",
    file: "it2/models/00_DIY_Ring.stl",
    // Turned 40° counterclockwise from how the STL comes, so a camera arm points exactly at
    // 9 o'clock (-X). Everything below is measured after that turn.
    turn: -40,
    // The ring has 9 joint cutouts, 40° apart, at 10° + k · 40° clockwise from +Y (the same
    // before and after the 40° turn). Turned 20°, the 11 sits centered on the one at 250° (and
    // 20 points 20° left of +Y).
    areas: [{ id: "front", name: "Front face", kind: "ring", z: 27.453, rIn: 350.6, rOut: 364.1, depth: 2, angle: 20 }],
    // The 3 camera arms, only drawn to show where they go: 40 × 80 mm on the floor, out from the
    // mounting holes in the outer wall (r 366) at 30°, 150° and 270° (9 o'clock) clockwise from +Y.
    cameraArms: { r: 366, angles: [30, 150, 270], w: 40, d: 80 },
  },
];
