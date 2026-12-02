import assert from 'node:assert/strict';
import test from 'node:test';

import {
  WORKFLOW_STATE_PATTERN,
  cleanReportSummary,
  isHiddenSection,
  isHiddenSubsection,
  isPublishableArticle,
  visibleArticles,
  visibleSections,
  visibleSubsections,
} from '../src/lib/report-visibility';

test('只有终审通过的文章对外可见', () => {
  assert.equal(isPublishableArticle({ status: 'selected', is_selected: true }), true);
  assert.equal(isPublishableArticle({ status: 'pending' }), false);
  assert.equal(isPublishableArticle({ status: 'rejected' }), false);
  assert.equal(isPublishableArticle({ review_tier: 'signal' }), false);
  assert.equal(isPublishableArticle({ is_selected: false }), false);
  assert.equal(isPublishableArticle(null), false);
  // 历史报告条目没有 status/is_selected 字段，视为正常条目
  assert.equal(isPublishableArticle({ id: 'x', title: 't' }), true);
});

test('待复核线索栏目整段隐藏', () => {
  assert.equal(isHiddenSection({ id: 'review_signals', name: '待复核线索' }), true);
  assert.equal(isHiddenSection({ id: 'source_signals' }), true);
  assert.equal(isHiddenSection({ tier: 'signal' }), true);
  assert.equal(isHiddenSection({ id: 'x', name: '待终审线索' }), true);
  assert.equal(isHiddenSection({ id: 'must_read', name: '今日必读' }), false);
  assert.equal(isHiddenSection({ id: 'recent_highlights', name: '近 7 日精选' }), false);
});

test('子栏目：标题命中或整栏都是线索时隐藏', () => {
  assert.equal(isHiddenSubsection({ title: '待复核线索', articles: [] }), true);
  assert.equal(isHiddenSubsection({ title: '监管速递', articles: [] }), false);
  assert.equal(
    isHiddenSubsection({ title: '监管速递', articles: [{ review_tier: 'signal' }, { review_tier: 'signal' }] }),
    true,
  );
  assert.equal(
    isHiddenSubsection({ title: '监管速递', articles: [{ review_tier: 'signal' }, { review_tier: 'selected' }] }),
    false,
  );
});

test('visible* 系列只放行正常内容', () => {
  const sections = [
    { id: 'must_read', name: '今日必读', articles: [{ id: '1' }] },
    { id: 'review_signals', name: '待复核线索', articles: [{ id: '2' }] },
    { id: 'today_signals', name: '今日信号', articles: [] },
  ];
  assert.deepEqual(visibleSections(sections).map((s: any) => s.id), ['must_read', 'today_signals']);
  assert.deepEqual(visibleArticles([{ id: '1' }, { id: '2', review_tier: 'signal' }]).map((a: any) => a.id), ['1']);
  assert.deepEqual(visibleSubsections([{ title: '待复核线索' }, { title: '监管速递' }]).length, 1);
});

test('报告摘要不再出现"待复核线索"字样', () => {
  const cases = [
    '2026-12-01共展示8篇可读行业资讯，其中终审精选6篇、待复核线索2篇。',
    '本周共展示8篇有正文资讯，其中终审精选8篇、待复核线索0篇；前沿解读1篇。',
    '2026年10月，保理与供应链金融研究中心共展示9篇有正文行业资讯，其中终审精选9篇、待复核线索0篇。',
    '2026-08-09暂无新增终审行业资讯；系统仍在持续抓取、评分与核验。下方保留近7日5篇可读精选。',
  ];
  for (const text of cases) {
    const cleaned = cleanReportSummary(text);
    assert.equal(WORKFLOW_STATE_PATTERN.test(cleaned), false, `仍含流程状态：${cleaned}`);
    assert.ok(cleaned.length > 0, '不应清成空串');
  }
});

test('摘要改写保留真实篇数，不写"0 篇线索"这类废话', () => {
  assert.equal(
    cleanReportSummary('2026-12-01共展示8篇可读行业资讯，其中终审精选6篇、待复核线索2篇。'),
    '2026-12-01共收录6篇行业资讯。',
  );
  assert.equal(
    cleanReportSummary('2026-10-09共展示5篇可读行业资讯，其中终审精选5篇、待复核线索0篇。'),
    '2026-10-09共收录5篇行业资讯。',
  );
});
