import { api, escapeHtml, parseQuickTodoInput, showToast } from '../../api.js';
import { HOMEPAGE_CONFIG } from '../../config/homepageConfig.js';
import { cyberAudio } from './AudioEngine.js';
import { listQueuedSparks, submitSparkWithOfflineFallback } from '../spark-offline-queue.js';

const MOCK_TODOS_KEY = 'neon_deck_mock_todos_v2';
const LOCAL_SPARKS_KEY = 'neon_deck_local_sparks_v2';
const RING_CIRCUMFERENCE = 2 * Math.PI * 36; // r=36 -> ~226.19

/**
 * BentoCommandGrid — 右侧四大模块神经中控台（MOD_01 ~ MOD_04 实时数据舱）
 * 优先接入项目真实后端 API 与 localStorage，未登录或无数据时平滑降级为可交互赛博 Mock 数据
 */
export class BentoCommandGrid {
  constructor(mountEl, { getUser, onNavigate, onSummonChat, onDiceAlert }) {
    this.mountEl = mountEl;
    this.getUser = getUser;
    this.onNavigate = onNavigate;
    this.onSummonChat = onSummonChat;
    this.onDiceAlert = onDiceAlert;

    this.fallback = HOMEPAGE_CONFIG.bentoFallback;
    this.sanBase = this.fallback.trpg.sanCurrent;
    this.sanMax = this.fallback.trpg.sanMax;
    this.sanTimer = null;

    this.liveTodos = [];
    this.isLiveTodoSource = false;
    this.todoStats = { done: 0, total: 0 };
    this.sparkPool = [];
    this.queuedSparks = [];
    this._onQueueChanged = () => {
      this._refreshQueuedSparksOnly().catch(() => {});
    };
    this._onSparksSynced = () => {
      this.refreshData().catch(() => {});
    };
  }

