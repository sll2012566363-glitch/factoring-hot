import assert from 'node:assert/strict';
import { test } from 'node:test';

import { resolveEgress } from '../src/lib/egress';

/**
 * 出网通道判定的回归测试。
 *
 * 这块逻辑看着简单，错一次就是「整轮抓取全挂」或者「该走代理的没走」——
 * 而这两种错误在日志里都只表现为 UND_ERR_CONNECT_TIMEOUT，极难反推。
 */

test('没有任何代理环境变量时直连', () => {
  const plan = resolveEgress({});
  assert.equal(plan.proxyUrl, null);
  assert.equal(plan.forced, false);
  assert.equal(plan.label, '直连');
});

test('只配了 HTTP_PROXY 走直连为主、代理兜底', () => {
  const plan = resolveEgress({ HTTP_PROXY: 'http://127.0.0.1:7890' });
  assert.equal(plan.proxyUrl, 'http://127.0.0.1:7890');
  assert.equal(plan.forced, false);
  assert.match(plan.label, /直连为主/);
});

test('HTTPS_PROXY 优先于 HTTP_PROXY', () => {
  const plan = resolveEgress({
    HTTP_PROXY: 'http://127.0.0.1:1111',
    HTTPS_PROXY: 'http://127.0.0.1:2222',
  });
  assert.equal(plan.proxyUrl, 'http://127.0.0.1:2222');
});

test('SOURCE_HTTP_PROXY 优先级最高且为强制模式', () => {
  const plan = resolveEgress({
    HTTP_PROXY: 'http://127.0.0.1:1111',
    SOURCE_HTTP_PROXY: 'http://10.0.0.9:3128',
  });
  assert.equal(plan.proxyUrl, 'http://10.0.0.9:3128');
  assert.equal(plan.forced, true);
  assert.match(plan.label, /强制代理/);
});

test('socks5 地址不被采纳，退回直连', () => {
  // undici 的 ProxyAgent 不支持 socks5，硬传进去会在首个请求时炸；
  // 与其让整轮抓取启动即崩，不如当作没配。
  const plan = resolveEgress({ HTTPS_PROXY: 'socks5://127.0.0.1:1080' });
  assert.equal(plan.proxyUrl, null);
  assert.equal(plan.label, '直连');
});

test('协议前缀大小写不敏感', () => {
  const plan = resolveEgress({ HTTPS_PROXY: 'HTTP://127.0.0.1:7890' });
  assert.equal(plan.proxyUrl, 'HTTP://127.0.0.1:7890');
});

test('末尾斜杠被削掉，避免拼出双斜杠', () => {
  const plan = resolveEgress({ HTTPS_PROXY: 'http://127.0.0.1:7890///' });
  assert.equal(plan.proxyUrl, 'http://127.0.0.1:7890');
});

test('空串与纯空白视为未配置', () => {
  const plan = resolveEgress({ HTTPS_PROXY: '   ', HTTP_PROXY: '' });
  assert.equal(plan.proxyUrl, null);
});

test('前一个变量为空串时会继续往下找', () => {
  const plan = resolveEgress({ HTTPS_PROXY: '', HTTP_PROXY: 'http://127.0.0.1:7890' });
  assert.equal(plan.proxyUrl, 'http://127.0.0.1:7890');
  assert.equal(plan.forced, false);
});
