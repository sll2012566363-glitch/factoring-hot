import assert from 'node:assert/strict';
import test from 'node:test';

import {
  TEMPLATE_PLACEHOLDER_MIN_HITS,
  assessContentQuality,
  hasFullContent,
  templatePlaceholderCount,
} from '../src/lib/content-quality';

const REAL_BODY = '为规范金融租赁公司融资租赁业务经营行为，防范经营风险，促进行业高质量发展。'.repeat(20);

test('正常长文判为全文', () => {
  const q = assessContentQuality({ content: REAL_BODY, content_html: `<p>${REAL_BODY}</p>` });
  assert.equal(q.tier, 'full');
  assert.equal(hasFullContent({ content: REAL_BODY }), true);
});

test('模板占位符成片出现时不算全文（首页头条曾显示 {{data.xxx}}）', () => {
  const junk = '发布时间：{{data.publishDate|dateFormat2}} 来源：{{data.docSource | branchFilter}} '
    + '文章类型：{{documentTypeDetail}} 索引号：{{data.indexNo}} 主题分类：{{data.interviewTypeName}} '
    + '办文部门：{{data.agencyTypeName}} 发文日期：{{data.builddate|dateFormat2}} 公文名称：{{data.docSubtitle}}';
  const q = assessContentQuality({ content: junk, content_html: `<p>${junk}</p>` });
  assert.ok(templatePlaceholderCount(junk) >= TEMPLATE_PLACEHOLDER_MIN_HITS);
  assert.equal(q.tier, 'external');
  assert.equal(hasFullContent({ content: junk }), false);
  assert.match(q.reason, /占位符/);
});

test('偶发一两个花括号不当成模板（可能是正文里的代码示例）', () => {
  const text = `${REAL_BODY}例如模板里写 {{ name }} 就会被替换。`;
  assert.ok(templatePlaceholderCount(text) < TEMPLATE_PLACEHOLDER_MIN_HITS);
  assert.equal(assessContentQuality({ content: text }).tier, 'full');
});

test('占位符计数只看形如 {{...}} 的片段', () => {
  assert.equal(templatePlaceholderCount('{{a}} {{b}}'), 2);
  assert.equal(templatePlaceholderCount('{普通大括号}'), 0);
  assert.equal(templatePlaceholderCount('没有任何占位符'), 0);
});
