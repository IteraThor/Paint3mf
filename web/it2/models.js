// The IteraThor IT2 parts that come with the page, and the areas textures go on.
//
// Coordinates are those of Paint 3D once the model is open: centered in X / Y, bottom at Z = 0.
// An area of kind "ring" is a flat ring-shaped face facing up (+Z) at height z, centered on the
// model, from radius rIn to rOut (mm); depth: how far above / below z still gets painted.

export const IT2_MODELS = [
  {
    id: "diy-ring",
    name: "DIY Ring",
    file: "it2/models/00_DIY_Ring.stl",
    areas: [{ id: "front", name: "Front face", kind: "ring", z: 27.453, rIn: 350.6, rOut: 364.1, depth: 2 }],
  },
];
