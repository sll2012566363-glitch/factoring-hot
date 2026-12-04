import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import {
  DEFAULT_DAILY_TOKEN_LIMIT,
  dailyTokenLimit,
  shanghaiDayStartIso,
  summarizeBudget,
} from '../src/lib/ai-usage';
import {
  aggregateUsageLines,
  parseUsageLines,
  type AiUsageLine,
} from '../src/lib/ai-budget';

describe('dailyTokenLimit', () => {
  it('没配环境变量时用默认值', () => {
    assert.equal(dailyTokenLimit(undefined), DEFAULT_DAILY_TOKEN_LIMIT);
    assert.equal(dailyTokenLimit(''), DEFAULT_DAILY_TOKEN_LIMIT);
    assert.equal(dailyTokenLimit('   '), DEFAULT_DAILY_TOKEN_LIMIT);
  });

  it('解析正常数字并取整', () => {
    assert.equal(dailyTokenLimit('1000'), 1000);
    assert.equal(dailyTokenLimit('1500.7'), 1500);
    assert.equal(dailyTokenLimit(2000 as unknown as string), 2000);
  });

  it('显式给 0 或负数表示关掉预算闸，而不是回落默认值', () => {
    assert.equal(dailyTokenLimit('0'), 0);
    assert.equal(dailyTokenLimit('-1'), 0);
  });

  it('非法值回落默认值', () => {
    assert.equal(dailyTokenLimit('abc'), DEFAULT_DAILY_TOKEN_LIMIT);
    assert.equal(dailyTokenLimit('NaN'), DEFAULT_DAILY_TOKEN_LIMIT);
  });
});

describe('shanghaiDayStartIso', () => {
  it('取北京时间当日零点，而不是 UTC 零点', () => {
    // 2026-12-03T17:30:00Z = 北京时间 12-04 01:30，应该落在 12-03T16:00:00Z
    assert.equal(shanghaiDayStartIso(Date.parse('2026-12-03T17:30:00Z')), '2026-12-03T16:00:00.000Z');
  });

  it('北京时间早八点前仍算前一天（UTC 日界线陷阱）', () => {
    // 2026-12-03T23:30:00Z = 北京时间 12-04 07:30
    assert.equal(shanghaiDayStartIso(Date.parse('2026-12-03T23:30:00Z')), '2026-12-03T16:00:00.000Z');
  });

  it('北京时间过零点后跳到新的一天', () => {
    // 2026-12-04T16:00:00Z = 北京时间 12-05 00:00
    assert.equal(shanghaiDayStartIso(Date.parse('2026-12-04T16:00:00Z')), '2026-12-04T16:00:00.000Z');
  });
});

describe('parseUsageLines', () => {
  it('坏行与半行 JSON 直接跳过，不影响其他行', () => {
    const text = [
      '{"kind":"call","purpose":"score","model":"deepseek-chat","ok":true,"tokensIn":100,"tokensOut":20}',
      'not json at all',
      '{"kind":"call","purpose":"pre_fil', // 进程被 SIGKILL 时可能留下的半行
      '{"kind":"budget","purpose":"score","used":2000000,"limit":2000000}',
    ].join('\n');
    const lines = parseUsageLines(text);
    assert.equal(lines.length, 2);
    assert.equal(lines[0].kind, 'call');
    assert.equal(lines[1].kind, 'budget');
  });

  it('缺 token 字段按 0 处理，不产生 NaN', () => {
    const lines = parseUsageLines('{"kind":"call","purpose":"score","model":"m","ok":true}');
    assert.equal(lines.length, 1);
    const call = lines[0] as Extract<AiUsageLine, { kind: 'call' }>;
    assert.equal(call.tokensIn, 0);
    assert.equal(call.tokensOut, 0);
  });

  it('空内容返回空数组', () => {
    assert.deepEqual(parseUsageLines(''), []);
    assert.deepEqual(parseUsageLines('\n\n'), []);
  });
});

