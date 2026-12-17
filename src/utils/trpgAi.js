import { checkAndConsumeLlmQuota } from './security.js';
import { callLlmChat, generateImageIfConfigured, getLlmConfig } from './llm.js';

/**
 * TRPG 多 AI 防共振与调度引擎（服务端强制五层防线）
 * 1. 硬隔离铁律：仅允许 actor_kind='human' && msg_type!=='ooc' && !is_secret 进入自动调度；AI 产出绝不回流触发
 * 2. 房间级串行锁、队列上限(2)、可取消 AbortController、2000ms 自动接话防抖、120s 焦点 NPC、try/finally 必发 ai_status
 * 3. 单回合发言预算与中央裁判：@KP / @NPC 立即响应；人类互聊静默；得分最高且>=30 唯一 1 名 NPC；同 turn_id 硬限 <= 1 条自动 NPC
 * 4. 受控接力上限 MAX_CHAIN_DEPTH = 2：仅人类触发的 AI KP (depth=1) 显式输出 cue_npc_id 时可追加 1 条 NPC (depth=2)，NPC 绝不输出 cue
 * 5. 速率与配额保护：每房间每分钟最多 10 次 AI 触发（滑动窗口）+ checkAndConsumeLlmQuota(user, 60, 'trpg')
 */

export const MAX_CHAIN_DEPTH = 2;
export const MAX_ROOM_QUEUE_SIZE = 2;
export const DEFAULT_AUTO_DEBOUNCE_MS = 2000;
export const FOCUS_NPC_TTL_MS = 120 * 1000;
export const ROOM_RATE_LIMIT_MAX = 10;
export const ROOM_RATE_LIMIT_WINDOW_MS = 60 * 1000;
export const TRPG_DAILY_LLM_QUOTA = 60;

const VALID_SCENE_URL_PREFIXES = ['/uploads/', '/images/', '/media/works/'];

export function isAllowedStationImageUrl(url) {
  const s = String(url || '').trim();
  if (!s) return true;
  if (s.includes('..') || /[\x00-\x1f\s]/.test(s)) return false;
  return VALID_SCENE_URL_PREFIXES.some((prefix) => s.startsWith(prefix));
}

