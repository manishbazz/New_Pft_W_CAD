/**
 * Procedural 3D scenes for the code/CFD project cards.
 *
 *   bun run make-cfd-models               -> models-src/<project-id>/<name>.glb
 *   bun run protect-models --quantize     -> public/projects/<project-id>/<name>.glb.enc
 *
 * (protect-models encrypts everything in models-src/, so keep your CAD
 * originals there too when you re-run it.)
 *
 * The two CFD cases are 2-D, so they are drawn as one-cell-thick slabs
 * (OpenFOAM's empty front/back patches), coloured from the physics:
 *
 *  - openfoam-solvers: 2-D Rayleigh-Benard cavity, the case type the repo's
 *    buoyant solvers target. Graded blockMesh grid, temperature field, and
 *    the closed streamlines of two counter-rotating rolls
 *    (psi = sin(pi x) sin(pi y)) coloured by temperature.
 *  - airfoil-shape-optimization: the diamond airfoil at Mach 3, matched to
 *    the Fluent result (see airfoil()). Exact oblique-shock (theta-beta-M)
 *    and Prandtl-Meyer field on both sides, Fluent-style rainbow, and the
 *    RL agent's earlier candidate shapes as outlines.
 *  - heat-sink-optimisation: the real sink, extruded from a section of the
 *    SolidWorks STEP (models-src/heat-sink-optimisation/profile.json, made
 *    by scripts/step-profile.py, gitignored like all CAD). 16 power devices,
 *    fins coloured by the 1-D fin equation, air streamtubes per channel.
 */
import { existsSync, mkdirSync, readFileSync } from "node:fs";
import { ShapeUtils, Vector2 } from "three";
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

/** Fluent-style rainbow (blue-cyan-green-yellow-red), to match the solver's own contours. */
const rainbow = (t: number) => ramp(["#0000ff", "#00a2ff", "#00ffd5", "#2bff2b", "#e8ff00", "#ffb000", "#ff0000"], t);
const DARK = toLin([0.04, 0.05, 0.07]);

/** A 2-D domain drawn as a one-cell-thick slab (OpenFOAM's "empty" front/back). */
function slab(s: Scene, x0: number, x1: number, y0: number, y1: number, th: number, nu: number, nv: number,
  colour: (x: number, y: number) => RGB) {
  // One double-sided field plane on the mid-plane (half the download of two
  // faces); the rim and edges give it its one-cell thickness.
  const face = new Geo();
  face.grid([x0, y0, 0], [x1 - x0, 0, 0], [0, y1 - y0, 0], nu, nv, (a, b) => colour(x0 + a * (x1 - x0), y0 + b * (y1 - y0)), [0, 0, 1]);
  s.addGeo(face, s.material({ unlit: true, doubleSided: true }));
  const rim = new Geo();
  rim.box([x0, y0 - 1e-4, -th / 2], [x1, y0, th / 2], () => DARK);
  rim.box([x0, y1, -th / 2], [x1, y1 + 1e-4, th / 2], () => DARK);
  rim.box([x0 - 1e-4, y0, -th / 2], [x0, y1, th / 2], () => DARK);
  rim.box([x1, y0, -th / 2], [x1 + 1e-4, y1, th / 2], () => DARK);
  s.addGeo(rim, s.material({ unlit: true }));
  const e = new Lines();
  boxEdges(e, [x0, y0, -th / 2], [x1, y1, th / 2]);
  s.addLines(e, s.material({ color: SLATE, unlit: true }));
}

