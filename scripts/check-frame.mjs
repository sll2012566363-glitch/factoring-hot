#!/usr/bin/env node
/**
 * 检查「本站 iframe 能否加载本站 /login/wechat」——微信扫码回调那一跳就落在这里，
 * 如果 frame-ancestors 还是 'none' / X-Frame-Options: DENY，这一步会被浏览器拒绝。
 *
 * 用法：node scripts/check-frame.mjs <origin> <被嵌路径>
 */

import { spawn } from 'node:child_process';
import { setTimeout as sleep } from 'node:timers/promises';

const CHROME = '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome';
const [origin = 'http://localhost:3100', path = '/login/wechat'] = process.argv.slice(2);
const port = 9500 + Math.floor(Math.random() * 200);

const chrome = spawn(CHROME, [
  '--headless=new', '--no-sandbox', '--disable-setuid-sandbox', '--disable-gpu',
  `--remote-debugging-port=${port}`, '--window-size=800,600', 'about:blank',
], { stdio: 'ignore' });

async function findTarget() {
  for (let i = 0; i < 40; i++) {
    try {
      const list = await (await fetch(`http://127.0.0.1:${port}/json/list`)).json();
      const page = list.find((t) => t.type === 'page');
      if (page?.webSocketDebuggerUrl) return page.webSocketDebuggerUrl;
    } catch { /* retry */ }
    await sleep(250);
  }
  throw new Error('CDP 未就绪');
}

async function main() {
  const ws = new WebSocket(await findTarget());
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
  await new Promise((r) => ws.addEventListener('open', r, { once: true }));

  await send('Page.enable');
  await send('Page.navigate', { url: origin });
  await sleep(2500);

  const result = await send('Runtime.evaluate', {
    awaitPromise: true,
    expression: `(async () => {
      const f = document.createElement('iframe');
      f.src = ${JSON.stringify(path)};
      f.style.cssText = 'width:400px;height:300px';
      document.body.appendChild(f);
      await new Promise(r => setTimeout(r, 2500));
      let text = null;
      try { text = (f.contentDocument?.body?.innerText || '').slice(0, 120); } catch (e) { text = 'CROSS_ORIGIN'; }
      return JSON.stringify({ loaded: !!f.contentDocument, text });
    })()`,
  });

  console.log(result.result.value);
  ws.close();
  chrome.kill();
}

main().catch((e) => { console.error(e.message); chrome.kill(); process.exit(1); });
