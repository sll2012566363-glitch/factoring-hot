/**
 * AI 运营数据聚合（纯函数）。
 *
 * 后台控制台的数字全部由这里算出来，路由只负责取数与鉴权——
 * 这样口径可以单测，不会因为改了个 SQL 就悄悄变了意思。
 */

// ── 记账行 ────────────────────────────────────────────────────────────────

export type AiCallRow = {
  created_at: string;
  purpose: string;
  model: string;
  ok: boolean;
  latency_ms: number | null;
  status_code: number | null;
  prompt_tokens: number | null;
  completion_tokens: number | null;
  total_tokens: number | null;
  error: string | null;
};

export type UsageTotals = {
  calls: number;
  failures: number;
  failureRate: number;
  promptTokens: number;
  completionTokens: number;
  totalTokens: number;
  avgLatencyMs: number;
  p95LatencyMs: number;
};

const EMPTY_TOTALS: UsageTotals = {
  calls: 0,
  failures: 0,
  failureRate: 0,
  promptTokens: 0,
  completionTokens: 0,
  totalTokens: 0,
  avgLatencyMs: 0,
  p95LatencyMs: 0,
};

function round(value: number, digits = 0): number {
  const factor = 10 ** digits;
  return Math.round(value * factor) / factor;
}

function num(value: number | null | undefined): number {
  return typeof value === 'number' && Number.isFinite(value) && value > 0 ? value : 0;
}

/** 最近秩法（nearest-rank），空数组返回 0。 */
export function percentile(values: number[], p: number): number {
  if (values.length === 0) return 0;
  const sorted = [...values].sort((a, b) => a - b);
  const rank = Math.ceil((p / 100) * sorted.length);
  const index = Math.min(Math.max(rank - 1, 0), sorted.length - 1);
  return sorted[index];
}

export function summarizeCalls(rows: AiCallRow[]): UsageTotals {
  if (rows.length === 0) return { ...EMPTY_TOTALS };

  let failures = 0;
  let promptTokens = 0;
  let completionTokens = 0;
  let totalTokens = 0;
  const latencies: number[] = [];

  for (const row of rows) {
    if (!row.ok) failures += 1;
    promptTokens += num(row.prompt_tokens);
    completionTokens += num(row.completion_tokens);
    // total_tokens 在上游缺失时用两项相加兜底，避免「有 token 消耗但统计为 0」。
    totalTokens += num(row.total_tokens) || num(row.prompt_tokens) + num(row.completion_tokens);
    if (typeof row.latency_ms === 'number' && row.latency_ms >= 0) latencies.push(row.latency_ms);
  }

  const latencySum = latencies.reduce((sum, value) => sum + value, 0);

  return {
    calls: rows.length,
    failures,
    failureRate: round((failures / rows.length) * 100, 1),
    promptTokens,
    completionTokens,
    totalTokens,
    avgLatencyMs: latencies.length > 0 ? round(latencySum / latencies.length) : 0,
    p95LatencyMs: percentile(latencies, 95),
  };
}

export type PurposeSummary = UsageTotals & { purpose: string };

export function byPurpose(rows: AiCallRow[]): PurposeSummary[] {
  const groups = new Map<string, AiCallRow[]>();
  for (const row of rows) {
    const key = row.purpose || 'unknown';
    const bucket = groups.get(key);
    if (bucket) bucket.push(row);
    else groups.set(key, [row]);
  }
  return [...groups.entries()]
    .map(([purpose, group]) => ({ purpose, ...summarizeCalls(group) }))
    .sort((a, b) => b.calls - a.calls);
}

export type ModelSummary = {
  model: string;
  calls: number;
  failures: number;
  totalTokens: number;
  avgLatencyMs: number;
};

export function byModel(rows: AiCallRow[]): ModelSummary[] {
  const groups = new Map<string, AiCallRow[]>();
  for (const row of rows) {
    const key = row.model || 'unknown';
    const bucket = groups.get(key);
    if (bucket) bucket.push(row);
    else groups.set(key, [row]);
  }
  return [...groups.entries()]
    .map(([model, group]) => {
      const totals = summarizeCalls(group);
      return {
        model,
        calls: totals.calls,
        failures: totals.failures,
        totalTokens: totals.totalTokens,
        avgLatencyMs: totals.avgLatencyMs,
      };
    })
    .sort((a, b) => b.calls - a.calls);
}

