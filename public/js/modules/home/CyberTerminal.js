import { api, escapeHtml } from '../../api.js';
import { HOMEPAGE_CONFIG } from '../../config/homepageConfig.js';
import { cyberAudio } from './AudioEngine.js';

const COMMAND_SPECS = [
  { cmd: 'help', usage: 'help', desc: '列出神经终端全部可用指令与参数说明' },
  { cmd: 'whoami', usage: 'whoami', desc: '打印 ASCII 艺术字徽标与赛博个体档案' },
  { cmd: 'goto', usage: 'goto <todo|chat|idea|trpg|works|arcade>', desc: '触发故障转场并跃迁至对应功能模块' },
  { cmd: 'insert coin', usage: 'insert coin', desc: '投币彩蛋：随机启动游戏厅中的一款已发布机台' },
  { cmd: 'matrix', usage: 'matrix', desc: '开启/关闭全屏《黑客帝国》数字代码雨覆盖层 (ESC 退出)' },
  { cmd: 'roll', usage: 'roll <NdM>', desc: '执行跑团检定掷骰（如 roll 1d100 / roll 3d6，含大成功/大失败特效）' },
  { cmd: 'overdrive', usage: 'overdrive', desc: '切换 OVERDRIVE 黑墙超频警报主题模式' },
  { cmd: 'sudo rm -rf /', usage: 'sudo rm -rf /', desc: '高危核心指令（触发黑墙 ICE 防火墙测试）' },
  { cmd: 'clear', usage: 'clear', desc: '清空当前终端屏幕缓冲区' },
];

const GOTO_MAP = {
  todo: 'todos',
  todos: 'todos',
  chat: 'chat',
  idea: 'sparks',
  sparks: 'sparks',
  spark: 'sparks',
  trpg: 'trpg',
  works: 'works',
  arcade: 'arcade',
  game: 'arcade',
  games: 'arcade',
  today: 'today',
  home: 'home',
};

/**
 * CyberTerminal — 底部沉浸式黑客交互终端
 * 支持：↑/↓ 历史命令翻阅、Tab 智能补全、打字机逐字输出、机械按键声、Matrix 代码雨及大成功/大失败全屏横幅
 */
export class CyberTerminal {
  constructor(mountEl, { onNavigate, onToggleOverdrive, getOverdrive, onFullBanner, onLaunchGame }) {
    this.mountEl = mountEl;
    this.onNavigate = onNavigate;
    this.onToggleOverdrive = onToggleOverdrive;
    this.getOverdrive = getOverdrive;
    this.onFullBanner = onFullBanner;
    this.onLaunchGame = onLaunchGame;

    this.cfg = HOMEPAGE_CONFIG.terminal;
    this.history = [];
    this.historyCursor = -1;
    this.typeQueue = Promise.resolve();
    this.selfDestructTimers = [];

    // Matrix 数字代码雨覆盖层状态
    this.matrixActive = false;
    this.matrixCanvas = null;
    this.matrixRaf = null;
    this.matrixDrops = [];
    this._onEscMatrix = (e) => {
      if (e.key === 'Escape' && this.matrixActive) {
        this.toggleMatrix(false);
      }
    };
    this._onResizeMatrix = () => this._resizeMatrixCanvas();
  }

  mount() {
    if (!this.mountEl) return this;
    const promptStr = this.getOverdrive?.() ? this.cfg.promptOverdrive : this.cfg.promptNormal;

    this.mountEl.innerHTML = `
      <section class="deck-card cyber-terminal" aria-label="沉浸式黑客交互终端">
        <div class="terminal-topbar">
          <div class="terminal-dots">
            <span class="t-dot red"></span>
            <span class="t-dot yellow"></span>
            <span class="t-dot green"></span>
            <span class="terminal-title">NEURAL_SHELL // INTERACTIVE_CLI</span>
          </div>
          <div class="terminal-quick-chips">
            <button type="button" class="terminal-chip" data-term-run="help">help</button>
            <button type="button" class="terminal-chip" data-term-run="whoami">whoami</button>
            <button type="button" class="terminal-chip" data-term-run="roll 1d100">roll 1d100</button>
            <button type="button" class="terminal-chip" data-term-run="matrix">matrix</button>
            <button type="button" class="terminal-chip" data-term-run="overdrive">overdrive</button>
            <button type="button" class="terminal-chip danger" data-term-run="sudo rm -rf /">sudo rm -rf /</button>
          </div>
        </div>

        <div class="terminal-output" id="cyberTerminalOutput" role="log" aria-live="polite"></div>

        <form class="terminal-input-row" id="cyberTerminalForm">
          <label class="terminal-prompt" id="cyberTerminalPrompt" for="cyberTerminalInput">${escapeHtml(promptStr)}</label>
          <input
            id="cyberTerminalInput"
            type="text"
            maxlength="120"
            autocomplete="off"
            spellcheck="false"
            placeholder="输入指令（如 help / goto arcade / insert coin / roll 1d100 / matrix）…"
          />
          <span class="terminal-hint-kbd">TAB 补全 · ↑↓ 历史</span>
        </form>
      </section>
    `;

    this._ensureMatrixOverlay();
    this._bindEvents();
    window.addEventListener('keydown', this._onEscMatrix);
    window.addEventListener('resize', this._onResizeMatrix);

    for (const line of this.cfg.bootLines) {
      this._appendLine(line, 'term-sys', false);
    }
    return this;
  }

