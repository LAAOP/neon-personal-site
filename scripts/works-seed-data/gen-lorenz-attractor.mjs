import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import zlib from 'node:zlib';

const W = 1920, H = 1080, N = W * H;
const BW = 480, BH = 270, BN = BW * BH;
const rBuf = new Float32Array(N), gBuf = new Float32Array(N), bBuf = new Float32Array(N);
const here = path.dirname(fileURLToPath(import.meta.url));
const root = path.basename(here) === 'scripts' ? path.dirname(here) : process.cwd();
const file = path.join(root, 'scripts', 'works-seed-data', 'lorenz-neon-field.png');

const steps = 600000, dt = 0.0025, half = dt / 2, sixth = dt / 6, beta = 8 / 3;
const cy = Math.cos(-0.72), sy = Math.sin(-0.72);
const cp = Math.cos(0.16), sp = Math.sin(0.16);
const crl = Math.cos(-0.08), srl = Math.sin(-0.08);
const clamp = (v, a = 0, b = 1) => Math.max(a, Math.min(b, v));

for (let tr = 0; tr < 5; tr++) {
  let x = 1 + (tr - 2) * 0.0003, y = 1 - (tr - 2) * 0.0002, z = 1;
  for (let n = 0; n < steps; n++) {
    const k1x = 10 * (y - x), k1y = x * (28 - z) - y, k1z = x * y - beta * z;
    const x2 = x + k1x * half, y2 = y + k1y * half, z2 = z + k1z * half;
    const k2x = 10 * (y2 - x2), k2y = x2 * (28 - z2) - y2, k2z = x2 * y2 - beta * z2;
    const x3 = x + k2x * half, y3 = y + k2y * half, z3 = z + k2z * half;
    const k3x = 10 * (y3 - x3), k3y = x3 * (28 - z3) - y3, k3z = x3 * y3 - beta * z3;
    const x4 = x + k3x * dt, y4 = y + k3y * dt, z4 = z + k3z * dt;
    const k4x = 10 * (y4 - x4), k4y = x4 * (28 - z4) - y4, k4z = x4 * y4 - beta * z4;
    x += sixth * (k1x + 2 * k2x + 2 * k3x + k4x);
    y += sixth * (k1y + 2 * k2y + 2 * k3y + k4y);
    z += sixth * (k1z + 2 * k2z + 2 * k3z + k4z);
    if (n < 4000) continue;

    const vx = 10 * (y - x), vy = x * (28 - z) - y, vz = x * y - beta * z;
    const speed = Math.sqrt(vx * vx + vy * vy + vz * vz);
    const sn = clamp((Math.log1p(speed) - 2.7) / 2.8);
    const a = cy * x - sy * y, b = sy * x + cy * y, zz = z - 25;
    const depth = cp * b + sp * zz, vertical = -sp * b + cp * zz;
    const u = crl * a - srl * vertical, v = srl * a + crl * vertical;
    const perspective = 1 / Math.max(0.75, 1 + depth * 0.004);
    const px = 960 + u * 29 * perspective, py = 548 - v * 20.5 * perspective;
    if (px < 1 || py < 1 || px >= W - 1 || py >= H - 1) continue;

    const wing = clamp((u + 22) / 44);
    const hue = clamp(0.68 * wing + 0.22 * sn + 0.10 * clamp(z / 50));
    let cr, cg, cb, s;
    if (hue < 0.30) {
      s = hue / 0.30; s = s * s * (3 - 2 * s);
      cr = 0.018 * (1 - s); cg = 0.006 + 0.946941 * s; cb = 0.09 + 0.91 * s;
    } else if (hue < 0.67) {
      s = (hue - 0.30) / 0.37; s = s * s * (3 - 2 * s);
      cr = s; cg = 0.952941 - 0.835294 * s; cb = 1 - 0.435294 * s;
    } else {
      s = (hue - 0.67) / 0.33; s = s * s * (3 - 2 * s);
      cr = 1; cg = 0.117647 + 0.839216 * s; cb = 0.564706 + 0.235294 * s;
    }
    const energy = 0.018 * (0.7 + 0.5 * sn) * (0.92 + 0.08 * perspective);
    const x0 = px | 0, y0 = py | 0, fx = px - x0, fy = py - y0;
    for (let j = 0; j < 4; j++) {
      const w = energy * ((j & 1) ? fx : 1 - fx) * ((j & 2) ? fy : 1 - fy);
      const p = (y0 + (j >> 1)) * W + x0 + (j & 1);
      rBuf[p] += cr * w; gBuf[p] += cg * w; bBuf[p] += cb * w;
    }
  }
}

let bloomR = new Float32Array(BN), bloomG = new Float32Array(BN), bloomB = new Float32Array(BN);
for (let by = 0; by < BH; by++) for (let bx = 0; bx < BW; bx++) {
  let r = 0, g = 0, b = 0;
  for (let yy = 0; yy < 4; yy++) {
    let p = (by * 4 + yy) * W + bx * 4;
    for (let xx = 0; xx < 4; xx++, p++) { r += rBuf[p]; g += gBuf[p]; b += bBuf[p]; }
  }
  const q = by * BW + bx;
  bloomR[q] = r / 16; bloomG[q] = g / 16; bloomB[q] = b / 16;
}

