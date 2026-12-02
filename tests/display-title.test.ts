import assert from 'node:assert/strict';
import { test } from 'node:test';

import { cleanDisplayTitle, cleanInlineText } from '../src/lib/display-title';

test('去掉行首项目符号，正文不动', () => {
  assert.equal(
    cleanDisplayTitle('· 《金融租赁公司融资租赁业务管理办法》解读系列（一）'),
    '《金融租赁公司融资租赁业务管理办法》解读系列（一）',
  );
  assert.equal(cleanDisplayTitle('  • 保理业务新规落地'), '保理业务新规落地');
  assert.equal(cleanDisplayTitle('　※ 供应链金融观察'), '供应链金融观察');
});

test('标题中间的点号与书名号保留', () => {
  assert.equal(
    cleanDisplayTitle('银保监会：加强商业保理监管 · 要点梳理'),
    '银保监会：加强商业保理监管 · 要点梳理',
  );
});

test('空值与非标题字符安全返回', () => {
  assert.equal(cleanDisplayTitle(null), '');
  assert.equal(cleanDisplayTitle(undefined), '');
  assert.equal(cleanDisplayTitle(''), '');
  assert.equal(cleanDisplayTitle('· '), '');
});

test('折叠中间连续空白', () => {
  assert.equal(cleanDisplayTitle('保理   与供应链'), '保理 与供应链');
});

test('句子级清洗只删标点后的装饰点，句中分隔点保留', () => {
  assert.equal(
    cleanInlineText('本周前沿监管新闻2篇，· 租赁物评估的方法选择值得关注。'),
    '本周前沿监管新闻2篇，租赁物评估的方法选择值得关注。',
  );
  assert.equal(cleanInlineText('· 银保监会发布新规'), '银保监会发布新规');
  assert.equal(
    cleanInlineText('监管动态 · 保理新规落地'),
    '监管动态 · 保理新规落地',
  );
  assert.equal(cleanInlineText(null), '');
});
