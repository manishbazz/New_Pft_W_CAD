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
/** Diverging blue-white-red (temperature / pressure). */
/**
 * ParaView's default "Cool to Warm" map: Moreland's diverging map,
 * interpolated in Msh space between (59,76,192) and (180,4,38) through
 * white-ish grey, exactly as ParaView builds it. Returns linear RGB.
 */
const coolwarm = (() => {
  const toLab = (c: RGB) => {
    const [r, g, b] = c.map(lin);
    const X = (0.4124 * r + 0.3576 * g + 0.1805 * b) / 0.95047;
    const Y = 0.2126 * r + 0.7152 * g + 0.0722 * b;
    const Z = (0.0193 * r + 0.1192 * g + 0.9505 * b) / 1.08883;
    const f = (t: number) => (t > 0.008856 ? Math.cbrt(t) : 7.787 * t + 16 / 116);
    return [116 * f(Y) - 16, 500 * (f(X) - f(Y)), 200 * (f(Y) - f(Z))];
  };
  const toMsh = (lab: number[]) => {
    const M = Math.hypot(lab[0], lab[1], lab[2]);
    return [M, Math.acos(lab[0] / M), Math.atan2(lab[2], lab[1])];
  };
  const fromMsh = ([M, sat, h]: number[]): RGB => {
    const L = M * Math.cos(sat), a = M * Math.sin(sat) * Math.cos(h), b = M * Math.sin(sat) * Math.sin(h);
    const fy = (L + 16) / 116, fx = fy + a / 500, fz = fy - b / 200;
    const inv = (t: number) => (t ** 3 > 0.008856 ? t ** 3 : (t - 16 / 116) / 7.787);
    const X = 0.95047 * inv(fx), Y = inv(fy), Z = 1.08883 * inv(fz);
    const cl = (v: number) => Math.min(1, Math.max(0, v));
    return [cl(3.2406 * X - 1.5372 * Y - 0.4986 * Z), cl(-0.9689 * X + 1.8758 * Y + 0.0415 * Z), cl(0.0557 * X - 0.204 * Y + 1.057 * Z)];
  };
  const c1 = toMsh(toLab(hex("#3b4cc0"))), c2 = toMsh(toLab(hex("#b40426")));
  const Mmid = Math.max(c1[0], c2[0], 88);
  const adjustHue = (m: number[], unsatM: number) => {
    if (m[0] >= unsatM) return m[2];
    const spin = (m[1] * Math.sqrt(unsatM ** 2 - m[0] ** 2)) / (m[0] * Math.sin(m[1]));
    return m[2] > -Math.PI / 3 ? m[2] + spin : m[2] - spin;
  };
  const table: RGB[] = [];
  for (let i = 0; i <= 256; i++) {
    let t = i / 256, a = c1, b = c2;
    if (t < 0.5) { b = [Mmid, 0, 0]; t *= 2; } else { a = [Mmid, 0, 0]; t = 2 * t - 1; }
    if (a[1] < 0.05 && b[1] > 0.05) a = [a[0], a[1], adjustHue(b, a[0])];
    else if (b[1] < 0.05 && a[1] > 0.05) b = [b[0], b[1], adjustHue(a, b[0])];
    table.push(fromMsh([a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t, a[2] + (b[2] - a[2]) * t]));
  }
  return (t: number) => table[Math.round(Math.min(1, Math.max(0, t)) * 256)];
})();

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

/**
 * Fluent's default pressure colour map, sampled from the legend of the
 * owner's own Fluent contour (33 steps, min -> max), so the model reads
 * like the result it illustrates.
 */
const FLUENT = ["#0000ff","#0020ff","#0044ff","#0071ff","#008eff","#00a7ff","#00bfff","#00d5ff","#00f0ff","#00fff4","#00ffe0","#00ffce","#00ffbb","#00ffa7","#00ff8f","#00ff73","#00ff3c","#0bff08","#36ff00","#77ff00","#8fff00","#a2ff00","#b9ff00","#ccff00","#e6ff00","#f9ff00","#ffed00","#ffd400","#ffbd00","#ffa400","#ff8600","#ff6500","#ff4200"].map(hex);
const jet = (t: number): RGB => {
  const x = Math.min(1, Math.max(0, t)) * (FLUENT.length - 1);
  const i = Math.min(FLUENT.length - 2, Math.floor(x)), f = x - i;
  return toLin([0, 1, 2].map((k) => FLUENT[i][k] + (FLUENT[i + 1][k] - FLUENT[i][k]) * f) as RGB);
};
const OUTLINE = toLin([0.92, 0.92, 0.92]); // ParaView's white "Outline" representation
const EDGE = toLin([0.06, 0.07, 0.09]); // "Surface With Edges" edge colour

