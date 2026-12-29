import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const LIB_DIR = path.dirname(fileURLToPath(import.meta.url));
export const PERSONAL_SITE_ROOT = path.resolve(LIB_DIR, '../../..');

export function resolveFoundryDataDir(env = process.env) {
  const custom = String(env?.FOUNDRY_DATA_DIR || env?.foundryDataDir || process.env.FOUNDRY_DATA_DIR || '').trim();
  if (custom) {
    return path.isAbsolute(custom) ? custom : path.resolve(PERSONAL_SITE_ROOT, custom);
  }
  return path.resolve(PERSONAL_SITE_ROOT, '..', 'neon-foundry-data');
}

function runGit(cwd, args) {
  return execFileSync('git', args, {
    cwd,
    encoding: 'utf8',
    stdio: ['ignore', 'pipe', 'pipe'],
  }).trim();
}

/**
 * 确保独立本地 Git 资产库存在且无任何公开 remote
 */
export function ensureFoundryRepo(dataDir = resolveFoundryDataDir()) {
  fs.mkdirSync(dataDir, { recursive: true });
  const gitDir = path.join(dataDir, '.git');

  if (!fs.existsSync(gitDir)) {
    runGit(dataDir, ['init']);
  }

  // 铁律：严禁配置任何公开 remote
  const remotes = runGit(dataDir, ['remote']);
  if (remotes) {
    throw new Error(`安全拒绝：neon-foundry-data 禁止配置任何 Git remote（检测到: ${remotes}）`);
  }

  try {
    runGit(dataDir, ['config', '--get', 'user.name']);
  } catch {
    runGit(dataDir, ['config', 'user.name', 'NEON Foundry']);
  }
  try {
    runGit(dataDir, ['config', '--get', 'user.email']);
  } catch {
    runGit(dataDir, ['config', 'user.email', 'foundry@localhost.invalid']);
  }

  const readmePath = path.join(dataDir, 'README.md');
  if (!fs.existsSync(readmePath)) {
    fs.writeFileSync(
      readmePath,
      [
        '# NEON FOUNDRY · 本地私有产出资产库',
        '',
        '本仓库仅用于本机归档 NEON FOUNDRY 各流水线原始抓取（`raw.jsonl`）、结构化产出（`cards.jsonl`）与运行报告（`run-report.json`）。',
        '',
        '> 安全约束：严禁添加任何公开 Git remote 或推送到公共代码托管平台。',
        '',
      ].join('\n'),
      'utf8'
    );
    runGit(dataDir, ['add', 'README.md']);
    runGit(dataDir, ['commit', '-m', 'chore(foundry): initialize local neon-foundry-data repository']);
  }

  return dataDir;
}

export function formatShanghaiDate(date = new Date()) {
  return new Date(date.getTime() + 8 * 3600 * 1000).toISOString().slice(0, 10);
}

export function archivePipelineRun({
  dataDir = resolveFoundryDataDir(),
  pipeline,
  dateStr = formatShanghaiDate(),
  rawItems = [],
  cards = [],
  report = {},
}) {
  ensureFoundryRepo(dataDir);
  const relDir = path.join(pipeline, dateStr);
  const targetDir = path.join(dataDir, relDir);
  fs.mkdirSync(targetDir, { recursive: true });

  const toJsonl = (arr) => (arr.length ? `${arr.map((x) => JSON.stringify(x)).join('\n')}\n` : '');
  fs.writeFileSync(path.join(targetDir, 'raw.jsonl'), toJsonl(rawItems), 'utf8');
  fs.writeFileSync(path.join(targetDir, 'cards.jsonl'), toJsonl(cards), 'utf8');
  fs.writeFileSync(path.join(targetDir, 'run-report.json'), `${JSON.stringify(report, null, 2)}\n`, 'utf8');

  runGit(dataDir, ['add', relDir]);
  const statusOut = runGit(dataDir, ['status', '--porcelain', '--', relDir]);
  let committed = false;
  if (statusOut) {
    const msg = `foundry(${pipeline}): ${dateStr} (${cards.length} cards, ${rawItems.length} raw)`;
    runGit(dataDir, ['commit', '-m', msg]);
    committed = true;
  }

  return {
    targetDir,
    committed,
  };
}

export function loadHistoricalDedupeKeys({ dataDir = resolveFoundryDataDir(), pipeline = 'intel' } = {}) {
  const keys = new Set();
  const pipeDir = path.join(dataDir, pipeline);
  if (!fs.existsSync(pipeDir)) return keys;

  const entries = fs.readdirSync(pipeDir, { withFileTypes: true });
  for (const ent of entries) {
    if (!ent.isDirectory()) continue;
    const cardsFile = path.join(pipeDir, ent.name, 'cards.jsonl');
    if (!fs.existsSync(cardsFile)) continue;
    const lines = fs.readFileSync(cardsFile, 'utf8').split(/\r?\n/);
    for (const line of lines) {
      if (!line.trim()) continue;
      try {
        const obj = JSON.parse(line);
        if (obj?.dedupe_key) keys.add(String(obj.dedupe_key));
        if (obj?.payload?.source_url) keys.add(String(obj.payload.source_url));
      } catch {
        // ignore corrupt line
      }
    }
  }
  return keys;
}
