# Three.js 自托管说明（WORKS ARCHIVE 3D 模型查看器）

- **版本号**：`three@0.169.0`（MIT License）
- **上游来源**：`https://cdn.jsdelivr.net/npm/three@0.169.0/`
- **选择理由**：`0.169.0` 的 `three.module.min.js` 为完整单文件 ES Module（无额外拆分的 `three.core.min.js`），与本站零构建、原生 ES Modules 架构契合。

## 文件清单

- `three.module.min.js`：Three.js 核心渲染库
- `addons/GLTFLoader.js`：`.glb` / `.gltf` 模型加载器
- `addons/BufferGeometryUtils.js`：`GLTFLoader.js` 依赖的几何体辅助工具
- `addons/STLLoader.js`：`.stl` 模型加载器
- `addons/OBJLoader.js`：`.obj` 模型加载器
- `addons/OrbitControls.js`：带阻尼轨道相机控制器
- `addons/RoomEnvironment.js`：内置室内环境贴图（供 `PMREMGenerator` 使用）

## CSP 兼容改写记录

由于站点启用了严格的内容安全策略（`script-src 'self'`，禁止内联 `<script type="importmap">`），已对 `addons/*.js` 中的裸模块导入做如下相对路径改写：

1. 所有 `addons/*.js` 中的 `from 'three'` 改写为 `from '../three.module.min.js'`；
2. `addons/GLTFLoader.js` 中的 `from '../utils/BufferGeometryUtils.js'` 改写为 `from './BufferGeometryUtils.js'`。

## Draco / Meshopt 压缩说明

默认**不启用** Draco / Meshopt WASM 解码器，以维持严格 CSP（无需放宽 `wasm-unsafe-eval`）。从 Blender 导出 `.glb` / `.gltf` 预览模型时，请勿勾选 Draco 网格压缩。
