# MEGASTRUCTURE // 巨构实验室开发指南

本文档定义本站独立一级模块 **「🏛 巨构实验室 // MEGASTRUCTURE (`#mega`)」** 的插槽式 WebGL 引擎底座协议、双主题色板映射、音频桥接口、性能与释放纪律，以及「3 步新增一座巨构场景」的标准范式。

---

## 1. 模块架构总览

| 文件 | 职责 |
| --- | --- |
| `public/views/mega.html` | 巨构大厅骨架（零常驻重型 WebGL，保证列表浏览丝滑） |
| `public/views/mega-overlays.html` | 100vw × 100dvh 全屏沉浸实验舱 `#megaStageOverlay` 与玻璃态 HUD/抽屉 |
| `public/css/modules/mega.css` | 100% 语义 CSS 变量样式（零硬编码主色调，兼容 `NETRUNNER` / `OVERDRIVE` / `[data-fx="low"]`） |
| `public/js/modules/mega/registry.js` | 巨构注册表与协议校验函数（纯静态元数据 + 动态 `loader`，零 Three.js 首屏开销） |
| `public/js/modules/mega/engine.js` | `MegaHostEngine` 宿主引擎（单 `WebGLRenderer`、DPR 钳位、4Hz 遥测、主题观察器、音频桥、上下文降级与彻底销毁） |
| `public/js/modules/mega/hud.js` | 声明式参数抽屉生成器、快捷键管理（`Esc`/`Space`/`H`/`R`）与性能芯片刷新 |
| `public/js/modules/mega/ui.js` & `index.js` | 大厅渲染、深链 `#mega/<sceneId>` 解析与生命周期导出（`initMega` / `loadMega` / `leaveMega`） |
| `public/js/modules/mega/scenes/*.js` | 按需懒加载的独立巨构场景插件（首个原型：`iso-console.js`） |

---

## 2. 场景插件接口协议

### 2.1 注册表元数据（`registry.js`）

```js
{
  id: 'my-megastructure',        // 唯一路由 slug（/^[a-z0-9-]{2,40}$/）
  code: '02',                    // 两位编号
  title: '场景中文名称',
  subtitleEn: 'ENGLISH SUBTITLE',
  summary: '一句话核心亮点说明',
  highlights: ['亮点 1', '亮点 2'],
  category: 'architecture',      // architecture | audio | particle | shader
  status: 'online',              // 'online' | 'blueprint'
  featured: false,
  tags: ['Three.js', 'GLSL'],
  defaultQuality: 'high',        // 'high' | 'medium' | 'low'
  supportsAudio: false,          // 为 true 时引擎每帧向 update 注入 spectrum 与 audioLevel
  controls: [
    // 支持 4 种声明式控件，hud.js 自动渲染玻璃态参数抽屉：
    { key: 'speed', label: '流速', type: 'range', min: 0, max: 3, step: 0.1, default: 1.0, unit: '×' },
    { key: 'wireframe', label: '线框叠加', type: 'toggle', default: false },
    { key: 'mode', label: '配色模式', type: 'select', default: 'std', options: [{ value: 'std', label: '标准' }] },
    { key: 'burst', label: '能量脉冲', type: 'action', buttonText: '⚡ 触发脉冲' },
  ],
  loader: () => import('./scenes/my-megastructure.js'),
}
```

### 2.2 场景工厂契约（`export async function createScene(ctx)`）

宿主引擎向 `createScene(ctx)` 注入上下文：

| 属性 | 类型 / 说明 |
| --- | --- |
| `ctx.THREE` | 自托管 `public/vendor/three/three.module.min.js`（严禁外链 CDN 或 `importmap`） |
| `ctx.renderer` / `ctx.canvas` | 宿主统一管理的单一 `WebGLRenderer` 与 `<canvas>` |
| `ctx.overlaySlot` | `#megaSceneOverlaySlot` 容器，用于挂载场景专属玻璃态 HUD（随 `H` 键纯净模式自动显隐，切离自动清空） |
| `ctx.width` / `ctx.height` | 当前舞台逻辑像素尺寸 |
| `ctx.quality` | 当前画质档位：`'high'`（DPR ≤ 2） / `'medium'`（DPR ≤ 1.5） / `'low'`（DPR = 1） |
| `ctx.palette` | 实时语义色板对象（见第 3 节） |
| `ctx.params` | 由 `controls` 默认值初始化的参数字典 |
| `ctx.audio` | 音频桥接对象（见第 4 节） |
| `ctx.disposeObject3D` / `ctx.disposeMaterial` | 宿主提供的递归 GPU 资源清理工具 |

场景工厂必须返回以下生命周期控制器对象：

```js
return {
  scene,                          // THREE.Scene（默认由宿主执行 renderer.render(scene, camera)）
  camera,                         // THREE.Camera
  update(dt, elapsed, state) {},  // dt 已钳位 <= 0.05s；state = { paused, quality, palette, params, spectrum, audioLevel }
  resize(width, height) {},       // 容器尺寸变化回调
  onParamChange(key, value) {},   // 参数抽屉交互实时回调
  onThemeChange(palette) {},      // 切换 NETRUNNER / OVERDRIVE / data-fx="low" 实时回调
  onQualityChange(level) {},      // 画质切换回调（建议同步缩放粒子数、实例数或着色器采样步数）
  resetCamera() {},               // 复位视角（R 键或右上角复位按钮）
  render() {},                    // 可选：需要自定义多通道渲染时覆盖默认渲染
  dispose() {},                   // 退出实验舱或切离 #mega 时必调
};
```

---

## 3. 双主题语义色板（`palette`）