  mount() {
    if (!this.mountEl) return this;

    this.mountEl.innerHTML = `
      <div class="bento-command-grid">
        <!-- MOD_01 日常待办舱 -->
        <article class="deck-card bento-pod" data-pod="todos">
          <header class="bento-pod-head">
            <div>
              <span class="bento-code">MOD_01 // TASK_MATRIX</span>
              <h3>📋 日常待办舱</h3>
            </div>
            <button class="bento-jump-btn" data-nav="todos" type="button" title="跃迁至日常待办工作台">
              <span id="mod01SourceTag" class="pod-mode-tag">SYNC</span>
              <span>↗</span>
            </button>
          </header>

          <div class="mod01-body">
            <div class="neon-ring-wrap">
              <svg viewBox="0 0 88 88" class="neon-ring-svg" aria-label="今日待办完成率">
                <circle cx="44" cy="44" r="36" class="ring-track" />
                <circle
                  cx="44"
                  cy="44"
                  r="36"
                  class="ring-progress"
                  id="mod01RingCircle"
                  stroke-dasharray="${RING_CIRCUMFERENCE.toFixed(2)}"
                  stroke-dashoffset="${RING_CIRCUMFERENCE.toFixed(2)}"
                />
              </svg>
              <div class="neon-ring-center">
                <strong id="mod01RingPct">0%</strong>
                <span>DONE</span>
              </div>
            </div>

            <div class="mod01-list" id="mod01TodoList"></div>
          </div>
        </article>

        <!-- MOD_02 灵感一闪舱 -->
        <article class="deck-card bento-pod" data-pod="sparks">
          <header class="bento-pod-head">
            <div>
              <span class="bento-code">MOD_02 // SPARK_STREAM</span>
              <h3>⚡ 灵感一闪舱 <span class="mod02-pending-badge" id="mod02PendingBadge" style="display:none;"></span></h3>
            </div>
            <button class="bento-jump-btn" data-nav="sparks" type="button" title="跃迁至灵感一闪微笔记">
              <span>ARCHIVE</span>
              <span>↗</span>
            </button>
          </header>

          <div class="spark-marquee-viewport" title="悬停暂停灵感跑马灯">
            <div class="spark-marquee-track" id="mod02MarqueeTrack"></div>
          </div>

          <form class="bento-inline-form" id="mod02QuickSparkForm" data-pet-avoid="1">
            <input
              id="mod02QuickSparkInput"
              type="text"
              maxlength="240"
              placeholder="极速录入新灵感（支持 #标签），按 Enter 立即归档…"
              autocomplete="off"
            />
            <button class="btn btn-sm btn-ghost-accent" type="submit">写入 ↵</button>
          </form>
        </article>

        <!-- MOD_03 剧本杀 / 跑团舱 -->
        <article class="deck-card bento-pod" data-pod="trpg">
          <header class="bento-pod-head">
            <div>
              <span class="bento-code">MOD_03 // TRPG_NEXUS</span>
              <h3>🎲 剧本杀 / 跑团舱</h3>
            </div>
            <button class="bento-jump-btn" data-nav="trpg" type="button" title="跃迁至跑团联机大厅">
              <span id="mod03RoomCountTag" class="pod-mode-tag">LOBBY</span>
              <span>↗</span>
            </button>
          </header>

          <div class="mod03-status-row">
            <span class="keeper-online-badge">
              <i class="breath-dot"></i>
              <span id="mod03StatusBadge">${escapeHtml(this.fallback.trpg.statusText)}</span>
            </span>
            <span class="san-digits" id="mod03SanText">SAN ${this.sanBase} / ${this.sanMax}</span>
          </div>

          <div class="san-bar-outer" aria-label="理智值 SAN 血条">
            <div class="san-bar-fill" id="mod03SanFill" style="width:${Math.round((this.sanBase / this.sanMax) * 100)}%;"></div>
          </div>

          <div class="mod03-dice-deck">
            <div class="mod03-dice-readout" id="mod03DiceReadout">
              <span class="gb-time">READY // 点击右侧按钮执行 1D100 理智检定</span>
            </div>
            <div class="mod03-actions">
              <button class="btn btn-sm btn-ghost-accent" id="mod03RollD100Btn" type="button">🎲 1D100 检定</button>
              <button class="btn btn-sm btn-primary" data-nav="trpg" type="button">跃迁大厅 →</button>
            </div>
          </div>
        </article>

        <!-- MOD_04 聊天助手快捷召唤舱 -->
        <article class="deck-card bento-pod mod04-summon-pod" data-pod="chat">
          <header class="bento-pod-head">
            <div>
              <span class="bento-code">MOD_04 // AI_NEURAL_LINK</span>
              <h3>🤖 聊天助手快捷召唤舱</h3>
            </div>
            <button class="bento-jump-btn" data-nav="chat" type="button" title="跃迁至 AI 聊天助手">
              <span>COPILOT</span>
              <span>↗</span>
            </button>
          </header>

          <form class="summon-pulse-form" id="mod04SummonForm">
            <input
              id="mod04SummonInput"
              type="text"
              maxlength="300"
              placeholder="向 AI 神经管家提问，按 Enter 携参数直达对话舱…"
              autocomplete="off"
            />
            <button class="btn btn-sm btn-primary" type="submit">召唤 →</button>
          </form>

          <div class="summon-capsules" id="mod04Capsules">
            ${this.fallback.chatQuickPrompts
              .map(
                (q) =>
                  `<button type="button" class="summon-capsule-btn" data-summon-q="${escapeHtml(q)}">⚡ ${escapeHtml(q)}</button>`
              )
              .join('')}
          </div>
        </article>
      </div>
    `;

    this._bindEvents();
    this._startSanFluctuation();
    window.addEventListener('neon:spark-queue-changed', this._onQueueChanged);
    window.addEventListener('neon:sparks-synced', this._onSparksSynced);
    return this;
  }

  _loadMockTodos() {
    try {
      const raw = localStorage.getItem(MOCK_TODOS_KEY);
      if (raw) {
        const parsed = JSON.parse(raw);
        if (Array.isArray(parsed) && parsed.length) return parsed;
      }
    } catch {
      // ignore
    }
    return this.fallback.todos.map((t) => ({ ...t }));
  }

  _saveMockTodos(list) {
    localStorage.setItem(MOCK_TODOS_KEY, JSON.stringify(list));
  }

  _loadLocalSparks() {
    try {
      const raw = localStorage.getItem(LOCAL_SPARKS_KEY);
      if (raw) {
        const parsed = JSON.parse(raw);
        if (Array.isArray(parsed)) return parsed;
      }
    } catch {
      // ignore
    }
    return [];
  }

  _saveLocalSparks(list) {
    localStorage.setItem(LOCAL_SPARKS_KEY, JSON.stringify(list.slice(0, 20)));
  }

