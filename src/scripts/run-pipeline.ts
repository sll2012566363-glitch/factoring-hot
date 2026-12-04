/**
 * 全链路爬虫管道：fetch → pre-filter → enrich → score → reconcile → cluster
 * 用于 cron 定时调用或手动一键运行
 */
import { spawn } from 'child_process';
import os from 'os';
import path from 'path';
import { createClient } from '@supabase/supabase-js';
import { keepProcessAlive } from '../lib/keep-process-alive';
import { disabledPurposes, fetchAiControls, PURPOSE_LABELS, type SwitchablePurpose } from '../lib/ai-controls';
import { applyControlsToEnv } from '../lib/ai-controls-env';
import { applyAiModelToEnv, fetchActiveAiModel } from '../lib/ai-models-config';
import { AI_USAGE_FILE_ENV, readAiUsageFile, resetAiUsageFile, type AiUsageTotals } from '../lib/ai-budget';

const SCRIPTS_DIR = path.dirname(new URL(import.meta.url).pathname);
const ROOT_DIR = path.resolve(SCRIPTS_DIR, '..', '..');

// 扩容信源后，预筛 696 篇实测 555s、评分 40+ 篇（25-43s/请求）都会逼近
// 10 分钟——攒批/补评场景直接超时被杀。放宽到 20 分钟；增量轮次仍在
// 分钟级完成，只有一次性追 backlog 时才会用到余量。
const STEP_TIMEOUT_MS = 1_200_000; // 20 min per step

const supabase = createClient(
  process.env.NEXT_PUBLIC_SUPABASE_URL!,
  process.env.SUPABASE_SERVICE_ROLE_KEY!,
);

interface RunRecord {
  phase: string;
  // degraded = 步骤跑完了、数据也落了库，但外部依赖（模型）没参与。
  // 它既不是成功也不是失败：必须单独记，否则模型挂掉两周没人发现。
  exit: 'ok' | 'failed' | 'timeout' | 'degraded';
  duration_s: number;
}

/** 本轮被后台关掉、因而没调模型的用途。和 degraded 分开记：一个是故障，一个是主动刹车。 */
let aiDisabled: SwitchablePurpose[] = [];

/**
 * 取命令行参数值，`--flag=value` 与 `--flag value` 两种写法都认。
 * 早期脚本只用 includes() 判断布尔开关，加参数的选项必须走这里，
 * 否则 `--interval 600` 里的 600 会被当成一个独立标志。
 */
function argValue(flag: string): string | undefined {
  const withEq = process.argv.find(arg => arg.startsWith(`${flag}=`));
  if (withEq) return withEq.slice(flag.length + 1);
  const index = process.argv.indexOf(flag);
  return index >= 0 ? process.argv[index + 1] : undefined;
}

const sleep = (ms: number) => new Promise(resolve => setTimeout(resolve, ms));

