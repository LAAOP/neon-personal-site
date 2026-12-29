import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { deflateSync } from 'node:zlib';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const OUT_PATH = path.join(__dirname, 'blackwall-gate.png');

const W = 1920;
const H = 1080;
const bufR = new Float32Array(W * H);
const bufG = new Float32Array(W * H);
const bufB = new Float32Array(W * H);

function hash2(x, y) {
  let n = Math.imul(x, 374761393) ^ Math.imul(y, 668265263) ^ 0x9e3779b9;
  n = Math.imul(n ^ (n >>> 13), 1274126177);
  return ((n ^ (n >>> 16)) >>> 0) / 4294967296;
}

function noise2(x, y) {
  const X = Math.floor(x);
  const Y = Math.floor(y);
  let u = x - X;
  let v = y - Y;
  u = u * u * (3 - 2 * u);
  v = v * v * (3 - 2 * v);
  const a = hash2(X, Y);
  const b = hash2(X + 1, Y);
  const c = hash2(X, Y + 1);
  const d = hash2(X + 1, Y + 1);
  return a + (b - a) * u + (c - a) * v + (a - b - c + d) * u * v;
}

function fbm(x, y) {
  let val = 0;
  let amp = 0.5;
  let sum = 0;
  for (let o = 0; o < 5; o++) {
    val += amp * noise2(x, y);
    sum += amp;
    x = x * 2.04 + 17.3;
    y = y * 2.04 + 9.1;
    amp *= 0.5;
  }
  return val / sum;
}

