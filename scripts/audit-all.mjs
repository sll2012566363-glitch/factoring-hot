#!/usr/bin/env node
/**
 * 全站自检：把每个页面、每个接口、以及页面里的站内链接逐条打一遍。
 *
 * 为什么单独写一个而不是塞进 smoke.yml：
 * smoke 跑在 GitHub runner 上，只能测「线上能看到的」；这个脚本跑在本地
 * localhost，能看到线上被网关（sharecode）或 DNS 挡掉之后面的真实行为——
 * 比如某个接口对未授权请求返回的是 500 而不是 401，线上看不出区别。
 *
 * 用法：
 *   1) npm run build && npx next start -p 3000 &
 *   2) node scripts/audit-all.mjs [--base http://127.0.0.1:3000]
 */

import { createClient } from '@supabase/supabase-js';

const argv = process.argv.slice(2);
const baseIdx = argv.indexOf('--base');
const BASE = baseIdx >= 0 ? argv[baseIdx + 1] : 'http://127.0.0.1:3000';

const sb = createClient(
  process.env.NEXT_PUBLIC_SUPABASE_URL,
  process.env.SUPABASE_SERVICE_ROLE_KEY
);

/** 一次取齐动态路由要用的真实 ID，避免用假 ID 把「参数错误」误判成 bug。 */
async function loadIds() {
  const [selected, rejected, events, daily, weekly, monthly] = await Promise.all([
    sb.from('articles').select('id').eq('status', 'selected').eq('is_selected', true).limit(1),
    sb.from('articles').select('id').eq('status', 'rejected').limit(1),
    sb.from('events').select('id').limit(1),
    sb.from('daily_reports').select('date').order('date', { ascending: false }).limit(1),
    sb.from('weekly_reports').select('week_start').order('week_start', { ascending: false }).limit(1),
    sb.from('monthly_reports').select('month').order('month', { ascending: false }).limit(1),
  ]);
  return {
    article: selected.data?.[0]?.id ?? null,
    rejectedArticle: rejected.data?.[0]?.id ?? null,
    event: events.data?.[0]?.id ?? null,
    dailyDate: daily.data?.[0]?.date ?? null,
    weeklyDate: weekly.data?.[0]?.week_start ?? null,
    monthlyMonth: monthly.data?.[0]?.month ?? null,
  };
}

/**
 * 期望值用「状态码集合」而不是单个数字：有些接口对未授权请求返回 401 还是 403
 * 属于实现细节，只要落在预期集合里就不算 bug；但 200 或 500 一定要抓出来。
 */
