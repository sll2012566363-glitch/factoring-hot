import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { MIN_OVERLAP_TITLE_LENGTH, titleOverlap, titleSimilarity } from '../src/lib/title-similarity';

describe('titleOverlap · 重叠系数', () => {
  it('完全相同的标题得 1', () => {
    assert.equal(titleOverlap('商业保理公司监管办法正式发布', '商业保理公司监管办法正式发布'), 1);
  });

  it('完全无关的标题得 0', () => {
    assert.equal(titleOverlap('商业保理公司监管办法正式发布', '今天天气不错适合出门散步'), 0);
  });

  it('短标题是长标题的子集时得高分——这正是 Jaccard 会低估的情形', () => {
    const short = '保理公司监管办法发布';
    const long = '银保监会正式发布商业保理公司监管办法明确资本金要求';
    const overlap = titleOverlap(short, long);
    const jaccard = titleSimilarity(short, long);
    assert.ok(overlap > jaccard, `重叠系数 ${overlap} 应高于 Jaccard ${jaccard}`);
    assert.ok(overlap >= 0.6, `重叠系数 ${overlap} 应达到聚类阈值 0.6`);
  });

  it('长短悬殊但讲两件事时不能被判成同一事件', () => {
    const a = '商业保理公司监管办法正式发布';
    const b = '供应链金融支持中小微企业发展的若干措施解读与实施细则说明汇总';
    assert.ok(titleOverlap(a, b) < 0.6);
  });

  it('过短的标题不参与判定（返回 0），避免二元组太少被巧合撑到高分', () => {
    const short = '保理新规';
    assert.ok(short.length < MIN_OVERLAP_TITLE_LENGTH);
    assert.equal(titleOverlap(short, '保理新规正式实施'), 0);
  });

  it('空标题得 0，不抛错', () => {
    assert.equal(titleOverlap('', '商业保理公司监管办法正式发布'), 0);
    assert.equal(titleOverlap('', ''), 0);
  });

  it('对称：左右互换结果一致', () => {
    const a = '保理公司监管办法发布';
    const b = '银保监会正式发布商业保理公司监管办法';
    assert.equal(titleOverlap(a, b), titleOverlap(b, a));
  });

  it('日期与标点差异不影响判定', () => {
    const a = '【独家】商业保理公司监管办法正式发布（2026-12-03）';
    const b = '商业保理公司监管办法正式发布';
    assert.ok(titleOverlap(a, b) >= 0.9);
  });
});

describe('titleSimilarity · 旧口径仍然可用', () => {
  it('相同标题得 1，空标题得 0', () => {
    assert.equal(titleSimilarity('商业保理公司监管办法正式发布', '商业保理公司监管办法正式发布'), 1);
    assert.equal(titleSimilarity('', '商业保理公司监管办法正式发布'), 0);
  });
});
