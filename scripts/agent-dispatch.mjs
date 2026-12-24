#!/usr/bin/env node
/**
 * 双引擎全自动派活与验收调度器（WorkBuddy 常驻 ACP 主力 + DSH 自动兜底）
 *
 * 特性：
 * 1. 常驻 ACP 长连接（codebuddy --acp）：只启动 1 个常驻进程，逐项任务复用长连接（每项开干净 session/new），
 *    零冷启动、支持同会话自动返修、结构化识别 401 鉴权失效。
 * 2. DSH 无头兜底（dsh --profile headless）：API Key 鉴权无短令牌过期问题，支持 401 自动故障转移。
 * 3. 自动验收 + 自动返修闭环：支持 --verify-cmd 校验与 --max-repairs 多轮自动返修、--skip-passed 断点续跑。
 *
 * 用法示例：
 *   # 单任务（自动模式：优先 WorkBuddy 常驻 ACP，遇 401 自动切 DSH 兜底）
 *   node scripts/agent-dispatch.mjs --task "为 xxx 编写测试" --verify-cmd "node --test scripts/test-xxx.mjs"
 *
 *   # 批量任务清单（JSON 文件）
 *   node scripts/agent-dispatch.mjs --manifest tasks.json --engine auto --on-auth-error fallback
 *
 *   # 仅用 WorkBuddy 免费额度（遇 401 停机等你重新 /login 后断点续跑）
 *   node scripts/agent-dispatch.mjs --manifest tasks.json --engine acp --on-auth-error stop --skip-passed
 *
 *   # 查看当前 WorkBuddy ACP 可用模型与登录态自检
 *   node scripts/agent-dispatch.mjs --check
 */
