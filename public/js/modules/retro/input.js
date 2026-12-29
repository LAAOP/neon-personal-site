/* ==========================================================================
   NEON RETRO POD // 输入采集器（键盘 + 连发 Turbo + Gamepad 手柄 + 触屏手柄）
   ========================================================================== */

import {
  BTN_A,
  BTN_B,
  BTN_SELECT,
  BTN_START,
  BTN_UP,
  BTN_DOWN,
  BTN_LEFT,
  BTN_RIGHT,
  TURBO_A,
  TURBO_B,
  NES_ACTION_LIST,
  LOCAL_P2_KEYMAP,
  rst,
} from './state.js';

const ACTION_META_MAP = Object.fromEntries(NES_ACTION_LIST.map((a) => [a.id, a]));

export class RetroInputController {
  constructor(options = {}) {
    this.onLocalInput = options.onLocalInput || (() => {});
    this.onLocalP2Input = options.onLocalP2Input || (() => {});
    this.onGamepadStatus = options.onGamepadStatus || (() => {});
    this.onKeyRebindCapture = options.onKeyRebindCapture || null;

    this.heldKeys = new Set();
    this.vpadPointers = new Map();
    this.vpadActions = new Set();
    this.gamepadTimer = null;
    this.lastGpName = '';

    this.lastLocal = { btn: 0, turbo: 0 };
    this.lastLocalP2 = { btn: 0, turbo: 0 };
    this.gpMask = { btn: 0, turbo: 0 };

    this._onKeyDown = (e) => this._handleKey(e, true);
    this._onKeyUp = (e) => this._handleKey(e, false);
    this._onBlur = () => this.releaseAll();

    window.addEventListener('keydown', this._onKeyDown, { passive: false });
    window.addEventListener('keyup', this._onKeyUp, { passive: false });
    window.addEventListener('blur', this._onBlur);

    this.gamepadTimer = setInterval(() => this._pollGamepad(), 16);
  }

  _isTypingInInput(target) {
    if (!target) return false;
    const tag = String(target.tagName || '').toUpperCase();
    return tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT' || target.isContentEditable;
  }

  _isMappedCode(code) {
    for (const codes of Object.values(rst.keymap)) {
      if (codes.includes(code)) return true;
    }
    if (rst.mode === 'solo' && rst.localCoop) {
      for (const codes of Object.values(LOCAL_P2_KEYMAP)) {
        if (codes.includes(code)) return true;
      }
    }
    return false;
  }

  _handleKey(e, isDown) {
    if (!rst.open) return;

    // 改键捕获模式
    if (rst.rebindingAction && isDown) {
      e.preventDefault();
      e.stopPropagation();
      if (this.onKeyRebindCapture) {
        this.onKeyRebindCapture(e.code);
      }
      return;
    }

    if (this._isTypingInInput(e.target)) return;
    if (!this._isMappedCode(e.code)) return;

    e.preventDefault();
    if (isDown) {
      if (e.repeat) return;
      this.heldKeys.add(e.code);
    } else {
      this.heldKeys.delete(e.code);
    }
    this._recompute();
  }

  bindVirtualPad(vpadEl) {
    if (!vpadEl) return;
    this._vpadEl = vpadEl;

    this._onVpadDown = (e) => {
      const btn = e.target.closest('[data-retro-action]');
      if (!btn) return;
      e.preventDefault();
      const action = btn.dataset.retroAction;
      try {
        btn.setPointerCapture(e.pointerId);
      } catch {
        // ignore
      }
      this.vpadPointers.set(e.pointerId, { action, btn });
      btn.classList.add('is-pressed');
      this._syncVpadActions();
    };

    this._onVpadUp = (e) => {
      const entry = this.vpadPointers.get(e.pointerId);
      if (!entry) return;
      this.vpadPointers.delete(e.pointerId);
      entry.btn?.classList.remove('is-pressed');
      this._syncVpadActions();
    };

    vpadEl.addEventListener('pointerdown', this._onVpadDown);
    vpadEl.addEventListener('pointerup', this._onVpadUp);
    vpadEl.addEventListener('pointercancel', this._onVpadUp);
    vpadEl.addEventListener('lostpointercapture', this._onVpadUp);
  }

  _syncVpadActions() {
    this.vpadActions.clear();
    for (const entry of this.vpadPointers.values()) {
      this.vpadActions.add(entry.action);
    }
    this._recompute();
  }

