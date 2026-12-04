import { appendFile, readFile, rm } from 'node:fs/promises';
import type { SupabaseClient } from '@supabase/supabase-js';
import {
  DAILY_TOKEN_LIMIT_ENV,
  dailyTokenLimit,
  shanghaiDayStartIso,
  summarizeBudget,
  type AiMetricsRow,
} from './ai-usage';

/**
 * AI 用量记账的中转站与预算闸。
 *
 * 为什么要有：模型调用发生在子进程里（pre-filter / llm-score），而
 * `pipeline_runs` 是父进程（run-pipeline）写的——父进程看不见子进程花了多少
 * token。既然「今日用了多少」必须跨轮次、跨进程可读，就只能落一个中转：
 *
 *   子进程 recordAiCall → 追加一行到 AI_USAGE_FILE（本轮临时文件）
 *   父进程 本轮结束     → 汇总成 pipeline_runs.metrics.ai
 *   下一轮 开工前       → 读今日全部 pipeline_runs.metrics.ai 判断是否超限
 *
 * 为什么不用 ai_calls 表：那张表要人在 Supabase 手工跑迁移，是个卡点。这里
 * 只用已有的 pipeline_runs，零迁移就能上线。
 *
 * 两条硬约束：**fail-open**（查不到就当没超，绝不因为记账故障停掉管线）、
 * **记账失败不影响调用**（调用已经成功了，钱已经花了，记不上只能认）。
 */

export const AI_USAGE_FILE_ENV = 'AI_USAGE_FILE';

export type AiUsageLine =
  | {
      kind: 'call';
      purpose: string;
      model: string;
      ok: boolean;
      tokensIn: number;
      tokensOut: number;
      /** 单次调用耗时。老版本的中转文件没有这个字段，缺了就不计入均值。 */
      latencyMs?: number;
      status?: number | null;
      /** 只对失败调用记错误文本，成功的调用没有可记的东西。 */
      error?: string;
    }
  | { kind: 'budget'; purpose: string; used: number; limit: number };

export type AiUsageTotals = {
  calls: number;
  failures: number;
  tokensIn: number;
  tokensOut: number;
  totalTokens: number;
  /** 本轮用到的模型，多个用「、」连接；一次都没调成时为 null */
  model: string | null;
  budgetExceeded: boolean;
  /** 按用途拆开：预筛和打分是两个完全不同的成本中心 */
  byPurpose: AiPurposeTotal[];
  byModel: AiModelTotal[];
  /** 延迟只留总和与最大值：逐次明细进不了 pipeline_runs 的一行里 */
  latencyMsTotal: number;
  latencyMsMax: number;
  latencySamples: number;
  /** 失败明细，最多留 20 条——超出部分对排查没有额外价值 */
  failuresDetail: AiFailureDetail[];
};

export type AiPurposeTotal = {
  purpose: string;
  calls: number;
  failures: number;
  tokensIn: number;
  tokensOut: number;
  latencyMsTotal: number;
  latencyMsMax: number;
  samples: number;
};

export type AiModelTotal = {
  model: string;
  calls: number;
  failures: number;
  tokensIn: number;
  tokensOut: number;
  latencyMsTotal: number;
  samples: number;
};

export type AiFailureDetail = {
  purpose: string;
  model: string;
  status: number | null;
  error: string;
};

const MAX_FAILURE_DETAILS = 20;

export type AiBudget = {
  used: number;
  limit: number;
  exceeded: boolean;
  /** 只有「查不到用量」这类需要人知道的情况才有值 */
  note?: string;
};

function safe(value: unknown): number {
  return typeof value === 'number' && Number.isFinite(value) && value > 0 ? value : 0;
}

/**
 * 解析中转文件。坏行直接跳过：文件是「旁路」，一行写坏了不能让整轮统计归零。
 */
export function parseUsageLines(text: string): AiUsageLine[] {
  const lines: AiUsageLine[] = [];
  for (const raw of text.split('\n')) {
    const trimmed = raw.trim();
    if (!trimmed) continue;
    try {
      const parsed = JSON.parse(trimmed) as Partial<AiUsageLine>;
      if (parsed.kind === 'budget') {
        lines.push({
          kind: 'budget',
          purpose: String(parsed.purpose ?? ''),
          used: safe((parsed as { used?: unknown }).used),
          limit: safe((parsed as { limit?: unknown }).limit),
        });
      } else if (parsed.kind === 'call') {
        const call = parsed as Extract<AiUsageLine, { kind: 'call' }>;
        lines.push({
          kind: 'call',
          purpose: String(call.purpose ?? ''),
          model: String(call.model ?? ''),
          ok: call.ok !== false,
          tokensIn: safe(call.tokensIn),
          tokensOut: safe(call.tokensOut),
          latencyMs: typeof call.latencyMs === 'number' && Number.isFinite(call.latencyMs) && call.latencyMs >= 0
            ? call.latencyMs
            : undefined,
          status: typeof call.status === 'number' ? call.status : null,
          error: call.ok === false && call.error ? String(call.error).replace(/\s+/g, ' ').slice(0, 200) : undefined,
        });
      }
    } catch {
      // 半行 JSON（进程被 SIGKILL 时可能出现）——忽略即可
    }
  }
  return lines;
}