/** Persist metrics; monitoring failures must not look like successful runs. */
async function recordRun(
  phase: string,
  mode: string,
  steps: RunRecord[],
  allOk: boolean,
  ai?: AiUsageTotals | null,
) {
  if (!process.env.NEXT_PUBLIC_SUPABASE_URL || !process.env.SUPABASE_SERVICE_ROLE_KEY) return;
    const degradedSteps = steps.filter(s => s.exit === 'degraded').map(s => s.phase);
    // 只在这一轮真的调过模型（或明确因超预算而拒调）时才写 ai 字段：
    // 补一个全零的 ai 对象会让「今天用了多少」的均值被空轮次稀释。
    const aiMetrics = ai && (ai.calls > 0 || ai.budgetExceeded)
      ? {
          calls: ai.calls,
          failures: ai.failures,
          tokens_in: ai.tokensIn,
          tokens_out: ai.tokensOut,
          total_tokens: ai.totalTokens,
          model: ai.model,
          budget_exceeded: ai.budgetExceeded,
          // 下面几项是「ai_calls 表建不起来时的替代数据源」：后台 AI 运营页
          // 没有逐次调用明细，就靠这些按用途/按模型的汇总还原调用量、失败率
          // 与延迟。字段名保持下划线，跟 metrics 里其它字段一致。
          by_purpose: ai.byPurpose.map(p => ({
            purpose: p.purpose,
            calls: p.calls,
            failures: p.failures,
            tokens_in: p.tokensIn,
            tokens_out: p.tokensOut,
            latency_ms_total: Math.round(p.latencyMsTotal),
            latency_ms_max: Math.round(p.latencyMsMax),
            samples: p.samples,
          })),
          by_model: ai.byModel.map(m => ({
            model: m.model,
            calls: m.calls,
            failures: m.failures,
            tokens_in: m.tokensIn,
            tokens_out: m.tokensOut,
            latency_ms_total: Math.round(m.latencyMsTotal),
            samples: m.samples,
          })),
          latency_ms_total: Math.round(ai.latencyMsTotal),
          latency_ms_max: Math.round(ai.latencyMsMax),
          latency_samples: ai.latencySamples,
          failures_detail: ai.failuresDetail,
        }
      : null;
    const { error } = await supabase.from('pipeline_runs').insert({
      status: allOk ? 'finished' : 'failed',
      trigger: mode,
      started_at: new Date(Date.now() - steps.reduce((sum, step) => sum + step.duration_s, 0) * 1000).toISOString(),
      finished_at: new Date().toISOString(),
      metrics: {
        pipeline_version: 2,
        steps_ok: steps.filter(s => s.exit === 'ok').length,
        steps_total: steps.length,
        degraded: degradedSteps.length > 0,
        degraded_steps: degradedSteps,
        ai_disabled: aiDisabled,
        ...(aiMetrics ? { ai: aiMetrics } : {}),
      },
      step_results: steps,
    });
    if (error) throw new Error(`Pipeline metrics could not be saved: ${error.message}`);
}

/**
 * 运行单个管道步骤。
 *
 * 用 spawn + detached（自成进程组）替代 execSync：execSync 的 timeout 只对
 * 它直接起的 /bin/sh 发 SIGTERM，打不穿 sh → npx → tsx → node 这条链——
 * 超时后主流程以为步骤结束了，实际抓取子进程变孤儿继续跑继续写库，跟后续
 * 步骤在不完整数据上并发（2026-07-14 实测出过一次，40 信源只抓完 27 个
 * 而 GitHub Actions 还报 success）。detached 进程组 + kill(-pid, SIGKILL)
 * 才能保证超时时整棵进程树死透。
 */
function runStep(name: string, script: string): Promise<RunRecord> {
  console.log(`\n${'='.repeat(50)}`);
  console.log(`▶ ${name}`);
  console.log('='.repeat(50));
  const stepStart = Date.now();

  return new Promise((resolve) => {
    const child = spawn('npx', ['tsx', script], {
      cwd: ROOT_DIR,
      stdio: 'inherit',
      env: { ...process.env },
      detached: true,
    });

    let timedOut = false;
    const timer = setTimeout(() => {
      timedOut = true;
      console.error(`✗ ${name} 超时(${STEP_TIMEOUT_MS / 60000}分钟)，SIGKILL 进程组 -${child.pid}`);
      try {
        if (child.pid) process.kill(-child.pid, 'SIGKILL');
      } catch { /* 进程已退出 */ }
    }, STEP_TIMEOUT_MS);

    child.on('exit', (code, signal) => {
      clearTimeout(timer);
      const record: RunRecord = {
        phase: name,
        // 退出码 2 是步骤自己报的「降级完成」：数据可用，但依赖缺席。
        exit: code === 0 ? 'ok' : code === 2 && !timedOut ? 'degraded' : timedOut ? 'timeout' : 'failed',
        duration_s: Math.round((Date.now() - stepStart) / 1000),
      };
      if (code === 0) {
        console.log(`✓ ${name} 完成 (${record.duration_s}s)`);
      } else if (record.exit === 'degraded') {
        console.warn(`⚠ ${name} 降级完成 (${record.duration_s}s)：数据已落库，但外部模型未参与`);
      } else {
        console.error(`✗ ${name} 失败: exit=${code} signal=${signal}${timedOut ? ' (timeout)' : ''}`);
      }
      resolve(record);
    });

    child.on('error', (err) => {
      clearTimeout(timer);
      console.error(`✗ ${name} 失败:`, err.message);
      resolve({ phase: name, exit: 'failed', duration_s: Math.round((Date.now() - stepStart) / 1000) });
    });
  });
}