describe('aggregateUsageLines', () => {
  it('累加调用数、失败数与 token', () => {
    const totals = aggregateUsageLines([
      { kind: 'call', purpose: 'score', model: 'deepseek-chat', ok: true, tokensIn: 100, tokensOut: 20 },
      { kind: 'call', purpose: 'score', model: 'deepseek-chat', ok: false, tokensIn: 50, tokensOut: 0 },
      { kind: 'call', purpose: 'pre_filter', model: 'deepseek-chat', ok: true, tokensIn: 30, tokensOut: 5 },
    ]);
    assert.equal(totals.calls, 3);
    assert.equal(totals.failures, 1);
    assert.equal(totals.tokensIn, 180);
    assert.equal(totals.tokensOut, 25);
    assert.equal(totals.totalTokens, 205);
    assert.equal(totals.model, 'deepseek-chat');
    assert.equal(totals.budgetExceeded, false);
  });

  it('预算标记单独一行就能把 budgetExceeded 点亮，不计入调用数', () => {
    const totals = aggregateUsageLines([
      { kind: 'call', purpose: 'score', model: 'm', ok: true, tokensIn: 10, tokensOut: 1 },
      { kind: 'budget', purpose: 'score', used: 2_000_000, limit: 2_000_000 },
    ]);
    assert.equal(totals.calls, 1);
    assert.equal(totals.budgetExceeded, true);
  });

  it('多个模型去重后用顿号连接', () => {
    const totals = aggregateUsageLines([
      { kind: 'call', purpose: 'score', model: 'deepseek-chat', ok: true, tokensIn: 1, tokensOut: 1 },
      { kind: 'call', purpose: 'score', model: 'qwen-plus', ok: true, tokensIn: 1, tokensOut: 1 },
      { kind: 'call', purpose: 'score', model: 'deepseek-chat', ok: true, tokensIn: 1, tokensOut: 1 },
    ]);
    assert.equal(totals.model, 'deepseek-chat、qwen-plus');
  });

  it('空数组给出全零，model 为 null', () => {
    const totals = aggregateUsageLines([]);
    assert.equal(totals.calls, 0);
    assert.equal(totals.totalTokens, 0);
    assert.equal(totals.model, null);
    assert.equal(totals.budgetExceeded, false);
  });
});

describe('summarizeBudget', () => {
  const now = Date.parse('2026-12-03T17:30:00Z'); // 北京时间 12-04 01:30
  const today = '2026-12-04T01:00:00.000Z';
  const yesterday = '2026-12-03T10:00:00.000Z';

  it('只统计今日零点的行，昨天的用量不算进来', () => {
    const summary = summarizeBudget([
      { started_at: today, metrics: { ai: { calls: 2, tokens_in: 1000, tokens_out: 200 } } },
      { started_at: yesterday, metrics: { ai: { calls: 9, tokens_in: 99999, tokens_out: 99999 } } },
    ], 1_000_000, now);
    assert.equal(summary.runs, 1);
    assert.equal(summary.calls, 2);
    assert.equal(summary.totalTokens, 1200);
    assert.equal(summary.hasData, true);
    assert.equal(summary.exceeded, false);
  });

  it('没有 ai 字段的老记录不计入轮次数', () => {
    const summary = summarizeBudget([
      { started_at: today, metrics: { steps_ok: 6, steps_total: 6 } },
    ], 1_000_000, now);
    assert.equal(summary.runs, 0);
    assert.equal(summary.hasData, false);
    assert.equal(summary.totalTokens, 0);
  });

  it('达到上限即判超限', () => {
    const summary = summarizeBudget([
      { started_at: today, metrics: { ai: { calls: 1, tokens_in: 800_000, tokens_out: 200_000 } } },
    ], 1_000_000, now);
    assert.equal(summary.exceeded, true);
  });

  it('某一轮明确记了 budget_exceeded 就判超限，即使总量算出来很小', () => {
    // 这一轮里子进程发现超预算后拒发请求，所以 token 反而只有一点点。
    const summary = summarizeBudget([
      { started_at: today, metrics: { ai: { calls: 0, tokens_in: 0, tokens_out: 0, budget_exceeded: true } } },
    ], 1_000_000, now);
    assert.equal(summary.exceeded, true);
  });

  it('limit=0 表示关闭预算闸，永不算超限', () => {
    const summary = summarizeBudget([
      { started_at: today, metrics: { ai: { calls: 5, tokens_in: 9_000_000, tokens_out: 1_000_000 } } },
    ], 0, now);
    assert.equal(summary.limit, 0);
    assert.equal(summary.exceeded, false);
  });

  it('空输入不崩，hasData=false', () => {
    const summary = summarizeBudget([], 1_000_000, now);
    assert.equal(summary.runs, 0);
    assert.equal(summary.hasData, false);
    assert.equal(summary.exceeded, false);
  });
});
