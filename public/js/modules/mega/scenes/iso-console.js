/**
 * MEGASTRUCTURE 01 // 等距赛博控制台 (iso-console)
 * 首个架构验证原型：
 * - 正交等距相机 + OrbitControls 平滑阻尼与三档视角预设
 * - 程序化等距地基网格、三层切角控制台底座、悬浮多面体晶核
 * - 3 层自定义 GLSL 扫描光效 3D 霓虹指标环（响应 NETRUNNER / OVERDRIVE 实时变色）
 * - 8 根脉冲数据光柱 + 扩散能量冲击波 + 画质自适应悬浮数据微粒
 * - 专属玻璃态遥测卡片浮层（优先异步拉取 /api/stats，离线无缝回退仿真遥测）
 */

import { OrbitControls } from '../../../../vendor/three/addons/OrbitControls.js';
import { RoomEnvironment } from '../../../../vendor/three/addons/RoomEnvironment.js';
import { api, escapeHtml } from '../../../api.js';

const FRUSTUM_SIZE = 11.4;
const MAX_PARTICLES = 240;

const CAMERA_PRESETS = {
  iso: { pos: [9.4, 8.2, 9.4], target: [0, 1.45, 0], zoom: 1.0 },
  core: { pos: [5.5, 4.3, 5.8], target: [0, 2.35, 0], zoom: 1.62 },
  top: { pos: [0.02, 14.2, 0.02], target: [0, 1.1, 0], zoom: 1.06 },
};

function createNeonRingMaterial(THREE, colorA, colorB, segments, speedDir, initialGlow) {
  return new THREE.ShaderMaterial({
    transparent: true,
    depthWrite: false,
    side: THREE.DoubleSide,
    blending: THREE.AdditiveBlending,
    uniforms: {
      uTime: { value: 0 },
      uColorA: { value: colorA.clone() },
      uColorB: { value: colorB.clone() },
      uSegments: { value: segments },
      uSpeedDir: { value: speedDir },
      uGlow: { value: initialGlow },
      uPulse: { value: 0 },
    },
    vertexShader: `
      varying vec2 vUv;
      varying vec3 vLocalPos;
      void main() {
        vUv = uv;
        vLocalPos = position;
        gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
      }
    `,
    fragmentShader: `
      uniform float uTime;
      uniform vec3 uColorA;
      uniform vec3 uColorB;
      uniform float uSegments;
      uniform float uSpeedDir;
      uniform float uGlow;
      uniform float uPulse;
      varying vec2 vUv;
      varying vec3 vLocalPos;

      void main() {
        float angle = atan(vLocalPos.y, vLocalPos.x);
        float normA = (angle + 3.14159265) / 6.2831853;
        float sweep = fract(normA - uTime * 0.24 * uSpeedDir);
        float arcHead = smoothstep(0.55, 0.99, sweep);
        float tickWave = step(0.24, fract(normA * uSegments));
        float radialFade = 1.0 - abs(vUv.y - 0.5) * 1.45;
        radialFade = clamp(radialFade, 0.15, 1.0);

        float energy = (0.28 + arcHead * 0.95 + uPulse * 0.85) * (0.45 + 0.55 * tickWave) * uGlow;
        vec3 col = mix(uColorA, uColorB, arcHead * 0.65 + uPulse * 0.35) * energy;
        float alpha = clamp((0.22 + arcHead * 0.72 + uPulse * 0.35) * radialFade * (0.4 + 0.6 * tickWave), 0.0, 0.96);
        gl_FragColor = vec4(col, alpha);
      }
    `,
  });
}