  async _refreshQueuedSparksOnly() {
    const user = this.getUser?.();
    this.queuedSparks = user?.id ? await listQueuedSparks(user.id) : [];
    this._renderMod02PendingBadge();
    this._renderMod02Marquee();
  }

  _renderMod02PendingBadge() {
    const badge = this.mountEl?.querySelector('#mod02PendingBadge');
    if (!badge) return;
    if (this.queuedSparks.length > 0) {
      badge.textContent = `待同步 ${this.queuedSparks.length}`;
      badge.style.display = 'inline-flex';
    } else {
      badge.style.display = 'none';
    }
  }

  async refreshData() {
    if (!this.mountEl) return;
    const user = this.getUser?.();
    this.queuedSparks = user?.id ? await listQueuedSparks(user.id) : [];

    // 1. 待办与灵感数据（登录优先读后端，未登录或空数据自动采用 localStorage + 赛博 Mock）
    if (user) {
      try {
        const [todoRes, sparkRes, trpgRes] = await Promise.all([
          api('/api/todos?list=all'),
          api('/api/sparks'),
          api('/api/trpg/rooms'),
        ]);

        const allTodos = todoRes.todos || [];
        if (allTodos.length > 0) {
          this.isLiveTodoSource = true;
          this.liveTodos = allTodos;
          this.todoStats = {
            done: todoRes.summary?.done ?? allTodos.filter((t) => t.status === 'done').length,
            total: todoRes.summary?.total ?? allTodos.length,
          };
        } else {
          this.isLiveTodoSource = false;
          this.liveTodos = this._loadMockTodos();
          this._recalcMockStats();
        }

        const dbSparks = (sparkRes.sparks || []).map((s) => s.content);
        const localSparks = this._loadLocalSparks();
        this.sparkPool = [...new Set([...dbSparks, ...localSparks, ...this.fallback.sparks])].slice(0, 10);

        this._updateRoomBadge(trpgRes.rooms || []);
      } catch {
        this._hydrateFallbackOnly();
      }
    } else {
      this._hydrateFallbackOnly();
      try {
        const trpgRes = await api('/api/trpg/rooms');
        this._updateRoomBadge(trpgRes.rooms || []);
      } catch {
        // ignore
      }
    }

    this._renderMod01();
    this._renderMod02PendingBadge();
    this._renderMod02Marquee();
  }

  _hydrateFallbackOnly() {
    this.isLiveTodoSource = false;
    this.liveTodos = this._loadMockTodos();
    this._recalcMockStats();
    const localSparks = this._loadLocalSparks();
    this.sparkPool = [...new Set([...localSparks, ...this.fallback.sparks])].slice(0, 10);
  }

  _recalcMockStats() {
    const done = this.liveTodos.filter((t) => t.status === 'done').length;
    this.todoStats = { done, total: this.liveTodos.length };
  }

  _updateRoomBadge(rooms) {
    const tag = this.mountEl?.querySelector('#mod03RoomCountTag');
    if (tag) tag.textContent = `${rooms.length} ROOMS`;
  }

  _updateRingUI(done, total) {
    const pct = total > 0 ? Math.round((done / total) * 100) : 0;
    const offset = RING_CIRCUMFERENCE * (1 - pct / 100);
    const circle = this.mountEl?.querySelector('#mod01RingCircle');
    const pctEl = this.mountEl?.querySelector('#mod01RingPct');
    const tagEl = this.mountEl?.querySelector('#mod01SourceTag');

    if (circle) circle.style.strokeDashoffset = offset.toFixed(2);
    if (pctEl) pctEl.textContent = `${pct}%`;
    if (tagEl) tagEl.textContent = this.isLiveTodoSource ? `${done}/${total} LIVE` : `${done}/${total} SIM`;
  }

