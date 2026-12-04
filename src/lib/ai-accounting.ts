import type { SupabaseClient } from '@supabase/supabase-js';
import { appendAiUsage } from './ai-budget';

/**
 * 模型调用记账。
 *
 * 为什么要有：2026-12 之前每次调用都把 usage 丢掉，导致「AI 花了多少钱、
 * 哪一步失败多、延迟多少」全答不上来；而 11-19 起连续两周的 403 也没有任何
 * 数据留下痕迹。记账是 AI 控制台所有分析的前提。
 *
 * 三条硬约束：
 * 1. fail-open——记账失败绝不能让管线失败，模型调用已经成功产出了内容；
 * 2. 表不存在时静默跳过（只提示一次），这样代码可以先上线、表随后再建；
 * 3. 不记 prompt / 正文，只记用量与结果，避免把内容复制一份进日志表。
 */

export type AiPurpose = 'pre_filter' | 'score' | 'probe';

export interface AiCallEntry {
  purpose: AiPurpose;
  model: string;
  ok: boolean;
  latencyMs: number;
  statusCode?: number;
  promptTokens?: number;
  completionTokens?: number;
  totalTokens?: number;
  /** 批量调用时这一批处理了几篇，便于算「每篇成本」 */
  batchSize?: number;
  articleId?: string;
  error?: string;
}

export interface TokenUsage {
  promptTokens: number | null;
  completionTokens: number | null;
  totalTokens: number | null;
}

/** 从模型响应里读 usage。不同服务商字段一致（OpenAI 兼容），缺失时给 null。 */
export function readUsage(payload: unknown): TokenUsage {
  const usage = (payload as { usage?: Record<string, unknown> } | null)?.usage;
  const num = (v: unknown): number | null => (typeof v === 'number' && Number.isFinite(v) ? v : null);
  return {
    promptTokens: num(usage?.prompt_tokens),
    completionTokens: num(usage?.completion_tokens),
    totalTokens: num(usage?.total_tokens),
  };
}

let warnedMissingTable = false;

function isMissingTable(error: { code?: string; message?: string } | null): boolean {
  if (!error) return false;
  // 42P01 = Postgres undefined_table；PGRST205 = PostgREST schema cache 里没有这张表
  if (error.code === '42P01' || error.code === 'PGRST205') return true;
  return /relation .* does not exist|Could not find the table/i.test(error.message || '');
}

export async function recordAiCall(
  client: SupabaseClient,
  entry: AiCallEntry,
): Promise<void> {
  // 先把用量交给本轮的中转文件。放在写库之前：ai_calls 表可能还没迁移，
  // 但预算闸照样要能工作——它读的是本轮中转 + pipeline_runs.metrics.ai。
  //
  // 这里是**唯一一条一定能落地的记账路径**：ai_calls 要不要建表不由我们决定，
  // 而 pipeline_runs 是每条管线本来就写的。所以延迟、状态码、失败原因都先塞进
  // 这一行，父进程汇总成 metrics.ai；后台缺表时就从那里还原全部指标。
  await appendAiUsage({
    kind: 'call',
    purpose: entry.purpose,
    model: entry.model,
    ok: entry.ok,
    tokensIn: entry.promptTokens ?? 0,
    tokensOut: entry.completionTokens ?? 0,
    latencyMs: Math.max(0, Math.round(entry.latencyMs)),
    status: entry.statusCode ?? null,
    error: entry.ok ? undefined : (entry.error || '').replace(/\s+/g, ' ').slice(0, 200) || undefined,
  });

  try {
    const { error } = await client.from('ai_calls').insert({
      purpose: entry.purpose,
      model: entry.model,
      ok: entry.ok,
      latency_ms: Math.max(0, Math.round(entry.latencyMs)),
      status_code: entry.statusCode ?? null,
      prompt_tokens: entry.promptTokens ?? null,
      completion_tokens: entry.completionTokens ?? null,
      total_tokens: entry.totalTokens ?? null,
      batch_size: entry.batchSize ?? 1,
      article_id: entry.articleId ?? null,
      error: entry.error ? entry.error.replace(/\s+/g, ' ').slice(0, 300) : null,
    });

    if (!error) return;

    if (isMissingTable(error)) {
      if (!warnedMissingTable) {
        warnedMissingTable = true;
        console.warn('ℹ️  ai_calls 表尚未创建，本次跳过记账（执行 supabase/migrations/20261203_ai_calls.sql 后自动生效）');
      }
      return;
    }
    console.warn(`⚠️  记账写入失败：${error.message}`);
  } catch (error) {
    // 记账是旁路，任何异常都不能影响主流程。
    console.warn(`⚠️  记账异常：${(error as Error).message}`);
  }
}