function createParticleMaterial(THREE, colorA, colorB) {
  return new THREE.ShaderMaterial({
    transparent: true,
    depthWrite: false,
    blending: THREE.AdditiveBlending,
    uniforms: {
      uTime: { value: 0 },
      uColorA: { value: colorA.clone() },
      uColorB: { value: colorB.clone() },
      uPixelRatio: { value: Math.min(window.devicePixelRatio || 1, 2) },
      uPulse: { value: 0 },
    },
    vertexShader: `
      attribute float aPhase;
      attribute float aSize;
      uniform float uTime;
      uniform float uPixelRatio;
      uniform float uPulse;
      varying float vMix;
      varying float vAlpha;

      void main() {
        vec3 p = position;
        float lift = mod(p.y + uTime * 0.34 + aPhase * 3.0, 5.4);
        p.y = lift + 0.15;
        float orbit = aPhase * 6.28318 + uTime * 0.16;
        p.x += cos(orbit) * 0.18;
        p.z += sin(orbit) * 0.18;

        vMix = fract(aPhase * 1.73);
        float fadeEdge = smoothstep(0.15, 0.9, p.y) * (1.0 - smoothstep(4.3, 5.5, p.y));
        vAlpha = fadeEdge * (0.65 + 0.35 * sin(uTime * 2.4 + aPhase * 12.0));

        vec4 mvPosition = modelViewMatrix * vec4(p, 1.0);
        gl_Position = projectionMatrix * mvPosition;
        gl_PointSize = aSize * uPixelRatio * (1.0 + uPulse * 0.55);
      }
    `,
    fragmentShader: `
      uniform vec3 uColorA;
      uniform vec3 uColorB;
      varying float vMix;
      varying float vAlpha;

      void main() {
        vec2 d = gl_PointCoord - vec2(0.5);
        float dist = length(d);
        if (dist > 0.5) discard;
        float soft = smoothstep(0.5, 0.06, dist);
        vec3 col = mix(uColorA, uColorB, vMix);
        gl_FragColor = vec4(col * 1.35, soft * vAlpha * 0.85);
      }
    `,
  });
}

function buildIsometricGrid(THREE, primaryCol, secondaryCol) {
  const group = new THREE.Group();
  const half = 7.5;
  const step = 0.75;
  const majorPts = [];
  const minorPts = [];

  for (let i = -10; i <= 10; i += 1) {
    const c = i * step;
    const isMajor = i % 5 === 0;
    const target = isMajor ? majorPts : minorPts;
    target.push(c, 0.004, -half, c, 0.004, half);
    target.push(-half, 0.004, c, half, 0.004, c);
  }

  const minorGeo = new THREE.BufferGeometry();
  minorGeo.setAttribute('position', new THREE.Float32BufferAttribute(minorPts, 3));
  const minorMat = new THREE.LineBasicMaterial({
    color: primaryCol.clone(),
    transparent: true,
    opacity: 0.16,
  });
  group.add(new THREE.LineSegments(minorGeo, minorMat));

  const majorGeo = new THREE.BufferGeometry();
  majorGeo.setAttribute('position', new THREE.Float32BufferAttribute(majorPts, 3));
  const majorMat = new THREE.LineBasicMaterial({
    color: secondaryCol.clone(),
    transparent: true,
    opacity: 0.34,
  });
  group.add(new THREE.LineSegments(majorGeo, majorMat));

  // 地基外圈刻度圆环
  const floorRingGeo = new THREE.RingGeometry(4.45, 4.52, 64);
  floorRingGeo.rotateX(-Math.PI / 2);
  const floorRingMat = new THREE.MeshBasicMaterial({
    color: primaryCol.clone(),
    transparent: true,
    opacity: 0.32,
    side: THREE.DoubleSide,
  });
  const floorRing = new THREE.Mesh(floorRingGeo, floorRingMat);
  floorRing.position.y = 0.01;
  group.add(floorRing);

  return { group, minorMat, majorMat, floorRingMat };
}

