import assert from 'node:assert/strict';
import test from 'node:test';

import {
  SCORE_TIERS,
  TIER_FLOOR_RAW_SCORE,
  TIER_LABELS,
  formatTierScore,
  tierName,
  toTierScore,
} from '../src/lib/score-tier';

test('对外只有五档：100 / 90 / 80 / 70 / 60', () => {
  assert.deepEqual([...SCORE_TIERS], [100, 90, 80, 70, 60]);
  for (const tier of SCORE_TIERS) {
    assert.ok(TIER_LABELS[tier].name, `${tier} 缺语义名`);
  }
});

test('原始分映射到档位', () => {
  assert.equal(toTierScore(79), 100);
  assert.equal(toTierScore(48), 100);
  assert.equal(toTierScore(47), 90);
  assert.equal(toTierScore(38), 90);
  assert.equal(toTierScore(37), 80);
  assert.equal(toTierScore(22), 80);
  assert.equal(toTierScore(21), 70);
  assert.equal(toTierScore(10), 70);
  assert.equal(toTierScore(9), 60);
  assert.equal(toTierScore(6), 60);
});

test('低于发布线、缺失、脏数据都不给档', () => {
  assert.equal(toTierScore(TIER_FLOOR_RAW_SCORE - 1), null);
  assert.equal(toTierScore(0), null);
  assert.equal(toTierScore(null), null);
  assert.equal(toTierScore(undefined), null);
  assert.equal(toTierScore('abc'), null);
  assert.equal(toTierScore(Number.NaN), null);
});

test('字符串数字也能吃（数据库 numeric 会以字符串回来）', () => {
  assert.equal(toTierScore('25'), 80);
  assert.equal(toTierScore('8'), 60);
});

test('中位数文章显示 80 分，不再是 25 分', () => {
  // 入选文章原始分中位数 = 25，这正是"满屏 25 分"的来源
  assert.equal(toTierScore(25), 80);
});

test('展示文案', () => {
  assert.equal(formatTierScore(30), '80 分');
  assert.equal(formatTierScore(null), '待评估');
  assert.equal(formatTierScore(2), '待评估');
  assert.equal(tierName(100), '必读');
  assert.equal(tierName(null), '待评估');
});