/** Smooth value noise, so fields aren't textbook-perfect. */
function noise2(x: number, y: number, seed = 0) {
  let v = 0, a = 1;
  for (let o = 0; o < 4; o++) {
    v += a * Math.sin(x * (1.7 + o * 1.9) + seed + o * 2.3) * Math.sin(y * (2.1 + o * 1.6) - seed * 0.7 + o * 1.1);
    a *= 0.5;
  }
  return v / 1.875;
}

/** Separable Gaussian blur of a (nu+1) x (nv+1) node field; sigma in nodes. */
function blur(f: Float32Array, nu: number, nv: number, sigma: number) {
  const W = nu + 1, H = nv + 1, r = Math.ceil(3 * sigma);
  const k: number[] = [];
  for (let i = -r; i <= r; i++) k.push(Math.exp(-(i * i) / (2 * sigma * sigma)));
  const tmp = new Float32Array(f.length), out = new Float32Array(f.length);
  for (let y = 0; y < H; y++)
    for (let x = 0; x < W; x++) {
      let s = 0, w = 0;
      for (let i = -r; i <= r; i++) { const xx = Math.min(W - 1, Math.max(0, x + i)); s += f[y * W + xx] * k[i + r]; w += k[i + r]; }
      tmp[y * W + x] = s / w;
    }
  for (let y = 0; y < H; y++)
    for (let x = 0; x < W; x++) {
      let s = 0, w = 0;
      for (let i = -r; i <= r; i++) { const yy = Math.min(H - 1, Math.max(0, y + i)); s += tmp[yy * W + x] * k[i + r]; w += k[i + r]; }
      out[y * W + x] = s / w;
    }
  return out;
}

/** A 2-D domain as a one-cell-thick slab (OpenFOAM's empty front/back), ParaView outline. */
function slab(s: Scene, x0: number, x1: number, y0: number, y1: number, th: number, nu: number, nv: number,
  colour: (x: number, y: number, i: number, j: number) => RGB) {
  // One double-sided field plane on the mid-plane; the outline gives it its thickness.
  const face = new Geo();
  face.grid([x0, y0, 0], [x1 - x0, 0, 0], [0, y1 - y0, 0], nu, nv,
    (a, b) => colour(x0 + a * (x1 - x0), y0 + b * (y1 - y0), Math.round(a * nu), Math.round(b * nv)), [0, 0, 1]);
  s.addGeo(face, s.material({ unlit: true, doubleSided: true }));
  const e = new Lines();
  boxEdges(e, [x0, y0, -th / 2], [x1, y1, th / 2]);
  s.addLines(e, s.material({ color: OUTLINE, unlit: true }));
}

