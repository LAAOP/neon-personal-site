import fs from 'node:fs';
import path from 'node:path';

const TAU = Math.PI * 2;
const dot = (a, b) => a.reduce((s, v, i) => s + v * b[i], 0);
const cross = (a, b) => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
const unit = v => { const l = Math.hypot(...v) || 1; return v.map(x => x / l); };
const sub = (a, b) => a.map((v, i) => v - b[i]);

function smooth(pos, idx) {
  const n = Array(pos.length).fill(0);
  for (let i = 0; i < idx.length; i += 3) {
    const a = idx[i] * 3, b = idx[i + 1] * 3, c = idx[i + 2] * 3;
    const ux = pos[b] - pos[a], uy = pos[b + 1] - pos[a + 1], uz = pos[b + 2] - pos[a + 2];
    const vx = pos[c] - pos[a], vy = pos[c + 1] - pos[a + 1], vz = pos[c + 2] - pos[a + 2];
    const x = uy * vz - uz * vy, y = uz * vx - ux * vz, z = ux * vy - uy * vx;
    for (const q of [a, b, c]) { n[q] += x; n[q + 1] += y; n[q + 2] += z; }
  }
  const norm = [];
  for (let i = 0; i < n.length; i += 3) norm.push(...unit(n.slice(i, i + 3)));
  return { pos, norm, idx };
}

function rot(v, e) {
  let [x, y, z] = v; const [a, b, c] = e;
  let co = Math.cos(a), si = Math.sin(a); [y, z] = [y * co - z * si, y * si + z * co];
  co = Math.cos(b); si = Math.sin(b); [x, z] = [x * co + z * si, -x * si + z * co];
  co = Math.cos(c); si = Math.sin(c); [x, y] = [x * co - y * si, x * si + y * co];
  return [x, y, z];
}

function makeLathe(profile, S = 64, zs = 1) {
  const pos = [], idx = [];
  for (const [r, y] of profile) for (let j = 0; j < S; j++) {
    const a = TAU * j / S; pos.push(r * Math.cos(a), y, zs * r * Math.sin(a));
  }
  for (let k = 0; k < profile.length - 1; k++) for (let j = 0; j < S; j++) {
    const n = (j + 1) % S, a = k * S + j, b = (k + 1) * S + j;
    const c = (k + 1) * S + n, d = k * S + n; idx.push(a, b, c, a, c, d);
  }
  let c = pos.length / 3; pos.push(0, profile[0][1], 0);
  for (let j = 0; j < S; j++) idx.push(c, j, (j + 1) % S);
  c = pos.length / 3; pos.push(0, profile.at(-1)[1], 0);
  const base = (profile.length - 1) * S;
  for (let j = 0; j < S; j++) idx.push(c, base + (j + 1) % S, base + j);
  return smooth(pos, idx);
}

function makeBox(w, h, d) {
  const x = w / 2, y = h / 2, z = d / 2, pos = [], norm = [], idx = [];
  const faces = [
    [[x,0,0],[0,y,0],[0,0,z]], [[-x,0,0],[0,0,z],[0,y,0]],
    [[0,y,0],[0,0,z],[x,0,0]], [[0,-y,0],[x,0,0],[0,0,z]],
    [[0,0,z],[x,0,0],[0,y,0]], [[0,0,-z],[0,y,0],[x,0,0]]
  ];
  for (const [c, u, v] of faces) {
    const b = pos.length / 3, n = unit(cross(u, v));
    for (const [a, q] of [[-1,-1],[1,-1],[1,1],[-1,1]]) {
      pos.push(c[0] + a * u[0] + q * v[0], c[1] + a * u[1] + q * v[1], c[2] + a * u[2] + q * v[2]);
      norm.push(...n);
    }
    idx.push(b, b + 1, b + 2, b, b + 2, b + 3);
  }
  return { pos, norm, idx };
}

const makeCylinder = (r, h, S = 48) => makeLathe([[r, -h / 2], [r, h / 2]], S);