// 1. 背景天空、体积雾、黑墙巨门主结构与透视地平线
const horizonY = 0.67;
for (let y = 0; y < H; y++) {
  const ny = y / H;
  for (let x = 0; x < W; x++) {
    const nx = x / W;
    const cx = (nx - 0.5) * (W / H);
    const cy = ny - 0.5;
    const idx = y * W + x;

    // 基础深空蓝黑 + 暴风数据云
    const cloud = fbm(cx * 2.4 + 4.1, cy * 2.4 - 1.7);
    let r = 0.015 + 0.045 * cloud;
    let g = 0.022 + 0.065 * cloud;
    let b = 0.055 + 0.115 * cloud;

    // 中心裂隙赤红-品红能量辐射 + 两侧青色网络回波
    const distGate = Math.hypot(cx * 1.15, (ny - 0.48) * 1.05);
    const coreGlow = Math.exp(-distGate * distGate * 4.2);
    const cyanHalo = Math.exp(-Math.pow(Math.abs(cx) - 0.34, 2) * 18 - Math.pow(ny - 0.46, 2) * 6);
    r += coreGlow * 1.25 + cyanHalo * 0.04;
    g += coreGlow * 0.12 + cyanHalo * 0.48;
    b += coreGlow * 0.32 + cyanHalo * 0.65;

    // 放射状体积光柱（来自巨门裂隙）
    const ang = Math.atan2(ny - 0.52, cx);
    const rays = Math.pow(Math.max(0, Math.sin(ang * 14 + cloud * 2.2)), 4) * Math.exp(-distGate * 2.1);
    r += rays * 0.55;
    g += rays * 0.12;
    b += rays * 0.25;

    // 巨型黑曜石双门柱与横梁剪影（Blackwall Monolith Gate）
    const absX = Math.abs(cx);
    const inPillar = absX > 0.21 && absX < 0.42 && ny > 0.07 && ny < horizonY + 0.02;
    const inButtress = absX > 0.42 && absX < 0.58 && ny > 0.25 + (absX - 0.42) * 1.55 && ny < horizonY + 0.02;
    const inLintel = absX < 0.45 && ny > 0.06 && ny < 0.18;
    const inPortal = absX <= 0.21 && ny >= 0.18 && ny < horizonY;

    if (inPortal) {
      // 门内：黑墙几何能量栅格屏障 + 数据深渊
      const gx = Math.abs(((cx * 26) % 1 + 1) % 1 - 0.5);
      const gy = Math.abs(((ny * 26) % 1 + 1) % 1 - 0.5);
      const diag = Math.abs((((cx + ny) * 18) % 1 + 1) % 1 - 0.5);
      const lattice =
        Math.exp(-Math.pow(Math.min(gx, gy) * 18, 2)) * 0.85 +
        Math.exp(-Math.pow(diag * 22, 2)) * 0.55;
      const rift = Math.exp(-Math.pow(cx * 14 + (fbm(cx * 8, ny * 11) - 0.5) * 1.8, 2));
      const scan = 0.85 + 0.15 * Math.sin(y * 0.7);
      r = (0.04 + lattice * 0.95 + rift * 2.2) * scan;
      g = (0.015 + lattice * 0.14 + rift * 0.35 + (1 - Math.abs(cx) / 0.21) * 0.12) * scan;
      b = (0.05 + lattice * 0.38 + rift * 0.55) * scan;
    } else if (inPillar || inButtress || inLintel) {
      // 巨构装甲表面：暗黑黑曜石 + 边缘青/红轮廓光 + 竖向电路导槽
      const bevel = inPillar ? Math.exp(-Math.pow((absX - 0.215) * 70, 2)) : 0;
      const outerRim = inPillar ? Math.exp(-Math.pow((absX - 0.415) * 70, 2)) : 0;
      const slot = Math.abs(((absX * 48) % 1 + 1) % 1 - 0.5) < 0.05 && ny > 0.18 && ny < 0.62 ? 1 : 0;
      const tex = fbm(cx * 14, ny * 14) * 0.03;
      r = 0.018 + tex + bevel * 1.35 + outerRim * 0.05 + slot * 0.03;
      g = 0.022 + tex + bevel * 0.15 + outerRim * 0.55 + slot * 0.42;
      b = 0.035 + tex + bevel * 0.32 + outerRim * 0.75 + slot * 0.58;
    } else if (ny >= horizonY) {
      // 下方湿润镜像数据平台 + 赛博透视网格 + 门影倒影
      const depth = Math.max(0.015, ny - horizonY);
      const pz = 0.12 / depth;
      const px = cx * pz;
      const lineX = Math.abs(((px * 1.6) % 1 + 1) % 1 - 0.5);
      const lineZ = Math.abs(((pz * 1.2) % 1 + 1) % 1 - 0.5);
      const grid = (Math.exp(-Math.pow(lineX * 26, 2)) + Math.exp(-Math.pow(lineZ * 24, 2))) * Math.exp(-depth * 4.5);
      const reflectPortal = Math.exp(-Math.pow(cx * 5.2, 2)) * Math.exp(-depth * 3.2);
      const ripple = 0.7 + 0.3 * noise2(cx * 28, ny * 90);
      r = 0.012 + reflectPortal * 0.95 * ripple + grid * 0.12;
      g = 0.02 + reflectPortal * 0.12 * ripple + grid * 0.75;
      b = 0.042 + reflectPortal * 0.32 * ripple + grid * 0.95;
    } else if (absX > 0.56 && ny > 0.52) {
      // 远处霓虹都市天际线剪影
      const col = Math.floor((cx + 1.5) * 42);
      const bh = 0.54 + hash2(col, 91) * 0.12;
      if (ny > bh) {
        const winX = Math.abs(((cx * 180) % 1 + 1) % 1 - 0.5) < 0.18;
        const winY = Math.abs(((ny * 140) % 1 + 1) % 1 - 0.5) < 0.15;
        const lit = winX && winY && hash2(Math.floor(cx * 180), Math.floor(ny * 140)) > 0.76;
        r = 0.012 + (lit ? 0.45 : 0);
        g = 0.018 + (lit ? 0.65 : 0);
        b = 0.032 + (lit ? 0.75 : 0);
      }
    }

    // 底部地平线体积雾带
    const fog = Math.exp(-Math.pow((ny - horizonY) * 14, 2)) * (0.4 + 0.6 * cloud);
    r += fog * 0.28;
    g += fog * 0.16;
    b += fog * 0.32;

    bufR[idx] = r;
    bufG[idx] = g;
    bufB[idx] = b;
  }
}

