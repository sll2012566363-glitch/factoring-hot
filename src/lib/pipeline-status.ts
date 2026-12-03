/**
 * 管线与模型健康状态的判定规则。
 *
 * 为什么单独抽出来：2026-11-19 起模型实名认证失效，打分整轮降级成规则通道，
 * 但降级被当成正常路径，每个 run 都标 success，两周无人察觉。判定逻辑一旦
 * 埋在 route 里就没人给它写测试，所以抽成纯函数，由 tests 覆盖四种状态。
 */

export const STALE_MINUTES = 90;

export type AiMode = 'llm' | 'degraded' | 'stale' | 'unknown';

export type PipelineRunRow = {
  status: string;
  trigger: string | null;
  started_at: string;
  finished_at: string | null;
  metrics: {
    steps_ok?: number;
    steps_total?: number;
    degraded?: boolean;
    degraded_steps?: string[];
  } | null;
};

export type AiStatus = {
  mode: AiMode;
  message: string;
  lastRunAt: string | null;
  lastRunStatus: string | null;
  minutesSinceRun: number | null;
  degradedSteps: string[];
};

export function deriveAiStatus(last: PipelineRunRow | undefined | null, now = Date.now()): AiStatus {
  if (!last) {
    return {
      mode: 'unknown',
      message: '还没有任何管线运行记录',
      lastRunAt: null,
      lastRunStatus: null,
      minutesSinceRun: null,
      degradedSteps: [],
    };
  }

  const startedAt = new Date(last.started_at).getTime();
  const minutesSinceRun = Number.isFinite(startedAt) ? Math.round((now - startedAt) / 60000) : null;
  const metrics = last.metrics || {};
  const degradedSteps = metrics.degraded_steps || [];
  const isDegraded = Boolean(metrics.degraded) || degradedSteps.length > 0;

  const base = {
    lastRunAt: last.started_at,
    lastRunStatus: last.status,
    minutesSinceRun,
    degradedSteps,
  };

  // 降级优先于「过期」：能确认模型没参与时，这是更有信息量的结论。
  if (isDegraded) {
    return {
      ...base,
      mode: 'degraded',
      message: `模型未参与评分（${degradedSteps.join('、') || '打分层'}），本轮数据由规则通道产出`,
    };
  }

  if (minutesSinceRun !== null && minutesSinceRun > STALE_MINUTES) {
    return {
      ...base,
      mode: 'stale',
      message: `已经 ${minutesSinceRun} 分钟没有新的运行记录，调度可能中断`,
    };
  }

  return { ...base, mode: 'llm', message: '模型正常参与评分' };
}
