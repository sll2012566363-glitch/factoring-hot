import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import {
  byPurpose,
  dailySeries,
  growth,
  percentile,
  recentFailures,
  recentRuns,
  shanghaiDay,
  summarizeCalls,
  summarizeFunnel,
  summarizeScoring,
  type AiCallRow,
  type FunnelRow,
  type RunRow,
} from '../src/lib/ai-usage';

const mkCall = (over: Partial<AiCallRow> = {}): AiCallRow => ({
  created_at: '2026-12-03T04:00:00.000Z',
  purpose: 'score',
  model: 'deepseek-chat',
  ok: true,
  latency_ms: 1200,
  status_code: 200,
  prompt_tokens: 800,
  completion_tokens: 200,
  total_tokens: 1000,
  error: null,
  ...over,
});

describe('percentile', () => {
  it('空数组返回 0，不返回 NaN', () => {
    assert.equal(percentile([], 95), 0);
  });

  it('最近秩法：10 个值取 P95 命中最大值', () => {
    assert.equal(percentile([1, 2, 3, 4, 5, 6, 7, 8, 9, 10], 95), 10);
  });

  it('单个值任何分位都是它自己', () => {
    assert.equal(percentile([42], 50), 42);
  });
});

describe('summarizeCalls', () => {
  it('空数组返回全零而不是空对象', () => {
    const totals = summarizeCalls([]);
    assert.equal(totals.calls, 0);
    assert.equal(totals.failureRate, 0);
    assert.equal(totals.avgLatencyMs, 0);
    assert.equal(totals.p95LatencyMs, 0);
  });

  it('统计调用、失败与失败率', () => {
    const totals = summarizeCalls([mkCall(), mkCall({ ok: false }), mkCall({ ok: false }), mkCall()]);
    assert.equal(totals.calls, 4);
    assert.equal(totals.failures, 2);
    assert.equal(totals.failureRate, 50);
  });

  it('total_tokens 缺失时用输入+输出兜底', () => {
    const totals = summarizeCalls([mkCall({ total_tokens: null, prompt_tokens: 300, completion_tokens: 120 })]);
    assert.equal(totals.totalTokens, 420);
    assert.equal(totals.promptTokens, 300);
    assert.equal(totals.completionTokens, 120);
  });

  it('延迟忽略 null 与负数，只按有效值算平均和 P95', () => {
    const totals = summarizeCalls([
      mkCall({ latency_ms: 100 }),
      mkCall({ latency_ms: 200 }),
      mkCall({ latency_ms: null }),
      mkCall({ latency_ms: -5 }),
    ]);
    assert.equal(totals.avgLatencyMs, 150);
    assert.equal(totals.p95LatencyMs, 200);
  });
});

describe('byPurpose / byModel', () => {
  it('按调用量降序分组', () => {
    const rows = [
      mkCall({ purpose: 'probe' }),
      mkCall({ purpose: 'score' }),
      mkCall({ purpose: 'score' }),
      mkCall({ purpose: 'score', ok: false }),
    ];
    const purposes = byPurpose(rows);
    assert.deepEqual(purposes.map((row) => row.purpose), ['score', 'probe']);
    assert.equal(purposes[0].calls, 3);
    assert.equal(purposes[0].failures, 1);
  });

  it('purpose 为空串时归入 unknown，不产生空键', () => {
    assert.equal(byPurpose([mkCall({ purpose: '' })])[0].purpose, 'unknown');
  });
});

describe('shanghaiDay / dailySeries', () => {
  it('UTC 16:00 已属北京次日', () => {
    assert.equal(shanghaiDay('2026-12-03T16:00:00.000Z'), '2026-12-04');
    assert.equal(shanghaiDay('2026-12-03T15:59:00.000Z'), '2026-12-03');
  });

  it('非法时间戳返回空串，不抛错', () => {
    assert.equal(shanghaiDay('not-a-date'), '');
  });

  it('长度恒为 days，空白日补 0', () => {
    const now = Date.parse('2026-12-03T04:00:00.000Z');
    const series = dailySeries([mkCall({ created_at: '2026-12-03T04:00:00.000Z' })], 3, now);
    assert.equal(series.length, 3);
    assert.deepEqual(series.map((point) => point.day), ['2026-12-01', '2026-12-02', '2026-12-03']);
    assert.equal(series[0].calls, 0);
    assert.equal(series[2].calls, 1);
  });

  it('同一天的多次调用合并计数并累计 token', () => {
    const now = Date.parse('2026-12-03T04:00:00.000Z');
    const series = dailySeries([mkCall(), mkCall({ ok: false })], 1, now);
    assert.equal(series[0].calls, 2);
    assert.equal(series[0].failures, 1);
    assert.equal(series[0].totalTokens, 2000);
  });
});

describe('growth', () => {
  it('上期为 0 时返回 null，不返回 100% 或无穷大', () => {
    assert.equal(growth(10, 0), null);
  });

  it('正常计算涨跌幅并保留一位小数', () => {
    assert.equal(growth(150, 100), 50);
    assert.equal(growth(80, 100), -20);
    assert.equal(growth(0, 100), -100);
  });
});

