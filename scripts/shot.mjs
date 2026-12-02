#!/usr/bin/env node
/**
 * 用 CDP 截图（比 chrome --screenshot 可靠：可以真正等待，而不是在 load 事件上抢拍）。
 *
 * 用法：node scripts/shot.mjs <url> <输出png> [等待毫秒] [宽] [高]
 *
 * 背景：`chrome --headless --screenshot --virtual-time-budget=N` 会在页面 load 后
 * 立刻截图，iframe 里的第三方内容（微信扫码页）往往还没渲染完，截出来是一片白。
 * 这里先等到时间再截，才是用户真实看到的样子。
 */

import { spawn } from 'node:child_process';
import { writeFileSync } from 'node:fs';
import { setTimeout as sleep } from 'node:timers/promises';

const CHROME = '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome';
const [url, out, waitMs = '9000', width = '1280', height = '1100'] = process.argv.slice(2);
if (!url || !out) {
  console.error('usage: node scripts/shot.mjs <url> <out.png> [waitMs] [w] [h]');
  process.exit(1);
}

const port = 9333 + Math.floor(Math.random() * 200);
const chrome = spawn(CHROME, [
  '--headless=new',
  '--no-sandbox',
  '--disable-setuid-sandbox',
  '--disable-gpu',
  '--hide-scrollbars',
  `--remote-debugging-port=${port}`,
  `--window-size=${width},${height}`,
  'about:blank',
], { stdio: 'ignore' });

async function cdpTargets() {
  for (let i = 0; i < 40; i++) {
    try {
      const res = await fetch(`http://127.0.0.1:${port}/json/list`);
      const list = await res.json();
      const page = list.find((t) => t.type === 'page');
      if (page?.webSocketDebuggerUrl) return page.webSocketDebuggerUrl;
    } catch { /* 还没起来 */ }
    await sleep(250);
  }
  throw new Error('CDP 未就绪');
}

async function main() {
  const wsUrl = await cdpTargets();
  const ws = new WebSocket(wsUrl);
  let id = 0;
  const pending = new Map();

  const send = (method, params = {}) =>
    new Promise((resolve, reject) => {
      const msgId = ++id;
      pending.set(msgId, { resolve, reject });
      ws.send(JSON.stringify({ id: msgId, method, params }));
    });

  ws.addEventListener('message', (event) => {
    const msg = JSON.parse(event.data);
    if (msg.id && pending.has(msg.id)) {
      const { resolve, reject } = pending.get(msg.id);
      pending.delete(msg.id);
      msg.error ? reject(new Error(msg.error.message)) : resolve(msg.result);
    }
  });

  await new Promise((resolve) => ws.addEventListener('open', resolve, { once: true }));

  await send('Page.enable');
  await send('Emulation.setDeviceMetricsOverride', {
    width: Number(width), height: Number(height), deviceScaleFactor: 1, mobile: false,
  });
  await send('Page.navigate', { url });
  await sleep(Number(waitMs));

  const shot = await send('Page.captureScreenshot', { format: 'png' });
  writeFileSync(out, Buffer.from(shot.data, 'base64'));
  console.log(`已截图 → ${out}`);
  ws.close();
  chrome.kill();
}

main().catch((error) => {
  console.error(error.message);
  chrome.kill();
  process.exit(1);
});
