import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { aggregateUsageLines, parseUsageLines } from '../src/lib/ai-budget';
import { usageFromRuns, type RunAiSourceRow } from '../src/lib/ai-usage';

/**
 * 这两个函数是「ai_calls 表建不起来」时的替代口径：
 * 子进程中转文件 → metrics.ai → 后台用量面板。
 * 口径错了不会报错，只会让面板上的数字悄悄失真，所以逐项钉住。
 */

const NOW = Date.parse('2026-12-04T04:00:00Z'); // 北京时间 12-04 12:00

function line(over: Record<string, unknown> = {}) {
  return {
    kind: 'call' as const,
    purpose: 'score',
    model: 'deepseek-chat',
    ok: true,
    tokensIn: 100,
    tokensOut: 20,
    latencyMs: 1000,
    status: null as number | null,
    ...over,
  };
}

describe('aggregateUsageLines：按用途/按模型/延迟/失败明细', () => {
  it('把一次调用的各项摊到总数、用途、模型三个桶里', () => {
    const totals = aggregateUsageLines([
      line({ purpose: 'score', model: 'deepseek-chat', tokensIn: 100, tokensOut: 20, latencyMs: 1200 }),
      line({ purpose: 'score', model: 'deepseek-chat', tokensIn: 80, tokensOut: 10, latencyMs: 800 }),
      line({ purpose: 'pre_filter', model: 'deepseek-chat', tokensIn: 50, tokensOut: 5, latencyMs: 400 }),
    ]);

    assert.equal(totals.calls, 3);
    assert.equal(totals.failures, 0);
    assert.equal(totals.tokensIn, 230);
    assert.equal(totals.tokensOut, 35);
    assert.equal(totals.totalTokens, 265);

    // 延迟只留总和与最大值，均值的分母单独记，避免拿「有延迟的调用数」当总调用数
    assert.equal(totals.latencyMsTotal, 2400);
    assert.equal(totals.latencyMsMax, 1200);
    assert.equal(totals.latencySamples, 3);

    const score = totals.byPurpose.find(p => p.purpose === 'score');
    assert.ok(score);
    assert.equal(score.calls, 2);
    assert.equal(score.tokensIn, 180);
    assert.equal(score.latencyMsTotal, 2000);
    assert.equal(score.latencyMsMax, 1200);

    assert.equal(totals.byPurpose[0].purpose, 'score'); // 调用多的排前面
    assert.equal(totals.byModel.length, 1);
    assert.equal(totals.byModel[0].calls, 3);
  });

  it('缺 latencyMs 的老记录不计入延迟样本，但仍计入调用数', () => {
    const totals = aggregateUsageLines([
      line({ latencyMs: undefined }),
      line({ latencyMs: 600 }),
    ]);
    assert.equal(totals.calls, 2);
    assert.equal(totals.latencySamples, 1);
    assert.equal(totals.latencyMsTotal, 600);
    assert.equal(totals.latencyMsMax, 600);
  });

  it('失败调用进 failuresDetail，成功的即使带 error 字段也不记', () => {
    const totals = aggregateUsageLines([
      line({ ok: false, status: 429, error: 'Rate limit exceeded' }),
      line({ ok: true, error: '不该被记录' }),
    ]);
    assert.equal(totals.failures, 1);
    assert.equal(totals.failuresDetail.length, 1);
    assert.equal(totals.failuresDetail[0].status, 429);
    assert.equal(totals.failuresDetail[0].error, 'Rate limit exceeded');
  });

  it('失败明细最多留 20 条，不让一轮的异常把 metrics 撑爆', () => {
    const many = Array.from({ length: 30 }, (_, i) => line({ ok: false, error: `e${i}` }));
    const totals = aggregateUsageLines(many);
    assert.equal(totals.failures, 30);
    assert.equal(totals.failuresDetail.length, 20);
  });

  it('中转文件解析能带回延迟、状态码与失败原因', () => {
    const text = [
      JSON.stringify({ kind: 'call', purpose: 'score', model: 'm', ok: false, tokensIn: 1, tokensOut: 2, latencyMs: 350, status: 500, error: 'boom' }),
      JSON.stringify({ kind: 'call', purpose: 'score', model: 'm', ok: true, tokensIn: 3, tokensOut: 4, latencyMs: 120 }),
      '坏行不是 JSON',
    ].join('\n');

    const lines = parseUsageLines(text);
    assert.equal(lines.length, 2);
    const first = lines[0] as Extract<typeof lines[number], { kind: 'call' }>;
    assert.equal(first.latencyMs, 350);
    assert.equal(first.status, 500);
    assert.equal(first.error, 'boom');
    // 成功的那行不该保留 error
    assert.equal((lines[1] as { error?: string }).error, undefined);
  });
});