function buildConsolePedestal(THREE, palette) {
  const group = new THREE.Group();
  const bodyMat = new THREE.MeshStandardMaterial({
    color: palette.bg1.clone(),
    metalness: 0.72,
    roughness: 0.32,
  });
  const trimPrimaryMat = new THREE.LineBasicMaterial({
    color: palette.primary.clone(),
    transparent: true,
    opacity: 0.75,
  });
  const trimAccentMat = new THREE.LineBasicMaterial({
    color: palette.accent.clone(),
    transparent: true,
    opacity: 0.6,
  });

  const tiers = [
    { rTop: 3.35, rBot: 3.65, h: 0.32, y: 0.16, edgeMat: trimPrimaryMat },
    { rTop: 2.45, rBot: 2.72, h: 0.34, y: 0.49, edgeMat: trimAccentMat },
    { rTop: 1.55, rBot: 1.78, h: 0.38, y: 0.85, edgeMat: trimPrimaryMat },
  ];

  for (const t of tiers) {
    const geo = new THREE.CylinderGeometry(t.rTop, t.rBot, t.h, 8);
    const mesh = new THREE.Mesh(geo, bodyMat);
    mesh.position.y = t.y;
    const edges = new THREE.LineSegments(new THREE.EdgesGeometry(geo), t.edgeMat);
    mesh.add(edges);
    group.add(mesh);
  }

  // 4 座角向控制台终端支座
  const barMat = new THREE.MeshBasicMaterial({
    color: palette.primary.clone(),
    transparent: true,
    opacity: 0.82,
  });
  const deskGeo = new THREE.BoxGeometry(0.92, 0.42, 0.42);
  const deskEdgesGeo = new THREE.EdgesGeometry(deskGeo);
  const barGeo = new THREE.BoxGeometry(0.68, 0.06, 0.06);

  for (let i = 0; i < 4; i += 1) {
    const angle = (i * Math.PI) / 2 + Math.PI / 4;
    const holder = new THREE.Group();
    const dist = 2.95;
    holder.position.set(Math.cos(angle) * dist, 0.48, Math.sin(angle) * dist);
    holder.rotation.y = -angle + Math.PI / 2;

    const desk = new THREE.Mesh(deskGeo, bodyMat);
    desk.rotation.x = -0.32;
    desk.add(new THREE.LineSegments(deskEdgesGeo, trimPrimaryMat));
    holder.add(desk);

    const bar = new THREE.Mesh(barGeo, barMat);
    bar.position.set(0, 0.24, 0.08);
    holder.add(bar);

    group.add(holder);
  }

  return { group, bodyMat, trimPrimaryMat, trimAccentMat, barMat };
}

function buildDataPillars(THREE, palette) {
  const group = new THREE.Group();
  const pillars = [];
  const count = 8;
  const radius = 4.15;

  const capGeo = new THREE.CylinderGeometry(0.18, 0.22, 0.14, 6);
  const baseMat = new THREE.MeshStandardMaterial({
    color: palette.bg1.clone(),
    metalness: 0.7,
    roughness: 0.35,
  });

  for (let i = 0; i < count; i += 1) {
    const angle = (i / count) * Math.PI * 2 + Math.PI / 8;
    const x = Math.cos(angle) * radius;
    const z = Math.sin(angle) * radius;

    const base = new THREE.Mesh(capGeo, baseMat);
    base.position.set(x, 0.07, z);
    group.add(base);

    const isAccent = i % 2 === 1;
    const beamGeo = new THREE.CylinderGeometry(0.085, 0.11, 1.0, 6);
    beamGeo.translate(0, 0.5, 0);
    const beamMat = new THREE.MeshBasicMaterial({
      color: (isAccent ? palette.accent : palette.primary).clone(),
      transparent: true,
      opacity: 0.52,
      blending: THREE.AdditiveBlending,
      depthWrite: false,
    });
    const beam = new THREE.Mesh(beamGeo, beamMat);
    beam.position.set(x, 0.14, z);
    group.add(beam);

    pillars.push({
      mesh: beam,
      mat: beamMat,
      isAccent,
      baseHeight: 0.9 + (i % 3) * 0.48,
      phase: i * 0.78,
    });
  }

  return { group, pillars, baseMat };
}