  syncOverdrivePrompt(isOverdrive) {
    const el = this.mountEl?.querySelector('#cyberTerminalPrompt');
    if (el) {
      el.textContent = isOverdrive ? this.cfg.promptOverdrive : this.cfg.promptNormal;
    }
  }

  _ensureMatrixOverlay() {
    let overlay = document.getElementById('matrixRainOverlay');
    if (!overlay) {
      overlay = document.createElement('div');
      overlay.id = 'matrixRainOverlay';
      overlay.className = 'matrix-rain-overlay';
      overlay.style.display = 'none';
      overlay.innerHTML = `
        <canvas id="matrixRainCanvas"></canvas>
        <div class="matrix-hud-bar">
          <span>MATRIX_STREAM // DIGITAL RAIN ACTIVE</span>
          <button type="button" class="btn btn-sm btn-ghost-accent" id="exitMatrixRainBtn">退出代码雨 [ESC]</button>
        </div>
      `;
      document.body.appendChild(overlay);
      overlay.querySelector('#exitMatrixRainBtn')?.addEventListener('click', () => {
        this.toggleMatrix(false);
      });
    }
    this.matrixOverlay = overlay;
    this.matrixCanvas = overlay.querySelector('#matrixRainCanvas');
  }

  _resizeMatrixCanvas() {
    if (!this.matrixCanvas || !this.matrixActive) return;
    this.matrixCanvas.width = window.innerWidth;
    this.matrixCanvas.height = window.innerHeight;
    const cols = Math.floor(this.matrixCanvas.width / 16);
    this.matrixDrops = Array.from({ length: cols }, () => Math.floor(Math.random() * -30));
  }

  toggleMatrix(forceState = null) {
    const next = forceState !== null ? Boolean(forceState) : !this.matrixActive;
    this.matrixActive = next;

    if (!this.matrixOverlay || !this.matrixCanvas) return next;

    if (!next) {
      this.matrixOverlay.style.display = 'none';
      if (this.matrixRaf) {
        cancelAnimationFrame(this.matrixRaf);
        this.matrixRaf = null;
      }
      return false;
    }

    this.matrixOverlay.style.display = 'block';
    this._resizeMatrixCanvas();
    const ctx = this.matrixCanvas.getContext('2d');
    const glyphs = 'ｱｲｳｴｵｶｷｸｹｺｻｼｽｾｿﾀﾁﾂﾃﾄﾅﾆﾇﾈﾉ0123456789ABCDEF<>/{}[]NEONLOOP';
    let lastTs = 0;

    const drawRain = (ts) => {
      if (!this.matrixActive) return;
      this.matrixRaf = requestAnimationFrame(drawRain);
      if (ts - lastTs < 42) return;
      lastTs = ts;

      const w = this.matrixCanvas.width;
      const h = this.matrixCanvas.height;
      ctx.fillStyle = 'rgba(2, 6, 4, 0.11)';
      ctx.fillRect(0, 0, w, h);

      const isOd = Boolean(this.getOverdrive?.());
      ctx.font = '15px "JetBrains Mono", Consolas, monospace';

      for (let i = 0; i < this.matrixDrops.length; i++) {
        const ch = glyphs[Math.floor(Math.random() * glyphs.length)];
        const x = i * 16;
        const y = this.matrixDrops[i] * 16;

        ctx.fillStyle = Math.random() > 0.88 ? '#E6FFF5' : isOd ? '#FF003C' : '#00FF9D';
        ctx.fillText(ch, x, y);

        if (y > h && Math.random() > 0.972) {
          this.matrixDrops[i] = 0;
        }
        this.matrixDrops[i]++;
      }
    };

    if (this.matrixRaf) cancelAnimationFrame(this.matrixRaf);
    this.matrixRaf = requestAnimationFrame(drawRain);
    return true;
  }