function escapeRegExp(str) {
  return String(str || '').replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function splitKeywords(raw) {
  return String(raw || '')
    .split(/[,，、;；\s]+/)
    .map((s) => s.trim())
    .filter((s) => s.length >= 1);
}

/**
 * 解析人类消息中的显式 @KP 或 @NPC 点名
 * 返回：{ type: 'kp' } | { type: 'npc', npc } | null
 */
export function parseExplicitMention(content, enabledNpcs = []) {
  const text = String(content || '');
  if (!text.includes('@') && !text.includes('＠')) return null;
  const normalized = text.replaceAll('＠', '@');

  if (/(?:^|[\s(（【\[])@(?:kp|主持人)(?=$|[\s,，.。!！?？:：)）】\]])/i.test(normalized)) {
    return { type: 'kp' };
  }

  // 收集所有匹配到的启用 NPC，按正文最早出现位置优先（同位置按更长名称优先）
  const activeNpcs = [...(enabledNpcs || [])].filter(
    (n) => n && Number(n.enabled) !== 0 && n.trigger_mode !== 'off' && n.name
  );

  let bestMatch = null;
  for (const npc of activeNpcs) {
    const tokens = [String(npc.name).trim(), ...splitKeywords(npc.keywords)].filter(Boolean);
    for (const tok of tokens) {
      const re = new RegExp(`@${escapeRegExp(tok)}(?=$|[\\s,，.。!！?？:：)）】\\]])`, 'i');
      const m = re.exec(normalized);
      if (!m) continue;
      if (
        !bestMatch ||
        m.index < bestMatch.index ||
        (m.index === bestMatch.index && tok.length > bestMatch.len)
      ) {
        bestMatch = { index: m.index, len: tok.length, npc };
      }
    }
  }

  return bestMatch ? { type: 'npc', npc: bestMatch.npc } : null;
}

/**
 * 中央裁判：在防抖结束后，从启用 NPC 中选出唯一 1 名自动接话者，或返回 null 保持沉默
 */
export function pickNpcForHumanMessage(db, room, humanLog, options = {}) {
  if (!room || !humanLog) return null;
  if (Number(room.ai_auto_paused) === 1) return null;

  const now = typeof options.now === 'number' ? options.now : Date.now();
  const text = String(humanLog.content || '').trim();
  if (!text) return null;

  const npcs =
    options.npcs ??
    db
      .prepare('SELECT * FROM trpg_npcs WHERE room_id = ? AND enabled = 1 ORDER BY id ASC')
      .all(room.id);

  const activeNpcs = (npcs || []).filter(
    (n) => Number(n.enabled) !== 0 && n.trigger_mode !== 'off'
  );
  if (!activeNpcs.length) return null;

  const textLower = text.toLowerCase();
  const npcHitsMap = new Map();
  let anyNpcHit = false;

  for (const npc of activeNpcs) {
    const names = [String(npc.name || '').trim(), ...splitKeywords(npc.keywords)].filter(Boolean);
    const hit = names.some((token) => textLower.includes(token.toLowerCase()));
    npcHitsMap.set(npc.id, hit);
    if (hit) anyNpcHit = true;
  }

  // 若人类消息中直接提到在场其他人类角色名且未提及任何 NPC 名/关键词 -> 判定人类互聊，保持沉默
  const humanChars =
    options.characters ??
    db
      .prepare('SELECT user_id, char_name FROM trpg_characters WHERE room_id = ?')
      .all(room.id);

  if (!anyNpcHit && Array.isArray(humanChars) && humanChars.length > 0) {
    const speakerUid = Number(humanLog.user_id || 0);
    const mentionedOtherHuman = humanChars.some((ch) => {
      if (speakerUid > 0 && Number(ch.user_id) === speakerUid) return false;
      const cname = String(ch.char_name || '').trim();
      if (cname.length < 1) return false;
      return textLower.includes(cname.toLowerCase());
    });
    if (mentionedOtherHuman) {
      return null;
    }
  }

  const focusNpcId =
    options.focusNpc && now - options.focusNpc.updatedAt <= FOCUS_NPC_TTL_MS
      ? Number(options.focusNpc.npcId)
      : null;

  let bestNpc = null;
  let bestScore = -1;

  for (const npc of activeNpcs) {
    const hit = npcHitsMap.get(npc.id) === true;
    const mode = String(npc.trigger_mode || 'mention');
    if (mode === 'mention' && !hit) {
      continue;
    }

    const lastSpokeAt = Number(npc.last_spoke_at || 0);
    const cooldownMs = Math.max(0, Number(npc.cooldown_sec ?? 15)) * 1000;
    const cooldownReady = now - lastSpokeAt >= cooldownMs;

    let score = 0;
    if (hit) {
      score += 100;
    }
    if (mode === 'auto' && cooldownReady) {
      score += 30;
      if (focusNpcId && Number(npc.id) === focusNpcId) {
        score += 25;
      }
    }

    // 仅在满足命中或 auto 且过冷却时才计入沉寂时长加权，避免冷却中 NPC 误达阈值
    if (score >= 30) {
      const elapsedSec = Math.max(0, (now - lastSpokeAt) / 1000);
      const silenceBonus = Math.min(10, Math.floor(elapsedSec / 30));
      score += silenceBonus;
    }

    if (score > bestScore) {
      bestScore = score;
      bestNpc = npc;
    }
  }

  if (!bestNpc || bestScore < 30) {
    return null;
  }
  return { npc: bestNpc, score: bestScore };
}

/**
 * 创建可独立实例化（便于生产单例与单元测试隔离）的多 AI 防共振调度器
 */
export function createTrpgAiScheduler(config = {}) {
  const debounceMs =
    typeof config.debounceMs === 'number' ? config.debounceMs : DEFAULT_AUTO_DEBOUNCE_MS;
  const rateLimitMax =
    typeof config.rateLimitMax === 'number' ? config.rateLimitMax : ROOM_RATE_LIMIT_MAX;
  const rateLimitWindowMs =
    typeof config.rateLimitWindowMs === 'number'
      ? config.rateLimitWindowMs
      : ROOM_RATE_LIMIT_WINDOW_MS;
  const nowFn = typeof config.nowFn === 'function' ? config.nowFn : () => Date.now();
  const quotaChecker =
    typeof config.quotaChecker === 'function'
      ? config.quotaChecker
      : (user) => checkAndConsumeLlmQuota(user, TRPG_DAILY_LLM_QUOTA, 'trpg');

  // 内存调度状态（按 roomId 隔离）
  const roomQueues = new Map(); // roomId -> Task[] (最多 2 个待执行任务)
  const roomRunning = new Set(); // roomId 串行锁
  const roomActiveStatus = new Map(); // roomId -> { busy, actorName, actorKind, npcId }
  const roomActiveAbort = new Map(); // roomId -> AbortController
  const roomDebounceTimers = new Map(); // roomId -> { timer, logs: [], user, db, handlers }
  const roomFocusNpc = new Map(); // roomId -> { npcId, updatedAt }
  const roomRateTimestamps = new Map(); // roomId -> number[]
  const roomTurnAutoNpcCount = new Map(); // `${roomId}:${turnId}` -> number

  function recordFocusNpc(roomId, npcId) {
    if (!roomId || !npcId) return;
    roomFocusNpc.set(Number(roomId), { npcId: Number(npcId), updatedAt: nowFn() });
  }

  function getFocusNpc(roomId) {
    const rec = roomFocusNpc.get(Number(roomId));
    if (!rec) return null;
    if (nowFn() - rec.updatedAt > FOCUS_NPC_TTL_MS) {
      roomFocusNpc.delete(Number(roomId));
      return null;
    }
    return rec;
  }

  function checkRoomRateLimit(roomId) {
    const rid = Number(roomId);
    const now = nowFn();
    const list = (roomRateTimestamps.get(rid) || []).filter((t) => now - t < rateLimitWindowMs);
    if (list.length >= rateLimitMax) {
      roomRateTimestamps.set(rid, list);
      const oldest = list[0];
      const waitSec = Math.max(1, Math.ceil((rateLimitWindowMs - (now - oldest)) / 1000));
      return { allowed: false, waitSec, error: `AI 冷却中，请约 ${waitSec} 秒后再试` };
    }
    list.push(now);
    roomRateTimestamps.set(rid, list);
    return { allowed: true, remaining: rateLimitMax - list.length };
  }

  function clearDebounceForRoom(roomId) {
    const rid = Number(roomId);
    const rec = roomDebounceTimers.get(rid);
    if (rec?.timer) {
      clearTimeout(rec.timer);
    }
    roomDebounceTimers.delete(rid);
  }

  function consumeTurnAutoNpcBudget(db, roomId, turnId) {
    const key = `${roomId}:${turnId}`;
    const memCount = roomTurnAutoNpcCount.get(key) || 0;
    if (memCount >= 1) return false;

    if (db && turnId) {
      try {
        const row = db
          .prepare(
            "SELECT COUNT(*) AS c FROM trpg_logs WHERE room_id = ? AND turn_id = ? AND actor_kind = 'ai_npc'"
          )
          .get(roomId, String(turnId));
        if (Number(row?.c || 0) >= 1) {
          roomTurnAutoNpcCount.set(key, 1);
          return false;
        }
      } catch {
        // 单元测试无真实 SQLite 时依赖内存计数
      }
    }

    roomTurnAutoNpcCount.set(key, memCount + 1);
    if (roomTurnAutoNpcCount.size > 2000) {
      const firstKey = roomTurnAutoNpcCount.keys().next().value;
      roomTurnAutoNpcCount.delete(firstKey);
    }
    return true;
  }

  function enqueueTask(roomId, task) {
    const rid = Number(roomId);
    if (!roomQueues.has(rid)) roomQueues.set(rid, []);
    const q = roomQueues.get(rid);

    if (q.length >= MAX_ROOM_QUEUE_SIZE) {
      // 超出上限 2 时丢弃最旧的自动任务，但尽量保留手动召唤 KP
      const autoIdx = q.findIndex((t) => !t.isManual);
      if (autoIdx >= 0) {
        q.splice(autoIdx, 1);
      } else if (task.isManual) {
        q.shift();
      } else {
        return { queued: false, reason: 'queue_full' };
      }
    }

    q.push(task);
    drainQueue(rid);
    return { queued: true };
  }

  async function drainQueue(roomId) {
    const rid = Number(roomId);
    if (roomRunning.has(rid)) return;

    const q = roomQueues.get(rid);
    if (!q || !q.length) return;

    roomRunning.add(rid);
    while (q.length > 0) {
      const task = q.shift();
      const ctrl = new AbortController();
      roomActiveAbort.set(rid, ctrl);

      const emitStatus = task.handlers?.onStatus;
      try {
        // 链条深度硬校验
        const depth = Number(task.chainDepth || 1);
        if (depth > MAX_CHAIN_DEPTH) {
          task._resolve?.({ skipped: true, reason: 'max_chain_depth' });
          continue;
        }

        // 房间级滑动窗口限流
        const rate = checkRoomRateLimit(rid);
        if (!rate.allowed) {
          task.handlers?.onRateLimited?.(rate);
          task._reject?.(Object.assign(new Error(rate.error || 'AI 冷却中，请稍候'), { statusCode: 429 }));
          continue;
        }

        // 每日配额检查（超限不崩溃，标记 fallbackOnly 由调用方走本地推演模板）
        const quota = quotaChecker(task.user);
        const fallbackOnly = !quota.allowed;

        const busyPayload = {
          busy: true,
          actorName: task.actorName || (task.kind === 'kp' ? 'AI KP' : 'AI NPC'),
          actorKind: task.kind === 'kp' ? 'ai_kp' : 'ai_npc',
          npcId: task.npc?.id || null,
        };
        roomActiveStatus.set(rid, busyPayload);
        emitStatus?.(busyPayload);

        const result = await task.run({
          signal: ctrl.signal,
          fallbackOnly,
          quota,
          chainDepth: depth,
        });

        task._resolve?.(result);

        // 记录焦点 NPC（便于人类后续自然续聊）
        if (task.kind === 'npc' && task.npc?.id) {
          recordFocusNpc(rid, task.npc.id);
        }

        // 层 4：受控接力上限 MAX_CHAIN_DEPTH = 2
        // 仅当 chainDepth === 1（人类触发的 AI KP）且显式输出 cue_npc_id 时允许追发 1 条 NPC 回复
        if (
          task.kind === 'kp' &&
          depth === 1 &&
          result?.cueNpcId &&
          !ctrl.signal.aborted &&
          typeof task.handlers?.runNpc === 'function'
        ) {
          const targetNpc =
            task.handlers.findNpcById?.(result.cueNpcId) ||
            task.db
              ?.prepare('SELECT * FROM trpg_npcs WHERE id = ? AND room_id = ? AND enabled = 1')
              .get(Number(result.cueNpcId), rid);

          if (targetNpc && targetNpc.trigger_mode !== 'off') {
            const cueDelayMs = Number(result.cueDelayMs || 0);
            const scheduleCue = () => {
              if (ctrl.signal.aborted) return;
              enqueueTask(rid, {
                kind: 'npc',
                isManual: false,
                chainDepth: 2,
                turnId: task.turnId,
                user: task.user,
                db: task.db,
                npc: targetNpc,
                actorName: targetNpc.name,
                handlers: task.handlers,
                run: (execCtx) =>
                  task.handlers.runNpc({
                    roomId: rid,
                    npc: targetNpc,
                    triggerLog: task.triggerLog,
                    mergedText: task.mergedText,
                    cuePrompt: result.cuePrompt || '',
                    turnId: task.turnId,
                    user: task.user,
                    ...execCtx,
                  }),
              });
            };
            if (cueDelayMs > 0) {
              const t = setTimeout(scheduleCue, cueDelayMs);
              t.unref?.();
            } else {
              scheduleCue();
            }
          }
        }
      } catch (err) {
        task._reject?.(err);
        if (err?.name !== 'AbortError') {
          task.handlers?.onError?.(err);
        }
      } finally {
        roomActiveAbort.delete(rid);
        roomActiveStatus.delete(rid);
        emitStatus?.({ busy: false, actorName: '', actorKind: '', npcId: null });
      }
    }

    roomRunning.delete(rid);
  }

  /**
   * 停止当前房间正在生成的 AI 任务，并清空等待中的自动任务与防抖定时器
   */
  function abortRoomAi(roomId) {
    const rid = Number(roomId);
    clearDebounceForRoom(rid);
    const q = roomQueues.get(rid);
    if (q) {
      q.length = 0;
    }
    const ctrl = roomActiveAbort.get(rid);
    if (ctrl) {
      ctrl.abort(new Error('用户已手动停止 AI 生成'));
      return true;
    }
    return false;
  }

  /**
   * 显式手动召唤 AI KP（可由前端按钮或接口调用，会取消待执行的自动防抖）
   * 当 awaitResult=true 时返回 Promise，等待本次串行任务完成后交付结果
   */
  function summonKp({
    db,
    roomId,
    user,
    instruction = '',
    isPrivate = false,
    focusIntent = '',
    triggerLog = null,
    handlers = {},
    awaitResult = false,
  }) {
    const rid = Number(roomId);
    clearDebounceForRoom(rid);
    const turnId = String(triggerLog?.id || `manual-${nowFn()}`);

    const buildTask = (_resolve = null, _reject = null) => ({
      kind: 'kp',
      isManual: true,
      chainDepth: 1,
      turnId,
      user,
      db,
      triggerLog,
      mergedText: instruction || triggerLog?.content || '',
      actorName: isPrivate ? 'AI KP (私密)' : 'AI KP',
      handlers,
      _resolve,
      _reject,
      run: (execCtx) =>
        handlers.runKp({
          roomId: rid,
          instruction,
          isPrivate,
          focusIntent,
          triggerLog,
          turnId,
          user,
          ...execCtx,
        }),
    });

    if (awaitResult) {
      return new Promise((resolve, reject) => {
        const res = enqueueTask(rid, buildTask(resolve, reject));
        if (!res.queued) {
          reject(Object.assign(new Error('当前房间 AI 队列已满，请稍候重试'), { statusCode: 429 }));
        }
      });
    }

    return enqueueTask(rid, buildTask());
  }

  /**
   * 唯一允许从人类聊天日志触发的入口（硬隔离铁律）
   * 任何 ai_kp / ai_npc / system 日志绝对禁止调用此函数
   */
  function onHumanLogCreated({ db, roomId, log, user, room = null, npcs = null, characters = null, handlers = {} }) {
    // 第一行硬隔离铁律：非人类、场外 OOC、私密密语一律直接返回
    if (!log || log.actor_kind !== 'human' || log.msg_type === 'ooc' || Number(log.is_secret) === 1 || log.is_secret === true) {
      return { accepted: false, reason: 'hard_isolation_blocked' };
    }

    const rid = Number(roomId);
    const roomRow = room || db?.prepare('SELECT * FROM trpg_rooms WHERE id = ?').get(rid);
    if (!roomRow) {
      return { accepted: false, reason: 'room_not_found' };
    }

    const enabledNpcs =
      npcs ??
      db?.prepare('SELECT * FROM trpg_npcs WHERE room_id = ? AND enabled = 1 ORDER BY id ASC').all(rid) ??
      [];

    const turnId = String(log.id || `human-${nowFn()}`);

    // 1. 检查显式 @KP / @NPC 点名（立即触发，不走 2000ms 防抖）
    const mention = parseExplicitMention(log.content, enabledNpcs);
    if (mention?.type === 'kp') {
      if (Number(roomRow.ai_kp_enabled) === 0) {
        return { accepted: false, reason: 'kp_disabled' };
      }
      clearDebounceForRoom(rid);
      const qRes = enqueueTask(rid, {
        kind: 'kp',
        isManual: true,
        chainDepth: 1,
        turnId,
        user,
        db,
        triggerLog: log,
        mergedText: log.content,
        actorName: 'AI KP',
        handlers,
        run: (execCtx) =>
          handlers.runKp({
            roomId: rid,
            instruction: log.content,
            triggerLog: log,
            turnId,
            user,
            ...execCtx,
          }),
      });
      return { accepted: qRes.queued, mode: 'mention_kp', turnId };
    }

    if (mention?.type === 'npc' && mention.npc) {
      // 显式 @NPC 跳过冷却并立即触发（仍受同 turn_id 预算限制）
      clearDebounceForRoom(rid);
      if (!consumeTurnAutoNpcBudget(db, rid, turnId)) {
        return { accepted: false, reason: 'turn_budget_exhausted' };
      }
      const npc = mention.npc;
      const qRes = enqueueTask(rid, {
        kind: 'npc',
        isManual: false,
        chainDepth: 1,
        turnId,
        user,
        db,
        npc,
        triggerLog: log,
        mergedText: log.content,
        actorName: npc.name,
        handlers,
        run: (execCtx) =>
          handlers.runNpc({
            roomId: rid,
            npc,
            triggerLog: log,
            mergedText: log.content,
            turnId,
            user,
            ...execCtx,
          }),
      });
      return { accepted: qRes.queued, mode: 'mention_npc', npcId: npc.id, turnId };
    }

    // 2. 未显式 @：若房间总开关暂停自动接话，直接沉默
    if (Number(roomRow.ai_auto_paused) === 1) {
      return { accepted: false, reason: 'auto_paused' };
    }

    // 3. 2000ms 防抖合并人类连续短句，防抖结束后走中央裁判 pickNpcForHumanMessage
    const existing = roomDebounceTimers.get(rid);
    const mergedLogs = existing ? [...existing.logs, log] : [log];
    if (existing?.timer) {
      clearTimeout(existing.timer);
    }

    const timer = setTimeout(() => {
      roomDebounceTimers.delete(rid);

      // 重新读取房间最新状态（防止等待期间房主点了暂停或切幕）
      const latestRoom = room || db?.prepare('SELECT * FROM trpg_rooms WHERE id = ?').get(rid);
      if (!latestRoom || Number(latestRoom.ai_auto_paused) === 1) return;

      const latestLog = mergedLogs[mergedLogs.length - 1];
      const mergedText = mergedLogs.map((l) => String(l.content || '').trim()).filter(Boolean).join('\n');
      const syntheticLog = { ...latestLog, content: mergedText };
      const finalTurnId = String(latestLog.id || turnId);

      const latestNpcs =
        npcs ??
        db?.prepare('SELECT * FROM trpg_npcs WHERE room_id = ? AND enabled = 1 ORDER BY id ASC').all(rid) ??
        [];

      const picked = pickNpcForHumanMessage(db, latestRoom, syntheticLog, {
        now: nowFn(),
        npcs: latestNpcs,
        characters,
        focusNpc: getFocusNpc(rid),
      });

      if (!picked?.npc) return;
      if (!consumeTurnAutoNpcBudget(db, rid, finalTurnId)) return;

      enqueueTask(rid, {
        kind: 'npc',
        isManual: false,
        chainDepth: 1,
        turnId: finalTurnId,
        user,
        db,
        npc: picked.npc,
        triggerLog: latestLog,
        mergedText,
        actorName: picked.npc.name,
        handlers,
        run: (execCtx) =>
          handlers.runNpc({
            roomId: rid,
            npc: picked.npc,
            triggerLog: latestLog,
            mergedText,
            turnId: finalTurnId,
            user,
            ...execCtx,
          }),
      });
    }, debounceMs);
    timer.unref?.();

    roomDebounceTimers.set(rid, { timer, logs: mergedLogs, user, db, handlers });
    return { accepted: true, mode: 'debounced_auto', turnId };
  }

  function getRoomStateSnapshot(roomId) {
    const rid = Number(roomId);
    const active = roomActiveStatus.get(rid) || {
      busy: false,
      actorName: '',
      actorKind: '',
      npcId: null,
    };
    return {
      busy: roomRunning.has(rid) || Boolean(active.busy),
      actorName: active.actorName || '',
      actorKind: active.actorKind || '',
      npcId: active.npcId || null,
      queueLength: (roomQueues.get(rid) || []).length,
      hasPendingDebounce: roomDebounceTimers.has(rid),
      focusNpc: getFocusNpc(rid),
    };
  }

  return {
    onHumanLogCreated,
    summonKp,
    abortRoomAi,
    recordFocusNpc,
    getFocusNpc,
    checkRoomRateLimit,
    getRoomStateSnapshot,
  };
}

// 生产环境共享单例调度器
export const trpgAiScheduler = createTrpgAiScheduler();
export const onHumanLogCreated = trpgAiScheduler.onHumanLogCreated;
export const summonKp = trpgAiScheduler.summonKp;
export const abortRoomAi = trpgAiScheduler.abortRoomAi;


/* ==================== 阶段 2：AI KP 召唤、结构化动作执行与 NPC 扮演 ==================== */

const VALID_CLUE_CATEGORIES = new Set(['物证', '口供', '监控', '密档']);
const VALID_SCENE_MOODS = new Set(['rain', 'synth', 'orbit', 'lofi']);

function clampInt(val, min, max, fallback = 0) {
  const n = Number.parseInt(val, 10);
  if (!Number.isFinite(n)) return fallback;
  return Math.min(Math.max(n, min), max);
}

function safeJsonArray(raw, fallback = []) {
  try {
    const parsed = JSON.parse(String(raw || '[]'));
    return Array.isArray(parsed) ? parsed : fallback;
  } catch {
    return fallback;
  }
}

/**
 * 容错提取 LLM 输出中的 JSON 对象（支持 ```json ... ``` 围栏包裹）
 */
export function parseJsonFromLlmText(rawText) {
  const text = String(rawText || '').trim();
  if (!text) return null;

  let candidate = text;
  const fenceMatch = /```(?:json)?\s*([\s\S]*?)```/i.exec(text);
  if (fenceMatch && fenceMatch[1]) {
    candidate = fenceMatch[1].trim();
  }

  try {
    const direct = JSON.parse(candidate);
    if (direct && typeof direct === 'object') return direct;
  } catch {
    // fallback: locate outermost {} or []
  }

  const firstBrace = candidate.indexOf('{');
  const lastBrace = candidate.lastIndexOf('}');
  if (firstBrace >= 0 && lastBrace > firstBrace) {
    try {
      const sliced = JSON.parse(candidate.slice(firstBrace, lastBrace + 1));
      if (sliced && typeof sliced === 'object') return sliced;
    } catch {
      // ignore
    }
  }

  const firstBracket = candidate.indexOf('[');
  const lastBracket = candidate.lastIndexOf(']');
  if (firstBracket >= 0 && lastBracket > firstBracket) {
    try {
      const sliced = JSON.parse(candidate.slice(firstBracket, lastBracket + 1));
      if (Array.isArray(sliced)) return sliced;
    } catch {
      // ignore
    }
  }

  return null;
}

function buildLocalKpFallback({ room, acts, currentAct, assets, npcs, recentLogs, promptText, focusIntent, isPrivate }) {
  const intent = String(focusIntent || '').trim();
  const prompt = String(promptText || '').trim();
  const actLabel = acts[currentAct - 1] || `第 ${currentAct} 幕`;
  const lastLine = recentLogs[recentLogs.length - 1]?.content || '';
  const sceneAssets = (assets || []).filter((a) => a.kind === 'scene');
  const pickedAsset = sceneAssets.length
    ? sceneAssets[(currentAct + recentLogs.length) % sceneAssets.length]
    : null;

  let narration = '';
  let sceneUpdate = null;
  const clues = [];
  let checkRequest = null;
  let suggestNextAct = false;
  let cueNpcId = null;

  if (intent === 'scene' || /场景|背景|切换|环境/.test(prompt)) {
    const moodList = ['rain', 'synth', 'orbit', 'lofi'];
    const nextMood = moodList[currentAct % moodList.length];
    const sceneTitle = pickedAsset?.title || `${actLabel} · 现场`;
    const sceneDesc =
      pickedAsset?.description ||
      '空气中弥漫着臭氧与潮湿金属的气味，远处的警示灯每隔三秒闪烁一次。';
    narration = `【环境切换 · ${sceneTitle}】${sceneDesc}\n随着你们的脚步踏入新区域，周围的噪点骤然沉寂，只剩下仪器低沉的嗡鸣。请决定你们接下来要优先搜查的角落，或向在场的人发问。`;
    sceneUpdate = {
      title: sceneTitle,
      desc: sceneDesc,
      asset_id: pickedAsset?.id || null,
      mood: nextMood,
    };
  } else if (intent === 'clue' || /线索|搜证|调查|发现/.test(prompt)) {
    const clueTitle = `${actLabel.slice(0, 12)}残留记录`;
    const clueDetail = `在角落隐蔽处发现一份被匆忙抹去时间戳的加密片段，末尾提到了与「${(prompt || lastLine || room.title).slice(0, 26)}」有关的异常访问记录。`;
    clues.push({
      title: clueTitle,
      detail: clueDetail,
      category: '密档',
      target_char_name: isPrivate ? 'self' : 'all',
      asset_id: pickedAsset?.id || null,
    });
    narration = `你们拨开散落的线缆与尘埃，在一处不起眼的夹层中发现了新的端倪——【${clueTitle}】已被同步至右侧线索板。这道痕迹显然不是偶然留下的，你们打算进一步深挖它的来源，还是当场质询嫌疑人？`;
  } else if (intent === 'check' || /检定|侦查|判定|掷骰/.test(prompt)) {
    const skill = /黑客|终端|电脑|数据/.test(prompt + lastLine)
      ? '黑客'
      : /说服|套话|质问/.test(prompt + lastLine)
        ? '说服'
        : /聆听|声音|动静/.test(prompt + lastLine)
          ? '聆听'
          : '侦查';
    checkRequest = {
      char_name: 'all',
      skill,
      reason: prompt ? prompt.slice(0, 32) : `确认${actLabel}中的关键异常`,
    };
    narration = `空气瞬间紧绷起来。眼前的细节绝非肉眼一扫就能看穿——请相关调查员执行一次【${skill}】检定，以决定你们能否在不打草惊蛇的前提下捕捉到隐藏线索。`;
  } else if (intent === 'next_act' || /推进|下一幕|转幕/.test(prompt)) {
    suggestNextAct = currentAct < acts.length;
    narration = suggestNextAct
      ? `随着现有证据逐步拼合，【${actLabel}】的迷雾正被撕开一道口子。远处的广播传来新的倒计时提示，你们已做好迈入下一幕的准备。`
      : `所有线索已汇聚在最终舞台之上，真相与谎言只隔着最后一层薄膜。请各位调查员亮出底牌，做出你们的最终推理与抉择。`;
  } else {
    const activeAutoNpc = !isPrivate
      ? (npcs || []).find((n) => Number(n.enabled) !== 0 && n.trigger_mode !== 'off')
      : null;
    if (activeAutoNpc && /询问|对峙|NPC|怎么看/.test(prompt)) {
      cueNpcId = activeAutoNpc.id;
    }
    narration = isPrivate
      ? `【KP 私密回响】你的直觉非常敏锐。结合你在「${actLabel}」掌握的独有视角来看，眼前的局势并非表面那般单纯——你可以试着做一次暗骰侦查，或悄悄试探在场某位关键人物的反应。`
      : `【${actLabel} · 剧情推进】霓虹微光在桌面与终端之间流转。围绕「${(prompt || lastLine || room.title).slice(0, 34)}」，局势正悄然升温。${
          pickedAsset && !room.current_scene_image ? '现场画面已同步至顶部场景横幅。' : ''
        }接下来，你们是分工搜证、要求技能检定，还是直接与在场人物展开交锋？`;
    if (pickedAsset && !room.current_scene_image && !isPrivate) {
      sceneUpdate = {
        title: pickedAsset.title,
        desc: pickedAsset.description,
        asset_id: pickedAsset.id,
        mood: room.current_scene_mood || 'rain',
      };
    }
  }

  return {
    narration,
    scene_update: sceneUpdate,
    clues,
    check_request: checkRequest,
    stat_changes: [],
    suggest_next_act: suggestNextAct,
    cue_npc_id: cueNpcId,
  };
}

/**
 * AI KP 召唤与结构化动作执行（隐私隔离 + 白名单动作校验 + 本地降级 + 可选抛球）
 */
export async function summonAiKp({
  db,
  roomId,
  user,
  promptText = '',
  isPrivate = false,
  focusIntent = '',
  turnId = '',
  signal = null,
  fallbackOnly = false,
  callbacks = {},
}) {
  const rid = Number(roomId);
  const room = db.prepare('SELECT * FROM trpg_rooms WHERE id = ?').get(rid);
  if (!room) {
    throw Object.assign(new Error('房间不存在'), { statusCode: 404 });
  }

  const acts = safeJsonArray(room.acts_json, [
    '第一幕：案发封锁',
    '第二幕：搜证调查',
    '第三幕：圆桌质证',
    '最终幕：投票指认与复盘',
  ]);
  const currentAct = Math.min(Math.max(Number(room.current_act || 1), 1), acts.length);

  const characters = db
    .prepare(
      `SELECT c.id, c.user_id, c.char_name, c.char_role, c.hp, c.hp_max, c.san, c.san_max, c.secret_note, c.skills_json, u.nickname
       FROM trpg_characters c
       JOIN users u ON u.id = c.user_id
       WHERE c.room_id = ?
       ORDER BY c.id ASC`
    )
    .all(rid);

  const npcs = db
    .prepare('SELECT * FROM trpg_npcs WHERE room_id = ? AND enabled = 1 ORDER BY id ASC')
    .all(rid);

  const existingClues = db
    .prepare('SELECT id, title, category, unlock_act, target_user_id FROM trpg_clues WHERE room_id = ? AND deleted_at IS NULL ORDER BY id DESC LIMIT 30')
    .all(rid);

  const assets = db
    .prepare('SELECT id, kind, title, description, image_url FROM trpg_assets WHERE room_id = ? ORDER BY id ASC LIMIT 30')
    .all(rid);

  // 关键隐私隔离：公开召唤绝不读取任何密语/暗骰；私密召唤仅读取公开日志 + 召唤者自己的私密日志
  const recentLogs = isPrivate
    ? db
        .prepare(
          `SELECT id, speaker, msg_type, content, is_secret, actor_kind, created_at
           FROM trpg_logs
           WHERE room_id = ? AND (is_secret = 0 OR user_id = ? OR target_user_id = ?)
           ORDER BY id DESC LIMIT 25`
        )
        .all(rid, user.id, user.id)
        .reverse()
    : db
        .prepare(
          `SELECT id, speaker, msg_type, content, is_secret, actor_kind, created_at
           FROM trpg_logs
           WHERE room_id = ? AND is_secret = 0
           ORDER BY id DESC LIMIT 25`
        )
        .all(rid)
        .reverse();

  const callerChar = characters.find((c) => Number(c.user_id) === Number(user.id));
  const callerName = callerChar ? `${callerChar.char_name} (${callerChar.char_role})` : user.nickname;

  const llmCfg = getLlmConfig(db);
  const canUseCloud = !fallbackOnly && Boolean(llmCfg.apiUrl && llmCfg.apiKey);

  let structured = null;
  let engineLabel = 'LOCAL · KP';

  if (canUseCloud) {
    const sysPrompt = [
      `你是部署在赛博朋克跑团桌面的专业主持人（AI KP / DM）。`,
      room.ai_kp_persona ? `你的叙事风格：${room.ai_kp_persona}` : '你的叙事风格：悬疑沉浸、张力十足、简洁有力，使用简体中文。',
      '',
      '【严格铁律】',
      '1. 绝不能把「隐藏真相大纲」直接剧透给玩家，只能通过场景描写、线索卡片、检定与 NPC 反应逐步揭露。',
      '2. 任何角色的 secret_note（秘密底牌）仅归属该角色本人，公开旁白中严禁向其他玩家泄露！',
      '3. 下发图片或切换场景背景时，优先通过 asset_id 从「房间可用素材库」挑选最贴切的画面。',
      '4. 必须严格输出一个合法 JSON 对象（不要输出额外解释文字），结构如下：',
      '{"narration":"120-350字简体中文沉浸式旁白，结尾给行动钩子","scene_update":null或{"title":"新场景名","desc":"1-2句氛围","asset_id":数字或null,"image_prompt":"可选英文生图词","mood":"rain|synth|orbit|lofi"},"clues":[最多2条,{"title":"<=40字","detail":"<=400字","category":"物证|口供|监控|密档","target_char_name":"all或角色名","asset_id":数字或null,"image_prompt":"可选英文词"}],"check_request":null或{"char_name":"all或角色名","skill":"侦查","reason":"检定原因"},"stat_changes":[{"char_name":"角色名","hp_delta":0,"san_delta":-5,"reason":"原因"}],"suggest_next_act":false,"cue_npc_id":null或启用NPC的数字id}',
      isPrivate
        ? '5. 本次是【私密召唤】，仅回复召唤者一人：不要更新公开场景，不要 cue_npc_id（必须为 null），所有下发线索自动定向给召唤者。'
        : '5. 若剧情自然需要某位在场启用 NPC 立刻接话一句，可填写其数字 cue_npc_id，否则设为 null。',
    ].join('\n');

    const contextBlocks = [
      `【房间设定】标题：${room.title}｜类型：${room.room_type}｜当前幕次：第 ${currentAct} 幕（${acts[currentAct - 1] || ''}）｜全幕：${acts.join(' -> ')}`,
      `【世界观】${room.synopsis || '未填写'}`,
      room.ai_kp_outline ? `【隐藏真相大纲（严禁剧透）】${room.ai_kp_outline}` : '',
      room.current_scene_title
        ? `【当前场景】${room.current_scene_title}：${room.current_scene_desc || ''}（mood: ${room.current_scene_mood || 'rain'}）`
        : '【当前场景】尚未设定具体场景',
      '【在场调查员】' +
        (characters.length
          ? characters
              .map(
                (c) =>
                  `${c.char_name}(${c.char_role}, HP ${c.hp}/${c.hp_max}, SAN ${c.san}/${c.san_max}, 技能:${c.skills_json}${
                    c.secret_note ? `, 本人秘密:${c.secret_note}` : ''
                  })`
              )
              .join('；')
          : '暂无已入座角色'),
      '【在场启用 NPC】' +
        (npcs.length
          ? npcs
              .map(
                (n) =>
                  `id=${n.id} ${n.name}(${n.role}, 模式:${n.trigger_mode}, 公开印象:${n.public_bio || '无'}, 秘密立场:${n.secret_info || '无'})`
              )
              .join('；')
          : '暂无 NPC'),
      '【已下发线索（请勿重复）】' +
        (existingClues.length
          ? existingClues.map((c) => `[${c.category}]${c.title}`).join('、')
          : '暂无'),
      '【房间可用素材库（优先通过 asset_id 选用）】' +
        (assets.length
          ? assets
              .map((a) => `asset_id=${a.id} [${a.kind}] ${a.title}: ${a.description || a.image_url}`)
              .join('；')
          : '暂无素材'),
      '【近期剧情日志】\n' +
        (recentLogs.length
          ? recentLogs
              .map((l) => `[${l.msg_type}${l.is_secret ? '/私密' : ''}] ${l.speaker}: ${l.content}`)
              .join('\n')
          : '（尚无对话记录）'),
      `【本次召唤请求】召唤者：${callerName}｜模式：${isPrivate ? '私密召唤' : '公开召唤'}${
        focusIntent ? `｜快捷意图：${focusIntent}` : ''
      }｜附言：${promptText || '请推进当前剧情并给出回应'}`,
    ]
      .filter(Boolean)
      .join('\n\n');

    const llmRes = await callLlmChat(db, {
      messages: [
        { role: 'system', content: sysPrompt },
        { role: 'user', content: contextBlocks },
      ],
      temperature: 0.75,
      maxTokens: 1400,
      signal,
    });

    if (llmRes.aborted) {
      throw Object.assign(new Error('AI KP 生成已取消'), { name: 'AbortError' });
    }

    if (llmRes.ok && llmRes.content) {
      engineLabel = `CLOUD · ${llmRes.model}`;
      const parsed = parseJsonFromLlmText(llmRes.content);
      if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
        structured = parsed;
      } else {
        // 容错降级：无法解析 JSON 时直接将原始文本作为 narration 发出，不中断游戏
        structured = { narration: llmRes.content.slice(0, 1500) };
      }
    }
  }

  if (!structured) {
    structured = buildLocalKpFallback({
      room,
      acts,
      currentAct,
      assets,
      npcs,
      recentLogs,
      promptText,
      focusIntent,
      isPrivate,
    });
  }

  const assetById = new Map(assets.map((a) => [Number(a.id), a]));
  const resolveAssetOrGenImage = async (assetId, imagePrompt) => {
    const aid = Number(assetId);
    if (Number.isInteger(aid) && assetById.has(aid)) {
      const candidate = assetById.get(aid).image_url;
      if (isAllowedStationImageUrl(candidate)) return candidate;
    }
    if (imagePrompt && !fallbackOnly) {
      const genUrl = await generateImageIfConfigured(db, { prompt: String(imagePrompt), signal });
      if (genUrl && isAllowedStationImageUrl(genUrl)) return genUrl;
    }
    return '';
  };

  const actions = {
    clues: [],
    scene: null,
    checkRequest: null,
    statChanges: [],
    actAdvancedTo: null,
    suggestNextAct: null,
    cueNpcId: null,
  };

  // 1. 执行下发线索（单次最多 2 条）
  const rawClues = Array.isArray(structured.clues) ? structured.clues.slice(0, 2) : [];
  for (const rc of rawClues) {
    const cTitle = String(rc?.title || '').trim().slice(0, 40);
    const cDetail = String(rc?.detail || '').trim().slice(0, 400);
    if (!cTitle || !cDetail) continue;

    const category = VALID_CLUE_CATEGORIES.has(String(rc?.category || '').trim())
      ? String(rc.category).trim()
      : '物证';

    let targetUserId = null;
    let targetLabel = '';
    if (isPrivate) {
      targetUserId = user.id;
      targetLabel = callerChar?.char_name || user.nickname;
    } else {
      const targetName = String(rc?.target_char_name || 'all').trim();
      if (targetName && targetName.toLowerCase() !== 'all') {
        const matchedChar = characters.find(
          (c) =>
            c.char_name.toLowerCase() === targetName.toLowerCase() ||
            c.nickname.toLowerCase() === targetName.toLowerCase()
        );
        if (matchedChar) {
          targetUserId = matchedChar.user_id;
          targetLabel = matchedChar.char_name;
        }
      }
    }

    const clueImageUrl = await resolveAssetOrGenImage(rc?.asset_id, rc?.image_prompt);
    const cInfo = db
      .prepare(
        `INSERT INTO trpg_clues (room_id, title, detail, category, target_user_id, unlock_act, image_url, author)
         VALUES (?, ?, ?, ?, ?, ?, ?, '🎭 AI KP')`
      )
      .run(rid, cTitle, cDetail, category, targetUserId, currentAct, clueImageUrl);

    actions.clues.push({
      id: Number(cInfo.lastInsertRowid),
      title: cTitle,
      category,
      targetUserId,
      targetLabel,
      imageUrl: clueImageUrl,
    });
  }
  if (actions.clues.length) {
    callbacks.onSync?.('clue');
  }

  // 2. 更新场景背景（私密召唤不修改全房公开场景）
  if (!isPrivate && structured.scene_update && typeof structured.scene_update === 'object') {
    const su = structured.scene_update;
    const sTitle = String(su.title || '').trim().slice(0, 60);
    const sDesc = String(su.desc || '').trim().slice(0, 260);
    const sMood = VALID_SCENE_MOODS.has(String(su.mood || '').trim())
      ? String(su.mood).trim()
      : room.current_scene_mood || 'rain';
    const resolvedImg = await resolveAssetOrGenImage(su.asset_id, su.image_prompt);
    const finalImg = resolvedImg || (su.asset_id === null && !su.image_prompt ? room.current_scene_image || '' : resolvedImg);

    if (sTitle || sDesc || resolvedImg) {
      const nextTitle = sTitle || room.current_scene_title || '';
      const nextDesc = sDesc || room.current_scene_desc || '';
      db.prepare(
        `UPDATE trpg_rooms
         SET current_scene_title = ?, current_scene_desc = ?, current_scene_image = ?, current_scene_mood = ?
         WHERE id = ?`
      ).run(nextTitle, nextDesc, finalImg, sMood, rid);

      actions.scene = {
        title: nextTitle,
        desc: nextDesc,
        image: finalImg,
        mood: sMood,
      };
      callbacks.onSync?.('scene', { mood: sMood });
    }
  }

  // 3. 数值变动（强钳位 [-30, +30]）
  const rawStats = Array.isArray(structured.stat_changes) ? structured.stat_changes.slice(0, 6) : [];
  for (const sc of rawStats) {
    const cname = String(sc?.char_name || '').trim();
    if (!cname) continue;
    const ch = characters.find(
      (c) => c.char_name.toLowerCase() === cname.toLowerCase() || c.nickname.toLowerCase() === cname.toLowerCase()
    );
    if (!ch) continue;
    // 私密召唤仅允许影响召唤者本人
    if (isPrivate && Number(ch.user_id) !== Number(user.id)) continue;

    const hpDelta = clampInt(sc.hp_delta, -30, 30, 0);
    const sanDelta = clampInt(sc.san_delta, -30, 30, 0);
    if (hpDelta === 0 && sanDelta === 0) continue;

    const hpMax = Math.max(Number(ch.hp_max || 100), 1);
    const sanMax = Math.max(Number(ch.san_max || 80), 1);
    const nextHp = Math.min(Math.max(Number(ch.hp || 0) + hpDelta, 0), hpMax);
    const nextSan = Math.min(Math.max(Number(ch.san || 0) + sanDelta, 0), sanMax);
    ch.hp = nextHp;
    ch.san = nextSan;

    db.prepare('UPDATE trpg_characters SET hp = ?, san = ? WHERE id = ?').run(nextHp, nextSan, ch.id);

    const reason = String(sc.reason || '剧情事件').trim().slice(0, 80);
    const parts = [];
    if (hpDelta !== 0) parts.push(`HP ${hpDelta > 0 ? '+' : ''}${hpDelta} (${nextHp}/${hpMax})`);
    if (sanDelta !== 0) parts.push(`SAN ${sanDelta > 0 ? '+' : ''}${sanDelta} (${nextSan}/${sanMax})`);

    const sysLogInfo = db
      .prepare(
        `INSERT INTO trpg_logs (room_id, user_id, speaker, msg_type, content, is_secret, target_user_id, target_name, actor_kind, turn_id)
         VALUES (?, ?, 'SYSTEM // 状态变动', 'system', ?, ?, ?, ?, 'system', ?)`
      )
      .run(
        rid,
        ch.user_id,
        `🩺 【${ch.char_name}】因「${reason}」状态变动：${parts.join('，')}${nextSan <= 20 && sanDelta < 0 ? ' ⚠️【理智濒临崩溃！】' : ''}`,
        isPrivate ? 1 : 0,
        isPrivate ? user.id : null,
        isPrivate ? ch.char_name : '',
        String(turnId || '')
      );
    const sysLog = db.prepare('SELECT * FROM trpg_logs WHERE id = ?').get(sysLogInfo.lastInsertRowid);
    callbacks.onBroadcastLog?.(sysLog);

    actions.statChanges.push({
      charName: ch.char_name,
      hpDelta,
      sanDelta,
      hp: nextHp,
      san: nextSan,
      reason,
    });
  }
  if (actions.statChanges.length) {
    callbacks.onSync?.('character');
  }

  // 4. 检定请求解析
  if (structured.check_request && typeof structured.check_request === 'object') {
    const skill = String(structured.check_request.skill || '').trim().slice(0, 20);
    if (skill) {
      actions.checkRequest = {
        charName: String(structured.check_request.char_name || 'all').trim().slice(0, 32) || 'all',
        skill,
        reason: String(structured.check_request.reason || '').trim().slice(0, 80),
      };
    }
  }

  // 5. 幕次推进建议 / 自动切幕
  if (!isPrivate && structured.suggest_next_act === true && currentAct < acts.length) {
    const nextAct = currentAct + 1;
    if (Number(room.ai_kp_allow_act) === 1) {
      db.prepare("UPDATE trpg_rooms SET current_act = ?, status = 'playing' WHERE id = ?").run(nextAct, rid);
      const actLogInfo = db
        .prepare(
          `INSERT INTO trpg_logs (room_id, user_id, speaker, msg_type, content, is_secret, actor_kind, turn_id)
           VALUES (?, ?, 'ACT // AI KP 推进幕次', 'act', ?, 0, 'system', ?)`
        )
        .run(rid, user.id, `═══ 🎬 第 ${nextAct} 幕 · ${acts[nextAct - 1]} ═══`, String(turnId || ''));
      callbacks.onBroadcastLog?.(db.prepare('SELECT * FROM trpg_logs WHERE id = ?').get(actLogInfo.lastInsertRowid));
      callbacks.onSync?.('act', { currentAct: nextAct });
      actions.actAdvancedTo = nextAct;
    } else {
      actions.suggestNextAct = {
        nextAct,
        label: acts[nextAct - 1] || `第 ${nextAct} 幕`,
      };
    }
  }

  // 6. 校验受控抛球目标 NPC
  let validCueNpcId = null;
  if (!isPrivate && structured.cue_npc_id !== null && structured.cue_npc_id !== undefined) {
    const cid = Number(structured.cue_npc_id);
    const matchedNpc = npcs.find((n) => Number(n.id) === cid && n.trigger_mode !== 'off');
    if (matchedNpc) {
      validCueNpcId = matchedNpc.id;
      actions.cueNpcId = validCueNpcId;
    }
  }

  // 7. 写入 AI KP 日志并广播（不回流触发 onHumanLogCreated）
  const narration =
    String(structured.narration || '').trim().slice(0, 1800) ||
    '（AI KP 沉默片刻，示意调查员继续推进现场搜查。）';

  const metaPayload = {
    engine: engineLabel,
    clues: actions.clues,
    scene: actions.scene,
    checkRequest: actions.checkRequest,
    statChanges: actions.statChanges,
    actAdvancedTo: actions.actAdvancedTo,
    suggestNextAct: actions.suggestNextAct,
  };

  const speaker = isPrivate ? '🎭 AI KP ➔ 🔒 私密回应' : '🎭 AI KP';
  const msgType = isPrivate ? 'whisper' : 'kp';
  const kpLogInfo = db
    .prepare(
      `INSERT INTO trpg_logs (
         room_id, user_id, speaker, msg_type, content, is_secret, target_user_id, target_name,
         actor_kind, actor_npc_id, turn_id, meta_json
       ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, 'ai_kp', NULL, ?, ?)`
    )
    .run(
      rid,
      user.id,
      speaker,
      msgType,
      narration,
      isPrivate ? 1 : 0,
      isPrivate ? user.id : null,
      isPrivate ? callerChar?.char_name || user.nickname : '',
      String(turnId || ''),
      JSON.stringify(metaPayload)
    );

  const kpLog = db.prepare('SELECT * FROM trpg_logs WHERE id = ?').get(kpLogInfo.lastInsertRowid);
  callbacks.onBroadcastLog?.(kpLog);

  return {
    log: kpLog,
    actions,
    cueNpcId: validCueNpcId,
    cuePrompt: validCueNpcId ? narration.slice(0, 260) : '',
    cueDelayMs: 800,
  };
}