describe('usageFromRuns：用每轮汇总还原用量视图', () => {
  const rows: RunAiSourceRow[] = [
    {
      started_at: '2026-12-04T03:37:00Z',
      metrics: {
        ai: {
          calls: 3,
          failures: 0,
          tokens_in: 1955,
          tokens_out: 219,
          total_tokens: 2174,
          model: 'deepseek-chat',
          budget_exceeded: false,
          latency_ms_total: 9000,
          latency_ms_max: 4000,
          latency_samples: 3,
          by_purpose: [
            { purpose: 'pre_filter', calls: 1, failures: 0, tokens_in: 1000, tokens_out: 100, latency_ms_total: 5000, latency_ms_max: 5000, samples: 1 },
            { purpose: 'score', calls: 2, failures: 0, tokens_in: 955, tokens_out: 119, latency_ms_total: 4000, latency_ms_max: 2500, samples: 2 },
          ],
          by_model: [
            { model: 'deepseek-chat', calls: 3, failures: 0, tokens_in: 1955, tokens_out: 219, latency_ms_total: 9000, samples: 3 },
          ],
          failures_detail: [],
        },
      },
    },
    {
      started_at: '2026-12-03T11:25:00Z',
      metrics: {
        ai: {
          calls: 5,
          failures: 2,
          tokens_in: 500,
          tokens_out: 50,
          latency_ms_total: 2000,
          latency_ms_max: 1000,
          latency_samples: 5,
          by_purpose: [
            { purpose: 'score', calls: 5, failures: 2, tokens_in: 500, tokens_out: 50, latency_ms_total: 2000, latency_ms_max: 1000, samples: 5 },
          ],
          by_model: [],
          failures_detail: [
            { purpose: 'score', model: 'deepseek-chat', status: 429, error: 'rate limited' },
          ],
        },
      },
    },
    // 上一窗口：只用来算环比
    {
      started_at: '2026-11-20T10:00:00Z',
      metrics: { ai: { calls: 10, failures: 0, tokens_in: 100, tokens_out: 10 } },
    },
    // 没调用模型的轮次不该污染任何一项
    { started_at: '2026-12-04T03:47:00Z', metrics: { ai: null } },
    { started_at: '2026-12-04T03:57:00Z', metrics: null },
  ];

  it('当前窗口与上一窗口按时间切开', () => {
    const usage = usageFromRuns(rows, 7, NOW);
    assert.equal(usage.current.calls, 8); // 3 + 5，不含上一窗口的 10
    assert.equal(usage.previous.calls, 10);
    assert.equal(usage.current.failures, 2);
    assert.equal(usage.current.failureRate, 25);
    assert.equal(usage.current.totalTokens, 1955 + 219 + 500 + 50);
  });

  it('延迟用总和/样本数，峰值取各轮最大', () => {
    const usage = usageFromRuns(rows, 7, NOW);
    assert.equal(usage.current.avgLatencyMs, Math.round((9000 + 2000) / 8));
    assert.equal(usage.current.p95LatencyMs, 4000);
  });

  it('按用途跨轮次合并', () => {
    const usage = usageFromRuns(rows, 7, NOW);
    const score = usage.byPurpose.find(p => p.purpose === 'score');
    assert.ok(score);
    assert.equal(score.calls, 7); // 2 + 5
    assert.equal(score.failures, 2);
    assert.equal(score.avgLatencyMs, Math.round((4000 + 2000) / 7));
  });

  it('按天序列补齐到 days 天，缺的那天是 0', () => {
    const usage = usageFromRuns(rows, 7, NOW);
    assert.equal(usage.daily.length, 7);
    const today = usage.daily.at(-1);
    assert.equal(today?.day, '2026-12-04');
    assert.equal(today?.calls, 3);
    const empty = usage.daily.find(d => d.day === '2026-12-02');
    assert.equal(empty?.calls, 0);
  });

  it('失败明细带上是哪一轮的（轮次时间即明细时间）', () => {
    const usage = usageFromRuns(rows, 7, NOW);
    assert.equal(usage.recentFailures.length, 1);
    assert.equal(usage.recentFailures[0].createdAt, '2026-12-03T11:25:00Z');
    assert.equal(usage.recentFailures[0].statusCode, 429);
    assert.equal(usage.recentFailures[0].error, 'rate limited');
  });

  it('老记录只有总数、没有 by_purpose 时不崩，也不编造拆分', () => {
    const usage = usageFromRuns([rows[2]], 7, NOW);
    assert.equal(usage.current.calls, 0);
    assert.equal(usage.byPurpose.length, 0);
    assert.equal(usage.byModel.length, 0);
    assert.equal(usage.previous.calls, 10);
  });
});
