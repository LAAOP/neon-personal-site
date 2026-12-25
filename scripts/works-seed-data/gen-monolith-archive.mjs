import fs from 'node:fs';
import path from 'node:path';

const TAU = Math.PI * 2;
const norm = v => { const l = Math.hypot(...v) || 1; return v.map(x => x / l); };
const geo = () => ({ p: [], n: [], i: [] });
function face(g, v) {
  const a = v[0], u = v[1].map((x, j) => x - a[j]), w = v[2].map((x, j) => x - a[j]);
  const n = norm([u[1] * w[2] - u[2] * w[1], u[2] * w[0] - u[0] * w[2], u[0] * w[1] - u[1] * w[0]]);
  const k = g.p.length / 3;
  for (const q of v) { g.p.push(...q); g.n.push(...n); }
  for (let j = 1; j < v.length - 1; j++) g.i.push(k, k + j, k + j + 1);
}
function makeBox(w, h, d) {
  const x = w / 2, y = h / 2, z = d / 2, g = geo();
  const f = [
    [[-x,-y,z],[x,-y,z],[x,y,z],[-x,y,z]],
    [[x,-y,-z],[-x,-y,-z],[-x,y,-z],[x,y,-z]],
    [[x,-y,z],[x,-y,-z],[x,y,-z],[x,y,z]],
    [[-x,-y,-z],[-x,-y,z],[-x,y,z],[-x,y,-z]],
    [[-x,y,z],[x,y,z],[x,y,-z],[-x,y,-z]],
    [[-x,-y,-z],[x,-y,-z],[x,-y,z],[-x,-y,z]]
  ];
  f.forEach(q => face(g, q)); return g;
}
function makeCylinder(r, h, s = 32, rt = r) {
  const g = geo(), B = [], T = [];
  for (let j = 0; j < s; j++) {
    const a = TAU * j / s;
    B.push([r * Math.cos(a), -h / 2, r * Math.sin(a)]);
    T.push([rt * Math.cos(a), h / 2, rt * Math.sin(a)]);
  }
  for (let j = 0; j < s; j++) { const k = (j + 1) % s; face(g, [B[j], T[j], T[k], B[k]]); }
  face(g, B); face(g, T.slice().reverse()); return g;
}
function ring(w, d, y, c) {
  const x = w / 2, z = d / 2, a = w * c, b = d * c;
  return [[x,z-b],[x-a,z],[-x+a,z],[-x,z-b],[-x,-z+b],[-x+a,-z],[x-a,-z],[x,-z+b]].map(q => [q[0], y, q[1]]);
}
function makePyramidFrustum(w, d, W, D, h, c = .16) {
  const g = geo(), B = ring(w, d, -h / 2, c), T = ring(W, D, h / 2, c);
  for (let j = 0; j < 8; j++) { const k = (j + 1) % 8; face(g, [B[j], T[j], T[k], B[k]]); }
  face(g, B); face(g, T.slice().reverse()); return g;
}
function makeTorus(R, r, u = 128, v = 10) {
  const g = geo();
  for (let i = 0; i < u; i++) for (let j = 0; j < v; j++) {
    const a = TAU * i / u, b = TAU * j / v, cb = Math.cos(b), sb = Math.sin(b);
    g.p.push((R + r * cb) * Math.cos(a), r * sb, (R + r * cb) * Math.sin(a));
    g.n.push(cb * Math.cos(a), sb, cb * Math.sin(a));
  }
  for (let i = 0; i < u; i++) for (let j = 0; j < v; j++) {
    const a = i * v + j, b = ((i + 1) % u) * v + j;
    const c = ((i + 1) % u) * v + (j + 1) % v, d = i * v + (j + 1) % v;
    g.i.push(a, c, b, a, d, c);
  }
  return g;
}
function makeOcta(r) {
  const g = geo(), t = [0,r,0], b = [0,-r,0], e = [[r,0,0],[0,0,r],[-r,0,0],[0,0,-r]];
  for (let j = 0; j < 4; j++) { const k = (j + 1) % 4; face(g, [t,e[k],e[j]]); face(g, [b,e[j],e[k]]); }
  return g;
}
function rot(v, r) {
  let [x,y,z] = v; const [a,b,c] = r;
  const [cx,sx,cy,sy,cz,sz] = [Math.cos(a),Math.sin(a),Math.cos(b),Math.sin(b),Math.cos(c),Math.sin(c)];
  [x,y,z] = [x, y * cx - z * sx, y * sx + z * cx];
  [x,y,z] = [x * cy + z * sy, y, -x * sy + z * cy];
  return [x * cz - y * sz, x * sz + y * cz, z];
}
const nodes = ['Base Pedestal','Levitating Obelisk Stack','Outer Data Halo','Inner Counter-Halo']
  .map(name => ({ name, p: [], n: [], m: [[],[],[],[]] }));
