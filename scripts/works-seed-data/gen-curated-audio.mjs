#!/usr/bin/env node
/**
 * Cyber Atelier 原创赛博电子音乐 & 黑胶封面程序化生成器（零依赖 Node.js 24 ESM）
 * 生成：
 *  - 5 首标准 RIFF/WAVE 16-bit PCM 22050 Hz 立体声原声 (.wav, 18-22s, 1.5-1.9 MB)
 *  - 5 张 1024x1024 赛博黑胶专辑无损封面 (.png)
 *  - curated-audio-meta.json (含 duration_sec / bpm / key / 128 桶归一化 waveform)
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { deflateSync } from 'node:zlib';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const OUT_DIR = __dirname;
const TAU = Math.PI * 2;
const SR = 22050;
const NYQUIST = SR * 0.5;

// ---------------------------------------------------------------------------
// Deterministic PRNG & Musical Pitch Helpers
// ---------------------------------------------------------------------------
function makeRng(seed) {
  let s = seed >>> 0;
  return () => {
    s = (Math.imul(s, 1664525) + 1013904223) >>> 0;
    return s / 4294967296;
  };
}

const midiToFreq = (m) => 440 * Math.pow(2, (m - 69) / 12);

// ---------------------------------------------------------------------------
// Band-Limited Additive Wavetable Cache (Zero Aliasing at 22050 Hz!)
// ---------------------------------------------------------------------------
const WT_SIZE = 2048;
const wtCache = new Map();

function getBandlimitedWave(type, maxHarmonics) {
  const h = Math.max(1, Math.min(64, maxHarmonics | 0));
  const key = `${type}:${h}`;
  let tbl = wtCache.get(key);
  if (tbl) return tbl;
  tbl = new Float32Array(WT_SIZE + 1);
  let maxAbs = 0;
  for (let k = 1; k <= h; k++) {
    let amp = 0;
    if (type === 'saw') {
      amp = (k % 2 === 1 ? 1 : -1) / k;
    } else if (type === 'square') {
      if (k % 2 === 1) amp = 1 / k;
    } else if (type === 'tri') {
      if (k % 2 === 1) amp = (((k - 1) / 2) % 2 === 0 ? 1 : -1) / (k * k);
    } else if (type === 'warm_saw') {
      // Gently rolled-off analog sawtooth
      amp = ((k % 2 === 1 ? 1 : -1) / k) * Math.exp(-k * 0.045);
    } else if (type === 'pulse25') {
      amp = (2 / (k * Math.PI)) * Math.sin(k * Math.PI * 0.25);
    }
    if (!amp) continue;
    // Lanczos sigma factor to suppress Gibbs ringing
    const sigma = k < h ? Math.sin((Math.PI * k) / h) / ((Math.PI * k) / h) : 0.6;
    const wAmp = amp * sigma;
    for (let i = 0; i < WT_SIZE; i++) {
      tbl[i] += wAmp * Math.sin((TAU * k * i) / WT_SIZE);
    }
  }
  for (let i = 0; i < WT_SIZE; i++) {
    const a = Math.abs(tbl[i]);
    if (a > maxAbs) maxAbs = a;
  }
  if (maxAbs > 1e-6) {
    for (let i = 0; i < WT_SIZE; i++) tbl[i] /= maxAbs;
  }
  tbl[WT_SIZE] = tbl[0];
  wtCache.set(key, tbl);
  return tbl;
}

function sampleWT(tbl, phase01) {
  const p = ((phase01 % 1) + 1) % 1;
  const fIdx = p * WT_SIZE;
  const idx = fIdx | 0;
  const frac = fIdx - idx;
  return tbl[idx] + (tbl[idx + 1] - tbl[idx]) * frac;
}

function harmonicsForFreq(freq, cap = 36) {
  return Math.max(1, Math.min(cap, Math.floor((NYQUIST * 0.84) / Math.max(20, freq))));
}

// ---------------------------------------------------------------------------
// State-Variable Filter (2-pole resonant LPF / BPF / HPF)
// ---------------------------------------------------------------------------
function makeSVF() {
  return { ic1: 0, ic2: 0 };
}
function svfTick(st, x, cutoffHz, q = 0.707, mode = 'lp') {
  const fc = Math.max(25, Math.min(NYQUIST * 0.88, cutoffHz));
  const g = Math.tan((Math.PI * fc) / SR);
  const k = 1 / Math.max(0.5, q);
  const a1 = 1 / (1 + g * (g + k));
  const a2 = g * a1;
  const a3 = g * a2;
  const v3 = x - st.ic2;
  const v1 = a1 * st.ic1 + a2 * v3;
  const v2 = st.ic2 + a2 * st.ic1 + a3 * v3;
  st.ic1 = 2 * v1 - st.ic1;
  st.ic2 = 2 * v2 - st.ic2;
  if (mode === 'bp') return v1;
  if (mode === 'hp') return x - k * v1 - v2;
  return v2;
}

// ---------------------------------------------------------------------------
// Stereo Track Canvas & Instrument Synthesizers
// ---------------------------------------------------------------------------
function createCanvas(durationSec, tailSec = 2.6) {
  const mainLen = Math.round(durationSec * SR);
  const totalLen = mainLen + Math.round(tailSec * SR);
  return {
    mainLen,
    totalLen,
    dryL: new Float32Array(totalLen),
    dryR: new Float32Array(totalLen),
    sendL: new Float32Array(totalLen),
    sendR: new Float32Array(totalLen),
    delayL: new Float32Array(totalLen),
    delayR: new Float32Array(totalLen),
  };
}

function addSample(cv, idx, l, r, revSend = 0, delSend = 0) {
  if (idx < 0 || idx >= cv.totalLen) return;
  cv.dryL[idx] += l;
  cv.dryR[idx] += r;
  if (revSend > 0) {
    cv.sendL[idx] += l * revSend;
    cv.sendR[idx] += r * revSend;
  }
  if (delSend > 0) {
    cv.delayL[idx] += l * delSend;
    cv.delayR[idx] += r * delSend;
  }
}

function panGains(pan) {
  const p = Math.max(-1, Math.min(1, pan));
  const a = (p + 1) * Math.PI * 0.25;
  return [Math.cos(a), Math.sin(a)];
}

function adsr(t, dur, a, d, s, r) {
  if (t < 0) return 0;
  if (t < a) return a > 0 ? t / a : 1;
  if (t < dur) {
    const td = t - a;
    if (td < d) return 1 - (1 - s) * (td / Math.max(1e-5, d));
    return s;
  }
  const tr = t - dur;
  if (tr >= r) return 0;
  const relStart = dur < a ? (a > 0 ? dur / a : 1) : (dur - a < d ? 1 - (1 - s) * ((dur - a) / Math.max(1e-5, d)) : s);
  return relStart * Math.pow(1 - tr / Math.max(1e-5, r), 1.6);
}

// 1. Warm Analog Supersaw Pad
function playPadNote(cv, startSec, durSec, midi, opts = {}) {
  const {
    amp = 0.14,
    wave = 'warm_saw',
    detuneCents = 8,
    cutoff = 1400,
    cutoffLfo = 420,
    lfoRate = 0.25,
    q = 0.85,
    pan = 0,
    a = 0.35, d = 0.4, s = 0.78, r = 0.9,
    revSend = 0.42,
    delSend = 0.08,
  } = opts;
  const freq = midiToFreq(midi);
  const wt = getBandlimitedWave(wave, harmonicsForFreq(freq, 26));
  const det1 = Math.pow(2, -detuneCents / 1200);
  const det2 = Math.pow(2, detuneCents / 1200);
  const startIdx = Math.round(startSec * SR);
  const len = Math.round((durSec + r) * SR);
  const svfL = makeSVF(), svfR = makeSVF();
  const [gL, gR] = panGains(pan);
  let p0 = 0.13, p1 = 0.47, p2 = 0.79;
  const dp = freq / SR;

  for (let i = 0; i < len; i++) {
    const idx = startIdx + i;
    if (idx >= cv.totalLen) break;
    const t = i / SR;
    const env = adsr(t, durSec, a, d, s, r);
    if (env <= 1e-5) continue;
    const v0 = sampleWT(wt, p0);
    const v1 = sampleWT(wt, p1);
    const v2 = sampleWT(wt, p2);
    p0 += dp; p1 += dp * det1; p2 += dp * det2;

    const fc = cutoff + cutoffLfo * Math.sin(TAU * lfoRate * (startSec + t));
    const sigL = svfTick(svfL, (v0 * 0.45 + v1 * 0.55), fc, q, 'lp') * env * amp;
    const sigR = svfTick(svfR, (v0 * 0.45 + v2 * 0.55), fc, q, 'lp') * env * amp;
    addSample(cv, idx, sigL * gL * 1.35, sigR * gR * 1.35, revSend, delSend);
  }
}

// 2. Retro Pluck / Arpeggio / Sequencer Synth
function playPluckNote(cv, startSec, durSec, midi, opts = {}) {
  const {
    amp = 0.18,
    wave = 'saw',
    detuneCents = 5,
    cutoffBase = 480,
    cutoffEnv = 3600,
    filterDecay = 0.14,
    q = 1.6,
    pan = 0,
    a = 0.004, d = 0.14, s = 0.22, r = 0.18,
    drive = 0,
    revSend = 0.22,
    delSend = 0.42,
  } = opts;
  const freq = midiToFreq(midi);
  const wt = getBandlimitedWave(wave, harmonicsForFreq(freq, 32));
  const det = Math.pow(2, detuneCents / 1200);
  const startIdx = Math.round(startSec * SR);
  const len = Math.round((durSec + r) * SR);
  const svf = makeSVF();
  const [gL, gR] = panGains(pan);
  let p0 = 0, p1 = 0.31;
  const dp = freq / SR;

  for (let i = 0; i < len; i++) {
    const idx = startIdx + i;
    if (idx >= cv.totalLen) break;
    const t = i / SR;
    const env = adsr(t, durSec, a, d, s, r);
    if (env <= 1e-5) continue;
    let sig = 0.58 * sampleWT(wt, p0) + 0.42 * sampleWT(wt, p1);
    p0 += dp; p1 += dp * det;
    const fc = cutoffBase + cutoffEnv * Math.exp(-t / Math.max(0.015, filterDecay));
    sig = svfTick(svf, sig, fc, q, 'lp');
    if (drive > 0) sig = Math.tanh(sig * (1 + drive)) / Math.tanh(1 + drive);
    sig *= env * amp;
    addSample(cv, idx, sig * gL, sig * gR, revSend, delSend);
  }
}

// 3. Expressive Synth Lead (with gentle vibrato)
function playLeadNote(cv, startSec, durSec, midi, opts = {}) {
  const {
    amp = 0.16,
    wave = 'warm_saw',
    cutoff = 2600,
    q = 1.2,
    vibRate = 5.2,
    vibCents = 11,
    pan = 0.1,
    a = 0.025, d = 0.18, s = 0.65, r = 0.32,
    revSend = 0.38,
    delSend = 0.48,
  } = opts;
  const freq = midiToFreq(midi);
  const wt = getBandlimitedWave(wave, harmonicsForFreq(freq, 28));
  const startIdx = Math.round(startSec * SR);
  const len = Math.round((durSec + r) * SR);
  const svf = makeSVF();
  const [gL, gR] = panGains(pan);
  let p = 0;

  for (let i = 0; i < len; i++) {
    const idx = startIdx + i;
    if (idx >= cv.totalLen) break;
    const t = i / SR;
    const env = adsr(t, durSec, a, d, s, r);
    if (env <= 1e-5) continue;
    const vibFade = Math.min(1, t / 0.25);
    const instFreq = freq * Math.pow(2, (vibCents * vibFade * Math.sin(TAU * vibRate * t)) / 1200);
    p += instFreq / SR;
    let sig = sampleWT(wt, p) + 0.25 * Math.sin(TAU * p * 2);
    sig = svfTick(svf, sig, cutoff + 900 * Math.exp(-t * 4), q, 'lp') * env * amp;
    addSample(cv, idx, sig * gL, sig * gR, revSend, delSend);
  }
}

// 4. Warm Analog / Cyberpunk Bass (Sub Sine + Filtered Harmonic Body)
function playBassNote(cv, startSec, durSec, midi, opts = {}) {
  const {
    amp = 0.28,
    wave = 'saw',
    subMix = 0.55,
    cutoffBase = 240,
    cutoffEnv = 950,
    filterDecay = 0.12,
    q = 1.8,
    drive = 0.5,
    a = 0.005, d = 0.15, s = 0.62, r = 0.08,
    revSend = 0.03,
    delSend = 0.0,
  } = opts;
  const freq = midiToFreq(midi);
  const wt = getBandlimitedWave(wave, harmonicsForFreq(freq, 24));
  const startIdx = Math.round(startSec * SR);
  const len = Math.round((durSec + r) * SR);
  const svf = makeSVF();
  let p = 0, p2 = 0.25;
  const dp = freq / SR;

  for (let i = 0; i < len; i++) {
    const idx = startIdx + i;
    if (idx >= cv.totalLen) break;
    const t = i / SR;
    const env = adsr(t, durSec, a, d, s, r);
    if (env <= 1e-5) continue;
    const sub = Math.sin(TAU * p);
    let body = 0.65 * sampleWT(wt, p) + 0.35 * sampleWT(wt, p2);
    p += dp; p2 += dp * 1.003;
    const fc = cutoffBase + cutoffEnv * Math.exp(-t / Math.max(0.02, filterDecay));
    body = svfTick(svf, body, fc, q, 'lp');
    if (drive > 0) body = Math.tanh(body * (1 + drive)) / Math.tanh(1 + drive);
    const sig = (sub * subMix + body * (1 - subMix * 0.55)) * env * amp;
    addSample(cv, idx, sig, sig, revSend, delSend);
  }
}

// 5. Warm Rhodes Electric Piano (Lo-fi Core)
function playRhodesNote(cv, startSec, durSec, midi, opts = {}) {
  const {
    amp = 0.16,
    pan = 0,
    tremRate = 3.2,
    tremDepth = 0.18,
    bell = 0.35,
    r = 0.55,
    revSend = 0.32,
    delSend = 0.16,
  } = opts;
  const freq = midiToFreq(midi);
  const startIdx = Math.round(startSec * SR);
  const len = Math.round((durSec + r) * SR);
  const svf = makeSVF();
  const [gL, gR] = panGains(pan);
  let phase = 0;

  for (let i = 0; i < len; i++) {
    const idx = startIdx + i;
    if (idx >= cv.totalLen) break;
    const t = i / SR;
    const env = adsr(t, durSec, 0.008, 0.55, 0.42, r);
    if (env <= 1e-5) continue;
    // Gentle tape wow pitch warmth
    const wow = 1 + 0.0012 * Math.sin(TAU * 0.55 * (startSec + t));
    phase += (freq * wow) / SR;
    const tineEnv = Math.exp(-t * 14);
    const modIndex = bell * (0.28 + 1.45 * tineEnv);
    const fm = Math.sin(TAU * phase + modIndex * Math.sin(TAU * phase * 2));
    const bellPing = 0.12 * tineEnv * Math.sin(TAU * phase * 7.01);
    let sig = Math.tanh((fm + bellPing) * 1.25) * 0.85;
    sig = svfTick(svf, sig, 2400 + 1800 * tineEnv, 0.72, 'lp') * env * amp;
    const tremL = 1 - tremDepth * (0.5 + 0.5 * Math.sin(TAU * tremRate * (startSec + t)));
    const tremR = 1 - tremDepth * (0.5 + 0.5 * Math.sin(TAU * tremRate * (startSec + t) + Math.PI));
    addSample(cv, idx, sig * gL * tremL * 1.2, sig * gR * tremR * 1.2, revSend, delSend);
  }
}

// 6. Celestial FM Bell / Glass Chime (Space Synth & Ambient Sonar)
function playFMBellNote(cv, startSec, durSec, midi, opts = {}) {
  const {
    amp = 0.15,
    ratio = 2.0,
    ratio2 = 3.5,
    modIdx = 1.6,
    pan = 0,
    r = 1.4,
    bpFreq = 0,
    revSend = 0.55,
    delSend = 0.40,
  } = opts;
  const freq = midiToFreq(midi);
  const startIdx = Math.round(startSec * SR);
  const len = Math.round((durSec + r) * SR);
  const svf = makeSVF();
  const [gL, gR] = panGains(pan);

  for (let i = 0; i < len; i++) {
    const idx = startIdx + i;
    if (idx >= cv.totalLen) break;
    const t = i / SR;
    const env = Math.min(1, t / 0.006) * Math.exp(-t / Math.max(0.18, durSec * 0.55));
    if (env <= 1e-5) continue;
    const mEnv = Math.exp(-t * 4.2);
    const mod = modIdx * mEnv * (Math.sin(TAU * freq * ratio * t) + 0.35 * Math.sin(TAU * freq * ratio2 * t));
    let sig = Math.sin(TAU * freq * t + mod) * env * amp;
    if (bpFreq > 0) sig = svfTick(svf, sig, bpFreq, 2.2, 'bp') * 1.8;
    addSample(cv, idx, sig * gL, sig * gR, revSend, delSend);
  }
}

// 7. Synthesized Drum Kit (Kick / Snare / Rim / Hat)
function playKick(cv, startSec, opts = {}) {
  const { amp = 0.42, startHz = 148, endHz = 44, decay = 0.24, click = 0.25, drive = 0.6 } = opts;
  const startIdx = Math.round(startSec * SR);
  const len = Math.round(decay * 1.8 * SR);
  let phase = 0;
  for (let i = 0; i < len; i++) {
    const idx = startIdx + i;
    if (idx >= cv.totalLen) break;
    const t = i / SR;
    const env = Math.min(1, t / 0.002) * Math.exp(-t / decay);
    if (env <= 1e-4) break;
    const f = endHz + (startHz - endHz) * Math.exp(-t / 0.026);
    phase += f / SR;
    const punch = click * Math.exp(-t / 0.004) * Math.sin(TAU * 1600 * t);
    let sig = Math.sin(TAU * phase) + punch;
    if (drive > 0) sig = Math.tanh(sig * (1 + drive)) / Math.tanh(1 + drive);
    sig *= env * amp;
    addSample(cv, idx, sig, sig, 0.03, 0);
  }
}

function playSnare(cv, startSec, rng, opts = {}) {
  const { amp = 0.26, toneHz = 188, decay = 0.17, lpHz = 4600, hpHz = 900, revSend = 0.28, rim = false } = opts;
  const startIdx = Math.round(startSec * SR);
  const len = Math.round(decay * 2.2 * SR);
  const svfHP = makeSVF(), svfLP = makeSVF();
  for (let i = 0; i < len; i++) {
    const idx = startIdx + i;
    if (idx >= cv.totalLen) break;
    const t = i / SR;
    const noiseEnv = Math.min(1, t / 0.0015) * Math.exp(-t / decay);
    const toneEnv = Math.exp(-t / (rim ? 0.025 : 0.055));
    const n = (rng() * 2 - 1);
    const filtN = svfTick(svfLP, svfTick(svfHP, n, hpHz, 0.8, 'hp'), lpHz, 0.85, 'lp');
    const body = Math.sin(TAU * (toneHz + (rim ? 260 : 60) * toneEnv) * t) * toneEnv * (rim ? 0.72 : 0.45);
    const sig = (filtN * (rim ? 0.42 : 0.78) * noiseEnv + body) * amp;
    addSample(cv, idx, sig, sig, revSend, 0.04);
  }
}

function playHiHat(cv, startSec, rng, opts = {}) {
  const { amp = 0.11, decay = 0.045, hpHz = 6200, pan = 0.12, revSend = 0.08 } = opts;
  const startIdx = Math.round(startSec * SR);
  const len = Math.round(decay * 3.5 * SR);
  const svf = makeSVF();
  const [gL, gR] = panGains(pan);
  for (let i = 0; i < len; i++) {
    const idx = startIdx + i;
    if (idx >= cv.totalLen) break;
    const t = i / SR;
    const env = Math.min(1, t / 0.001) * Math.exp(-t / decay);
    if (env <= 1e-4) break;
    // Metallic noise + inharmonic partials
    const metal = Math.sin(TAU * 3150 * t) * Math.sin(TAU * 4890 * t) * 0.45;
    const n = (rng() * 2 - 1) * 0.85 + metal;
    const sig = svfTick(svf, n, hpHz, 0.9, 'hp') * env * amp;
    addSample(cv, idx, sig * gL, sig * gR, revSend, 0);
  }
}

// 8. Atmospheric Layers: Stereo Rain & Warm Vinyl Crackle
function addRainLayer(cv, rng, amp = 0.055) {
  let b0L = 0, b1L = 0, b2L = 0, b0R = 0, b1R = 0, b2R = 0;
  const bpL = makeSVF(), bpR = makeSVF();
  const lpL = makeSVF(), lpR = makeSVF();
  for (let i = 0; i < cv.mainLen; i++) {
    const t = i / SR;
    const wL = rng() * 2 - 1;
    const wR = rng() * 2 - 1;
    // Soft pink-ish approximation
    b0L = 0.997 * b0L + wL * 0.029; b1L = 0.985 * b1L + wL * 0.032; b2L = 0.950 * b2L + wL * 0.048;
    b0R = 0.997 * b0R + wR * 0.029; b1R = 0.985 * b1R + wR * 0.032; b2R = 0.950 * b2R + wR * 0.048;
    const pL = b0L + b1L + b2L + wL * 0.14;
    const pR = b0R + b1R + b2R + wR * 0.14;
    const sweep = 1850 + 550 * Math.sin(TAU * 0.12 * t);
    let rL = svfTick(lpL, svfTick(bpL, pL, sweep, 0.65, 'bp'), 4800, 0.7, 'lp');
    let rR = svfTick(lpR, svfTick(bpR, pR, sweep * 1.08, 0.65, 'bp'), 4800, 0.7, 'lp');
    // Delicate sparse raindrop micro-ticks
    if (rng() < 0.00055) rL += (rng() * 2 - 1) * 0.65;
    if (rng() < 0.00055) rR += (rng() * 2 - 1) * 0.65;
    cv.dryL[i] += rL * amp;
    cv.dryR[i] += rR * amp;
  }
}

function addVinylLayer(cv, rng, amp = 0.035) {
  const hp = makeSVF(), lp = makeSVF();
  let crackL = 0, crackR = 0;
  for (let i = 0; i < cv.mainLen; i++) {
    const base = svfTick(lp, (rng() * 2 - 1) * 0.18, 1200, 0.7, 'lp');
    if (rng() < 0.00042) crackL = (rng() * 2 - 1) * 1.1;
    if (rng() < 0.00042) crackR = (rng() * 2 - 1) * 1.1;
    crackL *= 0.76;
    crackR *= 0.76;
    const dust = svfTick(hp, (rng() * 2 - 1) * 0.12, 3400, 0.7, 'hp');
    cv.dryL[i] += (base + dust + crackL * 0.55) * amp;
    cv.dryR[i] += (base + dust + crackR * 0.55) * amp;
  }
}

// ---------------------------------------------------------------------------
// Stereo FX Master Bus (Ping-Pong Delay + Schroeder Reverb + Wrap + Master)
// ---------------------------------------------------------------------------
function mixAndMaster(cv, opts = {}) {
  const {
    bpm = 100,
    delayDiv = 0.75, // dotted 8th
    delayFb = 0.38,
    delayWet = 0.34,
    revDecay = 0.80,
    revWet = 0.34,
    wrapTail = true,
    fadeInSec = 0.030,
    fadeOutSec = 0.065,
    targetPeak = 0.89,
  } = opts;

  const N = cv.totalLen;
  const M = cv.mainLen;

  // 1. Ping-Pong Stereo Delay
  const dSamples = Math.max(256, Math.round((60 / bpm) * delayDiv * SR));
  const dBufL = new Float32Array(N);
  const dBufR = new Float32Array(N);
  let dlpL = 0, dlpR = 0;
  for (let i = 0; i < N; i++) {
    let fbL = i >= dSamples ? dBufR[i - dSamples] * delayFb : 0;
    let fbR = i >= dSamples ? dBufL[i - dSamples] * delayFb : 0;
    // Warm analog lowpass on feedback path
    dlpL += 0.35 * (fbL - dlpL);
    dlpR += 0.35 * (fbR - dlpR);
    dBufL[i] = cv.delayL[i] + dlpL;
    dBufR[i] = cv.delayR[i] + dlpR;
  }

  // 2. Schroeder Stereo Reverb (4 Comb + 2 Allpass per channel with prime offsets)
  function runReverbChannel(input, combDelays, apDelays, decay) {
    const out = new Float32Array(N);
    for (const d of combDelays) {
      const buf = new Float32Array(d);
      let idx = 0, lp = 0;
      const g = Math.min(0.89, decay);
      for (let i = 0; i < N; i++) {
        const y = buf[idx];
        lp = y * 0.72 + lp * 0.28;
        buf[idx] = input[i] + lp * g;
        out[i] += y * 0.25;
        if (++idx >= d) idx = 0;
      }
    }
    let cur = out;
    for (const d of apDelays) {
      const buf = new Float32Array(d);
      const next = new Float32Array(N);
      let idx = 0;
      const g = 0.5;
      for (let i = 0; i < N; i++) {
        const b = buf[idx];
        const x = cur[i];
        const y = -x + b;
        buf[idx] = x + b * g;
        next[i] = y;
        if (++idx >= d) idx = 0;
      }
      cur = next;
    }
    return cur;
  }

  // Delays scaled for 22050 Hz
  const revL = runReverbChannel(cv.sendL, [779, 863, 947, 1031], [173, 59], revDecay);
  const revR = runReverbChannel(cv.sendR, [809, 887, 977, 1061], [191, 67], revDecay);

  // 3. Sum Dry + Delay + Reverb into M-length Loop Buffer (with optional tail wrap-around)
  const outL = new Float32Array(M);
  const outR = new Float32Array(M);
  for (let i = 0; i < N; i++) {
    const l = cv.dryL[i] + dBufL[i] * delayWet + revL[i] * revWet;
    const r = cv.dryR[i] + dBufR[i] * delayWet + revR[i] * revWet;
    if (i < M) {
      outL[i] += l;
      outR[i] += r;
    } else if (wrapTail) {
      const wi = i - M;
      if (wi < M) {
        const tailAtten = 1 - wi / Math.max(1, N - M);
        outL[wi] += l * tailAtten * 0.85;
        outR[wi] += r * tailAtten * 0.85;
      }
    }
  }

  // 4. DC Blocker (20 Hz 1-pole HPF) + Gentle Mastering Glue Saturation
  const hpCoeff = 0.994;
  let prevInL = 0, prevOutL = 0, prevInR = 0, prevOutR = 0;
  let maxPeak = 1e-6;
  const satGain = 1.18;
  const invTanh = 1 / Math.tanh(satGain);

  for (let i = 0; i < M; i++) {
    const dcL = outL[i] - prevInL + hpCoeff * prevOutL;
    prevInL = outL[i]; prevOutL = dcL;
    const dcR = outR[i] - prevInR + hpCoeff * prevOutR;
    prevInR = outR[i]; prevOutR = dcR;

    const sL = Math.tanh(dcL * satGain) * invTanh;
    const sR = Math.tanh(dcR * satGain) * invTanh;
    outL[i] = sL;
    outR[i] = sR;
    const ap = Math.max(Math.abs(sL), Math.abs(sR));
    if (ap > maxPeak) maxPeak = ap;
  }

  // 5. Peak Normalize to -1.0 dBFS + Smooth Zero-Click Cosine Fades
  const normGain = targetPeak / maxPeak;
  const fIn = Math.min(M >> 2, Math.round(fadeInSec * SR));
  const fOut = Math.min(M >> 2, Math.round(fadeOutSec * SR));
  let sumSq = 0;

  for (let i = 0; i < M; i++) {
    let env = 1;
    if (i < fIn) env = 0.5 * (1 - Math.cos((Math.PI * i) / fIn));
    else if (i >= M - fOut) env = 0.5 * (1 - Math.cos((Math.PI * (M - 1 - i)) / fOut));
    outL[i] *= normGain * env;
    outR[i] *= normGain * env;
    sumSq += 0.5 * (outL[i] * outL[i] + outR[i] * outR[i]);
  }
  const rms = Math.sqrt(sumSq / M);

  // 6. Compute 128-Bucket Normalized Waveform (0.08..0.98) for works.waveform_json
  const BUCKETS = 128;
  const rawBars = new Float32Array(BUCKETS);
  let minBar = Infinity, maxBar = -Infinity;
  for (let b = 0; b < BUCKETS; b++) {
    const s0 = Math.floor((b * M) / BUCKETS);
    const s1 = Math.max(s0 + 1, Math.floor(((b + 1) * M) / BUCKETS));
    let pk = 0, sq = 0;
    for (let i = s0; i < s1; i++) {
      const m = 0.5 * (Math.abs(outL[i]) + Math.abs(outR[i]));
      if (m > pk) pk = m;
      sq += m * m;
    }
    const segRms = Math.sqrt(sq / (s1 - s0));
    const val = 0.55 * segRms + 0.45 * pk;
    rawBars[b] = val;
    if (val < minBar) minBar = val;
    if (val > maxBar) maxBar = val;
  }
  const span = Math.max(1e-5, maxBar - minBar);
  const waveform = [];
  for (let b = 0; b < BUCKETS; b++) {
    const normVal = (rawBars[b] - minBar) / span;
    const curved = Math.pow(normVal, 0.85);
    const mapped = 0.08 + curved * 0.90;
    waveform.push(Number(Math.max(0.08, Math.min(0.98, mapped)).toFixed(3)));
  }

  return { outL, outR, rms, durationSec: M / SR, waveform };
}

// ---------------------------------------------------------------------------
// Standard RIFF/WAVE 16-bit PCM Stereo Writer (with subtle TPDF dither)
// ---------------------------------------------------------------------------
function writeWav16Stereo(outL, outR, outPath, rng) {
  const numSamples = outL.length;
  const dataBytes = numSamples * 4; // 2 channels * 2 bytes
  const buf = Buffer.alloc(44 + dataBytes);
  buf.write('RIFF', 0);
  buf.writeUInt32LE(36 + dataBytes, 4);
  buf.write('WAVE', 8);
  buf.write('fmt ', 12);
  buf.writeUInt32LE(16, 16); // PCM chunk size
  buf.writeUInt16LE(1, 20);  // PCM format
  buf.writeUInt16LE(2, 22);  // Stereo
  buf.writeUInt32LE(SR, 24);
  buf.writeUInt32LE(SR * 4, 28); // ByteRate
  buf.writeUInt16LE(4, 32);  // BlockAlign
  buf.writeUInt16LE(16, 34); // BitsPerSample
  buf.write('data', 36);
  buf.writeUInt32LE(dataBytes, 40);

  let off = 44;
  for (let i = 0; i < numSamples; i++) {
    const ditherL = (rng() - rng()) * 0.45;
    const ditherR = (rng() - rng()) * 0.45;
    const iL = Math.max(-32767, Math.min(32767, Math.round(outL[i] * 32767 + ditherL)));
    const iR = Math.max(-32767, Math.min(32767, Math.round(outR[i] * 32767 + ditherR)));
    buf.writeInt16LE(iL, off);
    buf.writeInt16LE(iR, off + 2);
    off += 4;
  }
  fs.writeFileSync(outPath, buf);
  return buf.length;
}

// ---------------------------------------------------------------------------
// 5 Original Cyber Electronic Compositions
// ---------------------------------------------------------------------------

// TRACK 1: 霓虹雨夜序曲 // NEON RAIN OVERTURE (Synthwave, 108 BPM, A Minor, 9 bars = 20.00s)
function composeNeonRainOverture() {
  const bpm = 108;
  const beat = 60 / bpm;
  const bar = beat * 4;
  const bars = 9;
  const dur = bars * bar; // 20.000s
  const rng = makeRng(0x1099a1);
  const cv = createCanvas(dur, 2.4);

  // Progression: Am9 - Fmaj7 - Cmaj7 - G6 | Am9 - Fmaj7 - Dm9 - E7 | Am9 (atmospheric wrap)
  const chords = [
    { root: 45, pad: [57, 60, 64, 67, 71], arp: [57, 60, 64, 67, 71, 67, 64, 60] }, // Am9
    { root: 41, pad: [53, 57, 60, 64, 69], arp: [53, 57, 60, 64, 69, 64, 60, 57] }, // Fmaj7
    { root: 48, pad: [55, 60, 64, 67, 71], arp: [60, 64, 67, 71, 72, 71, 67, 64] }, // Cmaj7
    { root: 43, pad: [55, 59, 62, 64, 67], arp: [55, 59, 62, 64, 67, 64, 62, 59] }, // G6
    { root: 45, pad: [57, 60, 64, 67, 71], arp: [57, 60, 64, 67, 71, 72, 71, 67] }, // Am9
    { root: 41, pad: [53, 57, 60, 64, 69], arp: [53, 57, 60, 64, 69, 72, 69, 64] }, // Fmaj7
    { root: 50, pad: [50, 57, 60, 64, 65], arp: [57, 62, 64, 65, 69, 65, 64, 62] }, // Dm9
    { root: 40, pad: [52, 56, 59, 62, 64], arp: [52, 56, 59, 64, 68, 64, 59, 56] }, // E7
    { root: 45, pad: [57, 60, 64, 67, 71], arp: [57, 60, 64, 67, 71, 67, 64, 60] }, // Am9
  ];

  // Warm Supersaw Pads across all 9 bars
  chords.forEach((ch, b) => {
    const t0 = b * bar;
    const isEnd = b === 8;
    ch.pad.forEach((m, idx) => {
      playPadNote(cv, t0, bar * (isEnd ? 0.92 : 1.02), m, {
        amp: isEnd ? 0.068 : 0.082,
        cutoff: isEnd ? 1150 : 1550,
        cutoffLfo: 460,
        pan: (idx - 2) * 0.28,
        a: b === 0 ? 0.45 : 0.22,
        r: 0.75,
        revSend: 0.45,
      });
    });

    // Classic 16th-note retro Synthwave arpeggio
    const steps = isEnd ? 12 : 16;
    for (let s = 0; s < steps; s++) {
      const m = ch.arp[s % ch.arp.length];
      const vel = (s % 4 === 0 ? 1.0 : 0.74) * (isEnd ? (1 - s / 16) : 1);
      playPluckNote(cv, t0 + s * (beat * 0.25), beat * 0.20, m, {
        amp: 0.115 * vel,
        wave: 'saw',
        cutoffBase: 520,
        cutoffEnv: 2800 + (b >= 4 && b < 8 ? 700 : 0),
        filterDecay: 0.10,
        q: 1.5,
        pan: Math.sin(s * 0.85) * 0.55,
        revSend: 0.25,
        delSend: 0.48,
      });
    }

    // Driving 8th-note analog Synthwave bass (bars 0..7)
    if (b < 8) {
      for (let e = 0; e < 8; e++) {
        const oct = (e === 3 || e === 7) ? 12 : 0;
        const amp = (e % 2 === 0 ? 0.22 : 0.17) * (b === 0 ? 0.78 : 1.0);
        playBassNote(cv, t0 + e * (beat * 0.5), beat * 0.42, ch.root - 12 + oct, {
          amp,
          wave: 'saw',
          subMix: 0.58,
          cutoffBase: 210,
          cutoffEnv: 820,
          filterDecay: 0.11,
          q: 1.4,
          drive: 0.35,
        });
      }
    } else {
      playBassNote(cv, t0, bar * 0.85, ch.root - 12, {
        amp: 0.20, wave: 'warm_saw', subMix: 0.72, cutoffBase: 190, cutoffEnv: 350, r: 0.4,
      });
    }

    // Retro Drum Groove (bars 1..7)
    if (b >= 1 && b < 8) {
      playKick(cv, t0 + 0 * beat, { amp: 0.38, startHz: 142, endHz: 46, decay: 0.22 });
      playKick(cv, t0 + 2 * beat, { amp: 0.35, startHz: 142, endHz: 46, decay: 0.22 });
      if (b % 2 === 1) playKick(cv, t0 + 2.5 * beat, { amp: 0.24, startHz: 135, endHz: 48, decay: 0.18 });
      playSnare(cv, t0 + 1 * beat, rng, { amp: 0.23, decay: 0.21, lpHz: 4400, revSend: 0.42 });
      playSnare(cv, t0 + 3 * beat, rng, { amp: 0.24, decay: 0.22, lpHz: 4600, revSend: 0.45 });
      for (let h = 0; h < 8; h++) {
        playHiHat(cv, t0 + h * (beat * 0.5), rng, {
          amp: h % 2 === 0 ? 0.075 : 0.048,
          decay: h === 7 ? 0.08 : 0.036,
          pan: 0.22,
        });
      }
    }
  });

  // Nostalgic Neon Lead Melody in Bars 4..8
  const melody = [
    [4.0, 1.5, 76], [5.5, 0.5, 79], [6.0, 1.5, 81], [7.5, 0.5, 79],
    [8.0, 1.25, 76], [9.25, 0.75, 72], [10.0, 1.75, 74],
    [12.0, 1.5, 76], [13.5, 0.5, 79], [14.0, 1.0, 77], [15.0, 1.0, 76],
    [16.0, 2.0, 74], [18.0, 2.0, 76],
  ];
  for (const [bOff, lenB, midi] of melody) {
    playLeadNote(cv, (4 * bar) + bOff * beat * 0.5, lenB * beat * 0.5, midi, {
      amp: 0.145, cutoff: 2500, pan: -0.18, revSend: 0.44, delSend: 0.52,
    });
  }

  addRainLayer(cv, rng, 0.068);
  const res = mixAndMaster(cv, { bpm, delayDiv: 0.75, delayFb: 0.42, delayWet: 0.34, revDecay: 0.82, revWet: 0.35, wrapTail: true });
  return { ...res, bpm, key: 'A Minor', genre: 'Synthwave' };
}

// TRACK 2: 午夜黑客电台 // MIDNIGHT NETRUNNER (Cyber Lo-fi, 86 BPM, D Minor, 7 bars = 19.53s)
function composeMidnightNetrunner() {
  const bpm = 86;
  const beat = 60 / bpm;
  const bar = beat * 4;
  const bars = 7;
  const dur = bars * bar; // 19.535s
  const rng = makeRng(0x86d00f);
  const cv = createCanvas(dur, 2.2);

  // Jazzy D Minor Lo-fi Chords: Dm9 (intro) | Dm9 - Gm9 - Bbmaj7 - A7b9 | Dm9 - Gm7/A7sus4
  const chords = [
    { root: 50, notes: [57, 60, 64, 65, 69] }, // Bar 0: Dm9 (warm radio intro)
    { root: 50, notes: [57, 60, 64, 65, 69] }, // Bar 1: Dm9
    { root: 43, notes: [55, 58, 62, 65, 69] }, // Bar 2: Gm9
    { root: 46, notes: [53, 57, 60, 62, 65] }, // Bar 3: Bbmaj7
    { root: 45, notes: [55, 58, 61, 64, 67] }, // Bar 4: A7b9
    { root: 50, notes: [57, 60, 64, 65, 69] }, // Bar 5: Dm9
    { root: 45, notes: [55, 58, 62, 64, 67] }, // Bar 6: Gm9 -> A7sus4
  ];

  chords.forEach((ch, b) => {
    const t0 = b * bar;
    // Rhodes electric piano strummed jazz voicings (1st beat + syncopated 2.75 beat comping)
    ch.notes.forEach((m, idx) => {
      const strum = idx * 0.022;
      playRhodesNote(cv, t0 + strum, beat * 2.4, m, {
        amp: b === 0 ? 0.085 : 0.095,
        pan: -0.35 + idx * 0.17,
        bell: 0.32,
        revSend: 0.34,
        delSend: 0.18,
      });
      if (b >= 1 && b <= 5) {
        playRhodesNote(cv, t0 + beat * 2.55 + strum * 0.8, beat * 1.25, m, {
          amp: 0.068,
          pan: 0.32 - idx * 0.15,
          bell: 0.24,
          revSend: 0.30,
          delSend: 0.16,
        });
      }
    });

    // Subtle warm tape pad underneath bars 1..6
    if (b >= 1) {
      [ch.notes[0], ch.notes[2]].forEach((m, idx) => {
        playPadNote(cv, t0, bar * 0.98, m, {
          amp: 0.055, wave: 'tri', cutoff: 900, cutoffLfo: 180, pan: idx === 0 ? -0.3 : 0.3, a: 0.4, r: 0.6, revSend: 0.40,
        });
      });
    }

    // Mellow Sub-Warm Bassline (bars 1..6)
    if (b >= 1) {
      playBassNote(cv, t0, beat * 1.65, ch.root - 12, {
        amp: 0.24, wave: 'tri', subMix: 0.72, cutoffBase: 190, cutoffEnv: 240, q: 0.9, drive: 0.15,
      });
      playBassNote(cv, t0 + beat * 2.5, beat * 1.15, ch.root - 12 + (b % 2 === 0 ? 7 : 5), {
        amp: 0.18, wave: 'tri', subMix: 0.72, cutoffBase: 180, cutoffEnv: 220, q: 0.9, drive: 0.15,
      });
    }

    // Laid-back Swung Cyber Lo-fi Drum Groove (bars 1..6)
    if (b >= 1) {
      const swing = 0.075 * beat;
      const isOutro = b === 6;
      playKick(cv, t0 + 0 * beat, { amp: 0.35, startHz: 112, endHz: 42, decay: 0.26, click: 0.08, drive: 0.35 });
      if (!isOutro) {
        playKick(cv, t0 + 2.5 * beat + swing * 0.6, { amp: 0.26, startHz: 108, endHz: 44, decay: 0.22, click: 0.06, drive: 0.3 });
        if (b % 2 === 0) playKick(cv, t0 + 1.75 * beat, { amp: 0.21, startHz: 105, endHz: 45, decay: 0.18, click: 0.05 });
      }
      // Slightly laid-back rimshot/snare (+11ms pocket!)
      playSnare(cv, t0 + 1 * beat + 0.011, rng, { amp: 0.21, decay: 0.13, lpHz: 2900, hpHz: 750, revSend: 0.28, rim: true });
      if (!isOutro) {
        playSnare(cv, t0 + 3 * beat + 0.012, rng, { amp: 0.22, decay: 0.15, lpHz: 3100, hpHz: 800, revSend: 0.32, rim: false });
      }
      const hats = isOutro ? 4 : 8;
      for (let h = 0; h < hats; h++) {
        const off = h * 0.5 * beat + (h % 2 === 1 ? swing : 0);
        playHiHat(cv, t0 + off, rng, {
          amp: h % 2 === 0 ? 0.062 : 0.036,
          decay: h % 2 === 0 ? 0.042 : 0.025,
          hpHz: 5400,
          pan: -0.24,
        });
      }
    }
  });

  // Dreamy D Dorian Cyber-Chime Counter-Melody
  const licks = [
    [1.25, 0.75, 74], [1.75, 0.5, 76], [2.25, 1.0, 77], [3.5, 0.75, 76],
    [5.0, 0.75, 72], [5.75, 0.75, 74], [6.5, 1.25, 69],
    [9.25, 0.75, 74], [10.0, 0.75, 77], [10.75, 0.75, 81], [11.5, 1.25, 79],
    [13.0, 1.0, 77], [14.0, 1.0, 76], [15.0, 1.5, 74],
    [17.5, 1.25, 72], [19.0, 1.5, 74], [21.5, 2.0, 69],
  ];
  for (const [bPos, bLen, midi] of licks) {
    playFMBellNote(cv, bPos * beat, bLen * beat, midi, {
      amp: 0.105, ratio: 2.0, ratio2: 3.0, modIdx: 0.9, pan: Math.sin(bPos) * 0.42, revSend: 0.48, delSend: 0.42,
    });
  }

  addVinylLayer(cv, rng, 0.045);
  const res = mixAndMaster(cv, { bpm, delayDiv: 0.75, delayFb: 0.34, delayWet: 0.28, revDecay: 0.78, revWet: 0.32, wrapTail: true });
  return { ...res, bpm, key: 'D Minor', genre: 'Cyber Lo-fi' };
}

// TRACK 3: 黑墙深空脉冲 // BLACKWALL PULSE (Dark Ambient, 72 BPM, F# Minor, 6 bars = 20.00s)
function composeBlackwallPulse() {
  const bpm = 72;
  const beat = 60 / bpm;
  const bar = beat * 4;
  const bars = 6;
  const dur = bars * bar; // 20.000s exact!
  const rng = makeRng(0x72f5a9);
  const cv = createCanvas(dur, 3.0);

  // 3 x 2-bar evolving dark harmonic monoliths: F#m9 -> Dmaj7#11 -> C#m7(b6)
  const sections = [
    { startBar: 0, sub: 30, drone: [42, 49, 57, 61, 68], sonars: [78, 80, 73, 85] }, // F#m9
    { startBar: 2, sub: 26, drone: [38, 45, 54, 61, 68], sonars: [73, 78, 80, 81] }, // Dmaj7#11
    { startBar: 4, sub: 25, drone: [37, 44, 52, 59, 69], sonars: [76, 80, 71, 78] }, // C#m7(b6)
  ];

  sections.forEach((sec, sIdx) => {
    const t0 = sec.startBar * bar;
    const secDur = 2 * bar;

    // Profound Deep Sub-Bass Drone (twin beating fundamentals)
    playPadNote(cv, t0, secDur * 1.04, sec.sub, {
      amp: 0.28, wave: 'tri', detuneCents: 6, cutoff: 145, cutoffLfo: 45, lfoRate: 0.14, q: 0.9, pan: 0, a: 1.1, r: 1.6, revSend: 0.18,
    });
    playPadNote(cv, t0, secDur * 1.02, sec.sub + 12, {
      amp: 0.14, wave: 'warm_saw', detuneCents: 11, cutoff: 320, cutoffLfo: 180, lfoRate: 0.18, q: 1.6, pan: 0, a: 1.4, r: 1.8, revSend: 0.42,
    });

    // Dark Sweeping Cyber Nebula Drone Chords
    sec.drone.forEach((m, idx) => {
      playPadNote(cv, t0 + idx * 0.15, secDur * 0.98, m, {
        amp: idx < 2 ? 0.088 : 0.068,
        wave: idx % 2 === 0 ? 'warm_saw' : 'pulse25',
        detuneCents: 12 + idx * 2,
        cutoff: 620 + idx * 180,
        cutoffLfo: 380,
        lfoRate: 0.11 + idx * 0.03,
        q: 1.5,
        pan: (idx - 2) * 0.34,
        a: 1.35,
        r: 1.85,
        revSend: 0.65,
        delSend: 0.22,
      });
    });

    // Metallic Deep-Space Sonar Pings echoing across stereo horizon
    sec.sonars.forEach((m, idx) => {
      const tPing = t0 + (0.5 + idx * 1.85) * beat;
      playFMBellNote(cv, tPing, 1.8, m, {
        amp: 0.125,
        ratio: 2.76, // inharmonic metallic sonar ratio
        ratio2: 5.40,
        modIdx: 2.4,
        pan: (idx % 2 === 0 ? -0.62 : 0.62),
        r: 2.1,
        bpFreq: midiToFreq(m) * 1.25,
        revSend: 0.72,
        delSend: 0.62,
      });
    });
  });

  // Slow Dark Heartbeat Pulse + Distant Industrial Echoes across 6 bars
  for (let b = 0; b < bars; b++) {
    const t0 = b * bar;
    playKick(cv, t0, { amp: 0.34, startHz: 88, endHz: 36, decay: 0.42, click: 0.04, drive: 0.25 });
    playKick(cv, t0 + 1.5 * beat, { amp: 0.19, startHz: 78, endHz: 38, decay: 0.32, click: 0.02, drive: 0.20 });
    // Distant filtered radar shimmer tick on beat 3
    playHiHat(cv, t0 + 2.5 * beat, rng, { amp: 0.045, decay: 0.16, hpHz: 3800, pan: (b % 2 === 0 ? 0.55 : -0.55), revSend: 0.70 });
  }

  const res = mixAndMaster(cv, { bpm, delayDiv: 1.5, delayFb: 0.48, delayWet: 0.40, revDecay: 0.87, revWet: 0.46, wrapTail: true });
  return { ...res, bpm, key: 'F# Minor', genre: 'Dark Ambient' };
}

// TRACK 4: 过载追缉令 // OVERDRIVE CHASE (Cyberpunk Bass, 132 BPM, E Minor, 12 bars = 21.82s)
function composeOverdriveChase() {
  const bpm = 132;
  const beat = 60 / bpm;
  const bar = beat * 4;
  const bars = 12;
  const dur = bars * bar; // 21.818s!
  const rng = makeRng(0x132e0d);
  const cv = createCanvas(dur, 2.0);

  // 12-Bar High-Octane Cyberpunk Chase (E Minor / E Phrygian tension)
  const prog = [
    // Section A: Tension Ramp (Bars 0..3)
    { root: 40, chord: [52, 55, 59, 64], seq: [52, 64, 55, 64, 59, 64, 55, 52] }, // Em
    { root: 40, chord: [52, 55, 59, 64], seq: [52, 64, 55, 64, 60, 64, 59, 55] }, // Em
    { root: 36, chord: [48, 55, 60, 64], seq: [48, 60, 55, 60, 64, 60, 55, 52] }, // C
    { root: 38, chord: [50, 57, 62, 66], seq: [50, 62, 57, 62, 66, 62, 59, 57] }, // D
    // Section B: Overdrive Main Assault (Bars 4..7)
    { root: 40, chord: [52, 55, 59, 64], seq: [52, 64, 67, 64, 59, 64, 67, 71] }, // Em
    { root: 43, chord: [55, 59, 62, 67], seq: [55, 67, 62, 67, 71, 67, 62, 59] }, // G
    { root: 36, chord: [48, 55, 60, 64], seq: [48, 60, 64, 60, 67, 64, 60, 55] }, // C
    { root: 35, chord: [47, 54, 57, 63], seq: [47, 59, 63, 59, 66, 63, 59, 54] }, // B7
    // Section C: Phrygian Climax Sprint (Bars 8..11)
    { root: 40, chord: [52, 55, 59, 64], seq: [52, 64, 67, 71, 64, 67, 71, 76] }, // Em
    { root: 41, chord: [53, 57, 60, 64], seq: [53, 65, 64, 60, 65, 64, 60, 57] }, // F (Phrygian!)
    { root: 36, chord: [48, 55, 60, 67], seq: [48, 60, 67, 64, 60, 67, 64, 60] }, // C
    { root: 35, chord: [47, 54, 59, 63], seq: [47, 59, 63, 66, 71, 66, 63, 59] }, // B7
  ];

  prog.forEach((p, b) => {
    const t0 = b * bar;
    const energy = b < 4 ? 0.80 : (b < 8 ? 0.96 : 1.06);

    // 1. Overdriven Rolling 16th Cyberpunk Pulse Bass (ducked slightly on downbeats for groove!)
    for (let s = 0; s < 16; s++) {
      const isDownbeat = s % 4 === 0;
      const duck = isDownbeat ? 0.62 : (s % 4 === 2 ? 1.05 : 0.88);
      const oct = (s % 4 === 3 && b >= 4) ? 12 : 0;
      playBassNote(cv, t0 + s * (beat * 0.25), beat * 0.21, p.root + oct, {
        amp: 0.24 * duck * energy,
        wave: 'pulse25',
        subMix: 0.45,
        cutoffBase: 260 + b * 22,
        cutoffEnv: 1450 * energy,
        filterDecay: 0.085,
        q: 2.3,
        drive: 1.55,
      });
    }

    // 2. Urgent 16th-Note Acid/Cyber Synth Sequencer
    for (let s = 0; s < 16; s++) {
      const m = p.seq[s % p.seq.length] + (b >= 8 && s % 4 === 3 ? 12 : 0);
      const accent = (s % 4 === 0 || s === 10 || s === 14) ? 1.15 : 0.72;
      playPluckNote(cv, t0 + s * (beat * 0.25), beat * 0.16, m, {
        amp: 0.115 * accent * energy,
        wave: 'saw',
        detuneCents: 7,
        cutoffBase: 550 + b * 55,
        cutoffEnv: 3400,
        filterDecay: 0.075,
        q: 2.4,
        drive: 0.75,
        pan: ((s % 4) - 1.5) * 0.34,
        revSend: 0.16,
        delSend: 0.36,
      });
    }

    // 3. Aggressive Wide Cyber Brass Stabs (Bars 4..11)
    if (b >= 4) {
      const stabBeats = (b % 2 === 0) ? [0, 1.5] : [0, 2.5];
      for (const sb of stabBeats) {
        p.chord.forEach((m, idx) => {
          playPadNote(cv, t0 + sb * beat, beat * 0.65, m, {
            amp: 0.078,
            wave: 'saw',
            detuneCents: 14,
            cutoff: 2400,
            cutoffLfo: 350,
            q: 1.3,
            pan: (idx - 1.5) * 0.42,
            a: 0.012,
            d: 0.15,
            s: 0.55,
            r: 0.22,
            revSend: 0.28,
            delSend: 0.15,
          });
        });
      }
    }

    // 4. Punchy 4-on-the-Floor Cyberpunk Drum Engine
    for (let k = 0; k < 4; k++) {
      playKick(cv, t0 + k * beat, { amp: 0.42, startHz: 162, endHz: 46, decay: 0.19, click: 0.34, drive: 0.85 });
    }
    playSnare(cv, t0 + 1 * beat, rng, { amp: 0.25, toneHz: 205, decay: 0.14, lpHz: 5800, revSend: 0.24 });
    playSnare(cv, t0 + 3 * beat, rng, { amp: 0.26, toneHz: 205, decay: 0.15, lpHz: 6000, revSend: 0.26 });
    // Urgent turnaround fill at end of every 4th bar
    if (b % 4 === 3) {
      for (let f = 0; f < 4; f++) {
        playSnare(cv, t0 + (3.25 + f * 0.1875) * beat, rng, { amp: 0.14 + f * 0.035, toneHz: 220 + f * 15, decay: 0.09, lpHz: 6200, revSend: 0.20 });
      }
    }
    for (let h = 0; h < 16; h++) {
      const offbeat = h % 4 === 2;
      playHiHat(cv, t0 + h * (beat * 0.25), rng, {
        amp: offbeat ? 0.095 : (h % 2 === 0 ? 0.052 : 0.032),
        decay: offbeat ? 0.068 : 0.022,
        hpHz: 6800,
        pan: offbeat ? -0.18 : 0.24,
      });
    }
  });

  const res = mixAndMaster(cv, { bpm, delayDiv: 0.75, delayFb: 0.32, delayWet: 0.24, revDecay: 0.74, revWet: 0.24, wrapTail: true });
  return { ...res, bpm, key: 'E Minor', genre: 'Cyberpunk Bass' };
}

// TRACK 5: 轨道休眠舱摇篮曲 // ORBITAL LULLABY (Space Synth, 92 BPM, C Major, 8 bars = 20.87s)
function composeOrbitalLullaby() {
  const bpm = 92;
  const beat = 60 / bpm;
  const bar = beat * 4;
  const bars = 8;
  const dur = bars * bar; // 20.870s exact!
  const rng = makeRng(0x92c001);
  const cv = createCanvas(dur, 2.8);

  // Serene Celestial Progression (C Major): Cmaj9 - Am9 - Fmaj9 - G6 | Cmaj9 - Em7 - Fmaj7 - G9sus4
  const chords = [
    { root: 48, pad: [60, 64, 67, 71, 74], arp: [72, 76, 79, 83, 86, 83, 79, 76] }, // Cmaj9
    { root: 45, pad: [57, 60, 64, 67, 71], arp: [69, 72, 76, 79, 83, 79, 76, 72] }, // Am9
    { root: 41, pad: [53, 57, 60, 64, 67], arp: [69, 72, 76, 79, 81, 79, 76, 72] }, // Fmaj9
    { root: 43, pad: [55, 59, 62, 64, 67], arp: [71, 74, 76, 79, 83, 79, 76, 74] }, // G6
    { root: 48, pad: [60, 64, 67, 71, 74], arp: [72, 76, 79, 83, 88, 83, 79, 76] }, // Cmaj9
    { root: 40, pad: [55, 59, 62, 67, 71], arp: [71, 74, 79, 83, 86, 83, 79, 74] }, // Em7
    { root: 41, pad: [53, 57, 60, 64, 69], arp: [69, 72, 76, 81, 84, 81, 76, 72] }, // Fmaj7
    { root: 43, pad: [55, 60, 62, 65, 69], arp: [72, 74, 77, 81, 86, 81, 77, 74] }, // G9sus4
  ];

  chords.forEach((ch, b) => {
    const t0 = b * bar;
    // Floating Nebula Shimmer Pad
    ch.pad.forEach((m, idx) => {
      playPadNote(cv, t0, bar * 1.06, m, {
        amp: idx === 4 ? 0.055 : 0.075,
        wave: idx % 2 === 0 ? 'tri' : 'warm_saw',
        detuneCents: 9,
        cutoff: 1250 + idx * 140,
        cutoffLfo: 340,
        lfoRate: 0.16,
        q: 0.8,
        pan: (idx - 2) * 0.32,
        a: 0.75,
        r: 1.3,
        revSend: 0.62,
        delSend: 0.16,
      });
    });

    // Warm Floating Space Sub-Bass
    playBassNote(cv, t0, bar * 0.96, ch.root - 12, {
      amp: 0.22, wave: 'tri', subMix: 0.85, cutoffBase: 170, cutoffEnv: 140, q: 0.75, drive: 0.05, a: 0.12, r: 0.45,
    });

    // Crystalline FM Celesta / Glass Lullaby Arpeggio (8th notes floating in stereo)
    for (let s = 0; s < 8; s++) {
      const m = ch.arp[s % ch.arp.length];
      playFMBellNote(cv, t0 + s * (beat * 0.5), beat * 1.35, m, {
        amp: s % 2 === 0 ? 0.108 : 0.078,
        ratio: 2.0,
        ratio2: 3.0,
        modIdx: 1.15,
        pan: Math.sin((b * 8 + s) * 0.65) * 0.62,
        r: 1.45,
        revSend: 0.58,
        delSend: 0.46,
      });
    }

    // Gentle Hibernation Pod Pulse (very soft sub heartbeat on beat 1 & 3)
    playKick(cv, t0, { amp: 0.19, startHz: 78, endHz: 42, decay: 0.32, click: 0.01, drive: 0.0 });
    playKick(cv, t0 + 2 * beat, { amp: 0.13, startHz: 72, endHz: 42, decay: 0.28, click: 0.01, drive: 0.0 });
  });

  // Tender High-Orbit Lullaby Melody (Bars 2..7)
  const lullaby = [
    [8.0, 1.5, 84], [9.5, 0.5, 83], [10.0, 2.0, 79],
    [12.0, 1.5, 81], [13.5, 0.5, 79], [14.0, 2.0, 76],
    [16.0, 1.5, 84], [17.5, 0.5, 86], [18.0, 1.5, 88], [19.5, 0.5, 86],
    [20.0, 2.0, 83], [22.0, 2.0, 79],
    [24.0, 1.5, 81], [25.5, 0.5, 83], [26.0, 2.0, 84],
    [28.0, 2.0, 86], [30.0, 2.0, 84],
  ];
  for (const [bPos, bLen, midi] of lullaby) {
    playFMBellNote(cv, bPos * beat, bLen * beat * 1.1, midi, {
      amp: 0.135, ratio: 2.0, ratio2: 4.0, modIdx: 1.35, pan: 0.14 * Math.cos(bPos * 0.5), r: 1.8, revSend: 0.65, delSend: 0.52,
    });
  }

  const res = mixAndMaster(cv, { bpm, delayDiv: 0.75, delayFb: 0.44, delayWet: 0.36, revDecay: 0.86, revWet: 0.45, wrapTail: true });
  return { ...res, bpm, key: 'C Major', genre: 'Space Synth' };
}

// ---------------------------------------------------------------------------
// Zero-Dependency PNG Encoder + 1024x1024 Cyber Vinyl Album Cover Renderer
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
  ihdr[9] = 2;
  const png = Buffer.concat([
    Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]),
    pngChunk('IHDR', ihdr),
    pngChunk('IDAT', deflateSync(rgbStrideBuf, { level: 6 })),
    pngChunk('IEND', Buffer.alloc(0)),
  ]);
  fs.writeFileSync(outPath, png);
  return png.length;
}

function hash2D(x, y) {
  let n = Math.imul(x, 374761393) ^ Math.imul(y, 668265263) ^ 0x9e3779b9;
  n = Math.imul(n ^ (n >>> 13), 1274126177);
  return ((n ^ (n >>> 16)) >>> 0) / 4294967296;
}
function vNoise(x, y) {
  const X = Math.floor(x), Y = Math.floor(y);
  let u = x - X, v = y - Y;
  u = u * u * (3 - 2 * u);
  v = v * v * (3 - 2 * v);
  const a = hash2D(X, Y), b = hash2D(X + 1, Y), c = hash2D(X, Y + 1), d = hash2D(X + 1, Y + 1);
  return a + (b - a) * u + (c - a) * v + (a - b - c + d) * u * v;
}
function fbm(x, y, oct = 4) {
  let v = 0, a = 0.5, s = 0;
  for (let o = 0; o < oct; o++) {
    v += a * vNoise(x, y);
    s += a;
    x = x * 2.02 + 11.3;
    y = y * 2.02 + 5.7;
    a *= 0.5;
  }
  return v / s;
}
function aces(x) {
  const a = 2.51, b = 0.03, c = 2.43, d = 0.59, e = 0.14;
  return Math.max(0, Math.min(1, (x * (a * x + b)) / (x * (c * x + d) + e)));
}

const CW = 1024;
const CH = 1024;
const covHdr = new Float32Array(CW * CH * 3);

function renderVinylCover(theme, waveform, outPath) {
  const cx = CW * 0.5, cy = CH * 0.5;
  const R_DISC = 436;
  const R_LABEL = 152;
  const R_HOLE = 20;

  const { bgA, bgB, neonA, neonB, accent, mode } = theme;

  for (let y = 0; y < CH; y++) {
    const ny = (y - cy) / (CH * 0.5);
    for (let x = 0; x < CW; x++) {
      const nx = (x - cx) / (CW * 0.5);
      const dx = x - cx, dy = y - cy;
      const dist = Math.hypot(dx, dy);
      const ang = Math.atan2(dy, dx);

      // Deep velvety sleeve backdrop gradient + theme-specific ambient aura
      const gradT = Math.max(0, Math.min(1, (nx * 0.35 + ny * 0.65) * 0.5 + 0.5));
      let r = (bgA[0] * (1 - gradT) + bgB[0] * gradT) * 0.68;
      let g = (bgA[1] * (1 - gradT) + bgB[1] * gradT) * 0.68;
      let b = (bgA[2] * (1 - gradT) + bgB[2] * gradT) * 0.68;

      // Sleeve outer atmospheric neon glow behind vinyl rim
      const rimDist = Math.max(0, dist - R_DISC) / 135;
      const rimGlow = Math.exp(-rimDist * rimDist * 3.1) * 0.42;
      const sideMix = 0.5 + 0.5 * Math.cos(ang - 0.75);
      r += rimGlow * (neonA[0] * sideMix + neonB[0] * (1 - sideMix));
      g += rimGlow * (neonA[1] * sideMix + neonB[1] * (1 - sideMix));
      b += rimGlow * (neonA[2] * sideMix + neonB[2] * (1 - sideMix));

      // Subtle background sleeve geometric texture
      if (dist > R_DISC + 4) {
        const neb = fbm(nx * 2.4 + theme.seed, ny * 2.4 + theme.seed * 0.7, 4);
        r += neb * neonA[0] * 0.08;
        g += neb * neonA[1] * 0.08;
        b += neb * neonA[2] * 0.08;
        // Faint diagonal vinyl sleeve light-sheen
        const diag = Math.exp(-Math.pow((nx + ny) * 1.9, 2)) * 0.04;
        r += diag; g += diag; b += diag;
      }

      // Vinyl Drop Shadow just outside edge
      if (dist >= R_DISC && dist < R_DISC + 24) {
        const sh = 1 - 0.72 * Math.exp(-Math.pow((dist - R_DISC) / 9, 2));
        r *= sh; g *= sh; b *= sh;
      }

      // --- VINYL RECORD SURFACE ---
      if (dist < R_DISC) {
        // Deep glossy 180g obsidian vinyl base
        let vr = 0.011, vg = 0.013, vb = 0.020;

        // Realistic physical micro-grooves + track separator bands
        const normR = (dist - R_LABEL) / (R_DISC - R_LABEL);
        if (dist > R_LABEL) {
          const microGroove = 0.5 + 0.5 * Math.sin(dist * 2.35 + 0.35 * Math.sin(dist * 0.32));
          const fineGroove = 0.5 + 0.5 * Math.sin(dist * 5.2);
          // 3 smooth dark separator bands between vinyl tracks
          const bandGap =
            Math.exp(-Math.pow((normR - 0.31) / 0.014, 2)) +
            Math.exp(-Math.pow((normR - 0.63) / 0.014, 2)) +
            Math.exp(-Math.pow((normR - 0.94) / 0.016, 2));
          const grooveTex = (0.42 + 0.38 * microGroove + 0.20 * fineGroove) * Math.max(0.10, 1 - bandGap * 0.85);

          // Anisotropic dual-lobe specular reflection (iconic vinyl sheen!)
          const lobe1 = Math.pow(Math.abs(Math.cos(ang - 0.72)), 11.0);
          const lobe2 = Math.pow(Math.abs(Math.cos(ang + 0.85)), 18.0);
          const sheen = (lobe1 * 0.36 + lobe2 * 0.18) * (0.30 + 0.70 * grooveTex);
          const irid = 0.5 + 0.5 * Math.sin(normR * 18 + ang * 2);

          vr += sheen * (0.42 + 0.58 * (neonA[0] * irid + neonB[0] * (1 - irid)));
          vg += sheen * (0.42 + 0.58 * (neonA[1] * irid + neonB[1] * (1 - irid)));
          vb += sheen * (0.42 + 0.58 * (neonA[2] * irid + neonB[2] * (1 - irid)));

          // Subtle colored ambient reflection on grooves
          vr += grooveTex * neonA[0] * 0.032;
          vg += grooveTex * neonA[1] * 0.032;
          vb += grooveTex * neonA[2] * 0.032;

          // Outer beveled lip highlight
          const lip = Math.exp(-Math.pow((R_DISC - dist - 4) / 3.0, 2));
          vr += lip * (0.48 * neonA[0] + 0.28);
          vg += lip * (0.48 * neonA[1] + 0.28);
          vb += lip * (0.48 * neonA[2] + 0.28);
        }

        // --- TRACK-SPECIFIC STYLIZED NEON GEOMETRIC ART OVERLAY ---
        let artR = 0, artG = 0, artB = 0;

        if (mode === 'synthwave') {
          // Layered Synthwave Sunset + Horizon Perspective Grid + Diagonal Neon Rain
          const sunR = 232;
          const sunD = Math.hypot(dx, dy + 42);
          if (sunD < sunR && dy < 72) {
            const band = ((((dy + 400) % 24) + 24) % 24) / 24;
            const cutThresh = dy > -70 ? Math.max(0, (dy + 70) / 145) * 0.52 : 0;
            if (band > cutThresh) {
              const tSun = Math.max(0, Math.min(1, (dy + 275) / 345));
              const alpha = 0.78 * (1 - Math.max(0, (sunD - (sunR - 8)) / 8));
              artR += alpha * (1.0 * (1 - tSun) + 1.0 * tSun);
              artG += alpha * (0.82 * (1 - tSun) + 0.10 * tSun);
              artB += alpha * (0.16 * (1 - tSun) + 0.58 * tSun);
            }
          }
          // Horizon perspective laser grid (bottom half of disc)
          if (dy > 55) {
            const py = (dy - 48) / 390;
            const px = dx / (Math.max(0.08, py) * 340);
            const gx = Math.abs(((px * 1.4) % 1 + 1.5) % 1 - 0.5);
            const gy = Math.abs(((1.8 / Math.max(0.06, py)) % 1 + 1.5) % 1 - 0.5);
            const line = Math.max(Math.max(0, 1 - gx * 26), Math.max(0, 1 - gy * 18));
            const fade = Math.min(1, py * 3.5) * 0.72;
            artR += line * fade * neonA[0];
            artG += line * fade * neonA[1];
            artB += line * fade * neonA[2];
          }
          // Diagonal glowing neon rain streaks
          const rx = dx * 0.94 + dy * 0.34;
          const ry = -dx * 0.34 + dy * 0.94;
          const colId = Math.floor(rx / 26);
          const colDist = Math.abs((rx / 26) - colId - 0.5);
          const streakPhase = ((ry + hash2D(colId, 19) * 600) % 210 + 210) % 210;
          if (colDist < 0.055 && streakPhase < 85 && hash2D(colId, 41) > 0.32) {
            const rainA = (1 - colDist / 0.055) * (1 - streakPhase / 85) * 0.65;
            const c = colId % 2 === 0 ? neonA : neonB;
            artR += rainA * c[0]; artG += rainA * c[1]; artB += rainA * c[2];
          }
        } else if (mode === 'lofi') {
          // Circular Waveform Oscilloscope Spectrum + Radio Waves + City Skyline Silhouette
          const wIdx = Math.floor((((ang + Math.PI) / TAU) * 128)) & 127;
          const wVal = waveform[wIdx] || 0.5;
          const specR = 235 + wVal * 115;
          const barDist = Math.abs(dist - specR);
          if (dist >= 225 && dist <= specR + 4) {
            const inBar = dist <= specR ? 0.42 : Math.exp(-barDist * barDist / 12);
            const seg = ((ang * 64 / Math.PI) % 1 + 1) % 1;
            if (seg > 0.24) {
              const tMix = (dist - 225) / 125;
              artR += inBar * (neonA[0] * (1 - tMix) + neonB[0] * tMix) * 1.15;
              artG += inBar * (neonA[1] * (1 - tMix) + neonB[1] * tMix) * 1.15;
              artB += inBar * (neonA[2] * (1 - tMix) + neonB[2] * tMix) * 1.15;
            }
          }
          // Concentric radio transmitter broadcast arcs
          for (const rad of [218, 286, 354, 402]) {
            const dRing = Math.abs(dist - rad);
            if (dRing < 2.2 && Math.sin(ang * 4 + rad) > -0.25) {
              const a = (1 - dRing / 2.2) * 0.52;
              artR += a * accent[0]; artG += a * accent[1]; artB += a * accent[2];
            }
          }
        } else if (mode === 'blackwall') {
          // Gravitational Blackwall Rift + Sonar Pulse Rings + Hexagonal Tactical Warning Grid
          const hexScale = 54;
          const hx = (dx / hexScale);
          const hy = (dy / hexScale);
          const h1 = Math.abs(Math.sin(hx * Math.PI));
          const h2 = Math.abs(Math.sin((hx * 0.5 + hy * 0.866) * Math.PI));
          const h3 = Math.abs(Math.sin((-hx * 0.5 + hy * 0.866) * Math.PI));
          const hexEdge = Math.max(0, 1 - Math.min(h1, h2, h3) * 14) * 0.34;
          artR += hexEdge * neonB[0]; artG += hexEdge * neonB[1]; artB += hexEdge * neonB[2];

          // Concentric sonar radar pulses + scanning sweep wedge
          for (const rad of [195, 255, 315, 375]) {
            const dR = Math.abs(dist - rad);
            const glow = Math.exp(-dR * dR / 14) * 0.65;
            const c = rad === 255 || rad === 375 ? neonA : neonB;
            artR += glow * c[0]; artG += glow * c[1]; artB += glow * c[2];
          }
          const sweepA = ((ang + 0.9 + TAU) % TAU);
          if (sweepA < 0.85) {
            const sIntensity = Math.pow(1 - sweepA / 0.85, 2.5) * 0.48;
            artR += sIntensity * neonA[0]; artG += sIntensity * neonA[1]; artB += sIntensity * neonA[2];
          }
          // Glowing jagged Blackwall rift line horizontally across disc
          const riftY = Math.sin(dx * 0.025) * 18 + Math.sin(dx * 0.09) * 6;
          const dRift = Math.abs(dy - riftY);
          const riftGlow = Math.exp(-dRift * dRift / 36) * 0.85;
          artR += riftGlow * neonA[0]; artG += riftGlow * neonA[1]; artB += riftGlow * neonA[2];
        } else if (mode === 'overdrive') {
          // High-Speed Radial Speed Lines + Turbo Tachometer Arc + Sharp Neon Geometric Blades
          const raySector = Math.abs(Math.sin(ang * 18));
          const speedRay = Math.pow(Math.max(0, 1 - raySector * 3.8), 2.5) * Math.max(0, (dist - 190) / 240);
          const cRay = Math.cos(ang * 9) > 0 ? neonA : neonB;
          artR += speedRay * cRay[0] * 0.85;
          artG += speedRay * cRay[1] * 0.85;
          artB += speedRay * cRay[2] * 0.85;

          // Tachometer segmented RPM arc (top-left to right)
          const rpmD = Math.abs(dist - 332);
          if (rpmD < 16 && ang > -2.55 && ang < 0.55) {
            const tick = ((ang * 24) % 1 + 1) % 1;
            if (tick > 0.25) {
              const hot = ang > -0.45 ? 1 : 0;
              const cT = hot ? neonA : neonB;
              const a = (1 - rpmD / 16) * 0.85;
              artR += a * cT[0]; artG += a * cT[1]; artB += a * cT[2];
            }
          }
          // Sharp triangular cyber-prism blades
          const triA = ((ang + Math.PI) % (TAU / 3)) - Math.PI / 3;
          const triR = 265 / Math.max(0.45, Math.cos(triA));
          const dTri = Math.abs(dist - triR);
          const triGlow = Math.exp(-dTri * dTri / 18) * 0.92;
          artR += triGlow * accent[0]; artG += triGlow * accent[1]; artB += triGlow * accent[2];
        } else if (mode === 'orbital') {
          // Ethereal fBm Cosmic Nebula + Inclined Celestial Orbital Ellipses + Star Flares
          const neb1 = fbm(nx * 3.1 + 4.2, ny * 3.1 + 1.8, 5);
          const neb2 = fbm(nx * 4.5 - 2.1, ny * 4.5 + 6.4, 4);
          const nMask = Math.max(0, (neb1 - 0.36) * 1.45);
          artR += nMask * (neonA[0] * neb2 + neonB[0] * (1 - neb2)) * 0.72;
          artG += nMask * (neonA[1] * neb2 + neonB[1] * (1 - neb2)) * 0.72;
          artB += nMask * (neonA[2] * neb2 + neonB[2] * (1 - neb2)) * 0.72;

          // 3 inclined elliptical planetary orbital tracks
          for (const [rotA, rx, ry, col] of [
            [0.42, 375, 190, neonA],
            [-0.58, 360, 215, neonB],
            [1.15, 345, 250, accent],
          ]) {
            const ca = Math.cos(rotA), sa = Math.sin(rotA);
            const ex = dx * ca + dy * sa;
            const ey = -dx * sa + dy * ca;
            const ell = Math.hypot(ex / rx, ey / ry);
            const dEll = Math.abs(ell - 1.0) * 260;
            const glow = Math.exp(-dEll * dEll / 14) * 0.78;
            artR += glow * col[0]; artG += glow * col[1]; artB += glow * col[2];
          }
        }

        // Composite vinyl + geometric art (outside center label)
        if (dist >= R_LABEL) {
          r = vr + artR;
          g = vg + artG;
          b = vb + artB;
        } else {
          // --- CENTER VINYL LABEL DISC ---
          const lNorm = dist / R_LABEL;
          const radialGrad = 1 - lNorm * 0.55;
          let lr = (bgA[0] * 1.8 + neonA[0] * 0.38 * radialGrad);
          let lg = (bgA[1] * 1.8 + neonA[1] * 0.38 * radialGrad);
          let lb = (bgA[2] * 1.8 + neonA[2] * 0.38 * radialGrad);

          // Geometric emblem inside center label (concentric rings + 12-sector ticks + diamond/hex crest)
          const outerRing = Math.exp(-Math.pow((dist - (R_LABEL - 9)) / 2.2, 2));
          const midRing = Math.exp(-Math.pow((dist - 96) / 1.8, 2));
          const innerRing = Math.exp(-Math.pow((dist - 52) / 1.8, 2));
          const emblem = outerRing * 0.95 + midRing * 0.65 + innerRing * 0.85;
          lr += emblem * neonA[0]; lg += emblem * neonA[1]; lb += emblem * neonA[2];

          // Waveform miniature ring printed on center label
          const wIdx = Math.floor((((ang + Math.PI) / TAU) * 128)) & 127;
          const wR = 64 + (waveform[wIdx] || 0.5) * 26;
          if (dist >= 62 && dist <= wR) {
            lr += neonB[0] * 0.55; lg += neonB[1] * 0.55; lb += neonB[2] * 0.55;
          }

          // Label beveled rim shadow
          const rimSh = 1 - 0.45 * Math.exp(-Math.pow((R_LABEL - dist) / 4.5, 2));
          r = lr * rimSh; g = lg * rimSh; b = lb * rimSh;

          // Center Spindle Hole with metallic chamfer
          if (dist < R_HOLE + 4) {
            if (dist < R_HOLE) {
              r = 0.012; g = 0.014; b = 0.022;
            } else {
              const chf = 0.65 * (0.5 + 0.5 * Math.cos(ang - 0.7));
              r = chf * accent[0] + 0.15;
              g = chf * accent[1] + 0.15;
              b = chf * accent[2] + 0.18;
            }
          }
        }
      }

      const o = (y * CW + x) * 3;
      covHdr[o] = r;
      covHdr[o + 1] = g;
      covHdr[o + 2] = b;
    }
  }

  // Add sparkling celestial star flares for Orbital Lullaby & subtle FUI sleeve corners for all covers
  const addFlare = (fx, fy, radius, col, intensity = 1.0) => {
    const x0 = Math.max(0, Math.floor(fx - radius)), x1 = Math.min(CW - 1, Math.ceil(fx + radius));
    const y0 = Math.max(0, Math.floor(fy - radius)), y1 = Math.min(CH - 1, Math.ceil(fy + radius));
    for (let y = y0; y <= y1; y++) {
      for (let x = x0; x <= x1; x++) {
        const dx = x - fx, dy = y - fy;
        const d = Math.hypot(dx, dy);
        const core = Math.exp(-(d * d) / (radius * radius * 0.06));
        const cross = Math.exp(-Math.abs(dx) * 0.25 - Math.abs(dy) * 0.045) + Math.exp(-Math.abs(dy) * 0.25 - Math.abs(dx) * 0.045);
        const val = (core * 1.15 + cross * 0.48 * Math.exp(-d / (radius * 0.7))) * intensity;
        const o = (y * CW + x) * 3;
        covHdr[o] += col[0] * val;
        covHdr[o + 1] += col[1] * val;
        covHdr[o + 2] += col[2] * val;
      }
    }
  };

  if (mode === 'orbital') {
    const stars = [
      [280, 290, 42, neonA, 1.1], [760, 250, 36, neonB, 1.0], [720, 740, 48, accent, 1.1],
      [255, 700, 34, neonA, 0.9], [520, 165, 32, [1, 1, 1], 0.95], [840, 520, 28, neonB, 0.85],
    ];
    for (const [sx, sy, sr, sc, si] of stars) addFlare(sx, sy, sr, sc, si);
  } else {
    // Accent specular star glint on vinyl rim
    addFlare(cx + R_DISC * 0.707, cy - R_DISC * 0.707, 46, neonA, 0.85);
    addFlare(cx - R_DISC * 0.707, cy + R_DISC * 0.707, 38, neonB, 0.72);
  }

  // Sleeve Corner Framing Marks & Bottom Mini-Waveform Equalizer Bar
  const putLine = (x0, y0, x1, y1, col, alpha) => {
    const n = Math.max(Math.abs(x1 - x0), Math.abs(y1 - y0));
    for (let i = 0; i <= n; i++) {
      const ix = Math.round(x0 + ((x1 - x0) * i) / (n || 1));
      const iy = Math.round(y0 + ((y1 - y0) * i) / (n || 1));
      if (ix < 0 || ix >= CW || iy < 0 || iy >= CH) continue;
      const o = (iy * CW + ix) * 3;
      covHdr[o] += col[0] * alpha;
      covHdr[o + 1] += col[1] * alpha;
      covHdr[o + 2] += col[2] * alpha;
    }
  };
  for (const [bx, by, sx, sy] of [[32, 32, 1, 1], [CW - 33, 32, -1, 1], [32, CH - 33, 1, -1], [CW - 33, CH - 33, -1, -1]]) {
    putLine(bx, by, bx + sx * 64, by, neonA, 0.78);
    putLine(bx, by, bx, by + sy * 64, neonA, 0.78);
    putLine(bx + sx * 10, by + sy * 10, bx + sx * 32, by + sy * 10, neonB, 0.55);
    putLine(bx + sx * 10, by + sy * 10, bx + sx * 10, by + sy * 32, neonB, 0.55);
  }
  // Subtle sleeve bottom waveform strip (64 crisp telemetry bars)
  for (let i = 0; i < 64; i++) {
    const barH = Math.round(6 + (waveform[i * 2] || 0.4) * 28);
    const bx = Math.round(CW * 0.5 + (i - 32) * 8);
    const col = i < 32 ? neonA : neonB;
    putLine(bx, CH - 24, bx, CH - 24 - barH, col, 0.52);
    putLine(bx + 1, CH - 24, bx + 1, CH - 24 - barH, col, 0.35);
  }

  // ACES Filmic Tone Mapping + Vignette + Gamma 2.2 -> 1024x1024 PNG
  const stride = CW * 3 + 1;
  const img = Buffer.alloc(stride * CH);
  const invGamma = 1 / 2.2;
  for (let y = 0; y < CH; y++) {
    const vy = (y / CH - 0.5) * 2;
    const row = y * stride + 1;
    for (let x = 0; x < CW; x++) {
      const vx = (x / CW - 0.5) * 2;
      const vig = 1 - 0.22 * Math.min(1, (vx * vx + vy * vy) * 0.65);
      const o = (y * CW + x) * 3;
      const r = Math.pow(aces(covHdr[o] * vig), invGamma);
      const g = Math.pow(aces(covHdr[o + 1] * vig), invGamma);
      const b = Math.pow(aces(covHdr[o + 2] * vig), invGamma);
      const po = row + x * 3;
      img[po] = Math.max(0, Math.min(255, Math.round(r * 255)));
      img[po + 1] = Math.max(0, Math.min(255, Math.round(g * 255)));
      img[po + 2] = Math.max(0, Math.min(255, Math.round(b * 255)));
    }
  }
  return writePngRGB(CW, CH, img, outPath);
}

// ---------------------------------------------------------------------------
// Execute 5-Track Audio + Vinyl Cover Generation Pipeline
// ---------------------------------------------------------------------------
const TRACKS = [
  {
    slug: 'neon-rain-overture',
    title: '霓虹雨夜序曲 // NEON RAIN OVERTURE',
    compose: composeNeonRainOverture,
    theme: {
      mode: 'synthwave',
      seed: 1.7,
      bgA: [0.025, 0.015, 0.075],
      bgB: [0.008, 0.024, 0.055],
      neonA: [0.0, 0.95, 1.0],
      neonB: [1.0, 0.14, 0.62],
      accent: [1.0, 0.78, 0.22],
    },
  },
  {
    slug: 'midnight-netrunner',
    title: '午夜黑客电台 // MIDNIGHT NETRUNNER',
    compose: composeMidnightNetrunner,
    theme: {
      mode: 'lofi',
      seed: 3.1,
      bgA: [0.048, 0.028, 0.016],
      bgB: [0.012, 0.026, 0.036],
      neonA: [1.0, 0.74, 0.24],
      neonB: [0.0, 0.90, 0.78],
      accent: [1.0, 0.45, 0.22],
    },
  },
  {
    slug: 'blackwall-pulse',
    title: '黑墙深空脉冲 // BLACKWALL PULSE',
    compose: composeBlackwallPulse,
    theme: {
      mode: 'blackwall',
      seed: 5.4,
      bgA: [0.045, 0.010, 0.020],
      bgB: [0.008, 0.014, 0.034],
      neonA: [1.0, 0.12, 0.22],
      neonB: [0.0, 0.80, 1.0],
      accent: [0.95, 0.35, 0.18],
    },
  },
  {
    slug: 'overdrive-chase',
    title: '过载追缉令 // OVERDRIVE CHASE',
    compose: composeOverdriveChase,
    theme: {
      mode: 'overdrive',
      seed: 7.9,
      bgA: [0.055, 0.014, 0.010],
      bgB: [0.012, 0.014, 0.038],
      neonA: [1.0, 0.24, 0.06],
      neonB: [0.0, 0.94, 1.0],
      accent: [1.0, 0.76, 0.12],
    },
  },
  {
    slug: 'orbital-lullaby',
    title: '轨道休眠舱摇篮曲 // ORBITAL LULLABY',
    compose: composeOrbitalLullaby,
    theme: {
      mode: 'orbital',
      seed: 11.3,
      bgA: [0.012, 0.026, 0.068],
      bgB: [0.028, 0.014, 0.058],
      neonA: [0.18, 0.92, 1.0],
      neonB: [0.68, 0.42, 1.0],
      accent: [0.96, 0.88, 0.58],
    },
  },
];

const audioMeta = [];
const t0 = Date.now();
const ditherRng = makeRng(0x20261229);

for (const tr of TRACKS) {
  const tStart = Date.now();
  const wavName = `${tr.slug}.wav`;
  const posterName = `${tr.slug}-poster.png`;
  const wavPath = path.join(OUT_DIR, wavName);
  const posterPath = path.join(OUT_DIR, posterName);

  const synth = tr.compose();
  const wavBytes = writeWav16Stereo(synth.outL, synth.outR, wavPath, ditherRng);
  const posterBytes = renderVinylCover(tr.theme, synth.waveform, posterPath);
  const elapsed = ((Date.now() - tStart) / 1000).toFixed(2);
  const rmsDb = (20 * Math.log10(Math.max(1e-6, synth.rms))).toFixed(1);

  const entry = {
    slug: tr.slug,
    title: tr.title,
    genre: synth.genre,
    file: wavName,
    poster: posterName,
    size_bytes: wavBytes,
    poster_size_bytes: posterBytes,
    poster_width: CW,
    poster_height: CH,
    sample_rate: SR,
    channels: 2,
    bit_depth: 16,
    duration_sec: Number(synth.durationSec.toFixed(2)),
    bpm: synth.bpm,
    key: synth.key,
    rms_dbfs: Number(rmsDb),
    waveform: synth.waveform,
  };
  audioMeta.push(entry);
  console.log(
    `[gen-curated-audio] ${wavName} (${(wavBytes / 1048576).toFixed(2)} MiB, ${entry.duration_sec}s, ${entry.bpm} BPM, ${entry.key}, RMS ${rmsDb} dBFS) + ${posterName} (${(posterBytes / 1024).toFixed(1)} KB) [${elapsed}s]`
  );
}

const metaOutPath = path.join(OUT_DIR, 'curated-audio-meta.json');
fs.writeFileSync(
  metaOutPath,
  JSON.stringify(
    {
      generated_at: new Date().toISOString(),
      generator: 'scripts/works-seed-data/gen-curated-audio.mjs',
      format: { codec: 'PCM 16-bit Signed LE', sample_rate: SR, channels: 2 },
      tracks: audioMeta,
    },
    null,
    2
  ) + '\n',
  'utf8'
);

console.log(`[gen-curated-audio] Done! 5 WAVs + 5 vinyl covers + curated-audio-meta.json in ${((Date.now() - t0) / 1000).toFixed(2)}s`);