function buildOverlayHud(overlaySlot) {
  if (!overlaySlot) return null;
  const circum = 2 * Math.PI * 15;
  overlaySlot.innerHTML = `
    <div class="mega-iso-hud" id="megaIsoHud">
      <section class="mega-glass-card" id="megaIsoPulseCard" aria-label="站点实时脉冲遥测">
        <div class="mega-glass-head">
          <span class="mega-glass-kicker">NODE_PULSE // 站点脉冲</span>
          <span class="mega-glass-tag" id="megaIsoSourceTag">SYNCING</span>
        </div>
        <div class="mega-glass-metrics">
          <div class="mega-glass-metric">
            <strong id="megaStatVisits">--</strong>
            <span>访问脉冲</span>
          </div>
          <div class="mega-glass-metric">
            <strong id="megaStatSparks">--</strong>
            <span>灵感节点</span>
          </div>
          <div class="mega-glass-metric">
            <strong id="megaStatFocus">--</strong>
            <span>累计专注</span>
          </div>
          <div class="mega-glass-metric">
            <strong id="megaStatRooms">--</strong>
            <span>跑团战局</span>
          </div>
        </div>
      </section>

      <section class="mega-glass-card" id="megaIsoRingCard" aria-label="霓虹核心实时指标">
        <div class="mega-glass-head">
          <span class="mega-glass-kicker">CORE_METRICS // 核心输出</span>
          <span class="mega-glass-tag is-live" id="megaIsoThemeTag">NETRUNNER</span>
        </div>
        <div class="mega-ring-row">
          <div class="mega-ring-item">
            <svg class="mega-ring-svg" viewBox="0 0 38 38" aria-hidden="true">
              <circle class="mega-ring-track" cx="19" cy="19" r="15"></circle>
              <circle class="mega-ring-fill" id="megaRingSpeedArc" cx="19" cy="19" r="15" stroke-dasharray="${circum.toFixed(1)}" stroke-dashoffset="${(circum * 0.6).toFixed(1)}"></circle>
            </svg>
            <div class="mega-ring-copy">
              <strong id="megaRingSpeedVal">1.00×</strong>
              <small>核心转速</small>
            </div>
          </div>

          <div class="mega-ring-item">
            <svg class="mega-ring-svg" viewBox="0 0 38 38" aria-hidden="true">
              <circle class="mega-ring-track" cx="19" cy="19" r="15"></circle>
              <circle class="mega-ring-fill is-accent" id="megaRingGlowArc" cx="19" cy="19" r="15" stroke-dasharray="${circum.toFixed(1)}" stroke-dashoffset="${(circum * 0.42).toFixed(1)}"></circle>
            </svg>
            <div class="mega-ring-copy">
              <strong id="megaRingGlowVal">115%</strong>
              <small>霓虹出力</small>
            </div>
          </div>
        </div>
      </section>
    </div>
  `;

  const setMetric = (id, text) => {
    const el = overlaySlot.querySelector(`#${id}`);
    if (el) el.textContent = String(text);
  };

  const updateRings = (orbitSpeed, ringGlow, themeName) => {
    const speedRatio = Math.max(0.05, Math.min(1, Number(orbitSpeed || 0) / 2.5));
    const glowRatio = Math.max(0.05, Math.min(1, (Number(ringGlow || 0.4) - 0.4) / 1.6));
    const speedArc = overlaySlot.querySelector('#megaRingSpeedArc');
    const glowArc = overlaySlot.querySelector('#megaRingGlowArc');
    if (speedArc) speedArc.style.strokeDashoffset = (circum * (1 - speedRatio)).toFixed(1);
    if (glowArc) glowArc.style.strokeDashoffset = (circum * (1 - glowRatio)).toFixed(1);
    setMetric('megaRingSpeedVal', `${Number(orbitSpeed || 0).toFixed(2)}×`);
    setMetric('megaRingGlowVal', `${Math.round(Number(ringGlow || 1) * 100)}%`);
    const themeEl = overlaySlot.querySelector('#megaIsoThemeTag');
    if (themeEl && themeName) {
      themeEl.textContent = themeName === 'overdrive' ? 'OVERDRIVE' : 'NETRUNNER';
    }
  };

  const flashPulse = () => {
    const cards = overlaySlot.querySelectorAll('.mega-glass-card');
    cards.forEach((c) => c.classList.add('is-pulse'));
    setTimeout(() => {
      cards.forEach((c) => c.classList.remove('is-pulse'));
    }, 620);
  };

  const applyStats = (stats, isLive) => {
    setMetric('megaStatVisits', Number(stats.totalVisits ?? 0).toLocaleString());
    setMetric('megaStatSparks', Number(stats.sparksCount ?? 0).toLocaleString());
    setMetric('megaStatFocus', `${Number(stats.focusMinutes ?? 0)}m`);
    setMetric('megaStatRooms', Number(stats.roomsCount ?? 0).toLocaleString());
    const tag = overlaySlot.querySelector('#megaIsoSourceTag');
    if (tag) {
      tag.textContent = isLive ? 'LIVE /API' : 'SIM TELEMETRY';
      tag.classList.toggle('is-live', Boolean(isLive));
    }
  };

  return { updateRings, flashPulse, applyStats };
}

