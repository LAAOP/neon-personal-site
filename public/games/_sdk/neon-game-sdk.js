/**
 * NeonGame SDK v2 (classic script, zero deps, backward-compatible with v1)
 * <script src="/games/_sdk/neon-game-sdk.js"></script>
 * v1: NeonGame.ready / on / submitScore / gameOver / save / load / achievement / haptic / log / captureCover
 * v2: NeonGame.room.{info,isMultiplayer,on,broadcast,sendTo,sendToHost,saveSnapshot,finishMatch}
 */
(function (w) {
  'use strict';
  var T = { primary: '#00F3FF', accent: '#FF00FF', highlight: '#FCEE0A', danger: '#FF003C', success: '#00FF9D', private: '#B26BFF', bg0: '#05050A', bg1: '#0b101e', fg1: '#E2F1F8', fg2: '#9fb8cc', fontDisplay: '"Orbitron",monospace', fontMono: '"JetBrains Mono",monospace' };
  var K = { ArrowUp: 'ArrowUp', ArrowDown: 'ArrowDown', ArrowLeft: 'ArrowLeft', ArrowRight: 'ArrowRight', Space: ' ', ' ': ' ', A: ' ', KeyX: 'x', x: 'x', B: 'x', Escape: 'Escape', Enter: 'Enter' };
  var KC = { ' ': 'Space', x: 'KeyX' };
  var solo = w.parent === w, mem = {}, pend = {}, seq = 0;
  var evs = { settings: [], pause: [], resume: [], restart: [] };
  var revs = { state: [], start: [], event: [], rematch: [], closed: [] };
  var D = { available: false, date: '', seed: '', submit: function (sc, o) { return (!D.available || !D.date || solo) ? Promise.resolve({ ok: false, available: false }) : w.NeonGame.submitScore(sc, Object.assign({}, o || {}, { mode: 'daily:' + D.date })); } };
  var mq = function (q) { return !!(w.matchMedia && w.matchMedia(q).matches); };
  var S = { muted: false, volume: 0.7, reducedMotion: mq('(prefers-reduced-motion: reduce)'), lowFx: false, theme: Object.assign({}, T), locale: 'zh-CN', touch: mq('(pointer: coarse)') || navigator.maxTouchPoints > 0, player: { nickname: '本地玩家', isGuest: true, loggedIn: false } };

  function css(t) { var r = document.documentElement; if (r && t) for (var k in T) if (t[k]) r.style.setProperty('--ng-' + k.replace(/[A-Z]/g, function (c) { return '-' + c.toLowerCase(); }), '' + t[k]); }
  function emit(map, n, a) { (map[n] || []).slice().forEach(function (f) { try { f(a); } catch (e) { err(e); } }); }
  function post(t, p, id) { if (!solo) try { w.parent.postMessage(id ? { __neon: 1, id: id, type: t, payload: p } : { __neon: 1, type: t, payload: p }, '*'); } catch (_) {} }
  function req(t, p, ms) {
    var id = 'n' + (++seq) + Date.now().toString(36);
    return new Promise(function (res, rej) {
      pend[id] = { res: res, rej: rej, tm: setTimeout(function () { delete pend[id]; rej(new Error('timeout:' + t)); }, ms || 8000) };
      post(t, p, id);
    });
  }
  var EXT_ERR_RE = /chrome-extension:\/\/|moz-extension:\/\/|safari-(?:web-)?extension:\/\/|Failed to connect to MetaMask|MetaMask|inpage\.js|contentscript\.js|okxwallet|tronLink|phantom/i;
  function isExtErr(msg, file, stack) { return EXT_ERR_RE.test('' + (msg || '') + ' ' + (file || '') + ' ' + (stack || '')); }
  function err(e) { var msg = e && e.message ? '' + e.message : '' + (e || 'Error'), st = e && e.stack ? ('' + e.stack).slice(0, 500) : ''; if (isExtErr(msg, '', st)) return; var p = { message: msg, stack: st }; solo ? console.error('[NeonGame]', p.message) : post('error', p); }
  function captureCover() {
    var cs = document.querySelectorAll('canvas'), b = null, mx = 0;
    for (var i = 0; i < cs.length; i++) { var c = cs[i], rc = c.getBoundingClientRect(), a = Math.max(c.width * c.height, rc.width * rc.height); if (a > mx && c.width > 0 && c.height > 0) { mx = a; b = c; } }
    try { return b ? b.toDataURL('image/webp', 0.85) : null; } catch (_) { return null; }
  }
  function sync(d) {
    if (!d || typeof d !== 'object') return;
    ['muted', 'reducedMotion', 'lowFx', 'touch'].forEach(function (k) { if (typeof d[k] === 'boolean') S[k] = d[k]; });
    if (typeof d.volume === 'number') S.volume = d.volume;
    if (typeof d.locale === 'string') S.locale = d.locale;
    if (d.theme) { Object.assign(S.theme, d.theme); css(S.theme); }
    if (d.player) S.player = { nickname: '' + (d.player.nickname || '访客'), isGuest: !!d.player.isGuest, loggedIn: !!d.player.loggedIn };
    if (d.daily && typeof d.daily === 'object') { D.available = !solo && !!d.daily.available && !!d.daily.date && !!d.daily.seed; D.date = D.available ? '' + d.daily.date : ''; D.seed = D.available ? '' + d.daily.seed : ''; }
    emit(evs, 'settings', S);
  }
  function applyRoomInfo(p) {
    if (p && typeof p === 'object' && p.roomCode) {
      R.info = p;
      R.isMultiplayer = true;
    } else {
      R.info = null;
      R.isMultiplayer = false;
    }
  }

  /** @namespace NeonGame.room */
  var R = {
    info: null,
    isMultiplayer: false,
    on: function (e, cb) {
      if (!revs[e] || typeof cb !== 'function') return function () {};
      revs[e].push(cb);
      return function () { var i = revs[e].indexOf(cb); if (i >= 0) revs[e].splice(i, 1); };
    },
    broadcast: function (type, data) {
      var p = { type: '' + (type || ''), data: data === undefined ? null : data };
      if (solo || !R.isMultiplayer) { console.info('[NeonGame.room] broadcast (solo)', p); return Promise.resolve({ seq: 0 }); }
      return req('room:broadcast', p, 8000);
    },
    sendTo: function (seat, type, data) {
      var p = { targetSeat: +seat, type: '' + (type || ''), data: data === undefined ? null : data };
      if (solo || !R.isMultiplayer) { console.info('[NeonGame.room] sendTo (solo)', p); return Promise.resolve({ seq: 0 }); }
      return req('room:sendTo', p, 8000);
    },
    sendToHost: function (type, data) {
      var hs = R.info && typeof R.info.hostSeat === 'number' && R.info.hostSeat >= 0 ? R.info.hostSeat : 0;
      return R.sendTo(hs, type, data);
    },
    saveSnapshot: function (snap) {
      snap = snap || {};
      var p = { publicState: snap.publicState === undefined ? null : snap.publicState, privateStates: snap.privateStates === undefined ? {} : snap.privateStates };
      if (snap.hostState !== undefined) p.hostState = snap.hostState;
      if (solo || !R.isMultiplayer) { console.info('[NeonGame.room] saveSnapshot (solo)', p); return Promise.resolve({ version: 0 }); }
      return req('room:saveSnapshot', p, 8000);
    },
    finishMatch: function (res) {
      res = res || {};
      var p = { winnerSeats: Array.isArray(res.winnerSeats) ? res.winnerSeats : [], scores: res.scores === undefined ? null : res.scores, summary: '' + (res.summary || '') };
      if (solo || !R.isMultiplayer) { console.info('[NeonGame.room] finishMatch (solo)', p); return Promise.resolve(); }
      return req('room:finishMatch', p, 8000).then(function () {});
    }
  };

  w.addEventListener('message', function (ev) {
    if (ev.source !== w.parent) return;
    var m = ev.data; if (!m || m.__neon !== 1 || typeof m.type !== 'string') return;
    if (m.id && pend[m.id] && m.type.slice(-6) === ':reply') {
      var p = pend[m.id]; delete pend[m.id]; clearTimeout(p.tm);
      var b = m.payload || {}; b.ok ? p.res(b.data) : p.rej(new Error(b.error || 'failed'));
      return;
    }
    if (m.type === 'settings') sync(m.payload);
    else if (m.type === 'pause' || m.type === 'resume') emit(evs, m.type);
    else if (m.type === 'restart') { var h = evs.restart.length > 0; if (h) emit(evs, 'restart'); if (m.id) post('restart:reply', { ok: true, data: { handled: h } }, m.id); }
    else if (m.type === 'vkey' && m.payload && K[m.payload.key]) { var ky = K[m.payload.key]; try { w.dispatchEvent(new KeyboardEvent(m.payload.down ? 'keydown' : 'keyup', { key: ky, code: KC[ky] || ky, bubbles: true, cancelable: true })); } catch (_) {} }
    else if (m.type === 'captureCover' && m.id) { var u = captureCover(); post('captureCover:reply', u ? { ok: true, data: { dataUrl: u } } : { ok: false, error: 'no canvas' }, m.id); }
    else if (m.type === 'room:state') { var wasSolo = !R.isMultiplayer; applyRoomInfo(m.payload); if (wasSolo && R.isMultiplayer) emit(evs, 'resume'); emit(revs, 'state', R.info); }
    else if (m.type === 'room:start') { if (m.payload && m.payload.roomCode) applyRoomInfo(m.payload); emit(evs, 'resume'); emit(revs, 'start', R.info || m.payload); }
    else if (m.type === 'room:event') { emit(revs, 'event', m.payload); }
    else if (m.type === 'room:rematch') { if (m.payload && m.payload.roomCode) applyRoomInfo(m.payload); emit(evs, 'resume'); emit(revs, 'rematch', R.info || m.payload); }
    else if (m.type === 'room:closed') { R.info = null; R.isMultiplayer = false; emit(revs, 'closed', m.payload || { reason: 'closed' }); }
  });

  document.addEventListener('visibilitychange', function () {
    if (document.hidden) { if (!R.isMultiplayer) emit(evs, 'pause'); }
    else if (R.isMultiplayer) { emit(evs, 'resume'); }
  });
  w.addEventListener('error', function (e) {
    if (isExtErr(e && e.message, e && e.filename, e && e.error && e.error.stack)) return;
    post('error', { message: '' + (e.message || 'Error'), filename: '' + (e.filename || ''), lineno: +e.lineno || 0, colno: +e.colno || 0 });
  });
  w.addEventListener('unhandledrejection', function (e) { err(e && e.reason); });
  css(S.theme);

  /** @namespace NeonGame */
  w.NeonGame = {
    version: 2, settings: S, isStandalone: solo, captureCover: captureCover, room: R, daily: D,
    ready: function (m) { css(S.theme); solo ? console.info('[NeonGame] ready', m || {}) : post('ready', m || {}); },
    on: function (e, cb) { if (!evs[e] || typeof cb !== 'function') return function () {}; evs[e].push(cb); return function () { var i = evs[e].indexOf(cb); if (i >= 0) evs[e].splice(i, 1); }; },
    submitScore: function (sc, o) { var p = { score: +sc, mode: (o && o.mode) || 'default', durationMs: +(o && o.durationMs) || 0 }; return solo ? (console.info('[NeonGame] score', p), Promise.resolve({ rank: 1, best: p.score, isNewBest: true })) : req('submitScore', p, 10000); },
    gameOver: function (i) { solo ? console.info('[NeonGame] gameOver', i || {}) : post('gameOver', i || {}); },
    save: function (sl, d) { var k = ('' + (sl || 'default')).trim(), s; try { s = JSON.stringify(d === undefined ? null : d); } catch (_) { return Promise.reject(new Error('not JSON')); } if (s.length > 65536) return Promise.reject(new Error('>64KB')); return solo ? (mem[k] = s, Promise.resolve()) : req('save', { slot: k, data: JSON.parse(s) }, 8000).then(function () {}); },
    load: function (sl) { var k = ('' + (sl || 'default')).trim(); return solo ? Promise.resolve(k in mem ? JSON.parse(mem[k]) : null) : req('load', { slot: k }, 8000); },
    achievement: function (id, m) { m = m || {}; var p = { id: '' + (id || ''), title: '' + (m.title || id || '成就'), desc: '' + (m.desc || '') }; solo ? console.info('[NeonGame] achievement', p) : post('achievement', p); },
    haptic: function (ms) { var d = Math.min(Math.max(+ms || 30, 5), 500); solo ? (navigator.vibrate && navigator.vibrate(d)) : post('haptic', { ms: d }); },
    log: function () { var a = [].slice.call(arguments).map(function (x) { try { return typeof x === 'object' && x ? JSON.stringify(x).slice(0, 400) : x; } catch (_) { return '' + x; } }); solo ? console.log.apply(console, ['[NeonGame]'].concat(a)) : post('log', { args: a }); }
  };
})(window);
