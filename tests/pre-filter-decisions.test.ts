import assert from 'node:assert/strict';
import test from 'node:test';
import { fallbackDecision, readBatchDecisions } from '../src/lib/pre-filter-decisions';

test('model failures leave uncertain candidates retryable', () => {
  assert.equal(fallbackDecision({ title: '中小企业融资新举措' }), null);
  assert.equal(fallbackDecision({ title: '商业保理首笔业务落地' }), true);
  assert.equal(fallbackDecision({ title: '关于举办2025年商业保理公司合规体系建设专题培训的通知' }), false);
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