  _bindEvents() {
    const form = this.mountEl.querySelector('#cyberTerminalForm');
    const input = this.mountEl.querySelector('#cyberTerminalInput');
    const output = this.mountEl.querySelector('#cyberTerminalOutput');

    // 点击终端输出区空白自动聚焦命令行输入
    output?.addEventListener('click', () => {
      if (!window.getSelection()?.toString()) input?.focus();
    });

    this.mountEl.querySelectorAll('[data-term-run]').forEach((chip) => {
      chip.addEventListener('click', () => {
        const cmd = chip.dataset.termRun;
        this.executeCommand(cmd);
        input?.focus();
      });
    });

    input?.addEventListener('keydown', (e) => {
      if (e.key === 'ArrowUp') {
        e.preventDefault();
        if (!this.history.length) return;
        this.historyCursor = Math.max(0, this.historyCursor - 1);
        input.value = this.history[this.historyCursor] || '';
        cyberAudio.playKeystroke();
        return;
      }

      if (e.key === 'ArrowDown') {
        e.preventDefault();
        if (!this.history.length) return;
        this.historyCursor = Math.min(this.history.length, this.historyCursor + 1);
        input.value = this.history[this.historyCursor] || '';
        cyberAudio.playKeystroke();
        return;
      }

      if (e.key === 'Tab') {
        e.preventDefault();
        this._handleTabComplete(input);
        cyberAudio.playKeystroke();
        return;
      }

      if (e.key.length === 1 || e.key === 'Backspace' || e.key === 'Enter') {
        cyberAudio.playKeystroke();
      }
    });

    form?.addEventListener('submit', (e) => {
      e.preventDefault();
      const raw = input.value;
      input.value = '';
      this.executeCommand(raw);
    });
  }

  _handleTabComplete(input) {
    const val = input.value;
    const trimmed = val.trimStart().toLowerCase();
    if (!trimmed) return;

    if (trimmed.startsWith('goto ')) {
      const sub = trimmed.slice(5).trim();
      const targets = ['todo', 'chat', 'idea', 'trpg', 'works', 'arcade'];
      const match = targets.find((t) => t.startsWith(sub));
      if (match) input.value = `goto ${match}`;
      return;
    }

    if (trimmed.startsWith('roll ')) {
      const sub = trimmed.slice(5).trim();
      const presets = ['1d100', '3d6', '1d20'];
      const match = presets.find((p) => p.startsWith(sub));
      if (match) input.value = `roll ${match}`;
      return;
    }

    const candidates = [
      'help',
      'whoami',
      'goto ',
      'insert coin',
      'matrix',
      'roll ',
      'overdrive',
      'sudo rm -rf /',
      'clear',
    ];
    const hit = candidates.find((c) => c.startsWith(trimmed));
    if (hit) {
      input.value = hit;
    }
  }

  _scrollBottom() {
    const out = this.mountEl?.querySelector('#cyberTerminalOutput');
    if (out) out.scrollTop = out.scrollHeight;
  }

  _appendLine(text, cls = '', typewriter = true) {
    const out = this.mountEl?.querySelector('#cyberTerminalOutput');
    if (!out) return;

    if (!typewriter) {
      const div = document.createElement('div');
      div.className = `term-line ${cls}`.trim();
      div.textContent = text;
      out.appendChild(div);
      this._scrollBottom();
      return;
    }

    this.typeQueue = this.typeQueue.then(
      () =>
        new Promise((resolve) => {
          const div = document.createElement('div');
          div.className = `term-line ${cls}`.trim();
          out.appendChild(div);

          const chars = Array.from(String(text));
          const stepSize = chars.length > 56 ? 4 : 2;
          let idx = 0;

          const tick = () => {
            if (!div.isConnected) {
              resolve();
              return;
            }
            idx = Math.min(chars.length, idx + stepSize);
            div.textContent = chars.slice(0, idx).join('');
            this._scrollBottom();
            if (idx < chars.length) {
              setTimeout(tick, 12);
            } else {
              resolve();
            }
          };
          tick();
        })
    );
  }