import fs from 'node:fs';
import path from 'node:path';
import readline from 'node:readline';
import { execSync, spawn, spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const SITE_DIR = path.resolve(__dirname, '..');

function parseArgs(argv) {
  const opts = {
    engine: 'auto', // auto | acp | dsh
    onAuthError: 'fallback', // fallback | stop
    model: 'deepseek-v4.1-flash',
    cwd: SITE_DIR,
    manifest: '',
    task: '',
    taskFile: '',
    verifyCmd: '',
    maxRepairs: 2,
    skipPassed: false,
    timeoutSec: 600,
    checkOnly: false,
  };
  for (let i = 0; i < argv.length; i += 1) {
    const a = argv[i];
    const next = () => argv[++i];
    if (a === '--engine') opts.engine = String(next() || 'auto').toLowerCase();
    else if (a === '--on-auth-error') opts.onAuthError = String(next() || 'fallback').toLowerCase();
    else if (a === '--model') opts.model = String(next() || '');
    else if (a === '--cwd') opts.cwd = path.resolve(String(next() || SITE_DIR));
    else if (a === '--manifest') opts.manifest = path.resolve(String(next() || ''));
    else if (a === '--task') opts.task = String(next() || '');
    else if (a === '--task-file') opts.taskFile = path.resolve(String(next() || ''));
    else if (a === '--verify-cmd') opts.verifyCmd = String(next() || '');
    else if (a === '--max-repairs') opts.maxRepairs = Math.max(0, Number.parseInt(next(), 10) || 0);
    else if (a === '--timeout-sec') opts.timeoutSec = Math.max(30, Number.parseInt(next(), 10) || 600);
    else if (a === '--skip-passed') opts.skipPassed = true;
    else if (a === '--check') opts.checkOnly = true;
    else if (a === '-h' || a === '--help') {
      console.log(`Usage: node scripts/agent-dispatch.mjs [options]
  --check                      自检 WorkBuddy 常驻 ACP（含可用模型与登录态）与 DSH 状态
  --engine <auto|acp|dsh>      引擎策略（默认 auto：先 WorkBuddy 常驻 ACP，遇 401 切 DSH）
  --on-auth-error <fallback|stop>  遇 401 时的处理（默认 fallback；纯吃免费额度用 stop）
  --model <modelId>            WorkBuddy ACP 模型 ID（默认 deepseek-v4.1-flash）
  --task <text>                单条任务指令
  --task-file <path>           从 UTF-8 文件读取单条任务指令
  --manifest <jsonPath>        批量任务 JSON：[{ id, prompt|promptFile, verifyCmd?, allowedPrefixes? }]
  --verify-cmd <cmd>           单任务完成后的自动验收命令（exit 0 即通过）
  --max-repairs <n>            验收失败后自动返修上限（默认 2）
  --skip-passed                执行前先跑验收命令，已通过则直接跳过（断点续跑）
  --timeout-sec <sec>          单次调用超时秒数（默认 600）
  --cwd <dir>                  工作目录（默认 personal-site 根目录）`);
      process.exit(0);
    }
  }
  return opts;
}

function readWindowsUserEnv(name) {
  if (process.platform !== 'win32') return process.env[name] || '';
  if (process.env[name]) return process.env[name];
  try {
    const out = execSync(
      `powershell -NoProfile -Command "[Environment]::GetEnvironmentVariable('${name}','User')"`,
      { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }
    ).trim();
    return out;
  } catch {
    return '';
  }
}

function locateCodeBuddyEntry() {
  // 1. 优先查全局已安装路径或环境变量覆盖
  if (process.env.CODEBUDDY_BIN && fs.existsSync(process.env.CODEBUDDY_BIN)) {
    return { type: 'node-script', path: process.env.CODEBUDDY_BIN };
  }
  const localAppData = process.env.LOCALAPPDATA || '';
  const appData = process.env.APPDATA || '';
  const candidates = [
    path.join(appData, 'npm', 'node_modules', '@tencent-ai', 'codebuddy-code', 'bin', 'codebuddy'),
    'C:\\zsh\\Develop\\nodejs\\node_modules\\@tencent-ai\\codebuddy-code\\bin\\codebuddy',
  ];
  for (const c of candidates) {
    if (fs.existsSync(c)) return { type: 'node-script', path: c };
  }
  // 2. 扫描 npm _npx 缓存中最新的 @tencent-ai/codebuddy-code
  const npxRoot = path.join(localAppData, 'npm-cache', '_npx');
  if (fs.existsSync(npxRoot)) {
    const found = [];
    for (const d of fs.readdirSync(npxRoot, { withFileTypes: true })) {
      if (!d.isDirectory()) continue;
      const bin = path.join(npxRoot, d.name, 'node_modules', '@tencent-ai', 'codebuddy-code', 'bin', 'codebuddy');
      if (fs.existsSync(bin)) {
        found.push({ bin, mtime: fs.statSync(bin).mtimeMs });
      }
    }
    found.sort((a, b) => b.mtime - a.mtime);
    if (found.length) return { type: 'node-script', path: found[0].bin };
  }
  return null;
}

function locateDshCmd() {
  if (process.env.DSH_BIN && fs.existsSync(process.env.DSH_BIN)) return process.env.DSH_BIN;
  const localAppData = process.env.LOCALAPPDATA || '';
  const bundled = path.join(localAppData, 'Programs', 'DeepSeek Harness', 'resources', 'runtime', 'cli', 'bin', 'dsh.cmd');
  if (fs.existsSync(bundled)) return bundled;
  return 'dsh';
}

function buildChildEnv(extra = {}) {
  const nodeDir = path.dirname(process.execPath);
  const env = {
    ...process.env,
    PATH: `${nodeDir}${path.delimiter}${process.env.PATH || ''}`,
    CODEBUDDY_SKIP_GIT_BASH_CHECK: '1',
    NO_PROXY: 'copilot.tencent.com,*.tencent.com,127.0.0.1,localhost',
    no_proxy: 'copilot.tencent.com,*.tencent.com,127.0.0.1,localhost',
    ...extra,
  };
  if (!env.DEEPSEEK_API_KEY) {
    const userKey = readWindowsUserEnv('DEEPSEEK_API_KEY');
    if (userKey) env.DEEPSEEK_API_KEY = userKey;
  }
  return env;
}

class AuthRequiredError extends Error {
  constructor(message, raw) {
    super(message);
    this.name = 'AuthRequiredError';
    this.isAuthError = true;
    this.raw = raw;
  }
}

/**
 * WorkBuddy / CodeBuddy 常驻 ACP 客户端（单进程长连接，支持多任务复用与同会话返修）
 */
class ResidentAcpClient {
  constructor({ cwd, model, timeoutMs }) {
    this.cwd = cwd;
    this.model = model;
    this.timeoutMs = timeoutMs;
    this.child = null;
    this.rl = null;
    this.pending = new Map();
    this.nextId = 1;
    this.alive = false;
    this.initResult = null;
    this.availableModels = [];
    this.lastTextChunks = [];
  }

  async start() {
    if (this.alive && this.child) return;
    const entry = locateCodeBuddyEntry();
    if (!entry) {
      throw new Error('未找到 @tencent-ai/codebuddy-code，请先运行 npx @tencent-ai/codebuddy-code 完成安装与登录');
    }
    const args = [entry.path, '--acp', '-y', '--permission-mode', 'bypassPermissions'];
    if (this.model) args.push('--model', this.model);

    this.child = spawn(process.execPath, args, {
      cwd: this.cwd,
      env: buildChildEnv(),
      stdio: ['pipe', 'pipe', 'pipe'],
    });
    this.alive = true;

    this.child.on('exit', (code, signal) => {
      this.alive = false;
      for (const [, p] of this.pending) {
        p.reject(new Error(`ACP 常驻进程意外退出 (code=${code}, signal=${signal})`));
      }
      this.pending.clear();
    });

    this.child.stderr.on('data', (d) => {
      const s = d.toString().trim();
      if (s && !s.includes('Git Bash not detected')) {
        console.error(`[ACP stderr] ${s.slice(0, 300)}`);
      }
    });

    this.rl = readline.createInterface({ input: this.child.stdout });
    this.rl.on('line', (line) => this.#handleLine(line));

    this.initResult = await this.#sendRpc(
      'initialize',
      {
        protocolVersion: 1,
        clientCapabilities: {},
        clientInfo: { name: 'personal-site-agent-dispatch', version: '1.0.0' },
      },
      30000
    );
  }

  #handleLine(line) {
    const trimmed = line.trim();
    if (!trimmed) return;
    let obj;
    try {
      obj = JSON.parse(trimmed);
    } catch {
      return;
    }

    // RPC 响应
    if (obj.id !== undefined && this.pending.has(obj.id)) {
      const p = this.pending.get(obj.id);
      this.pending.delete(obj.id);
      if (obj.error) {
        const errData = obj.error.data || {};
        const msg = obj.error.message || JSON.stringify(obj.error);
        if (errData.statusCode === 401 || errData.category === 'auth' || /401|Authentication required/i.test(msg)) {
          p.reject(new AuthRequiredError(`WorkBuddy ACP 401 鉴权失效: ${errData.details || msg}`, obj.error));
        } else {
          p.reject(new Error(`ACP RPC Error (${obj.error.code}): ${msg}`));
        }
      } else {
        p.resolve(obj.result);
      }
      return;
    }

    // 服务端反向权限确认请求：在全自动模式下自动选择 allow
    if (obj.id !== undefined && obj.method === 'session/request_permission') {
      const options = obj.params?.options || [];
      const allow = options.find((o) => o.kind === 'allow_always' || o.kind === 'allow_once') || options[0];
      try {
        this.child?.stdin.write(
          JSON.stringify({
            jsonrpc: '2.0',
            id: obj.id,
            result: { outcome: { outcome: 'selected', optionId: allow?.optionId || 'allow' } },
          }) + '\n'
        );
      } catch {
        // ignore
      }
      return;
    }

    // 流式进度通知（收到任何流式事件均刷新活动心跳，避免长文件流式写入被误杀）
    if (obj.method === 'session/update') {
      for (const [, p] of this.pending) {
        if (typeof p.touch === 'function') p.touch();
      }
      const upd = obj.params?.update || {};
      if (upd.sessionUpdate === 'agent_message_chunk' && upd.content?.type === 'text') {
        this.lastTextChunks.push(upd.content.text || '');
      } else if (upd.sessionUpdate === 'tool_call') {
        const title = upd.title || upd.toolCallId || 'tool';
        console.log(`  [ACP tool] ${title}`);
      }
    }
  }

  #sendRpc(method, params, timeoutMs = this.timeoutMs) {
    if (!this.alive || !this.child) {
      return Promise.reject(new Error('ACP 常驻进程未运行'));
    }
    const id = this.nextId++;
    const payload = JSON.stringify({ jsonrpc: '2.0', id, method, params }) + '\n';
    const hardCapMs = Math.max(timeoutMs * 2, 1200000);
    return new Promise((resolve, reject) => {
      let idleTimer = null;
      const fail = (reason) => {
        if (!this.pending.has(id)) return;
        this.pending.delete(id);
        clearTimeout(idleTimer);
        clearTimeout(hardTimer);
        reject(new Error(reason));
      };
      const resetIdle = () => {
        clearTimeout(idleTimer);
        idleTimer = setTimeout(() => fail(`ACP ${method} 无流式响应超时 (${Math.round(timeoutMs / 1000)}s)`), timeoutMs);
      };
      const hardTimer = setTimeout(() => fail(`ACP ${method} 总时长超时 (${Math.round(hardCapMs / 1000)}s)`), hardCapMs);
      resetIdle();
      this.pending.set(id, {
        touch: resetIdle,
        resolve: (v) => {
          clearTimeout(idleTimer);
          clearTimeout(hardTimer);
          resolve(v);
        },
        reject: (e) => {
          clearTimeout(idleTimer);
          clearTimeout(hardTimer);
          reject(e);
        },
      });
      this.child.stdin.write(payload);
    });
  }

  async createSession() {
    const res = await this.#sendRpc('session/new', { cwd: this.cwd, mcpServers: [] }, 30000);
    if (Array.isArray(res?.models?.availableModels)) {
      this.availableModels = res.models.availableModels;
    }
    // 若支持切换指定模型且当前默认不是目标模型，显式切换
    if (this.model && res?.sessionId && res?.models?.currentModelId && res.models.currentModelId !== this.model) {
      const hasTarget = this.availableModels.some((m) => m.modelId === this.model);
      if (hasTarget) {
        try {
          await this.#sendRpc('session/set_model', { sessionId: res.sessionId, modelId: this.model }, 15000);
        } catch {
          // 部分版本已通过 --model 生效，忽略即可
        }
      }
    }
    return res.sessionId;
  }

  async prompt(sessionId, text) {
    this.lastTextChunks = [];
    const res = await this.#sendRpc(
      'session/prompt',
      { sessionId, prompt: [{ type: 'text', text }] },
      this.timeoutMs
    );
    return { stopReason: res?.stopReason || 'end_turn', text: this.lastTextChunks.join('').trim() };
  }

  close() {
    this.alive = false;
    try {
      this.rl?.close();
    } catch {
      // ignore
    }
    try {
      this.child?.kill();
    } catch {
      // ignore
    }
    this.child = null;
  }
}

