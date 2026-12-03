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

export type RunRow = {
  status: string;
  trigger: string | null;
  started_at: string;
  finished_at: string | null;
  metrics: { steps_ok?: number; steps_total?: number; degraded?: boolean; degraded_steps?: string[] } | null;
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

// ── 接口响应 ───────────────────────────────────────────────────────────────

/** GET /api/admin/ai-usage 的返回体。前端按这个结构渲染，后端按它填充。 */
export type AiUsagePayload = {
  schemaVersion: '1';
  generatedAt: string;
  days: number;
  /** 记账表是否已建立。false 时 usage 为 null，前端显示初始化提示。 */
  ready: boolean;
  hint?: string;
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
};