  _renderMod01() {
    const listEl = this.mountEl?.querySelector('#mod01TodoList');
    if (!listEl) return;

    this._updateRingUI(this.todoStats.done, this.todoStats.total);

    const prioWeight = { critical: 4, high: 3, medium: 2, low: 1 };
    const pending = this.liveTodos
      .filter((t) => t.status !== 'done')
      .sort((a, b) => (prioWeight[b.priority] || 2) - (prioWeight[a.priority] || 2))
      .slice(0, 3);

    if (!pending.length) {
      listEl.innerHTML = `
        <div class="mod01-all-clear">
          <span>✦ 高优队列已全部清空！</span>
          ${!this.isLiveTodoSource ? '<button type="button" class="quick-cmd" id="resetMockTodosBtn">重置演示队列</button>' : ''}
        </div>
      `;
      return;
    }

    listEl.innerHTML = pending
      .map(
        (t) => `
        <label class="bento-todo-row" data-bento-todo-row="${escapeHtml(t.id)}">
          <input type="checkbox" class="bento-todo-check" data-bento-check="${escapeHtml(t.id)}" />
          <span class="bento-todo-text">
            ${escapeHtml(t.title)}
            <i class="laser-strike-beam" aria-hidden="true"></i>
          </span>
          <span class="prio-pip prio-${escapeHtml(t.priority || 'medium')}"></span>
        </label>
      `
      )
      .join('');
  }

  _renderMod02Marquee() {
    const track = this.mountEl?.querySelector('#mod02MarqueeTrack');
    if (!track) return;
    const queuedTexts = (this.queuedSparks || []).map((q) => ({ text: q.content, pending: true }));
    const baseTexts = (this.sparkPool.length ? this.sparkPool : this.fallback.sparks).map((t) => ({
      text: t,
      pending: false,
    }));
    const list = [...queuedTexts, ...baseTexts].slice(0, 12);
    // 双倍无缝拼接实现丝滑无限跑马灯
    const doubled = [...list, ...list];
    track.innerHTML = doubled
      .map(({ text, pending }) => {
        const highlighted = escapeHtml(text).replace(
          /#([\p{L}\p{N}_/-]{1,20})/gu,
          '<em class="marquee-tag">#$1</em>'
        );
        return pending
          ? `<span class="marquee-pill is-pending">⏳ [待同步] ${highlighted}</span>`
          : `<span class="marquee-pill">⚡ ${highlighted}</span>`;
      })
      .join('');
  }

  _bindEvents() {
    // MOD_01 直接勾选 + 青色激光横线划除动画 + 进度环实时刷新
    this.mountEl.addEventListener('change', async (e) => {
      const chk = e.target.closest('[data-bento-check]');
      if (!chk) return;
      const rawId = chk.dataset.bentoCheck;
      const row = chk.closest('.bento-todo-row');
      chk.disabled = true;
      row?.classList.add('laser-striking');
      cyberAudio.playLaserCheck();

      // 立即乐观更新环形进度条
      this.todoStats.done = Math.min(this.todoStats.total, this.todoStats.done + 1);
      this._updateRingUI(this.todoStats.done, this.todoStats.total);

      if (this.isLiveTodoSource) {
        try {
          await api(`/api/todos/${rawId}`, {
            method: 'PUT',
            body: JSON.stringify({ status: 'done' }),
          });
        } catch (err) {
          showToast(err.message, 'err');
        }
      } else {
        const updated = this.liveTodos.map((t) =>
          String(t.id) === String(rawId) ? { ...t, status: 'done' } : t
        );
        this.liveTodos = updated;
        this._saveMockTodos(updated);
      }

      setTimeout(() => {
        this.refreshData();
      }, 480);
    });

    this.mountEl.addEventListener('click', (e) => {
      if (e.target.closest('#resetMockTodosBtn')) {
        localStorage.removeItem(MOCK_TODOS_KEY);
        this.refreshData();
        return;
      }

      // MOD_03 原地 1D100 检定
      if (e.target.closest('#mod03RollD100Btn')) {
        this._handleInlineD100();
        return;
      }

      // MOD_04 快捷召唤胶囊
      const cap = e.target.closest('[data-summon-q]');
      if (cap) {
        this._triggerChatSummon(cap.dataset.summonQ);
      }
    });

    // MOD_02 极速录入新灵感（支持回车直存 + 离线 IndexedDB 队列 + 闪烁反馈）
    const sparkForm = this.mountEl.querySelector('#mod02QuickSparkForm');
    sparkForm?.addEventListener('submit', async (e) => {
      e.preventDefault();
      const input = this.mountEl.querySelector('#mod02QuickSparkInput');
      const content = input?.value?.trim();
      if (!content) return;

      const user = this.getUser?.();
      try {
        let queuedOffline = false;
        if (user) {
          const res = await submitSparkWithOfflineFallback({
            user,
            content,
            color: 'cyan',
          });
          queuedOffline = Boolean(res.queued);
          if (queuedOffline) {
            this.queuedSparks = await listQueuedSparks(user.id);
          }
        }
        if (!queuedOffline) {
          const local = [content, ...this._loadLocalSparks()];
          this._saveLocalSparks(local);
          this.sparkPool = [content, ...this.sparkPool.filter((s) => s !== content)].slice(0, 10);
        }
        this._renderMod02PendingBadge();
        this._renderMod02Marquee();

        input.value = '';
        const pod = sparkForm.closest('.bento-pod');
        pod?.classList.remove('pod-flash-ok');
        void pod?.offsetWidth;
        pod?.classList.add('pod-flash-ok');
        cyberAudio.playConfirmTick();
        showToast(
          queuedOffline
            ? '📴 离线模式：灵感已存入待同步队列，联网自动补交'
            : user
              ? '⚡ 灵感已同步至神经库'
              : '⚡ 灵感已写入本地神经缓存',
          'ok'
        );
      } catch (err) {
        showToast(err.message, 'err');
      }
    });

    // MOD_04 输入问题回车携带参数跳转【聊天助手】
    const summonForm = this.mountEl.querySelector('#mod04SummonForm');
    summonForm?.addEventListener('submit', (e) => {
      e.preventDefault();
      const input = this.mountEl.querySelector('#mod04SummonInput');
      const q = input?.value?.trim();
      if (!q) return;
      input.value = '';
      this._triggerChatSummon(q);
    });
  }