// ── 按天 ──────────────────────────────────────────────────────────────────

/** 北京时间自然日。服务器跑在 UTC，用本地时区分桶会把早 8 点的数据算到前一天。 */
export function shanghaiDay(value: string): string {
  const parsed = Date.parse(value);
  if (!Number.isFinite(parsed)) return '';
  return new Date(parsed + 8 * 3600 * 1000).toISOString().slice(0, 10);
}

export type DailyPoint = {
  day: string;
  calls: number;
  failures: number;
  totalTokens: number;
};

/**
 * 最近 `days` 天（含今天）的逐日序列，空白日补 0。
 * 补零是必须的：折线图跳过空白日会把「模型停摆三天」画成一条连续的斜线。
 */
export function dailySeries(rows: AiCallRow[], days: number, now: number = Date.now()): DailyPoint[] {
  const buckets = new Map<string, DailyPoint>();
  for (const row of rows) {
    const day = shanghaiDay(row.created_at);
    if (!day) continue;
    const point = buckets.get(day) ?? { day, calls: 0, failures: 0, totalTokens: 0 };
    point.calls += 1;
    if (!row.ok) point.failures += 1;
    point.totalTokens += num(row.total_tokens) || num(row.prompt_tokens) + num(row.completion_tokens);
    buckets.set(day, point);
  }

  const series: DailyPoint[] = [];
  for (let offset = days - 1; offset >= 0; offset -= 1) {
    const day = shanghaiDay(new Date(now - offset * 86400000).toISOString());
    series.push(buckets.get(day) ?? { day, calls: 0, failures: 0, totalTokens: 0 });
  }
  return series;
}

export type FailurePoint = {
  createdAt: string;
  purpose: string;
  model: string;
  statusCode: number | null;
  error: string;
};

export function recentFailures(rows: AiCallRow[], limit = 8): FailurePoint[] {
  return rows
    .filter((row) => !row.ok)
    .sort((a, b) => Date.parse(b.created_at) - Date.parse(a.created_at))
    .slice(0, limit)
    .map((row) => ({
      createdAt: row.created_at,
      purpose: row.purpose,
      model: row.model,
      statusCode: row.status_code,
      error: (row.error || '').slice(0, 200) || '（上游未返回错误详情）',
    }));
}

/** 环比：上期为 0 时没有意义，返回 null 而不是 100% 或无穷大。 */
export function growth(current: number, previous: number): number | null {
  if (previous <= 0) return null;
  return round(((current - previous) / previous) * 100, 1);
}

// ── 选稿漏斗与五维评分 ─────────────────────────────────────────────────────

export type FunnelRow = {
  status: string | null;
  pre_filtered: boolean | null;
  is_selected: boolean | null;
  score: number | null;
  scoring_method: string | null;
  score_dimensions: Record<string, unknown> | null;
};

export type FunnelSummary = {
  total: number;
  rejected: number;
  pending: number;
  selected: number;
  keptRate: number;
  selectedRate: number;
};

export function summarizeFunnel(rows: FunnelRow[]): FunnelSummary {
  let rejected = 0;
  let pending = 0;
  let selected = 0;
  for (const row of rows) {
    if (row.status === 'selected' || (row.is_selected === true && row.status !== 'rejected')) selected += 1;
    else if (row.status === 'rejected') rejected += 1;
    else pending += 1;
  }
  const total = rows.length;
  const kept = total - rejected;
  return {
    total,
    rejected,
    pending,
    selected,
    keptRate: total > 0 ? round((kept / total) * 100, 1) : 0,
    selectedRate: total > 0 ? round((selected / total) * 100, 1) : 0,
  };
}

export const DIMENSION_LABELS: Array<{ key: string; label: string }> = [
  { key: 'industry_model', label: '模式价值' },
  { key: 'regulatory', label: '监管相关' },
  { key: 'frontier', label: '前沿探索' },
  { key: 'normative', label: '规范价值' },
  { key: 'dispute', label: '争议价值' },
];