export async function createScene(ctx) {
  const { THREE, renderer, canvas, overlaySlot, width, height, palette, params, quality } = ctx;

  const scene = new THREE.Scene();
  scene.background = palette.bg0.clone();
  scene.fog = new THREE.FogExp2(palette.bg0.clone(), 0.016);

  const aspect = Math.max(0.2, width / Math.max(1, height));
  const camera = new THREE.OrthographicCamera(
    (-FRUSTUM_SIZE * aspect) / 2,
    (FRUSTUM_SIZE * aspect) / 2,
    FRUSTUM_SIZE / 2,
    -FRUSTUM_SIZE / 2,
    0.1,
    90
  );
  camera.position.set(...CAMERA_PRESETS.iso.pos);
  camera.zoom = CAMERA_PRESETS.iso.zoom;
  camera.updateProjectionMatrix();

  const controls = new OrbitControls(camera, canvas);
  controls.enableDamping = true;
  controls.dampingFactor = 0.07;
  controls.enablePan = false;
  controls.minZoom = 0.55;
  controls.maxZoom = 2.6;
  controls.minPolarAngle = 0.14;
  controls.maxPolarAngle = Math.PI * 0.48;
  controls.autoRotate = Boolean(params.autoRotate ?? true);
  controls.autoRotateSpeed = 0.85;
  controls.target.set(...CAMERA_PRESETS.iso.target);
  controls.update();

  // 轻量室内环境反射
  const pmrem = new THREE.PMREMGenerator(renderer);
  const roomEnv = new RoomEnvironment();
  const envRT = pmrem.fromScene(roomEnv, 0.04);
  scene.environment = envRT.texture;
  roomEnv.dispose();

  // 灯光系统
  const ambientLight = new THREE.AmbientLight(0xffffff, 0.45);
  scene.add(ambientLight);

  const keyLight = new THREE.DirectionalLight(0xffffff, 1.1);
  keyLight.position.set(7, 12, 8);
  scene.add(keyLight);

  const primaryLight = new THREE.PointLight(palette.primary.clone(), 4.2, 18);
  primaryLight.position.set(0, 3.2, 0);
  scene.add(primaryLight);

  const accentLight = new THREE.PointLight(palette.accent.clone(), 2.8, 16);
  accentLight.position.set(-4.5, 2.2, 4.5);
  scene.add(accentLight);

  // 1. 等距地基网格
  const gridObj = buildIsometricGrid(THREE, palette.primary, palette.accent);
  scene.add(gridObj.group);

  // 2. 分层赛博控制台底座
  const pedestal = buildConsolePedestal(THREE, palette);
  scene.add(pedestal.group);

  // 3. 中心悬浮多面体核心
  const coreGroup = new THREE.Group();
  coreGroup.position.set(0, 2.45, 0);
  scene.add(coreGroup);

  const coreInnerGeo = new THREE.IcosahedronGeometry(0.84, 0);
  const coreInnerMat = new THREE.MeshStandardMaterial({
    color: palette.primary.clone(),
    emissive: palette.primary.clone(),
    emissiveIntensity: 0.48,
    metalness: 0.82,
    roughness: 0.18,
  });
  const coreInnerMesh = new THREE.Mesh(coreInnerGeo, coreInnerMat);
  coreGroup.add(coreInnerMesh);

  const coreOuterGeo = new THREE.IcosahedronGeometry(1.24, 1);
  const coreOuterEdgeMat = new THREE.LineBasicMaterial({
    color: palette.accent.clone(),
    transparent: true,
    opacity: 0.82,
  });
  const coreOuterMesh = new THREE.LineSegments(new THREE.EdgesGeometry(coreOuterGeo), coreOuterEdgeMat);
  coreOuterGeo.dispose();
  coreGroup.add(coreOuterMesh);

  // 4. 三层错落旋转的 3D 霓虹指标环（自定义 GLSL 扫描光效）
  const initialGlow = Number(params.ringGlow ?? 1.15);
  const ringConfigs = [
    { inner: 2.02, outer: 2.22, segs: 36, dir: 1.0, rot: [Math.PI / 2, 0, 0], cA: palette.primary, cB: palette.accent },
    { inner: 1.66, outer: 1.82, segs: 24, dir: -1.35, rot: [Math.PI / 2 + 0.44, 0.34, 0], cA: palette.accent, cB: palette.highlight },
    { inner: 1.34, outer: 1.46, segs: 18, dir: 1.75, rot: [Math.PI / 2 - 0.52, -0.42, 0.25], cA: palette.highlight, cB: palette.primary },
  ];

  const neonRings = ringConfigs.map((rc) => {
    const geo = new THREE.RingGeometry(rc.inner, rc.outer, 96, 1);
    const mat = createNeonRingMaterial(THREE, rc.cA, rc.cB, rc.segs, rc.dir, initialGlow);
    const mesh = new THREE.Mesh(geo, mat);
    mesh.rotation.set(rc.rot[0], rc.rot[1], rc.rot[2]);
    coreGroup.add(mesh);
    return { mesh, mat, baseRot: rc.rot, dir: rc.dir };
  });

  // 5. 四周脉冲数据光柱
  const pillarsObj = buildDataPillars(THREE, palette);
  scene.add(pillarsObj.group);

  // 6. 全局能量冲击波圆环
  const shockGeo = new THREE.RingGeometry(0.95, 1.15, 72);
  shockGeo.rotateX(-Math.PI / 2);
  const shockMat = new THREE.MeshBasicMaterial({
    color: palette.primary.clone(),
    transparent: true,
    opacity: 0,
    blending: THREE.AdditiveBlending,
    side: THREE.DoubleSide,
    depthWrite: false,
  });
  const shockMesh = new THREE.Mesh(shockGeo, shockMat);
  shockMesh.position.y = 0.04;
  scene.add(shockMesh);

  // 7. 悬浮数据微粒（按画质/lowFx 动态裁剪 drawRange）
  const partPositions = new Float32Array(MAX_PARTICLES * 3);
  const partPhases = new Float32Array(MAX_PARTICLES);
  const partSizes = new Float32Array(MAX_PARTICLES);
  for (let i = 0; i < MAX_PARTICLES; i += 1) {
    const r = 1.4 + Math.random() * 4.9;
    const a = Math.random() * Math.PI * 2;
    partPositions[i * 3] = Math.cos(a) * r;
    partPositions[i * 3 + 1] = Math.random() * 5.2;
    partPositions[i * 3 + 2] = Math.sin(a) * r;
    partPhases[i] = Math.random();
    partSizes[i] = 3.2 + Math.random() * 4.6;
  }
  const partGeo = new THREE.BufferGeometry();
  partGeo.setAttribute('position', new THREE.BufferAttribute(partPositions, 3));
  partGeo.setAttribute('aPhase', new THREE.BufferAttribute(partPhases, 1));
  partGeo.setAttribute('aSize', new THREE.BufferAttribute(partSizes, 1));
  const partMat = createParticleMaterial(THREE, palette.primary, palette.accent);
  const particles = new THREE.Points(partGeo, partMat);
  scene.add(particles);

  const applyParticleDensity = (qLevel, lowFx) => {
    let count = MAX_PARTICLES;
    if (lowFx || qLevel === 'low') count = 48;
    else if (qLevel === 'medium') count = 132;
    partGeo.setDrawRange(0, count);
    partMat.uniforms.uPixelRatio.value = renderer.getPixelRatio();
  };
  applyParticleDensity(quality, palette.lowFx);

  // 8. 玻璃态遥测卡片覆盖层
  const overlayHud = buildOverlayHud(overlaySlot);
  let activeTheme = palette.theme;
  let currentOrbitSpeed = Number(params.orbitSpeed ?? 1.0);
  let currentRingGlow = Number(params.ringGlow ?? 1.15);
  overlayHud?.updateRings(currentOrbitSpeed, currentRingGlow, activeTheme);

  const abortCtrl = new AbortController();
  api('/api/stats', { signal: abortCtrl.signal })
    .then((res) => {
      if (abortCtrl.signal.aborted) return;
      if (res?.stats) {
        overlayHud?.applyStats(res.stats, true);
      } else {
        throw new Error('empty stats');
      }
    })
    .catch(() => {
      if (abortCtrl.signal.aborted) return;
      overlayHud?.applyStats(
        { totalVisits: 2077, sparksCount: 128, focusMinutes: 640, roomsCount: 14 },
        false
      );
    });

  // 相机平滑预设插值状态
  let camTransition = null;
  const desiredPos = new THREE.Vector3(...CAMERA_PRESETS.iso.pos);
  const desiredTarget = new THREE.Vector3(...CAMERA_PRESETS.iso.target);
  let desiredZoom = CAMERA_PRESETS.iso.zoom;

  const cancelCamTransition = () => {
    camTransition = null;
  };
  controls.addEventListener('start', cancelCamTransition);

  const moveToPreset = (presetKey) => {
    const p = CAMERA_PRESETS[presetKey] || CAMERA_PRESETS.iso;
    desiredPos.set(...p.pos);
    desiredTarget.set(...p.target);
    desiredZoom = p.zoom;
    camTransition = { active: true };
  };

  // 全局能量脉冲状态
  let pulseIntensity = 0;
  let shockProgress = 1;

  const triggerPulse = () => {
    pulseIntensity = 1.0;
    shockProgress = 0;
    overlayHud?.flashPulse();
  };

  const applyThemePalette = (nextPalette) => {
    activeTheme = nextPalette.theme;
    scene.background = nextPalette.bg0.clone();
    if (scene.fog) scene.fog.color.copy(nextPalette.bg0);

    primaryLight.color.copy(nextPalette.primary);
    accentLight.color.copy(nextPalette.accent);

    gridObj.minorMat.color.copy(nextPalette.primary);
    gridObj.majorMat.color.copy(nextPalette.accent);
    gridObj.floorRingMat.color.copy(nextPalette.primary);

    pedestal.bodyMat.color.copy(nextPalette.bg1);
    pedestal.trimPrimaryMat.color.copy(nextPalette.primary);
    pedestal.trimAccentMat.color.copy(nextPalette.accent);
    pedestal.barMat.color.copy(nextPalette.primary);

    coreInnerMat.color.copy(nextPalette.primary);
    coreInnerMat.emissive.copy(nextPalette.primary);
    coreOuterEdgeMat.color.copy(nextPalette.accent);

    neonRings[0].mat.uniforms.uColorA.value.copy(nextPalette.primary);
    neonRings[0].mat.uniforms.uColorB.value.copy(nextPalette.accent);
    neonRings[1].mat.uniforms.uColorA.value.copy(nextPalette.accent);
    neonRings[1].mat.uniforms.uColorB.value.copy(nextPalette.highlight);
    neonRings[2].mat.uniforms.uColorA.value.copy(nextPalette.highlight);
    neonRings[2].mat.uniforms.uColorB.value.copy(nextPalette.primary);

    pillarsObj.baseMat.color.copy(nextPalette.bg1);
    for (const p of pillarsObj.pillars) {
      p.mat.color.copy(p.isAccent ? nextPalette.accent : nextPalette.primary);
    }

    shockMat.color.copy(nextPalette.primary);
    partMat.uniforms.uColorA.value.copy(nextPalette.primary);
    partMat.uniforms.uColorB.value.copy(nextPalette.accent);

    applyParticleDensity(ctx.quality, nextPalette.lowFx);
    overlayHud?.updateRings(currentOrbitSpeed, currentRingGlow, activeTheme);
  };

  return {
    scene,
    camera,

    update(dt, elapsed, state) {
      const speedFactor = state.palette?.reducedMotion ? currentOrbitSpeed * 0.25 : currentOrbitSpeed;
      const glowScale = state.palette?.lowFx ? currentRingGlow * 0.72 : currentRingGlow;

      // 脉冲衰减与冲击波扩散
      if (pulseIntensity > 0.001) {
        pulseIntensity = Math.max(0, pulseIntensity - dt * 1.15);
      }
      if (shockProgress < 1) {
        shockProgress = Math.min(1, shockProgress + dt * 0.9);
        const s = 1.1 + shockProgress * 7.2;
        shockMesh.scale.set(s, 1, s);
        shockMat.opacity = (1 - shockProgress) * 0.75;
      } else {
        shockMat.opacity = 0;
      }

      // 核心悬浮与双向自转
      coreGroup.position.y = 2.42 + Math.sin(elapsed * 1.45) * 0.14;
      coreInnerMesh.rotation.y += dt * 0.65 * speedFactor;
      coreInnerMesh.rotation.x += dt * 0.28 * speedFactor;
      coreInnerMat.emissiveIntensity = 0.45 + pulseIntensity * 0.95;

      coreOuterMesh.rotation.y -= dt * 0.42 * speedFactor;
      coreOuterMesh.rotation.z += dt * 0.22 * speedFactor;

      // 三层霓虹指标环旋转与 GLSL Uniforms 更新
      neonRings.forEach((ring, idx) => {
        ring.mesh.rotation.z += dt * (0.45 + idx * 0.22) * ring.dir * speedFactor;
        ring.mat.uniforms.uTime.value = elapsed * Math.max(0.15, speedFactor);
        ring.mat.uniforms.uGlow.value = glowScale;
        ring.mat.uniforms.uPulse.value = pulseIntensity;
      });

      // 四周数据光柱起伏
      for (const p of pillarsObj.pillars) {
        const wave = 0.5 + 0.5 * Math.sin(elapsed * 2.1 + p.phase);
        const h = p.baseHeight * (0.72 + wave * 0.52 + pulseIntensity * 0.55);
        p.mesh.scale.y = h;
        p.mat.opacity = Math.min(0.95, 0.34 + wave * 0.28 + pulseIntensity * 0.42);
      }

      // 悬浮微粒更新
      partMat.uniforms.uTime.value = elapsed * Math.max(0.2, speedFactor);
      partMat.uniforms.uPulse.value = pulseIntensity;

      // 相机平滑过渡
      if (camTransition?.active) {
        const alpha = Math.min(1, dt * 6.5);
        camera.position.lerp(desiredPos, alpha);
        controls.target.lerp(desiredTarget, alpha);
        camera.zoom += (desiredZoom - camera.zoom) * alpha;
        camera.updateProjectionMatrix();
        if (
          camera.position.distanceTo(desiredPos) < 0.03 &&
          controls.target.distanceTo(desiredTarget) < 0.02 &&
          Math.abs(camera.zoom - desiredZoom) < 0.01
        ) {
          camera.position.copy(desiredPos);
          controls.target.copy(desiredTarget);
          camera.zoom = desiredZoom;
          camera.updateProjectionMatrix();
          camTransition = null;
        }
      }

      controls.update();
    },

    resize(w, h) {
      const nextAspect = Math.max(0.2, w / Math.max(1, h));
      camera.left = (-FRUSTUM_SIZE * nextAspect) / 2;
      camera.right = (FRUSTUM_SIZE * nextAspect) / 2;
      camera.top = FRUSTUM_SIZE / 2;
      camera.bottom = -FRUSTUM_SIZE / 2;
      camera.updateProjectionMatrix();
      partMat.uniforms.uPixelRatio.value = renderer.getPixelRatio();
    },

    onParamChange(key, value) {
      if (key === 'orbitSpeed') {
        currentOrbitSpeed = Number(value);
        overlayHud?.updateRings(currentOrbitSpeed, currentRingGlow, activeTheme);
      } else if (key === 'ringGlow') {
        currentRingGlow = Number(value);
        overlayHud?.updateRings(currentOrbitSpeed, currentRingGlow, activeTheme);
      } else if (key === 'autoRotate') {
        controls.autoRotate = Boolean(value);
      } else if (key === 'cameraPreset') {
        moveToPreset(String(value));
      } else if (key === 'pulseAction') {
        triggerPulse();
      }
    },

    onThemeChange(nextPalette) {
      applyThemePalette(nextPalette);
    },

    onQualityChange(level) {
      ctx.quality = level;
      applyParticleDensity(level, document.documentElement.dataset.fx === 'low');
    },

    resetCamera() {
      moveToPreset('iso');
    },

    dispose() {
      abortCtrl.abort();
      controls.removeEventListener('start', cancelCamTransition);
      controls.dispose();
      envRT.dispose();
      pmrem.dispose();
      ctx.disposeObject3D(scene);
      if (overlaySlot) {
        overlaySlot.innerHTML = '';
      }
    },
  };
}