/**
 * 跑一轮实时更新（抓取 → 预筛 → 正文 → 评分 → 状态校准），可选补一次事件聚类。
 *
 * 抽成函数是为了能被 --loop 反复调用：GitHub 的 schedule 实测延迟近 10 小时，
 * 10 分钟一次的 cron 在延迟下会被合并成每天一次（详见 fast-fetch.yml 注释）。
 * 与其和调度器较劲，不如一次触发自己连着跑多轮——触发频率和更新频率解耦。
 */
async function runRealtimeRound(includeCluster: boolean): Promise<{ ok: boolean; records: RunRecord[] }> {
  console.log('⚡ 实时更新模式（抓取 → 预筛 → 正文 → 评分 → 状态校准）...\n');
  // 第三个字段 blocking：核心链路（抓取/预筛/正文）失败即终止；
  // 评分/校准/聚类依赖前序产物，本身失败不代表数据没进来，降级继续跑，
  // 只把整体结果标记为失败以保持可见性。
  const baseSteps: Array<[string, string, boolean]> = [
    ['抓取文章', 'src/scripts/fetch-sources.ts', true],
    ['预筛过滤', 'src/scripts/pre-filter.ts', true],
    ['充实正文', 'src/scripts/enrich-articles.ts', true],
    ['LLM评分', 'src/scripts/llm-score.ts', false],
    ['状态校准', 'src/scripts/reconcile-selection.ts', false],
    // 出刊检查：日报/周报/月报到期即生成（isDue 内部判断，未到期零成本）。
    // 放在实时轮次里，报告就能跟内容一样近实时更新，不再依赖不可靠的 cron。
    ['出刊检查', 'src/scripts/report-if-due.ts', false],
  ];
  // 全量管线里的第 6 步。实时轮次默认不跑（聚类吃的是当期全部候选，
  // 每 10 分钟重算一次没有意义），由 --cluster-every 按小时级触发。
  if (includeCluster) baseSteps.push(['事件聚类', 'src/scripts/cluster-events.ts', false]);

  const total = baseSteps.length;
  const records: RunRecord[] = [];
  let ok = true;

  // 本轮模型用量的中转文件：子进程（预筛/评分）把每次调用的 token 追加进来，
  // 这里读完汇总进 pipeline_runs.metrics.ai。父进程看不见子进程的用量，
  // 文件是两者之间唯一的通道（详见 lib/ai-budget.ts 顶部说明）。
  const usageFile = path.join(os.tmpdir(), `factoring-ai-${process.pid}-${Date.now()}.jsonl`);
  let ai: AiUsageTotals | null = null;
  await resetAiUsageFile(usageFile);
  process.env[AI_USAGE_FILE_ENV] = usageFile;

  try {
    for (let index = 0; index < total; index++) {
      const [label, script, blocking] = baseSteps[index];
      const record = await runStep(`${index + 1}/${total} ${label}`, script);
      records.push(record);
      // degraded 不算失败：数据已经进来了，只是模型没参与评分。
      if (record.exit === 'failed' || record.exit === 'timeout') {
        ok = false;
        if (blocking) break;
      }
    }
  } finally {
    // 无论正常结束还是抛异常，都要把变量收回来：否则后续轮次的子进程会
    // 继续往这个文件里写，把上一轮的用量算到下一轮头上。
    delete process.env[AI_USAGE_FILE_ENV];
    ai = await readAiUsageFile(usageFile);
  }

  if (ai) {
    const spent = ai.calls > 0
      ? `  模型 ${ai.calls} 次调用、${ai.totalTokens.toLocaleString()} tokens${ai.failures > 0 ? `（失败 ${ai.failures} 次）` : ''}`
      : '  本轮未调用模型';
    console.log(`\n💰${
      spent
    }${ai.budgetExceeded ? '｜已触发预算闸，LLM 环节被跳过' : ''}`);
  }

  await recordRun('realtime', 'realtime', records, ok, ai);
  if (records.some(r => r.exit === 'degraded')) {
    console.warn('\n⚠️  本轮有步骤降级完成（模型未参与），已记入 pipeline_runs.metrics.degraded');
  }
  return { ok, records };
}