  executeCommand(rawInput) {
    const cmdLine = String(rawInput || '').trim();
    const promptStr = this.getOverdrive?.() ? this.cfg.promptOverdrive : this.cfg.promptNormal;
    this._appendLine(`${promptStr} ${cmdLine}`, 'term-echo', false);

    if (!cmdLine) return;

    this.history.push(cmdLine);
    this.historyCursor = this.history.length;

    const lower = cmdLine.toLowerCase();

    // 1. clear
    if (lower === 'clear' || lower === 'cls') {
      const out = this.mountEl?.querySelector('#cyberTerminalOutput');
      if (out) out.innerHTML = '';
      return;
    }

    // 2. help
    if (lower === 'help' || lower === '?') {
      this._appendLine('AVAILABLE NEURAL COMMANDS // 可用终端指令：', 'term-accent', false);
      for (const spec of COMMAND_SPECS) {
        this._appendLine(`  ${spec.usage.padEnd(26, ' ')} — ${spec.desc}`, 'term-ok', true);
      }
      return;
    }

    // 3. whoami
    if (lower === 'whoami') {
      for (const art of this.cfg.asciiBanner) {
        this._appendLine(art, 'term-ascii', false);
      }
      for (const row of this.cfg.whoamiDossier) {
        this._appendLine(row, 'term-ok', true);
      }
      return;
    }

    // 4. goto <todo|chat|idea|trpg|works|arcade>
    if (lower.startsWith('goto')) {
      const arg = lower.slice(4).trim();
      const targetView = GOTO_MAP[arg];
      if (!targetView) {
        this._appendLine(
          '用法错误：请输入 `goto <todo|chat|idea|trpg|works|arcade>`（例如：`goto arcade` 或 `goto trpg`）',
          'term-warn'
        );
        return;
      }
      this._appendLine(`>> 正在建立神经跃迁通道 [${targetView.toUpperCase()}] ...`, 'term-accent', false);
      document.body.classList.add('route-glitch-jump');
      cyberAudio.playConfirmTick();
      setTimeout(() => {
        document.body.classList.remove('route-glitch-jump');
        this.onNavigate?.(targetView);
      }, 280);
      return;
    }

    // 4.5 insert coin 彩蛋指令：随机启动一款已发布游戏
    if (lower === 'insert coin' || lower === 'insertcoin') {
      this._handleInsertCoinEasterEgg();
      return;
    }

    // 5. matrix
    if (lower === 'matrix') {
      const active = this.toggleMatrix();
      cyberAudio.playConfirmTick();
      this._appendLine(
        active
          ? '>> MATRIX DIGITAL RAIN [ENABLED] —— 按 ESC 键或再次输入 `matrix` 退出代码雨。'
          : '>> MATRIX DIGITAL RAIN [TERMINATED]。',
        'term-ok'
      );
      return;
    }

    // 6. overdrive
    if (lower === 'overdrive') {
      const next = this.onToggleOverdrive?.();
      this._appendLine(
        next
          ? '⚠ WARNING // BLACKWALL OVERDRIVE ENGAGED — 荒坂超频协议已激活！'
          : '>> OVERDRIVE DISENGAGED — 已恢复 NETRUNNER 常规神经巡航模式。',
        next ? 'term-err' : 'term-ok'
      );
      return;
    }

    // 7. sudo rm -rf / 彩蛋指令
    if (/^sudo\s+rm\s+-rf\s+\/(\s*\*?)?$/.test(lower)) {
      this._runSelfDestructEasterEgg();
      return;
    }

    // 8. roll <NdM>
    if (lower === 'roll' || lower.startsWith('roll ')) {
      const expr = lower.slice(4).trim() || '1d100';
      this._handleRollCommand(expr);
      return;
    }

    this._appendLine(
      `未知指令: "${cmdLine}"。输入 \`help\` 查看支持指令，或按 Tab 自动补全。`,
      'term-warn'
    );
  }

