import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';

import {
  BOND_ACCESSORIES,
  BOND_LEVELS,
  BUILTIN_ACTIONS,
  BUILTIN_CHARACTERS,
  PET_REWARD_PRESETS,
  computeBondProgress,
  createBuiltinCommands,
  getAccessoryById,
  getCharacterById,
  getUnlockedAccessories,
  isAccessoryUnlocked,
  pickRouteGreeting,
  resolvePetAudience,
} from '../public/js/modules/pet/registry.js';
import {
  buildCyberCatSvg,
  buildPetCharacterSvg,
  normalizeAccessoryId,
  normalizeCharacterId,
} from '../public/js/modules/pet/svg.js';

const PROJECT_ROOT = path.resolve(import.meta.dirname, '..');

const EXPECTED_CHARACTERS = ['neko', 'shiba', 'drone', 'ghost', 'panda'];
const EXPECTED_FACES = [
  'face-normal',
  'face-happy',
  'face-star',
  'face-sleepy',
  'face-purr',
  'face-dizzy',
  'face-panic',
  'face-scan',
  'face-focus',
  'face-smug',
];
const EXPECTED_SKELETON_PARTS = [
  'pet-rig',
  'pet-body-group',
  'pet-head-group',
  'pet-tail-group',
  'pet-ear-left',
  'pet-ear-right',
  'pet-paw-left',
  'pet-paw-right',
  'pet-hand-left',
  'pet-hand-right',
  'pet-collar-gem',
  'pet-blush',
  'pet-eye-track',
];
const EXPECTED_ACTION_PROPS = [
  'pet-acc-scanbeam',
  'pet-acc-laser',
  'pet-acc-headphones',
  'pet-acc-terminal',
  'pet-acc-zzz',
];
const UNLOCKABLE_ACCESSORIES = ['goggles', 'halo', 'crown', 'wings'];

test('1. 5 位赛博伙伴 SVG 合法性、安全转义、10 表情层与 4 配饰层完整性', () => {
  assert.deepEqual(
    BUILTIN_CHARACTERS.map((c) => c.id),
    EXPECTED_CHARACTERS,
    'BUILTIN_CHARACTERS 应包含 5 位赛博伙伴'
  );

  // 向后兼容 buildCyberCatSvg()
  const legacySvg = buildCyberCatSvg();
  assert.ok(legacySvg.includes('<svg') && legacySvg.includes('</svg>'), 'buildCyberCatSvg 应返回完整 SVG');
  assert.ok(legacySvg.includes('viewBox="0 0 140 132"'), 'buildCyberCatSvg 应统一 viewBox="0 0 140 132"');
  assert.ok(legacySvg.includes('data-character="neko"'), 'buildCyberCatSvg 应默认渲染 neko');

  // 5 角色全量骨架、表情层与道具层校验
  for (const charId of EXPECTED_CHARACTERS) {
    const svg = buildPetCharacterSvg(charId, 'none');
    assert.ok(svg.includes('<svg') && svg.includes('</svg>'), `${charId} 应为合法 SVG`);
    assert.ok(svg.includes('viewBox="0 0 140 132"'), `${charId} 应统一 viewBox="0 0 140 132"`);
    assert.ok(svg.includes(`data-character="${charId}"`), `${charId} 应标记 data-character`);
    assert.ok(!svg.includes('pet-bond-acc'), `${charId} 在 none 配饰下不应渲染羁绊配饰层`);

    // 零脚本与零危险注入
    assert.ok(!/<script/i.test(svg), `${charId} SVG 不得包含 script 标签`);
    assert.ok(!/javascript:/i.test(svg), `${charId} SVG 不得包含 javascript: 协议`);
    assert.ok(!/\son[a-z]+\s*=/i.test(svg), `${charId} SVG 不得包含内联事件处理器`);
    assert.ok(!/<foreignObject/i.test(svg), `${charId} SVG 不得包含 foreignObject`);

    for (const part of EXPECTED_SKELETON_PARTS) {
      assert.ok(svg.includes(part), `${charId} SVG 缺失共享骨骼层: ${part}`);
    }
    for (const face of EXPECTED_FACES) {
      assert.ok(svg.includes(face), `${charId} SVG 缺失表情层: ${face}`);
    }
    for (const prop of EXPECTED_ACTION_PROPS) {
      assert.ok(svg.includes(prop), `${charId} SVG 缺失动作道具层: ${prop}`);
    }

    // 4 款配饰在每位伙伴上都可正确挂载
    for (const accId of UNLOCKABLE_ACCESSORIES) {
      const accSvg = buildPetCharacterSvg(charId, accId);
      assert.ok(accSvg.includes(`pet-bond-${accId}`), `${charId} 佩戴 ${accId} 时应包含 .pet-bond-${accId}`);
      assert.ok(
        accSvg.includes(`data-bond-accessory="${accId}"`),
        `${charId} 佩戴 ${accId} 时应标记 data-bond-accessory`
      );
      assert.ok(!/<script/i.test(accSvg), `${charId}+${accId} SVG 不得包含 script`);
    }
  }

  // 恶意或非法输入白名单归一化，杜绝未转义注入
  assert.equal(normalizeCharacterId('<script>alert(1)</script>'), 'neko');
  assert.equal(normalizeAccessoryId('" onload="alert(1)'), 'none');
  const hostileSvg = buildPetCharacterSvg('<img src=x onerror=1>', '"><script>evil()</script>');
  assert.ok(!hostileSvg.includes('<script>'), '非法入参不得注入脚本');
  assert.ok(!hostileSvg.includes('onerror='), '非法入参不得注入事件属性');
  assert.ok(hostileSvg.includes('data-character="neko"'), '非法角色名应安全回退为 neko');
  assert.ok(hostileSvg.includes('data-accessory="none"'), '非法配饰名应安全回退为 none');
});