export type ScoringSummary = {
  scored: number;
  llm: number;
  rule: number;
  other: number;
  llmRate: number;
  avgScore: number | null;
  dimensions: Array<{ key: string; label: string; value: number | null }>;
};

export function summarizeScoring(rows: FunnelRow[]): ScoringSummary {
  const scored = rows.filter((row) => typeof row.score === 'number' && Number.isFinite(row.score));
  let llm = 0;
  let rule = 0;
  let other = 0;
  let scoreSum = 0;
  const dimensionSums = new Map<string, { sum: number; count: number }>();

  for (const row of scored) {
    if (row.scoring_method === 'llm') llm += 1;
    else if (row.scoring_method === 'rule') rule += 1;
    else other += 1;

    scoreSum += Number(row.score);

    const dimensions = row.score_dimensions;
    if (!dimensions || typeof dimensions !== 'object') continue;
    for (const [key, raw] of Object.entries(dimensions)) {
      if (typeof raw !== 'number' || !Number.isFinite(raw)) continue;
      const bucket = dimensionSums.get(key) ?? { sum: 0, count: 0 };
      bucket.sum += raw;
      bucket.count += 1;
      dimensionSums.set(key, bucket);
    }
  }

  return {
    scored: scored.length,
    llm,
    rule,
    other,
    // 这个百分比就是「模型到底有没有在干活」最直观的那一个数字。
    llmRate: scored.length > 0 ? round((llm / scored.length) * 100, 1) : 0,
    avgScore: scored.length > 0 ? round(scoreSum / scored.length, 1) : null,
    dimensions: DIMENSION_LABELS.map(({ key, label }) => {
      const bucket = dimensionSums.get(key);
      return { key, label, value: bucket && bucket.count > 0 ? round(bucket.sum / bucket.count, 1) : null };
    }),
  };
}

// ── 管线运行轨迹 ───────────────────────────────────────────────────────────

/**
 * 一轮管线记下的模型用量。写入口在 run-pipeline.ts，读入口在预算闸与后台。
 * 字段名用下划线是为了跟库里既有 metrics 的写法（steps_ok 等）保持一致。
 */
export type RunAiMetrics = {
  calls?: number;
  failures?: number;
  tokens_in?: number;
  tokens_out?: number;
  total_tokens?: number;
  model?: string | null;
  budget_exceeded?: boolean;
  /** 以下为「无 ai_calls 表时的替代数据源」，由子进程中转文件汇总而来 */
  by_purpose?: RunAiPurposeTotal[];
  by_model?: RunAiModelTotal[];
  latency_ms_total?: number;
  latency_ms_max?: number;
  latency_samples?: number;
  failures_detail?: Array<{ purpose: string; model: string; status: number | null; error: string }>;
};

export type RunAiPurposeTotal = {
  purpose: string;
  calls: number;
  failures: number;
  tokens_in: number;
  tokens_out: number;
  latency_ms_total?: number;
  latency_ms_max?: number;
  samples?: number;
};

export type RunAiModelTotal = {
  model: string;
  calls: number;
  failures: number;
  tokens_in: number;
  tokens_out: number;
  latency_ms_total?: number;
  samples?: number;
};

export type RunRow = {
  status: string;
  trigger: string | null;
  started_at: string;
  finished_at: string | null;
  metrics: {
    steps_ok?: number;
    steps_total?: number;
    degraded?: boolean;
    degraded_steps?: string[];
    ai?: RunAiMetrics | null;
  } | null;
};

export type RunPoint = {
  startedAt: string;
  status: string;
  trigger: string | null;
  stepsOk: number;
  stepsTotal: number;
  degraded: boolean;
  degradedSteps: string[];
};

export function recentRuns(rows: RunRow[], limit = 12): RunPoint[] {
  return rows.slice(0, limit).map((row) => ({
    startedAt: row.started_at,
    status: row.status,
    trigger: row.trigger,
    stepsOk: row.metrics?.steps_ok ?? 0,
    stepsTotal: row.metrics?.steps_total ?? 0,
    // 只有明确写了 true 才算降级：老记录的 metrics 里没有这个字段，不能倒推。
    degraded: row.metrics?.degraded === true,
    degradedSteps: row.metrics?.degraded_steps ?? [],
  }));
}