// =====================================================================
// 1. OpenFOAM: 2-D Rayleigh-Benard cavity (one cell thick, empty patches)
// =====================================================================
async function openfoam() {
  const s = new Scene();
  const LX = 2, LY = 1, TH = 0.06;
  const psi = (x: number, y: number) => Math.sin(Math.PI * x) * Math.sin(Math.PI * y);
  // Conduction profile + roll perturbation; hot where the fluid rises.
  const T = (x: number, y: number) => 1 - y - 0.38 * Math.cos(Math.PI * x) * Math.sin(Math.PI * y);
  slab(s, 0, LX, 0, LY, TH, 160, 80, (x, y) => coolwarm((T(x, y) + 0.25) / 1.5));

  // Hot and cold wall patches.
  const walls = new Geo();
  walls.box([0, -0.035, -TH / 2 - 0.004], [LX, 0, TH / 2 + 0.004], () => coolwarm(0.98));
  walls.box([0, LY, -TH / 2 - 0.004], [LX, LY + 0.035, TH / 2 + 0.004], () => coolwarm(0.03));
  s.addGeo(walls, s.material({ rough: 0.4 }));

  // blockMesh grid on both faces: uniform in x, graded to the hot/cold walls in y.
  const grid = new Lines();
  const NXg = 40, NYg = 20;
  const yg = (j: number) => 0.5 - 0.5 * Math.cos((Math.PI * j) / NYg);
  for (const z of [0.002, -0.002]) {
    for (let i = 0; i <= NXg; i++) grid.seg([(i / NXg) * LX, 0, z], [(i / NXg) * LX, LY, z]);
    for (let j = 0; j <= NYg; j++) grid.seg([0, yg(j), z], [LX, yg(j), z]);
  }
  s.addLines(grid, s.material({ color: DARK, alpha: 0.4, unlit: true }));

  // Closed streamlines (psi contours) of the two counter-rotating rolls, on the front face.
  const tubes = new Geo();
  for (const z of [0.011, -0.011])
    for (const cx of [0.5, 1.5])
      for (const level of [0.15, 0.4, 0.65, 0.88]) {
        const pts: V3[] = [];
        const cols: RGB[] = [];
        for (let k = 0; k <= 120; k++) {
          const th = (2 * Math.PI * k) / 120;
          let lo = 0, hi = 0.5; // |psi| falls from 1 at the roll centre to 0 at r = 0.5
          for (let it = 0; it < 30; it++) {
            const mid = (lo + hi) / 2;
            if (Math.abs(psi(cx + mid * Math.cos(th), 0.5 + mid * Math.sin(th))) > level) lo = mid;
            else hi = mid;
          }
          const r = (lo + hi) / 2;
          const x = cx + r * Math.cos(th), y = 0.5 + r * Math.sin(th);
          pts.push([x, y, z]);
          cols.push(airRamp(0.5 + (T(x, y) - 0.5) * 1.6));
        }
        tubes.tube(pts, 0.009, cols, 5);
      }
  s.addGeo(tubes, s.material({ rough: 0.35 }));
  await s.write("models-src/openfoam-solvers/rayleigh-benard-2d.glb");
}

// =====================================================================
// 2. Diamond airfoil, Mach 3, 2-D: exact shock-expansion field
// =====================================================================
const G = 1.4;
function shockBeta(M: number, th: number) {
  // weak root of theta-beta-M: f < 0 at the Mach angle, rises through 0
  const f = (b: number) => (2 / Math.tan(b)) * ((M * M * Math.sin(b) ** 2 - 1) / (M * M * (G + Math.cos(2 * b)) + 2)) - Math.tan(th);
  let lo = Math.asin(1 / M) + 1e-9, hi = lo;
  while (hi < Math.PI / 2 && f(hi) < 0) { lo = hi; hi += 0.0005; }
  for (let i = 0; i < 60; i++) { const m = (lo + hi) / 2; if (f(m) < 0) lo = m; else hi = m; }
  return (lo + hi) / 2;
}
const nu = (M: number) =>
  Math.sqrt((G + 1) / (G - 1)) * Math.atan(Math.sqrt(((G - 1) / (G + 1)) * (M * M - 1))) - Math.atan(Math.sqrt(M * M - 1));
function Mfromnu(v: number) {
  let lo = 1, hi = 50;
  for (let i = 0; i < 60; i++) { const m = (lo + hi) / 2; if (nu(m) < v) lo = m; else hi = m; }
  return (lo + hi) / 2;
}
const p0p = (M: number) => (1 + ((G - 1) / 2) * M * M) ** (G / (G - 1)); // p0/p
type State = { M: number; p: number; dir: number }; // dir: flow angle, rad, + = towards the surface's outward side
type Wave =
  | { kind: "shock"; at: [number, number]; angle: number; after: State }
  | { kind: "fan"; at: [number, number]; a1: number; a2: number; before: State }
  | { kind: "none" };