/**
 * DSH 无头执行器（API Key 长期有效，永不 20 分钟掉登录）
 */
function runDshTask({ cwd, promptText, timeoutMs, sessionId = '' }) {
  const dshBin = locateDshCmd();
  const args = [
    '--profile',
    'headless',
    '--permission-mode',
    'workspace-write',
    '--approval-policy',
    'never',
  ];
  if (sessionId) args.push('--session-id', sessionId);
  args.push('-'); // 从 stdin 读取任务文本，彻底规避 Windows 命令行引号转义与长度限制

  const isCmd = dshBin.toLowerCase().endsWith('.cmd') || dshBin === 'dsh';
  const res = spawnSync(isCmd ? 'cmd.exe' : dshBin, isCmd ? ['/c', dshBin, ...args] : args, {
    cwd,
    env: buildChildEnv(),
    input: promptText,
    encoding: 'utf8',
    timeout: timeoutMs,
    maxBuffer: 16 * 1024 * 1024,
  });

  if (res.error) throw res.error;
  const combined = `${res.stdout || ''}\n${res.stderr || ''}`.trim();
  if (res.status !== 0) {
    throw new Error(`DSH 执行失败 (exit=${res.status}): ${combined.slice(0, 600)}`);
  }
  return { text: (res.stdout || '').trim() };
}

