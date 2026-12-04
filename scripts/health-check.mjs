#!/usr/bin/env node
/**
 * 保理热讯站 · 每日自检
 * ============================================================================
 * 这个脚本只做一件事：把「过去两周里反复出现过的问题」变成可自动判定的检查项，
 * 每天跑一遍，把结论写成人能读的报告。只读，不改任何数据、不触发任何管线。
 *
 * 检查项从哪来：全部来自 2026-12-01 ~ 12-04 的实际故障记录（见 docs 与工作日志），
 * 不是凭空设计的指标。分五类：
 *
 *   一、静默停摆 —— 最伤的一类。管线/AI/出刊停了，但页面上看不出来，
 *       往往过一两天才被"今天怎么没新内容"发现。
 *   二、后台假故障 —— 服务端接口报「登录失效」，实际是取票方式不对。
 *       这类 bug 在同一个项目里犯过 3 次（admin-guard / ai-models-test / cron），
 *       所以除了冒烟，还要扫源码里的反模式，防止第 4 次。
 *   三、部署失真 —— 沙箱覆盖式上传（删掉的文件线上还在）、本地改了没发、
 *       云端网关把 404 吞成 200。
 *   四、数据质量 —— 未来日期、孤儿稿、正文过短、重复信源。
 *   五、对外契约 —— 公开 API 自报的站点地址必须是真域名，不能是 127.0.0.1。
 *
 * 用法：
 *   node scripts/health-check.mjs                # 打印报告
 *   node scripts/health-check.mjs --json         # 输出机器可读结果
 *   node scripts/health-check.mjs --out /tmp/x.md  # 另存一份
 *
 * 需要的环境变量（从 .env.local 读，也可由外部注入）：
 *   NEXT_PUBLIC_SUPABASE_URL / SUPABASE_SERVICE_ROLE_KEY   —— 读数据面
 *   SITE_URL / SITE_SHARE_CODE                              —— 线上冒烟（可选）
 *
 * 退出码：0 = 无 P0/P1；1 = 存在 P0 或 P1（可直接用于定时任务的告警判断）
 */

