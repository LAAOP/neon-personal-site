import { runHelloPipeline } from './pipelines/hello.mjs';
import { runIntelPipeline } from './pipelines/intel.mjs';
import { runIntelWeeklyPipeline } from './pipelines/intel-weekly.mjs';

const PIPELINES = {
  hello: runHelloPipeline,
  intel: runIntelPipeline,
  'intel-weekly': runIntelWeeklyPipeline,
};

function printHelp() {
  console.log(`NEON FOUNDRY Runner

用法:
  node scripts/foundry/run.mjs <pipeline> [选项]

可用流水线:
  hello          F0 冒烟流水线：生成测试 intel_card 草稿并导入站长草稿箱
  intel          F1 情报站流水线：多源抓取 -> 粗筛 -> 精读 -> 交叉核查 -> 导入草稿箱
  intel-weekly   F1 NEON 周刊流水线：汇总本周已发布情报卡生成周刊草稿

选项:
  --dry-run      干跑模式（不提交 Git 与站点；若本地 Hub 未运行则执行离线守卫与 Schema 返修冒烟）
  --limit N      限制处理的候选条数（hello 默认 3，intel 默认 40）
  --allow-paid   显式允许非 free_only 模式运行（默认严格拒绝付费模式）
  -h, --help     显示本帮助信息
`);
}

function parseCliArgs(argv) {
  const args = argv.slice(2);
  let pipeline = '';
  let dryRun = false;
  let allowPaid = false;
  let help = false;
  let limit;

  for (let i = 0; i < args.length; i += 1) {
    const a = args[i];
    if (a === '-h' || a === '--help') {
      help = true;
    } else if (a === '--dry-run') {
      dryRun = true;
    } else if (a === '--allow-paid') {
      allowPaid = true;
    } else if (a === '--limit') {
      const next = Number.parseInt(args[i + 1] || '', 10);
      if (Number.isInteger(next) && next > 0) {
        limit = next;
        i += 1;
      }
    } else if (a.startsWith('--limit=')) {
      const next = Number.parseInt(a.slice('--limit='.length), 10);
      if (Number.isInteger(next) && next > 0) {
        limit = next;
      }
    } else if (!a.startsWith('-') && !pipeline) {
      pipeline = a;
    }
  }

  return { pipeline, dryRun, allowPaid, help, limit };
}

async function main() {
  const opts = parseCliArgs(process.argv);
  if (opts.help || !opts.pipeline) {
    printHelp();
    process.exit(opts.help ? 0 : 1);
  }

  const handler = PIPELINES[opts.pipeline];
  if (!handler) {
    console.error(`[Foundry] 未知流水线 "${opts.pipeline}"，支持：${Object.keys(PIPELINES).join(', ')}`);
    process.exit(1);
  }

  try {
    await handler({
      dryRun: opts.dryRun,
      allowPaid: opts.allowPaid,
      limit: opts.limit,
    });
  } catch (err) {
    console.error(`[Foundry:${opts.pipeline}] 执行失败：${err?.message || err}`);
    process.exit(1);
  }
}

main();