test('2. 10 级羁绊纯函数 computeBondProgress 边界与单调性测试', () => {
  assert.equal(BOND_LEVELS.length, 10, '羁绊体系应为 10 级');
  assert.equal(BOND_LEVELS[0].title, '初次神经握手');
  assert.equal(BOND_LEVELS[9].title, '黑墙灵魂共振搭档');

  for (let i = 1; i < BOND_LEVELS.length; i += 1) {
    assert.equal(BOND_LEVELS[i].level, i + 1);
    assert.ok(
      BOND_LEVELS[i].minXp > BOND_LEVELS[i - 1].minXp,
      `Lv.${i + 1} 的 minXp 必须严格大于 Lv.${i}`
    );
  }

  // 异常与负值兜底
  for (const bad of [undefined, null, NaN, -1, -999, 'abc']) {
    const p = computeBondProgress(bad);
    assert.equal(p.xp, 0);
    assert.equal(p.level, 1);
    assert.equal(p.title, '初次神经握手');
    assert.equal(p.percent, 0);
    assert.equal(p.isMaxLevel, false);
  }

  // 精确边界点
  const lv1Mid = computeBondProgress(20);
  assert.equal(lv1Mid.level, 1);
  assert.equal(lv1Mid.percent, 50);
  assert.equal(lv1Mid.xpToNext, 20);

  const lv1Edge = computeBondProgress(39);
  assert.equal(lv1Edge.level, 1);
  assert.equal(lv1Edge.xpToNext, 1);

  const lv2Exact = computeBondProgress(40);
  assert.equal(lv2Exact.level, 2);
  assert.equal(lv2Exact.percent, 0);

  const floatVal = computeBondProgress(180.9);
  assert.equal(floatVal.xp, 180);
  assert.equal(floatVal.level, 4);

  const beforeMax = computeBondProgress(1199);
  assert.equal(beforeMax.level, 9);
  assert.equal(beforeMax.isMaxLevel, false);
  assert.equal(beforeMax.xpToNext, 1);

  const maxExact = computeBondProgress(1200);
  assert.equal(maxExact.level, 10);
  assert.equal(maxExact.title, '黑墙灵魂共振搭档');
  assert.equal(maxExact.isMaxLevel, true);
  assert.equal(maxExact.percent, 100);
  assert.equal(maxExact.xpToNext, 0);

  const overflow = computeBondProgress(999999);
  assert.equal(overflow.level, 10);
  assert.equal(overflow.percent, 100);
  assert.equal(overflow.isMaxLevel, true);
});