function addGlowDisc(cx, cy, rad, cr, cg, cb, strength = 1) {
  const x0 = Math.max(0, Math.floor(cx - rad * 3));
  const x1 = Math.min(W - 1, Math.ceil(cx + rad * 3));
  const y0 = Math.max(0, Math.floor(cy - rad * 3));
  const y1 = Math.min(H - 1, Math.ceil(cy + rad * 3));
  for (let y = y0; y <= y1; y++) {
    for (let x = x0; x <= x1; x++) {
      const d = Math.hypot(x - cx, y - cy) / rad;
      const g = Math.exp(-d * d * 1.4) * strength;
      const i = y * W + x;
      bufR[i] += cr * g;
      bufG[i] += cg * g;
      bufB[i] += cb * g;
    }
  }
}

function drawLine(x0, y0, x1, y1, cr, cg, cb, alpha = 0.85, thick = 1) {
  const steps = Math.max(1, Math.ceil(Math.hypot(x1 - x0, y1 - y0)));
  for (let s = 0; s <= steps; s++) {
    const px = Math.round(x0 + ((x1 - x0) * s) / steps);
    const py = Math.round(y0 + ((y1 - y0) * s) / steps);
    for (let dy = -thick; dy <= thick; dy++) {
      for (let dx = -thick; dx <= thick; dx++) {
        const xx = px + dx;
        const yy = py + dy;
        if (xx < 0 || xx >= W || yy < 0 || yy >= H) continue;
        const w = Math.exp(-(dx * dx + dy * dy) * 0.7) * alpha;
        const i = yy * W + xx;
        bufR[i] += cr * w;
        bufG[i] += cg * w;
        bufB[i] += cb * w;
      }
    }
  }
}

// 2. 门内赤红/霓虹青闪电电弧
for (let arc = 0; arc < 10; arc++) {
  let px = W * (0.43 + hash2(arc, 7) * 0.14);
  let py = H * (0.20 + hash2(arc, 13) * 0.15);
  const isCyan = arc % 3 === 0;
  for (let seg = 0; seg < 14; seg++) {
    const nx = px + (hash2(arc * 31 + seg, 19) - 0.5) * 68;
    const ny = py + 24 + hash2(arc * 31 + seg, 23) * 26;
    if (ny > H * horizonY) break;
    drawLine(
      px,
      py,
      nx,
      ny,
      isCyan ? 0.1 : 1.5,
      isCyan ? 1.3 : 0.22,
      isCyan ? 1.6 : 0.48,
      0.75,
      1
    );
    px = nx;
    py = ny;
  }
}

// 3. 前景悬浮侦察无人机剪影 + 青色扫描锥（营造宏大尺度感）
const drones = [
  [W * 0.36, H * 0.52, 16],
  [W * 0.62, H * 0.47, 13],
  [W * 0.47, H * 0.58, 10],
];
for (const [dx, dy, sz] of drones) {
  for (let y = Math.floor(dy - sz); y <= Math.ceil(dy + sz); y++) {
    for (let x = Math.floor(dx - sz * 2.2); x <= Math.ceil(dx + sz * 2.2); x++) {
      if (x < 0 || x >= W || y < 0 || y >= H) continue;
      const rx = (x - dx) / (sz * 1.9);
      const ry = (y - dy) / (sz * 0.55);
      if (rx * rx + ry * ry < 1) {
        const i = y * W + x;
        bufR[i] *= 0.08;
        bufG[i] *= 0.08;
        bufB[i] *= 0.12;
      }
    }
  }
  addGlowDisc(dx, dy, sz * 0.42, 0.15, 1.4, 1.6, 0.9);
  addGlowDisc(dx - sz * 1.4, dy, sz * 0.22, 1.4, 0.18, 0.42, 0.7);
  addGlowDisc(dx + sz * 1.4, dy, sz * 0.22, 1.4, 0.18, 0.42, 0.7);
}