/** Turn a supersonic state by d (rad, + = compression), centred at point c. */
function turn(st: State, d: number, c: [number, number]): [Wave, State] {
  if (d > 1e-9) {
    const b = shockBeta(st.M, d);
    const Mn = st.M * Math.sin(b);
    const pr = 1 + ((2 * G) / (G + 1)) * (Mn * Mn - 1);
    const Mn2 = Math.sqrt((1 + ((G - 1) / 2) * Mn * Mn) / (G * Mn * Mn - (G - 1) / 2));
    const after = { M: Mn2 / Math.sin(b - d), p: st.p * pr, dir: st.dir + d };
    return [{ kind: "shock", at: c, angle: st.dir + b, after }, after];
  }
  if (d < -1e-9) {
    const M2 = Mfromnu(nu(st.M) - d);
    const after = { M: M2, p: (st.p * p0p(st.M)) / p0p(M2), dir: st.dir + d };
    return [{ kind: "fan", at: c, a1: st.dir + Math.asin(1 / st.M), a2: after.dir + Math.asin(1 / M2), before: st }, after];
  }
  return [{ kind: "none" }, st];
}
/** Pressure inside a centred Prandtl-Meyer fan along the ray at angle phi. */
function fanP(w: Extract<Wave, { kind: "fan" }>, phi: number) {
  let lo = w.before.M, hi = 50;
  for (let i = 0; i < 50; i++) {
    const M = (lo + hi) / 2;
    const ang = w.before.dir - (nu(M) - nu(w.before.M)) + Math.asin(1 / M);
    if (ang > phi) lo = M; else hi = M;
  }
  const M = (lo + hi) / 2;
  return (w.before.p * p0p(w.before.M)) / p0p(M);
}