import { readFileSync, writeFileSync, existsSync, readdirSync, statSync, mkdirSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import { join, dirname, relative } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');

// ── 读 .env.local ───────────────────────────────────────────────────────────
function loadEnv() {
  const file = join(ROOT, '.env.local');
  if (!existsSync(file)) return;
  for (const line of readFileSync(file, 'utf8').split('\n')) {
    const m = /^\s*([A-Z0-9_]+)\s*=\s*(.*)\s*$/.exec(line);
    if (!m) continue;
    let v = m[2].trim().replace(/^["']|["']$/g, '');
    if (!(m[1] in process.env)) process.env[m[1]] = v;
  }
}
loadEnv();

const SB_URL = (process.env.NEXT_PUBLIC_SUPABASE_URL || '').replace(/\/$/, '');
const SB_KEY = process.env.SUPABASE_SERVICE_ROLE_KEY || '';
const SITE_URL = (process.env.SITE_URL || 'https://factoring-hot-news.app.workbuddy.host').replace(/\/$/, '');
const SHARE = process.env.SITE_SHARE_CODE || '';

const findings = [];   // { level: 'P0'|'P1'|'P2'|'info', group, title, detail }
const skipped = [];    // 没能检测的项，连同原因
let checkCount = 0;

function add(level, group, title, detail) {
  findings.push({ level, group, title, detail: detail || '' });
}

// ── 小工具 ─────────────────────────────────────────────────────────────────
const BJ_OFFSET = 8 * 3600 * 1000;

/** 北京时间某天的 0 点，返回 ISO 字符串。offsetDays=-1 即昨天。 */
function bjDayStart(offsetDays = 0) {
  const bj = new Date(Date.now() + BJ_OFFSET);
  const utcMidnight = Date.UTC(bj.getUTCFullYear(), bj.getUTCMonth(), bj.getUTCDate() + offsetDays);
  return new Date(utcMidnight - BJ_OFFSET).toISOString();
}

function fmtMinutes(ms) {
  const m = Math.round(ms / 60000);
  if (m < 60) return `${m} 分钟`;
  const h = Math.floor(m / 60);
  return `${h} 小时 ${m % 60} 分`;
}

function median(nums) {
  if (!nums.length) return null;
  const s = [...nums].sort((a, b) => a - b);
  const mid = Math.floor(s.length / 2);
  return s.length % 2 ? s[mid] : Math.round((s[mid - 1] + s[mid]) / 2);
}

const SB_HEADERS = {
  apikey: SB_KEY,
  authorization: `Bearer ${SB_KEY}`,
  'content-type': 'application/json',
};

async function sb(path, { count = false } = {}) {
  const headers = { ...SB_HEADERS, 'cache-control': 'no-store' };
  if (count) {
    headers.prefer = 'count=exact';
    headers.range = '0-0';
  }
  const res = await fetch(`${SB_URL}/rest/v1/${path}`, { headers, signal: AbortSignal.timeout(20000) });
  if (!res.ok) throw new Error(`云库 ${res.status}：${(await res.text()).slice(0, 160)}`);
  if (count) {
    const cr = res.headers.get('content-range') || '';
    const total = cr.split('/')[1];
    return total && total !== '*' ? Number(total) : null;
  }
  return res.json();
}

const sbCount = q => sb(q, { count: true });

function urlWithShare(path) {
  if (!SHARE) return `${SITE_URL}${path}`;
  const sep = path.includes('?') ? '&' : '?';
  return `${SITE_URL}${path}${sep}sharecode=${SHARE}`;
}

// ═══════════════════════════════════════════════════════════════════════════
// 一、静默停摆
// ═══════════════════════════════════════════════════════════════════════════

/** 管线是不是还在跑。单轮 10 分钟，超过 90 分钟没有新记录就基本可以判定停摆。 */
async function checkPipelineAlive() {
  checkCount++;
  const runs = await sb('pipeline_runs?select=id,status,started_at,finished_at,metrics&order=started_at.desc&limit=1');
  if (!runs.length) return add('P1', '停摆', '管线没有任何运行记录', 'pipeline_runs 为空，检查是否从未部署或表被清空。');

  const last = runs[0];
  const age = Date.now() - new Date(last.started_at).getTime();
  const mins = age / 60000;

  if (mins > 180) {
    add('P0', '停摆', `管线已停 ${fmtMinutes(age)}`, `最后一轮 #${last.id} 起于 ${last.started_at}。采集停了但站点照常打开，不会有人自己发现——先看 GitHub Actions 是否还在被唤醒。`);
  } else if (mins > 90) {
    add('P1', '停摆', `管线 ${fmtMinutes(age)} 没动静`, `最后一轮 #${last.id} 起于 ${last.started_at}。正常节奏是每 10 分钟一轮。`);
  } else {
    add('info', '停摆', `管线正常，最近一轮 ${Math.round(mins)} 分钟前`, `#${last.id} ${last.status}`);
  }
}

/** 最近若干轮的步骤完整性、AI 调用是否在失败。 */
async function checkPipelineQuality() {
  checkCount++;
  const runs = await sb('pipeline_runs?select=id,status,started_at,metrics&order=started_at.desc&limit=12');
  if (!runs.length) return;

  const bad = runs.filter(r => {
    const m = r.metrics || {};
    return r.status !== 'finished' || (m.steps_ok != null && m.steps_total != null && m.steps_ok < m.steps_total);
  });
  if (bad.length) {
    const sample = bad.slice(0, 3).map(r => {
      const m = r.metrics || {};
      const failed = (r.metrics?.step_results || []).filter(s => s.exit && s.exit !== 'ok').map(s => s.phase);
      return `#${r.id} ${r.status} 步骤 ${m.steps_ok ?? '?'}/${m.steps_total ?? '?'}${failed.length ? `（失败：${failed.join('、')}）` : ''}`;
    });
    add('P1', '停摆', `最近 12 轮里有 ${bad.length} 轮不完整`, sample.join('\n'));
  } else {
    add('info', '停摆', '最近 12 轮步骤全部完整', '');
  }

  // AI 停摆是最隐蔽的：评分全失败时管线仍会"成功"，只是文章全部退化成规则分。
  const withAi = runs.filter(r => r.metrics?.ai).slice(0, 6);
  const aiTotal = withAi.reduce((n, r) => n + (r.metrics.ai.calls || 0), 0);
  const aiFail = withAi.reduce((n, r) => n + (r.metrics.ai.failures || 0), 0);
  const degraded = withAi.filter(r => r.metrics?.degraded).length;
  const overBudget = withAi.filter(r => r.metrics?.ai?.budget_exceeded).length;

  if (aiTotal === 0 && withAi.length >= 3) {
    add('P1', '停摆', '最近几轮一次 AI 都没调用', '模型可能不可用、密钥失效，或开关被关掉。管线会静默降级成规则评分，页面上看不出来。');
  } else if (aiTotal > 0 && aiFail / aiTotal > 0.5) {
    add('P0', '停摆', `AI 调用失败率 ${Math.round((aiFail / aiTotal) * 100)}%`, `最近 ${withAi.length} 轮共 ${aiTotal} 次调用、失败 ${aiFail} 次。评分会大面积退化成 rule 分。`);
  } else if (aiTotal > 0) {
    add('info', '停摆', `AI 正常，近 ${withAi.length} 轮 ${aiTotal} 次调用、失败 ${aiFail} 次`, '');
  }
  if (overBudget) add('P1', '停摆', `近几轮有 ${overBudget} 轮触发 token 预算闸`, '超预算后 AI 会被熔断，等于降级运行。看 ai-usage 面板确认日限是否设小了。');
  if (degraded) add('P1', '停摆', `近几轮有 ${degraded} 轮处于降级状态`, 'degraded=true 表示某个环节没跑成还继续出刊。');
}

/** 今日入库量 vs 前 5 日基线。掉太多说明抓取侧出了问题（信源被停、页面改版、网络）。 */
async function checkIngestVolume() {
  checkCount++;
  const today = await sbCount(`articles?select=id&created_at=gte.${encodeURIComponent(bjDayStart(0))}`);
  const baseline = [];
  for (let i = 1; i <= 5; i++) {
    const n = await sbCount(
      `articles?select=id&created_at=gte.${encodeURIComponent(bjDayStart(-i))}&created_at=lt.${encodeURIComponent(bjDayStart(-i + 1))}`
    );
    if (n != null) baseline.push(n);
  }
  // 站点上线前那几天是 0，把基线拉到 0 会让判断失去意义；有 3 天以上正常数据时
  // 只拿非零日算中位数。
  const nonZero = baseline.filter(n => n > 0);
  const med = median(nonZero.length >= 3 ? nonZero : baseline);
  const now = new Date(Date.now() + BJ_OFFSET);
  const dayProgress = (now.getUTCHours() * 60 + now.getUTCMinutes()) / 1440; // 当天已过去的比例
  const expectedSoFar = med == null ? null : Math.round(med * Math.max(dayProgress, 0.15));

  if (today === 0) {
    add('P0', '停摆', '今日入库 0 条', `前几日基线中位数 ${med ?? '?'} 条/天。要么管线停了，要么抓取全失败。`);
  } else if (expectedSoFar && today < expectedSoFar * 0.4) {
    add('P1', '停摆', `今日入库 ${today} 条，明显偏少`, `按前 5 日中位数 ${med} 条/天推算，此刻应约 ${expectedSoFar} 条（已过 ${Math.round(dayProgress * 100)}%）。`);
  } else {
    add('info', '停摆', `今日入库 ${today} 条（基线中位数 ${med ?? '—'}）`, '');
  }

  // 入选为 0：对外站点当天就没有新东西可看
  const selected = await sbCount(`articles?select=id&is_selected=eq.true&created_at=gte.${encodeURIComponent(bjDayStart(0))}`);
  if (selected === 0 && dayProgress > 0.55) {
    add('P1', '停摆', '今日还没有任何文章入选', '下午过半仍为 0，检查评分闸门、关键词白名单，或当天确实是行业淡日。');
  } else {
    add('info', '停摆', `今日入选 ${selected} 条`, '');
  }
}

/** 信源侧：被自动暂停的、正在连续失败的、重复的。 */
async function checkSources() {
  checkCount++;
  const rows = await sb('sources?select=id,name,url,active,last_fetch_status,last_fetch_error,consecutive_failures,last_fetched_at&limit=500');
  const active = rows.filter(r => r.active);
  const paused = rows.filter(r => !r.active && (r.last_fetch_error || '').startsWith('[自动暂停]'));
  const manualOff = rows.filter(r => !r.active && !(r.last_fetch_error || '').startsWith('[自动暂停]'));

  add('info', '信源', `信源 ${rows.length} 个：启用 ${active.length}、自动暂停 ${paused.length}、人工停用 ${manualOff.length}`, '');

  if (paused.length >= 3) {
    add('P1', '信源', `${paused.length} 个信源被自动暂停`,
      paused.slice(0, 12).map(r => `  · ${r.name}（连败 ${r.consecutive_failures}）：${(r.last_fetch_error || '').replace('[自动暂停]', '').slice(0, 70)}`).join('\n') +
      '\n  注意：这批如果集中在地方金融监管局，多是 GitHub 机房访问不到（本机能开），手动恢复后 5 轮内会再被停，属反复空转。');
  }

  // 启用中但正在连败的：还没到暂停阈值，明天可能就变多了
  const failing = active.filter(r => (r.consecutive_failures || 0) > 0)
    .sort((a, b) => (b.consecutive_failures || 0) - (a.consecutive_failures || 0));
  if (failing.length >= 5) {
    add('P2', '信源', `${failing.length} 个启用中的信源正在连续失败`,
      failing.slice(0, 8).map(r => `  · ${r.name} 连败 ${r.consecutive_failures}`).join('\n'));
  }

  // 同名同址的重复信源：会让统计翻倍，也浪费抓取时间
  const seen = new Map();
  for (const r of rows) {
    const k = `${r.name}||${r.url}`;
    if (seen.has(k)) seen.get(k).push(r.name);
    else seen.set(k, [r.name]);
  }
  const dup = [...seen.values()].filter(v => v.length > 1);
  if (dup.length) {
    add('P2', '信源', `${dup.length} 组信源完全重复（同名同址）`, dup.slice(0, 6).map(v => `  · ${v[0]} ×${v.length}`).join('\n'));
  }

  if (!active.length) add('P0', '信源', '没有任何启用的信源', '抓取会空跑，管线仍"成功"。');
}

// ═══════════════════════════════════════════════════════════════════════════
// 四、数据质量
// ═══════════════════════════════════════════════════════════════════════════

async function checkDataQuality() {
  checkCount++;
  // 未来日期：pub_date 比现在晚 2 天以上，会让"最新"排序错乱
  const futureLimit = new Date(Date.now() + 2 * 86400000).toISOString();
  const future = await sbCount(`articles?select=id&pub_date=gt.${futureLimit}`);
  if (future > 0) {
    add('P1', '数据质量', `${future} 篇文章的发布日期在未来`, '这类条目会长期顶在列表最前面，把真正的新内容压下去。');
  }

  // 孤儿稿：预筛只捞 60 天内的，超期后永远停在 null，让后台 pending 数字失真
  const orphan = await sbCount(`articles?select=id&pre_filtered=is.null&created_at=lt.${encodeURIComponent(new Date(Date.now() - 60 * 86400000).toISOString())}`);
  if (orphan > 0) add('P2', '数据质量', `${orphan} 条孤儿稿卡在 pre_filtered=null`, '超 60 天，预筛不会再处理，但会一直计入 pending。可加一条归档清理。');

  // 正文过短：近 3 天入库且入选的，正文不足会让详情页很难看
  const thin = await sbCount(`articles?select=id&is_selected=eq.true&created_at=gte.${encodeURIComponent(new Date(Date.now() - 3 * 86400000).toISOString())}&content_word_count=lt.80`);
  if (thin > 0) add('P2', '数据质量', `近 3 天有 ${thin} 篇入选文章正文不足 80 字`, '多半是"充实正文"环节没抓到，详情页会几乎是空壳。');
}

// ═══════════════════════════════════════════════════════════════════════════
// 二、后台假故障 —— 源码反模式扫描
// ═══════════════════════════════════════════════════════════════════════════

/** 允许直接读 Authorization 的两处：守卫本身 + cron 的兜底。其余都算复发。 */
const AUTH_DIRECT_ALLOW = new Set([
  'src/lib/admin-guard.ts',
  'src/app/api/cron/run-pipeline/route.ts',
]);

function walk(dir, out = []) {
  for (const name of readdirSync(dir)) {
    const p = join(dir, name);
    const st = statSync(p);
    if (st.isDirectory()) walk(p, out);
    else if (/\.(ts|tsx)$/.test(name)) out.push(p);
  }
  return out;
}

function checkCodePatterns() {
  checkCount++;

  // 反模式 1：自己从请求头里抠 token。云网关会把 Authorization 换成自己的凭证，
  // 抠出来的是假票，于是所有服务端接口都误报"登录失效"。这个坑踩过 3 次。
  const apiDir = join(ROOT, 'src/app/api');
  const hits = [];
  for (const file of walk(apiDir)) {
    const rel = relative(ROOT, file);
    if (AUTH_DIRECT_ALLOW.has(rel)) continue;
    const src = readFileSync(file, 'utf8');
    if (/headers\.get\(\s*['"]authorization['"]\s*\)/i.test(src)) hits.push(rel);
  }
  if (hits.length) {
    add('P1', '后台假故障', `新出现 ${hits.length} 处自己读 Authorization 的代码`, hits.map(h => `  · ${h}`).join('\n') +
      '\n  云网关会无条件替换这个头，读到的不是用户票据。服务端代调云库请统一走 callCloud()。');
  } else {
    add('info', '后台假故障', '未见新增「自读 Authorization」反模式', '');
  }

  // 反模式 2：后台接口绕开守卫直连云库
  const adminDir = join(ROOT, 'src/app/api/admin');
  if (existsSync(adminDir)) {
    const unguarded = [];
    for (const file of walk(adminDir)) {
      const src = readFileSync(file, 'utf8');
      const hasGuard = /requireCloudAdmin|adminRateLimit/.test(src);
      if (!hasGuard) unguarded.push(relative(ROOT, file));
    }
    if (unguarded.length) {
      add('P1', '后台假故障', `${unguarded.length} 个后台接口没有守卫`, unguarded.map(f => `  · ${f}`).join('\n'));
    }
  }

  // 反模式 3：工作流里的自触发静默跳过（PIPELINE_PAT 空时只打印一行就 exit 0）
  const wf = join(ROOT, '.github/workflows/fast-fetch.yml');
  if (existsSync(wf)) {
    const src = readFileSync(wf, 'utf8');
    const silentSkip = /PIPELINE_PAT/.test(src) && !/::warning::/.test(src);
    if (silentSkip) add('P1', '后台假故障', '自触发链缺失时仍是静默跳过', 'PIPELINE_PAT 没配时工作流会假装成功，日志里看不出来。应改成 ::warning::。');
  }
}

function checkGitState() {
  checkCount++;
  const git = args => execFileSync('git', ['-C', ROOT, ...args], { encoding: 'utf8' }).trim();
  try {
    const dirty = git(['status', '--porcelain'])
      .split('\n')
      .filter(Boolean)
      // 自检脚本自身和工作日志不算「忘了提交」
      .filter(l => !/scripts\/health-check\.mjs/.test(l));
    if (dirty.length) {
      add('P2', '部署', `本地有 ${dirty.length} 个文件未提交`, dirty.slice(0, 8).join('\n') + '\n未提交 = 线上一定没有这些改动。');
    }

    // 判断"有没有推上去"，只比内容（tree），不比提交。
    // 本仓库的改动多数走 scripts/push-via-api.sh 推，远程会重写 SHA，
    // 于是本地恒"领先 N 个提交"而内容完全一致——按提交数判断会天天误报。
    // 也不能依赖本地 origin/main：那个引用经常是几小时前的旧快照。
    const localTree = git(['rev-parse', 'HEAD^{tree}']);
    let remoteTree = null;
    try {
      const remote = git(['config', '--get', 'remote.origin.url'])
        .replace(/^https:\/\/github\.com\//, '')
        .replace(/\.git$/, '');
      const headSha = execFileSync('gh', ['api', `repos/${remote}/git/ref/heads/main`, '--jq', '.object.sha'], { encoding: 'utf8' }).trim();
      remoteTree = execFileSync('gh', ['api', `repos/${remote}/git/commits/${headSha}`, '--jq', '.tree.sha'], { encoding: 'utf8' }).trim();
    } catch {
      // gh 不可用时退回本地引用（可能不新，只作参考）
      try {
        remoteTree = git(['rev-parse', 'origin/main^{tree}']);
      } catch { /* 连本地引用都没有，跳过这项 */ }
    }

    if (!remoteTree) {
      skipped.push('Git 同步状态：拿不到远程 tree（gh 与本地 origin/main 都不可用）');
      return;
    }
    if (remoteTree !== localTree) {
      let files = [];
      try {
        files = git(['diff', '--name-only', 'origin/main', 'HEAD']).split('\n').filter(Boolean);
      } catch { /* 本地引用落后时列不全，忽略 */ }
      add('P1', '部署', '本地与 GitHub 最新内容不一致',
        (files.length ? files.slice(0, 10).join('\n') : '（远程引用不在本地，列不出文件清单）') +
        '\nGitHub 上那份才是 Actions 在跑的；线上要生效还得重新发布。');
    } else if (!dirty.length) {
      add('info', '部署', '工作区干净，内容与 GitHub 最新一致', '');
    } else {
      add('info', '部署', '已提交部分与 GitHub 最新一致', '（仅工作区有未提交文件）');
    }
  } catch (e) {
    skipped.push(`Git 状态：${e.message.split('\n')[0]}`);
  }
}

// ═══════════════════════════════════════════════════════════════════════════
// 三 & 五、线上冒烟与对外契约
// ═══════════════════════════════════════════════════════════════════════════

const BANNED = /待复核|待终审|待\s?AI\s?评估|\{\{data\./;

async function checkSitePages() {
  checkCount++;
  const pages = ['/', '/all', '/report', '/topics', '/regions', '/about'];
  const problems = [];
  let ok = 0;
  await Promise.all(pages.map(async p => {
    try {
      const res = await fetch(urlWithShare(p), { redirect: 'follow', signal: AbortSignal.timeout(30000) });
      const html = await res.text();
      if (res.status !== 200) problems.push(`  · ${p} 返回 ${res.status}`);
      else if (BANNED.test(html)) problems.push(`  · ${p} 出现编辑部流程字样（待复核/待终审/未渲染模板）`);
      else ok++;
    } catch (e) {
      problems.push(`  · ${p} 请求失败：${e.message.split('\n')[0]}`);
    }
  }));

  if (problems.length) {
    add('P0', '线上', `${problems.length}/${pages.length} 个页面有问题`, problems.join('\n') +
      (SHARE ? '' : '\n  （未配置 SITE_SHARE_CODE，可能因缺分享码而 403，先确认这一点）'));
  } else {
    add('info', '线上', `${ok} 个关键页面 200 且无流程字样泄漏`, '');
  }
}

/**
 * 站点是否被「分享码」保护：不带 sharecode 访问首页会被托管网关直接 403。
 * 这道门不开，robots / sitemap 对外部爬虫一律无效——所以要先分清楚
 * 「SEO 代码坏了」和「站点根本没对公众开放」，否则每天都会误报 P0。
 */
let privateMode = null;
async function detectPrivateMode() {
  if (privateMode !== null) return privateMode;
  try {
    const res = await fetch(`${SITE_URL}/`, { redirect: 'follow', signal: AbortSignal.timeout(25000) });
    // 403 只可能来自托管层（应用本身不带码访问是正常的公开页面）
    privateMode = res.status === 403;
  } catch {
    privateMode = false;
  }
  return privateMode;
}

/**
 * SEO 入口是否真的对外可用：robots / sitemap / 分享卡 / 文章页 canonical。
 * 这几个文件平时没人点，坏了也不会有人报——但搜索引擎抓不到就等于站点从索引里消失。
 */
async function checkSeoSurface() {
  checkCount++;
  const problems = [];
  const notes = [];
  const gated = await detectPrivateMode();
  const get = async (path) => {
    const res = await fetch(urlWithShare(path), { redirect: 'follow', signal: AbortSignal.timeout(30000) });
    return { res, body: await res.text() };
  };

  // robots.txt：要能取、要指向 sitemap、要挡住后台
  try {
    const { res, body } = await get('/robots.txt');
    if (res.status !== 200) problems.push(`  · /robots.txt 返回 ${res.status}（抓取规则缺失）`);
    else if (!/^\s*Sitemap:\s*https?:\/\//im.test(body)) problems.push('  · /robots.txt 没有 Sitemap 行，收录入口断了');
    else if (!/^\s*Disallow:\s*\/admin/im.test(body)) problems.push('  · /robots.txt 未屏蔽 /admin');
  } catch (e) {
    problems.push(`  · /robots.txt 请求失败：${e.message.split('\n')[0]}`);
  }

  // sitemap.xml：不能为空，也不能混进本地地址
  let firstArticle = null;
  try {
    const { res, body } = await get('/sitemap.xml');
    if (res.status !== 200) problems.push(`  · /sitemap.xml 返回 ${res.status}（新文章不会被发现）`);
    else {
      const locs = [...body.matchAll(/<loc>([^<]+)<\/loc>/g)].map((m) => m[1]);
      const foreign = locs.filter((u) => !u.startsWith(SITE_URL));
      if (locs.length < 10) problems.push(`  · /sitemap.xml 只有 ${locs.length} 条 URL，疑似降级成仅静态页`);
      if (foreign.length) problems.push(`  · /sitemap.xml 有 ${foreign.length} 条非本站地址，例：${foreign[0]}`);
      firstArticle = locs.find((u) => u.includes('/article/')) || null;
      notes.push(`${locs.length} 条 URL`);
    }
  } catch (e) {
    problems.push(`  · /sitemap.xml 请求失败：${e.message.split('\n')[0]}`);
  }

  // 分享卡：社交平台取不到就退化成无图卡片
  try {
    const res = await fetch(urlWithShare('/og.png'), { redirect: 'follow', signal: AbortSignal.timeout(30000) });
    const len = Number(res.headers.get('content-length') || 0);
    const type = res.headers.get('content-type') || '';
    if (res.status !== 200) problems.push(`  · /og.png 返回 ${res.status}（分享卡缺失）`);
    else if (type && !type.startsWith('image/')) problems.push(`  · /og.png 的 Content-Type 是 ${type}`);
    else if (len && len < 5000) problems.push(`  · /og.png 只有 ${len} 字节，疑似占位图`);
    else notes.push(`分享卡 ${Math.round(len / 1024)}KB`);
  } catch (e) {
    problems.push(`  · /og.png 请求失败：${e.message.split('\n')[0]}`);
  }

  // 文章页 canonical 与 og:title，抓一篇实例看
  if (firstArticle) {
    try {
      // 只取路径部分，分享码交给 urlWithShare 统一拼，避免 sharecode 重复
      const { res, body } = await get(new URL(firstArticle).pathname);
      if (res.status !== 200) problems.push(`  · sitemap 里的文章 ${firstArticle} 返回 ${res.status}（索引会抓到死链）`);
      else {
        if (!/<link rel="canonical" href="https:\/\/[^"]+\/article\//.test(body)) problems.push('  · 文章页缺 canonical，容易被判重复内容');
        if (!/<meta property="og:title"/.test(body)) problems.push('  · 文章页缺 og:title，分享出去没有标题');
      }
    } catch (e) {
      problems.push(`  · 文章页抽查失败：${e.message.split('\n')[0]}`);
    }
  }

  if (problems.length) {
    add('P0', 'SEO', `${problems.length} 项收录入口有问题`, problems.join('\n'));
  } else if (gated) {
    add('P2', 'SEO', '站点仍受分享码保护，收录入口对站外爬虫无效',
      '  · 不带 sharecode 访问首页返回 403，是托管网关拦的，不是应用代码问题。\n' +
      `  · robots / sitemap / 分享卡带码访问均正常（${notes.join('、')}），代码侧没有毛病；\n` +
      '    但只要这道门还在，搜索引擎和社交平台拿到的都是 403，sitemap 不会被发现。\n' +
      '  · 想让收录真正生效：在「设置—数据管理—应用」里把该应用改为公开访问（不再依赖分享码）。');
  } else {
    add('info', 'SEO', `robots / sitemap / 分享卡 / canonical 均正常（${notes.join('、')}）`, '');
  }
}

/**
 * 云端网关会不会把 404 吞成 200（软 404）。
 * 这一项长期无法在代码里修，所以单独列出来：每次都是 P2 提示，不参与退出码，
 * 但一旦哪天托管层修好了，报告里会变回「软 404 正常」。
 */
async function checkSoft404() {
  checkCount++;
  const probe = `${SITE_URL}/article/00000000-0000-4000-8000-000000000000${SHARE ? `?sharecode=${SHARE}` : ''}`;
  try {
    const res = await fetch(probe, { redirect: 'follow', signal: AbortSignal.timeout(30000) });
    const body = await res.text();
    if (res.status === 404) {
      add('info', '线上', '不存在的文章正确返回 404', '');
    } else if (res.status === 200 && /页面不存在|This page could not be found/.test(body)) {
      add('P2', '线上', '软 404 仍在（托管层把 404 改写成 200）',
        '  · 请求不存在的文章 id：响应体是 404 页，状态码却是 200。\n' +
        '  · 本地同一构建返回 404，属于云托管层行为，代码侧已尽力（在 generateMetadata 里就抛 notFound）。\n' +
        '  · 影响：搜索引擎可能把死链当有效页收录。有 sitemap 兜底，实际危害有限。');
    } else {
      add('P1', '线上', `不存在的文章返回 ${res.status}，既不是 404 也不是已知的软 404`, `  · ${probe}`);
    }
  } catch (e) {
    add('P2', '线上', '软 404 探测失败', `  · ${e.message.split('\n')[0]}`);
  }
}

/** 后台接口无票必须 401/403。返回 500 说明炸了，返回 200 说明门没锁。 */
async function checkAdminGuard() {
  checkCount++;
  const probes = [
    { path: '/api/admin/ai-usage', method: 'GET' },
    { path: '/api/admin/sources-health', method: 'GET' },
    { path: '/api/admin/ai-models/test', method: 'POST' },
  ];
  const bad = [];
  await Promise.all(probes.map(async ({ path, method }) => {
    try {
      const res = await fetch(urlWithShare(path), {
        method,
        headers: { 'content-type': 'application/json' },
        body: method === 'POST' ? '{}' : undefined,
        signal: AbortSignal.timeout(25000),
      });
      if (res.status === 200) bad.push(`  · ${method} ${path} 无票返回 200 —— 门没锁`);
      else if (res.status >= 500) bad.push(`  · ${method} ${path} 返回 ${res.status} —— 服务端炸了，不是鉴权问题`);
    } catch (e) {
      bad.push(`  · ${method} ${path} 请求失败：${e.message.split('\n')[0]}`);
    }
  }));
  if (bad.length) add('P0', '线上', `${bad.length} 个后台接口鉴权异常`, bad.join('\n'));
  else add('info', '线上', '后台三个接口无票均正确拒绝', '');
}

/** 公开 API 自报的站点地址必须是真域名。曾经出现过 siteUrl=https://127.0.0.1 的情况。 */
async function checkPublicContract() {
  checkCount++;
  try {
    const res = await fetch(urlWithShare('/api/v1/version'), { signal: AbortSignal.timeout(25000) });
    const body = await res.json();
    const bad = ['siteUrl', 'agentDoc', 'llmsTxt', 'openapi']
      .filter(k => typeof body[k] === 'string' && /127\.0\.0\.1|localhost/.test(body[k]));
    if (bad.length) {
      add('P1', '对外契约', '公开 API 自报的地址是 127.0.0.1', bad.map(k => `  · ${k} = ${body[k]}`).join('\n') +
        '\n  外部客户端（Skill / MCP / RSS 阅读器）会照着这些地址去请求，等于全指向自己机器。');
    } else {
      add('info', '对外契约', `公开 API 自报地址正常：${body.siteUrl}`, '');
    }
  } catch (e) {
    skipped.push(`公开 API 契约：${e.message.split('\n')[0]}`);
  }
}

// ═══════════════════════════════════════════════════════════════════════════

const CHECKS = [
  ['管线是否还在跑', checkPipelineAlive],
  ['管线质量与 AI', checkPipelineQuality],
  ['今日入库量', checkIngestVolume],
  ['信源状态', checkSources],
  ['数据质量', checkDataQuality],
  ['源码反模式', checkCodePatterns],
  ['Git 同步状态', checkGitState],
  ['线上页面', checkSitePages],
  ['收录入口', checkSeoSurface],
  ['软 404', checkSoft404],
  ['后台鉴权', checkAdminGuard],
  ['对外契约', checkPublicContract],
];

async function main() {
  const asJson = process.argv.includes('--json');
  const outIdx = process.argv.indexOf('--out');
  const outPath = outIdx > -1 ? process.argv[outIdx + 1] : null;

  if (!SB_URL || !SB_KEY) {
    console.error('缺少 NEXT_PUBLIC_SUPABASE_URL / SUPABASE_SERVICE_ROLE_KEY，无法读数据面。');
    process.exit(2);
  }

  for (const [, fn] of CHECKS) {
    try {
      await fn();
    } catch (e) {
      skipped.push(`${fn.name}：${e.message.split('\n')[0]}`);
    }
  }

  const order = { P0: 0, P1: 1, P2: 2, info: 3 };
  findings.sort((a, b) => order[a.level] - order[b.level]);

  const p0 = findings.filter(f => f.level === 'P0');
  const p1 = findings.filter(f => f.level === 'P1');
  const p2 = findings.filter(f => f.level === 'P2');

  const verdict = p0.length ? '有故障' : p1.length ? '需要关注' : '一切正常';
  const stamp = new Date(Date.now() + BJ_OFFSET).toISOString().replace('T', ' ').slice(0, 16);

  if (asJson) {
    console.log(JSON.stringify({ stamp, verdict, p0, p1, p2, skipped, all: findings }, null, 2));
  } else {
    const lines = [];
    lines.push(`# 保理热讯站 · 自检报告`);
    lines.push('');
    lines.push(`**${stamp}（北京时间）· 结论：${verdict}**  —  P0 ${p0.length} · P1 ${p1.length} · P2 ${p2.length}`);
    lines.push('');

    const block = (title, list) => {
      if (!list.length) return;
      lines.push(`## ${title}`);
      for (const f of list) {
        lines.push(`- **[${f.group}] ${f.title}**`);
        if (f.detail) {
          lines.push(f.detail.split('\n').map(l => (l.startsWith('  ') ? l : `  ${l}`)).join('\n'));
        }
      }
      lines.push('');
    };
    block('P0 · 必须今天处理', p0);
    block('P1 · 需要关注', p1);
    block('P2 · 可以先记着', p2);

    lines.push('## 正常项');
    for (const f of findings.filter(x => x.level === 'info')) {
      lines.push(`- ${f.title}${f.detail ? `：${f.detail}` : ''}`);
    }
    lines.push('');

    if (skipped.length) {
      lines.push('## 未能检测');
      lines.push(skipped.map(s => `- ${s}`).join('\n'));
      lines.push('');
    }

    const text = lines.join('\n');
    console.log(text);
    if (outPath) {
      mkdirSync(dirname(outPath), { recursive: true });
      writeFileSync(outPath, text + '\n');
      console.error(`\n（报告已另存：${outPath}）`);
    }
  }

  process.exit(p0.length || p1.length ? 1 : 0);
}

main().catch(e => {
  console.error('自检脚本自身出错：', e);
  process.exit(2);
});