// =====================================================================
// 1. OpenFOAM: 2-D Rayleigh-Benard cavity (one cell thick, empty patches)
// =====================================================================
async function openfoam() {
  const s = new Scene();
  const LX = 2, LY = 1, TH = 0.05;
  // Rolls with thin boundary layers (flattened profile) and a slight wobble,
  // as a converged moderate-Ra run looks, rather than sin x sin.
  const warp = (x: number, y: number) => x + 0.035 * Math.sin(2 * Math.PI * y + 0.6) + 0.015 * noise2(x, y, 3);
  const psi = (x: number, y: number) => Math.sin(Math.PI * warp(x, y)) * Math.sin(Math.PI * y) ** 0.6;
  // Temperature: hot/cold thermal boundary layers, a hot plume rising in the
  // middle (where the rolls meet going up), cold plumes falling at the side
  // walls, plumes widening as they travel, a little noise.
  const d = 0.055;
  const T = (x: number, y: number) => {
    const bl = 0.5 * Math.exp(-y / d) - 0.5 * Math.exp(-(1 - y) / d);
    const wUp = 0.07 + 0.13 * y, wDn = 0.07 + 0.13 * (1 - y);
    const up = 0.3 * Math.exp(-(((warp(x, y) - 1) / wUp) ** 2)) * (1 - 0.45 * y);
    const dn = 0.3 * (Math.exp(-((warp(x, y) / wDn) ** 2)) + Math.exp(-(((warp(x, y) - 2) / wDn) ** 2))) * (1 - 0.45 * (1 - y));
    return 0.5 + bl + up - dn + 0.025 * noise2(4 * x, 4 * y, 1);
  };
  const tc = (t: number) => coolwarm(t);
  slab(s, 0, LX, 0, LY, TH, 160, 80, (x, y) => tc(T(x, y)));

  // blockMesh grid shown as "Surface With Edges": graded to the hot/cold walls.
  const grid = new Lines();
  const NXg = 60, NYg = 30;
  const yg = (j: number) => 0.5 - 0.5 * Math.cos((Math.PI * j) / NYg);
  for (const z of [0.0015, -0.0015]) {
    for (let i = 0; i <= NXg; i++) grid.seg([(i / NXg) * LX, 0, z], [(i / NXg) * LX, LY, z]);
    for (let j = 0; j <= NYg; j++) grid.seg([0, yg(j), z], [LX, yg(j), z]);
  }
  s.addLines(grid, s.material({ color: EDGE, alpha: 0.28, unlit: true }));

  // Stream Tracer + Tube: closed streamlines of the rolls, coloured by |U|
  // (from the stream function), so they read against the T field.
  const speed = (x: number, y: number) => {
    const e = 1e-4;
    const u = (psi(x, y + e) - psi(x, y - e)) / (2 * e), v = -(psi(x + e, y) - psi(x - e, y)) / (2 * e);
    return Math.hypot(u, v);
  };
  let umax = 0;
  for (let i = 1; i < 60; i++) for (let j = 1; j < 30; j++) umax = Math.max(umax, speed((i / 60) * LX, j / 30));
  const tubes = new Geo();
  for (const z of [0.008, -0.008])
    for (const cx of [0.5, 1.5])
      for (const level of [0.12, 0.3, 0.5, 0.7, 0.88]) {
        const pts: V3[] = [];
        const cols: RGB[] = [];
        for (let k = 0; k <= 110; k++) {
          const th = (2 * Math.PI * k) / 110;
          let lo = 0, hi = 0.5;
          for (let it = 0; it < 30; it++) {
            const mid = (lo + hi) / 2;
            if (Math.abs(psi(cx + mid * Math.cos(th), 0.5 + mid * Math.sin(th))) > level) lo = mid;
            else hi = mid;
          }
          const r = (lo + hi) / 2;
          const x = cx + r * Math.cos(th), y = 0.5 + r * Math.sin(th);
          pts.push([x, y, z]);
          cols.push(coolwarm(0.05 + 0.95 * Math.min(1, speed(x, y) / umax)));
        }
        tubes.tube(pts, 0.006, cols, 5);
      }
  s.addGeo(tubes, s.material({ rough: 0.3 }));
  await s.write("models-src/openfoam-solvers/rayleigh-benard-2d.glb");
}