describe('recentFailures', () => {
  it('只取失败、按时间倒序、限制条数', () => {
    const rows = [
      mkCall({ ok: false, created_at: '2026-12-01T00:00:00.000Z', error: '旧错误' }),
      mkCall({ ok: true }),
      mkCall({ ok: false, created_at: '2026-12-03T00:00:00.000Z', error: '新错误' }),
    ];
    const failures = recentFailures(rows, 1);
    assert.equal(failures.length, 1);
    assert.equal(failures[0].error, '新错误');
  });

  it('错误信息截断到 200 字，空错误给占位文案', () => {
    const failures = recentFailures([
      mkCall({ ok: false, error: 'x'.repeat(500) }),
      mkCall({ ok: false, error: null }),
    ]);
    assert.equal(failures[0].error.length, 200);
    assert.equal(failures[1].error, '（上游未返回错误详情）');
  });
});

const mkArticle = (over: Partial<FunnelRow> = {}): FunnelRow => ({
  status: 'pending',
  pre_filtered: true,
  is_selected: false,
  score: null,
  scoring_method: null,
  score_dimensions: null,
  ...over,
});

describe('summarizeFunnel', () => {
  it('按状态分三类，算出留下率与入选率', () => {
    const funnel = summarizeFunnel([
      mkArticle({ status: 'rejected' }),
      mkArticle({ status: 'rejected' }),
      mkArticle({ status: 'pending' }),
      mkArticle({ status: 'selected', is_selected: true }),
    ]);
    assert.equal(funnel.total, 4);
    assert.equal(funnel.rejected, 2);
    assert.equal(funnel.pending, 1);
    assert.equal(funnel.selected, 1);
    assert.equal(funnel.keptRate, 50);
    assert.equal(funnel.selectedRate, 25);
  });

  it('is_selected 为 true 但状态仍是 rejected 时算淘汰，不算入选', () => {
    const funnel = summarizeFunnel([mkArticle({ status: 'rejected', is_selected: true })]);
    assert.equal(funnel.rejected, 1);
    assert.equal(funnel.selected, 0);
  });

  it('空数据不产生除零 NaN', () => {
    const funnel = summarizeFunnel([]);
    assert.equal(funnel.keptRate, 0);
    assert.equal(funnel.selectedRate, 0);
  });
});

describe('summarizeScoring', () => {
  it('只统计有分数的行，规则与模型分别计数', () => {
    const scoring = summarizeScoring([
      mkArticle({ score: 40, scoring_method: 'llm', score_dimensions: { frontier: 10, regulatory: 10 } }),
      mkArticle({ score: 20, scoring_method: 'rule', score_dimensions: { frontier: 4, regulatory: 8 } }),
      mkArticle({ score: null, scoring_method: null }),
    ]);
    assert.equal(scoring.scored, 2);
    assert.equal(scoring.llm, 1);
    assert.equal(scoring.rule, 1);
    assert.equal(scoring.llmRate, 50);
    assert.equal(scoring.avgScore, 30);
  });

  it('五维均值按实际出现次数算，未出现的维度给 null 而不是 0', () => {
    const scoring = summarizeScoring([
      mkArticle({ score: 10, scoring_method: 'llm', score_dimensions: { frontier: 6 } }),
      mkArticle({ score: 10, scoring_method: 'llm', score_dimensions: { frontier: 2 } }),
    ]);
    const frontier = scoring.dimensions.find((dim) => dim.key === 'frontier');
    const dispute = scoring.dimensions.find((dim) => dim.key === 'dispute');
    assert.equal(frontier?.value, 4);
    // 0 和「没有数据」是两件事，不能混成同一个数字
    assert.equal(dispute?.value, null);
  });

  it('维度里的非数字值被忽略，不污染均值', () => {
    const scoring = summarizeScoring([
      mkArticle({ score: 9, scoring_method: 'llm', score_dimensions: { frontier: 8, regulatory: '高' as unknown as number } }),
    ]);
    assert.equal(scoring.dimensions.find((dim) => dim.key === 'frontier')?.value, 8);
    assert.equal(scoring.dimensions.find((dim) => dim.key === 'regulatory')?.value, null);
  });

  it('没有评分数据时 avgScore 为 null，llmRate 为 0', () => {
    const scoring = summarizeScoring([mkArticle()]);
    assert.equal(scoring.scored, 0);
    assert.equal(scoring.avgScore, null);
    assert.equal(scoring.llmRate, 0);
  });
});

const mkRun = (over: Partial<RunRow> = {}): RunRow => ({
  status: 'finished',
  trigger: 'realtime',
  started_at: '2026-12-03T04:00:00.000Z',
  finished_at: '2026-12-03T04:10:00.000Z',
  metrics: { steps_ok: 6, steps_total: 6 },
  ...over,
});

describe('recentRuns', () => {
  it('只有 metrics.degraded 明确为 true 才算降级', () => {
    const runs = recentRuns([
      mkRun({ metrics: { steps_ok: 5, steps_total: 6, degraded: true, degraded_steps: ['score'] } }),
      // 老记录没有 degraded 字段：状态 finished 不能倒推成降级
      mkRun({ metrics: { steps_ok: 6, steps_total: 6 } }),
      mkRun({ metrics: null }),
    ]);
    assert.equal(runs[0].degraded, true);
    assert.deepEqual(runs[0].degradedSteps, ['score']);
    assert.equal(runs[1].degraded, false);
    assert.equal(runs[2].degraded, false);
    assert.equal(runs[2].stepsTotal, 0);
  });

  it('按传入顺序截断，不重新排序（库里已按时间倒序取）', () => {
    const runs = recentRuns([mkRun(), mkRun(), mkRun()], 2);
    assert.equal(runs.length, 2);
  });
});