function makeArcPlate(r, yt, yb, a0, a1, S = 64, flare = .08, thick = .05, zs = 1) {
  const pos = [], idx = [];
  for (let j = 0; j <= S; j++) {
    const a = a0 + (a1 - a0) * j / S;
    for (const [rr, y] of [[r,yt],[r + flare,yb],[r - thick,yt],[r + flare - thick,yb]])
      pos.push(rr * Math.cos(a), y, zs * rr * Math.sin(a));
  }
  for (let j = 0; j < S; j++) {
    const a = 4 * j, b = a + 4;
    idx.push(a,b,b + 1, a,b + 1,a + 1);                         // outer
    idx.push(a + 2,b + 3,b + 2, a + 2,a + 3,b + 3);             // inner
    idx.push(a,a + 2,b + 2, a,b + 2,b);                         // top
    idx.push(a + 1,b + 1,b + 3, a + 1,b + 3,a + 3);             // bottom
  }
  const e = 4 * S;
  idx.push(0,1,3, 0,3,2, e,e + 3,e + 1, e,e + 2,e + 3);
  return smooth(pos, idx);
}

function makeHorn(ctrl, r0, r1, S = 12, steps = 4) {
  const P = [], cat = (a,b,c,d,t) => [0,1,2].map(k => .5 *
    (2*b[k] + (-a[k]+c[k])*t + (2*a[k]-5*b[k]+4*c[k]-d[k])*t*t + (-a[k]+3*b[k]-3*c[k]+d[k])*t*t*t));
  for (let k = 0; k < ctrl.length - 1; k++) for (let s = 0; s < steps; s++)
    P.push(cat(ctrl[Math.max(0,k-1)],ctrl[k],ctrl[k+1],ctrl[Math.min(ctrl.length-1,k+2)],s/steps));
  P.push(ctrl.at(-1));
  const pos = [], idx = []; let previous;
  for (let i = 0; i < P.length; i++) {
    const t = unit(i === 0 ? sub(P[1],P[0]) : i === P.length - 1 ? sub(P[i],P[i-1]) : sub(P[i+1],P[i-1]));
    const u = previous ? unit(previous.map((v,k) => v - t[k] * dot(previous,t))) :
      unit(cross(Math.abs(t[1]) < .9 ? [0,1,0] : [0,0,1],t));
    const v = cross(t,u), r = r0 + (r1-r0)*i/(P.length-1); previous = u;
    for (let j = 0; j < S; j++) {
      const a = TAU*j/S, co = Math.cos(a), si = Math.sin(a);
      pos.push(P[i][0]+r*(u[0]*co+v[0]*si),P[i][1]+r*(u[1]*co+v[1]*si),P[i][2]+r*(u[2]*co+v[2]*si));
    }
  }
  for (let i = 0; i < P.length - 1; i++) for (let j = 0; j < S; j++) {
    const n = (j+1)%S, a = i*S+j, b = i*S+n, c = (i+1)*S+n, d = (i+1)*S+j;
    idx.push(a,b,c,a,c,d);
  }
  let c = pos.length/3; pos.push(...P[0]);
  for (let j = 0; j < S; j++) idx.push(c,(j+1)%S,j);
  c = pos.length/3; pos.push(...P.at(-1)); const base = (P.length-1)*S;
  for (let j = 0; j < S; j++) idx.push(c,base+j,base+(j+1)%S);
  return smooth(pos,idx);
}

const parts = Array.from({length:4},() => ({pos:[],norm:[],idx:[]}));
function add(m, mat, t = [0,0,0], e = [0,0,0], s = [1,1,1]) {
  const d = parts[mat], base = d.pos.length/3;
  for (let i = 0; i < m.pos.length; i += 3) {
    const q = rot([m.pos[i]*s[0],m.pos[i+1]*s[1],m.pos[i+2]*s[2]],e);
    d.pos.push(q[0]+t[0],q[1]+t[1],q[2]+t[2]);
  }
  for (let i = 0; i < m.norm.length; i += 3)
    d.norm.push(...unit(rot([m.norm[i]/s[0],m.norm[i+1]/s[1],m.norm[i+2]/s[2]],e)));
  for (const i of m.idx) d.idx.push(i+base);
}

add(makeLathe([[.72,.25],[.84,.30],[.87,.36],[.84,.43],[.82,.48],[.86,.52],[.84,.59],
  [.79,.72],[.75,.80],[.78,.84],[.69,.96],[.56,1.10],[.38,1.22],[.16,1.29],[.025,1.31]],128,.86),0);
for (const [y,r] of [[.50,.855],[.82,.765]])
  add(makeLathe([[r-.025,y-.025],[r+.025,y-.01],[r+.025,y+.025],[r-.025,y+.04]],96,.86),0);

