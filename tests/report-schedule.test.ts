import assert from 'node:assert/strict';
import test from 'node:test';

import {
  beijingHour,
  beijingToday,
  isDue,
  isoWeekSunday,
  latestServableDate,
  monthEnd,
  notDueReason,
  publishAt,
  shiftDate,
} from '../src/lib/report-schedule';

// 北京时间 = UTC+8。下面的固定时刻都用 UTC 写，方便推算。
// 2026-12-02T05:04:00Z = 12-02 13:04 北京时间（真实 bug 发生的那一刻）
const BUG_MOMENT = new Date('2026-12-02T05:04:00Z');
// 2026-12-02T10:00:00Z = 12-02 18:00 北京时间
const PUBLISH_MOMENT = new Date('2026-12-02T10:00:00Z');
// 2026-12-02T09:59:00Z = 12-02 17:59 北京时间
const ONE_MIN_BEFORE = new Date('2026-12-02T09:59:00Z');

test('北京时间换算不受运行机器时区影响', () => {
  assert.equal(beijingToday(BUG_MOMENT), '2026-12-02');
  assert.equal(beijingHour(BUG_MOMENT), 13);
  assert.equal(beijingHour(PUBLISH_MOMENT), 18);
});

test('日报：18:00 之前不许出今天的', () => {
  assert.equal(isDue('2026-12-02', BUG_MOMENT), false);
  assert.equal(isDue('2026-12-02', ONE_MIN_BEFORE), false);
  assert.equal(isDue('2026-12-02', PUBLISH_MOMENT), true);
  assert.equal(isDue('2026-12-03', BUG_MOMENT), false, '未来的期次更不能出');
  assert.equal(isDue('2026-12-01', BUG_MOMENT), true, '往期随时可补');
});

test('月报：当月没过完不许出', () => {
  // 真实事故：12 月 2 日就生成了「十二月刊」
  const decEnd = monthEnd(2026, 12);
  assert.equal(decEnd, '2026-12-31');
  assert.equal(isDue(decEnd, BUG_MOMENT), false);
  // 月末当天 18:00 到点才放行
  assert.equal(isDue(decEnd, new Date('2026-12-31T09:59:00Z')), false);
  assert.equal(isDue(decEnd, new Date('2026-12-31T10:00:00Z')), true);
  // 闰年二月
  assert.equal(monthEnd(2028, 2), '2028-02-29');
  assert.equal(monthEnd(2026, 2), '2026-02-28');
});

test('周报：周日 18:00 才出刊，周中就调用要被拦', () => {
  const sunday = isoWeekSunday(2026, 49);
  assert.equal(sunday, '2026-12-06');
  // 周三调用 → 本周统计周期（周日）还没到
  assert.equal(isDue(sunday, BUG_MOMENT), false);
  // 周日 17:59 → 仍不出
  assert.equal(isDue(sunday, new Date('2026-12-06T09:59:00Z')), false);
  // 周日 18:00 → 出
  assert.equal(isDue(sunday, new Date('2026-12-06T10:00:00Z')), true);
});

test('ISO 周第 1 周取含 1 月 4 日的那一周', () => {
  assert.equal(isoWeekSunday(2026, 1), '2026-01-04');
});

test('对外可取的最新一期：未到 18:00 就是昨天', () => {
  assert.equal(latestServableDate(BUG_MOMENT), '2026-12-01');
  assert.equal(latestServableDate(PUBLISH_MOMENT), '2026-12-02');
});

test('出刊时间点与日期加减', () => {
  assert.equal(publishAt('2026-12-31'), '2026-12-31T18:00:00+08:00');
  assert.equal(shiftDate('2026-12-01', -1), '2026-11-30');
  assert.equal(shiftDate('2026-12-31', 1), '2027-01-01');
});

test('拦截时的说明能直接打日志', () => {
  assert.match(notDueReason('monthly', '2026-12-31'), /统计周期还没结束|今天才结束/);
  assert.match(notDueReason('daily', '2026-12-02'), /18:00/);
});
