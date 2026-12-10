import assert from 'node:assert/strict';
import { test } from 'node:test';

import { link } from '../src/lib/agent-config';

/**
 * 对外地址拼接的回归测试。
 *
 * 这块逻辑错了不会报错，只会产出「看着像地址、打开是 403」的链接——
 * 而这类链接恰好是爬虫、社交卡片和 Agent 最先碰到的那一批，
 * 出错后表现为「站点没收录 / Agent 说连不上」，很难反查到拼接层。
 *
 * 三条硬约束：
 * 1. 云托管域名必须补 sharecode，否则网关回 403；
 * 2. 非云托管域名（Vercel 镜像、本地）不能补，补了反而多一个无意义参数；
 * 3. 已带查询串的路径要接 `&`，不能拼出两个问号。
 */

const GATED = 'https://factoring-hot-news.app.workbuddy.host';

test('云托管域名补 sharecode', () => {
  assert.equal(link(GATED, '/all'), `${GATED}/all?sharecode=TBE5HLSLE2`);
});

test('根路径补 sharecode', () => {
  assert.equal(link(GATED, '/'), `${GATED}/?sharecode=TBE5HLSLE2`);
  assert.equal(link(GATED, ''), `${GATED}/?sharecode=TBE5HLSLE2`);
  assert.equal(link(GATED), `${GATED}/?sharecode=TBE5HLSLE2`);
});

test('origin 末尾带斜杠不会拼出双斜杠', () => {
  assert.equal(link(`${GATED}/`, '/topics'), `${GATED}/topics?sharecode=TBE5HLSLE2`);
});

test('已带查询串时改用 & 追加', () => {
  assert.equal(
    link(GATED, '/report?date=2026-12-09'),
    `${GATED}/report?date=2026-12-09&sharecode=TBE5HLSLE2`,
  );
});

test('路径不带前导斜杠也补上', () => {
  assert.equal(link(GATED, 'api/v1'), `${GATED}/api/v1?sharecode=TBE5HLSLE2`);
});

test('Vercel 镜像不加 sharecode', () => {
  assert.equal(link('https://factoring-hot.vercel.app', '/all'), 'https://factoring-hot.vercel.app/all');
});

test('本地开发不加 sharecode', () => {
  assert.equal(link('http://127.0.0.1:3000', '/all'), 'http://127.0.0.1:3000/all');
});

test('纯锚点不挂查询串', () => {
  assert.equal(link(GATED, '#main'), `${GATED}#main`);
});

test('非法 origin 原样返回，不抛错', () => {
  assert.equal(link('不是域名', '/all'), '不是域名/all');
});
