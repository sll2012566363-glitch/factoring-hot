import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { deriveAiStatus, STALE_MINUTES, type PipelineRunRow } from '../src/lib/pipeline-status';

const NOW = Date.parse('2026-12-03T12:00:00Z');
const mk = (over: Partial<PipelineRunRow> = {}): PipelineRunRow => ({
  status: 'finished',
  trigger: 'realtime',
  started_at: new Date(NOW - 10 * 60000).toISOString(),
  finished_at: new Date(NOW - 5 * 60000).toISOString(),
  metrics: { steps_ok: 5, steps_total: 5 },
  ...over,
});

describe('deriveAiStatus', () => {
  it('没有记录时报 unknown', () => {
    const s = deriveAiStatus(null, NOW);
    assert.equal(s.mode, 'unknown');
    assert.equal(s.minutesSinceRun, null);
    assert.deepEqual(s.degradedSteps, []);
  });

  it('刚跑完且无降级标记 → llm', () => {
    const s = deriveAiStatus(mk(), NOW);
    assert.equal(s.mode, 'llm');
    assert.equal(s.minutesSinceRun, 10);
    assert.equal(s.lastRunStatus, 'finished');
  });

  it('metrics.degraded 为 true → degraded，且优先于 stale', () => {
    const s = deriveAiStatus(
      mk({
        started_at: new Date(NOW - 600 * 60000).toISOString(),
        metrics: { steps_ok: 5, steps_total: 5, degraded: true, degraded_steps: ['4/6 LLM评分'] },
      }),
      NOW,
    );
    assert.equal(s.mode, 'degraded');
    assert.match(s.message, /4\/6 LLM评分/);
    assert.deepEqual(s.degradedSteps, ['4/6 LLM评分']);
  });

  it('只有 degraded_steps 也算降级', () => {
    const s = deriveAiStatus(mk({ metrics: { degraded_steps: ['4/5 LLM评分'] } }), NOW);
    assert.equal(s.mode, 'degraded');
  });

  it('超过阈值没有新记录 → stale', () => {
    const s = deriveAiStatus(
      mk({ started_at: new Date(NOW - (STALE_MINUTES + 30) * 60000).toISOString() }),
      NOW,
    );
    assert.equal(s.mode, 'stale');
    assert.match(s.message, /调度可能中断/);
  });

  it('阈值边界内不算 stale', () => {
    const s = deriveAiStatus(
      mk({ started_at: new Date(NOW - STALE_MINUTES * 60000).toISOString() }),
      NOW,
    );
    assert.equal(s.mode, 'llm');
  });

  it('时间戳非法时不误判成 stale', () => {
    const s = deriveAiStatus(mk({ started_at: 'not-a-date' }), NOW);
    assert.equal(s.minutesSinceRun, null);
    assert.equal(s.mode, 'llm');
  });
});

describe('derived status · 人工关闭（off）', () => {
  it('metrics.ai_disabled 非空 → off，并说明关的是哪一类', () => {
    const s = deriveAiStatus(mk({ metrics: { steps_ok: 5, steps_total: 5, ai_disabled: ['score'] } }), NOW);
    assert.equal(s.mode, 'off');
    assert.deepEqual(s.disabledPurposes, ['score']);
    assert.ok(s.message.includes('score'));
  });

  it('人工关闭优先于降级：开关关着的时候，降级是预期结果不是故障', () => {
    const s = deriveAiStatus(
      mk({ metrics: { steps_ok: 4, steps_total: 5, degraded: true, degraded_steps: ['4/5 LLM评分'], ai_disabled: ['score'] } }),
      NOW
    );
    assert.equal(s.mode, 'off');
  });

  it('老记录没有 ai_disabled 字段 → 仍然是 llm，不倒推成 osff', () => {
    const s = deriveAiStatus(mk(), NOW);
    assert.equal(s.mode, 'llm');
    assert.deepEqual(s.disabledPurposes, []);
  });

  it('空数组不算关闭', () => {
    const s = deriveAiStatus(mk({ metrics: { steps_ok: 5, steps_total: 5, ai_disabled: [] } }), NOW);
    assert.equal(s.mode, 'llm');
  });
});