  _handleRollCommand(expr) {
    const match = /^(\d{1,2})d(\d{1,4})$/i.exec(expr);
    if (!match) {
      this._appendLine('格式错误：请使用 `roll <NdM>`，例如 `roll 1d100` 或 `roll 3d6`。', 'term-warn');
      return;
    }
    const count = Math.min(20, Math.max(1, Number(match[1])));
    const sides = Math.min(1000, Math.max(2, Number(match[2])));
    const rolls = Array.from({ length: count }, () => Math.floor(Math.random() * sides) + 1);
    const total = rolls.reduce((a, b) => a + b, 0);
    const detail = count > 1 ? ` [${rolls.join(' + ')}] = ${total}` : ` → ${total}`;

    if (count === 1 && sides === 100) {
      if (total <= 5) {
        cyberAudio.playCriticalSuccess();
        this._appendLine(`🎲 ROLL 1D100${detail}  ✦✦ CRITICAL SUCCESS // 金色大成功！ ✦✦`, 'term-crit', false);
        this.onFullBanner?.('critical', `✦ CRITICAL // 1D100 检定骰出 ${total} 大成功！ ✦`);
        return;
      }
      if (total >= 96) {
        cyberAudio.playFumble();
        this._appendLine(`🎲 ROLL 1D100${detail}  ⚠⚠ FUMBLE // 血色大失败警报！ ⚠⚠`, 'term-err', false);
        this.onFullBanner?.('fumble', `⚠ FUMBLE // 1D100 检定骰出 ${total} 致命大失败！ ⚠`);
        return;
      }
    }

    cyberAudio.playConfirmTick();
    this._appendLine(`🎲 ROLL ${count}D${sides}${detail}`, 'term-ok', true);
  }

  _runSelfDestructEasterEgg() {
    this._clearSelfDestructTimers();
    const termCard = this.mountEl?.querySelector('.cyber-terminal');
    termCard?.classList.add('self-destruct-alert');
    cyberAudio.playFumble();
    this.onFullBanner?.('fumble', '🚨 核心防火墙拦截 // 检测到异常自毁协议 (rm -rf /)');

    this._appendLine('🚨 [BLACKWALL ICE ALERT] 核心防火墙拦截 // 检测到异常自毁协议！', 'term-err', false);
    this._appendLine('⏳ 正在锁定根分区并执行反向追踪倒计时: 2.0s ...', 'term-err', false);

    const t1 = setTimeout(() => {
      cyberAudio.playKeystroke();
      this._appendLine('⏳ 防火墙隔离屏障注入中: 1.0s ... [ROOT PRIVILEGE REVOKED]', 'term-warn', false);
    }, 1000);

    const t2 = setTimeout(() => {
      termCard?.classList.remove('self-destruct-alert');
      cyberAudio.playConfirmTick();
      this._appendLine(`✔ ${this.cfg.selfDestructJoke}`, 'term-ok', true);
    }, 2000);

    this.selfDestructTimers.push(t1, t2);
  }

  async _handleInsertCoinEasterEgg() {
    cyberAudio.playCriticalSuccess();
    this._appendLine('🪙 [NEON ARCADE] COIN INSERTED // 正在随机扫描可用街机卡带…', 'term-crit', false);
    try {
      const data = await api('/api/arcade/games');
      const published = (data.games || []).filter((g) => !g.status || g.status === 'published');
      if (!published.length) {
        this._appendLine('⚠ 机台大厅当前暂无已发布游戏，已跳转至游戏厅大厅。', 'term-warn');
        this.onNavigate?.('arcade');
        return;
      }
      const picked = published[Math.floor(Math.random() * published.length)];
      this._appendLine(`▶ READY PLAYER ONE // 正在接入机台：《${picked.title}》 (${picked.slug})`, 'term-ok', false);
      document.body.classList.add('route-glitch-jump');
      setTimeout(() => {
        document.body.classList.remove('route-glitch-jump');
        if (this.onLaunchGame) this.onLaunchGame(picked.slug);
        else this.onNavigate?.('arcade');
      }, 320);
    } catch {
      this._appendLine('⚠ 扫描机台信号失败，正在跃迁至游戏厅大厅…', 'term-warn');
      this.onNavigate?.('arcade');
    }
  }

  _clearSelfDestructTimers() {
    for (const id of this.selfDestructTimers) clearTimeout(id);
    this.selfDestructTimers = [];
  }

  destroy() {
    this._clearSelfDestructTimers();
    this.toggleMatrix(false);
    window.removeEventListener('keydown', this._onEscMatrix);
    window.removeEventListener('resize', this._onResizeMatrix);
  }
}