function buildCases(ids) {
  const P = [200];
  const DENY = [401, 403];
  const cases = [
    // —— 页面：都应 200 ——
    ['/', P], ['/all', P], ['/about', P], ['/account', P], ['/admin', P],
    ['/agent', P],
    // /archive 是设计好的跳转：redirect('/report')
    ['/archive', [307]],
    ['/changelog', P], ['/feedback', P],
    ['/login', P], ['/login/wechat', P], ['/regions', P], ['/topics', P],
    ['/report', P], ['/report/daily', [404]], ['/report/weekly', P], ['/report/monthly', P],
    ['/article/<selected>', P], ['/event/<event>', P],
    // —— 页面：不存在的内容应 404 ——
    ['/article/00000000-0000-0000-0000-000000000000', [404]],
    ['/event/00000000-0000-0000-0000-000000000000', [404]],
    ['/this-page-does-not-exist', [404]],
    // —— SEO / 静态产物 ——
    ['/robots.txt', P], ['/sitemap.xml', P], ['/llms.txt', P],
    ['/openapi-v1.json', P], ['/og.png', P],
    ['/factoring-skill/SKILL.md', P], ['/factoring-skill/README.md', P], ['/factoring-skill/install', P],
    // —— 公开 API：应 200 ——
    ['/api/public/items?take=3', P], ['/api/public/version', P],
    ['/api/public/daily', P], ['/api/public/hot-topics?limit=3', P],
    ['/api/v1/version', P], ['/api/v1/status', P], ['/api/v1/agent', P],
    ['/api/v1/items?window=7d&limit=3', P],
    ['/api/v1/hot-topics?limit=3', P],
    ['/api/v1/dailies/latest', P], ['/api/v1/weeklies/latest', P], ['/api/v1/monthlies/latest', P],
    // GET 按 MCP 规范回 405（本服务不提供 SSE），POST 才是调用
    ['/api/mcp', [405]],
    // —— feed：应 200 ——
    ['/feed.xml', P], ['/feed/all.xml', P], ['/feed/full.xml', P], ['/feed/daily.xml', P],
    ['/feed/weekly.xml', P], ['/feed/monthly.xml', P],
    // —— 后台接口：未授权必须被拒 ——
    ['/api/admin/ai-usage', DENY],
    // 只导出 POST；本事已下线（410 Gone），GET 落在 405 属正常
    ['/api/admin/api-keys', [405]],
    ['/api/admin/orphans', DENY], ['/api/admin/sources-health', DENY],
    // 只导出 POST，POST 内部先限流再鉴权；GET 落在 405 属正常
    ['/api/admin/ai-models/test', [405]],
    // —— 写接口：无 key 必须被拒 ——
    ['/api/articles', P],
    ['/api/fetch', [401, 403, 405]],
    // —— 定时任务：未授权必须被拒 ——
    ['/api/cron/run-pipeline', [401, 403, 405]],
  ];

  const map = {
    '/article/<selected>': ids.article ? `/article/${ids.article}` : null,
    '/event/<event>': ids.event ? `/event/${ids.event}` : null,
  };
  if (ids.dailyDate) cases.push([`/api/public/daily/${ids.dailyDate}`, P], [`/api/v1/dailies/${ids.dailyDate}`, P]);
  if (ids.weeklyDate) cases.push([`/api/weekly?week=${ids.weeklyDate}`, [200, 400]]);
  if (ids.monthlyMonth) cases.push([`/api/monthly?month=${ids.monthlyMonth}`, [200, 400]]);

  return cases
    .map(([path, expect]) => [map[path] ?? path, expect])
    .filter(([path]) => path && !path.includes('<'));
}

async function probe(path, expect) {
  const url = `${BASE}${path}`;
  const started = Date.now();
  try {
    const res = await fetch(url, {
      redirect: 'manual',
      signal: AbortSignal.timeout(30000),
      headers: { 'user-agent': 'factoring-hot-audit/1.0' },
    });
    const body = await res.text();
    return {
      path, status: res.status, expect, ok: expect.includes(res.status),
      ms: Date.now() - started, bytes: Buffer.byteLength(body), body,
    };
  } catch (error) {
    return {
      path, status: 0, expect, ok: false,
      ms: Date.now() - started, bytes: 0,
      body: '', error: error?.message ?? String(error),
    };
  }
}