  _handleInlineD100() {
    const roll = Math.floor(Math.random() * 100) + 1;
    const target = this.sanBase;
    let tier = '';
    let cls = '';

    if (roll <= 5) {
      tier = '✦ 大成功 CRITICAL!';
      cls = 'crit';
      cyberAudio.playCriticalSuccess();
      this.onDiceAlert?.('critical', `1D100 → ${roll} // 金色大成功 CRITICAL`);
    } else if (roll >= 96) {
      tier = '☠ 大失败 FUMBLE!';
      cls = 'fumble';
      cyberAudio.playFumble();
      this.onDiceAlert?.('fumble', `1D100 → ${roll} // 血红大失败 FUMBLE`);
    } else if (roll <= Math.floor(target / 5)) {
      tier = '★ 极难成功 EXTREME';
      cls = 'ok';
      cyberAudio.playConfirmTick();
    } else if (roll <= Math.floor(target / 2)) {
      tier = '◆ 困难成功 HARD';
      cls = 'ok';
      cyberAudio.playConfirmTick();
    } else if (roll <= target) {
      tier = '✓ 常规成功 PASS';
      cls = 'ok';
      cyberAudio.playKeystroke();
    } else {
      tier = '✕ 检定失败 FAIL';
      cls = 'fail';
      cyberAudio.playKeystroke();
    }

    const box = this.mountEl?.querySelector('#mod03DiceReadout');
    if (box) {
      box.innerHTML = `
        <div class="inline-roll-badge ${cls}">
          <strong>🎲 1D100 = ${roll}</strong>
          <span>(SAN ${target}) · ${tier}</span>
        </div>
      `;
    }
  }

  _triggerChatSummon(question) {
    if (!question) return;
    cyberAudio.playConfirmTick();
    if (this.onSummonChat) {
      this.onSummonChat(question);
    } else if (this.onNavigate) {
      this.onNavigate('chat');
    }
  }

  _startSanFluctuation() {
    if (this.sanTimer) clearInterval(this.sanTimer);
    this.sanTimer = setInterval(() => {
      if (document.hidden || !this.mountEl) return;
      const jitter = Math.floor(Math.random() * 3) - 1; // -1, 0, +1 生物电微幅波动
      const val = Math.min(this.sanMax, Math.max(78, this.fallback.trpg.sanCurrent + jitter));
      this.sanBase = val;
      const txt = this.mountEl.querySelector('#mod03SanText');
      const fill = this.mountEl.querySelector('#mod03SanFill');
      if (txt) txt.textContent = `SAN ${val} / ${this.sanMax}`;
      if (fill) fill.style.width = `${Math.round((val / this.sanMax) * 100)}%`;
    }, 2600);
  }

  destroy() {
    if (this.sanTimer) {
      clearInterval(this.sanTimer);
      this.sanTimer = null;
    }
    window.removeEventListener('neon:spark-queue-changed', this._onQueueChanged);
    window.removeEventListener('neon:sparks-synced', this._onSparksSynced);
  }
}

export { parseQuickTodoInput };
