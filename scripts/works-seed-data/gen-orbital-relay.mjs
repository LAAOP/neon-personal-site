import fs from 'node:fs';
import path from 'node:path';

const TAU = Math.PI * 2;
const output = path.resolve('scripts/works-seed-data/orbital-relay.glb');
const materials = [
  { name: 'Dark Titanium', pbrMetallicRoughness: {
    baseColorFactor: [0.14, 0.17, 0.24, 1], metallicFactor: 0.88, roughnessFactor: 0.26 } },
  { name: 'Quantum Cyan Emissive', pbrMetallicRoughness: {
    baseColorFactor: [0.05, 0.9, 1.0, 1], metallicFactor: 0.2, roughnessFactor: 0.15 },
    emissiveFactor: [0.0, 0.95, 1.0] },
  { name: 'Neon Magenta Beacon', pbrMetallicRoughness: {
    baseColorFactor: [1.0, 0.15, 0.65, 1], metallicFactor: 0.3, roughnessFactor: 0.2 },
    emissiveFactor: [1.0, 0.12, 0.62] },
  { name: 'Gold Alloy Accent', pbrMetallicRoughness: {
    baseColorFactor: [0.95, 0.78, 0.28, 1], metallicFactor: 0.92, roughnessFactor: 0.22 } }
];

function makeTorus(R, r, segU, segV) {
  const pos = [], norm = [], idx = [];
  for (let u = 0; u <= segU; u++) {
    const a = TAU * u / segU, cu = Math.cos(a), su = Math.sin(a);
    for (let v = 0; v <= segV; v++) {
      const b = TAU * v / segV, cv = Math.cos(b), sv = Math.sin(b);
      pos.push((R + r * cv) * cu, r * sv, (R + r * cv) * su);
      norm.push(cv * cu, sv, cv * su);
    }
  }
  for (let u = 0; u < segU; u++) for (let v = 0; v < segV; v++) {
    const a = u * (segV + 1) + v, b = a + segV + 1;
    idx.push(a, a + 1, b, b, a + 1, b + 1);
  }
  return { pos, norm, idx };
}

function makeOctahedron(radius, detail) {
  const v = [[1,0,0],[-1,0,0],[0,1,0],[0,-1,0],[0,0,1],[0,0,-1]];
  let faces = [[0,2,4],[2,1,4],[1,3,4],[3,0,4],[2,0,5],[1,2,5],[3,1,5],[0,3,5]]
    .map(f => f.map(i => v[i]));
  const mid = (a, b) => a.map((x, i) => (x + b[i]) * 0.5);
  for (let d = 0; d < detail; d++) {
    const next = [];
    for (const [a, b, c] of faces) {
      const ab = mid(a, b), bc = mid(b, c), ca = mid(c, a);
      next.push([a,ab,ca], [ab,b,bc], [ca,bc,c], [ab,bc,ca]);
    }
    faces = next;
  }
  const pos = [], norm = [], idx = [];
  for (const [a, b, c] of faces) {
    const u = b.map((x, i) => x - a[i]), w = c.map((x, i) => x - a[i]);
    const n = [u[1]*w[2]-u[2]*w[1], u[2]*w[0]-u[0]*w[2], u[0]*w[1]-u[1]*w[0]];
    const length = Math.hypot(...n);
    for (const p of [a, b, c]) {
      pos.push(...p.map(x => x * radius));
      norm.push(...n.map(x => x / length));
      idx.push(idx.length);
    }
  }
  return { pos, norm, idx };
}

function makeCylinder(rTop, rBot, h, seg) {
  const pos = [], norm = [], idx = [], half = h / 2;
  const slope = (rBot - rTop) / h, nl = Math.hypot(1, slope);
  for (let i = 0; i <= seg; i++) {
    const a = TAU * i / seg, c = Math.cos(a), s = Math.sin(a);
    pos.push(rBot*c, -half, rBot*s, rTop*c, half, rTop*s);
    norm.push(c/nl, slope/nl, s/nl, c/nl, slope/nl, s/nl);
  }
  for (let i = 0; i < seg; i++) {
    const k = i * 2;
    idx.push(k, k+1, k+2, k+1, k+3, k+2);
  }
  for (const [y, radius, ny] of [[-half,rBot,-1], [half,rTop,1]]) {
    const center = pos.length / 3;
    pos.push(0, y, 0); norm.push(0, ny, 0);
    for (let i = 0; i <= seg; i++) {
      const a = TAU * i / seg;
      pos.push(radius*Math.cos(a), y, radius*Math.sin(a));
      norm.push(0, ny, 0);
    }
    for (let i = 0; i < seg; i++) {
      if (ny < 0) idx.push(center, center+i+1, center+i+2);
      else idx.push(center, center+i+2, center+i+1);
    }
  }
  return { pos, norm, idx };
}