function blurBox(a) {
  const t = new Float32Array(BN), o = new Float32Array(BN), radius = 6, norm = 1 / 13;
  for (let y = 0; y < BH; y++) {
    const row = y * BW; let sum = 0;
    for (let k = -radius; k <= radius; k++) sum += a[row + clamp(k, 0, BW - 1)];
    for (let x = 0; x < BW; x++) {
      t[row + x] = sum * norm;
      sum += a[row + Math.min(BW - 1, x + radius + 1)] - a[row + Math.max(0, x - radius)];
    }
  }
  for (let x = 0; x < BW; x++) {
    let sum = 0;
    for (let k = -radius; k <= radius; k++) sum += t[clamp(k, 0, BH - 1) * BW + x];
    for (let y = 0; y < BH; y++) {
      o[y * BW + x] = sum * norm;
      sum += t[Math.min(BH - 1, y + radius + 1) * BW + x] - t[Math.max(0, y - radius) * BW + x];
    }
  }
  return o;
}
bloomR = blurBox(bloomR); bloomG = blurBox(bloomG); bloomB = blurBox(bloomB);

const frame = new Uint8Array(N), margin = 44, length = 118;
for (let i = 0; i < length; i++) for (let t = 0; t < 2; t++) {
  frame[(margin + t) * W + margin + i] = 1;
  frame[(margin + t) * W + W - 1 - margin - i] = 1;
  frame[(H - 1 - margin - t) * W + margin + i] = 1;
  frame[(H - 1 - margin - t) * W + W - 1 - margin - i] = 1;
  frame[(margin + i) * W + margin + t] = 1;
  frame[(margin + i) * W + W - 1 - margin - t] = 1;
  frame[(H - 1 - margin - i) * W + margin + t] = 1;
  frame[(H - 1 - margin - i) * W + W - 1 - margin - t] = 1;
}

function tone(x) {
  x = Math.log1p(x * 1.25);
  return Math.min(1, x * (2.51 * x + 0.03) / (x * (2.43 * x + 0.59) + 0.14));
}
const raw = Buffer.alloc((W * 3 + 1) * H);
let offset = 0, index = 0;
for (let y = 0; y < H; y++) {
  raw[offset++] = 0;
  const dy = (y - H / 2) / (H / 2);
  for (let x = 0; x < W; x++, index++) {
    const dx = (x - W / 2) / (W / 2);
    const vig = Math.max(0, 1 - Math.sqrt(dx * dx + dy * dy) * 0.82);
    let bgR = 4 + 6 * vig, bgG = 6 + 10 * vig, bgB = 16 + 20 * vig;
    const grid = (x === 960 || y === 540) ? 3 : (x % 160 === 0 || y % 120 === 0) ? 2.2 : (x % 40 === 0 || y % 40 === 0) ? 0.45 : 0;
    bgR += grid * 0.25; bgG += grid * 0.7; bgB += grid;
    if (frame[index]) { bgR = 18; bgG = 76; bgB = 92; }
    const bi = (y >> 2) * BW + (x >> 2), exposure = 0.72 + 0.28 * vig;
    const hr = (rBuf[index] + bloomR[bi] * 1.8) * exposure;
    const hg = (gBuf[index] + bloomG[bi] * 1.8) * exposure;
    const hb = (bBuf[index] + bloomB[bi] * 1.8) * exposure;
    let cr = Math.pow(tone(hr), 1 / 2.2), cg = Math.pow(tone(hg), 1 / 2.2), cb = Math.pow(tone(hb), 1 / 2.2);
    const lum = hr * 0.2126 + hg * 0.7152 + hb * 0.0722;
    const knot = clamp((Math.log1p(lum) - 1.75) * 0.24, 0, 0.72);
    cr += (1 - cr) * knot; cg += (0.956863 - cg) * knot; cb += (0.8 - cb) * knot;
    raw[offset++] = bgR + (255 - bgR) * cr;
    raw[offset++] = bgG + (255 - bgG) * cg;
    raw[offset++] = bgB + (255 - bgB) * cb;
  }
}

const crcTable = new Uint32Array(256);
for (let n = 0; n < 256; n++) {
  let c = n;
  for (let k = 0; k < 8; k++) c = (c & 1) ? 0xEDB88320 ^ (c >>> 1) : c >>> 1;
  crcTable[n] = c >>> 0;
}
function crc32(buf) {
  let c = 0xFFFFFFFF;
  for (let i = 0; i < buf.length; i++) c = crcTable[(c ^ buf[i]) & 255] ^ (c >>> 8);
  return (c ^ 0xFFFFFFFF) >>> 0;
}
function chunk(type, data) {
  const out = Buffer.allocUnsafe(data.length + 12);
  out.writeUInt32BE(data.length, 0); out.write(type, 4, 4, 'ascii'); data.copy(out, 8);
  out.writeUInt32BE(crc32(out.subarray(4, data.length + 8)), data.length + 8);
  return out;
}
const ihdr = Buffer.alloc(13);
ihdr.writeUInt32BE(W, 0); ihdr.writeUInt32BE(H, 4); ihdr[8] = 8; ihdr[9] = 2;
const png = Buffer.concat([
  Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]), chunk('IHDR', ihdr),
  chunk('IDAT', zlib.deflateSync(raw, { level: 6 })), chunk('IEND', Buffer.alloc(0))
]);
fs.mkdirSync(path.dirname(file), { recursive: true });
fs.writeFileSync(file, png);
console.log(JSON.stringify({ file, width: W, height: H, sizeBytes: png.length, samples: steps * 5 }));