/** 从首页与 /all 抓站内链接，验证没有死链。 */
function extractLinks(html, pageUrl) {
  const found = new Set();
  const re = /href="(\/[^"#?]*)/g;
  let m;
  while ((m = re.exec(html)) !== null) {
    const href = m[1];
    if (/^\/(_next|api)\//.test(href)) continue;
    if (/\.(png|jpg|jpeg|svg|ico|css|js|webp)$/i.test(href)) continue;
    found.add(href);
  }
  return [...found];
}

async function main() {
  console.log(`全站自检 → ${BASE}\n`);
  const ids = await loadIds();
  console.log('动态路由取样:', JSON.stringify(ids), '\n');

  const cases = buildCases(ids);
  const results = [];
  // 串行跑，避免本地 3000 端口被并发打爆导致假失败
  for (const [path, expect] of cases) {
    const r = await probe(path, expect);
    results.push(r);
    const mark = r.ok ? '✓' : '✗';
    console.log(
      `${mark} ${String(r.status).padEnd(3)} ${path.padEnd(46)} ${String(r.bytes).padStart(7)}B ${String(r.ms).padStart(5)}ms` +
      (r.ok ? '' : `  期望 ${expect.join('/')}${r.error ? ' — ' + r.error : ''}`)
    );
  }

  // —— 死链爬取 ——
  console.log('\n--- 站内链接爬取 ---');
  const seeds = ['/', '/all', '/topics'];
  const seen = new Set();
  const dead = [];
  for (const seed of seeds) {
    const r = await probe(seed, [200]);
    for (const link of extractLinks(r.body || '', seed).slice(0, 60)) {
      if (seen.has(link)) continue;
      seen.add(link);
      const lr = await probe(link, [200, 304]);
      if (!lr.ok) dead.push({ link, status: lr.status, from: seed });
    }
  }
  console.log(`抓取站内链接 ${seen.size} 条，死链 ${dead.length} 条`);
  for (const d of dead.slice(0, 20)) console.log(`  ✗ ${String(d.status).padEnd(3)} ${d.link}  (来自 ${d.from})`);

  // —— 对外地址口径：广告出去的地址必须能直接打开 ——
  // 云托管网关要求每个请求带 ?sharecode=，所以 sitemap / robots / llms.txt 里的
  // 地址只要漏了码，在爬虫和 Agent 眼里就是一堵 403 墙。这里做硬校验。
  console.log('\n--- 对外地址是否自带 sharecode ---');
  const codeChecks = [];
  const grab = async (path) => (await probe(path, [200])).body || '';
  const sitemapXml = await grab('/sitemap.xml');
  const locs = [...sitemapXml.matchAll(/<loc>([^<]+)<\/loc>/g)].map(m => m[1]);
  const badLocs = locs.filter(u => !u.includes('sharecode='));
  codeChecks.push({
    name: `/sitemap.xml 的 ${locs.length} 条 loc 全部带 sharecode`,
    ok: locs.length > 0 && badLocs.length === 0,
    detail: badLocs.length ? `缺码 ${badLocs.length} 条，例：${badLocs[0]}` : `${locs.length} 条`,
  });

  const robotsTxt = await grab('/robots.txt');
  const sitemapLine = (robotsTxt.match(/^Sitemap:\s*(\S+)/m) || [])[1] || '';
  codeChecks.push({
    name: 'robots.txt 的 Sitemap 行带 sharecode',
    ok: sitemapLine.includes('sharecode='),
    detail: sitemapLine || '（没有 Sitemap 行）',
  });

  const llms = await grab('/llms.txt');
  const llmsUrls = [...llms.matchAll(/https?:\/\/[^\s)）`]+/g)].map(m => m[0]);
  const gated = llmsUrls.filter(u => /workbuddy\.host/.test(u));
  const badLlms = gated.filter(u => !u.includes('sharecode='));
  codeChecks.push({
    name: `llms.txt 里 ${gated.length} 条主站地址全部带 sharecode`,
    ok: gated.length > 0 && badLlms.length === 0,
    detail: badLlms.length ? `缺码 ${badLlms.length} 条，例：${badLlms[0]}` : `${gated.length} 条`,
  });

  const feedXml = await grab('/feed.xml');
  const selfLink = (feedXml.match(/atom:link href="([^"]+)"/) || [])[1] || '';
  codeChecks.push({
    name: 'RSS 的 atom:link 自链接带 sharecode',
    ok: selfLink.includes('sharecode='),
    detail: selfLink || '（没有自链接）',
  });

  for (const c of codeChecks) {
    console.log(`${c.ok ? '✓' : '✗'} ${c.name}  —  ${c.detail}`);
  }
  const codeFailed = codeChecks.filter(c => !c.ok);

  // —— 汇总 ——
  const failed = results.filter(r => !r.ok);
  console.log('\n================ 汇总 ================');
  console.log(`端点 ${results.length} 个，问题 ${failed.length} 个；死链 ${dead.length} 条；地址口径 ${codeFailed.length} 项不合格`);
  if (failed.length) {
    console.log('\n问题清单：');
    for (const f of failed) {
      console.log(`  [${f.status || 'ERR'}] ${f.path}  期望 ${f.expect.join('/')}`);
    }
  }
  const statusDist = {};
  for (const r of results) statusDist[r.status] = (statusDist[r.status] || 0) + 1;
  console.log('\n状态码分布:', JSON.stringify(statusDist));

  process.exit(failed.length || dead.length || codeFailed.length ? 1 : 0);
}

main().catch(e => { console.error('自检脚本自身出错:', e); process.exit(2); });