const parts = Array.from({ length: 4 }, () => Array.from({ length: 4 }, () => []));
function put(node, mat, g, t = [0,0,0], r = [0,0,0], s = [1,1,1]) {
  const [rx,ry,rz] = r;
  const cx=Math.cos(rx), sx=Math.sin(rx), cy=Math.cos(ry), sy=Math.sin(ry);
  const cz=Math.cos(rz), sz=Math.sin(rz), pos = [], norm = [];
  const rot = (x,y,z) => {
    let a=y*cx-z*sx, b=y*sx+z*cx; y=a; z=b;
    a=x*cy+z*sy; b=-x*sy+z*cy; x=a; z=b;
    a=x*cz-y*sz; b=x*sz+y*cz;
    return [a,b,z];
  };
  for (let i = 0; i < g.pos.length; i += 3) {
    const p = rot(g.pos[i]*s[0], g.pos[i+1]*s[1], g.pos[i+2]*s[2]);
    pos.push(p[0]+t[0], p[1]+t[1], p[2]+t[2]);
    const n = rot(g.norm[i]/s[0], g.norm[i+1]/s[1], g.norm[i+2]/s[2]);
    const length = Math.hypot(...n);
    norm.push(n[0]/length, n[1]/length, n[2]/length);
  }
  parts[node][mat].push({ pos, norm, idx: g.idx });
}

put(0, 0, makeCylinder(0.07, 0.1, 2.7, 16));
put(0, 0, makeCylinder(0.34, 0.055, 0.16, 48), [0,1.32,0]);
put(0, 0, makeCylinder(0.055, 0.34, 0.16, 48), [0,-1.32,0]);
const wing = makeCylinder(0.04, 0.04, 1.3, 12);
const collar = makeCylinder(0.09, 0.09, 0.11, 16);
const beacon = makeOctahedron(0.11, 1);
for (let k = 0; k < 4; k++) {
  const a = k * TAU / 4, c = Math.cos(a), s = Math.sin(a);
  const at = d => [c*d, 0, s*d], rotation = [0,-a,-Math.PI/2];
  put(0, 0, wing, at(1.18), rotation);
  put(0, 3, collar, at(0.67), rotation);
  put(0, 3, collar, at(1.63), rotation);
  put(0, 2, beacon, at(1.93), [0,a,0], [1,1.35,1]);
}
put(1, 1, makeOctahedron(0.52, 3));
put(1, 3, makeTorus(0.56, 0.045, 96, 8));
put(2, 0, makeTorus(1.55, 0.075, 160, 16));
const cyanEmitter = makeOctahedron(0.13, 1);
for (let k = 0; k < 4; k++) {
  const a = k * TAU / 4;
  put(2, 1, cyanEmitter, [1.55*Math.cos(a),0,1.55*Math.sin(a)]);
}
const tilt = Math.PI / 3;
put(3, 0, makeTorus(1.15, 0.06, 144, 16), [0,0,0], [tilt,0,0]);
const magentaEmitter = makeOctahedron(0.105, 1);
for (let k = 0; k < 4; k++) {
  const a = k * TAU / 4, x = 1.15*Math.cos(a), z = 1.15*Math.sin(a);
  put(3, 2, magentaEmitter, [x,-z*Math.sin(tilt),z*Math.cos(tilt)], [tilt,0,0]);
}

function merge(gs) {
  const out = { pos: [], norm: [], idx: [] };
  for (const g of gs) {
    const base = out.pos.length / 3;
    out.pos.push(...g.pos); out.norm.push(...g.norm);
    for (const i of g.idx) out.idx.push(i + base);
  }
  return out;
}

const chunks = [], bufferViews = [], accessors = [];
let binLength = 0;
const f32 = a => Buffer.from(new Float32Array(a).buffer);
const u16 = a => Buffer.from(new Uint16Array(a).buffer);
function view(buffer, target) {
  const pad = (4 - binLength % 4) % 4;
  if (pad) { chunks.push(Buffer.alloc(pad)); binLength += pad; }
  const v = { buffer: 0, byteOffset: binLength, byteLength: buffer.length };
  if (target) v.target = target;
  chunks.push(buffer); binLength += buffer.length;
  return bufferViews.push(v) - 1;
}
function acc(buffer, componentType, count, type, target, min, max) {
  const a = { bufferView: view(buffer, target), componentType, count, type };
  if (min) a.min = min;
  if (max) a.max = max;
  return accessors.push(a) - 1;
}