const a0 = Math.PI/2+.58, a1 = Math.PI*2.5-.58;
for (const [r,yt,yb,f] of [[.86,.30,-.02,.10],[.95,.02,-.36,.11],[1.04,-.34,-.76,.13]])
  add(makeArcPlate(r,yt,yb,a0,a1,96,f,.055,.88),0);
add(makeArcPlate(1.17,-.715,-.76,a0,a1,80,0,.06,.88),2);
add(makeArcPlate(.80,.59,.30,.16,Math.PI-.16,72,.035,.075,.86),0);
add(makeArcPlate(.845,.505,.415,.27,Math.PI-.27,80,0,.028,.86),1);
add(makeArcPlate(.86,.70,.58,.10,Math.PI-.10,80,.12,.065,.86),0);

add(makeBox(.74,.56,.28),0,[0,-.05,.64],[-.10,0,0]);
for (const q of [-1,1]) {
  add(makeBox(.30,.66,.30),0,[q*.46,-.12,.54],[0,q*.22,-q*.18]);
  add(makeBox(.20,.48,.30),0,[q*.37,-.46,.49],[.12,q*.12,q*.20]);
}
add(makeBox(.54,.25,.38),0,[0,-.51,.60],[.12,0,0]);
for (let i = 0; i < 5; i++) add(makeBox(.50-i*.025,.035,.06),2,[0,.10-i*.085,.805],[0,0,(i-2)*.015]);

for (const q of [-1,1]) {
  const e = [0,0,Math.PI/2];
  add(makeCylinder(.24,.18),0,[q*.91,.12,-.02],e);
  add(makeCylinder(.15,.205),2,[q*.91,.12,-.02],e);
  add(makeCylinder(.065,.22),3,[q*.91,.12,-.02],e);
  for (let i = 0; i < 5; i++) add(makeBox(.07,.032,.36),0,[q*1.015,.29-i*.085,-.02],[0,q*.12,0]);
}
add(makeCylinder(.15,.10),2,[0,.94,.67],[Math.PI/2,0,0]);
add(makeCylinder(.105,.12),3,[0,.94,.72],[Math.PI/2,0,0]);

const hornPath = [[.10,.92,.66],[.20,1.08,.68],[.38,1.23,.60],[.56,1.40,.49],[.70,1.59,.34]];
for (const q of [-1,1]) add(makeHorn(hornPath.map(([x,y,z]) => [q*x,y,z]),.075,.004,16,4),2);
for (let i = -2; i <= 2; i++) {
  const x = i*.14;
  add(makeHorn([[x,.60,-.60],[x,.34,-.76],[x,.02,-.86],[x,-.30,-.91],[x,-.55,-.86]],.022,.018,8,2),i === 0 ? 2 : 0);
}

const lo = [Infinity,Infinity,Infinity], hi = [-Infinity,-Infinity,-Infinity];
for (const g of parts) for (let i = 0; i < g.pos.length; i += 3) for (let k = 0; k < 3; k++) {
  lo[k] = Math.min(lo[k],g.pos[i+k]); hi[k] = Math.max(hi[k],g.pos[i+k]);
}
const center = lo.map((v,i) => (v+hi[i])/2); let radius2 = 0;
for (const g of parts) for (let i = 0; i < g.pos.length; i += 3) {
  for (let k = 0; k < 3; k++) g.pos[i+k] -= center[k];
  radius2 = Math.max(radius2,g.pos[i]**2+g.pos[i+1]**2+g.pos[i+2]**2);
}
const scale = 1.8/Math.sqrt(radius2);
for (const g of parts) g.pos = g.pos.map(v => v*scale);