// ── 预算闸 ────────────────────────────────────────────────────────────────

export const DAILY_TOKEN_LIMIT_ENV = 'AI_DAILY_TOKEN_LIMIT';

/**
 * 默认每日上限。按 deepseek-chat 的量级估：一轮实时更新约 3–8 万 token，
 * 一天 144 轮顶到 500 万；200 万是个「明显异常就拦住、正常跑不误伤」的数。
 */
export const DEFAULT_DAILY_TOKEN_LIMIT = 2_000_000;

/**
 * 解析每日 token 上限。
 *
 * 非法值回落默认值；**显式给 0 表示关掉预算闸**（与 `--max-minutes 0 = 不限`
 * 的既有约定一致），负数同样按「关掉」处理——写成 -1 的人想表达的也是这个。
 */
export function dailyTokenLimit(raw?: string | null): number {
  const text = String(raw ?? '').trim();
  if (text === '') return DEFAULT_DAILY_TOKEN_LIMIT;
  const parsed = Number(text);
  // 先判「不是数」，再判「不是正数」：'abc' 是打字错误（回默认），
  // '0' 是明确表态（关闸），两者不能归成一类。
  if (!Number.isFinite(parsed)) return DEFAULT_DAILY_TOKEN_LIMIT;
  if (parsed <= 0) return 0;
  return Math.trunc(parsed);
}

/** 北京时间当日零点的 ISO 时间戳。与 shanghaiDay 同一口径，避免跨时区错账。 */
export function shanghaiDayStartIso(now: number = Date.now()): string {
  const shifted = new Date(now + 8 * 3600 * 1000);
  const midnightUtc = Date.UTC(
    shifted.getUTCFullYear(),
    shifted.getUTCMonth(),
    shifted.getUTCDate(),
  );
  return new Date(midnightUtc - 8 * 3600 * 1000).toISOString();
}

export type AiMetricsRow = {
  started_at: string;
  // 真实的 metrics 里还有 steps_ok / degraded 等字段，这里只约束 ai 一块，
  // 其余允许存在——否则每加一个字段都要回来改类型。
  metrics: (Record<string, unknown> & { ai?: RunAiMetrics | null }) | null;
};

export type BudgetSummary = {
  /** 统计窗口起点（北京时间今日零点） */
  dayStart: string;
  /** 今日已记录的轮次数（只算有 ai 用量的轮） */
  runs: number;
  calls: number;
  tokensIn: number;
  tokensOut: number;
  totalTokens: number;
  limit: number;
  exceeded: boolean;
  /**
   * 今日有没有任何一轮记下过用量。
   * false 只代表「还没有数据」，不能读成「没花钱」——AI 控制台据此决定显示
   * 「暂无数据」还是真正的 0。
   */
  hasData: boolean;
};

/**
 * 汇总「今日」的模型用量。
 *
 * `limit` 传 0 表示不判超限（只求和）。
 * 判定为超限有两种来源，任一成立即算：算出来的总量越线，或某一轮明确记了
 * budget_exceeded（那一轮里子进程已经拒发请求，比总量更权威）。
 */
export function summarizeBudget(
  rows: AiMetricsRow[],
  limit: number,
  now: number = Date.now(),
): BudgetSummary {
  const dayStart = shanghaiDayStartIso(now);
  let runs = 0;
  let calls = 0;
  let tokensIn = 0;
  let tokensOut = 0;
  let flagged = false;

  for (const row of rows) {
    if (!row.started_at || row.started_at < dayStart) continue;
    const ai = row.metrics?.ai;
    if (!ai) continue;
    runs += 1;
    calls += num(ai.calls);
    tokensIn += num(ai.tokens_in);
    tokensOut += num(ai.tokens_out);
    if (ai.budget_exceeded === true) flagged = true;
  }

  const totalTokens = tokensIn + tokensOut;
  const exceeded = flagged || (limit > 0 && totalTokens >= limit);

  return {
    dayStart,
    runs,
    calls,
    tokensIn,
    tokensOut,
    totalTokens,
    limit,
    exceeded,
    hasData: runs > 0,
  };
}

// ── 无明细表时的用量还原 ───────────────────────────────────────────────────

const DAY_MS = 86400000;

