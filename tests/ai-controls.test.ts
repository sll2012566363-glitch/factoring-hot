import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import {
  ALL_ON,
  disabledPurposes,
  isPurposeEnabled,
  parseControlRows,
  type AiControls,
} from '../src/lib/ai-controls';
import { applyControlsToEnv, CONTROLS_ENV_KEYS, controlsFromEnv } from '../src/lib/ai-controls-env';

const mk = (over: Partial<AiControls> = {}): AiControls => ({ ...ALL_ON, ...over });

describe('parseControlRows', () => {
  it('两行都在且都开 → 全开', () => {
    const parsed = parseControlRows([
      { purpose: 'pre_filter', enabled: true, updated_at: '2026-12-01T00:00:00Z' },
      { purpose: 'score', enabled: true, updated_at: '2026-12-02T00:00:00Z' },
    ]);
    assert.equal(parsed.pre_filter, true);
    assert.equal(parsed.score, true);
    assert.equal(parsed.updatedAt, '2026-12-02T00:00:00Z');
  });

  it('关掉评分只影响评分', () => {
    const parsed = parseControlRows([
      { purpose: 'pre_filter', enabled: true, updated_at: '2026-12-01T00:00:00Z' },
      { purpose: 'score', enabled: false, updated_at: '2026-12-01T00:00:00Z' },
    ]);
    assert.equal(parsed.pre_filter, true);
    assert.equal(parsed.score, false);
  });

  it('缺行一律当开启——开关的意义是主动关机，不是靠缺数据关机', () => {
    const parsed = parseControlRows([{ purpose: 'score', enabled: false, updated_at: null }]);
    assert.equal(parsed.pre_filter, true);
    assert.equal(parsed.score, false);
  });

  it('enabled 为 null 当开启（失败即放行）', () => {
    const parsed = parseControlRows([{ purpose: 'score', enabled: null, updated_at: null }]);
    assert.equal(parsed.score, true);
  });

  it('不认识的 purpose 直接忽略，不会凭空多出一个开关', () => {
    const parsed = parseControlRows([{ purpose: 'probe', enabled: false, updated_at: null }]);
    assert.equal(parsed.pre_filter, true);
    assert.equal(parsed.score, true);
  });

  it('updatedAt 取最新的一条，非法时间戳忽略', () => {
    const parsed = parseControlRows([
      { purpose: 'pre_filter', enabled: true, updated_at: 'not-a-date' },
      { purpose: 'score', enabled: true, updated_at: '2026-12-03T00:00:00Z' },
    ]);
    assert.equal(parsed.updatedAt, '2026-12-03T00:00:00Z');
  });
});

describe('isPurposeEnabled / disabledPurposes', () => {
  it('按用途取值', () => {
    const controls = mk({ score: false });
    assert.equal(isPurposeEnabled(controls, 'score'), false);
    assert.equal(isPurposeEnabled(controls, 'pre_filter'), true);
  });

  it('列出的永远是关掉的那些', () => {
    assert.deepEqual(disabledPurposes(mk()), []);
    assert.deepEqual(disabledPurposes(mk({ score: false })), ['score']);
    assert.deepEqual(disabledPurposes(mk({ score: false, pre_filter: false })), ['pre_filter', 'score']);
  });
});

describe('controlsFromEnv / applyControlsToEnv', () => {
  const original = CONTROLS_ENV_KEYS.map((key) => [key, process.env[key]] as const);

  function restore() {
    for (const [key, value] of original) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
  }

  it('没有环境变量时返回 null，让调用方自己去读云库', () => {
    for (const key of CONTROLS_ENV_KEYS) delete process.env[key];
    assert.equal(controlsFromEnv(), null);
    restore();
  });

  it('父进程写进环境变量后，子进程不再重复读云库', () => {
    applyControlsToEnv(mk({ score: false }));
    const fromEnv = controlsFromEnv();
    assert.ok(fromEnv);
    assert.equal(fromEnv?.score, false);
    assert.equal(fromEnv?.pre_filter, true);
    restore();
  });

  it('只有任一变量存在就认，缺的那个按开启处理', () => {
    for (const key of CONTROLS_ENV_KEYS) delete process.env[key];
    process.env.AI_CONTROL_SCORE = 'off';
    const fromEnv = controlsFromEnv();
    assert.equal(fromEnv?.score, false);
    assert.equal(fromEnv?.pre_filter, true);
    restore();
  });
});
