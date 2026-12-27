import { escapeHtml, showToast } from '../../api.js';
import * as THREE from '../../../vendor/three/three.module.min.js';
import { GLTFLoader } from '../../../vendor/three/addons/GLTFLoader.js';
import { STLLoader } from '../../../vendor/three/addons/STLLoader.js';
import { OBJLoader } from '../../../vendor/three/addons/OBJLoader.js';
import { OrbitControls } from '../../../vendor/three/addons/OrbitControls.js';
import { RoomEnvironment } from '../../../vendor/three/addons/RoomEnvironment.js';

function sanitizeUrl(url) {
  const s = String(url || '').trim();
  if (!s) return '';
  if (s.startsWith('/') || /^https?:\/\//i.test(s)) return s;
  return '';
}

function isWebGLAvailable() {
  try {
    const c = document.createElement('canvas');
    return Boolean(window.WebGLRenderingContext && (c.getContext('webgl2') || c.getContext('webgl')));
  } catch {
    return false;
  }
}

function pickPreviewModelAsset(work) {
  const assets = Array.isArray(work.assets) ? work.assets : [];
  const getExt = (a) => {
    const name = String(a.original_name || a.storage_name || a.url || '').toLowerCase();
    const m = /\.([a-z0-9]+)(?:$|\?)/.exec(name);
    return m ? m[1] : '';
  };

  const previewableExts = new Set(['glb', 'gltf', 'stl', 'obj']);
  const byPriority = [
    ...assets.filter((a) => a.role === 'preview'),
    ...assets.filter((a) => a.role === 'main'),
    ...assets.filter((a) => a.role !== 'source' && a.role !== 'extra'),
  ];

  for (const a of byPriority) {
    const ext = getExt(a);
    if (previewableExts.has(ext)) {
      return { asset: a, ext };
    }
    const mime = String(a.mime || '').toLowerCase();
    if (mime.includes('gltf-binary')) return { asset: a, ext: 'glb' };
    if (mime.includes('gltf+json')) return { asset: a, ext: 'gltf' };
    if (mime.includes('stl')) return { asset: a, ext: 'stl' };
    if (mime.includes('obj')) return { asset: a, ext: 'obj' };
  }
  return null;
}

function readThemeColor(el, varName, fallbackVar = '--c-primary') {
  const cs = getComputedStyle(el || document.documentElement);
  const rootCs = getComputedStyle(document.documentElement);
  const raw =
    cs.getPropertyValue(varName).trim() ||
    rootCs.getPropertyValue(varName).trim() ||
    rootCs.getPropertyValue(fallbackVar).trim();
  const c = new THREE.Color();
  try {
    c.setStyle(raw);
  } catch {
    c.setHex(0xffffff);
  }
  return c;
}

export function createHologramMaterial(color) {
  return new THREE.ShaderMaterial({
    transparent: true,
    depthWrite: false,
    side: THREE.DoubleSide,
    blending: THREE.AdditiveBlending,
    uniforms: {
      uTime: { value: 0 },
      uColor: { value: color.clone() },
    },
    vertexShader: `
      varying vec3 vNormalWorld;
      varying vec3 vViewDir;
      varying vec3 vWorldPos;
      void main() {
        vec4 worldPos = modelMatrix * vec4(position, 1.0);
        vWorldPos = worldPos.xyz;
        vNormalWorld = normalize(mat3(modelMatrix) * normal);
        vViewDir = normalize(cameraPosition - worldPos.xyz);
        gl_Position = projectionMatrix * viewMatrix * worldPos;
      }
    `,
    fragmentShader: `
      uniform float uTime;
      uniform vec3 uColor;
      varying vec3 vNormalWorld;
      varying vec3 vViewDir;
      varying vec3 vWorldPos;
      void main() {
        float fresnel = pow(1.0 - abs(dot(normalize(vNormalWorld), normalize(vViewDir))), 2.2);
        float scan = 0.5 + 0.5 * sin(vWorldPos.y * 28.0 - uTime * 5.2);
        float scanBand = smoothstep(0.62, 0.98, scan);
        float flicker = 0.9 + 0.1 * sin(uTime * 21.0 + vWorldPos.y * 4.0);
        float alpha = clamp((0.14 + fresnel * 0.85 + scanBand * 0.28) * flicker, 0.08, 0.95);
        vec3 col = uColor * (0.75 + fresnel * 1.45 + scanBand * 0.55);
        gl_FragColor = vec4(col, alpha);
      }
    `,
  });
}

function buildNeonFloorRings(primaryColor, kindColor) {
  const group = new THREE.Group();
  const ringRadii = [1.05, 1.65, 2.25];
  const ringMats = [];
  const ringGeos = [];

  ringRadii.forEach((r, idx) => {
    const geo = new THREE.RingGeometry(r - 0.012, r + 0.012, 96);
    geo.rotateX(-Math.PI / 2);
    const mat = new THREE.MeshBasicMaterial({
      color: idx === 1 ? kindColor : primaryColor,
      transparent: true,
      opacity: idx === 0 ? 0.55 : idx === 1 ? 0.35 : 0.22,
      side: THREE.DoubleSide,
    });
    const mesh = new THREE.Mesh(geo, mat);
    mesh.position.y = -0.002;
    group.add(mesh);
    ringGeos.push(geo);
    ringMats.push(mat);
  });

  // 放射准星线
  const radialPts = [];
  for (let i = 0; i < 8; i += 1) {
    const a = (i / 8) * Math.PI * 2;
    radialPts.push(new THREE.Vector3(Math.cos(a) * 1.05, 0, Math.sin(a) * 1.05));
    radialPts.push(new THREE.Vector3(Math.cos(a) * 2.25, 0, Math.sin(a) * 2.25));
  }
  const lineGeo = new THREE.BufferGeometry().setFromPoints(radialPts);
  const lineMat = new THREE.LineBasicMaterial({
    color: primaryColor,
    transparent: true,
    opacity: 0.22,
  });
  const lines = new THREE.LineSegments(lineGeo, lineMat);
  group.add(lines);
  ringGeos.push(lineGeo);
  ringMats.push(lineMat);

  return { group, ringMats, ringGeos };
}

export function disposeMaterial(mat) {
  if (!mat) return;
  const mats = Array.isArray(mat) ? mat : [mat];
  for (const m of mats) {
    if (!m) continue;
    for (const val of Object.values(m)) {
      if (val && typeof val === 'object' && val.isTexture && typeof val.dispose === 'function') {
        val.dispose();
      }
    }
    m.dispose?.();
  }
}

/**
 * ModelViewer：自托管 Three.js (GLB/glTF/STL/OBJ) + 实体/线框/全息/法线模式 + OVERDRIVE 实时变色 + 完整 GPU 销毁
 */
export function mountModelViewer(stageEl, work) {
  const coverUrl = sanitizeUrl(work.cover_url || '');
  const picked = pickPreviewModelAsset(work);

  if (!picked) {
    stageEl.innerHTML = `
      <div class="works-viewer-fallback">
        ${coverUrl ? `<img class="works-fallback-cover" src="${escapeHtml(coverUrl)}" alt="${escapeHtml(work.title)}" />` : ''}
        <div class="works-fallback-note">
          <strong>当前作品暂未附带网页实时预览模型</strong>
          <p><code>.blend</code>、<code>.fbx</code> 源文件不在浏览器内直接渲染，可在右侧档案面板下载源文件；上传未启用 Draco 压缩的 <code>.glb</code> 即可开启 3D 交互检视。</p>
        </div>
      </div>
    `;
    return { destroy() {} };
  }

  if (!isWebGLAvailable()) {
    stageEl.innerHTML = `
      <div class="works-viewer-fallback">
        ${coverUrl ? `<img class="works-fallback-cover" src="${escapeHtml(coverUrl)}" alt="${escapeHtml(work.title)}" />` : ''}
        <div class="works-fallback-note">
          <strong>当前浏览器环境未启用 WebGL</strong>
          <p>已自动降级为静态渲染封面展示，请开启硬件加速或在支持 WebGL 的浏览器中查看 3D 交互模型。</p>
        </div>
      </div>
    `;
    return { destroy() {} };
  }

  const modelUrl = sanitizeUrl(picked.asset.url);
  stageEl.innerHTML = `
    <div class="works-model-viewer" data-model-wrap>
      <div class="works-model-canvas-host" data-model-host></div>

      <div class="works-model-loading" data-model-loading>
        <div class="works-model-progress-ring">
          <span data-model-pct>0%</span>
        </div>
        <div class="works-model-loading-text" data-model-status>正在加载 3D 网格数据…</div>
      </div>

      <div class="works-model-stats" data-model-stats data-pet-avoid="1" style="display:none;"></div>

      <div class="works-model-toolbar" data-model-toolbar data-pet-avoid="1">
        <div class="works-model-modes" role="group" aria-label="渲染模式">
          <button class="works-hud-chip active" data-mmode="solid" type="button">实体</button>
          <button class="works-hud-chip" data-mmode="wireframe" type="button">线框</button>
          <button class="works-hud-chip" data-mmode="hologram" type="button">全息</button>
          <button class="works-hud-chip" data-mmode="normal" type="button">法线</button>
        </div>
        <div class="works-model-actions">
          <button class="works-hud-chip active" data-mact="rotate" type="button" title="开关自动旋转转台">⟳ 转台</button>
          <button class="works-hud-chip" data-mact="reset" type="button" title="重置相机视角">↺ 重置</button>
          <button class="works-hud-chip" data-mact="shot" type="button" title="保存当前视图 PNG 截图">📷 截图</button>
        </div>
      </div>
    </div>
  `;

  const host = stageEl.querySelector('[data-model-host]');
  const loadingOverlay = stageEl.querySelector('[data-model-loading]');
  const pctEl = stageEl.querySelector('[data-model-pct]');
  const statusEl = stageEl.querySelector('[data-model-status]');
  const statsEl = stageEl.querySelector('[data-model-stats]');
  const toolbar = stageEl.querySelector('[data-model-toolbar]');

  const width = Math.max(300, host.clientWidth || 640);
  const height = Math.max(260, host.clientHeight || 480);

  const renderer = new THREE.WebGLRenderer({
    antialias: true,
    alpha: true,
    preserveDrawingBuffer: false,
    powerPreference: 'high-performance',
  });
  renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 2));
  renderer.setSize(width, height);
  renderer.toneMapping = THREE.ACESFilmicToneMapping;
  renderer.toneMappingExposure = 1.08;
  renderer.outputColorSpace = THREE.SRGBColorSpace;
  host.appendChild(renderer.domElement);

  const scene = new THREE.Scene();
  const camera = new THREE.PerspectiveCamera(42, width / height, 0.05, 100);
  camera.position.set(2.6, 1.85, 3.2);

  const controls = new OrbitControls(camera, renderer.domElement);
  controls.enableDamping = true;
  controls.dampingFactor = 0.06;
  controls.autoRotate = true;
  controls.autoRotateSpeed = 1.35;
  controls.minDistance = 0.6;
  controls.maxDistance = 14;
  controls.target.set(0, 0.75, 0);
  controls.update();

  const pmremGenerator = new THREE.PMREMGenerator(renderer);
  const roomEnv = new RoomEnvironment();
  const envRT = pmremGenerator.fromScene(roomEnv, 0.04);
  scene.environment = envRT.texture;
  roomEnv.dispose();

  const primaryCol = readThemeColor(stageEl, '--c-primary');
  const kindCol = readThemeColor(stageEl, '--kind-color', '--c-success');
  const floor = buildNeonFloorRings(primaryCol, kindCol);
  scene.add(floor.group);

  // 辅助方向光，便于 STL / OBJ 无贴图网格清晰呈现体积感
  const keyLight = new THREE.DirectionalLight(0xffffff, 1.15);
  keyLight.position.set(4, 6, 4);
  scene.add(keyLight);
  const rimLight = new THREE.DirectionalLight(primaryCol, 0.65);
  rimLight.position.set(-4, 3, -4);
  scene.add(rimLight);

  const wireMat = new THREE.MeshBasicMaterial({
    color: kindCol.clone(),
    wireframe: true,
    transparent: true,
    opacity: 0.88,
  });
  const holoMat = createHologramMaterial(primaryCol);
  const normalMat = new THREE.MeshNormalMaterial({ flatShading: false });
  const defaultSolidMat = new THREE.MeshStandardMaterial({
    color: 0xd9e4ec,
    metalness: 0.35,
    roughness: 0.42,
  });

  const originalMaterials = new Map();
  let modelRoot = null;
  let activeMode = 'solid';
  let destroyed = false;
  let rafId = null;
  const clock = new THREE.Clock();
  const defaultCamPos = new THREE.Vector3(2.6, 1.85, 3.2);
  const defaultTarget = new THREE.Vector3(0, 0.75, 0);

  const syncThemeColors = () => {
    const p = readThemeColor(stageEl, '--c-primary');
    const k = readThemeColor(stageEl, '--kind-color', '--c-success');
    wireMat.color.copy(k);
    holoMat.uniforms.uColor.value.copy(p);
    rimLight.color.copy(p);
    if (floor.ringMats[0]) floor.ringMats[0].color.copy(p);
    if (floor.ringMats[1]) floor.ringMats[1].color.copy(k);
    if (floor.ringMats[2]) floor.ringMats[2].color.copy(p);
    if (floor.ringMats[3]) floor.ringMats[3].color.copy(p);
  };

  const applyRenderMode = (mode) => {
    activeMode = mode;
    toolbar?.querySelectorAll('[data-mmode]').forEach((b) => {
      b.classList.toggle('active', b.dataset.mmode === mode);
    });
    if (!modelRoot) return;
    modelRoot.traverse((obj) => {
      if (!obj.isMesh) return;
      if (mode === 'solid') {
        obj.material = originalMaterials.get(obj) || defaultSolidMat;
      } else if (mode === 'wireframe') {
        obj.material = wireMat;
      } else if (mode === 'hologram') {
        obj.material = holoMat;
      } else if (mode === 'normal') {
        obj.material = normalMat;
      }
    });
  };

  const computeAndRenderStats = (root) => {
    let triangles = 0;
    let vertices = 0;
    const mats = new Set();
    const textures = new Set();

    root.traverse((obj) => {
      if (!obj.isMesh || !obj.geometry) return;
      const geo = obj.geometry;
      const pos = geo.attributes?.position;
      if (pos) vertices += pos.count;
      if (geo.index) triangles += Math.floor(geo.index.count / 3);
      else if (pos) triangles += Math.floor(pos.count / 3);

      const mList = Array.isArray(obj.material) ? obj.material : [obj.material];
      for (const m of mList) {
        if (!m) continue;
        mats.add(m);
        for (const val of Object.values(m)) {
          if (val && typeof val === 'object' && val.isTexture) {
            textures.add(val);
          }
        }
      }
    });

    const fmt = (n) => (n >= 1000 ? `${(n / 1000).toFixed(1)}K` : String(n));
    if (statsEl) {
      statsEl.style.display = 'flex';
      statsEl.innerHTML = `
        <span>▲ ${fmt(triangles)} 面</span>
        <span>• ${fmt(vertices)} 顶点</span>
        <span>◈ ${mats.size} 材质</span>
        <span>▦ ${textures.size} 贴图</span>
      `;
    }
  };

  const mountLoadedObject = (obj) => {
    if (destroyed) {
      obj.traverse((n) => {
        if (n.isMesh) {
          n.geometry?.dispose?.();
          disposeMaterial(n.material);
        }
      });
      return;
    }

    // 居中并归一化缩放到半径约 1.4 的展示体积，底部贴齐地平圆环 y=0
    const box = new THREE.Box3().setFromObject(obj);
    const size = new THREE.Vector3();
    const center = new THREE.Vector3();
    box.getSize(size);
    box.getCenter(center);
    const maxDim = Math.max(size.x, size.y, size.z, 0.0001);
    const scaleFactor = 2.1 / maxDim;

    const wrapper = new THREE.Group();
    obj.position.sub(center);
    obj.position.y += size.y / 2;
    wrapper.scale.setScalar(scaleFactor);
    wrapper.add(obj);

    wrapper.traverse((node) => {
      if (node.isMesh) {
        if (!node.material) node.material = defaultSolidMat;
        originalMaterials.set(node, node.material);
      }
    });

    modelRoot = wrapper;
    scene.add(modelRoot);

    const scaledH = size.y * scaleFactor;
    defaultTarget.set(0, Math.min(1.2, Math.max(0.35, scaledH * 0.45)), 0);
    defaultCamPos.set(2.5, defaultTarget.y + 1.15, 3.1);
    camera.position.copy(defaultCamPos);
    controls.target.copy(defaultTarget);
    controls.update();

    computeAndRenderStats(modelRoot);
    applyRenderMode(activeMode);
    if (loadingOverlay) loadingOverlay.style.display = 'none';
  };

  const onProgress = (xhr) => {
    if (destroyed) return;
    if (xhr && xhr.lengthComputable && xhr.total > 0) {
      const pct = Math.min(99, Math.round((xhr.loaded / xhr.total) * 100));
      if (pctEl) pctEl.textContent = `${pct}%`;
    } else if (xhr && xhr.loaded > 0 && statusEl) {
      statusEl.textContent = `正在读取网格数据 (${Math.round(xhr.loaded / 1024)} KB)…`;
    }
  };

  const onError = (err) => {
    if (destroyed) return;
    console.error('[ModelViewer]', err);
    if (loadingOverlay) {
      loadingOverlay.innerHTML = `
        <div class="works-fallback-note">
          <strong>3D 模型加载失败</strong>
          <p>请确认文件未损坏，且若为 glTF/GLB 请在导出时关闭 Draco / Meshopt 压缩。</p>
        </div>
      `;
    }
  };

  const ext = picked.ext;
  if (ext === 'glb' || ext === 'gltf') {
    const loader = new GLTFLoader();
    loader.load(modelUrl, (gltf) => mountLoadedObject(gltf.scene), onProgress, onError);
  } else if (ext === 'stl') {
    const loader = new STLLoader();
    loader.load(
      modelUrl,
      (geometry) => {
        geometry.computeVertexNormals();
        const mesh = new THREE.Mesh(geometry, defaultSolidMat);
        mountLoadedObject(mesh);
      },
      onProgress,
      onError
    );
  } else if (ext === 'obj') {
    const loader = new OBJLoader();
    loader.load(modelUrl, (group) => mountLoadedObject(group), onProgress, onError);
  }

  const animate = () => {
    if (destroyed) return;
    rafId = requestAnimationFrame(animate);
    const dt = clock.getDelta();
    holoMat.uniforms.uTime.value += dt;
    controls.update();
    renderer.render(scene, camera);
  };
  animate();

  const onResize = () => {
    if (destroyed || !host) return;
    const nw = Math.max(260, host.clientWidth);
    const nh = Math.max(220, host.clientHeight);
    camera.aspect = nw / nh;
    camera.updateProjectionMatrix();
    renderer.setSize(nw, nh);
  };

  const resizeObserver = typeof ResizeObserver !== 'undefined' ? new ResizeObserver(onResize) : null;
  resizeObserver?.observe(host);

  const themeObserver =
    typeof MutationObserver !== 'undefined'
      ? new MutationObserver(() => {
          syncThemeColors();
        })
      : null;
  themeObserver?.observe(document.documentElement, {
    attributes: true,
    attributeFilter: ['data-theme'],
  });

  const onToolbarClick = (e) => {
    const modeBtn = e.target.closest('[data-mmode]');
    if (modeBtn) {
      applyRenderMode(modeBtn.dataset.mmode);
      return;
    }
    const actBtn = e.target.closest('[data-mact]');
    if (!actBtn) return;
    const act = actBtn.dataset.mact;
    if (act === 'rotate') {
      controls.autoRotate = !controls.autoRotate;
      actBtn.classList.toggle('active', controls.autoRotate);
    } else if (act === 'reset') {
      camera.position.copy(defaultCamPos);
      controls.target.copy(defaultTarget);
      controls.update();
    } else if (act === 'shot') {
      renderer.render(scene, camera);
      renderer.domElement.toBlob((blob) => {
        if (!blob) return;
        const url = URL.createObjectURL(blob);
        const a = document.createElement('a');
        a.href = url;
        a.download = `${(work.title || 'model').replace(/[\\/:*?"<>|]/g, '_')}_3d.png`;
        document.body.appendChild(a);
        a.click();
        a.remove();
        setTimeout(() => URL.revokeObjectURL(url), 1500);
        showToast('📷 已保存 3D 视图 PNG 截图', 'ok');
      }, 'image/png');
    }
  };

  toolbar?.addEventListener('click', onToolbarClick);

  return {
    destroy() {
      destroyed = true;
      if (rafId) {
        cancelAnimationFrame(rafId);
        rafId = null;
      }
      toolbar?.removeEventListener('click', onToolbarClick);
      resizeObserver?.disconnect();
      themeObserver?.disconnect();
      controls.dispose();

      // 遍历并彻底释放场景中的所有几何体、材质与纹理
      scene.traverse((obj) => {
        if (obj.geometry) obj.geometry.dispose?.();
        if (obj.material) disposeMaterial(obj.material);
      });
      for (const origMat of originalMaterials.values()) {
        disposeMaterial(origMat);
      }
      originalMaterials.clear();

      floor.ringGeos.forEach((g) => g.dispose?.());
      floor.ringMats.forEach((m) => m.dispose?.());
      wireMat.dispose();
      holoMat.dispose();
      normalMat.dispose();
      defaultSolidMat.dispose();
      envRT.dispose();
      pmremGenerator.dispose();

      renderer.dispose();
      renderer.forceContextLoss?.();
      renderer.domElement?.remove();
      stageEl.innerHTML = '';
    },
  };
}