const materials = [
  {name:'Obsidian Carbon Armor',pbrMetallicRoughness:{baseColorFactor:[.10,.12,.18,1],metallicFactor:.85,roughnessFactor:.28}},
  {name:'Tactical Cyan Visor Emissive',pbrMetallicRoughness:{baseColorFactor:[0,.92,1,1],metallicFactor:.15,roughnessFactor:.12},emissiveFactor:[0,.95,1]},
  {name:'Forged Gold Crest',pbrMetallicRoughness:{baseColorFactor:[.96,.78,.26,1],metallicFactor:.94,roughnessFactor:.20}},
  {name:'Crimson-Magenta Sensor Accent',pbrMetallicRoughness:{baseColorFactor:[1,.14,.55,1],metallicFactor:.3,roughnessFactor:.22},emissiveFactor:[1,.12,.52]}
];
let bin = Buffer.alloc(0); const bufferViews = [], accessors = [];
const f32 = a => { const b = Buffer.alloc(a.length*4); for (let i=0;i<a.length;i++) b.writeFloatLE(a[i],i*4); return b; };
const u32 = a => { const b = Buffer.alloc(a.length*4); for (let i=0;i<a.length;i++) b.writeUInt32LE(a[i],i*4); return b; };
function view(data,target) {
  bin = Buffer.concat([bin,Buffer.alloc((4-bin.length%4)%4)]);
  const v = {buffer:0,byteOffset:bin.length,byteLength:data.length};
  if (target) v.target = target;
  bufferViews.push(v); bin = Buffer.concat([bin,data]); return bufferViews.length-1;
}
function acc(a,type,target=0,bounds=false,index=false) {
  const n = {SCALAR:1,VEC3:3,VEC4:4}[type];
  const A = {bufferView:view(index?u32(a):f32(a),target),componentType:index?5125:5126,count:a.length/n,type};
  if (bounds) {
    const mn = Array(n).fill(Infinity), mx = Array(n).fill(-Infinity);
    for (let i=0;i<a.length;i++) { const k=i%n; mn[k]=Math.min(mn[k],a[i]); mx[k]=Math.max(mx[k],a[i]); }
    A.min=mn; A.max=mx;
  }
  accessors.push(A); return accessors.length-1;
}

const meshes = [], nodes = [{name:'RONIN MK-IV // 赛博武士义体头盔',children:[]}];
let triangles = 0, vertices = 0;
for (let i=0;i<parts.length;i++) {
  const g = parts[i], P = acc(g.pos,'VEC3',34962,true), N = acc(g.norm,'VEC3',34962), I = acc(g.idx,'SCALAR',34963,false,true);
  const mi = meshes.length;
  meshes.push({name:materials[i].name,primitives:[{attributes:{POSITION:P,NORMAL:N},indices:I,material:i,mode:4}]});
  nodes[0].children.push(nodes.length); nodes.push({name:materials[i].name,mesh:mi});
  triangles += g.idx.length/3; vertices += g.pos.length/3;
}
const times = [], quats = []; let previous;
for (let i=0;i<=48;i++) {
  const t = 12*i/48, a = Math.PI*i/48;
  let q = [0,Math.sin(a),0,Math.cos(a)];
  if (previous && dot(q,previous)<0) q = q.map(v => -v);
  previous=q; times.push(t); quats.push(...q);
}
const input = acc(times,'SCALAR',0,true), output = acc(quats,'VEC4');
const animations = [{name:'12s Gentle Turntable',samplers:[{input,output,interpolation:'LINEAR'}],
  channels:[{sampler:0,target:{node:0,path:'rotation'}}]}];
bin = Buffer.concat([bin,Buffer.alloc((4-bin.length%4)%4)]);
const gltf = {asset:{version:'2.0',generator:'RONIN MK-IV procedural forge'},scene:0,
  scenes:[{name:'RONIN MK-IV // 赛博武士义体头盔',nodes:[0]}],nodes,meshes,materials,animations,
  accessors,bufferViews,buffers:[{byteLength:bin.length}]};
const rawJSON = Buffer.from(JSON.stringify(gltf));
const json = Buffer.concat([rawJSON,Buffer.alloc((4-rawJSON.length%4)%4,0x20)]);
const chunk = (type,data) => { const h=Buffer.alloc(8); h.writeUInt32LE(data.length,0); h.writeUInt32LE(type,4); return Buffer.concat([h,data]); };
const header = Buffer.alloc(12); header.writeUInt32LE(0x46546c67,0); header.writeUInt32LE(2,4);
header.writeUInt32LE(12+8+json.length+8+bin.length,8);
const glb = Buffer.concat([header,chunk(0x4e4f534a,json),chunk(0x004e4942,bin)]);
const out = path.resolve('scripts/works-seed-data/ronin-helmet.glb');
fs.mkdirSync(path.dirname(out),{recursive:true}); fs.writeFileSync(out,glb);
console.log(JSON.stringify({triangles,vertices,materials:materials.length,animations:animations.length,sizeBytes:glb.length}));