async function airfoil() {
  const s = new Scene();
  // Matched to the Fluent Mach 3 contour: its extremes (1.484e5 / 3.574e4 Pa,
  // ratio 4.15) and the undisturbed region over the upper front face give
  // deflection 2*eps = 9.12 deg with the upper front face parallel to the
  // flow, i.e. alpha = eps = 4.56 deg, t/c = 0.080, p_inf ~ 76.6 kPa.
  const M1 = 3.0, eps = (4.56 * Math.PI) / 180, alpha = eps;
  const h = 0.5 * Math.tan(eps);
  // body frame -> flow frame: nose up by alpha about the leading edge
  const rot = (x: number, y: number): [number, number] => [x * Math.cos(alpha) + y * Math.sin(alpha), -x * Math.sin(alpha) + y * Math.cos(alpha)];
  const LE = rot(0, 0), UP = rot(0.5, h), TE = rot(1, 0), LO = rot(0.5, -h);

  // One side of the airfoil, in a frame where that side is "up" (y mirrored for the lower side).
  function side(sg: 1 | -1) {
    const m = (p: [number, number]): [number, number] => [p[0], sg * p[1]];
    const sh = m(sg > 0 ? UP : LO), te = m(TE);
    const fwd = Math.atan2(sh[1], sh[0]); // front face angle
    const aft = Math.atan2(te[1] - sh[1], te[0] - sh[0]); // rear face angle
    const s1: State = { M: M1, p: 1, dir: 0 };
    const [w1, s2] = turn(s1, fwd, [0, 0]);
    const [w2, s3] = turn(s2, aft - fwd, sh);
    const [w3, s4] = turn(s3, -aft, te);
    return { waves: [w1, w2, w3], states: [s1, s2, s3, s4], sh, te };
  }
  const sides = { 1: side(1), [-1]: side(-1) } as Record<1 | -1, ReturnType<typeof side>>;
  const downstreamOf = (w: Wave, x: number, y: number) => {
    if (w.kind === "none") return true;
    const [cx, cy] = w.at;
    const a = w.kind === "shock" ? w.angle : w.a2;
    return Math.cos(a) * (y - cy) - Math.sin(a) * (x - cx) < 0; // right of the ray
  };
  const pAt = (x: number, y0: number) => {
    // which side: above/below the chord line through LE-TE (extended)
    const sg: 1 | -1 = y0 >= x * Math.tan(-alpha) ? 1 : -1;
    const y = sg * y0;
    const S = sides[sg];
    const [w1, w2, w3] = S.waves;
    const st = S.states;
    // after the trailing-edge wave?
    if (w3.kind !== "none" && x > S.te[0] && downstreamOf(w3, x, y)) return st[3].p;
    if (w3.kind === "none" && x > S.te[0] && y < S.te[1] + (x - S.te[0]) * Math.tan(st[3].dir + Math.asin(1 / st[3].M))) {
      // no TE wave: region 4 = region 3 continued
    }
    // inside / after the shoulder wave
    if (x > S.sh[0] - 1e-9 || w2.kind === "fan") {
      if (w2.kind === "fan") {
        const phi = Math.atan2(y - S.sh[1], x - S.sh[0]);
        if (x >= S.sh[0] && phi <= w2.a1 && phi >= w2.a2) return fanP(w2, phi);
        if (x >= S.sh[0] && phi < w2.a2) return st[2].p;
      } else if (downstreamOf(w2, x, y) && x >= S.sh[0]) return st[2].p;
    }
    // inside / after the leading-edge wave
    if (w1.kind === "fan") {
      const phi = Math.atan2(y, x);
      if (x >= 0 && phi <= w1.a1 && phi >= w1.a2) return fanP(w1, phi);
      if (x >= 0 && phi < w1.a2) return st[1].p;
      return 1;
    }
    if (x >= 0 && downstreamOf(w1, x, y)) return st[1].p;
    return 1;
  };
  const all = [1, -1].flatMap((k) => sides[k as 1 | -1].states.map((q) => q.p));
  const pmin = Math.min(...all), pmax = Math.max(...all);
  console.log(`  airfoil: p/p_inf from ${pmin.toFixed(3)} to ${pmax.toFixed(3)} (Fluent: 0.467-1.938 at p_inf 76.6 kPa)`);

  const X0 = -0.8, X1 = 2.6, Y0 = -1.0, Y1 = 0.7, TH = 0.03;
  const inBody = (x: number, y: number) => {
    // point-in-diamond test in the body frame
    const bx = x * Math.cos(alpha) - y * Math.sin(alpha), by = x * Math.sin(alpha) + y * Math.cos(alpha);
    if (bx < 0 || bx > 1) return false;
    return Math.abs(by) < (bx < 0.5 ? bx : 1 - bx) * 2 * h;
  };
  const BODY = toLin(hex("#c9ced3"));
  slab(s, X0, X1, Y0, Y1, TH, 260, 130, (x, y) => (inBody(x, y) ? BODY : rainbow((pAt(x, y) - pmin) / (pmax - pmin))));

  // The airfoil itself, through the slab (light grey, as in Fluent).
  const wing = new Geo();
  const poly: [number, number][] = [LE, UP, TE, LO]; // clockwise
  const zA = -TH / 2 - 0.003, zB = TH / 2 + 0.003;
  for (let i = 0; i < 4; i++) {
    const [x0, y0] = poly[i], [x1, y1] = poly[(i + 1) % 4];
    const nx = -(y1 - y0), ny = x1 - x0, l = Math.hypot(nx, ny);
    const n: V3 = [nx / l, ny / l, 0];
    const a = wing.vert([x0, y0, zA], n, BODY), b = wing.vert([x1, y1, zA], n, BODY);
    const c = wing.vert([x1, y1, zB], n, BODY), d = wing.vert([x0, y0, zB], n, BODY);
    wing.tri(a, c, b); wing.tri(a, d, c);
  }
  for (const [z, nz] of [[zA, -1], [zB, 1]] as [number, number][]) {
    const ids = poly.map(([x, y]) => wing.vert([x, y, z], [0, 0, nz], BODY));
    if (nz > 0) { wing.tri(ids[0], ids[2], ids[1]); wing.tri(ids[0], ids[3], ids[2]); }
    else { wing.tri(ids[0], ids[1], ids[2]); wing.tri(ids[0], ids[2], ids[3]); }
  }
  s.addGeo(wing, s.material({ rough: 0.5 }));

  // Earlier candidates from the RL optimisation: outlines on both faces.
  const ghosts = new Geo();
  const cands: [number, number][] = [[0.16, 0.35], [0.13, 0.62], [0.1, 0.42], [0.09, 0.55]]; // (t/c, max-thickness x)
  cands.forEach(([t, xm], i) => {
    const c = ramp(["#2a3038", "#3c4654", "#556273", "#6f8195"], i / (cands.length - 1));
    for (const z of [0.004, -0.004]) {
      const corners = ([[0, 0], [xm, t / 2], [1, 0], [xm, -t / 2], [0, 0]] as [number, number][]).map(([x, y]) => rot(x, y));
      const dense: V3[] = [];
      for (let k = 0; k < 4; k++)
        for (let q = 0; q < 10; q++) {
          const f = q / 10;
          dense.push([corners[k][0] + (corners[k + 1][0] - corners[k][0]) * f, corners[k][1] + (corners[k + 1][1] - corners[k][1]) * f, z]);
        }
      dense.push([corners[4][0], corners[4][1], z]);
      ghosts.tube(dense, 0.0035, dense.map(() => c), 5);
    }
  });
  s.addGeo(ghosts, s.material({ unlit: true }));
  await s.write("models-src/airfoil-shape-optimization/diamond-airfoil-m3-2d.glb");
}