function put(k, m, g, t = [0,0,0], r = [0,0,0]) {
  const N = nodes[k], o = N.p.length / 3;
  for (let j = 0; j < g.p.length; j += 3) {
    const q = rot(g.p.slice(j, j + 3), r), n = norm(rot(g.n.slice(j, j + 3), r));
    N.p.push(q[0] + t[0], q[1] + t[1], q[2] + t[2]); N.n.push(...n);
  }
  for (const i of g.i) N.m[m].push(i + o);
}

// Stepped octagonal foundation, floor ring, and inward-leaning buttresses.
put(0,0,makeCylinder(1.02,.12,8),[0,.06,0]);
put(0,0,makeCylinder(.86,.12,8),[0,.17,0]);
put(0,0,makeCylinder(.70,.10,8),[0,.28,0]);
put(0,3,makeCylinder(.94,.018,8),[0,.121,0]);
put(0,3,makeCylinder(.78,.018,8),[0,.231,0]);
put(0,1,makeTorus(1.14,.016,128,10),[0,.022,0]);
for (let k = 0; k < 4; k++) {
  const a = Math.PI / 4 + k * Math.PI / 2, r = [-.30,a,0];
  const t = [.69 * Math.sin(a),.43,.69 * Math.cos(a)];
  put(0,0,makePyramidFrustum(.24,.28,.16,.20,.56),t,r);
  const q = rot([0,.3025,0],r);
  put(0,3,makePyramidFrustum(.22,.26,.20,.24,.045),t.map((x,j) => x + q[j]),r);
}

// Four floating tapered monoliths, exposed core, energy gaps, and face ribs.
put(1,1,makeCylinder(.115,2.68,48),[0,1.65,0]);
for (let b = 0; b < 4; b++) {
  const y = .72 + b * .64, w = .84 - b * .08;
  put(1,0,makePyramidFrustum(w,w,w-.06,w-.06,.48),[0,y,0]);
  put(1,3,makePyramidFrustum(w+.025,w+.025,w+.015,w+.015,.035),[0,y-.255,0]);
  for (let f = 0; f < 4; f++) {
    const a = f * Math.PI / 2, rad = w / 2 - .008;
    const at = (radius,dy) => [Math.sin(a)*radius,y+dy,Math.cos(a)*radius];
    put(1,3,makeBox(.026,.36,.016),at(rad,0),[0,a,0]);
    put(1,2,makeBox(.011,.22,.008),at(rad+.011,0),[0,a,0]);
    for (const dy of [-.12,.12]) put(1,2,makeBox(.06,.018,.012),at(rad+.015,dy),[0,a,0]);
  }
}
for (const y of [1.04,1.68,2.32]) put(1,1,makeTorus(.19,.012,64,8),[0,y,0]);
put(1,1,makeBox(.035,.48,.09),[0,3.17,0]);
for (const s of [-1,1]) {
  const r = [0,0,-s*.10], t = [s*.145,3.20,0];
  put(1,0,makePyramidFrustum(.25,.48,.035,.07,.62),t,r);
  const q = rot([0,.355,0],r);
  put(1,2,makePyramidFrustum(.035,.07,.008,.018,.09),t.map((x,j) => x+q[j]),r);
}

// Tilted gold orbit with data ticks and six beaconed octahedrons.
const tilt = [.32,0,.18], hc = [0,1.77,0], HR = 1.06;
put(2,3,makeTorus(HR,.022,160,12),hc,tilt);
for (let k = 0; k < 24; k++) {
  const a = TAU*k/24, q = rot([HR*Math.cos(a),0,HR*Math.sin(a)],tilt);
  put(2,2,makeBox(.025,.025,.055),hc.map((x,j) => x+q[j]),tilt);
}
for (let k = 0; k < 6; k++) {
  const a = TAU*k/6 + Math.PI/6, q = rot([HR*Math.cos(a),0,HR*Math.sin(a)],tilt);
  const p = hc.map((x,j) => x+q[j]);
  put(2,1,makeOcta(.064),p,[0,a,0]);
  put(2,3,makeTorus(.086,.006,32,6),p,[.45,a,0]);
  put(2,2,makeOcta(.022),[p[0],p[1]+.09,p[2]]);
}
const steep = [1.05,0,.2], apex = [0,3.16,0];
put(3,2,makeTorus(.43,.014,128,10),apex,steep);
for (let k = 0; k < 12; k++) {
  const a = TAU*k/12, q = rot([.43*Math.cos(a),0,.43*Math.sin(a)],steep);
  put(3,3,makeOcta(.018),apex.map((x,j) => x+q[j]));
}