function runVerifyCommand(cmd, cwd) {
  if (!cmd) return { ok: true, output: '(未配置验收命令，跳过)' };
  const res = spawnSync(cmd, {
    cwd,
    env: buildChildEnv(),
    shell: true,
    encoding: 'utf8',
    timeout: 180000,
    maxBuffer: 8 * 1024 * 1024,
  });
  const output = `${res.stdout || ''}\n${res.stderr || ''}`.trim();
  return { ok: res.status === 0, exitCode: res.status, output };
}

function getGitDirtyFiles(cwd) {
  const res = spawnSync('git', ['status', '--porcelain'], { cwd, encoding: 'utf8' });
  if (res.status !== 0) return new Set();
  return new Set(
    (res.stdout || '')
      .split(/\r?\n/)
      .filter(Boolean)
      .map((line) => line.slice(3).trim().replace(/\\/g, '/'))
  );
}

async function runHealthCheck(opts) {
  console.log('=== 1. 检查 WorkBuddy 常驻 ACP 协议 ===');
  const acp = new ResidentAcpClient({ cwd: opts.cwd, model: opts.model, timeoutMs: 30000 });
  let acpAuthOk = false;
  try {
    await acp.start();
    const sid = await acp.createSession();
    const freeModels = acp.availableModels
      .filter((m) => /x0\.00|free/i.test(`${m.modelId} ${m.description || ''}`))
      .map((m) => `${m.modelId} (${m.description || 'free'})`);
    console.log(`[ACP] 常驻握手成功 | sessionId=${sid} | 可用模型=${acp.availableModels.length}个`);
    if (freeModels.length) console.log(`[ACP] 零积分模型: ${freeModels.join(', ')}`);
    const hasTarget = acp.availableModels.some((m) => m.modelId === opts.model);
    console.log(`[ACP] 目标模型 ${opts.model}: ${hasTarget ? '可用' : '不在列表（将用默认模型）'}`);
    const reply = await acp.prompt(sid, 'Reply with ONLY the word OK');
    console.log(`[ACP] 鉴权实测通过! 回复: ${reply.text.slice(0, 80)}`);
    acpAuthOk = true;
  } catch (err) {
    if (err.isAuthError) {
      console.log(`[ACP] 协议正常但当前登录态已过期 (401)：请先退出 WorkBuddy 桌面端并在 codebuddy TUI 执行 /logout 再 /login`);
    } else {
      console.log(`[ACP] 检查异常: ${err.message}`);
    }
  } finally {
    acp.close();
  }

  console.log('\n=== 2. 检查 DSH 无头兜底引擎 ===');
  let dshOk = false;
  try {
    const out = runDshTask({ cwd: opts.cwd, promptText: 'Reply with ONLY the word OK', timeoutMs: 45000 });
    console.log(`[DSH] 无头调用通过! 回复: ${out.text.slice(0, 80)}`);
    dshOk = true;
  } catch (err) {
    console.log(`[DSH] 检查失败: ${err.message}`);
  }

  console.log(`\n[SUMMARY] WorkBuddy常驻ACP=${acpAuthOk ? 'READY' : 'NEED_LOGIN'} | DSH无头兜底=${dshOk ? 'READY' : 'FAILED'}`);
  process.exit(acpAuthOk || dshOk ? 0 : 1);
}