/**
 * AI NPC 角色扮演回复（严格视角隔离：仅看公开日志 + 自身性格与秘密，严禁看全局大纲与他人密语）
 */
export async function generateNpcReply({
  db,
  roomId,
  npc,
  triggerLog = null,
  mergedText = '',
  cuePrompt = '',
  turnId = '',
  chainDepth = 1,
  signal = null,
  fallbackOnly = false,
  callbacks = {},
}) {
  const rid = Number(roomId);
  const room = db.prepare('SELECT id, title, room_type, synopsis, current_scene_title, current_scene_desc FROM trpg_rooms WHERE id = ?').get(rid);
  if (!room || !npc) return null;

  // 严格只读取最近 15 条公开日志（is_secret = 0），且绝不读取 room.ai_kp_outline
  const publicLogs = db
    .prepare(
      `SELECT speaker, msg_type, content
       FROM trpg_logs
       WHERE room_id = ? AND is_secret = 0
       ORDER BY id DESC LIMIT 15`
    )
    .all(rid)
    .reverse();

  const llmCfg = getLlmConfig(db);
  const canUseCloud = !fallbackOnly && Boolean(llmCfg.apiUrl && llmCfg.apiKey);

  let replyText = '';
  let engineLabel = 'LOCAL · NPC';

  if (canUseCloud) {
    const sysPrompt = [
      `你正在一场桌面跑团/剧本杀中扮演 NPC「${npc.name}」（身份：${npc.role || 'NPC'}）。`,
      npc.personality ? `性格与口癖：${npc.personality}` : '',
      npc.public_bio ? `他人对你的公开印象：${npc.public_bio}` : '',
      npc.secret_info ? `你私下知道的秘密与真实立场（注意保护秘密，除非被步步紧逼否则不要轻易和盘托出）：${npc.secret_info}` : '',
      '',
      '【扮演规则】',
      '1. 严格使用第一人称，回复 30–120 字简体中文，可穿插 1–2 处简短括号动作描写。',
      '2. 严禁替人类玩家决定行动，严禁自称 AI 或跳出角色，严禁编造你视野之外的全局真相。',
      '3. 只输出角色台词与动作本身，不要加名字前缀或 JSON 格式。',
    ]
      .filter(Boolean)
      .join('\n');

    const userPrompt = [
      `【当前故事】${room.title}（${room.room_type}）— ${room.synopsis || ''}`,
      room.current_scene_title
        ? `【当前所在场景】${room.current_scene_title}：${room.current_scene_desc || ''}`
        : '',
      '【最近公开对话】\n' +
        publicLogs.map((l) => `${l.speaker}: ${l.content}`).join('\n'),
      cuePrompt ? `【主持人刚刚描绘的情境】${cuePrompt}` : '',
      mergedText || triggerLog?.content
        ? `【刚刚引起你注意的话】${mergedText || triggerLog.content}`
        : '',
      `请以「${npc.name}」的身份自然接话回应：`,
    ]
      .filter(Boolean)
      .join('\n\n');

    const llmRes = await callLlmChat(db, {
      messages: [
        { role: 'system', content: sysPrompt },
        { role: 'user', content: userPrompt },
      ],
      temperature: 0.82,
      maxTokens: 280,
      signal,
    });

    if (llmRes.aborted) {
      throw Object.assign(new Error('NPC 生成已取消'), { name: 'AbortError' });
    }

    if (llmRes.ok && llmRes.content) {
      engineLabel = `CLOUD · ${llmRes.model}`;
      replyText = llmRes.content.replace(/^["「]|["」]$/g, '').trim().slice(0, 400);
    }
  }

  if (!replyText) {
    const focusLine = String(mergedText || triggerLog?.content || '').replace(/\s+/g, ' ').trim().slice(0, 24);
    const traitHint = npc.personality ? `（${npc.personality.slice(0, 18)}）` : '（微微侧目，压低声音）';
    replyText = `${traitHint}“你提到「${focusLine || '这件事'}”……以我作为${npc.role || '知情者'}的立场，眼下只能提醒你多留意现场细节，别轻易相信表面上的说辞。”`;
  }

  const nowMs = Date.now();
  db.prepare('UPDATE trpg_npcs SET last_spoke_at = ? WHERE id = ?').run(nowMs, npc.id);

  const speaker = `${npc.name} (${npc.role || 'NPC'}) [NPC]`;
  const metaJson = JSON.stringify({ engine: engineLabel, chainDepth, npcId: npc.id });
  const info = db
    .prepare(
      `INSERT INTO trpg_logs (
         room_id, user_id, speaker, msg_type, content, is_secret,
         actor_kind, actor_npc_id, turn_id, meta_json
       ) VALUES (?, NULL, ?, 'ic', ?, 0, 'ai_npc', ?, ?, ?)`
    )
    .run(rid, speaker, replyText, npc.id, String(turnId || ''), metaJson);

  const npcLog = db.prepare('SELECT * FROM trpg_logs WHERE id = ?').get(info.lastInsertRowid);
  callbacks.onBroadcastLog?.(npcLog);
  return { log: npcLog };
}