async function main() {
  const startTime = Date.now();
  const args = process.argv.slice(2);
  const fetchOnly = args.includes('--fetch-only');
  const realtime = args.includes('--realtime');

  // 后台开关只读一次，写进环境变量给子进程。抓取模式不调模型，不必读。
  if (!fetchOnly) {
    const controls = await fetchAiControls();
    if (controls.note) console.warn(`⚠️  ${controls.note}`);
    applyControlsToEnv(controls);

    // 后台「AI 接入」选中的默认模型：写进 env 后，本轮所有子进程（预筛/评分）
    // 用的就是它。读不到（云库抖动/还没配）就保留 env 里原有的值，不阻断管线。
    applyAiModelToEnv(await fetchActiveAiModel());

    aiDisabled = disabledPurposes(controls);
    if (aiDisabled.length > 0) {
      console.warn(`⏸  后台已关闭：${aiDisabled.map(p => PURPOSE_LABELS[p]).join('、')}——本类调用不消耗模型额度`);
    }
  }

  if (fetchOnly) {
    console.log('🔄 快速抓取模式（仅抓取，不评分不聚类）...\n');
    const record = await runStep('1/1 抓取文章', 'src/scripts/fetch-sources.ts');
    const elapsed = ((Date.now() - startTime) / 1000).toFixed(1);
    console.log(`\n${record.exit === 'ok' ? '✅' : '✗'} 快速抓取完成，耗时 ${elapsed}s`);
    await recordRun('fetch-only', 'fetch-only', [record], record.exit === 'ok');
    if (record.exit !== 'ok') process.exitCode = 1;
    return;
  }

  if (realtime) {
    // --loop 0/缺省 = 只跑一轮（保持原有行为，本地调试与手工触发不受影响）。
    const cycles = Math.max(1, Number(argValue('--loop')) || 1);
    // 间隔按「轮次起点到下一次起点」算，抓取耗时不会把节奏越拖越慢。
    const intervalSec = Math.max(60, Number(argValue('--interval')) || 600);
    const clusterEvery = Math.max(0, Number(argValue('--cluster-every')) || 0);
    // 墙钟上限：循环到点就收工，留出后续步骤（审计、自触发）的时间。
    // 只看 cycles 是不够的——单轮抓取偶发变慢会走「立即下一轮」分支，
    // 32 轮累加可能顶到 job 超时，而 job 一超时剩余步骤全不执行，
    // 自触发那步也就不会跑，链条直接断在这里。0 = 不限。
    const maxMinutes = Math.max(0, Number(argValue('--max-minutes')) || 0);
    const loopStart = Date.now();

    let okRounds = 0;
    let badRounds = 0;

    for (let round = 1; round <= cycles; round++) {
      if (maxMinutes > 0 && round > 1) {
        const spentMin = (Date.now() - loopStart) / 60_000;
        if (spentMin >= maxMinutes) {
          console.log(`\n⏱  已达墙钟上限 ${maxMinutes} 分钟（已跑 ${round - 1} 轮），收工让后续步骤得以执行`);
          break;
        }
      }
      const roundStart = Date.now();
      if (cycles > 1) {
        console.log(`\n${'#'.repeat(52)}`);
        console.log(`⚡ 实时轮次 ${round}/${cycles}   ${new Date().toISOString()}`);
        console.log('#'.repeat(52));
      }

      const includeCluster = clusterEvery > 0 && round % clusterEvery === 0;
      let ok = false;
      try {
        ({ ok } = await runRealtimeRound(includeCluster));
      } catch (error) {
        // 单轮抛异常（记录指标失败等）不该打断整条循环，否则一次数据库
        // 抖动就会让剩下几小时的更新全部落空。
        console.error(`✗ 第 ${round} 轮异常：${error instanceof Error ? error.message : String(error)}`);
        ok = false;
      }
      ok ? okRounds++ : badRounds++;

      // 连续 3 轮毫无起色就别耗着 runner 了，把失败信号尽早抛给 CI。
      if (okRounds === 0 && badRounds >= 3) {
        console.error('\n✗ 连续 3 轮全部失败，提前终止本轮循环');
        break;
      }

      if (round < cycles) {
        const elapsedSec = (Date.now() - roundStart) / 1000;
        const waitSec = intervalSec - elapsedSec;
        // 等待会吃掉预算：剩下的墙钟时间不够再跑一轮，就别白等了，
        // 把时间留给自触发步骤。
        const remainingSec = maxMinutes > 0
          ? maxMinutes * 60 - (Date.now() - loopStart) / 1000
          : Number.POSITIVE_INFINITY;
        const roundBudgetSec = elapsedSec + 60; // 按本轮耗时估下一轮成本，留 60s 余量
        if (waitSec > 0 && remainingSec < waitSec + roundBudgetSec) {
          console.log(`\n⏱  剩余墙钟 ${Math.round(remainingSec / 60)} 分钟不够再跑一轮，收工`);
          break;
        }
        if (waitSec > 0) {
          console.log(`\n⏳ 下一轮在 ${Math.round(waitSec)}s 后开始（周期 ${intervalSec}s）`);
          await sleep(waitSec * 1000);
        } else {
          console.warn(`\n⚠️  本轮耗时 ${Math.round(elapsedSec)}s 已超过 ${intervalSec}s 周期，立即开始下一轮`);
        }
      }
    }

    if (cycles > 1) {
      console.log(`\n📊 循环结束：成功 ${okRounds} 轮，失败 ${badRounds} 轮`);
    }
    // 单轮失败不算整体失败——环形任务的语义是「这一段还活着」；
    // 只有半数以上轮次失败才判定这次触发不可用。
    if (badRounds > 0 && badRounds >= okRounds) process.exitCode = 1;
    return;
  }

  console.log('🚀 开始执行全链路管道...\n');

  const steps = [
    ['1/6 抓取文章', 'src/scripts/fetch-sources.ts', true],
    ['2/6 预筛过滤', 'src/scripts/pre-filter.ts', true],
    ['3/6 充实正文', 'src/scripts/enrich-articles.ts', true],
    ['4/6 LLM评分', 'src/scripts/llm-score.ts', false],
    ['5/6 状态校准', 'src/scripts/reconcile-selection.ts', false],
    ['6/6 事件聚类', 'src/scripts/cluster-events.ts', false],
  ] as const;
  const records: RunRecord[] = [];
  let allOk = true;
  for (const [name, script, blocking] of steps) {
    const record = await runStep(name, script);
    records.push(record);
    // degraded 不算失败：数据已经进来了，只是模型没参与评分。
    if (record.exit === 'failed' || record.exit === 'timeout') {
      allOk = false;
      // 核心链路失败才中断；LLM 评分等外部依赖失败时继续执行聚类与校准，
      // 否则一次 LLM 故障会让当天的抓取与事件聚类全部丢失。
      if (blocking) break;
    }
  }

  const elapsed = ((Date.now() - startTime) / 1000).toFixed(1);
  const degraded = records.filter(r => r.exit === 'degraded');
  if (allOk) {
    console.log(`\n✅ 全链路管道完成，耗时 ${elapsed}s`);
  } else {
    console.error(`\n✗ 全链路管道存在失败步骤，耗时 ${elapsed}s`);
    process.exitCode = 1;
  }
  if (degraded.length > 0) {
    console.warn(`⚠️  以降级方式完成：${degraded.map(r => r.phase).join('、')}（已记入 pipeline_runs.metrics.degraded）`);
  }
  if (aiDisabled.length > 0) {
    console.log(`⏸  本轮按后台开关跳过：${aiDisabled.map(p => PURPOSE_LABELS[p]).join('、')}（已记入 pipeline_runs.metrics.ai_disabled）`);
  }
  await recordRun('full', 'full', records, allOk);
}

keepProcessAlive(main()).catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
