import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { pickSideArticles } from '../src/lib/front-page';

type C = { id: string; source_name: string; category: string };

const a = (id: string, source: string, category: string): C => ({
  id,
  source_name: source,
  category,
});

describe('pickSideArticles', () => {
  it('栏目、信源都不同时，正常挑出两条', () => {
    const lead = a('lead', '甲会', 'regulatory');
    const ranked = [
      lead,
      a('b', '乙所', 'dispute'),
      a('c', '丙报', 'frontier'),
      a('d', '丁社', 'normative'),
    ];
    assert.deepEqual(pickSideArticles(ranked, lead, 2).map((x) => x.id), ['b', 'c']);
  });

  it('同栏目占多数时仍能挑满，不留空栏（2026-12-04 的真实情形）', () => {
    const lead = a('lead', '中国服务贸易协会商业保理专业委员会', 'regulatory');
    const ranked = [
      lead,
      a('s1', '深圳市融资租赁行业协会', 'regulatory'),
      a('s2', '深圳市融资租赁行业协会', 'regulatory'),
      a('s3', '深圳市融资租赁行业协会', 'regulatory'),
      a('j1', '界面新闻', 'regulatory'),
      a('j2', '界面新闻', 'regulatory'),
    ];
    const picked = pickSideArticles(ranked, lead, 2);
    assert.equal(picked.length, 2, '不允许因为栏目单一就整栏留空');
    assert.deepEqual(picked.map((x) => x.id), ['s1', 'j1']);
  });

  it('第二条优先换栏目，换不到才退让', () => {
    const lead = a('lead', '甲会', 'regulatory');
    const ranked = [
      lead,
      a('same', '乙所', 'regulatory'),
      a('diff', '丙所', 'dispute'),
    ];
    // diff 虽然排在后面，但栏目不同，应当优先
    assert.deepEqual(pickSideArticles(ranked, lead, 2).map((x) => x.id), ['diff', 'same']);
  });

  it('信源也错不开时兜底，宁可同源也不留空栏', () => {
    const lead = a('lead', '同一家', 'regulatory');
    const ranked = [lead, a('x', '同一家', 'regulatory'), a('y', '同一家', 'regulatory')];
    assert.deepEqual(pickSideArticles(ranked, lead, 2).map((x) => x.id), ['x', 'y']);
  });

  it('只有头条一条时返回空数组，由版面收成单栏', () => {
    const lead = a('lead', '甲会', 'regulatory');
    assert.deepEqual(pickSideArticles([lead], lead, 2), []);
    assert.deepEqual(pickSideArticles([], null, 2), []);
  });

  it('不超过 limit，且不重复同一篇', () => {
    const lead = a('lead', '甲会', 'regulatory');
    const ranked = [lead, a('b', '乙', 'dispute'), a('c', '丙', 'frontier'), a('d', '丁', 'normative')];
    const picked = pickSideArticles(ranked, lead, 2);
    assert.equal(picked.length, 2);
    assert.equal(new Set(picked.map((x) => x.id)).size, 2);
    assert.equal(pickSideArticles(ranked, lead, 1).length, 1);
  });

  it('头条自己不会被重复选成副条', () => {
    const lead = a('lead', '甲会', 'regulatory');
    const ranked = [lead, a('b', '乙', 'regulatory')];
    assert.deepEqual(pickSideArticles(ranked, lead, 2).map((x) => x.id), ['b']);
  });
});