test('3. 羁绊配饰解锁门禁验证（none/Lv.1, goggles/Lv.2, halo/Lv.4, crown/Lv.6, wings/Lv.8）', () => {
  assert.deepEqual(
    BOND_ACCESSORIES.map((a) => [a.id, a.unlockLevel]),
    [
      ['none', 1],
      ['goggles', 2],
      ['halo', 4],
      ['crown', 6],
      ['wings', 8],
    ]
  );

  assert.equal(isAccessoryUnlocked('none', 1), true);
  assert.equal(isAccessoryUnlocked('goggles', 1), false);
  assert.equal(isAccessoryUnlocked('goggles', 2), true);
  assert.equal(isAccessoryUnlocked('halo', 3), false);
  assert.equal(isAccessoryUnlocked('halo', 4), true);
  assert.equal(isAccessoryUnlocked('crown', 5), false);
  assert.equal(isAccessoryUnlocked('crown', 6), true);
  assert.equal(isAccessoryUnlocked('wings', 7), false);
  assert.equal(isAccessoryUnlocked('wings', 8), true);
  assert.equal(isAccessoryUnlocked('wings', 10), true);
  assert.equal(isAccessoryUnlocked('unknown-item', 10), false);

  assert.deepEqual(
    getUnlockedAccessories(1).map((a) => a.id),
    ['none']
  );
  assert.deepEqual(
    getUnlockedAccessories(5).map((a) => a.id),
    ['none', 'goggles', 'halo']
  );
  assert.deepEqual(
    getUnlockedAccessories(8).map((a) => a.id),
    ['none', 'goggles', 'halo', 'crown', 'wings']
  );

  assert.equal(getAccessoryById('non-existent').id, 'none');
  assert.equal(getCharacterById('non-existent').id, 'neko');
});

test('4. 5 位伙伴三身份问候文案不回归与 14 套动作完整性', () => {
  assert.equal(BUILTIN_ACTIONS.length, 14, '应完整保留 14 套内置桌宠动作');
  assert.ok(PET_REWARD_PRESETS.achievement.xp >= 10 && PET_REWARD_PRESETS.achievement.snacks >= 1);
  assert.ok(PET_REWARD_PRESETS.pomodoro.xp >= 10 && PET_REWARD_PRESETS.pomodoro.snacks >= 1);
  assert.ok(PET_REWARD_PRESETS.todo.xp >= 10 && PET_REWARD_PRESETS.todo.snacks >= 1);
  assert.ok(PET_REWARD_PRESETS.spark.xp >= 10 && PET_REWARD_PRESETS.spark.snacks >= 1);

  assert.equal(resolvePetAudience(null), 'guest');
  assert.equal(resolvePetAudience({ id: 2, role: 'user', is_guest: 1 }), 'guest');
  assert.equal(resolvePetAudience({ id: 3, role: 'user', is_guest: 0 }), 'user');
  assert.equal(resolvePetAudience({ id: 1, role: 'admin', is_guest: 0 }), 'admin');

  for (const charId of EXPECTED_CHARACTERS) {
    for (let i = 0; i < 8; i += 1) {
      const guestWorks = pickRouteGreeting('works', null, charId);
      assert.ok(guestWorks.includes('站长'), `${charId} 访客作品页文案应指代站长: ${guestWorks}`);
      assert.ok(!guestWorks.includes('你的得意造物'), `${charId} 访客不应看到「你的得意造物」`);

      const guestLounge = pickRouteGreeting('lounge', null, charId);
      assert.match(guestLounge, /锁定|门禁|正式账号/, `${charId} 未登录聊天室文案应提示门禁: ${guestLounge}`);

      const tempGuestLounge = pickRouteGreeting('lounge', { id: 8, role: 'user', is_guest: 1 }, charId);
      assert.match(tempGuestLounge, /锁定|门禁|正式账号/, `${charId} 游客聊天室文案应提示门禁: ${tempGuestLounge}`);

      const memberLounge = pickRouteGreeting('lounge', { id: 3, role: 'user', is_guest: 0 }, charId);
      assert.ok(!memberLounge.includes('锁定'), `${charId} 正式成员聊天室文案不应提示锁定: ${memberLounge}`);

      const adminHome = pickRouteGreeting('home', { id: 1, role: 'admin', is_guest: 0 }, charId);
      assert.ok(adminHome.includes('站长'), `${charId} 站长首页文案应称呼站长: ${adminHome}`);
    }
  }

  const cmds = createBuiltinCommands({
    isAmbientPlaying: () => false,
    getCurrentAmbientScene: () => 'rain',
    toggleAmbientPlay: async () => true,
    cycleAmbientScene: async () => 'synth',
  });
  const cmdIds = cmds.map((c) => c.id);
  for (const required of ['laser-game', 'music-toggle', 'roll-dice', 'random-spark', 'toggle-quiet', 'dock-pet', 'hide-24h']) {
    assert.ok(cmdIds.includes(required), `createBuiltinCommands 应包含指令: ${required}`);
  }
});