function loadTasks(opts) {
  if (opts.manifest) {
    const raw = JSON.parse(fs.readFileSync(opts.manifest, 'utf8'));
    if (!Array.isArray(raw) || raw.length === 0) throw new Error('manifest 必须是非空任务数组');
    return raw.map((t, idx) => ({
      id: String(t.id || `task-${idx + 1}`),
      prompt: t.promptFile ? fs.readFileSync(path.resolve(path.dirname(opts.manifest), t.promptFile), 'utf8') : String(t.prompt || ''),
      verifyCmd: t.verifyCmd || opts.verifyCmd || '',
      allowedPrefixes: Array.isArray(t.allowedPrefixes) ? t.allowedPrefixes : [],
    }));
  }
  const prompt = opts.taskFile ? fs.readFileSync(opts.taskFile, 'utf8') : opts.task;
  if (!prompt.trim()) {
    throw new Error('请提供 --task、--task-file、--manifest 或 --check');
  }
  return [{ id: 'single-task', prompt, verifyCmd: opts.verifyCmd, allowedPrefixes: [] }];
}

async function main() {
  const opts = parseArgs(process.argv.slice(2));
  if (opts.checkOnly) {
    await runHealthCheck(opts);
    return;
  }

  const tasks = loadTasks(opts);
  const timeoutMs = opts.timeoutSec * 1000;
  let activeEngine = opts.engine === 'dsh' ? 'dsh' : 'acp';
  let acp = null;

  if (activeEngine === 'acp') {
    acp = new ResidentAcpClient({ cwd: opts.cwd, model: opts.model, timeoutMs });
    try {
      await acp.start();
      console.log(`[DISPATCH] WorkBuddy 常驻 ACP 已就绪 (model=${opts.model})`);
    } catch (err) {
      if (opts.engine === 'auto' && opts.onAuthError === 'fallback') {
        console.warn(`[DISPATCH] ACP 启动失败 (${err.message})，自动切换至 DSH 引擎`);
        activeEngine = 'dsh';
      } else {
        throw err;
      }
    }
  }

  const results = [];
  try {
    for (const task of tasks) {
      console.log(`\n==================================================`);
      console.log(`[TASK] ${task.id} | engine=${activeEngine}`);

      if (opts.skipPassed && task.verifyCmd) {
        const pre = runVerifyCommand(task.verifyCmd, opts.cwd);
        if (pre.ok) {
          console.log(`[SKIP] ${task.id} 已通过验收命令，自动跳过`);
          results.push({ id: task.id, status: 'skipped', engine: 'none' });
          continue;
        }
      }

      const dirtyBefore = getGitDirtyFiles(opts.cwd);
      let acpSessionId = '';
      let usedEngine = activeEngine;

      const executePrompt = async (text) => {
        if (activeEngine === 'acp') {
          try {
            if (!acpSessionId) acpSessionId = await acp.createSession();
            usedEngine = 'acp';
            return await acp.prompt(acpSessionId, text);
          } catch (err) {
            if (err.isAuthError) {
              console.warn(`[AUTH-401] ${err.message}`);
              if (opts.engine === 'auto' && opts.onAuthError === 'fallback') {
                console.warn(`[FALLBACK] 自动切换至 DSH 无头引擎接力完成任务 ${task.id} 及后续任务！`);
                acp?.close();
                activeEngine = 'dsh';
                usedEngine = 'dsh';
                return runDshTask({ cwd: opts.cwd, promptText: text, timeoutMs });
              }
              throw err;
            }
            throw err;
          }
        }
        usedEngine = 'dsh';
        return runDshTask({ cwd: opts.cwd, promptText: text, timeoutMs });
      };

      const firstReply = await executePrompt(task.prompt);
      if (firstReply.text) {
        console.log(`[REPLY/${usedEngine}] ${firstReply.text.slice(0, 260)}`);
      }

      // 范围越界检查
      if (task.allowedPrefixes.length > 0) {
        const dirtyAfter = getGitDirtyFiles(opts.cwd);
        const newlyTouched = [...dirtyAfter].filter((f) => !dirtyBefore.has(f));
        const outOfScope = newlyTouched.filter(
          (f) => !task.allowedPrefixes.some((prefix) => f.startsWith(prefix.replace(/\\/g, '/')))
        );
        if (outOfScope.length) {
          console.warn(`[SCOPE WARN] 检测到白名单之外的改动: ${outOfScope.join(', ')}`);
        }
      }

      // 自动验收与同会话返修闭环
      let verified = runVerifyCommand(task.verifyCmd, opts.cwd);
      let repairs = 0;
      while (!verified.ok && repairs < opts.maxRepairs) {
        repairs += 1;
        console.log(`[REPAIR ${repairs}/${opts.maxRepairs}] ${task.id} 验收未通过，回传报错清单自动返修...`);
        const repairPrompt = `刚才的任务未能通过自动验收命令（${task.verifyCmd}），请根据以下精确报错信息直接修复问题（不要改动无关文件）：\n\n${verified.output.slice(0, 4000)}`;
        await executePrompt(repairPrompt);
        verified = runVerifyCommand(task.verifyCmd, opts.cwd);
      }

      console.log(`[VERIFY] ${task.id} => ${verified.ok ? 'PASS' : 'FAIL'} (engine=${usedEngine}, repairs=${repairs})`);
      if (!verified.ok) {
        console.error(verified.output.slice(0, 1500));
      }
      results.push({ id: task.id, status: verified.ok ? 'passed' : 'failed', engine: usedEngine, repairs });
    }
  } finally {
    acp?.close();
  }

  console.log('\n================ DISPATCH SUMMARY ================');
  for (const r of results) {
    console.log(`- ${r.id}: ${r.status.toUpperCase()} (engine=${r.engine}${r.repairs ? `, repairs=${r.repairs}` : ''})`);
  }
  const anyFailed = results.some((r) => r.status === 'failed');
  process.exit(anyFailed ? 1 : 0);
}

main().catch((err) => {
  console.error(`[DISPATCH FATAL] ${err.message}`);
  process.exit(err.isAuthError ? 41 : 1);
});