// 4. 漂浮星尘与数据粒子
for (let p = 0; p < 260; p++) {
  const px = hash2(p, 101) * W;
  const py = hash2(p, 211) * H * 0.85;
  const cyan = p % 2 === 0;
  const rad = 1.2 + hash2(p, 307) * 3.2;
  addGlowDisc(px, py, rad, cyan ? 0.1 : 1.3, cyan ? 1.15 : 0.2, cyan ? 1.35 : 0.45, 0.48);
}

// 5. 四角极简赛博 HUD 边角线框
for (const [x, y, sx, sy] of [
  [54, 54, 1, 1],
  [W - 54, 54, -1, 1],
  [54, H - 54, 1, -1],
  [W - 54, H - 54, -1, -1],
]) {
  drawLine(x, y, x + sx * 96, y, 0.08, 0.95, 1.1, 0.7, 1);
  drawLine(x, y, x, y + sy * 64, 0.08, 0.95, 1.1, 0.7, 1);
  drawLine(x + sx * 12, y + sy * 12, x + sx * 42, y + sy * 12, 1.1, 0.15, 0.4, 0.55, 0);
}

// 6. ACES Filmic 色调映射 + Gamma 2.2 + 写无损 PNG
function aces(x) {
  const a = 2.51;
  const b = 0.03;
  const c = 2.43;
  const d = 0.59;
  const e = 0.14;
  return Math.max(0, Math.min(1, (x * (a * x + b)) / (x * (c * x + d) + e)));
}

const stride = W * 3 + 1;
const raw = Buffer.alloc(stride * H);
for (let y = 0; y < H; y++) {
  const v = (y - H / 2) / H;
  const rowBase = y * stride;
  raw[rowBase] = 0;
  for (let x = 0; x < W; x++) {
    const u = (x - W / 2) / W;
    const vig = 1 - 0.34 * Math.min(1, u * u * 2.2 + v * v * 2.4);
    const i = y * W + x;
    const o = rowBase + 1 + x * 3;
    raw[o] = Math.round(Math.pow(aces(bufR[i] * vig * 1.15), 1 / 2.2) * 255);
    raw[o + 1] = Math.round(Math.pow(aces(bufG[i] * vig * 1.15), 1 / 2.2) * 255);
    raw[o + 2] = Math.round(Math.pow(aces(bufB[i] * vig * 1.15), 1 / 2.2) * 255);
  }
}

const CRC_TABLE = new Uint32Array(256);
for (let n = 0; n < 256; n++) {
  let c = n;
  for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
  CRC_TABLE[n] = c >>> 0;
}
function crc32(buf) {
  let c = ~0;
  for (let i = 0; i < buf.length; i++) c = CRC_TABLE[(c ^ buf[i]) & 255] ^ (c >>> 8);
  return (c ^ ~0) >>> 0;
}
function pngChunk(type, data) {
  const t = Buffer.from(type, 'ascii');
  const out = Buffer.alloc(data.length + 12);
  out.writeUInt32BE(data.length, 0);
  t.copy(out, 4);
  data.copy(out, 8);
  out.writeUInt32BE(crc32(Buffer.concat([t, data])), 8 + data.length);
  return out;
}

const ihdr = Buffer.alloc(13);
ihdr.writeUInt32BE(W, 0);
ihdr.writeUInt32BE(H, 4);
ihdr[8] = 8; // bit depth
ihdr[9] = 2; // RGB
ihdr[10] = 0;
ihdr[11] = 0;
ihdr[12] = 0;

const png = Buffer.concat([
  Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]),
  pngChunk('IHDR', ihdr),
  pngChunk('IDAT', deflateSync(raw, { level: 6 })),
  pngChunk('IEND', Buffer.alloc(0)),
]);

fs.writeFileSync(OUT_PATH, png);
console.log(`[gen-blackwall-gate] Generated ${OUT_PATH} (${png.length} bytes, ${W}x${H})`);