const meshes = [];
let triangles = 0, vertices = 0;
for (let n = 0; n < 4; n++) {
  const primitives = [];
  for (let m = 0; m < 4; m++) {
    if (!parts[n][m].length) continue;
    const g = merge(parts[n][m]), count = g.pos.length / 3;
    const min = [Infinity,Infinity,Infinity], max = [-Infinity,-Infinity,-Infinity];
    for (let i = 0; i < g.pos.length; i += 3) for (let j = 0; j < 3; j++) {
      min[j] = Math.min(min[j], g.pos[i+j]);
      max[j] = Math.max(max[j], g.pos[i+j]);
    }
    const position = acc(f32(g.pos), 5126, count, 'VEC3', 34962, min, max);
    const normal = acc(f32(g.norm), 5126, count, 'VEC3', 34962);
    const indices = acc(u16(g.idx), 5123, g.idx.length, 'SCALAR', 34963);
    primitives.push({ attributes: { POSITION: position, NORMAL: normal }, indices, material: m, mode: 4 });
    triangles += g.idx.length / 3; vertices += count;
  }
  meshes.push({ name: ['Relay Structure','Quantum Core','Outer Gimbal','Inner Gimbal'][n], primitives });
}

const qAxis = (axis, angle) => {
  const q = [0,0,0,Math.cos(angle/2)]; q[axis] = Math.sin(angle/2); return q;
};
const qMul = (a,b) => [
  a[3]*b[0]+a[0]*b[3]+a[1]*b[2]-a[2]*b[1],
  a[3]*b[1]-a[0]*b[2]+a[1]*b[3]+a[2]*b[0],
  a[3]*b[2]+a[0]*b[1]-a[1]*b[0]+a[2]*b[3],
  a[3]*b[3]-a[0]*b[0]-a[1]*b[1]-a[2]*b[2]
];
const qEuler = (x,y,z) => qMul(qAxis(2,z), qMul(qAxis(1,y), qAxis(0,x)));
const times = Array.from({ length: 121 }, (_, i) => i / 10);
const tracks = [[],[]], previous = [null,null];
for (let i = 0; i < times.length; i++) {
  const a = TAU * i / (times.length - 1);
  [qEuler(a,a,0), qEuler(0,-a,-a)].forEach((q, j) => {
    if (previous[j] && q.reduce((sum, x, k) => sum + x*previous[j][k], 0) < 0)
      q = q.map(x => -x);
    const length = Math.hypot(...q); q = q.map(x => x / length);
    tracks[j].push(...q); previous[j] = q;
  });
}
const input = acc(f32(times), 5126, times.length, 'SCALAR', undefined, [0], [12]);
const samplers = tracks.map(q => ({
  input, output: acc(f32(q), 5126, times.length, 'VEC4'), interpolation: 'LINEAR'
}));
const animations = [{ name: '12s Gimbal Cycle', samplers,
  channels: samplers.map((_, i) => ({ sampler: i, target: { node: i+2, path: 'rotation' } })) }];

const tail = (4 - binLength % 4) % 4;
if (tail) { chunks.push(Buffer.alloc(tail)); binLength += tail; }
const binary = Buffer.concat(chunks, binLength);
const gltf = {
  asset: { version: '2.0', generator: 'ORBITAL RELAY Node.js' },
  scene: 0, scenes: [{ name: 'ORBITAL RELAY', nodes: [0] }],
  nodes: [
    { name: 'ORBITAL RELAY Root', mesh: 0, children: [1,2,3] },
    { name: 'Quantum Core', mesh: 1 },
    { name: 'Outer Gimbal Ring', mesh: 2 },
    { name: 'Inner Gimbal Ring', mesh: 3 }
  ],
  meshes, materials, animations, accessors, bufferViews,
  buffers: [{ byteLength: binLength }]
};
const json = Buffer.from(JSON.stringify(gltf));
const jsonChunk = Buffer.concat([json, Buffer.alloc((4-json.length%4)%4, 0x20)]);
const glb = Buffer.alloc(28 + jsonChunk.length + binary.length);
glb.writeUInt32LE(0x46546c67, 0); glb.writeUInt32LE(2, 4);
glb.writeUInt32LE(glb.length, 8); glb.writeUInt32LE(jsonChunk.length, 12);
glb.writeUInt32LE(0x4e4f534a, 16); jsonChunk.copy(glb, 20);
const offset = 20 + jsonChunk.length;
glb.writeUInt32LE(binary.length, offset); glb.writeUInt32LE(0x004e4942, offset+4);
binary.copy(glb, offset+8);
fs.mkdirSync(path.dirname(output), { recursive: true });
fs.writeFileSync(output, glb);
console.log(JSON.stringify({ triangles, vertices, materials: materials.length,
  animations: animations.length, sizeBytes: glb.length }));