// =====================================================================
// 2. Diamond airfoil, Mach 3, 2-D: shock-expansion field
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
type State = { M: number; p: number; dir: number };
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
  // Fitted to the owner's Fluent Mach 3 pressure contour: colours read off
  // its legend at freestream (70.5 kPa), behind the upper (82) and lower
  // (>=148) leading-edge shocks, and behind the upper (36.7) and lower (50)
  // shoulder fans; least squares over M = 3 shock-expansion theory gives
  // half-angle eps = 6.02 deg (t/c 0.105, as drawn) and alpha = 2.77 deg.
  // As in Fluent the airfoil sits level and the freestream comes in at
  // alpha; the field is solved in the flow frame and rotated back.
  const M1 = 3.0, eps = (6.02 * Math.PI) / 180, alpha = (2.77 * Math.PI) / 180;
  const h = 0.5 * Math.tan(eps);
  // body -> flow frame (flow along +x): rotate by -alpha
  const toFlow = (x: number, y: number): [number, number] => [x * Math.cos(alpha) + y * Math.sin(alpha), -x * Math.sin(alpha) + y * Math.cos(alpha)];
  const UP = toFlow(0.5, h), TE = toFlow(1, 0), LO = toFlow(0.5, -h);

  function side(sg: 1 | -1) {
    const m = (p: [number, number]): [number, number] => [p[0], sg * p[1]];
    const sh = m(sg > 0 ? UP : LO), te = m(TE);
    const fwd = Math.atan2(sh[1], sh[0]);
    const aft = Math.atan2(te[1] - sh[1], te[0] - sh[0]);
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
    return Math.cos(a) * (y - cy) - Math.sin(a) * (x - cx) < 0;
  };
  const pFlow = (x: number, y0: number) => {
    const sg: 1 | -1 = y0 >= x * Math.tan(-alpha) ? 1 : -1;
    const y = sg * y0;
    const S = sides[sg];
    const [w1, w2, w3] = S.waves;
    const st = S.states;
    if (w3.kind !== "none" && x > S.te[0] && downstreamOf(w3, x, y)) return st[3].p;
    if (w2.kind === "fan" && x >= S.sh[0]) {
      const phi = Math.atan2(y - S.sh[1], x - S.sh[0]);
      if (phi <= w2.a1 && phi >= w2.a2) return fanP(w2, phi);
      if (phi < w2.a2) return st[2].p;
    } else if (w2.kind === "shock" && x >= S.sh[0] && downstreamOf(w2, x, y)) return st[2].p;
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
  const P_INF = 70.5e3;
  console.log(`  airfoil: p from ${((pmin * P_INF) / 1e3).toFixed(1)} to ${((pmax * P_INF) / 1e3).toFixed(1)} kPa (Fluent legend 35.7-148.4 kPa)`);
  // Colour on the Fluent legend's own range, so the picture reads like it.
  const lo = 35.74e3 / P_INF, hi = 148.4e3 / P_INF;

  // Field on a fine node grid in the BODY frame, then smeared like a
  // shock-capturing solver: a few cells near the body, more far away where
  // the mesh coarsens.
  // Framed like the Fluent view: 4.95 x 2.6 chords, leading edge 1.58 chords in.
  const X0 = -1.58, X1 = 3.37, Y0 = -1.35, Y1 = 1.25, TH = 0.04;
  const NU = 300, NV = 158;
  const inBody = (x: number, y: number) => x > 0 && x < 1 && Math.abs(y) < (x < 0.5 ? x : 1 - x) * 2 * h;
  const raw = new Float32Array((NU + 1) * (NV + 1));
  for (let j = 0; j <= NV; j++)
    for (let i = 0; i <= NU; i++) {
      const x = X0 + (i / NU) * (X1 - X0), y = Y0 + (j / NV) * (Y1 - Y0);
      raw[j * (NU + 1) + i] = inBody(x, y) ? 1 : pFlow(...toFlow(x, y));
    }
  const near = blur(raw, NU, NV, 0.8), far = blur(raw, NU, NV, 4);
  const field = new Float32Array(raw.length);
  for (let j = 0; j <= NV; j++)
    for (let i = 0; i <= NU; i++) {
      const x = X0 + (i / NU) * (X1 - X0), y = Y0 + (j / NV) * (Y1 - Y0);
      const r = Math.hypot(x - 0.5, y);
      const w = Math.min(1, Math.max(0, (r - 0.5) / 2.2));
      const k = j * (NU + 1) + i;
      field[k] = near[k] + (far[k] - near[k]) * w;
    }
  const BODY = toLin(hex("#b9c6dc"));
  slab(s, X0, X1, Y0, Y1, TH, NU, NV, (x, y, i, j) =>
    inBody(x, y) ? BODY : jet((field[j * (NU + 1) + i] - lo) / (hi - lo)));

  // The airfoil, level, through the slab.
  const wing = new Geo();
  const poly: [number, number][] = [[0, 0], [0.5, h], [1, 0], [0.5, -h]]; // clockwise
  const zA = -TH / 2, zB = TH / 2;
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
  s.addGeo(wing, s.material({ unlit: true }));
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
  // 180 deg about z so the fins point up.
  const P = profile.map(([x, y]) => [-x, -y] as [number, number]);
  const ymin = Math.min(...P.map((p) => p[1]));
  const ymax = Math.max(...P.map((p) => p[1]));
  const xmin = Math.min(...P.map((p) => p[0]));
  const xmax = Math.max(...P.map((p) => p[0]));
  const baseTop = ymin + 8; // base is 8 mm thick (from the section)
  const finLen = ymax - baseTop;
  const dev = devices.map(([x0, , z0, x1, , z1]) => ({ x: -(x0 + x1) / 2, z: (z0 + z1) / 2, x0: -x1, x1: -x0, z0, z1 }));
  // Base: spreading from the 16 devices plus downstream warming of the air
  // (air enters at high z here); fins: 1-D fin equation.
  const baseT = (x: number, z: number) => {
    let q = 0;
    for (const d of dev) q += Math.exp(-(((x - d.x) / 45) ** 2 + ((z - d.z) / 55) ** 2));
    return Math.min(1, 0.5 + 0.22 * q + 0.12 * (1 - z / LZ));
  };
  const mL = 1.3;
  const tAt = (x: number, y: number, z: number) => {
    const sFin = Math.min(1, Math.max(0, (y - baseTop) / finLen));
    return baseT(x, z) * (Math.cosh(mL * (1 - sFin)) / Math.cosh(mL));
  };
  const tmin = 0.5 * (1 / Math.cosh(mL));
  const tc = (t: number) => coolwarm((t - tmin) / (1 - tmin));

  // Extrude the profile: subdivide long edges so the fin gradient resolves.
  const NZ = 16;
  const ring: [number, number][] = [];
  for (let i = 0; i < P.length; i++) {
    const a = P[i], b = P[(i + 1) % P.length];
    const n = Math.max(1, Math.ceil(Math.hypot(b[0] - a[0], b[1] - a[1]) / 12));
    for (let k = 0; k < n; k++) ring.push([a[0] + ((b[0] - a[0]) * k) / n, a[1] + ((b[1] - a[1]) * k) / n]);
  }
  const g = new Geo();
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
  const capTris = ShapeUtils.triangulateShape(ring.map(([x, y]) => new Vector2(x, y)), []);
  for (const [z, nz] of [[0, -1], [LZ, 1]] as [number, number][]) {
    const ids = ring.map(([x, y]) => g.vert([x, y, z], [0, 0, nz], tc(tAt(x, y, z))));
    for (const [a, b, c] of capTris) {
      if (nz > 0) g.tri(ids[a], ids[b], ids[c]);
      else g.tri(ids[a], ids[c], ids[b]);
    }
  }
  s.addGeo(g, s.material({ rough: 0.55 }));

  // The power devices, coloured hottest.
  const devs = new Geo();
  for (const d of dev) devs.box([d.x0, ymin - 5, d.z0], [d.x1, ymin, d.z1], () => coolwarm(1));
  s.addGeo(devs, s.material({ rough: 0.6 }));

  // Fluid domain outline (the duct around the sink), ParaView "Outline".
  const DZ0 = -80, DZ1 = LZ + 80, DY1 = ymax + 25;
  const box = new Lines();
  boxEdges(box, [xmin - 10, ymin - 10, DZ0], [xmax + 10, DY1, DZ1]);
  s.addLines(box, s.material({ color: OUTLINE, unlit: true }));

  // Stream Tracer through the channels, coloured by air temperature.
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
    for (const hy of [0.25, 0.6, 0.95]) {
      const pts: V3[] = [];
      const cols: RGB[] = [];
      const y = baseTop + hy * finLen + (hy > 0.9 ? 6 : 0); // top seeds run over the fin tips
      for (let k = 0; k <= 40; k++) {
        const t = k / 40;
        // after the stand-up below, high z ends at the bottom: air enters
        // there and rises through the channel, warming as it goes
        const z = DZ1 - t * (DZ1 - DZ0);
        const inside = Math.min(1, Math.max(0, (LZ - z) / LZ));
        const wob = 0.5 * noise2(t * 6, gi * 0.7, hy * 5);
        pts.push([xg + wob, y + 1.2 * noise2(t * 5, gi, 2), z]);
        // air picks up heat fastest low in the channel, near the base
        const ta = 0.08 + 0.62 * inside * (1.15 - 0.75 * hy);
        cols.push(coolwarm(ta));
      }
      air.tube(pts, 1.1, cols, 5);
    }
  });
  s.addGeo(air, s.material({ rough: 0.3 }));

  // Stand it up (+90 deg about x): the 500 mm length becomes vertical and the
  // fins face the viewer.
  s.root.setRotation([Math.SQRT1_2, 0, 0, Math.SQRT1_2]);
  await s.write("models-src/heat-sink-optimisation/heat-sink-step.glb");
}

await openfoam();
await airfoil();
await heatsink();