const materials = [
  { name:'Brushed Obsidian Basalt', pbrMetallicRoughness:{ baseColorFactor:[.09,.11,.17,1], metallicFactor:.78, roughnessFactor:.32 } },
  { name:'Cyan Data Core Emissive', pbrMetallicRoughness:{ baseColorFactor:[0,.94,1,1], metallicFactor:.15, roughnessFactor:.12 }, emissiveFactor:[0,.95,1] },
  { name:'Magenta Energy Ring Emissive', pbrMetallicRoughness:{ baseColorFactor:[1,.16,.62,1], metallicFactor:.25, roughnessFactor:.18 }, emissiveFactor:[1,.12,.58] },
  { name:'Chamfered Gold Trim', pbrMetallicRoughness:{ baseColorFactor:[.95,.78,.28,1], metallicFactor:.92, roughnessFactor:.22 } }
];
const parts = [], views = [], accessors = []; let bytes = 0;
function accessor(data, type, componentType, target = 0, bounds = false) {
  const A = componentType === 5126 ? new Float32Array(data) : new Uint32Array(data);
  const width = { SCALAR:1, VEC3:3, VEC4:4 }[type], pad = (4 - bytes % 4) % 4;
  if (pad) { parts.push(Buffer.alloc(pad)); bytes += pad; }
  const b = Buffer.from(A.buffer,A.byteOffset,A.byteLength), view = { buffer:0, byteOffset:bytes, byteLength:b.length };
  if (target) view.target = target;
  views.push(view); parts.push(b); bytes += b.length;
  const a = { bufferView:views.length-1, componentType, count:A.length/width, type };
  if (bounds) {
    const min = Array(width).fill(Infinity), max = Array(width).fill(-Infinity);
    for (let i = 0; i < A.length; i++) { const j = i%width; min[j] = Math.min(min[j],A[i]); max[j] = Math.max(max[j],A[i]); }
    a.min = min; a.max = max;
  }
  accessors.push(a); return accessors.length-1;
}
const meshes = []; let triangles = 0, vertices = 0;
for (const N of nodes) {
  vertices += N.p.length/3;
  const attributes = { POSITION:accessor(N.p,'VEC3',5126,34962,true), NORMAL:accessor(N.n,'VEC3',5126,34962) };
  const primitives = [];
  N.m.forEach((ix,m) => { if (ix.length) {
    triangles += ix.length/3;
    primitives.push({ attributes, indices:accessor(ix,'SCALAR',5125,34963), material:m, mode:4 });
  }});
  meshes.push({ name:N.name+' Mesh', primitives });
}
const K = 48, times = [], bob = [], spin = [], counter = [];
const quat = a => [0,Math.sin(a/2),0,Math.cos(a/2)];
for (let k = 0; k <= K; k++) {
  times.push(12*k/K); bob.push(0,k===K?0:.025*Math.sin(TAU*k/K),0);
  spin.push(...quat(TAU*k/K)); counter.push(...quat(-TAU*k/K));
}
const input = accessor(times,'SCALAR',5126,0,true);
const outputs = [accessor(bob,'VEC3',5126),accessor(spin,'VEC4',5126),accessor(counter,'VEC4',5126)];
const animation = { name:'Archive eternal 12s loop', samplers:outputs.map(output => ({ input, output, interpolation:'LINEAR' })),
  channels:[{ sampler:0,target:{node:1,path:'translation'} },{ sampler:1,target:{node:2,path:'rotation'} },{ sampler:2,target:{node:3,path:'rotation'} }] };
let bin = Buffer.concat(parts,bytes); bin = Buffer.concat([bin,Buffer.alloc((4-bin.length%4)%4)]);
const gltf = {
  asset:{ version:'2.0', generator:'MONOLITH ARCHIVE procedural architectural seed' }, scene:0,
  scenes:[{ name:'MONOLITH ARCHIVE // 黑墙数据方尖碑', nodes:[0,1,2,3] }],
  nodes:nodes.map((N,i) => ({ name:N.name, mesh:i })), meshes, materials, animations:[animation],
  accessors, bufferViews:views, buffers:[{ byteLength:bin.length }]
};
let json = Buffer.from(JSON.stringify(gltf));
json = Buffer.concat([json,Buffer.alloc((4-json.length%4)%4,0x20)]);
const glb = Buffer.alloc(28+json.length+bin.length);
glb.writeUInt32LE(0x46546c67,0); glb.writeUInt32LE(2,4); glb.writeUInt32LE(glb.length,8);
glb.writeUInt32LE(json.length,12); glb.writeUInt32LE(0x4e4f534a,16); json.copy(glb,20);
const bo = 20+json.length; glb.writeUInt32LE(bin.length,bo); glb.writeUInt32LE(0x004e4942,bo+4); bin.copy(glb,bo+8);
const out = path.resolve('scripts/works-seed-data/monolith-archive.glb');
fs.mkdirSync(path.dirname(out),{ recursive:true }); fs.writeFileSync(out,glb);
console.log(JSON.stringify({ triangles, vertices, materials:materials.length, animations:1, sizeBytes:glb.length }));