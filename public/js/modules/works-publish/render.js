import { $, $$, escapeHtml } from '../../api.js';
import { renderScriptMarkdown } from '../markdown.js';
import { KIND_CARDS, AI_TOOL_PRESETS, LICENSE_PRESETS, fmtBytes, fmtSec } from './state.js';

export function createPublishRenderer(ctx) {
  let actions = {};
  const render = {
    bindActions(a) { actions = a; },
  };

  function syncStepIndicator() {
    $$('#worksPublishSteps .works-step-pill').forEach((el) => {
      const s = Number(el.dataset.pubStep);
      el.classList.toggle('active', s === ctx.step);
      el.classList.toggle('done', s < ctx.step);
      el.disabled = !ctx.form.kind && s > 1;
    });
  }

  function renderFooter() {
    const foot = ctx.footEl();
    if (!foot) return;

    if (ctx.step === 1) {
      foot.innerHTML = `
        <button class="btn btn-sm btn-ghost" data-pub-act="cancel" type="button">取消</button>
        <span class="works-pub-foot-hint">选择一种造物媒介以继续</span>
      `;
      return;
    }

    if (ctx.step === 2) {
      const uploadingCount = ctx.queue.filter((q) => q.status === 'parsing' || q.status === 'uploading').length;
      foot.innerHTML = `
        <button class="btn btn-sm btn-ghost" data-pub-act="prev" type="button">${ctx.form.id ? '取消' : '← 上一步'}</button>
        <button class="btn btn-sm btn-primary" data-pub-act="next" type="button" ${uploadingCount > 0 ? 'disabled' : ''}>
          ${uploadingCount > 0 ? `正在上传 (${uploadingCount})…` : '下一步：档案信息 →'}
        </button>
      `;
      return;
    }

    // Step 3: 「保存草稿」用幽灵按钮，「发布」是本抽屉唯一实心 .btn-primary
    const hasPendingUpload = ctx.queue.some((q) => q.status === 'parsing' || q.status === 'uploading');
    foot.innerHTML = `
      <button class="btn btn-sm btn-ghost" data-pub-act="prev" type="button">← 上传与附件</button>
      <div class="works-pub-foot-right">
        <button class="btn btn-sm btn-ghost" data-pub-act="draft" type="button" ${ctx.saving || hasPendingUpload ? 'disabled' : ''}>
          保存草稿
        </button>
        <button class="btn btn-sm btn-primary" data-pub-act="publish" type="button" ${ctx.saving || hasPendingUpload ? 'disabled' : ''}>
          ${ctx.saving ? '正在同步…' : ctx.form.id ? '保存修改' : '发布造物'}
        </button>
      </div>
    `;
  }

  function renderQueueOnly() {
    const box = $('#worksUploadQueue');
    if (!box) return;
    if (!ctx.queue.length) {
      box.innerHTML = '';
      return;
    }
    box.innerHTML = ctx.queue
      .map((item) => {
        let statusLabel = '解析中…';
        if (item.status === 'uploading') statusLabel = `上传中 ${item.pct}%`;
        else if (item.status === 'done') statusLabel = '✓ 已就绪';
        else if (item.status === 'canceled') statusLabel = '已取消';
        else if (item.status === 'error') statusLabel = `失败：${item.error || '请重试'}`;

        return `
          <div class="works-upload-row is-${item.status}" data-q-id="${item.id}">
            <div class="works-upload-row-top">
              <div class="works-upload-row-name">
                <span class="works-upload-role">${escapeHtml(item.role.toUpperCase())}</span>
                <strong title="${escapeHtml(item.name)}">${escapeHtml(item.name)}</strong>
                <small>${fmtBytes(item.size)}</small>
              </div>
              <div class="works-upload-row-acts">
                <span class="works-upload-status">${escapeHtml(statusLabel)}</span>
                ${
                  item.status === 'parsing' || item.status === 'uploading'
                    ? `<button class="works-mini-act-btn" data-q-cancel="${item.id}" type="button">取消</button>`
                    : ''
                }
                ${
                  (item.status === 'error' || item.status === 'canceled') && item.retryFn
                    ? `<button class="works-mini-act-btn" data-q-retry="${item.id}" type="button">重试</button>`
                    : ''
                }
              </div>
            </div>
            <div class="works-upload-bar">
              <div class="works-upload-bar-fill" style="width:${item.status === 'done' ? 100 : item.pct}%;"></div>
            </div>
          </div>
        `;
      })
      .join('');
  }

  function renderStep2ExtrasOnly() {
    const extras = $('#worksStep2Extras');
    if (!extras) return;

    if (ctx.form.kind === 'video' && ctx.videoSession) {
      extras.innerHTML = `
        <div class="works-pub-subpanel">
          <div class="works-pub-subhead">🎬 视频封面帧选择器（默认 1 秒处，可拖动滑块挑选）</div>
          <div class="works-video-poster-picker">
            ${ctx.videoPreviewUrl ? `<img class="works-poster-preview" id="worksPosterPreviewImg" src="${escapeHtml(ctx.videoPreviewUrl)}" alt="封面帧预览" />` : ''}
            <div class="works-poster-slider-wrap">
              <div class="works-poster-slider-meta">
                <span>分辨率 ${ctx.videoSession.width}×${ctx.videoSession.height} · 时长 ${fmtSec(ctx.videoSession.duration)}</span>
                <strong id="worksPosterTimeLabel">${fmtSec(ctx.videoSession.defaultTime)}</strong>
              </div>
              <input
                id="worksPosterRange"
                type="range"
                min="0"
                max="${Math.max(0.1, ctx.videoSession.duration)}"
                step="0.1"
                value="${ctx.videoSession.defaultTime}"
              />
            </div>
          </div>
        </div>
      `;
      return;
    }

    if (ctx.form.kind === 'model') {
      const st = ctx.form.stats || {};
      const bb = st.boundingBox;
      extras.innerHTML = `
        ${
          ctx.modelCoverPreviewUrl || st.triangles
            ? `
          <div class="works-pub-subpanel">
            <div class="works-pub-subhead">🧊 离屏 3D 统计与 1024×1024 封面</div>
            <div class="works-model-prep-row">
              ${ctx.modelCoverPreviewUrl ? `<img class="works-model-cover-preview" src="${escapeHtml(ctx.modelCoverPreviewUrl)}" alt="3D 封面预览" />` : ''}
              <div class="works-model-prep-meta">
                ${st.triangles ? `<div>三角面：<strong>${Number(st.triangles).toLocaleString()}</strong> · 顶点：<strong>${Number(st.vertices || 0).toLocaleString()}</strong></div>` : ''}
                ${st.materials !== undefined ? `<div>材质：<strong>${st.materials}</strong> · 贴图：<strong>${st.textures || 0}</strong></div>` : ''}
                ${bb ? `<div>包围盒：<strong>${bb.x} × ${bb.y} × ${bb.z}</strong></div>` : ''}
                ${
                  ctx.modelLocalFile
                    ? `
                  <div class="works-model-mode-btns">
                    <button class="btn btn-sm ${ctx.modelCoverMode === 'solid' ? 'btn-ghost-accent' : 'btn-ghost'}" data-rerender-model="solid" type="button">实体封面</button>
                    <button class="btn btn-sm ${ctx.modelCoverMode === 'hologram' ? 'btn-ghost-accent' : 'btn-ghost'}" data-rerender-model="hologram" type="button">全息封面</button>
                  </div>
                `
                    : ''
                }
              </div>
            </div>
          </div>
        `
            : ''
        }

        <div class="works-pub-subpanel">
          <div class="works-pub-subhead">📦 次级上传位：添加源文件（.blend / .fbx / .zip，上限 300 MB）</div>
          <p class="works-pub-tip">Blender 导出网页预览 <code>.glb</code> 时请勿勾选 Draco 压缩；此处可额外上传原始工程文件供授权下载。</p>
          <div class="works-source-upload-row">
            <input id="worksModelSourceInput" type="file" accept=".blend,.fbx,.zip" style="display:none;" />
            <button class="btn btn-sm btn-ghost" id="worksPickModelSourceBtn" type="button">+ 选择源文件 (.blend / .fbx / .zip)</button>
          </div>
        </div>
      `;
      return;
    }

    if (ctx.form.kind === 'script') {
      extras.innerHTML = `
        <div class="works-pub-subpanel">
          <div class="works-pub-subhead">📜 剧本快捷提示</div>
          <p class="works-pub-tip">可上传 <code>.md</code> / <code>.txt</code> 或直接按 <code>Ctrl+V</code> 粘贴剧本文本，也可以直接点击「下一步」在线撰写正文并自动生成机密档案封面。</p>
        </div>
      `;
      return;
    }

    extras.innerHTML = '';
  }

  function renderAssetsListOnly() {
    const box = $('#worksExistingAssets');
    if (!box) return;
    if (!ctx.form.assets.length) {
      box.innerHTML = '';
      return;
    }

    const canReorderGallery = ctx.form.kind === 'image';
    box.innerHTML = `
      <div class="works-pub-subpanel">
        <div class="works-pub-subhead">已关联媒体文件 (${ctx.form.assets.length})${canReorderGallery ? ' · 图集支持拖拽排序' : ''}</div>
        <div class="works-asset-manage-list" id="worksAssetManageList">
          ${ctx.form.assets
            .map((a, idx) => {
              const draggable = canReorderGallery && a.role === 'gallery';
              return `
                <div
                  class="works-asset-item ${draggable ? 'is-draggable' : ''}"
                  data-asset-idx="${idx}"
                  ${draggable ? 'draggable="true"' : ''}
                >
                  <div class="works-asset-item-left">
                    ${draggable ? '<span class="works-drag-grip" title="拖拽调整图集顺序">⋮⋮</span>' : ''}
                    <span class="works-upload-role">${escapeHtml(String(a.role || 'main').toUpperCase())}</span>
                    <span class="works-asset-name" title="${escapeHtml(a.original_name || a.storage_name)}">${escapeHtml(a.original_name || a.storage_name)}</span>
                    <small>${fmtBytes(a.size_bytes)}</small>
                  </div>
                  <button class="works-mini-act-btn danger" data-remove-asset-idx="${idx}" type="button" title="移除此附件">移除</button>
                </div>
              `;
            })
            .join('')}
        </div>
      </div>
    `;
  }

  function renderKindGenMetaFields() {
    const m = ctx.form.gen_meta || {};
    if (ctx.form.kind === 'image') {
      return `
        <div class="form-field">
          <label for="pubMetaPrompt">Prompt（正向提示词）</label>
          <textarea id="pubMetaPrompt" data-meta-key="prompt" rows="3" placeholder="正向提示词…">${escapeHtml(m.prompt || '')}</textarea>
        </div>
        <div class="form-field">
          <label for="pubMetaNegPrompt">Negative Prompt（负向提示词）</label>
          <textarea id="pubMetaNegPrompt" data-meta-key="negative_prompt" rows="2" placeholder="负向提示词…">${escapeHtml(m.negative_prompt || '')}</textarea>
        </div>
        <div class="form-row-2">
          <div class="form-field">
            <label for="pubMetaSeed">Seed</label>
            <input id="pubMetaSeed" data-meta-key="seed" type="text" value="${escapeHtml(m.seed || '')}" placeholder="如：31415926" />
          </div>
          <div class="form-field">
            <label for="pubMetaSteps">Steps</label>
            <input id="pubMetaSteps" data-meta-key="steps" type="text" value="${escapeHtml(m.steps || '')}" placeholder="如：28" />
          </div>
        </div>
        <div class="form-row-2">
          <div class="form-field">
            <label for="pubMetaSampler">Sampler</label>
            <input id="pubMetaSampler" data-meta-key="sampler" type="text" value="${escapeHtml(m.sampler || '')}" placeholder="如：DPM++ 2M Karras" />
          </div>
          <div class="form-field">
            <label for="pubMetaCfg">CFG Scale</label>
            <input id="pubMetaCfg" data-meta-key="cfg" type="text" value="${escapeHtml(m.cfg || '')}" placeholder="如：7.0" />
          </div>
        </div>
        <div class="form-row-2">
          <div class="form-field">
            <label for="pubMetaModel">底模 Model</label>
            <input id="pubMetaModel" data-meta-key="model" type="text" value="${escapeHtml(m.model || '')}" placeholder="如：Flux.1-dev / SDXL" />
          </div>
          <div class="form-field">
            <label for="pubMetaLora">LoRA</label>
            <input id="pubMetaLora" data-meta-key="lora" type="text" value="${escapeHtml(m.lora || '')}" placeholder="如：cyberpunk_neon_v2" />
          </div>
        </div>
      `;
    }

    if (ctx.form.kind === 'video') {
      return `
        <div class="form-field">
          <label for="pubMetaPrompt">Prompt（视频生成提示词）</label>
          <textarea id="pubMetaPrompt" data-meta-key="prompt" rows="3" placeholder="镜头语言、主体动作与风格提示词…">${escapeHtml(m.prompt || '')}</textarea>
        </div>
        <div class="form-row-2">
          <div class="form-field">
            <label for="pubMetaModel">生成模型</label>
            <input id="pubMetaModel" data-meta-key="model" type="text" value="${escapeHtml(m.model || '')}" placeholder="如：Kling 1.6 / Sora / Runway Gen-3" />
          </div>
          <div class="form-field">
            <label for="pubMetaDur">时长</label>
            <input id="pubMetaDur" data-meta-key="duration" type="text" value="${escapeHtml(m.duration || (ctx.form.duration_sec ? `${ctx.form.duration_sec}s` : ''))}" placeholder="如：10s" />
          </div>
        </div>
        <div class="form-row-2">
          <div class="form-field">
            <label for="pubMetaRes">分辨率</label>
            <input id="pubMetaRes" data-meta-key="resolution" type="text" value="${escapeHtml(m.resolution || (ctx.form.width ? `${ctx.form.width}×${ctx.form.height}` : ''))}" placeholder="如：1920×1080" />
          </div>
          <div class="form-field">
            <label for="pubMetaFps">帧率 FPS</label>
            <input id="pubMetaFps" data-meta-key="fps" type="text" value="${escapeHtml(m.fps || '')}" placeholder="如：24 / 30 / 60" />
          </div>
        </div>
      `;
    }

    if (ctx.form.kind === 'model') {
      const creationMode = m.creation_mode || 'AI + 手工';
      return `
        <div class="form-row-2">
          <div class="form-field">
            <label for="pubMetaCreation">生成方式</label>
            <select id="pubMetaCreation" data-meta-key="creation_mode">
              <option value="AI 生成" ${creationMode === 'AI 生成' ? 'selected' : ''}>AI 生成</option>
              <option value="手工建模" ${creationMode === '手工建模' ? 'selected' : ''}>手工建模</option>
              <option value="AI + 手工" ${creationMode === 'AI + 手工' ? 'selected' : ''}>AI + 手工</option>
            </select>
          </div>
          <div class="form-field">
            <label for="pubMetaSoftware">软件版本</label>
            <input id="pubMetaSoftware" data-meta-key="software" type="text" value="${escapeHtml(m.software || '')}" placeholder="如：Blender 4.2 / Meshy 4" />
          </div>
        </div>
        <div class="form-field">
          <label for="pubMetaTopology">拓扑说明</label>
          <input id="pubMetaTopology" data-meta-key="topology" type="text" value="${escapeHtml(m.topology || '')}" placeholder="如：四边面重拓扑 / PBR 4K 贴图" />
        </div>
        <label class="works-check-line">
          <input type="checkbox" data-meta-bool="rigged_animated" ${m.rigged_animated ? 'checked' : ''} />
          <span>已绑定骨骼 / 包含动画</span>
        </label>
      `;
    }

    if (ctx.form.kind === 'audio') {
      return `
        <div class="form-field">
          <label for="pubMetaPrompt">Prompt / 风格描述</label>
          <textarea id="pubMetaPrompt" data-meta-key="prompt" rows="2" placeholder="如：cyberpunk darksynth, analog bassline, rain ambience…">${escapeHtml(m.prompt || '')}</textarea>
        </div>
        <div class="form-row-2">
          <div class="form-field">
            <label for="pubMetaBpm">BPM</label>
            <input id="pubMetaBpm" data-meta-key="bpm" type="text" value="${escapeHtml(m.bpm || '')}" placeholder="如：118" />
          </div>
          <div class="form-field">
            <label for="pubMetaKey">调性 Key</label>
            <input id="pubMetaKey" data-meta-key="key" type="text" value="${escapeHtml(m.key || '')}" placeholder="如：D minor" />
          </div>
        </div>
        <label class="works-check-line">
          <input type="checkbox" data-meta-bool="instrumental" ${m.instrumental ? 'checked' : ''} />
          <span>纯音乐（Instrumental）</span>
        </label>
        <div class="form-field">
          <label for="pubMetaLyrics">歌词（选填）</label>
          <textarea id="pubMetaLyrics" data-meta-key="lyrics" rows="4" placeholder="粘贴或输入多行歌词…">${escapeHtml(m.lyrics || '')}</textarea>
        </div>
      `;
    }

    // script
    const playMode = m.play_mode || '剧本杀';
    const scriptStats = computeScriptStats(ctx.form.body_md);
    return `
      <div class="form-row-2">
        <div class="form-field">
          <label for="pubMetaGenre">题材</label>
          <input id="pubMetaGenre" data-meta-key="genre" type="text" value="${escapeHtml(m.genre || '')}" placeholder="如：赛博硬科幻 / 密室推理" />
        </div>
        <div class="form-field">
          <label for="pubMetaPlayMode">适用玩法</label>
          <select id="pubMetaPlayMode" data-meta-key="play_mode">
            <option value="剧本杀" ${playMode === '剧本杀' ? 'selected' : ''}>剧本杀</option>
            <option value="TRPG" ${playMode === 'TRPG' ? 'selected' : ''}>TRPG</option>
            <option value="规则怪谈" ${playMode === '规则怪谈' ? 'selected' : ''}>规则怪谈</option>
            <option value="自由扮演" ${playMode === '自由扮演' ? 'selected' : ''}>自由扮演</option>
          </select>
        </div>
      </div>
      <div class="form-row-2">
        <div class="form-field">
          <label for="pubMetaPlayers">人数</label>
          <input id="pubMetaPlayers" data-meta-key="players" type="text" value="${escapeHtml(m.players || '')}" placeholder="如：4–6 人" />
        </div>
        <div class="form-field">
          <label for="pubMetaPlayDur">游玩时长</label>
          <input id="pubMetaPlayDur" data-meta-key="play_duration" type="text" value="${escapeHtml(m.play_duration || '')}" placeholder="如：3–4 小时" />
        </div>
      </div>

      <div class="form-field">
        <div class="works-script-editor-head">
          <label for="pubBodyMd">剧本正文（Markdown · <span id="pubScriptWordStat">${scriptStats.wordCount.toLocaleString()} 字 · 约 ${scriptStats.readingMinutes} 分钟</span>）</label>
          <div class="segmented-ctrl">
            <button class="seg-btn ${ctx.scriptTab === 'edit' ? 'active' : ''}" data-script-tab="edit" type="button">编辑</button>
            <button class="seg-btn ${ctx.scriptTab === 'preview' ? 'active' : ''}" data-script-tab="preview" type="button">预览</button>
          </div>
        </div>
        <textarea
          id="pubBodyMd"
          rows="11"
          style="display:${ctx.scriptTab === 'edit' ? 'block' : 'none'};"
          placeholder="# 第一幕：序章&#10;【场景：雨夜旧城区】&#10;（全息广告屏在雾气中闪烁）&#10;调查员：这里的数据接口还亮着…"
        >${escapeHtml(ctx.form.body_md || '')}</textarea>
        <div
          id="pubBodyPreview"
          class="works-script-inline-preview"
          style="display:${ctx.scriptTab === 'preview' ? 'block' : 'none'};"
        >${ctx.scriptTab === 'preview' ? renderScriptMarkdown(ctx.form.body_md || '').html : ''}</div>
      </div>
    `;
  }

  function renderSparkPickerList() {
    const listBox = $('#pubSparkPickerList');
    if (!listBox) return;
    if (!Array.isArray(ctx.sparksCache)) {
      listBox.innerHTML = '<div class="works-pub-tip">正在加载灵感库…</div>';
      return;
    }
    const kw = ctx.sparkSearchQuery.trim().toLowerCase();
    const filtered = ctx.sparksCache
      .filter((s) => !kw || String(s.content || '').toLowerCase().includes(kw) || String(s.tags || '').toLowerCase().includes(kw))
      .slice(0, 8);

    if (!filtered.length) {
      listBox.innerHTML = '<div class="works-pub-tip">未找到匹配的灵感记录</div>';
      return;
    }
    listBox.innerHTML = filtered
      .map((s) => {
        const selected = Number(ctx.form.source_spark_id) === Number(s.id);
        const snippet = String(s.content || '').replace(/\s+/g, ' ').slice(0, 64);
        return `
          <button class="works-spark-pick-item ${selected ? 'active' : ''}" data-pick-spark-id="${s.id}" type="button">
            <span>#${s.id} · ${escapeHtml(snippet)}</span>
            ${selected ? '<strong>✓ 已关联</strong>' : ''}
          </button>
        `;
      })
      .join('');
  }

  function renderTagChipsOnly() {
    const box = $('#pubTagChips');
    if (!box) return;
    box.innerHTML = ctx.form.tags
      .map(
        (t) => `
        <span class="works-pub-tag-chip">
          #${escapeHtml(t)}
          <button data-remove-pub-tag="${escapeHtml(t)}" type="button" aria-label="移除标签 ${escapeHtml(t)}">×</button>
        </span>
      `
      )
      .join('');
  }

  function renderCurrentStep() {
    const body = ctx.bodyEl();
    if (!body) return;
    syncStepIndicator();
    renderFooter();

    if (ctx.step === 1) {
      body.innerHTML = `
        <div class="works-step1-grid">
          ${KIND_CARDS.map(
            (c) => `
            <button class="works-kind-select-card ${ctx.form.kind === c.kind ? 'active' : ''}" data-select-kind="${c.kind}" data-kind="${c.kind}" type="button">
              <div class="works-ksc-head">
                <span class="works-ksc-ico">${c.icon}</span>
                <span class="works-ksc-code">${c.code}</span>
              </div>
              <strong>${c.label}</strong>
              <span class="works-ksc-fmt">${c.formats}</span>
              <small>${c.limit}</small>
            </button>
          `
          ).join('')}
        </div>
      `;
      return;
    }

    if (ctx.step === 2) {
      const meta = KIND_CARDS.find((c) => c.kind === ctx.form.kind) || KIND_CARDS[0];
      body.innerHTML = `
        <div class="works-step2-wrap">
          <div class="works-dropzone" id="worksDropzone" tabindex="0" role="button" aria-label="点击或拖放文件到此处上传">
            <input id="worksMainFileInput" type="file" accept="${escapeHtml(meta.accept)}" ${ctx.form.kind === 'image' ? 'multiple' : ''} style="display:none;" />
            <div class="works-dz-ico">${meta.icon}</div>
            <div class="works-dz-title">拖放 ${meta.label} 到此处，或点击选择文件</div>
            <div class="works-dz-sub">${meta.formats} · ${meta.limit}</div>
            <div class="works-dz-paste">支持 <code>Ctrl+V</code> 直接粘贴剪贴板${ctx.form.kind === 'script' ? '剧本文本' : '图像'}</div>
          </div>

          ${
            ctx.pendingMultiImages?.length
              ? `
            <div class="works-multi-img-prompt">
              <strong>检测到已选择 ${ctx.pendingMultiImages.length} 张图像，请选择入库方式：</strong>
              <div class="works-multi-img-actions">
                <button class="btn btn-sm btn-ghost-accent" data-multi-img-mode="gallery" type="button">合并为一个系列作品（主图 + 图集）</button>
                <button class="btn btn-sm btn-ghost" data-multi-img-mode="split" type="button">拆分为 ${ctx.pendingMultiImages.length} 个独立作品</button>
              </div>
            </div>
          `
              : ''
          }

          <div class="works-upload-queue" id="worksUploadQueue"></div>
          <div id="worksStep2Extras"></div>
          <div id="worksExistingAssets"></div>
        </div>
      `;
      renderQueueOnly();
      renderStep2ExtrasOnly();
      renderAssetsListOnly();
      return;
    }

    // Step 3: 档案信息表单
    const summaryLen = Array.from(ctx.form.summary || '').length;
    body.innerHTML = `
      <form class="works-step3-form" id="worksMetaForm" autocomplete="off">
        <div class="form-field">
          <label for="pubTitle">作品标题 *</label>
          <input id="pubTitle" type="text" maxlength="120" required value="${escapeHtml(ctx.form.title)}" placeholder="输入醒目的作品标题…" />
        </div>

        <div class="form-field">
          <div class="works-field-label-row">
            <label for="pubSummary">作品简介（≤200 字）</label>
            <span class="works-char-counter" id="pubSummaryCount">${summaryLen} / 200</span>
          </div>
          <textarea id="pubSummary" rows="2" maxlength="200" placeholder="一句话介绍创作灵感、风格特点或幕后故事…">${escapeHtml(ctx.form.summary)}</textarea>
        </div>

        <div class="form-field">
          <label for="pubTagInput">标签（输入后按回车或 # 生成，最多 12 个）</label>
          <div class="works-pub-tag-wrap">
            <div class="works-pub-tag-chips" id="pubTagChips"></div>
            <input id="pubTagInput" type="text" maxlength="18" placeholder="#赛博朋克 回车添加…" />
          </div>
        </div>

        <div class="form-row-2">
          <div class="form-field">
            <label for="pubAiTool">AI 工具 / 创作软件</label>
            <input id="pubAiTool" type="text" maxlength="80" list="worksAiToolPresets" value="${escapeHtml(ctx.form.ai_tool)}" placeholder="选择或自由输入…" />
            <datalist id="worksAiToolPresets">
              ${AI_TOOL_PRESETS.map((t) => `<option value="${escapeHtml(t)}"></option>`).join('')}
            </datalist>
          </div>

          <div class="form-field">
            <label for="pubLicense">许可协议</label>
            <input id="pubLicense" type="text" maxlength="64" list="worksLicensePresets" value="${escapeHtml(ctx.form.license)}" />
            <datalist id="worksLicensePresets">
              ${LICENSE_PRESETS.map((l) => `<option value="${escapeHtml(l)}"></option>`).join('')}
            </datalist>
          </div>
        </div>

        <div class="form-field">
          <label>可见性</label>
          <div class="segmented-ctrl works-vis-seg" id="pubVisibilitySeg">
            <button class="seg-btn ${ctx.form.visibility === 'public' ? 'active' : ''}" data-pub-vis="public" type="button">🌐 公开</button>
            <button class="seg-btn ${ctx.form.visibility === 'unlisted' ? 'active' : ''}" data-pub-vis="unlisted" type="button">🔗 仅链接可见</button>
            <button class="seg-btn ${ctx.form.visibility === 'private' ? 'active' : ''}" data-pub-vis="private" type="button">🔒 私密草稿</button>
          </div>
        </div>

        <div class="works-pub-switches">
          <label class="works-check-line">
            <input id="pubIsAi" type="checkbox" ${ctx.form.is_ai_generated ? 'checked' : ''} />
            <span>AI 生成合成内容（公开显式标识）</span>
          </label>
          <label class="works-check-line">
            <input id="pubFeatured" type="checkbox" ${ctx.form.featured ? 'checked' : ''} />
            <span>设为精选（顶部 2×2 大卡展示）</span>
          </label>
          <label class="works-check-line">
            <input id="pubAllowDownload" type="checkbox" ${ctx.form.allow_download ? 'checked' : ''} />
            <span>允许访客下载源文件 / 附件</span>
          </label>
        </div>

        <div class="works-pub-divider">GENERATION META // 分类专属参数</div>
        ${renderKindGenMetaFields()}

        <div class="works-pub-divider">SPARK ORIGIN // 关联灵感来源（仅站长可见）</div>
        <div class="form-field">
          <div class="works-spark-search-row">
            <input id="pubSparkSearch" type="search" value="${escapeHtml(ctx.sparkSearchQuery)}" placeholder="搜索我的灵感记录并关联…" />
            ${
              ctx.form.source_spark_id
                ? `<button class="btn btn-sm btn-ghost" id="pubClearSparkBtn" type="button">清除 (#${ctx.form.source_spark_id})</button>`
                : ''
            }
          </div>
          <div class="works-spark-picker-list" id="pubSparkPickerList"></div>
        </div>
      </form>
    `;

    renderTagChipsOnly();
    actions.loadSparksForPicker();
  }

  Object.assign(render, {
    syncStepIndicator,
    renderFooter,
    renderQueueOnly,
    renderStep2ExtrasOnly,
    renderAssetsListOnly,
    renderKindGenMetaFields,
    renderSparkPickerList,
    renderTagChipsOnly,
    renderCurrentStep,
  });
  return render;
}
