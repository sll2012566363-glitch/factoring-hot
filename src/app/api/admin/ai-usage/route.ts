import { NextRequest, NextResponse } from 'next/server';
import { requireCloudAdmin } from '@/lib/admin-guard';
import { adminRateLimit } from '@/lib/admin-rate-limit';
import { supabaseAdmin } from '@/lib/supabase';
import {
  byModel,
  byPurpose,
  dailySeries,
  dailyTokenLimit,
  growth,
  recentFailures,
  recentRuns,
  summarizeBudget,
  summarizeCalls,
  summarizeFunnel,
  summarizeScoring,
  usageFromRuns,
  DAILY_TOKEN_LIMIT_ENV,
  type AiCallRow,
  type AiUsagePayload,
  type FunnelRow,
  type RunRow,
} from '@/lib/ai-usage';

export const dynamic = 'force-dynamic';

/**
 * 后台 AI 控制台数据。
 *
 * 这个路由是站内唯一一处「内容库数据 + 管理员身份」的交汇点，所以：
 *   - 身份只认调用者的云库 access token（见 admin-guard），不接受任何前端传的 user_id；
 *   - 服务端用 service role 读内容库，绕开 RLS，但结果只返回聚合，不吐原始行；
 *   - 记账表可能还没建（迁移要手工执行），这时返回 ready=false 而不是 500，
 *     后台据此显示「待初始化」，不会变成一个红叉。
 */

const DAY_MS = 86400000;
const PAGE_SIZE = 1000;
// PostgREST 单次查询有行数上限，必须翻页；同时给一个硬顶，避免大窗口把函数拖死。
const MAX_ROWS = 8000;

type FetchResult<T> = { rows: T[]; error: string | null };

function isMissingTable(message: string): boolean {
  return (
    message.includes('PGRST205') ||
    message.includes('42P01') ||
    /could not find the table|does not exist/i.test(message)
  );
}

/**
 * 翻页取全量。supabase-js 的 builder 是 thenable，这里直接 await 拿结果，
 * 不引入泛型体操：表结构在迁移里已经固定，运行时校验交给上面的聚合函数。
 */
async function fetchPaged<T>(
  build: (from: number, to: number) => PromiseLike<{ data: unknown; error: { message: string } | null }>
): Promise<FetchResult<T>> {
  const rows: T[] = [];
  for (let from = 0; from < MAX_ROWS; from += PAGE_SIZE) {
    const { data, error } = await build(from, from + PAGE_SIZE - 1);
    if (error) return { rows, error: error.message };
    const page = (data as T[] | null) ?? [];
    rows.push(...page);
    if (page.length < PAGE_SIZE) break;
  }
  return { rows, error: null };
}

function clampDays(raw: string | null): number {
  const parsed = Number(raw);
  if (!Number.isFinite(parsed)) return 7;
  return Math.min(Math.max(Math.trunc(parsed), 1), 30);
}

