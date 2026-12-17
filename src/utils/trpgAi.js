import { checkAndConsumeLlmQuota } from './security.js';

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
          continue;
        }

        // 房间级滑动窗口限流
        const rate = checkRoomRateLimit(rid);
        if (!rate.allowed) {
          task.handlers?.onRateLimited?.(rate);
          continue;
        }

        // 每日配额检查（超限不崩溃，标记 fallbackOnly 由调用方走本地推演模板）
        const quota = quotaChecker(task.user);
        const fallbackOnly = !quota.allowed;

        emitStatus?.({
          busy: true,
          actorName: task.actorName || (task.kind === 'kp' ? 'AI KP' : 'AI NPC'),
          actorKind: task.kind === 'kp' ? 'ai_kp' : 'ai_npc',
          npcId: task.npc?.id || null,
        });

        const result = await task.run({
          signal: ctrl.signal,
          fallbackOnly,
          quota,
          chainDepth: depth,
        });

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
          }
        }
      } catch (err) {
        if (err?.name !== 'AbortError') {
          task.handlers?.onError?.(err);
        }
      } finally {
        roomActiveAbort.delete(rid);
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
   */
  function summonKp({ db, roomId, user, instruction = '', triggerLog = null, handlers = {} }) {
    const rid = Number(roomId);
    clearDebounceForRoom(rid);
    const turnId = String(triggerLog?.id || `manual-${nowFn()}`);
    return enqueueTask(rid, {
      kind: 'kp',
      isManual: true,
      chainDepth: 1,
      turnId,
      user,
      db,
      triggerLog,
      mergedText: instruction || triggerLog?.content || '',
      actorName: 'AI KP',
      handlers,
      run: (execCtx) =>
        handlers.runKp({
          roomId: rid,
          instruction,
          triggerLog,
          turnId,
          user,
          ...execCtx,
        }),
    });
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
    return {
      busy: roomRunning.has(rid),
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
