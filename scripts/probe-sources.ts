/**
 * 信源可用性探针。
 *
 * 用途：回答「这 149 个源现在到底还能不能用」。不复用后台的健康状态，
 * 因为 last_fetch_status 会被一次网络抖动集体标红，也会在被人工恢复后
 * 留下旧值——它反映的是「上一轮发生了什么」，不是「这个源能不能用」。
 *
 * 做法：对每个源按真实抓取的分派（API → RSS → HTML）跑一次，
 * 只读不写：不插文章、不改 sources 表。连接层失败按 1 次重试兜住抖动。
 *
 *   npx tsx scripts/probe-sources.ts                 # 全部（DB 里的源，含已暂停的）
 *   npx tsx scripts/probe-sources.ts pbc szse nfra   # 只探指定 id
 *   npx tsx scripts/probe-sources.ts --active-only   # 只探 active=true
 *
 * 输出：/tmp/probe-sources.json 明细 + 终端汇总表。
 */
import { createClient } from '@supabase/supabase-js';
import { probeSourceFetch, type ProbeSource } from '../src/scripts/fetch-sources';

const CONCURRENCY = 6;
const RETRY = 1;

type Row = {
  id: string;
  name: string;
  url: string;
  rss: string | null;
  active: boolean;
  ok: boolean;
  count: number;
  samples: string[];
  links: string[];
  /** 抽出的链接里，域名与信源自身不一致的占比（判「抓到的是别处的导航」用） */
  foreign: number;
  error?: string;
  ms: number;
};

async function probeOnce(source: ProbeSource): Promise<Row> {
  const started = Date.now();
  let lastError = '';
  for (let attempt = 0; attempt <= RETRY; attempt++) {
    try {
      const articles = await probeSourceFetch(source);
      const base = safeHost(source.rss || source.url);
      const links = articles.slice(0, 20).map((a) => a.link);
      const foreign = base
        ? links.filter((l) => safeHost(l) !== base).length / Math.max(links.length, 1)
        : 0;
      return {
        id: source.id,
        name: source.name,
        url: source.rss || source.url,
        rss: source.rss,
        active: source.active,
        ok: articles.length > 0,
        count: articles.length,
        samples: articles.slice(0, 5).map((a) => a.title.slice(0, 50)),
        links: links.slice(0, 5),
        foreign: Math.round(foreign * 100) / 100,
        error: articles.length === 0 ? '抓到 0 条（页面结构或选择器问题）' : undefined,
        ms: Date.now() - started,
      };
    } catch (error) {
      lastError = error instanceof Error ? error.message : String(error);
      if (attempt < RETRY) await new Promise((r) => setTimeout(r, 1200));
    }
  }
  return {
    id: source.id,
    name: source.name,
    url: source.rss || source.url,
    rss: source.rss,
    active: source.active,
    ok: false,
    count: 0,
    samples: [],
    links: [],
    foreign: 0,
    error: lastError,
    ms: Date.now() - started,
  };
}

async function main() {
  const args = process.argv.slice(2);
  const activeOnly = args.includes('--active-only');
  const ids = args.filter((a) => !a.startsWith('--'));

  const supabase = createClient(
    process.env.NEXT_PUBLIC_SUPABASE_URL!,
    process.env.SUPABASE_SERVICE_ROLE_KEY!
  );

  let query = supabase.from('sources').select('*').order('id');
  if (activeOnly) query = query.eq('active', true);
  if (ids.length) query = query.in('id', ids);
  const { data, error } = await query;
  if (error) throw error;

  const sources = (data || []) as ProbeSource[];
  console.log(`探针启动：${sources.length} 个源，并发 ${CONCURRENCY}\n`);

  const rows: Row[] = [];
  const queue = [...sources];
  let done = 0;

  async function worker() {
    for (;;) {
      const source = queue.shift();
      if (!source) return;
      const row = await probeOnce(source);
      rows.push(row);
      done++;
      const mark = row.ok ? '✓' : '✗';
      console.log(
        `${mark} [${done}/${sources.length}] ${row.id.padEnd(30)} ${String(row.count).padStart(3)} 条 ${String(row.ms).padStart(6)}ms ${row.ok ? '' : row.error?.slice(0, 90) || ''}`
      );
    }
  }

  await Promise.all(Array.from({ length: CONCURRENCY }, worker));

  rows.sort((a, b) => (a.ok === b.ok ? a.id.localeCompare(b.id) : a.ok ? -1 : 1));
  await writeJson('/tmp/probe-sources.json', JSON.stringify(rows, null, 2));

  const bad = rows.filter((r) => !r.ok);
  const suspicious = rows.filter((r) => r.ok && r.foreign >= 0.5);
  console.log('\n================ 汇总 ================');
  console.log(`可用 ${rows.length - bad.length} / ${rows.length}，不可用 ${bad.length}`);
  if (suspicious.length) {
    console.log(`\n疑似抓到站外内容（链接域名与信源不一致 ≥50%）：${suspicious.length} 个`);
    for (const r of suspicious) {
      console.log(`  ${r.id} (active=${r.active}) ${r.url} → ${r.links[0] || ''}`);
    }
  }
  if (bad.length) {
    console.log('\n不可用清单：');
    for (const r of bad) {
      console.log(`  ${r.id} (active=${r.active}) ${r.url}\n      ${r.error}`);
    }
  }
}

function safeHost(url: string): string {
  try {
    return new URL(url).host;
  } catch {
    return '';
  }
}

async function writeJson(path: string, content: string) {
  const { writeFile } = await import('node:fs/promises');
  await writeFile(path, content, 'utf8');
}

// 顶层 await 在 CJS 下不可用（本项目 tsx 以 CJS 跑脚本），改用 then 收尾
main().catch((error) => {
  console.error('探针异常终止：', error);
  process.exit(1);
});