  _pollGamepad() {
    if (!rst.open || typeof navigator.getGamepads !== 'function') return;
    let pads;
    try {
      pads = navigator.getGamepads();
    } catch {
      return;
    }
    let activePad = null;
    for (const p of pads || []) {
      if (p && p.connected) {
        activePad = p;
        break;
      }
    }

    const gpName = activePad ? String(activePad.id || '物理手柄').slice(0, 36) : '';
    if (gpName !== this.lastGpName) {
      this.lastGpName = gpName;
      this.onGamepadStatus(gpName);
    }

    let btn = 0;
    let turbo = 0;
    if (activePad) {
      const b = activePad.buttons || [];
      const axX = Number(activePad.axes?.[0] || 0);
      const axY = Number(activePad.axes?.[1] || 0);
      const pressed = (idx) => Boolean(b[idx]?.pressed);

      if (pressed(0)) btn |= BTN_A; // Xbox A / PS Cross
      if (pressed(2) || pressed(1)) btn |= BTN_B; // X or B
      if (pressed(3)) turbo |= TURBO_A; // Y -> Turbo A
      if (pressed(4) || pressed(5)) turbo |= TURBO_B; // LB/RB -> Turbo B
      if (pressed(8)) btn |= BTN_SELECT;
      if (pressed(9)) btn |= BTN_START;
      if (pressed(12) || axY < -0.45) btn |= BTN_UP;
      if (pressed(13) || axY > 0.45) btn |= BTN_DOWN;
      if (pressed(14) || axX < -0.45) btn |= BTN_LEFT;
      if (pressed(15) || axX > 0.45) btn |= BTN_RIGHT;
    }

    if (btn !== this.gpMask.btn || turbo !== this.gpMask.turbo) {
      this.gpMask.btn = btn;
      this.gpMask.turbo = turbo;
      this._recompute();
    }
  }

  _recompute() {
    let btn = this.gpMask.btn;
    let turbo = this.gpMask.turbo;

    const isLocalCoop = rst.mode === 'solo' && rst.localCoop;

    for (const action of NES_ACTION_LIST) {
      const codes = rst.keymap[action.id] || [];
      let active = this.vpadActions.has(action.id);
      if (!active) {
        for (const c of codes) {
          // 本地双人同屏模式下，把方向键让给 P2 副键盘控制，P1 专走 WASD + J/K/U/I
          if (isLocalCoop && c.startsWith('Arrow')) continue;
          if (this.heldKeys.has(c)) {
            active = true;
            break;
          }
        }
      }
      if (active) {
        if (action.turbo) turbo |= action.bit;
        else btn |= action.bit;
      }
    }

    // 互斥保护：同时按左右或上下时不传冲突方向
    if ((btn & BTN_LEFT) && (btn & BTN_RIGHT)) btn &= ~(BTN_LEFT | BTN_RIGHT);
    if ((btn & BTN_UP) && (btn & BTN_DOWN)) btn &= ~(BTN_UP | BTN_DOWN);

    if (btn !== this.lastLocal.btn || turbo !== this.lastLocal.turbo) {
      this.lastLocal.btn = btn;
      this.lastLocal.turbo = turbo;
      this.onLocalInput(btn, turbo);
    }

    // 本地同屏双人模式的 2P 键盘计算
    if (isLocalCoop) {
      let p2Btn = 0;
      let p2Turbo = 0;
      for (const [id, codes] of Object.entries(LOCAL_P2_KEYMAP)) {
        const meta = ACTION_META_MAP[id];
        if (!meta) continue;
        if (codes.some((c) => this.heldKeys.has(c))) {
          if (meta.turbo) p2Turbo |= meta.bit;
          else p2Btn |= meta.bit;
        }
      }
      if ((p2Btn & BTN_LEFT) && (p2Btn & BTN_RIGHT)) p2Btn &= ~(BTN_LEFT | BTN_RIGHT);
      if ((p2Btn & BTN_UP) && (p2Btn & BTN_DOWN)) p2Btn &= ~(BTN_UP | BTN_DOWN);

      if (p2Btn !== this.lastLocalP2.btn || p2Turbo !== this.lastLocalP2.turbo) {
        this.lastLocalP2.btn = p2Btn;
        this.lastLocalP2.turbo = p2Turbo;
        this.onLocalP2Input(p2Btn, p2Turbo);
      }
    } else if (this.lastLocalP2.btn !== 0 || this.lastLocalP2.turbo !== 0) {
      this.lastLocalP2.btn = 0;
      this.lastLocalP2.turbo = 0;
      this.onLocalP2Input(0, 0);
    }
  }

  getCurrentLocalMask() {
    return { btn: this.lastLocal.btn, turbo: this.lastLocal.turbo };
  }

  releaseAll() {
    this.heldKeys.clear();
    for (const entry of this.vpadPointers.values()) {
      entry.btn?.classList.remove('is-pressed');
    }
    this.vpadPointers.clear();
    this.vpadActions.clear();
    this.gpMask = { btn: 0, turbo: 0 };
    if (this.lastLocal.btn !== 0 || this.lastLocal.turbo !== 0) {
      this.lastLocal = { btn: 0, turbo: 0 };
      this.onLocalInput(0, 0);
    }
    if (this.lastLocalP2.btn !== 0 || this.lastLocalP2.turbo !== 0) {
      this.lastLocalP2 = { btn: 0, turbo: 0 };
      this.onLocalP2Input(0, 0);
    }
  }

  destroy() {
    this.releaseAll();
    window.removeEventListener('keydown', this._onKeyDown);
    window.removeEventListener('keyup', this._onKeyUp);
    window.removeEventListener('blur', this._onBlur);
    if (this.gamepadTimer) {
      clearInterval(this.gamepadTimer);
      this.gamepadTimer = null;
    }
    if (this._vpadEl) {
      this._vpadEl.removeEventListener('pointerdown', this._onVpadDown);
      this._vpadEl.removeEventListener('pointerup', this._onVpadUp);
      this._vpadEl.removeEventListener('pointercancel', this._onVpadUp);
      this._vpadEl.removeEventListener('lostpointercapture', this._onVpadUp);
      this._vpadEl = null;
    }
  }
}