/**
 * 一键根据房间世界观生成 3 个风格迥异、各怀秘密的 NPC 设定（支持云端 LLM + 本地兜底）
 */
export async function generateRoomNpcsDraft({ db, room, existingNames = [], signal = null }) {
  const palette = ['#b26bff', '#00f3ff', '#ff2a6d', '#00ff9d', '#fcee0a'];
  const llmCfg = getLlmConfig(db);

  if (llmCfg.apiUrl && llmCfg.apiKey) {
    const sysPrompt = [
      '你是资深 TRPG / 剧本杀编剧。请根据提供的剧本世界观，设计 3 个性格鲜明、各怀秘密且与主线强相关的非玩家角色（NPC）。',
      '必须严格输出一个包含 3 个对象的 JSON 数组，不要输出多余文字：',
      '[{"name":"2-6字姓名","role":"身份职业","personality":"性格特点与口癖(<=120字)","public_bio":"对外公开印象(<=100字)","secret_info":"隐藏秘密与立场(<=180字)","keywords":"逗号分隔2-4个触发关键词","trigger_mode":"auto或mention"}]',
    ].join('\n');

    const userPrompt = [
      `剧本标题：${room.title}`,
      `玩法类型：${room.room_type}`,
      `世界观与导言：${room.synopsis || '赛博朋克悬疑推理战局'}`,
      existingNames.length ? `已存在的 NPC 名字（请避免重名）：${existingNames.join('、')}` : '',
    ]
      .filter(Boolean)
      .join('\n');

    const res = await callLlmChat(db, {
      messages: [
        { role: 'system', content: sysPrompt },
        { role: 'user', content: userPrompt },
      ],
      temperature: 0.85,
      maxTokens: 1200,
      signal,
    });

    if (res.ok && res.content) {
      const parsed = parseJsonFromLlmText(res.content);
      const arr = Array.isArray(parsed) ? parsed : Array.isArray(parsed?.npcs) ? parsed.npcs : null;
      if (arr && arr.length > 0) {
        return arr.slice(0, 3).map((item, idx) => ({
          name: String(item?.name || `关键人物${idx + 1}`).trim().slice(0, 24),
          role: String(item?.role || '现场目击者').trim().slice(0, 32),
          avatar_color: palette[idx % palette.length],
          personality: String(item?.personality || '沉稳克制，言辞谨慎。').trim().slice(0, 400),
          public_bio: String(item?.public_bio || '常年在现场附近活动的知情人。').trim().slice(0, 300),
          secret_info: String(item?.secret_info || '掌握一段尚未公开的关键时间线。').trim().slice(0, 600),
          keywords: String(item?.keywords || '').trim().slice(0, 120),
          trigger_mode: item?.trigger_mode === 'auto' ? 'auto' : 'mention',
        }));
      }
    }
  }

  // 本地兜底模板：保证零密钥也能一键生成 3 名差异化 NPC
  const topic = String(room.title || '事件').replace(/[《》]/g, '').slice(0, 14);
  return [
    {
      name: '林雾',
      role: '地下义体医生',
      avatar_color: '#00f3ff',
      personality: '语速缓慢而冷静，习惯用医学术语类比人性，偶尔轻推眼镜掩饰情绪。',
      public_bio: `在「${topic}」周边经营深夜诊所的技术医生，常替各方势力处理棘手伤情。`,
      secret_info: '事发前两小时曾秘密为一名神秘来客取出一枚加密神经芯片，至今藏在诊所冷柜里。',
      keywords: '医生,诊所,芯片,伤口',
      trigger_mode: 'auto',
    },
    {
      name: '陈默',
      role: '前任安保主管',
      avatar_color: '#ff2a6d',
      personality: '言简意赅、警惕性极高，说话带着军工安保的命令口吻，讨厌绕弯子。',
      public_bio: `负责「${topic}」核心门禁与监控排班的资深安保，熟悉所有死角与应急通道。`,
      secret_info: '案发当晚监控缺失的 30 秒是他受上层暗令手动切断的，但他并不知晓对方真正的目标。',
      keywords: '安保,监控,门禁,通道',
      trigger_mode: 'mention',
    },
    {
      name: '白鸦',
      role: '黑市数据掮客',
      avatar_color: '#b26bff',
      personality: '玩世不恭、喜欢用反问试探对手底牌，谈任何情报前都会习惯性谈价码。',
      public_bio: '游走于各大帮派与企业边缘的情报贩子，号称没有买不到的旧日志。',
      secret_info: '手里握有一份能推翻当前头号嫌疑人不在场证明的交易录音，正在寻找最高出价者。',
      keywords: '黑市,情报,录音,交易',
      trigger_mode: 'mention',
    },
  ];
}