export function aggregateUsageLines(lines: AiUsageLine[]): AiUsageTotals {
  const totals: AiUsageTotals = {
    calls: 0,
    failures: 0,
    tokensIn: 0,
    tokensOut: 0,
    totalTokens: 0,
    model: null,
    budgetExceeded: false,
    byPurpose: [],
    byModel: [],
    latencyMsTotal: 0,
    latencyMsMax: 0,
    latencySamples: 0,
    failuresDetail: [],
  };
  const models = new Set<string>();
  const purposes = new Map<string, AiPurposeTotal>();
  const modelTotals = new Map<string, AiModelTotal>();

  const bump = <T extends { calls: number; failures: number; tokensIn: number; tokensOut: number; latencyMsTotal: number; samples: number }>(
    bucket: T,
    line: Extract<AiUsageLine, { kind: 'call' }>,
  ) => {
    bucket.calls += 1;
    if (!line.ok) bucket.failures += 1;
    bucket.tokensIn += line.tokensIn;
    bucket.tokensOut += line.tokensOut;
    if (typeof line.latencyMs === 'number') {
      bucket.latencyMsTotal += line.latencyMs;
      bucket.samples += 1;
    }
  };

  for (const line of lines) {
    if (line.kind === 'budget') {
      totals.budgetExceeded = true;
      continue;
    }
    totals.calls += 1;
    if (!line.ok) totals.failures += 1;
    totals.tokensIn += line.tokensIn;
    totals.tokensOut += line.tokensOut;
    if (line.model) models.add(line.model);

    if (typeof line.latencyMs === 'number') {
      totals.latencyMsTotal += line.latencyMs;
      totals.latencyMsMax = Math.max(totals.latencyMsMax, line.latencyMs);
      totals.latencySamples += 1;
    }

    // ── 按用途 ──
    const purposeKey = line.purpose || 'unknown';
    const purpose = purposes.get(purposeKey) ?? {
      purpose: purposeKey,
      calls: 0,
      failures: 0,
      tokensIn: 0,
      tokensOut: 0,
      latencyMsTotal: 0,
      latencyMsMax: 0,
      samples: 0,
    };
    bump(purpose, line);
    if (typeof line.latencyMs === 'number') {
      purpose.latencyMsMax = Math.max(purpose.latencyMsMax, line.latencyMs);
    }
    purposes.set(purposeKey, purpose);

    // ── 按模型 ──
    const modelKey = line.model || 'unknown';
    const modelTotal = modelTotals.get(modelKey) ?? {
      model: modelKey,
      calls: 0,
      failures: 0,
      tokensIn: 0,
      tokensOut: 0,
      latencyMsTotal: 0,
      samples: 0,
    };
    bump(modelTotal, line);
    modelTotals.set(modelKey, modelTotal);

    // ── 失败明细 ──
    if (!line.ok && totals.failuresDetail.length < MAX_FAILURE_DETAILS) {
      totals.failuresDetail.push({
        purpose: purposeKey,
        model: modelKey,
        status: line.status ?? null,
        error: line.error || '',
      });
    }
  }

  totals.totalTokens = totals.tokensIn + totals.tokensOut;
  totals.model = models.size > 0 ? [...models].join('、') : null;
  totals.byPurpose = [...purposes.values()].sort((a, b) => b.calls - a.calls);
  totals.byModel = [...modelTotals.values()].sort((a, b) => b.calls - a.calls);
  return totals;
}

/** 追加一行到中转文件。没配 AI_USAGE_FILE（本地单跑脚本）时什么都不做。 */
export async function appendAiUsage(line: AiUsageLine): Promise<void> {
  const file = process.env[AI_USAGE_FILE_ENV];
  if (!file) return;
  try {
    await appendFile(file, `${JSON.stringify(line)}\n`, 'utf8');
  } catch {
    // 中转失败只影响统计，不影响调用本身。
  }
}

/** 本轮开工前清空中转文件，避免把上一轮的尾巴算进这一轮。 */
export async function resetAiUsageFile(file: string): Promise<void> {
  await rm(file, { force: true }).catch(() => undefined);
}

/** 读本轮汇总；文件不存在（一次模型都没调）返回 totals 全零对象而不是 null。 */
export async function readAiUsageFile(file: string): Promise<AiUsageTotals> {
  try {
    const text = await readFile(file, 'utf8');
    return aggregateUsageLines(parseUsageLines(text));
  } catch {
    return aggregateUsageLines([]);
  }
}

/**
 * 判定今日是否已超出 token 预算。
 *
 * 每个脚本每轮只调一次（结果自己缓存），不要在批次循环里反复调——那会把一次
 * 聚合查询变成几十次。
 */
export async function checkAiBudget(
  client: SupabaseClient,
  purpose: string,
): Promise<AiBudget> {
  const limit = dailyTokenLimit(process.env[DAILY_TOKEN_LIMIT_ENV]);
  if (limit === 0) return { used: 0, limit, exceeded: false };

  let used = 0;
  try {
    const { data, error } = await client
      .from('pipeline_runs')
      // 一天最多几百行（10 分钟一轮也就 144 行），2000 是给密集补跑留的余量。
      .select('started_at,metrics')
      .gte('started_at', shanghaiDayStartIso())
      .limit(2000);
    if (error) throw new Error(error.message);
    // limit 传 0：这里只求和，超限判定由下面统一做，避免两处口径。
    used = summarizeBudget((data ?? []) as AiMetricsRow[], 0).totalTokens;
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    return {
      used: 0,
      limit,
      exceeded: false,
      note: `预算闸读不到今日用量（${message}），本轮按未超限继续`,
    };
  }

  const exceeded = used >= limit;
  if (exceeded) {
    console.warn(`💰 今日模型用量 ${used.toLocaleString()} tokens 已达上限 ${limit.toLocaleString()}：本轮跳过 LLM`);
    // 记一笔，父进程据此在 pipeline_runs.metrics.ai.budget_exceeded 上亮灯。
    await appendAiUsage({ kind: 'budget', purpose, used, limit });
  }

  return { used, limit, exceeded };
}
