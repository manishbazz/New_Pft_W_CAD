/**
 * Procedural 3D scenes for the code/CFD project cards.
 *
 *   bun run make-cfd-models               -> models-src/<project-id>/<name>.glb
 *   bun run protect-models --quantize     -> public/projects/<project-id>/<name>.glb.enc
 *
 * (protect-models encrypts everything in models-src/, so keep your CAD
 * originals there too when you re-run it.)
 *
 * No CAD involved: every scene is built from the physics it illustrates,
 * so the pictures are honest sketches of the cases, not decoration.
 *
 *  - openfoam-solvers: Rayleigh-Benard convection in a box, the kind of case
 *    buoyantBoussinesqPimpleFoam / buoyantIcoHeatFoam solve. blockMesh grid
 *    graded towards the hot and cold walls, temperature on the back wall,
 *    and helical streamtubes through two counter-rotating rolls
 *    (psi = sin(pi x) sin(pi y)), coloured by temperature.
 *  - airfoil-shape-optimization: diamond airfoil at Mach 2. The slice is
 *    coloured by pressure from exact oblique-shock (theta-beta-M) and
 *    Prandtl-Meyer relations, with a structured mesh clustered at the body
 *    and the RL agent's earlier candidate shapes as ghost outlines.
 *  - heat-sink-optimisation: the optimised sink (10.56 mm fin gap), fins
 *    coloured by the 1-D fin equation T(x) = cosh(m(L-x))/cosh(mL), and
 *    air streamtubes between the fins warming along the channel.
 */
import { mkdirSync } from "node:fs";
import { Document, NodeIO, Primitive, type Material, type Node } from "@gltf-transform/core";
import { KHRMaterialsUnlit } from "@gltf-transform/extensions";

type V3 = [number, number, number];
type RGB = [number, number, number];

// ---------- colour ----------
/** glTF vertex colours and factors are linear; our palettes are sRGB. */
const lin = (c: number) => (c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4);
const toLin = (c: RGB): RGB => [lin(c[0]), lin(c[1]), lin(c[2])];
const hex = (h: string): RGB => [1, 3, 5].map((i) => parseInt(h.slice(i, i + 2), 16) / 255) as RGB;
function ramp(stops: string[], t: number): RGB {
  const s = stops.map(hex);
  const x = Math.min(1, Math.max(0, t)) * (s.length - 1);
  const i = Math.min(s.length - 2, Math.floor(x));
  const f = x - i;
  return toLin([0, 1, 2].map((k) => s[i][k] + (s[i + 1][k] - s[i][k]) * f) as RGB);
}
/** Diverging blue-white-red (temperature / pressure). */
const coolwarm = (t: number) => ramp(["#3b4cc0", "#7b9ff9", "#c0d4f5", "#f2cbb7", "#ee8468", "#b40426"], t);
/** Sequential dark-to-hot (metal temperature). */
const hot = (t: number) => ramp(["#2b1d4a", "#7a2a6b", "#c8433e", "#f08a3c", "#fbd36b"], t);
/** Blue-to-red without the pale middle, for thin streamtubes that must read. */
const airRamp = (t: number) => ramp(["#2f5fd0", "#5a63c4", "#9a5aa8", "#d24f4f", "#f07a3a"], t);
const SLATE = toLin(hex("#8fa3b0"));
const METAL = toLin(hex("#9aa7b1"));

