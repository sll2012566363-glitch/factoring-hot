import assert from 'node:assert/strict';
import test from 'node:test';

import { cleanDisplayTitle, cleanExcerpt } from '../src/lib/display-title';

test('切掉"发表时间…浏览次数:N"这类站点表头', () => {
  const raw = '天津市金融支持智能机器人产业创新发展若干措施：做大装备租赁业务 '
    + '发表时间:2026-11-28 16:54:26 文章来源:互联网 文章作者:admin 浏览次数:157 有关部门应当按照职责分工';
  const cleaned = cleanExcerpt(raw);
  assert.equal(cleaned.includes('发表时间'), false);
  assert.equal(cleaned.includes('浏览次数'), false);
  assert.equal(cleaned.includes('文章来源'), false);
  assert.ok(cleaned.startsWith('天津市金融支持智能机器人'));
  assert.ok(cleaned.endsWith('有关部门应当按照职责分工'));
});

test('切掉开头连续的"键：值"表头，直到正文', () => {
  assert.equal(
    cleanExcerpt('来源：金融监管总局 为进一步规范商业保理公司经营行为，现就有关事项通知如下。'),
    '为进一步规范商业保理公司经营行为，现就有关事项通知如下。',
  );
});

test('残留的模板占位符一并清掉', () => {
  const raw = '发布时间：{{data.publishDate|dateFormat2}} 来源：{{data.docSource | branchFilter}} '
    + '文章类型：{{documentTypeDetail}} 索引号： {{data.indexNo}} 正文内容在这里';
  const cleaned = cleanExcerpt(raw);
  assert.equal(cleaned, '正文内容在这里');
});

test('正常摘要不被误伤', () => {
  const normal = '《广西壮族自治区商业保理公司监管评级与分类监管办法（试行）》政策解读 为进一步加强广西壮族自治区';
  assert.equal(cleanExcerpt(normal), normal);
  assert.equal(cleanExcerpt(''), '');
  assert.equal(cleanExcerpt(null), '');
});

test('标题清洗保持不变', () => {
  assert.equal(cleanDisplayTitle('· 关于开展商业保理专项检查的通知'), '关于开展商业保理专项检查的通知');
});
