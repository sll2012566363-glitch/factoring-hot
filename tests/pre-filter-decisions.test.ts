import assert from 'node:assert/strict';
import test from 'node:test';
import { fallbackDecision, readBatchDecisions } from '../src/lib/pre-filter-decisions';

test('model failures leave uncertain candidates retryable', () => {
  // 有宽泛行业关联（供应链 + 仓储/订单）但无核心业务表述：保留待审，等模型复核。
  assert.equal(fallbackDecision({ title: '供应链仓储订单管理' }), null);
  assert.equal(fallbackDecision({ title: '商业保理首笔业务落地' }), true);
  assert.equal(fallbackDecision({ title: '关于举办2025年商业保理公司合规体系建设专题培训的通知' }), false);
  // 完全无行业关联的条目直接淘汰：否则模型一旦不可用，当天抓取的几百篇
  // 会全部堆在待审队列里，既进不了评分也进不了首页，等于抓取白跑。
  assert.equal(fallbackDecision({ title: '中小企业融资新举措' }), false);
});

test('only explicit boolean decisions with integer indices are accepted', () => {
  const decisions = readBatchDecisions({ items: [
    { index: 1, relevant: false }, { index: 2, relevant: true },
    { index: 3, relevant: 'false' }, { index: 4 }, { index: 1.5, relevant: true },
    { index: 0, relevant: false }, null,
  ] }, ['a', 'b', 'c', 'd']);
  assert.deepEqual([...decisions], [['a', false], ['b', true]]);
});

test('malformed payloads and duplicate indices remain undecided', () => {
  for (const payload of [null, {}, { items: {} }, 'invalid']) {
    assert.equal(readBatchDecisions(payload, ['a']).size, 0);
  }
  assert.equal(readBatchDecisions([{ index: 1, relevant: true }, { index: 1, relevant: false }], ['a']).size, 0);
});