宿主引擎通过 `MutationObserver` 监听 `<html data-theme>` 与 `<html data-fx>`，从 `base.css` 实时解析以下字段并同步推送给 `onThemeChange(palette)`：

- `palette.theme`：`'netrunner'` | `'overdrive'`
- `palette.lowFx`：`boolean`（对应 `[data-fx="low"]`）
- `palette.reducedMotion`：`boolean`（对应 `prefers-reduced-motion: reduce`）
- `THREE.Color` 实例：`bg0`、`bg1`、`fg1`、`fg2`、`primary`、`secondary`、`accent`、`highlight`、`success`、`danger`、`privateCol`
- 原始 CSS 色值字符串：`palette.raw.*`

> **红线约定**：
> 1. `mega.css` 与场景专属 CSS 严禁硬编码主题色（全部使用 `var(--c-primary)` / `var(--bg-0)` 等语义变量与 `color-mix()`）；
> 2. 场景内的材质与 Shader Uniform 应绑定 `palette.primary` / `palette.accent` / `palette.highlight`，确保切换 `OVERDRIVE` 时即时完成青粉 → 荒坂红黄同步变色。

---

## 4. 音频桥接接口（`ctx.audio`）

面向音频可视化与律动粒子类巨构（如 `03 神经音屏矩阵`、`04 深空粒子星系`），宿主提供零麦克风权限的统一音频桥：

- `ctx.audio.getAudioSpectrum()`：优先返回本地离线音频的 `Uint8Array` FFT 频谱，否则回落读取站内 `fx.js` 的 `sampleAmbientEnergy()`；未播放音频时返回 `null`。
- `ctx.audio.getAudioLevel()`：返回 `[0, 1]` 归一化的低中频平均能量值。
- `await ctx.audio.attachLocalAudioFile(file)`：对用户拖入的本地音频文件执行 `AudioContext.decodeAudioData` 离线解码与循环分析，返回 `{ duration, sampleRate, stop() }`。
- `ctx.audio.detachLocalAudio()`：停止并释放本地离线音频节点（宿主在 `unmountScene()` 时也会自动调用兜底）。

---

## 5. 性能预算（60fps）与 `dispose()` 强制检查表

### 性能预算参考

| 画质档位 | DPR 上限 | 建议 DrawCalls | 建议三角形预算 | 建议粒子规模 |
| --- | --- | --- | --- | --- |
| `high`（高） | `<= 2.0` | `<= 60` | `<= 150K` | `<= 40K`（GPU Shader） |
| `medium`（中） | `<= 1.5` | `<= 45` | `<= 80K` | `<= 20K` |
| `low`（低 / `[data-fx="low"]`） | `1.0` | `<= 30` | `<= 30K` | `<= 8K` |

### `dispose()` 必检清单

1. **网络与异步任务**：所有 `fetch` / `api()` 传入 `AbortController`，在 `dispose()` 中立即 `abort()`；清除场景私有的 `setTimeout` / `setInterval`。
2. **控制器与环境贴图**：调用 `controls.dispose()`、`envRT.dispose()`、`pmremGenerator.dispose()`。
3. **几何体、材质与纹理**：对场景根节点调用 `ctx.disposeObject3D(scene)`，并显式释放未挂在场景树上的临时 `BufferGeometry`、`RenderTarget` 或 `DataTexture`。
4. **自定义覆盖层**：清空 `ctx.overlaySlot.innerHTML = ''` 并解绑挂载在 `window` / `document` 上的私有监听器。
5. **不自行创建 `WebGLRenderer` 或独立 `rAF` 循环**：渲染与帧调度统一交由 `MegaHostEngine` 托管，确保切离 `#mega` 或关闭实验舱时零后台空转、零 WebGL Context 泄漏。

---

## 6. 三步新增一座巨构场景

### 第 1 步：编写场景文件
在 `public/js/modules/mega/scenes/` 下新建 `my-scene.js`（仅引用 `ctx.THREE` 或 `../../../../vendor/three/addons/*`）：

```js
export async function createScene(ctx) {
  const { THREE, width, height, palette } = ctx;
  const scene = new THREE.Scene();
  scene.background = palette.bg0.clone();

  const camera = new THREE.PerspectiveCamera(50, width / height, 0.1, 100);
  camera.position.set(0, 2, 6);

  const mesh = new THREE.Mesh(
    new THREE.TorusKnotGeometry(1.1, 0.32, 128, 24),
    new THREE.MeshBasicMaterial({ color: palette.primary.clone(), wireframe: true })
  );
  scene.add(mesh);

  return {
    scene,
    camera,
    update(dt) {
      mesh.rotation.y += dt * 0.8;
    },
    resize(w, h) {
      camera.aspect = w / Math.max(1, h);
      camera.updateProjectionMatrix();
    },
    onParamChange() {},
    onThemeChange(nextPalette) {
      scene.background = nextPalette.bg0.clone();
      mesh.material.color.copy(nextPalette.primary);
    },
    onQualityChange() {},
    resetCamera() {
      camera.position.set(0, 2, 6);
    },
    dispose() {
      ctx.disposeObject3D(scene);
    },
  };
}
```

### 第 2 步：在 `registry.js` 注册并上线
将对应槽位（或新增条目）的 `status` 改为 `'online'`，配置 `controls` 与 `loader: () => import('./scenes/my-scene.js')`。

### 第 3 步：运行校验与三视口验收
执行：
```powershell
node --check public/js/modules/mega/scenes/my-scene.js
node --test scripts/test-mega.mjs
```
并启动本地服务验证 `#mega/<id>` 在 `1440×900` / `1024×768` / `390×844` 与 `NETRUNNER` / `OVERDRIVE` / `[data-fx="low"]` 下的表现及切离销毁零报错。