// ---------- geometry builder ----------
class Geo {
  pos: number[] = [];
  nrm: number[] = [];
  col: number[] = [];
  idx: number[] = [];
  vert(p: V3, n: V3, c: RGB) {
    this.pos.push(...p);
    this.nrm.push(...n);
    this.col.push(...c);
    return this.pos.length / 3 - 1;
  }
  tri(a: number, b: number, c: number) {
    this.idx.push(a, b, c);
  }
  /** Tube along a polyline with per-point colours (parallel-transport frames). */
  tube(pts: V3[], r: number, cols: RGB[], sides = 8) {
    const n = pts.length;
    if (n < 2) return;
    const sub = (a: V3, b: V3): V3 => [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
    const norm = (a: V3): V3 => {
      const l = Math.hypot(...a) || 1;
      return [a[0] / l, a[1] / l, a[2] / l];
    };
    const cross = (a: V3, b: V3): V3 => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
    const dot = (a: V3, b: V3) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
    const tan = pts.map((_, i) => norm(sub(pts[Math.min(n - 1, i + 1)], pts[Math.max(0, i - 1)])));
    let ref: V3 = Math.abs(tan[0][1]) < 0.9 ? [0, 1, 0] : [1, 0, 0];
    let u = norm(cross(tan[0], ref));
    const base = this.pos.length / 3;
    for (let i = 0; i < n; i++) {
      // transport u to stay perpendicular to the tangent
      const t = tan[i];
      u = norm(sub(u, t.map((x) => x * dot(u, t)) as V3));
      const v = cross(t, u);
      for (let k = 0; k < sides; k++) {
        const a = (2 * Math.PI * k) / sides;
        const d: V3 = [u[0] * Math.cos(a) + v[0] * Math.sin(a), u[1] * Math.cos(a) + v[1] * Math.sin(a), u[2] * Math.cos(a) + v[2] * Math.sin(a)];
        this.vert([pts[i][0] + r * d[0], pts[i][1] + r * d[1], pts[i][2] + r * d[2]], d, cols[i]);
      }
      ref = u;
    }
    for (let i = 0; i < n - 1; i++)
      for (let k = 0; k < sides; k++) {
        const a = base + i * sides + k;
        const b = base + i * sides + ((k + 1) % sides);
        this.tri(a, a + sides, b);
        this.tri(b, a + sides, b + sides);
      }
  }
  /** Axis-aligned box, flat-shaded, one colour per vertex from a function. */
  box(min: V3, max: V3, colour: (p: V3) => RGB) {
    const faces: [V3, V3[]][] = [
      [[1, 0, 0], [[max[0], min[1], min[2]], [max[0], max[1], min[2]], [max[0], max[1], max[2]], [max[0], min[1], max[2]]]],
      [[-1, 0, 0], [[min[0], min[1], max[2]], [min[0], max[1], max[2]], [min[0], max[1], min[2]], [min[0], min[1], min[2]]]],
      [[0, 1, 0], [[min[0], max[1], min[2]], [min[0], max[1], max[2]], [max[0], max[1], max[2]], [max[0], max[1], min[2]]]],
      [[0, -1, 0], [[min[0], min[1], max[2]], [min[0], min[1], min[2]], [max[0], min[1], min[2]], [max[0], min[1], max[2]]]],
      [[0, 0, 1], [[min[0], min[1], max[2]], [max[0], min[1], max[2]], [max[0], max[1], max[2]], [min[0], max[1], max[2]]]],
      [[0, 0, -1], [[max[0], min[1], min[2]], [min[0], min[1], min[2]], [min[0], max[1], min[2]], [max[0], max[1], min[2]]]],
    ];
    for (const [n, q] of faces) {
      const i = q.map((p) => this.vert(p, n, colour(p)));
      this.tri(i[0], i[1], i[2]);
      this.tri(i[0], i[2], i[3]);
    }
  }
  /** Subdivided rectangle on a plane given by origin + two edge vectors. */
  grid(o: V3, eu: V3, ev: V3, nu: number, nv: number, colour: (s: number, t: number) => RGB, n: V3) {
    const base = this.pos.length / 3;
    for (let j = 0; j <= nv; j++)
      for (let i = 0; i <= nu; i++) {
        const s = i / nu;
        const t = j / nv;
        this.vert([o[0] + eu[0] * s + ev[0] * t, o[1] + eu[1] * s + ev[1] * t, o[2] + eu[2] * s + ev[2] * t], n, colour(s, t));
      }
    for (let j = 0; j < nv; j++)
      for (let i = 0; i < nu; i++) {
        const a = base + j * (nu + 1) + i;
        this.tri(a, a + 1, a + nu + 2);
        this.tri(a, a + nu + 2, a + nu + 1);
      }
  }
}

/** Line-segment set (GL_LINES). */
class Lines {
  pos: number[] = [];
  seg(a: V3, b: V3) {
    this.pos.push(...a, ...b);
  }
  poly(pts: V3[], closed = false) {
    for (let i = 0; i < pts.length - 1; i++) this.seg(pts[i], pts[i + 1]);
    if (closed) this.seg(pts[pts.length - 1], pts[0]);
  }
}

// ---------- glTF assembly ----------
class Scene {
  doc = new Document();
  buf = this.doc.createBuffer();
  unlit = this.doc.createExtension(KHRMaterialsUnlit);
  root: Node = this.doc.createNode("root");
  constructor() {
    this.doc.createScene().addChild(this.root);
  }
  material(o: { color?: RGB; alpha?: number; unlit?: boolean; metal?: number; rough?: number; doubleSided?: boolean }): Material {
    const m = this.doc
      .createMaterial()
      .setBaseColorFactor([...(o.color ?? [1, 1, 1]), o.alpha ?? 1] as [number, number, number, number])
      .setMetallicFactor(o.metal ?? 0)
      .setRoughnessFactor(o.rough ?? 0.6)
      .setDoubleSided(o.doubleSided ?? false);
    if ((o.alpha ?? 1) < 1) m.setAlphaMode("BLEND");
    if (o.unlit) m.setExtension("KHR_materials_unlit", this.unlit.createUnlit());
    return m;
  }
  addGeo(g: Geo, mat: Material, withColor = true) {
    if (!g.idx.length) return;
    const isUnlit = !!mat.getExtension("KHR_materials_unlit");
    const acc = (type: "VEC3" | "SCALAR", arr: Float32Array<ArrayBuffer> | Uint32Array<ArrayBuffer>) =>
      this.doc.createAccessor().setType(type).setArray(arr).setBuffer(this.buf);
    const p = this.doc
      .createPrimitive()
      .setAttribute("POSITION", acc("VEC3", new Float32Array(g.pos)))
      .setIndices(acc("SCALAR", new Uint32Array(g.idx)))
      .setMaterial(mat);
    // unlit surfaces don't use normals: skip them (smaller download)
    if (!isUnlit) p.setAttribute("NORMAL", acc("VEC3", new Float32Array(g.nrm)));
    if (withColor) p.setAttribute("COLOR_0", acc("VEC3", new Float32Array(g.col)));
    this.root.addChild(this.doc.createNode().setMesh(this.doc.createMesh().addPrimitive(p)));
  }
  addLines(l: Lines, mat: Material) {
    if (!l.pos.length) return;
    const a = this.doc.createAccessor().setType("VEC3").setArray(new Float32Array(l.pos)).setBuffer(this.buf);
    const p = this.doc.createPrimitive().setMode(Primitive.Mode.LINES).setAttribute("POSITION", a).setMaterial(mat);
    this.root.addChild(this.doc.createNode().setMesh(this.doc.createMesh().addPrimitive(p)));
  }
  async write(path: string) {
    mkdirSync(path.slice(0, path.lastIndexOf("/")), { recursive: true });
    await new NodeIO().registerExtensions([KHRMaterialsUnlit]).write(path, this.doc);
    console.log("wrote", path);
  }
}

const boxEdges = (l: Lines, a: V3, b: V3) => {
  const c = (x: number, y: number, z: number): V3 => [x ? b[0] : a[0], y ? b[1] : a[1], z ? b[2] : a[2]];
  for (const [p, q] of [
    [c(0, 0, 0), c(1, 0, 0)], [c(0, 1, 0), c(1, 1, 0)], [c(0, 0, 1), c(1, 0, 1)], [c(0, 1, 1), c(1, 1, 1)],
    [c(0, 0, 0), c(0, 1, 0)], [c(1, 0, 0), c(1, 1, 0)], [c(0, 0, 1), c(0, 1, 1)], [c(1, 0, 1), c(1, 1, 1)],
    [c(0, 0, 0), c(0, 0, 1)], [c(1, 0, 0), c(1, 0, 1)], [c(0, 1, 0), c(0, 1, 1)], [c(1, 1, 0), c(1, 1, 1)],
  ] as [V3, V3][])
    l.seg(p, q);
};

// =====================================================================
// 1. OpenFOAM: Rayleigh-Benard rolls in a heated box
// =====================================================================
async function openfoam() {
  const s = new Scene();
  // Domain x in [0, 2] (two rolls), y in [0, 1] (up), z in [-0.6, 0.6] (depth).
  const LX = 2, LY = 1, Z0 = -0.6, Z1 = 0.6;
  const psi = (x: number, y: number) => Math.sin(Math.PI * x) * Math.sin(Math.PI * y);
  // Conduction profile + roll perturbation; hot where the fluid rises.
  const T = (x: number, y: number) => 1 - y - 0.38 * Math.cos(Math.PI * x) * Math.sin(Math.PI * y);
  const tCol = (t: number) => coolwarm((t + 0.25) / 1.5);

  // Back wall: temperature field, slightly transparent.
  const wall = new Geo();
  wall.grid([0, 0, Z0], [LX, 0, 0], [0, LY, 0], 120, 60, (a, b) => tCol(T(a * LX, b * LY)), [0, 0, 1]);
  s.addGeo(wall, s.material({ unlit: true, alpha: 0.85, doubleSided: true }));

  // Hot floor and cold lid (lid see-through so the rolls show).
  const floor = new Geo();
  floor.box([0, -0.04, Z0], [LX, 0, Z1], () => coolwarm(0.97));
  s.addGeo(floor, s.material({ rough: 0.45, metal: 0.2 }));
  const lid = new Geo();
  lid.box([0, LY, Z0], [LX, LY + 0.02, Z1], () => coolwarm(0.05));
  s.addGeo(lid, s.material({ alpha: 0.28, rough: 0.2 }));

  // blockMesh grid on the back wall: uniform in x, graded to both walls in y.
  const grid = new Lines();
  const NXg = 32, NYg = 18;
  const yg = (j: number) => 0.5 - 0.5 * Math.cos((Math.PI * j) / NYg); // clustered at y = 0 and 1
  const zw = Z0 + 0.002;
  for (let i = 0; i <= NXg; i++) grid.seg([(i / NXg) * LX, 0, zw], [(i / NXg) * LX, LY, zw]);
  for (let j = 0; j <= NYg; j++) grid.seg([0, yg(j), zw], [LX, yg(j), zw]);
  // same grading drawn faintly on the floor (z direction) to read as 3-D hexes
  for (let k = 0; k <= 12; k++) grid.seg([0, 0.001, Z0 + (k / 12) * (Z1 - Z0)], [LX, 0.001, Z0 + (k / 12) * (Z1 - Z0)]);
  s.addLines(grid, s.material({ color: toLin([0.05, 0.06, 0.08]), alpha: 0.45, unlit: true }));

  // Domain edges.
  const edges = new Lines();
  boxEdges(edges, [0, 0, Z0], [LX, LY, Z1]);
  s.addLines(edges, s.material({ color: SLATE, unlit: true }));

  // Helical streamtubes: follow a psi contour in (x, y) while drifting in z.
  const tubes = new Geo();
  for (const roll of [0, 1]) {
    const cx = roll + 0.5;
    for (const [level, z0, turns] of [
      [0.25, -0.5, 3],
      [0.55, -0.3, 2.5],
      [0.82, -0.45, 3.5],
    ] as [number, number, number][]) {
      // psi contour around the roll centre, by bisection along rays
      const pts: V3[] = [];
      const cols: RGB[] = [];
      const steps = Math.round(90 * turns);
      for (let k = 0; k <= steps; k++) {
        const th = (2 * Math.PI * k * (roll ? -1 : 1)) / 90; // counter-rotating
        let lo = 0, hi = 0.5; // |psi| falls from 1 at the centre to 0 at r = 0.5
        const f = (r: number) => Math.abs(psi(cx + r * Math.cos(th), 0.5 + r * Math.sin(th))) - level;
        for (let it = 0; it < 30; it++) {
          const mid = (lo + hi) / 2;
          if (f(mid) > 0) lo = mid;
          else hi = mid;
        }
        const r = (lo + hi) / 2;
        const x = cx + r * Math.cos(th);
        const y = 0.5 + r * Math.sin(th);
        const z = z0 + (k / steps) * 0.95;
        pts.push([x, y, z]);
        cols.push(airRamp(0.5 + (T(x, y) - 0.5) * 1.6));
      }
      tubes.tube(pts, 0.013, cols);
    }
  }
  s.addGeo(tubes, s.material({ rough: 0.35 }));
  await s.write("models-src/openfoam-solvers/rayleigh-benard.glb");
}

// =====================================================================
// 2. Diamond airfoil at Mach 2, RL shape optimisation
// =====================================================================
const G = 1.4;
function betaFromTheta(M: number, th: number) {
  // Weak-shock root of the theta-beta-M relation. f > 0 at the Mach angle
  // and falls with beta, so bracket the first sign change, then bisect.
  const f = (b: number) =>
    2 / Math.tan(b) * ((M * M * Math.sin(b) ** 2 - 1) / (M * M * (G + Math.cos(2 * b)) + 2)) - Math.tan(th);
  let lo = Math.asin(1 / M) + 1e-9, hi = lo;
  while (hi < Math.PI / 2 && f(hi) < 0) { lo = hi; hi += 0.001; }
  for (let i = 0; i < 60; i++) {
    const m = (lo + hi) / 2;
    if (f(m) < 0) lo = m; else hi = m;
  }
  return (lo + hi) / 2;
}
const nu = (M: number) =>
  Math.sqrt((G + 1) / (G - 1)) * Math.atan(Math.sqrt(((G - 1) / (G + 1)) * (M * M - 1))) - Math.atan(Math.sqrt(M * M - 1));
function Mfromnu(v: number) {
  let lo = 1, hi = 10;
  for (let i = 0; i < 60; i++) {
    const m = (lo + hi) / 2;
    if (nu(m) < v) lo = m; else hi = m;
  }
  return (lo + hi) / 2;
}
const p0ratio = (M: number) => (1 + ((G - 1) / 2) * M * M) ** (G / (G - 1)); // p0/p

async function airfoil() {
  const s = new Scene();
  const M1 = 2.0;
  const tc = 0.1; // thickness-to-chord of the final design
  const half = Math.atan(tc); // half-angle of the diamond (max thickness at mid-chord)

  // Upper surface, by symmetry the lower one mirrors it.
  const b1 = betaFromTheta(M1, half);
  const Mn1 = M1 * Math.sin(b1);
  const p2p1 = 1 + ((2 * G) / (G + 1)) * (Mn1 * Mn1 - 1);
  const Mn2 = Math.sqrt((1 + ((G - 1) / 2) * Mn1 * Mn1) / (G * Mn1 * Mn1 - (G - 1) / 2));
  const M2 = Mn2 / Math.sin(b1 - half);
  const M3 = Mfromnu(nu(M2) + 2 * half); // expansion through 2 x half-angle at the shoulder
  const p3p1 = p2p1 * (p0ratio(M2) / p0ratio(M3));
  const mu2 = Math.asin(1 / M2), mu3 = Math.asin(1 / M3);
  // Trailing-edge shock turns the flow back to axial.
  const bT = betaFromTheta(M3, half);
  const p4p3 = 1 + ((2 * G) / (G + 1)) * ((M3 * Math.sin(bT)) ** 2 - 1);
  const p4p1 = p3p1 * p4p3;
  console.log(`  M1 ${M1}  beta ${(b1 * 180 / Math.PI).toFixed(1)} deg  M2 ${M2.toFixed(3)} p2/p1 ${p2p1.toFixed(3)}  M3 ${M3.toFixed(3)} p3/p1 ${p3p1.toFixed(3)}  p4/p1 ${p4p1.toFixed(3)}`);

  // Region pressure at a point (x, |y|), chord [0, 1], shoulder at (0.5, tc/2).
  const pAt = (x: number, yy: number) => {
    const y = Math.abs(yy);
    if (x < 0 || y > x * Math.tan(b1)) {
      // upstream of the leading-edge shock (or above it)
      return 1;
    }
    const sx = 0.5, sy = tc / 2;
    if (x < sx) return p2p1;
    if (x > 1 && y < (x - 1) * Math.tan(bT)) return p4p1;
    // expansion fan centred at the shoulder: first ray at mu2 from the
    // pre-fan flow direction (+half), last at mu3 from the post-fan one
    const ang = Math.atan2(y - sy, x - sx);
    const a1 = half + mu2, a2 = -half + mu3;
    if (ang >= a1) return p2p1;
    if (ang <= a2) return p3p1;
    const f = (a1 - ang) / (a1 - a2);
    const Mf = Mfromnu(nu(M2) + f * 2 * half);
    return p2p1 * (p0ratio(M2) / p0ratio(Mf));
  };
  const pmin = p3p1, pmax = p2p1;
  const pCol = (p: number) => coolwarm(0.08 + (0.84 * (p - pmin)) / (pmax - pmin));

  // Slice plane at z = 0, coloured by pressure (freestream p/p1 = 1 sits mid-scale).
  const X0 = -0.6, X1 = 1.9, Y0 = -0.75, Y1 = 0.75;
  const slice = new Geo();
  slice.grid([X0, Y0, 0], [X1 - X0, 0, 0], [0, Y1 - Y0, 0], 200, 120, (a, b) => {
    const x = X0 + a * (X1 - X0);
    const y = Y0 + b * (Y1 - Y0);
    const yb = x >= 0 && x <= 1 ? (x < 0.5 ? x * tc : (1 - x) * tc) : 0;
    if (Math.abs(y) < yb) return SLATE;
    return pCol(pAt(x, y));
  }, [0, 0, 1]);
  s.addGeo(slice, s.material({ unlit: true, doubleSided: true, alpha: 0.92 }));

  // Structured mesh lines on the slice: x-lines clustered at LE/TE, y-lines at the wall.
  const mesh = new Lines();
  const zl = 0.003;
  const cluster = (t: number) => Math.sign(t) * (Math.exp(2.2 * Math.abs(t)) - 1) / (Math.exp(2.2) - 1);
  for (let j = -14; j <= 14; j++) {
    const y = cluster(j / 14) * Y1;
    mesh.seg([X0, y, zl], [X1, y, zl]);
  }
  const xs = [-0.6, -0.4, -0.25, -0.14, -0.06, 0, 0.04, 0.1, 0.2, 0.3, 0.4, 0.46, 0.5, 0.54, 0.6, 0.7, 0.8, 0.9, 0.96, 1, 1.06, 1.16, 1.3, 1.5, 1.7, 1.9];
  for (const x of xs) mesh.seg([x, Y0, zl], [x, Y1, zl]);
  s.addLines(mesh, s.material({ color: toLin([0.04, 0.05, 0.07]), alpha: 0.35, unlit: true }));

  // Shock and expansion-fan rays drawn as thin lines on both sides.
  const waves = new Lines();
  for (const sg of [1, -1]) {
    const L = 1.1;
    waves.seg([0, 0, 0.006], [L * Math.cos(b1), sg * L * Math.sin(b1), 0.006]);
    for (let k = 0; k <= 4; k++) {
      const a = half + mu2 + (k / 4) * (-half + mu3 - (half + mu2));
      waves.seg([0.5, sg * tc / 2, 0.006], [0.5 + 0.9 * Math.cos(a), sg * (tc / 2 + 0.9 * Math.sin(a)), 0.006]);
    }
    waves.seg([1, 0, 0.006], [1 + 0.9 * Math.cos(bT), sg * 0.9 * Math.sin(bT), 0.006]);
  }
  s.addLines(waves, s.material({ color: toLin([0.95, 0.96, 0.98]), alpha: 0.8, unlit: true }));

  // The final airfoil: extruded diamond (wing section through the slice).
  const wing = new Geo();
  const span = 0.7;
  const dia = (t: number, xm = 0.5): [number, number][] => [[0, 0], [xm, t / 2], [1, 0], [xm, -t / 2]];
  const prism = (g: Geo, poly: [number, number][], zA: number, zB: number, c: RGB) => {
    const n = poly.length;
    for (let i = 0; i < n; i++) {
      const [x0, y0] = poly[i];
      const [x1, y1] = poly[(i + 1) % n];
      // polygon is clockwise, so the outward normal is the left-hand one
      const nx = -(y1 - y0), ny = x1 - x0;
      const l = Math.hypot(nx, ny);
      const nn: V3 = [nx / l, ny / l, 0];
      const a = g.vert([x0, y0, zA], nn, c), b = g.vert([x1, y1, zA], nn, c);
      const cc = g.vert([x1, y1, zB], nn, c), d = g.vert([x0, y0, zB], nn, c);
      g.tri(a, cc, b);
      g.tri(a, d, cc);
    }
    for (const [z, nz] of [[zA, -1], [zB, 1]] as [number, number][]) {
      const ids = poly.map(([x, y]) => g.vert([x, y, z], [0, 0, nz], c));
      if (nz > 0) { g.tri(ids[0], ids[2], ids[1]); g.tri(ids[0], ids[3], ids[2]); }
      else { g.tri(ids[0], ids[1], ids[2]); g.tri(ids[0], ids[2], ids[3]); }
    }
  };
  prism(wing, dia(tc), -span / 2, span / 2, METAL);
  s.addGeo(wing, s.material({ metal: 0.1, rough: 0.45 }));

  // Earlier candidates from the optimisation: outlines stacked behind the slice.
  const ghosts = new Geo();
  const cands: [number, number][] = [[0.22, 0.3], [0.17, 0.62], [0.14, 0.42], [0.12, 0.55]]; // (t/c, max-thickness x)
  cands.forEach(([t, xm], i) => {
    const z = span / 2 + 0.1 + 0.1 * (cands.length - i); // lineage beyond the wing tip, oldest farthest
    const pts = dia(t, xm).map(([x, y]) => [x, y, z] as V3);
    pts.push(pts[0]);
    const c = ramp(["#46525e", "#6a7e8e", "#8ea6b8", "#c3d6e3"], i / (cands.length - 1));
    // densify edges so the tube frames stay well-behaved at the corners
    const dense: V3[] = [];
    for (let k = 0; k < pts.length - 1; k++)
      for (let m = 0; m < 12; m++) {
        const f = m / 12;
        dense.push([pts[k][0] + (pts[k + 1][0] - pts[k][0]) * f, pts[k][1] + (pts[k + 1][1] - pts[k][1]) * f, z]);
      }
    dense.push(pts[pts.length - 1]);
    ghosts.tube(dense, 0.006, dense.map(() => c), 6);
  });
  s.addGeo(ghosts, s.material({ unlit: true }));

  await s.write("models-src/airfoil-shape-optimization/diamond-airfoil-m2.glb");
}

// =====================================================================
// 3. Heat sink: fin temperatures + channel airflow
// =====================================================================
async function heatsink() {
  const s = new Scene();
  // mm: base 100 x 8 x 80, fins 1.5 thick, gap 10.56 (the optimum), 40 tall
  const W = 100, BASE = 8, D = 80, H = 40, TF = 1.5, GAP = 10.56;
  const pitch = TF + GAP;
  const nFins = Math.floor((W - TF) / pitch) + 1;
  const used = TF + (nFins - 1) * pitch;
  const x0 = (W - used) / 2;
  const mL = 1.3; // fin parameter m*L for an aluminium fin of this size in forced air
  const finT = (yy: number) => Math.cosh(mL * (1 - yy / H)) / Math.cosh(mL); // 1 at root, ~0.5 at tip
  // base slightly hotter over the source in the middle
  const baseT = (x: number, z: number) => 0.92 + 0.08 * Math.exp(-(((x - W / 2) / 30) ** 2 + ((z - D / 2) / 25) ** 2));

  const metal = new Geo();
  metal.box([0, 0, 0], [W, BASE, D], (p) => hot(baseT(p[0], p[2])));
  for (let i = 0; i < nFins; i++) {
    const xa = x0 + i * pitch;
    // each fin as a vertical stack so the gradient resolves
    const NS = 16;
    for (let k = 0; k < NS; k++) {
      const ya = BASE + (k / NS) * H, yb = BASE + ((k + 1) / NS) * H;
      metal.box([xa, ya, 0], [xa + TF, yb, D], (p) => hot(0.92 * finT(p[1] - BASE)));
    }
  }
  s.addGeo(metal, s.material({ metal: 0.25, rough: 0.5 }));

  // Power module under the base.
  const src = new Geo();
  src.box([W / 2 - 22, -6, D / 2 - 18], [W / 2 + 22, 0, D / 2 + 18], () => toLin(hex("#20242a")));
  s.addGeo(src, s.material({ rough: 0.8 }));

  // Air streamtubes through each gap, warming from inlet (z = -25) to outlet.
  const air = new Geo();
  for (let i = 0; i < nFins - 1; i++) {
    const xc = x0 + i * pitch + TF + GAP / 2;
    for (const [hy, wob] of [[0.25, 0.6], [0.6, -0.8], [0.9, 0.5]] as [number, number][]) {
      const pts: V3[] = [];
      const cols: RGB[] = [];
      const y = BASE + hy * H;
      for (let k = 0; k <= 60; k++) {
        const t = k / 60;
        const z = -28 + t * (D + 56);
        const inside = Math.min(1, Math.max(0, (z - 0) / D));
        pts.push([xc + wob * Math.sin(t * Math.PI * 2 + i), y + 1.2 * Math.sin(t * Math.PI * 3 + i * 0.7), z]);
        // air heats more near the base, and only inside the channel
        cols.push(airRamp(0.05 + 0.9 * inside * (1 - 0.45 * hy)));
      }
      air.tube(pts, 0.75, cols, 8);
    }
  }
  s.addGeo(air, s.material({ rough: 0.3 }));

  // Inlet arrows.
  const arrows = new Lines();
  for (let i = 0; i < 5; i++) {
    const x = 12 + i * 19;
    arrows.poly([[x, BASE + H * 0.55, -44], [x, BASE + H * 0.55, -32]]);
    arrows.poly([[x - 2, BASE + H * 0.55, -35], [x, BASE + H * 0.55, -32], [x + 2, BASE + H * 0.55, -35]]);
  }
  s.addLines(arrows, s.material({ color: airRamp(0), unlit: true }));

  await s.write("models-src/heat-sink-optimisation/heat-sink.glb");
}

await openfoam();
await airfoil();
await heatsink();