/** usageFromRuns 只关心这两列，收窄参数让 RunRow[] 能直接传进来。 */
export type RunAiSourceRow = {
  started_at: string;
  metrics: { ai?: RunAiMetrics | null } | null;
};

type Accum = {
  calls: number;
  failures: number;
  promptTokens: number;
  completionTokens: number;
  latencyTotal: number;
  latencyMax: number;
  samples: number;
};

const emptyAccum = (): Accum => ({
  calls: 0,
  failures: 0,
  promptTokens: 0,
  completionTokens: 0,
  latencyTotal: 0,
  latencyMax: 0,
  samples: 0,
});

function toTotals(a: Accum): UsageTotals {
  return {
    calls: a.calls,
    failures: a.failures,
    failureRate: a.calls > 0 ? round((a.failures / a.calls) * 100, 1) : 0,
    promptTokens: a.promptTokens,
    completionTokens: a.completionTokens,
    totalTokens: a.promptTokens + a.completionTokens,
    avgLatencyMs: a.samples > 0 ? round(a.latencyTotal / a.samples) : 0,
    // 逐次调用的分位数无法跨轮次还原，这里给的是「各轮最大值的上界」。
    // 后台据此标注为「上界」，不冒充真实 p95。
    p95LatencyMs: round(a.latencyMax),
  };
}

/**
 * 用 `pipeline_runs.metrics.ai` 还原出与 ai_calls 版同形的用量视图。
 *
 * 为什么要有：ai_calls 是内容库（Supabase）里的表，而内容库没有对外开放
 * DDL 通道——加一张表要人工进控制台跑 SQL，这个卡点让 AI 运营页长期空着。
 * 但管线本来每轮都会写一行 pipeline_runs，把这轮的用量、按用途拆分、失败
 * 明细一起记进 metrics.ai，就足以还原调用量、token、失败率与延迟。
 *
 * 代价是粒度：ai_calls 是「每次调用一行」，这里是「每轮一条汇总」。
 * 所以失败明细只到「哪一轮、哪个用途、什么错」，没有单次时间戳——
 * 对排查够用，对逐次追踪不够。表建好后会自动切回明细口径。
 */