test('5. window.CyberPet 扩展 API、站内联动派发点与双主题/降级样式静态契约', () => {
  const indexSrc = fs.readFileSync(path.join(PROJECT_ROOT, 'public/js/modules/pet/index.js'), 'utf8');
  const cssSrc = fs.readFileSync(path.join(PROJECT_ROOT, 'public/css/modules/pet.css'), 'utf8');
  const arcadeBridgeSrc = fs.readFileSync(path.join(PROJECT_ROOT, 'public/js/modules/arcade-bridge.js'), 'utf8');
  const todosSrc = fs.readFileSync(path.join(PROJECT_ROOT, 'public/js/modules/todos.js'), 'utf8');
  const sparksSrc = fs.readFileSync(path.join(PROJECT_ROOT, 'public/js/modules/sparks.js'), 'utf8');

  // window.CyberPet 新老 API 完整暴露
  for (const apiName of [
    'registerAction',
    'registerCommand',
    'registerSkin',
    'playAction',
    'say',
    'setSkin',
    'setCharacter',
    'getCharacter',
    'listCharacters',
    'setAccessory',
    'getAccessory',
    'listAccessories',
    'getBondState',
    'awardBond',
    'feedSnack',
    'claimDailyBonus',
    'startLaserGame',
    'stopLaserGame',
    'setDocked',
    'show',
    'hideForHours',
    'avoidNow',
    'listActions',
    'listCommands',
    'listSkins',
  ]) {
    assert.ok(indexSrc.includes(`${apiName}:`), `window.CyberPet 应暴露 ${apiName}`);
  }

  // 核心持久化、事件监听、避让与激光小游戏守卫
  assert.ok(indexSrc.includes("STORAGE_KEY = 'neon_cyber_pet_v1'"), '应兼容既有 localStorage 键 neon_cyber_pet_v1');
  assert.ok(indexSrc.includes("addEventListener('neon:pet-reward'"), '应监听全局 neon:pet-reward 事件');
  assert.ok(indexSrc.includes('AVOID_THROTTLE_MS'), '应保留障碍避让节流');
  assert.ok(indexSrc.includes('is-edge-minimized'), '应保留全屏/模态缩边机制');
  assert.ok(indexSrc.includes('is-hidden-24h'), '应保留隐藏 24 小时机制');
  assert.ok(indexSrc.includes('finishLaserGame') && indexSrc.includes('avoidObstacles({ force: true, animate: true })'), '追逐激光结束后应自动执行障碍避让归位');

  // 站内 3 大模块轻量事件派发点检查
  assert.ok(
    arcadeBridgeSrc.includes("new CustomEvent('neon:pet-reward'") && arcadeBridgeSrc.includes("type: 'achievement'"),
    'arcade-bridge.js 应在解锁新成就时派发 achievement 奖励事件'
  );
  assert.ok(
    todosSrc.includes("new CustomEvent('neon:pet-reward'") &&
      todosSrc.includes("type: 'todo'") &&
      todosSrc.includes("type: 'pomodoro'"),
    'todos.js 应在完成待办与番茄钟时派发 todo/pomodoro 奖励事件'
  );
  assert.ok(
    sparksSrc.includes("new CustomEvent('neon:pet-reward'") && sparksSrc.includes("type: 'spark'"),
    'sparks.js 应在保存新灵感时派发 spark 奖励事件'
  );

  // CSS 双主题变量与低特效/移动端适配检查
  assert.ok(cssSrc.includes('var(--bg-1)') && cssSrc.includes('var(--fg-1)') && cssSrc.includes('var(--c-danger)'), 'pet.css 应全面使用 :root 语义变量');
  assert.ok(cssSrc.includes('html[data-fx="low"]'), 'pet.css 应适配低特效模式');
  assert.ok(cssSrc.includes('prefers-reduced-motion: reduce'), 'pet.css 应适配系统减弱动效');
  assert.ok(cssSrc.includes('.cyber-pet-laser-dot') && cssSrc.includes('.cyber-pet-laser-hud'), 'pet.css 应包含追逐激光小游戏样式');
  assert.ok(cssSrc.includes('.pet-bond-card') && cssSrc.includes('.pet-switch-grid'), 'pet.css 应包含右键菜单羁绊档案与切换器样式');
});
