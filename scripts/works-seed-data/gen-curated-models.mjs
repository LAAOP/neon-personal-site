#!/usr/bin/env node
/**
 * Cyber Atelier 3D 雕塑程序化生成器（零依赖 Node.js 24 ESM）
 * 生成 4 件高精 PBR 赛博 3D 模型 (.glb)、4 张 1280x720 PBR+Bloom 渲染封面 (.png)
 * 以及精确几何统计文件 curated-models-meta.json。
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { deflateSync } from 'node:zlib';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const OUT_DIR = __dirname;
const TAU = Math.PI * 2;

// ---------------------------------------------------------------------------
// 3D Vector & Transform Math
// ---------------------------------------------------------------------------
const add = (a, b) => [a[0] + b[0], a[1] + b[1], a[2] + b[2]];
const sub = (a, b) => [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
const scale = (a, s) => [a[0] * s, a[1] * s, a[2] * s];
const dot = (a, b) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
const cross = (a, b) => [
  a[1] * b[2] - a[2] * b[1],
  a[2] * b[0] - a[0] * b[2],
  a[0] * b[1] - a[1] * b[0],
];
function norm(v) {
  const l = Math.hypot(v[0], v[1], v[2]);
  return l > 1e-9 ? [v[0] / l, v[1] / l, v[2] / l] : [0, 1, 0];
}
function rotXYZ(v, r) {
  let [x, y, z] = v;
  const [rx, ry, rz] = r;
  if (rx) {
    const c = Math.cos(rx), s = Math.sin(rx);
    [y, z] = [y * c - z * s, y * s + z * c];
  }
  if (ry) {
    const c = Math.cos(ry), s = Math.sin(ry);
    [x, z] = [x * c + z * sySafe(s), -x * sySafe(s) + z * c];
  }
  if (rz) {
    const c = Math.cos(rz), s = Math.sin(rz);
    [x, y] = [x * c - y * s, x * s + y * c];
  }
  return [x, y, z];
}
function sySafe(v) { return v; }

function axisAngleQuat(axis, angle) {
  const u = norm(axis);
  const s = Math.sin(angle * 0.5);
  const c = Math.cos(angle * 0.5);
  return [u[0] * s, u[1] * s, u[2] * s, c];
}

// ---------------------------------------------------------------------------
// Procedural Geometry Primitives (guaranteed outward CCW winding)
// ---------------------------------------------------------------------------
const createGeo = () => ({ p: [], n: [], i: [] });

function pushTriOriented(g, ia, ib, ic) {
  const pa = [g.p[ia * 3], g.p[ia * 3 + 1], g.p[ia * 3 + 2]];
  const pb = [g.p[ib * 3], g.p[ib * 3 + 1], g.p[ib * 3 + 2]];
  const pc = [g.p[ic * 3], g.p[ic * 3 + 1], g.p[ic * 3 + 2]];
  const fn = cross(sub(pb, pa), sub(pc, pa));
  const an = [
    g.n[ia * 3] + g.n[ib * 3] + g.n[ic * 3],
    g.n[ia * 3 + 1] + g.n[ib * 3 + 1] + g.n[ic * 3 + 1],
    g.n[ia * 3 + 2] + g.n[ib * 3 + 2] + g.n[ic * 3 + 2],
  ];
  if (dot(fn, an) >= 0) {
    g.i.push(ia, ib, ic);
  } else {
    g.i.push(ia, ic, ib);
  }
}

function addFlatPoly(g, verts, desiredOut = null) {
  if (verts.length < 3) return;
  let n = norm(cross(sub(verts[1], verts[0]), sub(verts[2], verts[0])));
  let list = verts;
  if (desiredOut && dot(n, desiredOut) < 0) {
    list = verts.slice().reverse();
    n = scale(n, -1);
  }
  const base = g.p.length / 3;
  for (const v of list) {
    g.p.push(v[0], v[1], v[2]);
    g.n.push(n[0], n[1], n[2]);
  }
  for (let k = 1; k < list.length - 1; k++) {
    g.i.push(base, base + k, base + k + 1);
  }
}

function makeBox(w, h, d) {
  const x = w / 2, y = h / 2, z = d / 2;
  const g = createGeo();
  const faces = [
    [[[-x, -y, z], [x, -y, z], [x, y, z], [-x, y, z]], [0, 0, 1]],
    [[[x, -y, -z], [-x, -y, -z], [-x, y, -z], [x, y, -z]], [0, 0, -1]],
    [[[x, -y, z], [x, -y, -z], [x, y, -z], [x, y, z]], [1, 0, 0]],
    [[[-x, -y, -z], [-x, -y, z], [-x, y, z], [-x, y, -z]], [-1, 0, 0]],
    [[[-x, y, z], [x, y, z], [x, y, -z], [-x, y, -z]], [0, 1, 0]],
    [[[-x, -y, -z], [x, -y, -z], [x, -y, z], [-x, -y, z]], [0, -1, 0]],
  ];
  for (const [verts, out] of faces) addFlatPoly(g, verts, out);
  return g;
}

function makeTrapezoid(wBot, wTop, h, dBot, dTop = dBot) {
  const xb = wBot / 2, xt = wTop / 2, y = h / 2, zb = dBot / 2, zt = dTop / 2;
  const g = createGeo();
  const B = [[-xb, -y, zb], [xb, -y, zb], [xb, -y, -zb], [-xb, -y, -zb]];
  const T = [[-xt, y, zt], [xt, y, zt], [xt, y, -zt], [-xt, y, -zt]];
  addFlatPoly(g, [B[0], B[1], T[1], T[0]], [0, 0, 1]);
  addFlatPoly(g, [B[1], B[2], T[2], T[1]], [1, 0, 0]);
  addFlatPoly(g, [B[2], B[3], T[3], T[2]], [0, 0, -1]);
  addFlatPoly(g, [B[3], B[0], T[0], T[3]], [-1, 0, 0]);
  addFlatPoly(g, [T[0], T[1], T[2], T[3]], [0, 1, 0]);
  addFlatPoly(g, [B[3], B[2], B[1], B[0]], [0, -1, 0]);
  return g;
}

function makeCylinder(rBot, h, segs = 32, rTop = rBot, caps = true) {
  const g = createGeo();
  const hy = h / 2;
  const slope = (rBot - rTop) / Math.max(h, 1e-6);
  // Smooth side band
  const sideBase = 0;
  for (let i = 0; i <= segs; i++) {
    const a = (TAU * i) / segs;
    const ca = Math.cos(a), sa = Math.sin(a);
    const n = norm([ca, slope, sa]);
    g.p.push(rBot * ca, -hy, rBot * sa);
    g.n.push(n[0], n[1], n[2]);
    g.p.push(rTop * ca, hy, rTop * sa);
    g.n.push(n[0], n[1], n[2]);
  }
  for (let i = 0; i < segs; i++) {
    const b0 = sideBase + i * 2;
    const t0 = b0 + 1;
    const b1 = b0 + 2;
    const t1 = b0 + 3;
    pushTriOriented(g, b0, t0, t1);
    pushTriOriented(g, b0, t1, b1);
  }
  if (caps) {
    const botVerts = [];
    const topVerts = [];
    for (let i = 0; i < segs; i++) {
      const a = (TAU * i) / segs;
      botVerts.push([rBot * Math.cos(a), -hy, rBot * Math.sin(a)]);
      topVerts.push([rTop * Math.cos(a), hy, rTop * Math.sin(a)]);
    }
    if (rBot > 1e-5) addFlatPoly(g, botVerts, [0, -1, 0]);
    if (rTop > 1e-5) addFlatPoly(g, topVerts, [0, 1, 0]);
  }
  return g;
}

function makeHollowRing(rOuter, rInner, h, segs = 48) {
  const g = createGeo();
  const hy = h / 2;
  const outerB = [], outerT = [], innerB = [], innerT = [];
  for (let i = 0; i < segs; i++) {
    const a = (TAU * i) / segs;
    const ca = Math.cos(a), sa = Math.sin(a);
    outerB.push([rOuter * ca, -hy, rOuter * sa]);
    outerT.push([rOuter * ca, hy, rOuter * sa]);
    innerB.push([rInner * ca, -hy, rInner * sa]);
    innerT.push([rInner * ca, hy, rInner * sa]);
  }
  for (let i = 0; i < segs; i++) {
    const k = (i + 1) % segs;
    const midA = (TAU * (i + 0.5)) / segs;
    const radOut = [Math.cos(midA), 0, Math.sin(midA)];
    const radIn = [-Math.cos(midA), 0, -Math.sin(midA)];
    addFlatPoly(g, [outerB[i], outerT[i], outerT[k], outerB[k]], radOut);
    addFlatPoly(g, [innerB[k], innerT[k], innerT[i], innerB[i]], radIn);
    addFlatPoly(g, [innerT[i], outerT[i], outerT[k], innerT[k]], [0, 1, 0]);
    addFlatPoly(g, [outerB[i], innerB[i], innerB[k], outerB[k]], [0, -1, 0]);
  }
  return g;
}

function makeTorus(R, r, uSegs = 72, vSegs = 14) {
  const g = createGeo();
  for (let i = 0; i < uSegs; i++) {
    const u = (TAU * i) / uSegs;
    const cu = Math.cos(u), su = Math.sin(u);
    for (let j = 0; j < vSegs; j++) {
      const v = (TAU * j) / vSegs;
      const cv = Math.cos(v), sv = Math.sin(v);
      const rad = R + r * cv;
      g.p.push(rad * cu, r * sv, rad * su);
      g.n.push(cv * cu, sv, cv * su);
    }
  }
  for (let i = 0; i < uSegs; i++) {
    const ni = (i + 1) % uSegs;
    for (let j = 0; j < vSegs; j++) {
      const nj = (j + 1) % vSegs;
      const a = i * vSegs + j;
      const b = ni * vSegs + j;
      const c = ni * vSegs + nj;
      const d = i * vSegs + nj;
      pushTriOriented(g, a, c, b);
      pushTriOriented(g, a, d, c);
    }
  }
  return g;
}

function makeSphere(r, latSegs = 16, lonSegs = 28) {
  const g = createGeo();
  for (let y = 0; y <= latSegs; y++) {
    const v = (Math.PI * y) / latSegs;
    const sv = Math.sin(v), cv = Math.cos(v);
    for (let x = 0; x <= lonSegs; x++) {
      const u = (TAU * x) / lonSegs;
      const nx = sv * Math.cos(u);
      const ny = cv;
      const nz = sv * Math.sin(u);
      g.p.push(r * nx, r * ny, r * nz);
      g.n.push(nx, ny, nz);
    }
  }
  const ringLen = lonSegs + 1;
  for (let y = 0; y < latSegs; y++) {
    for (let x = 0; x < lonSegs; x++) {
      const a = y * ringLen + x;
      const b = a + ringLen;
      const c = b + 1;
      const d = a + 1;
      if (y > 0) pushTriOriented(g, a, b, d);
      if (y < latSegs - 1) pushTriOriented(g, d, b, c);
    }
  }
  return g;
}

function makeOcta(rx, ry = rx, rz = rx) {
  const g = createGeo();
  const top = [0, ry, 0], bot = [0, -ry, 0];
  const eq = [[rx, 0, 0], [0, 0, rz], [-rx, 0, 0], [0, 0, -rz]];
  for (let j = 0; j < 4; j++) {
    const k = (j + 1) % 4;
    const midUp = norm(add(add(top, eq[j]), eq[k]));
    const midDn = norm(add(add(bot, eq[j]), eq[k]));
    addFlatPoly(g, [top, eq[k], eq[j]], midUp);
    addFlatPoly(g, [bot, eq[j], eq[k]], midDn);
  }
  return g;
}

function makeTube(points, radiusFn, radialSegs = 12, capEnds = true) {
  const g = createGeo();
  const m = points.length;
  if (m < 2) return g;
  const tangents = [];
  for (let k = 0; k < m; k++) {
    const prev = points[Math.max(0, k - 1)];
    const next = points[Math.min(m - 1, k + 1)];
    tangents.push(norm(sub(next, prev)));
  }
  // Parallel transport frame to avoid twist artifacts
  let ref = Math.abs(tangents[0][1]) < 0.9 ? [0, 1, 0] : [1, 0, 0];
  let binorm = norm(cross(tangents[0], ref));
  let normal = norm(cross(binorm, tangents[0]));
  const frames = [{ n: normal, b: binorm }];
  for (let k = 1; k < m; k++) {
    const tPrev = tangents[k - 1];
    const tCur = tangents[k];
    const axis = cross(tPrev, tCur);
    const sinA = Math.hypot(axis[0], axis[1], axis[2]);
    if (sinA > 1e-6) {
      const u = scale(axis, 1 / sinA);
      const cosA = Math.max(-1, Math.min(1, dot(tPrev, tCur)));
      const rotVec = (v) => {
        const uxv = cross(u, v);
        const udotv = dot(u, v);
        return [
          v[0] * cosA + uxv[0] * sinA + u[0] * udotv * (1 - cosA),
          v[1] * cosA + uxv[1] * sinA + u[1] * udotv * (1 - cosA),
          v[2] * cosA + uxv[2] * sinA + u[2] * udotv * (1 - cosA),
        ];
      };
      normal = norm(rotVec(normal));
    }
    binorm = norm(cross(tCur, normal));
    normal = norm(cross(binorm, tCur));
    frames.push({ n: normal, b: binorm });
  }
  for (let k = 0; k < m; k++) {
    const pt = points[k];
    const r = typeof radiusFn === 'function' ? radiusFn(k / (m - 1)) : radiusFn;
    const { n, b } = frames[k];
    for (let j = 0; j < radialSegs; j++) {
      const a = (TAU * j) / radialSegs;
      const ca = Math.cos(a), sa = Math.sin(a);
      const dir = [n[0] * ca + b[0] * sa, n[1] * ca + b[1] * sa, n[2] * ca + b[2] * sa];
      g.p.push(pt[0] + dir[0] * r, pt[1] + dir[1] * r, pt[2] + dir[2] * r);
      g.n.push(dir[0], dir[1], dir[2]);
    }
  }
  for (let k = 0; k < m - 1; k++) {
    for (let j = 0; j < radialSegs; j++) {
      const nj = (j + 1) % radialSegs;
      const a = k * radialSegs + j;
      const b = (k + 1) * radialSegs + j;
      const c = (k + 1) * radialSegs + nj;
      const d = k * radialSegs + nj;
      pushTriOriented(g, a, b, c);
      pushTriOriented(g, a, c, d);
    }
  }
  if (capEnds) {
    const startRing = [], endRing = [];
    for (let j = 0; j < radialSegs; j++) {
      const i0 = j * 3;
      startRing.push([g.p[i0], g.p[i0 + 1], g.p[i0 + 2]]);
      const i1 = ((m - 1) * radialSegs + j) * 3;
      endRing.push([g.p[i1], g.p[i1 + 1], g.p[i1 + 2]]);
    }
    addFlatPoly(g, startRing, scale(tangents[0], -1));
    addFlatPoly(g, endRing, tangents[m - 1]);
  }
  return g;
}

function makeStrut(p0, p1, r, segs = 12) {
  return makeTube([p0, p1], r, segs, true);
}

function makeLathe(profile, segs = 36) {
  // profile: [[r, y], ...] from bottom to top
  const g = createGeo();
  const m = profile.length;
  for (let k = 0; k < m; k++) {
    const [r, y] = profile[k];
    const prev = profile[Math.max(0, k - 1)];
    const next = profile[Math.min(m - 1, k + 1)];
    const dr = next[0] - prev[0];
    const dy = next[1] - prev[1];
    // outward normal in (r, y) plane: (dy, -dr)
    const nl = Math.hypot(dy, dr) || 1;
    const nr = dy / nl, ny = -dr / nl;
    for (let i = 0; i < segs; i++) {
      const a = (TAU * i) / segs;
      const ca = Math.cos(a), sa = Math.sin(a);
      g.p.push(r * ca, y, r * sa);
      g.n.push(nr * ca, ny, nr * sa);
    }
  }
  for (let k = 0; k < m - 1; k++) {
    for (let i = 0; i < segs; i++) {
      const ni = (i + 1) % segs;
      const a = k * segs + i;
      const b = (k + 1) * segs + i;
      const c = (k + 1) * segs + ni;
      const d = k * segs + ni;
      pushTriOriented(g, a, b, c);
      pushTriOriented(g, a, c, d);
    }
  }
  return g;
}

// ---------------------------------------------------------------------------
// Scene Builder Helper
// ---------------------------------------------------------------------------
function createSceneBuilder(name, materials) {
  const nodes = [];
  function addNode(nodeName) {
    const node = { name: nodeName, p: [], n: [], m: materials.map(() => []) };
    nodes.push(node);
    return nodes.length - 1;
  }
  function put(nodeIdx, matIdx, g, t = [0, 0, 0], r = [0, 0, 0], s = [1, 1, 1]) {
    const N = nodes[nodeIdx];
    const offset = N.p.length / 3;
    for (let j = 0; j < g.p.length; j += 3) {
      const sp = [g.p[j] * s[0], g.p[j + 1] * s[1], g.p[j + 2] * s[2]];
      const q = rotXYZ(sp, r);
      const sn = [g.n[j] / (s[0] || 1), g.n[j + 1] / (s[1] || 1), g.n[j + 2] / (s[2] || 1)];
      const n = norm(rotXYZ(sn, r));
      N.p.push(q[0] + t[0], q[1] + t[1], q[2] + t[2]);
      N.n.push(n[0], n[1], n[2]);
    }
    const bucket = N.m[matIdx];
    for (let k = 0; k < g.i.length; k++) {
      bucket.push(g.i[k] + offset);
    }
  }
  return { name, materials, nodes, addNode, put };
}

// ---------------------------------------------------------------------------
// MODEL 1: 赛博义眼核心 // OPTIC MATRIX K-09
// ---------------------------------------------------------------------------
function buildCyberEyeCore() {
  const materials = [
    { name: 'Obsidian Titanium Chassis', pbrMetallicRoughness: { baseColorFactor: [0.08, 0.11, 0.17, 1], metallicFactor: 0.86, roughnessFactor: 0.28 } },
    { name: 'Optic Cyan Iris Emissive', pbrMetallicRoughness: { baseColorFactor: [0.02, 0.96, 1.0, 1], metallicFactor: 0.15, roughnessFactor: 0.12 }, emissiveFactor: [0.0, 0.96, 1.0] },
    { name: 'Crimson Laser Sensor Emissive', pbrMetallicRoughness: { baseColorFactor: [1.0, 0.14, 0.45, 1], metallicFactor: 0.2, roughnessFactor: 0.14 }, emissiveFactor: [1.0, 0.12, 0.44] },
    { name: 'Forged Rose-Gold Gimbal', pbrMetallicRoughness: { baseColorFactor: [0.98, 0.72, 0.26, 1], metallicFactor: 0.94, roughnessFactor: 0.19 } },
    { name: 'Gunmetal Optical Shutter', pbrMetallicRoughness: { baseColorFactor: [0.18, 0.23, 0.31, 1], metallicFactor: 0.90, roughnessFactor: 0.22 } },
  ];
  const sc = createSceneBuilder('OPTIC MATRIX K-09 // 赛博义眼核心', materials);
  const nChassis = sc.addNode('Optic Chassis & Neural Cables');
  const nIris = sc.addNode('Quantum Iris & Aperture Core');
  const nOuterGimbal = sc.addNode('Outer Gold Calibration Gimbal');
  const nInnerGimbal = sc.addNode('Inner Counter-Gyroscope Ring');

  // Optical barrel aligned along +Z (facing viewer). Use rotX = PI/2 to align cylinder/lathe Y -> +Z.
  const toZ = [Math.PI / 2, 0, 0];

  // Layered stepped spherical-barrel optic housing
  const barrelProfile = [
    [0.42, -0.82],
    [0.64, -0.74],
    [0.84, -0.52],
    [0.94, -0.18],
    [0.96, 0.18],
    [0.89, 0.38],
    [0.84, 0.46],
    [0.74, 0.48],
    [0.66, 0.34],
    [0.54, 0.26],
  ];
  sc.put(nChassis, 0, makeLathe(barrelProfile, 48), [0, 0, 0], toZ);
  // Inner concave pupil housing backing
  sc.put(nChassis, 0, makeCylinder(0.55, 0.18, 36, 0.48), [0, 0, 0.12], toZ);
  // Front metallic bezel ring & chamfered guard
  sc.put(nChassis, 4, makeHollowRing(0.95, 0.77, 0.13, 48), [0, 0, 0.42], toZ);
  sc.put(nChassis, 3, makeHollowRing(0.86, 0.80, 0.05, 48), [0, 0, 0.49], toZ);
  sc.put(nChassis, 0, makeHollowRing(0.99, 0.91, 0.24, 36), [0, 0, -0.05], toZ);

  // 16 precision radial cooling ribs around chassis perimeter
  for (let k = 0; k < 16; k++) {
    const a = (TAU * k) / 16;
    const cx = Math.cos(a) * 0.96;
    const cy = Math.sin(a) * 0.96;
    sc.put(nChassis, k % 2 === 0 ? 4 : 0, makeBox(0.08, 0.055, 0.56), [cx, cy, 0.06], [0, 0, a]);
    if (k % 4 === 0) {
      sc.put(nChassis, 3, makeBox(0.11, 0.075, 0.16), [Math.cos(a) * 0.99, Math.sin(a) * 0.99, 0.28], [0, 0, a]);
      sc.put(nChassis, 2, makeBox(0.035, 0.025, 0.22), [Math.cos(a) * 1.03, Math.sin(a) * 1.03, 0.02], [0, 0, a]);
    }
  }

  // Outer multi-layer optical shutter blades (12 overlapping metallic blades)
  for (let k = 0; k < 12; k++) {
    const a = (TAU * k) / 12;
    const rMid = 0.65;
    const px = Math.cos(a) * rMid;
    const py = Math.sin(a) * rMid;
    sc.put(nChassis, 4, makeTrapezoid(0.28, 0.16, 0.24, 0.028, 0.02), [px, py, 0.42 + (k % 2) * 0.014], [0.16, 0, a + 0.55]);
    // Inner secondary micro-shutter blades
    const rIn = 0.48;
    sc.put(nIris, 4, makeTrapezoid(0.18, 0.09, 0.18, 0.022, 0.015), [Math.cos(a + 0.14) * rIn, Math.sin(a + 0.14) * rIn, 0.36], [-0.12, 0, a + 0.92]);
  }

  // Glowing Cyan Iris Rings + 36 radial photonic filaments + central laser focal core
  sc.put(nIris, 1, makeTorus(0.57, 0.024, 64, 12), [0, 0, 0.44], toZ);
  sc.put(nIris, 1, makeTorus(0.39, 0.020, 56, 12), [0, 0, 0.40], toZ);
  sc.put(nIris, 3, makeTorus(0.48, 0.012, 56, 10), [0, 0, 0.42], toZ);
  sc.put(nIris, 2, makeTorus(0.24, 0.015, 48, 10), [0, 0, 0.37], toZ);
  // Radial luminous iris lamellae
  for (let k = 0; k < 36; k++) {
    const a = (TAU * k) / 36;
    const isMajor = k % 3 === 0;
    const r = isMajor ? 0.46 : 0.47;
    const len = isMajor ? 0.20 : 0.14;
    sc.put(nIris, isMajor ? 1 : 3, makeBox(len, isMajor ? 0.018 : 0.011, 0.018), [Math.cos(a) * r, Math.sin(a) * r, 0.41], [0, 0, a]);
  }
  // Central optic focal lens dome & inner crimson micro-octahedron sensor
  sc.put(nIris, 1, makeSphere(0.16, 14, 24), [0, 0, 0.34], [0, 0, 0], [1, 1, 0.42]);
  sc.put(nIris, 2, makeOcta(0.085, 0.085, 0.14), [0, 0, 0.42]);
  sc.put(nIris, 3, makeTorus(0.14, 0.011, 36, 8), [0, 0, 0.45], toZ);

  // Rear Neural Optical Cable Loom (16 curved fiber bundles trailing backward along -Z)
  for (let k = 0; k < 16; k++) {
    const a = (TAU * k) / 16;
    const layer = k % 2;
    const rStart = layer === 0 ? 0.36 : 0.56;
    const spread = layer === 0 ? 0.72 : 1.02;
    const lenZ = layer === 0 ? 1.55 : 1.38;
    const pts = [];
    const steps = 14;
    for (let s = 0; s <= steps; s++) {
      const t = s / steps;
      const sway = Math.sin(t * Math.PI * 1.4 + k * 0.7) * 0.09 * t;
      const rad = rStart + (spread - rStart) * Math.pow(t, 1.35);
      const ang = a + sway;
      const z = -0.64 - t * lenZ;
      const droop = -0.22 * t * t;
      pts.push([Math.cos(ang) * rad, Math.sin(ang) * rad + droop, z]);
    }
    const baseRad = layer === 0 ? 0.042 : 0.032;
    sc.put(nChassis, 0, makeTube(pts, (t) => baseRad * (1 - 0.25 * t), 10, true));
    // Metallic collar rings along cables
    for (const idx of [3, 8, 12]) {
      const p0 = pts[idx], p1 = pts[idx + 1];
      const dir = norm(sub(p1, p0));
      sc.put(nChassis, idx === 12 ? (layer === 0 ? 1 : 2) : 3, makeTube([p0, add(p0, scale(dir, 0.075))], baseRad * 1.36, 10, true));
    }
    // Luminous neural terminal plug at end of each cable
    const tip = pts[pts.length - 1];
    sc.put(nChassis, layer === 0 ? 1 : 2, makeOcta(0.055), tip);
  }
  // Rear neural manifold collar
  sc.put(nChassis, 4, makeCylinder(0.64, 0.22, 24, 0.50), [0, 0, -0.78], toZ);
  sc.put(nChassis, 3, makeTorus(0.58, 0.026, 48, 10), [0, 0, -0.70], toZ);

  // Outer Rose-Gold Calibration Gyroscope Ring (tilted around core)
  const gTilt1 = [0.28, 0.0, 0.34];
  sc.put(nOuterGimbal, 3, makeTorus(1.34, 0.036, 80, 12), [0, 0, 0.05], gTilt1);
  sc.put(nOuterGimbal, 0, makeTorus(1.42, 0.020, 80, 10), [0, 0, 0.05], gTilt1);
  for (let k = 0; k < 24; k++) {
    const a = (TAU * k) / 24;
    const localP = [1.34 * Math.cos(a), 0, 1.34 * Math.sin(a)];
    const wp = add([0, 0, 0.05], rotXYZ(localP, gTilt1));
    if (k % 6 === 0) {
      sc.put(nOuterGimbal, 3, makeBox(0.11, 0.11, 0.14), wp, gTilt1);
      sc.put(nOuterGimbal, 1, makeOcta(0.055), add(wp, rotXYZ([0, 0.09, 0], gTilt1)));
    } else {
      sc.put(nOuterGimbal, 4, makeBox(0.025, 0.065, 0.045), wp, gTilt1);
    }
  }

  // Inner Counter-Rotating Calibration Gimbal with Crimson Laser Beacons
  const gTilt2 = [1.18, 0.22, -0.45];
  sc.put(nInnerGimbal, 3, makeTorus(1.14, 0.026, 72, 10), [0, 0, 0.10], gTilt2);
  sc.put(nInnerGimbal, 1, makeTorus(1.18, 0.010, 72, 8), [0, 0, 0.10], gTilt2);
  for (let k = 0; k < 8; k++) {
    const a = (TAU * k) / 8;
    const wp = add([0, 0, 0.10], rotXYZ([1.14 * Math.cos(a), 0, 1.14 * Math.sin(a)], gTilt2));
    sc.put(nInnerGimbal, k % 2 === 0 ? 2 : 3, makeOcta(k % 2 === 0 ? 0.052 : 0.038), wp);
  }

  const animations = buildTurntableAnimation('Optic Calibration 12s Loop', 12, [
    { node: nIris, type: 'rot', axis: [0, 0, 1], turns: 1 },
    { node: nOuterGimbal, type: 'rot', axis: [0.15, 1, 0.2], turns: 1 },
    { node: nInnerGimbal, type: 'rot', axis: [0.8, 0.25, -0.5], turns: -1 },
    { node: nChassis, type: 'bob', amp: 0.035 },
  ]);

  return {
    slug: 'cyber-eye-core',
    title: '赛博义眼核心 // OPTIC MATRIX K-09',
    scene: sc,
    animations,
    posterConfig: {
      cameraPos: [2.75, 0.98, 3.65],
      target: [-0.14, -0.02, -0.18],
      fovDeg: 36,
      bgTop: [0.015, 0.032, 0.065],
      bgBot: [0.006, 0.012, 0.028],
      glowColorA: [0.0, 0.85, 1.0],
      glowColorB: [1.0, 0.25, 0.45],
      rimColor: [0.0, 0.95, 1.0],
      keyColor: [1.0, 0.95, 0.88],
      fillColor: [0.95, 0.55, 0.18],
      gridColor: [0.0, 0.68, 0.85],
    },
  };
}

// ---------------------------------------------------------------------------
// MODEL 2: 神经双螺旋 // QUANTUM SYNAPSE
// ---------------------------------------------------------------------------
function buildNeuralHelix() {
  const materials = [
    { name: 'Carbon Bio-Armor Backbone', pbrMetallicRoughness: { baseColorFactor: [0.08, 0.10, 0.16, 1], metallicFactor: 0.82, roughnessFactor: 0.28 } },
    { name: 'Quantum Cyan Synapse Emissive', pbrMetallicRoughness: { baseColorFactor: [0.0, 0.96, 1.0, 1], metallicFactor: 0.15, roughnessFactor: 0.12 }, emissiveFactor: [0.0, 0.95, 1.0] },
    { name: 'Magenta Genome Pulse Emissive', pbrMetallicRoughness: { baseColorFactor: [1.0, 0.16, 0.65, 1], metallicFactor: 0.18, roughnessFactor: 0.14 }, emissiveFactor: [1.0, 0.14, 0.62] },
    { name: 'Champagne Gold Coupler', pbrMetallicRoughness: { baseColorFactor: [0.96, 0.78, 0.30, 1], metallicFactor: 0.93, roughnessFactor: 0.20 } },
    { name: 'Obsidian Crystal Lattice', pbrMetallicRoughness: { baseColorFactor: [0.15, 0.22, 0.34, 1], metallicFactor: 0.88, roughnessFactor: 0.18 } },
  ];
  const sc = createSceneBuilder('QUANTUM SYNAPSE // 神经双螺旋', materials);
  const nHelix = sc.addNode('Quantum Double Helix');
  const nCrystals = sc.addNode('Floating Synapse Crystals');
  const nMainScan = sc.addNode('Equatorial Scanner Halo');
  const nPolarScan = sc.addNode('Inclined Telemetry Orbits');

  const H = 3.05;
  const R = 0.62;
  const turns = 1.65;
  const strandSteps = 68;

  // Dual DNA backbones (primary armor tubes + secondary parallel emissive micro-vein)
  for (let s = 0; s < 2; s++) {
    const phase = s * Math.PI;
    const ptsMain = [];
    const ptsVein = [];
    for (let k = 0; k <= strandSteps; k++) {
      const t = k / strandSteps;
      const y = (t - 0.5) * H;
      const a = t * TAU * turns + phase;
      const rad = R * (0.92 + 0.10 * Math.sin(t * Math.PI));
      ptsMain.push([Math.cos(a) * rad, y, Math.sin(a) * rad]);
      ptsVein.push([Math.cos(a) * (rad + 0.085), y, Math.sin(a) * (rad + 0.085)]);
    }
    sc.put(nHelix, 0, makeTube(ptsMain, 0.068, 10, true));
    sc.put(nHelix, s === 0 ? 1 : 2, makeTube(ptsVein, 0.020, 8, true));
  }

  // 20 luminous Cyan/Magenta horizontal Base-Pair Bridges with golden central quantum couplers
  const bridges = 20;
  for (let b = 0; b < bridges; b++) {
    const t = (b + 0.5) / bridges;
    const y = (t - 0.5) * (H * 0.90);
    const a = t * TAU * turns;
    const rad = R * (0.92 + 0.10 * Math.sin(t * Math.PI));
    const pA = [Math.cos(a) * rad, y, Math.sin(a) * rad];
    const pB = [-Math.cos(a) * rad, y, -Math.sin(a) * rad];
    const mid = [0, y, 0];
    const pMidA = [pA[0] * 0.20, y, pA[2] * 0.20];
    const pMidB = [pB[0] * 0.20, y, pB[2] * 0.20];
    const leftMat = b % 2 === 0 ? 1 : 2;
    const rightMat = b % 2 === 0 ? 2 : 1;

    // Strand socket collars
    sc.put(nHelix, 3, makeSphere(0.088, 8, 12), pA);
    sc.put(nHelix, 3, makeSphere(0.088, 8, 12), pB);
    // Horizontal luminous base pair half-bridges
    sc.put(nHelix, leftMat, makeStrut(pA, pMidA, 0.026, 8));
    sc.put(nHelix, rightMat, makeStrut(pB, pMidB, 0.026, 8));
    // Central hydrogen-bond quantum node
    sc.put(nHelix, 3, makeTorus(0.082, 0.014, 18, 6), mid, [Math.PI / 2, a, 0]);
    sc.put(nHelix, b % 2 === 0 ? 1 : 2, makeOcta(0.052), mid, [0, a, 0]);
  }

  // End quantum anchor caps at top and bottom of helix spine
  for (const sy of [-1, 1]) {
    const y = sy * (H * 0.52);
    sc.put(nHelix, 4, makeCylinder(0.32, 0.08, 24, 0.20), [0, y, 0]);
    sc.put(nHelix, 3, makeTorus(0.36, 0.018, 48, 10), [0, y, 0]);
    sc.put(nHelix, sy > 0 ? 1 : 2, makeOcta(0.11, 0.18, 0.11), [0, y + sy * 0.16, 0]);
  }

  // 28 Floating Synapse Crystal Nodes orbiting helix in golden-angle phyllotaxis
  const goldenAngle = 2.399963229728653;
  for (let k = 0; k < 28; k++) {
    const t = (k + 0.5) / 28;
    const y = (t - 0.5) * 2.85;
    const a = k * goldenAngle;
    const rad = 0.96 + 0.34 * ((k * 7) % 5) / 4;
    const pos = [Math.cos(a) * rad, y, Math.sin(a) * rad];
    const sz = 0.048 + (k % 3) * 0.022;
    const mat = k % 3 === 0 ? 1 : (k % 3 === 1 ? 2 : 4);
    sc.put(nCrystals, mat, makeOcta(sz, sz * 1.45, sz), pos, [k * 0.4, a, k * 0.25]);
    if (k % 2 === 0) {
      sc.put(nCrystals, 3, makeTorus(sz * 1.75, 0.008, 24, 6), pos, [0.55, a, 0.35]);
    }
    // Delicate photonic synapse tether towards core
    if (k % 3 !== 2) {
      const anchor = [Math.cos(a) * 0.62, y, Math.sin(a) * 0.62];
      sc.put(nCrystals, k % 2 === 0 ? 1 : 2, makeStrut(anchor, pos, 0.006, 6));
    }
  }

  // Equatorial Orbital Scanner Ring with 36 telemetry ticks & 4 optical scanner pods
  const scanTilt = [0.22, 0, -0.14];
  sc.put(nMainScan, 3, makeTorus(1.42, 0.028, 96, 12), [0, 0, 0], scanTilt);
  sc.put(nMainScan, 1, makeTorus(1.36, 0.012, 96, 8), [0, 0, 0], scanTilt);
  for (let k = 0; k < 36; k++) {
    const a = (TAU * k) / 36;
    const q = rotXYZ([1.42 * Math.cos(a), 0, 1.42 * Math.sin(a)], scanTilt);
    if (k % 9 === 0) {
      sc.put(nMainScan, 0, makeBox(0.14, 0.12, 0.14), q, scanTilt);
      sc.put(nMainScan, 2, makeOcta(0.062), add(q, rotXYZ([0, 0.10, 0], scanTilt)));
    } else {
      sc.put(nMainScan, 4, makeBox(0.022, 0.055, 0.032), q, scanTilt);
    }
  }

  // Upper & lower counter-tilted telemetry scanning rings
  for (const [yOff, tilt, mat] of [[0.92, [0.42, 0.1, 0.28], 1], [-0.92, [-0.42, -0.1, 0.24], 2]]) {
    sc.put(nPolarScan, 4, makeTorus(1.16, 0.020, 72, 10), [0, yOff, 0], tilt);
    sc.put(nPolarScan, mat, makeTorus(1.12, 0.011, 72, 8), [0, yOff, 0], tilt);
    for (let k = 0; k < 12; k++) {
      const a = (TAU * k) / 12;
      const q = add([0, yOff, 0], rotXYZ([1.16 * Math.cos(a), 0, 1.16 * Math.sin(a)], tilt));
      sc.put(nPolarScan, 3, makeOcta(0.032), q);
    }
  }

  const animations = buildTurntableAnimation('Quantum Synapse 12s Cycle', 12, [
    { node: nHelix, type: 'rot', axis: [0, 1, 0], turns: 1 },
    { node: nCrystals, type: 'bob', amp: 0.06 },
    { node: nMainScan, type: 'rot', axis: [0, 1, 0], turns: -1 },
    { node: nPolarScan, type: 'rot', axis: [0, 1, 0], turns: 1 },
  ]);

  return {
    slug: 'neural-helix',
    title: '神经双螺旋 // QUANTUM SYNAPSE',
    scene: sc,
    animations,
    posterConfig: {
      cameraPos: [3.35, 1.05, 4.55],
      target: [0, 0.0, 0],
      fovDeg: 38,
      bgTop: [0.020, 0.018, 0.062],
      bgBot: [0.006, 0.012, 0.028],
      glowColorA: [0.0, 0.90, 1.0],
      glowColorB: [1.0, 0.15, 0.68],
      rimColor: [1.0, 0.25, 0.72],
      keyColor: [0.90, 0.96, 1.0],
      fillColor: [0.0, 0.75, 0.95],
      gridColor: [0.42, 0.25, 0.85],
    },
  };
}

// ---------------------------------------------------------------------------
// MODEL 3: 维度超立方体 // HYPERCUBE ARCHIVE
// ---------------------------------------------------------------------------
function buildHoloTesseract() {
  const materials = [
    { name: 'Void Obsidian Frame', pbrMetallicRoughness: { baseColorFactor: [0.07, 0.09, 0.15, 1], metallicFactor: 0.85, roughnessFactor: 0.26 } },
    { name: 'Hyper-Cyan Conduit Emissive', pbrMetallicRoughness: { baseColorFactor: [0.0, 0.96, 1.0, 1], metallicFactor: 0.15, roughnessFactor: 0.12 }, emissiveFactor: [0.0, 0.96, 1.0] },
    { name: 'Singularity Magenta Emissive', pbrMetallicRoughness: { baseColorFactor: [1.0, 0.15, 0.58, 1], metallicFactor: 0.18, roughnessFactor: 0.14 }, emissiveFactor: [1.0, 0.14, 0.56] },
    { name: 'Gilded Tesseract Trim', pbrMetallicRoughness: { baseColorFactor: [0.96, 0.77, 0.26, 1], metallicFactor: 0.94, roughnessFactor: 0.18 } },
    { name: 'Deep Slate Alloy', pbrMetallicRoughness: { baseColorFactor: [0.16, 0.20, 0.29, 1], metallicFactor: 0.88, roughnessFactor: 0.24 } },
  ];
  const sc = createSceneBuilder('HYPERCUBE ARCHIVE // 维度超立方体', materials);
  const nLattice = sc.addNode('Nested 4D Hypercube Lattice');
  const nCounterCage = sc.addNode('Counter-Rotating Dimensional Cage');
  const nSingularity = sc.addNode('Central Octahedron Singularity');
  const nAstrolabe = sc.addNode('Outer Holographic Meridian Rings');

  // Helper to build 8 cube corners and 12 edges
  const cubeVerts = (half) => {
    const out = [];
    for (const sx of [-1, 1]) for (const sy of [-1, 1]) for (const sz of [-1, 1]) {
      out.push([sx * half, sy * half, sz * half]);
    }
    return out;
  };
  const cubeEdges = (verts) => {
    const edges = [];
    for (let a = 0; a < 8; a++) {
      for (let b = a + 1; b < 8; b++) {
        let diff = 0;
        if (verts[a][0] !== verts[b][0]) diff++;
        if (verts[a][1] !== verts[b][1]) diff++;
        if (verts[a][2] !== verts[b][2]) diff++;
        if (diff === 1) edges.push([verts[a], verts[b]]);
      }
    }
    return edges;
  };

  // Tilt the 4D hypercube into an iconic isometric-diamond pose
  const tPose = [0.46, 0.62, 0.24];
  const xform = (v) => rotXYZ(v, tPose);

  const outerV = cubeVerts(0.96).map(xform);
  const innerV = cubeVerts(0.48).map(xform);
  const outerE = cubeEdges(cubeVerts(0.96)).map(([a, b]) => [xform(a), xform(b)]);
  const innerE = cubeEdges(cubeVerts(0.48)).map(([a, b]) => [xform(a), xform(b)]);

  // Outer hypercube heavy struts + inner glowing trim strips
  for (const [p0, p1] of outerE) {
    sc.put(nLattice, 0, makeStrut(p0, p1, 0.052, 10));
    // Parallel golden trim rail slightly inset toward center
    const q0 = scale(p0, 0.94), q1 = scale(p1, 0.94);
    sc.put(nLattice, 3, makeStrut(q0, q1, 0.017, 8));
    // Mid-beam cyan telemetry accent block
    const mid = scale(add(p0, p1), 0.5);
    sc.put(nLattice, 1, makeOcta(0.052), mid);
  }
  // Outer 8 corner armored anchor nodes
  for (const v of outerV) {
    sc.put(nLattice, 4, makeOcta(0.14), v, tPose);
    sc.put(nLattice, 3, makeTorus(0.155, 0.018, 28, 8), v, tPose);
    sc.put(nLattice, 1, makeSphere(0.068, 10, 14), v);
  }

  // Inner hypercube gilded + cyan luminous frame
  for (const [p0, p1] of innerE) {
    sc.put(nLattice, 3, makeStrut(p0, p1, 0.028, 10));
    sc.put(nLattice, 1, makeStrut(scale(p0, 0.95), scale(p1, 0.95), 0.014, 8));
  }
  for (const v of innerV) {
    sc.put(nLattice, 1, makeOcta(0.088), v, tPose);
    sc.put(nLattice, 3, makeSphere(0.052, 8, 12), v);
  }

  // 8 Diagonal 4D Tesseract Projection Beams linking outer[k] <-> inner[k]
  for (let k = 0; k < 8; k++) {
    const pOut = outerV[k];
    const pIn = innerV[k];
    sc.put(nLattice, k % 2 === 0 ? 2 : 1, makeStrut(pOut, pIn, 0.024, 10));
    // 3 gilded phase-lock collars spaced along each diagonal projection beam
    for (const frac of [0.26, 0.50, 0.74]) {
      const c = add(scale(pIn, 1 - frac), scale(pOut, frac));
      const dir = norm(sub(pOut, pIn));
      const pA = add(c, scale(dir, -0.024));
      const pB = add(c, scale(dir, 0.024));
      sc.put(nLattice, 3, makeTube([pA, pB], 0.056, 12, true));
    }
  }

  // Counter-rotating dual-axis inner dimensional wireframe cage
  const cageV = cubeVerts(0.32);
  const cageE = cubeEdges(cageV);
  for (const [p0, p1] of cageE) {
    sc.put(nCounterCage, 2, makeStrut(p0, p1, 0.015, 8));
  }
  sc.put(nCounterCage, 3, makeTorus(0.41, 0.012, 48, 8), [0, 0, 0], [Math.PI / 4, 0, Math.PI / 4]);
  sc.put(nCounterCage, 1, makeTorus(0.41, 0.010, 48, 8), [0, 0, 0], [-Math.PI / 4, 0, Math.PI / 4]);

  // Central Levitating Octahedron Singularity Core
  sc.put(nSingularity, 1, makeOcta(0.24, 0.28, 0.24));
  sc.put(nSingularity, 2, makeOcta(0.18, 0.18, 0.18), [0, 0, 0], [0, Math.PI / 4, 0]);
  sc.put(nSingularity, 3, makeTorus(0.29, 0.014, 48, 8), [0, 0, 0], [0.6, 0.2, 0.4]);
  sc.put(nSingularity, 2, makeTorus(0.33, 0.010, 48, 8), [0, 0, 0], [-0.5, 0.8, 0.3]);

  // Outer Holographic Meridian Calibration Rings
  sc.put(nAstrolabe, 4, makeTorus(1.64, 0.022, 96, 10), [0, 0, 0], [0.18, 0, -0.14]);
  sc.put(nAstrolabe, 1, makeTorus(1.58, 0.011, 96, 8), [0, 0, 0], [0.18, 0, -0.14]);
  for (let k = 0; k < 16; k++) {
    const a = (TAU * k) / 16;
    const wp = rotXYZ([1.64 * Math.cos(a), 0, 1.64 * Math.sin(a)], [0.18, 0, -0.14]);
    sc.put(nAstrolabe, k % 4 === 0 ? 2 : 3, makeOcta(k % 4 === 0 ? 0.048 : 0.024), wp);
  }

  const animations = buildTurntableAnimation('Tesseract Dual-Axis 12s Loop', 12, [
    { node: nLattice, type: 'rot', axis: [0.22, 1.0, 0.18], turns: 1 },
    { node: nCounterCage, type: 'rot', axis: [-0.45, 0.85, 0.35], turns: -1 },
    { node: nSingularity, type: 'rot', axis: [0.3, -1.0, 0.4], turns: 2 },
    { node: nAstrolabe, type: 'rot', axis: [0, 1, 0], turns: -1 },
  ]);

  return {
    slug: 'holo-tesseract',
    title: '维度超立方体 // HYPERCUBE ARCHIVE',
    scene: sc,
    animations,
    posterConfig: {
      cameraPos: [3.05, 1.55, 4.25],
      target: [0, 0, 0],
      fovDeg: 38,
      bgTop: [0.012, 0.022, 0.058],
      bgBot: [0.005, 0.010, 0.024],
      glowColorA: [0.0, 0.92, 1.0],
      glowColorB: [1.0, 0.14, 0.58],
      rimColor: [0.0, 0.95, 1.0],
      keyColor: [0.94, 0.97, 1.0],
      fillColor: [0.98, 0.35, 0.72],
      gridColor: [0.0, 0.75, 0.95],
    },
  };
}

// ---------------------------------------------------------------------------
// MODEL 4: 赤霄聚变炉 // MECHA CORE MK-IX
// ---------------------------------------------------------------------------
function buildMechaReactor() {
  const materials = [
    { name: 'Heavy Mecha Tungsten Armor', pbrMetallicRoughness: { baseColorFactor: [0.10, 0.11, 0.15, 1], metallicFactor: 0.88, roughnessFactor: 0.32 } },
    { name: 'Overdrive Crimson Plasma Emissive', pbrMetallicRoughness: { baseColorFactor: [1.0, 0.10, 0.04, 1], metallicFactor: 0.12, roughnessFactor: 0.12 }, emissiveFactor: [1.0, 0.09, 0.03] },
    { name: 'Solar Gold Reactor Coil', pbrMetallicRoughness: { baseColorFactor: [0.98, 0.68, 0.18, 1], metallicFactor: 0.94, roughnessFactor: 0.18 }, emissiveFactor: [0.16, 0.07, 0.0] },
    { name: 'Coolant Cyan Telemetry Emissive', pbrMetallicRoughness: { baseColorFactor: [0.0, 0.94, 1.0, 1], metallicFactor: 0.18, roughnessFactor: 0.14 }, emissiveFactor: [0.0, 0.82, 0.95] },
    { name: 'Brushed Gunmetal Cooling Fin', pbrMetallicRoughness: { baseColorFactor: [0.22, 0.24, 0.30, 1], metallicFactor: 0.90, roughnessFactor: 0.24 } },
  ];
  const sc = createSceneBuilder('MECHA CORE MK-IX // 赤霄聚变炉', materials);
  const nHousing = sc.addNode('Hexagonal Armored Containment');
  const nCore = sc.addNode('Overdrive Red-Gold Plasma Core');
  const nTurbineTop = sc.addNode('Upper 3-Blade Plasma Turbine');
  const nTurbineBot = sc.addNode('Lower Counter-Spin Turbine');

  // Heavy hexagonal upper & lower containment bulkheads
  for (const sy of [-1, 1]) {
    const yBase = sy * 1.12;
    sc.put(nHousing, 0, makeCylinder(1.22, 0.26, 6, 1.08), [0, yBase, 0]);
    sc.put(nHousing, 4, makeCylinder(0.96, 0.18, 6, 0.82), [0, yBase + sy * 0.20, 0]);
    sc.put(nHousing, 2, makeHollowRing(1.14, 0.98, 0.055, 6), [0, yBase - sy * 0.14, 0]);
    sc.put(nHousing, 3, makeTorus(0.76, 0.022, 48, 10), [0, yBase + sy * 0.29, 0]);
    sc.put(nHousing, 1, makeTorus(0.56, 0.024, 48, 10), [0, yBase - sy * 0.14, 0]);
    // Center magnetic emitter crown
    sc.put(nHousing, 0, makeCylinder(0.46, 0.16, 12, 0.34), [0, yBase + sy * 0.32, 0]);
    sc.put(nHousing, 2, makeCylinder(0.28, 0.12, 12, 0.22), [0, yBase + sy * 0.42, 0]);
  }

  // 6 Armored Containment Pillars + 6 Banks x 7 Louvered Heat-Sink Armor Fins
  for (let k = 0; k < 6; k++) {
    const a = (TAU * k) / 6;
    const radP = 1.06;
    const px = Math.cos(a) * radP;
    const pz = Math.sin(a) * radP;
    // Main armored vertical buttress column
    sc.put(nHousing, 0, makeBox(0.22, 2.08, 0.24), [px, 0, pz], [0, -a, 0]);
    // Outer hydraulic piston brace & warning gold stripe
    sc.put(nHousing, 4, makeCylinder(0.048, 1.72, 12), [Math.cos(a) * 1.21, 0, Math.sin(a) * 1.21]);
    sc.put(nHousing, 2, makeBox(0.06, 0.32, 0.26), [Math.cos(a) * 1.15, 0.62, Math.sin(a) * 1.15], [0, -a, 0]);
    sc.put(nHousing, 2, makeBox(0.06, 0.32, 0.26), [Math.cos(a) * 1.15, -0.62, Math.sin(a) * 1.15], [0, -a, 0]);
    // Vertical coolant cyan indicator strip on pillar side
    sc.put(nHousing, 3, makeBox(0.032, 1.48, 0.032), [Math.cos(a + 0.11) * 1.13, 0, Math.sin(a + 0.11) * 1.13], [0, -a, 0]);

    // Between pillars (midpoint angle): Louvered armored radiator fin bank (compact side fins leaving plasma turbines visible)
    const aMid = a + Math.PI / 6;
    const radFin = 1.08;
    for (let f = 0; f < 6; f++) {
      const fy = (f < 3 ? -0.82 + f * 0.14 : 0.54 + (f - 3) * 0.14);
      const fx = Math.cos(aMid) * radFin;
      const fz = Math.sin(aMid) * radFin;
      sc.put(nHousing, 4, makeBox(0.20, 0.040, 0.52), [fx, fy, fz], [0, -aMid, 0.32]);
      if (f === 1 || f === 4) {
        sc.put(nHousing, 1, makeBox(0.05, 0.022, 0.40), [Math.cos(aMid) * 0.98, fy, Math.sin(aMid) * 0.98], [0, -aMid, 0.32]);
      }
    }
  }
  // Equatorial reinforcement containment ring
  sc.put(nHousing, 0, makeHollowRing(1.32, 1.16, 0.14, 6), [0, 0, 0]);
  sc.put(nHousing, 2, makeHollowRing(1.35, 1.29, 0.05, 6), [0, 0, 0]);

  // Central Overdrive Red-Gold Plasma Core Column + Twin Helical Magnetic Coils
  sc.put(nCore, 1, makeCylinder(0.24, 2.02, 32, 0.24), [0, 0, 0]);
  sc.put(nCore, 2, makeCylinder(0.31, 0.42, 24, 0.26), [0, 0, 0]);
  for (const y of [-0.68, -0.34, 0, 0.34, 0.68]) {
    sc.put(nCore, 2, makeTorus(0.37, 0.026, 48, 10), [0, y, 0]);
    sc.put(nCore, 1, makeTorus(0.30, 0.018, 48, 8), [0, y, 0]);
  }
  // Twin magnetic containment copper-gold coils spiraling around plasma column
  for (let c = 0; c < 2; c++) {
    const pts = [];
    const steps = 64;
    for (let s = 0; s <= steps; s++) {
      const t = s / steps;
      const y = (t - 0.5) * 1.92;
      const ang = t * TAU * 2.5 + c * Math.PI;
      pts.push([Math.cos(ang) * 0.43, y, Math.sin(ang) * 0.43]);
    }
    sc.put(nCore, 2, makeTube(pts, 0.024, 10, true));
  }

  // Dual Counter-Rotating 3-Blade Plasma Turbines
  function buildTurbine(nodeIdx, yPos, pitchSign) {
    sc.put(nodeIdx, 4, makeCylinder(0.46, 0.14, 18, 0.42), [0, yPos, 0]);
    sc.put(nodeIdx, 2, makeTorus(0.47, 0.022, 36, 8), [0, yPos, 0]);
    for (let b = 0; b < 3; b++) {
      const a = (TAU * b) / 3;
      const rMid = 0.68;
      const bx = Math.cos(a) * rMid;
      const bz = Math.sin(a) * rMid;
      // Heavy twisted turbine blade body
      sc.put(nodeIdx, 4, makeTrapezoid(0.46, 0.34, 0.055, 0.28, 0.18), [bx, yPos, bz], [pitchSign * 0.42, -a, 0]);
      // Leading-edge glowing crimson plasma vane
      const lx = Math.cos(a + 0.16) * (rMid + 0.04);
      const lz = Math.sin(a + 0.16) * (rMid + 0.04);
      sc.put(nodeIdx, 1, makeBox(0.42, 0.028, 0.045), [lx, yPos + pitchSign * 0.04, lz], [pitchSign * 0.42, -a, 0]);
      // Outer turbine tip cap
      const tx = Math.cos(a) * 0.89;
      const tz = Math.sin(a) * 0.89;
      sc.put(nodeIdx, 2, makeBox(0.06, 0.10, 0.22), [tx, yPos, tz], [0, -a, 0]);
    }
  }
  buildTurbine(nTurbineTop, 0.48, 1);
  buildTurbine(nTurbineBot, -0.48, -1);

  const animations = buildTurntableAnimation('Mecha Reactor 12s Overdrive', 12, [
    { node: nCore, type: 'rot', axis: [0, 1, 0], turns: 1 },
    { node: nTurbineTop, type: 'rot', axis: [0, 1, 0], turns: 2 },
    { node: nTurbineBot, type: 'rot', axis: [0, 1, 0], turns: -2 },
  ]);

  return {
    slug: 'mecha-reactor',
    title: '赤霄聚变炉 // MECHA CORE MK-IX',
    scene: sc,
    animations,
    posterConfig: {
      cameraPos: [3.45, 1.45, 4.35],
      target: [0, 0.0, 0],
      fovDeg: 38,
      bgTop: [0.045, 0.015, 0.018],
      bgBot: [0.012, 0.008, 0.014],
      glowColorA: [1.0, 0.24, 0.06],
      glowColorB: [1.0, 0.70, 0.15],
      rimColor: [1.0, 0.35, 0.10],
      keyColor: [1.0, 0.94, 0.84],
      fillColor: [0.0, 0.72, 0.92],
      gridColor: [0.85, 0.28, 0.10],
    },
  };
}

// ---------------------------------------------------------------------------
// Animation Track Specification & glTF 2.0 Binary (.glb) Writer
// ---------------------------------------------------------------------------
function buildTurntableAnimation(name, duration, tracks) {
  return { name, duration, tracks };
}

function exportGLB(modelDef, outPath) {
  const { scene, animations } = modelDef;
  const parts = [];
  const views = [];
  const accessors = [];
  let bytes = 0;

  function addAccessor(data, type, componentType, target = 0, withBounds = false) {
    const arr = componentType === 5126 ? new Float32Array(data) : new Uint32Array(data);
    const width = { SCALAR: 1, VEC3: 3, VEC4: 4 }[type];
    const pad = (4 - (bytes % 4)) % 4;
    if (pad) {
      parts.push(Buffer.alloc(pad));
      bytes += pad;
    }
    const buf = Buffer.from(arr.buffer, arr.byteOffset, arr.byteLength);
    const view = { buffer: 0, byteOffset: bytes, byteLength: buf.length };
    if (target) view.target = target;
    views.push(view);
    parts.push(buf);
    bytes += buf.length;

    const acc = { bufferView: views.length - 1, componentType, count: arr.length / width, type };
    if (withBounds) {
      const min = Array(width).fill(Infinity);
      const max = Array(width).fill(-Infinity);
      for (let i = 0; i < arr.length; i++) {
        const j = i % width;
        const v = arr[i];
        if (!Number.isFinite(v)) throw new Error(`Non-finite value in accessor (${modelDef.slug})`);
        if (v < min[j]) min[j] = v;
        if (v > max[j]) max[j] = v;
      }
      acc.min = min;
      acc.max = max;
    }
    accessors.push(acc);
    return accessors.length - 1;
  }

  const meshes = [];
  let triangles = 0;
  let vertices = 0;
  for (const N of scene.nodes) {
    const vCount = N.p.length / 3;
    vertices += vCount;
    const attributes = {
      POSITION: addAccessor(N.p, 'VEC3', 5126, 34962, true),
      NORMAL: addAccessor(N.n, 'VEC3', 5126, 34962, false),
    };
    const primitives = [];
    N.m.forEach((indices, matIdx) => {
      if (indices.length > 0) {
        triangles += indices.length / 3;
        primitives.push({
          attributes,
          indices: addAccessor(indices, 'SCALAR', 5125, 34963, false),
          material: matIdx,
          mode: 4,
        });
      }
    });
    meshes.push({ name: `${N.name} Mesh`, primitives });
  }

  const K = 48;
  const times = [];
  for (let k = 0; k <= K; k++) times.push((animations.duration * k) / K);
  const timeAcc = addAccessor(times, 'SCALAR', 5126, 0, true);

  const samplers = [];
  const channels = [];
  for (const tr of animations.tracks) {
    if (tr.type === 'rot') {
      const vals = [];
      for (let k = 0; k <= K; k++) {
        const angle = (TAU * tr.turns * k) / K;
        const q = axisAngleQuat(tr.axis, angle);
        vals.push(q[0], q[1], q[2], q[3]);
      }
      const outAcc = addAccessor(vals, 'VEC4', 5126, 0, false);
      samplers.push({ input: timeAcc, output: outAcc, interpolation: 'LINEAR' });
      channels.push({ sampler: samplers.length - 1, target: { node: tr.node, path: 'rotation' } });
    } else if (tr.type === 'bob') {
      const vals = [];
      for (let k = 0; k <= K; k++) {
        const dy = k === K ? 0 : tr.amp * Math.sin((TAU * k) / K);
        vals.push(0, dy, 0);
      }
      const outAcc = addAccessor(vals, 'VEC3', 5126, 0, false);
      samplers.push({ input: timeAcc, output: outAcc, interpolation: 'LINEAR' });
      channels.push({ sampler: samplers.length - 1, target: { node: tr.node, path: 'translation' } });
    }
  }

  let bin = Buffer.concat(parts, bytes);
  const binPad = (4 - (bin.length % 4)) % 4;
  if (binPad) bin = Buffer.concat([bin, Buffer.alloc(binPad)]);

  const gltf = {
    asset: { version: '2.0', generator: 'Cyber Atelier Procedural glTF 2.0 Generator (Node.js 24 ESM)' },
    scene: 0,
    scenes: [{ name: scene.name, nodes: scene.nodes.map((_, i) => i) }],
    nodes: scene.nodes.map((N, i) => ({ name: N.name, mesh: i })),
    meshes,
    materials: scene.materials,
    animations: [{ name: animations.name, samplers, channels }],
    accessors,
    bufferViews: views,
    buffers: [{ byteLength: bin.length }],
  };

  let json = Buffer.from(JSON.stringify(gltf));
  const jsonPad = (4 - (json.length % 4)) % 4;
  if (jsonPad) json = Buffer.concat([json, Buffer.alloc(jsonPad, 0x20)]);

  const glb = Buffer.alloc(28 + json.length + bin.length);
  glb.writeUInt32LE(0x46546c67, 0);
  glb.writeUInt32LE(2, 4);
  glb.writeUInt32LE(glb.length, 8);
  glb.writeUInt32LE(json.length, 12);
  glb.writeUInt32LE(0x4e4f534a, 16);
  json.copy(glb, 20);
  const binOff = 20 + json.length;
  glb.writeUInt32LE(bin.length, binOff);
  glb.writeUInt32LE(0x004e4942, binOff + 4);
  bin.copy(glb, binOff + 8);

  fs.writeFileSync(outPath, glb);
  return {
    triangles,
    vertices,
    materials: scene.materials.length,
    textures: 0,
    animations: 1,
    size_bytes: glb.length,
  };
}

// ---------------------------------------------------------------------------
// Zero-Dependency PNG Encoder (RGB 24-bit Lossless)
// ---------------------------------------------------------------------------
const CRC_TABLE = new Uint32Array(256);
for (let n = 0; n < 256; n++) {
  let c = n;
  for (let k = 0; k < 8; k++) c = (c & 1) ? (0xedb88320 ^ (c >>> 1)) : (c >>> 1);
  CRC_TABLE[n] = c >>> 0;
}
function crc32(buf) {
  let c = ~0;
  for (let i = 0; i < buf.length; i++) c = CRC_TABLE[(c ^ buf[i]) & 255] ^ (c >>> 8);
  return (c ^ ~0) >>> 0;
}
function pngChunk(type, data) {
  const t = Buffer.from(type);
  const out = Buffer.alloc(data.length + 12);
  out.writeUInt32BE(data.length, 0);
  t.copy(out, 4);
  data.copy(out, 8);
  out.writeUInt32BE(crc32(Buffer.concat([t, data])), 8 + data.length);
  return out;
}
function writePngRGB(width, height, rgbStrideBuf, outPath) {
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(width, 0);
  ihdr.writeUInt32BE(height, 4);
  ihdr[8] = 8;
  ihdr[9] = 2; // RGB
  const png = Buffer.concat([
    Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]),
    pngChunk('IHDR', ihdr),
    pngChunk('IDAT', deflateSync(rgbStrideBuf, { level: 6 })),
    pngChunk('IEND', Buffer.alloc(0)),
  ]);
  fs.writeFileSync(outPath, png);
  return png.length;
}

// ---------------------------------------------------------------------------
// High-Precision Software PBR 3D Renderer (2x2 SSAA + Multi-Scale Bloom + ACES)
// ---------------------------------------------------------------------------
const PW = 1280;
const PH = 720;
const SS = 2;
const RW = PW * SS;
const RH = PH * SS;

// Reusable high-res buffers to avoid GC churn across 4 renders
const ssColor = new Float32Array(RW * RH * 3);
const ssEmiss = new Float32Array(RW * RH * 3);
const ssDepth = new Float32Array(RW * RH);
const ssMask = new Uint8Array(RW * RH);

const hdrColor = new Float32Array(PW * PH * 3);
const hdrEmiss = new Float32Array(PW * PH * 3);

function acesTonemap(x) {
  const a = 2.51, b = 0.03, c = 2.43, d = 0.59, e = 0.14;
  return Math.max(0, Math.min(1, (x * (a * x + b)) / (x * (c * x + d) + e)));
}

function downsampleRGB(src, sw, sh, dw, dh) {
  const dst = new Float32Array(dw * dh * 3);
  const sxStep = sw / dw;
  const syStep = sh / dh;
  for (let y = 0; y < dh; y++) {
    const sy0 = Math.floor(y * syStep);
    const sy1 = Math.min(sh - 1, sy0 + 1);
    for (let x = 0; x < dw; x++) {
      const sx0 = Math.floor(x * sxStep);
      const sx1 = Math.min(sw - 1, sx0 + 1);
      const i00 = (sy0 * sw + sx0) * 3;
      const i10 = (sy0 * sw + sx1) * 3;
      const i01 = (sy1 * sw + sx0) * 3;
      const i11 = (sy1 * sw + sx1) * 3;
      const o = (y * dw + x) * 3;
      dst[o] = 0.25 * (src[i00] + src[i10] + src[i01] + src[i11]);
      dst[o + 1] = 0.25 * (src[i00 + 1] + src[i10 + 1] + src[i01 + 1] + src[i11 + 1]);
      dst[o + 2] = 0.25 * (src[i00 + 2] + src[i10 + 2] + src[i01 + 2] + src[i11 + 2]);
    }
  }
  return dst;
}

function separableGaussianBlur(buf, w, h, radius) {
  const sigma = Math.max(1, radius * 0.45);
  const weights = new Float32Array(radius * 2 + 1);
  let sum = 0;
  for (let k = -radius; k <= radius; k++) {
    const val = Math.exp(-(k * k) / (2 * sigma * sigma));
    weights[k + radius] = val;
    sum += val;
  }
  for (let k = 0; k < weights.length; k++) weights[k] /= sum;

  const tmp = new Float32Array(buf.length);
  // Horizontal pass
  for (let y = 0; y < h; y++) {
    const row = y * w;
    for (let x = 0; x < w; x++) {
      let r = 0, g = 0, b = 0;
      for (let k = -radius; k <= radius; k++) {
        const xx = x + k < 0 ? 0 : x + k >= w ? w - 1 : x + k;
        const idx = (row + xx) * 3;
        const wt = weights[k + radius];
        r += buf[idx] * wt;
        g += buf[idx + 1] * wt;
        b += buf[idx + 2] * wt;
      }
      const o = (row + x) * 3;
      tmp[o] = r; tmp[o + 1] = g; tmp[o + 2] = b;
    }
  }
  // Vertical pass
  const out = new Float32Array(buf.length);
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      let r = 0, g = 0, b = 0;
      for (let k = -radius; k <= radius; k++) {
        const yy = y + k < 0 ? 0 : y + k >= h ? h - 1 : y + k;
        const idx = (yy * w + x) * 3;
        const wt = weights[k + radius];
        r += tmp[idx] * wt;
        g += tmp[idx + 1] * wt;
        b += tmp[idx + 2] * wt;
      }
      const o = (y * w + x) * 3;
      out[o] = r; out[o + 1] = g; out[o + 2] = b;
    }
  }
  return out;
}

function addUpsampledBloom(dst, dw, dh, src, sw, sh, gain) {
  const rx = (sw - 1) / (dw - 1);
  const ry = (sh - 1) / (dh - 1);
  for (let y = 0; y < dh; y++) {
    const fy = y * ry;
    const y0 = Math.floor(fy);
    const y1 = Math.min(sh - 1, y0 + 1);
    const ty = fy - y0;
    const ity = 1 - ty;
    for (let x = 0; x < dw; x++) {
      const fx = x * rx;
      const x0 = Math.floor(fx);
      const x1 = Math.min(sw - 1, x0 + 1);
      const tx = fx - x0;
      const itx = 1 - tx;
      const i00 = (y0 * sw + x0) * 3;
      const i10 = (y0 * sw + x1) * 3;
      const i01 = (y1 * sw + x0) * 3;
      const i11 = (y1 * sw + x1) * 3;
      const w00 = itx * ity, w10 = tx * ity, w01 = itx * ty, w11 = tx * ty;
      const o = (y * dw + x) * 3;
      dst[o] += gain * (src[i00] * w00 + src[i10] * w10 + src[i01] * w01 + src[i11] * w11);
      dst[o + 1] += gain * (src[i00 + 1] * w00 + src[i10 + 1] * w10 + src[i01 + 1] * w01 + src[i11 + 1] * w11);
      dst[o + 2] += gain * (src[i00 + 2] * w00 + src[i10 + 2] * w10 + src[i01 + 2] * w01 + src[i11 + 2] * w11);
    }
  }
}

function renderModelPoster(modelDef, outPngPath) {
  const { scene, posterConfig: cfg } = modelDef;
  ssColor.fill(0);
  ssEmiss.fill(0);
  ssDepth.fill(1e9);
  ssMask.fill(0);

  // Camera Basis
  const camPos = cfg.cameraPos;
  const forward = norm(sub(cfg.target, camPos));
  const right = norm(cross(forward, [0, 1, 0]));
  const up = norm(cross(right, forward));
  const f = 1.0 / Math.tan((cfg.fovDeg * Math.PI) / 360);
  const aspect = RW / RH;

  // Lighting Setup (3-point studio PBR lighting)
  const L_key = norm([0.55, 0.72, 0.42]);
  const L_rim = norm([-0.68, 0.45, -0.58]);
  const L_fill = norm([-0.42, -0.55, 0.72]);

  // Project and rasterize every triangle across all nodes
  for (const N of scene.nodes) {
    const vCount = N.p.length / 3;
    const projX = new Float32Array(vCount);
    const projY = new Float32Array(vCount);
    const camZ = new Float32Array(vCount);

    for (let v = 0; v < vCount; v++) {
      const wx = N.p[v * 3], wy = N.p[v * 3 + 1], wz = N.p[v * 3 + 2];
      const dx = wx - camPos[0], dy = wy - camPos[1], dz = wz - camPos[2];
      const cx = dx * right[0] + dy * right[1] + dz * right[2];
      const cy = dx * up[0] + dy * up[1] + dz * up[2];
      const cz = dx * forward[0] + dy * forward[1] + dz * forward[2];
      camZ[v] = cz;
      const invZ = 1.0 / Math.max(0.1, cz);
      const ndcX = (cx * f * invZ) / aspect;
      const ndcY = cy * f * invZ;
      projX[v] = (ndcX * 0.5 + 0.5) * RW;
      projY[v] = (0.5 - ndcY * 0.5) * RH;
    }

    for (let mIdx = 0; mIdx < N.m.length; mIdx++) {
      const indices = N.m[mIdx];
      if (!indices.length) continue;
      const mat = scene.materials[mIdx];
      const pbr = mat.pbrMetallicRoughness;
      const base = pbr.baseColorFactor;
      const metal = pbr.metallicFactor ?? 0.5;
      const rough = Math.max(0.08, pbr.roughnessFactor ?? 0.3);
      const emiss = mat.emissiveFactor || [0, 0, 0];
      const hasEmiss = emiss[0] > 0.01 || emiss[1] > 0.01 || emiss[2] > 0.01;
      const shininess = Math.max(8, 2.0 / (rough * rough) - 2);
      const specScale = (shininess + 8) / (8 * Math.PI);
      const F0r = 0.04 * (1 - metal) + base[0] * metal;
      const F0g = 0.04 * (1 - metal) + base[1] * metal;
      const F0b = 0.04 * (1 - metal) + base[2] * metal;
      const diffScale = (1 - metal * 0.85);

      for (let t = 0; t < indices.length; t += 3) {
        const i0 = indices[t], i1 = indices[t + 1], i2 = indices[t + 2];
        const z0 = camZ[i0], z1 = camZ[i1], z2 = camZ[i2];
        if (z0 <= 0.15 || z1 <= 0.15 || z2 <= 0.15) continue;

        const x0 = projX[i0], y0 = projY[i0];
        const x1 = projX[i1], y1 = projY[i1];
        const x2 = projX[i2], y2 = projY[i2];
        const area = (x1 - x0) * (y2 - y0) - (y1 - y0) * (x2 - x0);
        // Screen-space Y is flipped downwards -> CCW front faces have area < 0
        if (area >= -1e-4) continue;
        const invArea = 1.0 / area;

        const minX = Math.max(0, Math.floor(Math.min(x0, x1, x2)));
        const maxX = Math.min(RW - 1, Math.ceil(Math.max(x0, x1, x2)));
        const minY = Math.max(0, Math.floor(Math.min(y0, y1, y2)));
        const maxY = Math.min(RH - 1, Math.ceil(Math.max(y0, y1, y2)));
        if (minX > maxX || minY > maxY) continue;

        const iz0 = 1 / z0, iz1 = 1 / z1, iz2 = 1 / z2;
        const wx0 = N.p[i0 * 3] * iz0, wy0 = N.p[i0 * 3 + 1] * iz0, wz0 = N.p[i0 * 3 + 2] * iz0;
        const wx1 = N.p[i1 * 3] * iz1, wy1 = N.p[i1 * 3 + 1] * iz1, wz1 = N.p[i1 * 3 + 2] * iz1;
        const wx2 = N.p[i2 * 3] * iz2, wy2 = N.p[i2 * 3 + 1] * iz2, wz2 = N.p[i2 * 3 + 2] * iz2;

        const nx0 = N.n[i0 * 3] * iz0, ny0 = N.n[i0 * 3 + 1] * iz0, nz0 = N.n[i0 * 3 + 2] * iz0;
        const nx1 = N.n[i1 * 3] * iz1, ny1 = N.n[i1 * 3 + 1] * iz1, nz1 = N.n[i1 * 3 + 2] * iz1;
        const nx2 = N.n[i2 * 3] * iz2, ny2 = N.n[i2 * 3 + 1] * iz2, nz2 = N.n[i2 * 3 + 2] * iz2;

        for (let py = minY; py <= maxY; py++) {
          const pcy = py + 0.5;
          const rowOff = py * RW;
          for (let px = minX; px <= maxX; px++) {
            const pcx = px + 0.5;
            const w0 = ((x1 - pcx) * (y2 - pcy) - (y1 - pcy) * (x2 - pcx)) * invArea;
            if (w0 < 0) continue;
            const w1 = ((x2 - pcx) * (y0 - pcy) - (y2 - pcy) * (x0 - pcx)) * invArea;
            if (w1 < 0) continue;
            const w2 = 1.0 - w0 - w1;
            if (w2 < 0) continue;

            const iz = w0 * iz0 + w1 * iz1 + w2 * iz2;
            const depth = 1.0 / iz;
            const pixIdx = rowOff + px;
            if (depth >= ssDepth[pixIdx]) continue;
            ssDepth[pixIdx] = depth;
            ssMask[pixIdx] = 1;

            // Perspective-correct world position & normal
            const pxW = (w0 * wx0 + w1 * wx1 + w2 * wx2) * depth;
            const pyW = (w0 * wy0 + w1 * wy1 + w2 * wy2) * depth;
            const pzW = (w0 * wz0 + w1 * wz1 + w2 * wz2) * depth;

            let nx = (w0 * nx0 + w1 * nx1 + w2 * nx2) * depth;
            let ny = (w0 * ny0 + w1 * ny1 + w2 * ny2) * depth;
            let nz = (w0 * nz0 + w1 * nz1 + w2 * nz2) * depth;
            const nl = Math.hypot(nx, ny, nz) || 1;
            nx /= nl; ny /= nl; nz /= nl;

            let vx = camPos[0] - pxW, vy = camPos[1] - pyW, vz = camPos[2] - pzW;
            const vl = Math.hypot(vx, vy, vz) || 1;
            vx /= vl; vy /= vl; vz /= vl;

            const NdotV = Math.max(0.02, nx * vx + ny * vy + nz * vz);
            const fresnel = Math.pow(1.0 - NdotV, 4.0);

            // Studio Environment Reflection (synthetic cyber softboxes)
            const rx = 2 * NdotV * nx - vx;
            const ry = 2 * NdotV * ny - vy;
            const rz = 2 * NdotV * nz - vz;
            const envUp = Math.max(0, ry * 0.5 + 0.5);
            const strip = Math.pow(Math.max(0, 1.0 - Math.abs(ry - 0.35) * 4.5), 3.0) * (1.0 - rough * 0.7);
            const envR = (0.08 + 0.22 * envUp) * cfg.keyColor[0] + strip * (0.45 * cfg.glowColorA[0] + 0.28);
            const envG = (0.10 + 0.26 * envUp) * cfg.keyColor[1] + strip * (0.45 * cfg.glowColorA[1] + 0.28);
            const envB = (0.15 + 0.35 * envUp) * cfg.keyColor[2] + strip * (0.45 * cfg.glowColorA[2] + 0.28);

            // Light 1: Key Light
            const NdotL1 = Math.max(0, nx * L_key[0] + ny * L_key[1] + nz * L_key[2]);
            let h1x = L_key[0] + vx, h1y = L_key[1] + vy, h1z = L_key[2] + vz;
            const h1l = Math.hypot(h1x, h1y, h1z) || 1;
            const NdotH1 = Math.max(0, (nx * h1x + ny * h1y + nz * h1z) / h1l);
            const spec1 = Math.pow(NdotH1, shininess) * specScale * NdotL1 * 1.65;

            // Light 2: Rim Light (dramatic cyber edge highlight)
            const NdotL2 = Math.max(0, nx * L_rim[0] + ny * L_rim[1] + nz * L_rim[2]);
            let h2x = L_rim[0] + vx, h2y = L_rim[1] + vy, h2z = L_rim[2] + vz;
            const h2l = Math.hypot(h2x, h2y, h2z) || 1;
            const NdotH2 = Math.max(0, (nx * h2x + ny * h2y + nz * h2z) / h2l);
            const spec2 = Math.pow(NdotH2, shininess * 0.7) * specScale * NdotL2 * 1.25;

            // Light 3: Fill Light
            const NdotL3 = Math.max(0, nx * L_fill[0] + ny * L_fill[1] + nz * L_fill[2]);

            // Subtle cyber Fresnel rim glow
            const rimF = fresnel * (0.35 + 0.55 * metal);

            let r = base[0] * diffScale * (0.16 + 1.15 * NdotL1 * cfg.keyColor[0] + 0.45 * NdotL3 * cfg.fillColor[0] + 0.35 * NdotL2 * cfg.rimColor[0])
              + (F0r + (1 - F0r) * fresnel) * (spec1 * cfg.keyColor[0] + spec2 * cfg.rimColor[0] + envR * (0.35 + 0.65 * metal))
              + rimF * cfg.rimColor[0] * 0.32;
            let g = base[1] * diffScale * (0.16 + 1.15 * NdotL1 * cfg.keyColor[1] + 0.45 * NdotL3 * cfg.fillColor[1] + 0.35 * NdotL2 * cfg.rimColor[1])
              + (F0g + (1 - F0g) * fresnel) * (spec1 * cfg.keyColor[1] + spec2 * cfg.rimColor[1] + envG * (0.35 + 0.65 * metal))
              + rimF * cfg.rimColor[1] * 0.32;
            let b = base[2] * diffScale * (0.16 + 1.15 * NdotL1 * cfg.keyColor[2] + 0.45 * NdotL3 * cfg.fillColor[2] + 0.35 * NdotL2 * cfg.rimColor[2])
              + (F0b + (1 - F0b) * fresnel) * (spec1 * cfg.keyColor[2] + spec2 * cfg.rimColor[2] + envB * (0.35 + 0.65 * metal))
              + rimF * cfg.rimColor[2] * 0.32;

            const cOff = pixIdx * 3;
            if (hasEmiss) {
              const eBoost = 1.65 + 0.55 * NdotV;
              const er = emiss[0] * eBoost;
              const eg = emiss[1] * eBoost;
              const eb = emiss[2] * eBoost;
              r += er; g += eg; b += eb;
              ssEmiss[cOff] = er;
              ssEmiss[cOff + 1] = eg;
              ssEmiss[cOff + 2] = eb;
            } else if (spec1 > 1.2) {
              const hl = (spec1 - 1.2) * 0.45;
              ssEmiss[cOff] = hl * cfg.keyColor[0];
              ssEmiss[cOff + 1] = hl * cfg.keyColor[1];
              ssEmiss[cOff + 2] = hl * cfg.keyColor[2];
            } else {
              ssEmiss[cOff] = 0; ssEmiss[cOff + 1] = 0; ssEmiss[cOff + 2] = 0;
            }

            ssColor[cOff] = r;
            ssColor[cOff + 1] = g;
            ssColor[cOff + 2] = b;
          }
        }
      }
    }
  }

  // Synthesize Studio Background & Downsample 2x2 SSAA -> 1280x720 HDR Buffer
  const floorY = -1.68;
  for (let y = 0; y < PH; y++) {
    const ny = y / (PH - 1);
    const ndcY = 1.0 - 2.0 * ny;
    for (let x = 0; x < PW; x++) {
      const nx = x / (PW - 1);
      const ndcX = (2.0 * nx - 1.0) * (PW / PH);

      // Rich deep-space studio backdrop + twin atmospheric glows
      const distC = Math.hypot(ndcX * 0.72, ndcY * 0.92);
      const haloA = Math.exp(-Math.pow((ndcX + 0.25) / 0.85, 2) - Math.pow((ndcY - 0.12) / 0.72, 2)) * 0.22;
      const haloB = Math.exp(-Math.pow((ndcX - 0.35) / 0.80, 2) - Math.pow((ndcY + 0.18) / 0.75, 2)) * 0.16;
      const radialFloor = Math.exp(-distC * distC * 1.4) * 0.14;

      let bgR = cfg.bgTop[0] * (1 - ny) + cfg.bgBot[0] * ny + haloA * cfg.glowColorA[0] + haloB * cfg.glowColorB[0] + radialFloor * cfg.glowColorA[0] * 0.4;
      let bgG = cfg.bgTop[1] * (1 - ny) + cfg.bgBot[1] * ny + haloA * cfg.glowColorA[1] + haloB * cfg.glowColorB[1] + radialFloor * cfg.glowColorA[1] * 0.4;
      let bgB = cfg.bgTop[2] * (1 - ny) + cfg.bgBot[2] * ny + haloA * cfg.glowColorA[2] + haloB * cfg.glowColorB[2] + radialFloor * cfg.glowColorA[2] * 0.4;

      // Subtle holographic studio floor perspective grid below horizon
      const rayDir = norm([
        forward[0] * f + right[0] * ndcX + up[0] * ndcY,
        forward[1] * f + right[1] * ndcX + up[1] * ndcY,
        forward[2] * f + right[2] * ndcX + up[2] * ndcY,
      ]);
      if (rayDir[1] < -0.02) {
        const tHit = (floorY - camPos[1]) / rayDir[1];
        if (tHit > 0 && tHit < 22) {
          const gx = camPos[0] + rayDir[0] * tHit;
          const gz = camPos[2] + rayDir[2] * tHit;
          const rFloor = Math.hypot(gx, gz);
          const fade = Math.exp(-rFloor * rFloor * 0.045);
          const lineX = Math.abs(((gx * 1.25) % 1 + 1.5) % 1 - 0.5);
          const lineZ = Math.abs(((gz * 1.25) % 1 + 1.5) % 1 - 0.5);
          const gLine = Math.max(0, 1 - Math.min(lineX, lineZ) * 44);
          // Concentric pedestal scanner rings on studio floor
          const ringD = Math.abs(((rFloor * 1.1) % 1) - 0.5);
          const ringGlow = rFloor < 3.4 ? Math.max(0, 1 - ringD * 38) * 0.45 : 0;
          const gridIntensity = (gLine * 0.34 + ringGlow) * fade;
          bgR += gridIntensity * cfg.gridColor[0];
          bgG += gridIntensity * cfg.gridColor[1];
          bgB += gridIntensity * cfg.gridColor[2];
        }
      }

      // 2x2 SSAA composite against studio backdrop
      let rSum = 0, gSum = 0, bSum = 0;
      let erSum = 0, egSum = 0, ebSum = 0;
      const sx = x * SS, sy = y * SS;
      for (let dy = 0; dy < SS; dy++) {
        const row = (sy + dy) * RW;
        for (let dx = 0; dx < SS; dx++) {
          const idx = row + sx + dx;
          const cOff = idx * 3;
          if (ssMask[idx]) {
            rSum += ssColor[cOff];
            gSum += ssColor[cOff + 1];
            bSum += ssColor[cOff + 2];
            erSum += ssEmiss[cOff];
            egSum += ssEmiss[cOff + 1];
            ebSum += ssEmiss[cOff + 2];
          } else {
            rSum += bgR;
            gSum += bgG;
            bSum += bgB;
          }
        }
      }
      const o = (y * PW + x) * 3;
      hdrColor[o] = rSum * 0.25;
      hdrColor[o + 1] = gSum * 0.25;
      hdrColor[o + 2] = bSum * 0.25;
      hdrEmiss[o] = erSum * 0.25;
      hdrEmiss[o + 1] = egSum * 0.25;
      hdrEmiss[o + 2] = ebSum * 0.25;
    }
  }

  // Dual-scale Separable Gaussian Bloom (crisp neon core + wide atmospheric aura)
  const b1w = PW >> 1, b1h = PH >> 1;
  const bloom1 = separableGaussianBlur(downsampleRGB(hdrEmiss, PW, PH, b1w, b1h), b1w, b1h, 8);
  const b2w = PW >> 2, b2h = PH >> 2;
  const bloom2 = separableGaussianBlur(downsampleRGB(bloom1, b1w, b1h, b2w, b2h), b2w, b2h, 14);
  addUpsampledBloom(hdrColor, PW, PH, bloom1, b1w, b1h, 0.58);
  addUpsampledBloom(hdrColor, PW, PH, bloom2, b2w, b2h, 0.44);

  // Subtle geometric FUI corner frame brackets & reticle ticks (pure geometric, zero text)
  const drawHudPx = (x, y, col, alpha) => {
    const ix = Math.round(x), iy = Math.round(y);
    if (ix < 0 || ix >= PW || iy < 0 || iy >= PH) return;
    const o = (iy * PW + ix) * 3;
    hdrColor[o] += col[0] * alpha;
    hdrColor[o + 1] += col[1] * alpha;
    hdrColor[o + 2] += col[2] * alpha;
  };
  const drawHudLine = (x0, y0, x1, y1, col, alpha) => {
    const n = Math.max(Math.abs(x1 - x0), Math.abs(y1 - y0));
    for (let i = 0; i <= n; i++) {
      drawHudPx(x0 + ((x1 - x0) * i) / (n || 1), y0 + ((y1 - y0) * i) / (n || 1), col, alpha);
    }
  };
  for (const [cx, cy, sx, sy] of [[34, 34, 1, 1], [PW - 35, 34, -1, 1], [34, PH - 35, 1, -1], [PW - 35, PH - 35, -1, -1]]) {
    drawHudLine(cx, cy, cx + sx * 68, cy, cfg.glowColorA, 0.75);
    drawHudLine(cx, cy, cx, cy + sy * 44, cfg.glowColorA, 0.75);
    drawHudLine(cx + sx * 8, cy + sy * 8, cx + sx * 30, cy + sy * 8, cfg.glowColorB, 0.55);
    drawHudLine(cx + sx * 8, cy + sy * 8, cx + sx * 8, cy + sy * 22, cfg.glowColorB, 0.55);
  }
  // Top & bottom subtle telemetry tick bars
  for (let i = 0; i < 19; i++) {
    const tx = Math.round(PW * 0.5 + (i - 9) * 28);
    const len = i % 3 === 0 ? 9 : 4;
    drawHudLine(tx, 26, tx, 26 + len, cfg.glowColorA, i % 3 === 0 ? 0.45 : 0.22);
    drawHudLine(tx, PH - 27, tx, PH - 27 - len, cfg.glowColorA, i % 3 === 0 ? 0.45 : 0.22);
  }

  // ACES Filmic Tone Mapping + Vignette + Subtle Film Scanline + Gamma 2.2 -> RGB PNG buffer
  const stride = PW * 3 + 1;
  const img = Buffer.alloc(stride * PH);
  const invGamma = 1.0 / 2.2;
  for (let y = 0; y < PH; y++) {
    const scan = (y & 1) === 0 ? 1.0 : 0.975;
    const vy = (y / PH - 0.5) * 2;
    const rowOut = y * stride + 1;
    for (let x = 0; x < PW; x++) {
      const vx = (x / PW - 0.5) * 2;
      const vig = 1.0 - 0.24 * Math.min(1, (vx * vx * 0.75 + vy * vy * 0.9));
      const o = (y * PW + x) * 3;
      const r = Math.pow(acesTonemap(hdrColor[o] * vig * scan), invGamma);
      const g = Math.pow(acesTonemap(hdrColor[o + 1] * vig * scan), invGamma);
      const b = Math.pow(acesTonemap(hdrColor[o + 2] * vig * scan), invGamma);
      const po = rowOut + x * 3;
      img[po] = Math.max(0, Math.min(255, Math.round(r * 255)));
      img[po + 1] = Math.max(0, Math.min(255, Math.round(g * 255)));
      img[po + 2] = Math.max(0, Math.min(255, Math.round(b * 255)));
    }
  }
  return writePngRGB(PW, PH, img, outPngPath);
}

// ---------------------------------------------------------------------------
// Execute Generation Pipeline
// ---------------------------------------------------------------------------
const builders = [
  buildCyberEyeCore,
  buildNeuralHelix,
  buildHoloTesseract,
  buildMechaReactor,
];

const metaList = [];
const t0 = Date.now();

for (const build of builders) {
  const m = build();
  const glbName = `${m.slug}.glb`;
  const posterName = `${m.slug}-poster.png`;
  const glbPath = path.join(OUT_DIR, glbName);
  const posterPath = path.join(OUT_DIR, posterName);

  const tModel = Date.now();
  const glbStats = exportGLB(m, glbPath);
  const posterBytes = renderModelPoster(m, posterPath);
  const elapsed = ((Date.now() - tModel) / 1000).toFixed(2);

  const entry = {
    slug: m.slug,
    title: m.title,
    file: glbName,
    poster: posterName,
    size_bytes: glbStats.size_bytes,
    poster_size_bytes: posterBytes,
    poster_width: PW,
    poster_height: PH,
    triangles: glbStats.triangles,
    vertices: glbStats.vertices,
    materials: glbStats.materials,
    textures: glbStats.textures,
    animations: glbStats.animations,
    animation_duration_sec: m.animations.duration,
    material_names: m.scene.materials.map((x) => x.name),
  };
  metaList.push(entry);
  console.log(
    `[gen-curated-models] ${glbName} (${(entry.size_bytes / 1024).toFixed(1)} KB, ${entry.triangles} tris, ${entry.vertices} verts) + ${posterName} (${(posterBytes / 1024).toFixed(1)} KB) [${elapsed}s]`
  );
}

const metaOutPath = path.join(OUT_DIR, 'curated-models-meta.json');
fs.writeFileSync(
  metaOutPath,
  JSON.stringify(
    {
      generated_at: new Date().toISOString(),
      generator: 'scripts/works-seed-data/gen-curated-models.mjs',
      models: metaList,
    },
    null,
    2
  ) + '\n',
  'utf8'
);

console.log(`[gen-curated-models] Done! 4 GLBs + 4 posters + curated-models-meta.json in ${((Date.now() - t0) / 1000).toFixed(2)}s`);