export function usageFromRuns(
  rows: RunAiSourceRow[],
  days: number,
  now: number = Date.now(),
): NonNullable<AiUsagePayload['usage']> {
  const windowStart = new Date(now - days * DAY_MS).toISOString();
  const previousStart = new Date(now - 2 * days * DAY_MS).toISOString();

  const current = emptyAccum();
  const previous = emptyAccum();
  const purposeAcc = new Map<string, Accum & { purpose: string }>();
  const modelAcc = new Map<string, Accum & { model: string }>();
  const daily = new Map<string, DailyPoint>();
  const failures: Array<FailurePoint & { at: number }> = [];

  for (const row of rows) {
    const ai = row.metrics?.ai;
    if (!ai || !row.started_at) continue;
    if (row.started_at < previousStart) continue;

    const isCurrent = row.started_at >= windowStart;
    const bucket = isCurrent ? current : previous;

    const calls = num(ai.calls);
    const failed = num(ai.failures);
    const tokensIn = num(ai.tokens_in);
    const tokensOut = num(ai.tokens_out);
    const latencyTotal = num(ai.latency_ms_total);
    const samples = num(ai.latency_samples);

    bucket.calls += calls;
    bucket.failures += failed;
    bucket.promptTokens += tokensIn;
    bucket.completionTokens += tokensOut;
    bucket.latencyTotal += latencyTotal;
    bucket.latencyMax = Math.max(bucket.latencyMax, num(ai.latency_ms_max));
    bucket.samples += samples;

    if (isCurrent) {
      const day = shanghaiDay(row.started_at);
      if (day) {
        const point = daily.get(day) ?? { day, calls: 0, failures: 0, totalTokens: 0 };
        point.calls += calls;
        point.failures += failed;
        point.totalTokens += tokensIn + tokensOut;
        daily.set(day, point);
      }

      for (const p of ai.by_purpose ?? []) {
        const key = p.purpose || 'unknown';
        const acc = purposeAcc.get(key) ?? { purpose: key, ...emptyAccum() };
        acc.calls += num(p.calls);
        acc.failures += num(p.failures);
        acc.promptTokens += num(p.tokens_in);
        acc.completionTokens += num(p.tokens_out);
        acc.latencyTotal += num(p.latency_ms_total);
        acc.latencyMax = Math.max(acc.latencyMax, num(p.latency_ms_max));
        acc.samples += num(p.samples);
        purposeAcc.set(key, acc);
      }

      for (const m of ai.by_model ?? []) {
        const key = m.model || 'unknown';
        const acc = modelAcc.get(key) ?? { model: key, ...emptyAccum() };
        acc.calls += num(m.calls);
        acc.failures += num(m.failures);
        acc.promptTokens += num(m.tokens_in);
        acc.completionTokens += num(m.tokens_out);
        acc.latencyTotal += num(m.latency_ms_total);
        acc.samples += num(m.samples);
        modelAcc.set(key, acc);
      }

      for (const detail of ai.failures_detail ?? []) {
        failures.push({
          createdAt: row.started_at,
          purpose: detail.purpose || 'unknown',
          model: detail.model || '',
          statusCode: detail.status ?? null,
          error: (detail.error || '').slice(0, 200) || '（上游未返回错误详情）',
          at: Date.parse(row.started_at),
        });
      }
    }
  }

  // 空白日补 0，理由同 dailySeries：缺日会把「停摆三天」画成一条斜线。
  const series: DailyPoint[] = [];
  for (let offset = days - 1; offset >= 0; offset -= 1) {
    const day = shanghaiDay(new Date(now - offset * DAY_MS).toISOString());
    series.push(daily.get(day) ?? { day, calls: 0, failures: 0, totalTokens: 0 });
  }

  const cur = toTotals(current);
  const prev = toTotals(previous);

  return {
    current: cur,
    previous: prev,
    growth: {
      calls: growth(cur.calls, prev.calls),
      totalTokens: growth(cur.totalTokens, prev.totalTokens),
      failureRate: prev.calls > 0 ? Math.round((cur.failureRate - prev.failureRate) * 10) / 10 : null,
    },
    byPurpose: [...purposeAcc.values()]
      .sort((a, b) => b.calls - a.calls)
      .map(a => ({ purpose: a.purpose, ...toTotals(a) })),
    byModel: [...modelAcc.values()]
      .sort((a, b) => b.calls - a.calls)
      .map(a => ({
        model: a.model,
        calls: a.calls,
        failures: a.failures,
        totalTokens: a.promptTokens + a.completionTokens,
        avgLatencyMs: a.samples > 0 ? round(a.latencyTotal / a.samples) : 0,
      })),
    daily: series,
    recentFailures: failures
      .sort((a, b) => b.at - a.at)
      .slice(0, 8)
      .map(({ at: _at, ...rest }) => rest),
  };
}

// ── 接口响应 ───────────────────────────────────────────────────────────────

export type AiUsageSource = 'calls' | 'runs';

/** GET /api/admin/ai-usage 的返回体。前端按这个结构渲染，后端按它填充。 */
export type AiUsagePayload = {
  schemaVersion: '1';
  generatedAt: string;
  days: number;
  /** 有没有可用的用量数据。false 时 usage 为 null，前端显示初始化提示。 */
  ready: boolean;
  hint?: string;
  /**
   * 用量数据从哪来：
   *   calls = ai_calls 逐次记账表（精确到每次调用的延迟与状态码）
   *   runs  = pipeline_runs.metrics.ai 每轮汇总（表未建时的替代口径）
   * 前端据此决定要不要标注「明细粒度」。
   */
  source?: AiUsageSource;
  usage: {
    current: UsageTotals;
    previous: UsageTotals;
    growth: { calls: number | null; totalTokens: number | null; failureRate: number | null };
    byPurpose: PurposeSummary[];
    byModel: ModelSummary[];
    daily: DailyPoint[];
    recentFailures: FailurePoint[];
  } | null;
  pipeline: { runs: RunPoint[] };
  content: { funnel: FunnelSummary; scoring: ScoringSummary };
  /** 今日预算闸状态。不依赖 ai_calls 表，记账表没建时同样有数。 */
  budget: BudgetSummary;
};