// =====================================================================
// 3. Heat sink, from the real STEP profile (models-src, never committed)
// =====================================================================
async function heatsink() {
  const src = "models-src/heat-sink-optimisation/profile.json";
  if (!existsSync(src)) {
    console.log(`skip heat sink: ${src} not found (extract it from the STEP with scripts/step-profile.py)`);
    return;
  }
  const { profile, length: LZ, devices } = JSON.parse(readFileSync(src, "utf8")) as {
    profile: [number, number][]; length: number; devices: number[][];
  };
  const s = new Scene();
  // STEP: devices on the base top (y 0..5), fins hang to y = -64. Turn it
  // 180 deg about z so the fins point up, as a heat sink is usually shown.
  const fl = ([x, y]: [number, number]): [number, number] => [-x, -y];
  const P = profile.map(fl);
  const ymin = Math.min(...P.map((p) => p[1]));
  const ymax = Math.max(...P.map((p) => p[1]));
  const baseTop = ymin + 8; // base is 8 mm thick (from the section)
  const finLen = ymax - baseTop;
  const dev = devices.map(([x0, , z0, x1, , z1]) => ({ x: -(x0 + x1) / 2, z: (z0 + z1) / 2, x0: -x1, x1: -x0, z0, z1 }));
  // Base temperature: spreading from the 16 devices; fins: 1-D fin equation.
  const baseT = (x: number, z: number) => {
    let q = 0;
    for (const d of dev) q += Math.exp(-(((x - d.x) / 45) ** 2 + ((z - d.z) / 55) ** 2));
    return Math.min(1, 0.55 + 0.25 * q);
  };
  const mL = 1.3;
  const tAt = (x: number, y: number, z: number) => {
    const sFin = Math.min(1, Math.max(0, (y - baseTop) / finLen));
    return baseT(x, z) * (Math.cosh(mL * (1 - sFin)) / Math.cosh(mL));
  };
  const tc = (t: number) => hot(0.22 + (0.78 * (t - 0.25)) / 0.75);

  // Extrude the profile: subdivide long edges so the fin gradient resolves.
  const NZ = 16;
  const ring: [number, number][] = [];
  for (let i = 0; i < P.length; i++) {
    const a = P[i], b = P[(i + 1) % P.length];
    const n = Math.max(1, Math.ceil(Math.hypot(b[0] - a[0], b[1] - a[1]) / 12));
    for (let k = 0; k < n; k++) ring.push([a[0] + ((b[0] - a[0]) * k) / n, a[1] + ((b[1] - a[1]) * k) / n]);
  }
  const g = new Geo();
  // profile is clockwise after the flip? check orientation and pick the outward normal
  let area = 0;
  for (let i = 0; i < ring.length; i++) { const a = ring[i], b = ring[(i + 1) % ring.length]; area += a[0] * b[1] - b[0] * a[1]; }
  const cw = area < 0;
  for (let i = 0; i < ring.length; i++) {
    const a = ring[i], b = ring[(i + 1) % ring.length];
    const ex = b[0] - a[0], ey = b[1] - a[1], l = Math.hypot(ex, ey) || 1;
    const n: V3 = cw ? [-ey / l, ex / l, 0] : [ey / l, -ex / l, 0];
    const base = g.pos.length / 3;
    for (let k = 0; k <= NZ; k++) {
      const z = (LZ * k) / NZ;
      g.vert([a[0], a[1], z], n, tc(tAt(a[0], a[1], z)));
      g.vert([b[0], b[1], z], n, tc(tAt(b[0], b[1], z)));
    }
    for (let k = 0; k < NZ; k++) {
      const v = base + 2 * k;
      if (cw) { g.tri(v, v + 2, v + 1); g.tri(v + 1, v + 2, v + 3); }
      else { g.tri(v, v + 1, v + 2); g.tri(v + 1, v + 3, v + 2); }
    }
  }
  // End caps.
  const capTris = ShapeUtils.triangulateShape(ring.map(([x, y]) => new Vector2(x, y)), []);
  for (const [z, nz] of [[0, -1], [LZ, 1]] as [number, number][]) {
    const ids = ring.map(([x, y]) => g.vert([x, y, z], [0, 0, nz], tc(tAt(x, y, z))));
    for (const [a, b, c] of capTris) {
      // triangulateShape returns CCW triangles; the +z cap faces +z
      if (nz > 0) g.tri(ids[a], ids[b], ids[c]);
      else g.tri(ids[a], ids[c], ids[b]);
    }
  }
  s.addGeo(g, s.material({ metal: 0.1, rough: 0.5 }));

  // The 16 power devices (under the base after the flip).
  const devs = new Geo();
  for (const d of dev) devs.box([d.x0, ymin - 5, d.z0], [d.x1, ymin, d.z1], () => toLin(hex("#1c1f24")));
  s.addGeo(devs, s.material({ rough: 0.7 }));

  // Air through the fin channels: find the gaps on a horizontal cut mid-fin.
  const yc = baseTop + 0.5 * finLen;
  const xs: number[] = [];
  for (let i = 0; i < P.length; i++) {
    const a = P[i], b = P[(i + 1) % P.length];
    if ((a[1] - yc) * (b[1] - yc) < 0) xs.push(a[0] + ((yc - a[1]) / (b[1] - a[1])) * (b[0] - a[0]));
  }
  xs.sort((p, q) => p - q);
  const gaps: number[] = [];
  for (let i = 1; i + 1 < xs.length; i += 2) if (xs[i + 1] - xs[i] > 4) gaps.push((xs[i] + xs[i + 1]) / 2);
  console.log(`  heat sink: ${xs.length / 2} solid spans on the mid-fin cut, ${gaps.length} channels`);
  const air = new Geo();
  gaps.forEach((xg, gi) => {
    if (gi % 2) return;
    for (const hy of [0.3, 0.75]) {
      const pts: V3[] = [];
      const cols: RGB[] = [];
      for (let k = 0; k <= 50; k++) {
        const t = k / 50;
        // after the +90 deg stand-up below, high z ends at the bottom:
        // enter there and rise through the channel, warming as it goes
        const z = LZ + 70 - t * (LZ + 140);
        const inside = Math.min(1, Math.max(0, (LZ - z) / LZ));
        pts.push([xg + 0.8 * Math.sin(t * 9 + gi), baseTop + hy * finLen + 1.5 * Math.sin(t * 7 + gi * 0.6), z]);
        cols.push(airRamp(0.05 + 0.9 * inside * (1 - 0.4 * hy)));
      }
      air.tube(pts, 1.4, cols, 6);
    }
  });
  s.addGeo(air, s.material({ rough: 0.3 }));
  // Stand it up (+90 deg about x): the 500 mm length becomes vertical and the
  // fins face the viewer, so the site's level, auto-rotating camera sees the
  // fin comb, the channels and, from behind, the devices.
  s.root.setRotation([Math.SQRT1_2, 0, 0, Math.SQRT1_2]);
  await s.write("models-src/heat-sink-optimisation/heat-sink-step.glb");
}

await openfoam();
await airfoil();
await heatsink();
