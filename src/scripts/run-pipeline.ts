/**
 * 全链路爬虫管道：fetch → pre-filter → enrich → score → reconcile → cluster
 * 用于 cron 定时调用或手动一键运行
 */
import { spawn } from 'child_process';
import path from 'path';
import { createClient } from '@supabase/supabase-js';
import { keepProcessAlive } from '../lib/keep-process-alive';
import { disabledPurposes, fetchAiControls, PURPOSE_LABELS, type SwitchablePurpose } from '../lib/ai-controls';
import { applyControlsToEnv } from '../lib/ai-controls-env';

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

/** Persist metrics; monitoring failures must not look like successful runs. */
async function recordRun(phase: string, mode: string, steps: RunRecord[], allOk: boolean) {
  if (!process.env.NEXT_PUBLIC_SUPABASE_URL || !process.env.SUPABASE_SERVICE_ROLE_KEY) return;
    const degradedSteps = steps.filter(s => s.exit === 'degraded').map(s => s.phase);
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
    console.log('⚡ 实时更新模式（抓取 → 预筛 → 正文 → 评分 → 状态校准）...\n');
    // 第三个字段 blocking：核心链路（抓取/预筛/正文）失败即终止；
    // 评分/校准/聚类依赖前序产物，本身失败不代表数据没进来，降级继续跑，
    // 只把整体结果标记为失败以保持可见性。
    const steps = [
      ['1/5 抓取文章', 'src/scripts/fetch-sources.ts', true],
      ['2/5 预筛过滤', 'src/scripts/pre-filter.ts', true],
      ['3/5 充实正文', 'src/scripts/enrich-articles.ts', true],
      ['4/5 LLM评分', 'src/scripts/llm-score.ts', false],
      ['5/5 状态校准', 'src/scripts/reconcile-selection.ts', false],
    ] as const;
    const records: RunRecord[] = [];
    let realtimeOk = true;
    for (const [name, script, blocking] of steps) {
      const record = await runStep(name, script);
      records.push(record);
      // degraded 不算失败：数据已经进来了，只是模型没参与评分。
      if (record.exit === 'failed' || record.exit === 'timeout') {
        realtimeOk = false;
        if (blocking) break;
      }
    }
    if (!realtimeOk) process.exitCode = 1;
    await recordRun('realtime', 'realtime', records, realtimeOk);
    if (records.some(r => r.exit === 'degraded')) {
      console.warn('\n⚠️  本轮有步骤降级完成（模型未参与），已记入 pipeline_runs.metrics.degraded');
    }
    if (aiDisabled.length > 0) {
      console.log(`⏸  本轮按后台开关跳过：${aiDisabled.map(p => PURPOSE_LABELS[p]).join('、')}`);
    }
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