export async function GET(request: NextRequest) {
  // 先限流、后鉴权：反过来的话未登录的暴力请求会先打穿身份服务。
  const limited = await adminRateLimit(request, 'admin');
  if (limited) return limited;
  const guard = await requireCloudAdmin(request);
  if (!guard.ok) {
    return NextResponse.json(
      { error: guard.message, code: guard.code },
      { status: guard.status, headers: { 'Cache-Control': 'no-store' } }
    );
  }

  const days = clampDays(request.nextUrl.searchParams.get('days'));
  const now = Date.now();
  const windowStart = new Date(now - days * DAY_MS).toISOString();
  const previousStart = new Date(now - 2 * days * DAY_MS).toISOString();

  // ai_calls 取两倍窗口：当前窗口算指标，前一个等长窗口算环比。
  const calls = await fetchPaged<AiCallRow>((from, to) =>
    supabaseAdmin
      .from('ai_calls')
      .select('created_at,purpose,model,ok,latency_ms,status_code,prompt_tokens,completion_tokens,total_tokens,error')
      .gte('created_at', previousStart)
      .order('created_at', { ascending: false })
      .range(from, to)
  );

  const callsReady = !calls.error || !isMissingTable(calls.error);

  const currentRows = calls.rows.filter((row) => row.created_at >= windowStart);
  const previousRows = calls.rows.filter((row) => row.created_at < windowStart);

  const current = summarizeCalls(currentRows);
  const previous = summarizeCalls(previousRows);

  // 漏斗按「入库时间」看，评分按「打分时间」看。
  // 两件事的时间轴不同：模型停摆期间入库的文章会被规则兜底打分，
  // 若统一按入库时间统计，模型恢复后这一栏仍然是红色的，看不出已经修好。
  const funnelRows = await fetchPaged<FunnelRow>((from, to) =>
    supabaseAdmin
      .from('articles')
      .select('status,pre_filtered,is_selected,score,scoring_method,score_dimensions')
      .gte('created_at', windowStart)
      .order('created_at', { ascending: false })
      .range(from, to)
  );

  const scoredRows = await fetchPaged<FunnelRow>((from, to) =>
    supabaseAdmin
      .from('articles')
      .select('status,pre_filtered,is_selected,score,scoring_method,score_dimensions')
      .gte('scored_at', windowStart)
      .order('scored_at', { ascending: false })
      .range(from, to)
  );

  const runs = await fetchPaged<RunRow>((from, to) =>
    supabaseAdmin
      .from('pipeline_runs')
      .select('status,trigger,started_at,finished_at,metrics')
      .order('started_at', { ascending: false })
      .range(from, to)
  );

  // 记账表没建不等于「没数据」：管线本身每轮都会把用量汇总写进
  // pipeline_runs.metrics.ai。拿它还原一份同形的用量视图，后台就不会整页空白。
  const runAiRows = runs.rows.filter((row) => {
    const ai = row.metrics?.ai;
    return !!ai && ((ai.calls ?? 0) > 0 || ai.budget_exceeded === true);
  });
  const canFallback = runAiRows.length > 0;
  const ready = callsReady || canFallback;

  const payload: AiUsagePayload = {
    schemaVersion: '1',
    generatedAt: new Date(now).toISOString(),
    days,
    ready,
    source: callsReady ? 'calls' : 'runs',
    hint: ready
      ? undefined
      : '还没有任何一轮管线记录过模型用量。管线每 10 分钟跑一轮，下一轮结束后这里就会有数据；如果明天仍然为空，先看「管线」那一栏是不是停摆了。',
    usage: callsReady
      ? {
          current,
          previous,
          growth: {
            calls: growth(current.calls, previous.calls),
            totalTokens: growth(current.totalTokens, previous.totalTokens),
            failureRate: previous.calls > 0 ? Math.round((current.failureRate - previous.failureRate) * 10) / 10 : null,
          },
          byPurpose: byPurpose(currentRows),
          byModel: byModel(currentRows),
          daily: dailySeries(calls.rows, days * 2, now).slice(-Math.max(days, 14)),
          recentFailures: recentFailures(currentRows.concat(previousRows), 8),
        }
      : canFallback
        ? usageFromRuns(runAiRows, days, now)
        : null,
    pipeline: { runs: recentRuns(runs.rows, 12) },
    content: {
      funnel: summarizeFunnel(funnelRows.rows),
      scoring: summarizeScoring(scoredRows.rows),
    },
    // 预算闸只用 pipeline_runs.metrics.ai，与 ai_calls 是否建表无关，
    // 所以记账表还没迁移时这一块照样有数（只是要等新一轮管线跑过才有值）。
    budget: summarizeBudget(
      runs.rows,
      dailyTokenLimit(process.env[DAILY_TOKEN_LIMIT_ENV]),
      now,
    ),
  };

  return NextResponse.json(payload, { headers: { 'Cache-Control': 'no-store' } });
}
