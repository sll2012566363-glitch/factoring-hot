import { createClient } from '@supabase/supabase-js';
import Parser from 'rss-parser';
import { fetch as fetchHtml, Agent, ProxyAgent, setGlobalDispatcher } from 'undici';
import * as cheerio from 'cheerio';
import { classifyArticle } from '../lib/classifier';
import { editorialExclusionReason, isRelevant } from '../lib/relevance';
import { sanitizePubDate, nowToMinute } from '../lib/date-utils';
import { keepProcessAlive } from '../lib/keep-process-alive';
import { readHtmlResponse } from '../lib/http-text';
import { resolveEgress } from '../lib/egress';
import { MAX_TITLE_LEN, MIN_TITLE_LEN, matchesNoisePattern } from '../lib/link-noise';
import { isScriptInvoked } from '../lib/script-entry';

import {
  AUTO_PAUSE_MARKER,
  classifyFetchFailure,
  describeSourceError,
  isAutoPaused,
  isProbeDue,
  shouldAutoPause,
  stripAutoPauseMarker,
  type FetchFailureKind,
} from '../lib/source-health';

const supabase = createClient(
  process.env.NEXT_PUBLIC_SUPABASE_URL!,
  process.env.SUPABASE_SERVICE_ROLE_KEY!
);

const parser = new Parser();
let extendedHealthColumnsAvailable: boolean | null = null;

/**
 * 全局 HTTP 分派器。
 *
 * 为什么必须自己建一个：undici 的默认 Agent 连接池很保守，一轮抓取要打
 * 100 多个不同域名、每个域名再开分页，默认池子在长时间运行后会退化——
 * 典型症状是「同一个 URL 单独 curl 200ms 就回来，跑在批量里必超时」。
 * 2026-12-05 复现：金融时报 / 发改委 / 法治日报三个站在批量探针里连续
 * UND_ERR_CONNECT_TIMEOUT，单独发一个请求全部 200ms 内返回。
 *
 * 显式给足连接数、把各类超时拆开（连接 / 响应头 / 响应体），比默认值可控得多。
 *
 * 2026-12-05 补：光调池子参数治不好。真正的坑在出网路径——undici 不读
 * HTTP_PROXY/HTTPS_PROXY（curl 和浏览器读），于是同一台机器上「curl 200ms 通、
 * 脚本必超时」其实是两个出口：curl 走代理，脚本裸直连。实测财新网直连 8 次
 * 只成 1 次，走本地代理 8 次全成。所以这里按环境变量决定要不要挂 ProxyAgent，
 * 配了就走代理，没配就直连——云端部署通常直连，行为不变。
 */
const POOL_OPTIONS = {
  connections: 32,
  keepAliveTimeout: 10_000,
  keepAliveMaxTimeout: 30_000,
  connect: { timeout: 12_000 },
  headersTimeout: 25_000,
  bodyTimeout: 25_000,
} as const;

/**
 * 双通道出网。
 *
 * 主通道默认直连：国内政府站、协会站直连最快——实测发改委、法治日报走代理
 * 反而 20s 触发 headersTimeout，ICC 从 0.4s 涨到 19s。
 * 备用通道用环境变量里的代理：部分 CDN / 海外站直连根本连不上——实测财新网
 * 直连 8 次只成 1 次，走代理 8 次全成。
 *
 * 所以不做「一刀切全走代理」，而是主用 + 兜底：主通道连接层失败才切备用，
 * 切一次就够，不来回试。SOURCE_HTTP_PROXY 是显式强制，用于「我就要全走代理」。
 */
const directDispatcher = new Agent(POOL_OPTIONS);
const egressPlan = resolveEgress(process.env);
const proxyDispatcher = egressPlan.proxyUrl
  ? new ProxyAgent({ uri: egressPlan.proxyUrl, ...POOL_OPTIONS })
  : null;
const forceProxy = egressPlan.forced && proxyDispatcher !== null;

const primaryDispatcher = forceProxy ? proxyDispatcher! : directDispatcher;
const backupDispatcher = forceProxy ? null : proxyDispatcher;
const egressVia = egressPlan.label;

setGlobalDispatcher(primaryDispatcher);

// 8s 对一半的国内站点够用，但 gov/协会站的首包延迟波动很大：
// 2026-12-02 实测中国银行业协会同一 URL 在 8s 下必超时、15s 下 229ms 就返回，
// 说明卡的是 TLS/首包而不是内容量。放宽到 15s，并靠 6 路并发把总时长压住。
const SOURCE_PAGE_TIMEOUT_MS = 20_000;
/** RSS 通常是几 KB 的 XML，比整页 HTML 轻得多，给 15s 足够；原先 60s 纯属空等。 */
const RSS_TIMEOUT_MS = 15_000;
const MAX_AMBIGUOUS_CANDIDATES_PER_SOURCE = 40;
const MAX_ARTICLES_PER_SOURCE = 50;
const MAX_HTML_PAGES_PER_SOURCE = 4;
const HISTORICAL_LOOKBACK_DAYS = 60;
const SOURCE_FAILURE_ALERT_THRESHOLD = 3;
const SOURCE_FAILURE_HARD_THRESHOLD = 12;

/**
 * 连接层失败在同一次运行内的重试次数与退避。
 *
 * 只重试连接层（DNS 抖动、连接被重置、超时、5xx）：这类失败隔几秒大概率就通了，
 * 直接记一次失败太浪费——原来的口径里一次瞬断和一次 404 等价，5 次就停。
 * 内容层（选择器失效、4xx）不重试，重试一百次也是同一个结果。
 */
const FETCH_RETRY_TIMES = 3;
const FETCH_RETRY_BACKOFF_MS = [1_200, 3_000, 6_000];

/**
 * 把 undici 的 `fetch failed` 还原成有用的错误。
 *
 * Node 的 fetch 在网络层失败时只抛一句 `TypeError: fetch failed`，
 * 真正的原因（ENOTFOUND / ECONNRESET / 证书过期…）藏在 error.cause 里。
 * 不把 cause 带出来的话，日志里只剩五个字：既判断不了是 DNS 还是对方挂了，
 * 也没法据此决定该不该重试——2026-12-04 排查 18 个信源被误停时，
 * 就是被这五个字卡住，只能靠翻 8 万行 Actions 日志反推。
 */
function describeFetchError(error: unknown): string {
  if (!(error instanceof Error)) return String(error);
  const cause = (error as Error & { cause?: { code?: unknown; message?: unknown } }).cause;
  const code = typeof cause?.code === 'string' ? cause.code : null;
  const causeMessage = typeof cause?.message === 'string' ? cause.message : null;
  if (code && !error.message.includes(code)) return `${error.message} [${code}]`;
  if (causeMessage && !error.message.includes(causeMessage)) return `${error.message} (${causeMessage})`;
  return error.message;
}

const fetchDirect = fetchHtml;

/**
 * 带备用通道的请求。
 *
 * 只在「连接层」失败时才切备用通道（DNS / 连接重置 / 超时 / 5xx 这类），
 * 4xx 或解析失败切通道没有意义，白白多打一次上游。
 */
async function fetchWithFailover(
  ...args: Parameters<typeof fetchHtml>
): Promise<Awaited<ReturnType<typeof fetchHtml>>> {
  try {
    return await fetchDirect(...args);
  } catch (error) {
    if (!backupDispatcher) throw error;
    if (classifyFetchFailure(describeFetchError(error)) !== 'connection') throw error;
    const target = String(args[0]).slice(0, 70);
    console.log(`  ⇄ ${target} 主通道连不上，切备用通道…`);
    return await fetchDirect(args[0], {
      ...args[1],
      dispatcher: backupDispatcher,
    } as Parameters<typeof fetchHtml>[1]);
  }
}

interface Source {
  id: string;
  name: string;
  url: string;
  rss: string | null;
  type: string;
  category: string;
  priority: string;
  weight: number;
  selector: string | null;
  active: boolean;
  consecutive_failures?: number | null;
  last_fetch_error?: string | null;
  last_fetched_at?: string | null;
}

interface Article {
  title: string;
  link: string;
  content: string;
  excerpt: string;
  pub_date: Date;
  source_id: string;
  source_name: string;
  category: string;
  priority: string;
  weight: number;
}

/**
 * 探针：按「真实抓取」的同一套分派跑一次，但不入库、不写健康状态。
 *
 * 为什么需要它：后台「信源健康」只看 last_fetch_status，而 last_fetch_status
 * 很容易失真——一次网络抖动就能让 20 个源同时标红，日志里也看不出到底是
 * DNS、超时还是选择器失效。要回答「这个源到底还能不能用」，只能真跑一遍。
 * scripts/probe-sources.ts 就是靠这个函数给 149 个源逐个定性。
 */
export async function probeSourceFetch(source: Source): Promise<Article[]> {
  if (API_FETCHERS[source.id]) return API_FETCHERS[source.id](source);
  if (source.rss) return fetchRSS(source);
  return fetchHtmlContent(source);
}

export type { Source as ProbeSource, Article as ProbeArticle };

function resolveUrl(base: string, href: string): string {
  try {
    return new URL(href, base).href;
  } catch {
    return '';
  }
}

/**
 * 限并发地跑一批 promise，结果按输入顺序对齐 Promise.allSettled 的形状。
 *
 * 存在的理由：单个信源内部的请求不能一起打出去。政府/协会站的承载能力远低于
 * 商业站，7 条并发就能让它们不响应，而那些源恰恰是最不能丢的（监管原文）。
 */
async function mapLimit<T, R>(
  items: T[],
  limit: number,
  fn: (item: T) => Promise<R>
): Promise<PromiseSettledResult<R>[]> {
  const results: PromiseSettledResult<R>[] = new Array(items.length);
  let cursor = 0;
  async function worker() {
    for (;;) {
      const index = cursor++;
      if (index >= items.length) return;
      try {
        results[index] = { status: 'fulfilled', value: await fn(items[index]) };
      } catch (error) {
        results[index] = { status: 'rejected', reason: error };
      }
    }
  }
  await Promise.all(Array.from({ length: Math.min(limit, items.length) }, worker));
  return results;
}

function extractDate($: cheerio.CheerioAPI, el: any): Date {
  // Try to find a date in nearby sibling or parent elements
  const parent = $(el).parent();
  const text = parent.text() + ' ' + $(el).closest('li').text();
  // Match common Chinese date formats with optional time: 2026-07-06 14:30, 2026年07月06日 14:30
  const dateMatch = text.match(/(\d{4})[-/.年](\d{1,2})[-/.月](\d{1,2})[日]?\s*(?:(\d{1,2}):(\d{2}))?/);
  if (dateMatch) {
    const y = parseInt(dateMatch[1]);
    const m = parseInt(dateMatch[2]) - 1;
    const d = parseInt(dateMatch[3]);
    const h = dateMatch[4] ? parseInt(dateMatch[4]) : 0;
    const min = dateMatch[5] ? parseInt(dateMatch[5]) : 0;
    const result = new Date(y, m, d, h, min);
    if (!isNaN(result.getTime())) return result;
  }
  // Fallback: 抓不到日期时，回退为真实的抓取时刻（精确到分钟），不再伪造“今日 00:00”
  return nowToMinute();
}

function isRecentCandidate(date: Date): boolean {
  const timestamp = date.getTime();
  if (!Number.isFinite(timestamp)) return false;
  const ageDays = (Date.now() - timestamp) / 86_400_000;
  return ageDays >= -1 && ageDays <= HISTORICAL_LOOKBACK_DAYS;
}

async function fetchRSS(source: Source): Promise<Article[]> {
  if (!source.rss) {
    return [];
  }

  try {
    // 自己取 XML 再交给 parser 解析，不用 parser.parseURL：
    // parseURL 走 Node 原生 http 模块，既不吃 setGlobalDispatcher 的连接池，
    // 也不认 HTTP_PROXY，超时还写死在库内部（60s）——ICC 的 RSS 就这么空转一分钟。
    const response = await fetchWithFailover(source.rss, {
      headers: {
        'User-Agent': 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36',
        'Accept': 'application/rss+xml, application/atom+xml, application/xml, text/xml, */*',
      },
      signal: AbortSignal.timeout(RSS_TIMEOUT_MS),
    });
    if (!response.ok) throw new Error(`RSS HTTP ${response.status}`);
    const xml = await readHtmlResponse(response as unknown as Response);
    const feed = await parser.parseString(xml);
    console.log(`✓ RSS: ${feed.items.length} items from ${source.name}`);

    return feed.items
      .filter(item => item.title && item.link)
      .map(item => {
        const title = (item.title || '').trim();
        const classification = classifyArticle(title, item.content || item.description || '');
        return {
          title,
          link: item.link || '',
          content: item.content || item.description || '',
          excerpt: item.description
            ? item.description.replace(/<[^>]*>/g, '').substring(0, 200)
            : '',
          pub_date: item.pubDate ? new Date(item.pubDate) : nowToMinute(),
          source_id: source.id,
          source_name: source.name,
          category: classification.section,
          priority: source.priority,
          weight: source.weight,
        };
      });
  } catch (error) {
    throw new Error(`RSS failed: ${describeFetchError(error)}`);
  }
}

// Override selectors for sources where the default selector doesn't work
const SELECTOR_OVERRIDES: Record<string, string> = {
  'pbc': 'ul > li',
  'mofcom': 'ul > li',
  'ndrc': 'ul > li',
  'supcourt': 'ul > li',
  'yicai': 'm-content m-scrollcontent m-content-4 > m-con',
  'caixin': 'dd > p',
  'cs': 'ch_typewd_list > li',
  '21jingji': 'a[href*="/article/"]',
  'zhonghongwang': 'ul.eight_zones a',
};

// Custom API fetchers for SPA sources that can't be scraped via HTML
type ApiFetcher = (source: Source) => Promise<Article[]>;

async function fetchDahecube(source: Source): Promise<Article[]> {
  const articles: Article[] = [];
  try {
    for (let pno = 1; pno <= MAX_HTML_PAGES_PER_SOURCE && articles.length < MAX_ARTICLES_PER_SOURCE; pno++) {
      const response = await fetchWithFailover('https://app.dahecube.com/napi/news/pc/list', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ channelid: 1, pno, psize: MAX_ARTICLES_PER_SOURCE }),
        signal: AbortSignal.timeout(SOURCE_PAGE_TIMEOUT_MS),
      });
      const data = await response.json() as any;
      const items = data.code === 0 ? data.data?.items || [] : [];
      if (items.length === 0) break;
      for (const item of items) {
        if (!item.title) continue;
        const link = item.qtype === 1 && item.linkurl
          ? item.linkurl
          : `https://www.dahecube.com/article.html?artid=${item.recid}`;
        articles.push({
          title: item.title,
          link,
          content: '',
          excerpt: item.summary || '',
          pub_date: item.pubtime ? new Date(item.pubtime) : nowToMinute(),
          source_id: source.id,
          source_name: source.name,
          category: classifyArticle(item.title, '').section,
          priority: source.priority,
          weight: source.weight,
        });
      }
    }
    console.log(`✓ API: ${articles.length} articles from ${source.name}`);
  } catch (error) {
    throw new Error(`API failed: ${describeFetchError(error)}`);
  }
  return articles;
}

async function fetch36kr(source: Source): Promise<Article[]> {
  const articles: Article[] = [];
  try {
    const response = await fetchWithFailover('https://gateway.36kr.com/api/mis/nav/home/nav/rank/hot', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        partner_id: 'wap',
        timestamp: '',
        param: { siteId: 1, pageSize: 50, platformId: 1 },
      }),
      signal: AbortSignal.timeout(SOURCE_PAGE_TIMEOUT_MS),
    });
    const data = await response.json() as any;
    if (data.code === 0 && data.data?.hotRankList) {
      for (const item of data.data.hotRankList) {
        const m = item.templateMaterial;
        if (!m?.widgetTitle) continue;
        const link = m.mobileUrl || m.pcUrl || `https://www.36kr.com/p/${m.itemId}`;
        articles.push({
          title: m.widgetTitle,
          link: link.startsWith('http') ? link : `https://www.36kr.com/p/${m.itemId}`,
          content: '',
          excerpt: '',
          pub_date: m.publishTime ? new Date(m.publishTime) : nowToMinute(),
          source_id: source.id,
          source_name: source.name,
          category: classifyArticle(m.widgetTitle, '').section,
          priority: source.priority,
          weight: source.weight,
        });
      }
    }
    console.log(`✓ API: ${articles.length} articles from ${source.name}`);
  } catch (error) {
    throw new Error(`API failed: ${describeFetchError(error)}`);
  }
  return articles;
}

async function fetchCcxi(source: Source): Promise<Article[]> {
  const articles: Article[] = [];
  try {
    const orderby = JSON.stringify({ chuangjianshijian: 'desc' });
    for (let pageNo = 1; pageNo <= MAX_HTML_PAGES_PER_SOURCE && articles.length < MAX_ARTICLES_PER_SOURCE; pageNo++) {
      const url = `https://website-api.ccxi.com.cn/admin/content/wzgl/page?pageNo=${pageNo}&pageSize=${MAX_ARTICLES_PER_SOURCE}&orderby=${encodeURIComponent(orderby)}`;
      const response = await fetchWithFailover(url, {
        headers: { 'Accept': 'application/json' },
        signal: AbortSignal.timeout(30000),
      });
      const data = await response.json() as any;
      const records = data.data?.records || [];
      if (records.length === 0) break;
      for (const item of records) {
        if (!item.mingcheng) continue;
        articles.push({
          title: item.mingcheng,
          link: `https://www.ccxi.com.cn/news/detail/${item.id}`,
          content: '',
          excerpt: item.miaoshu && item.miaoshu !== '暂无' ? item.miaoshu : '',
          pub_date: item.chuangjianshijian ? new Date(item.chuangjianshijian) : nowToMinute(),
          source_id: source.id,
          source_name: source.name,
          category: classifyArticle(item.mingcheng, '').section,
          priority: source.priority,
          weight: source.weight,
        });
      }
    }
    console.log(`✓ API: ${articles.length} articles from ${source.name}`);
  } catch (error) {
    throw new Error(`API failed: ${describeFetchError(error)}`);
  }
  return articles;
}

async function fetchShanghaiScfa(source: Source): Promise<Article[]> {
  const articles: Article[] = [];
  const seen = new Set<string>();
  try {
    for (const category of ['news', 'notice', 'focus', 'research']) {
      for (let page = 1; page <= 2 && articles.length < MAX_ARTICLES_PER_SOURCE; page++) {
        const url = `http://train.shanghaiscfa.com/scfa_cms/api/public/category/${category}/articles?current=${page}&size=20`;
        const response = await fetchWithFailover(url, {
          headers: { Accept: 'application/json' },
          signal: AbortSignal.timeout(SOURCE_PAGE_TIMEOUT_MS),
        });
        const payload = await response.json() as any;
        const records = payload?.data?.records || [];
        if (records.length === 0) break;
        for (const item of records) {
          const id = String(item.id || '');
          const title = String(item.title || '').trim();
          if (!id || !title || seen.has(id)) continue;
          seen.add(id);
          const content = String(item.content || '');
          articles.push({
            title,
            link: `http://www.shanghaiscfa.com/article.html?id=${id}`,
            content,
            excerpt: String(item.summary || content.replace(/<[^>]*>/g, '')).slice(0, 200),
            pub_date: item.publishTime ? new Date(item.publishTime) : nowToMinute(),
            source_id: source.id,
            source_name: source.name,
            category: classifyArticle(title, content).section,
            priority: source.priority,
            weight: source.weight,
          });
        }
      }
    }
    console.log(`✓ API: ${articles.length} articles from ${source.name}`);
  } catch (error) {
    throw new Error(`API failed: ${describeFetchError(error)}`);
  }
  return articles;
}

/**
 * 国家金融监督管理总局：整站是 Angular 前端渲染，列表页 HTML 里只有 1 个 a 标签，
 * 所以它长期被标成"抓不到"而停用。其实列表数据走内部 JSON 接口：
 *   /cbircweb/DocInfo/SelectDocByItemIdAndChild?itemId=<栏目>&pageNum=<页>
 * 栏目不写在路径上，用 source.url 的 ?itemId= 指定（默认 915 总局要闻）：
 *   915 总局要闻 / 928 规范性文件 / 927 法律法规 / 917 联合发文
 */
async function fetchNfra(source: Source): Promise<Article[]> {
  const articles: Article[] = [];
  const itemId = /itemId=(\d+)/.exec(source.url)?.[1] || '915';
  const seen = new Set<string>();
  try {
    for (let pageNum = 1; pageNum <= MAX_HTML_PAGES_PER_SOURCE && articles.length < MAX_ARTICLES_PER_SOURCE; pageNum++) {
      // 分页参数是 pageIndex（不是 pageNum）：写成 pageNum 时接口不报错，
      // 但每页都返回第一页，去重后永远只有 20 条。
      const url = `https://www.nfra.gov.cn/cbircweb/DocInfo/SelectDocByItemIdAndChild?itemId=${itemId}&pageSize=20&pageIndex=${pageNum}`;
      const response = await fetchWithFailover(url, {
        headers: { Accept: 'application/json' },
        signal: AbortSignal.timeout(SOURCE_PAGE_TIMEOUT_MS),
      });
      const payload = await response.json() as any;
      const rows = payload?.data?.rows || [];
      if (rows.length === 0) break;
      for (const item of rows) {
        const docId = String(item.docId || '');
        const title = String(item.docSubtitle || item.docTitle || '').trim();
        if (!docId || !title || seen.has(docId)) continue;
        seen.add(docId);
        // 接口给的是 "2026-11-13 17:58:09"，不带时区；直接 new Date 会被当成 UTC 或本地，
        // 统一按北京时间拼成 ISO，避免文章日期整体偏移一天。
        const raw = String(item.publishDate || '').trim();
        const pubDate = raw ? new Date(`${raw.replace(' ', 'T')}+08:00`) : nowToMinute();
        articles.push({
          title,
          link: `https://www.nfra.gov.cn/cn/view/pages/ItemDetail.html?docId=${docId}&itemId=${itemId}&generaltype=0`,
          content: '',
          excerpt: String(item.docSummary || '').replace(/<[^>]*>/g, '').slice(0, 200),
          pub_date: Number.isNaN(pubDate.getTime()) ? nowToMinute() : pubDate,
          source_id: source.id,
          source_name: source.name,
          category: classifyArticle(title, '').section,
          priority: source.priority,
          weight: source.weight,
        });
      }
    }
    console.log(`✓ API: ${articles.length} articles from ${source.name}`);
  } catch (error) {
    throw new Error(`API failed: ${describeFetchError(error)}`);
  }
  return articles;
}

// Map of source IDs to custom API fetchers
const API_FETCHERS: Record<string, ApiFetcher> = {
  'dahecube': fetchDahecube,
  '36kr': fetch36kr,
  'ccxi': fetchCcxi,
  'shanghai-scfa': fetchShanghaiScfa,
  'nfra': fetchNfra,
  'nfra-policy': fetchNfra,
  // 2026-12-05：nfra-local 原来指向网站根域，而 nfra.gov.cn 是纯前端渲染，
  // 静态抓取一条也拿不到。改指「政策解读」栏目（itemId=917），并复用同一个接口。
  'nfra-local': fetchNfra,
};

// 列表页「非文章链接」的判定规则在 lib/link-noise 里，便于用真实标题样本做单测。
// 长度阈值也从那里来：抓取和单测必须用同一把尺子，否则改了规则还以为在验证同一件事。
function isNoiseLink(title: string, href: string, sourceUrl?: string): boolean {
  if (!title || title.length < MIN_TITLE_LEN || title.length > MAX_TITLE_LEN) return true;
  if (!href || href === '#') return true;
  if (editorialExclusionReason(title, href)) return true;
  return matchesNoisePattern(title, href, sourceUrl);
}

// 政务网站（如天津市地方金融管理局）用 onclick="isDownLoad(this,'url')" 打开文章页，
// <a> 没有 href——从 onclick 里解析出真实链接
function extractLinkUrl($link: cheerio.Cheerio<any>): string | undefined {
  const href = $link.attr('href');
  if (href && href !== '#' && !/^javascript:/i.test(href)) return href;
  const onclick = $link.attr('onclick');
  if (!onclick) return undefined;
  const m = onclick.match(/['"]([^'"]*\/[^'"]*\.(?:html?|shtml)|https?:\/\/[^'"]+)['"]/i);
  return m ? m[1] : undefined;
}

// 部分站点（如德和衡官网）把日期前缀和"查看详细内容"后缀拼进链接文本，清掉再入库
function cleanLinkTitle(title: string): string {
  return title
    .replace(/^\s*(\d{4}[-/.年]\d{1,2}[-/.月]\d{1,2}[日]?)\s*/, '')
    .replace(/\s*(查看详细内容|查看详情|阅读全文|更多\s*>>*)\s*$/i, '')
    .trim();
}

function genericExtract($: cheerio.CheerioAPI, source: Source, baseUrl: string): Article[] {
  const articles: Article[] = [];
  const seenLinks = new Set<string>();

  // Strategy 1: Try specific selector first
  const selector = SELECTOR_OVERRIDES[source.id] || source.selector;
  if (selector) {
    $(selector).each((_i, el) => {
      const $el = $(el);
      // For some selectors, the link is a child <a> tag
      const $link = $el.is('a') ? $el : $el.find('a').first();
      const href = extractLinkUrl($link);
      const textTitle = $link.text().trim().replace(/\s+/g, ' ');
      const attributeTitle = ($link.attr('title') || '').trim().replace(/\s+/g, ' ');
      const title = cleanLinkTitle(attributeTitle.length > textTitle.length ? attributeTitle : textTitle);

      if (!href || isNoiseLink(title, href, baseUrl)) return;
      const link = resolveUrl(baseUrl, href);
      if (!link || seenLinks.has(link)) return;
      seenLinks.add(link);

      articles.push({
        title,
        link,
        content: '',
        excerpt: '',
        pub_date: extractDate($, el),
        source_id: source.id,
        source_name: source.name,
        category: classifyArticle(title, '').section,
        priority: source.priority,
        weight: source.weight,
      });
    });
  }

  // Strategy 2: Generic fallback - find all article-like links if selector didn't work
  if (articles.length === 0) {
    $('a').each((_i, el) => {
      const $el = $(el);
      const href = extractLinkUrl($el);
      const textTitle = $el.text().trim().replace(/\s+/g, ' ');
      const attributeTitle = ($el.attr('title') || '').trim().replace(/\s+/g, ' ');
      const title = cleanLinkTitle(attributeTitle.length > textTitle.length ? attributeTitle : textTitle);

      if (!href || isNoiseLink(title, href, baseUrl)) return;

      const link = resolveUrl(baseUrl, href);
      if (!link || seenLinks.has(link)) return;

      // Filter: link should look like an article URL (has path depth or date pattern)
      try {
        const urlObj = new URL(link);
        const urlPath = urlObj.pathname;
        // 栏目/频道首页（以 / 结尾且路径无日期，如 /GB/Treasury/CFO/）不是文章，
        // 但会通过下面的 path-depth 判断混进来——先行拦截
        if (urlPath.endsWith('/') && !/\d{4}/.test(urlPath)) return;
        const hasArticlePath = urlPath.split('/').length >= 3 ||
          /\d{4}[-/]?\d{2}[-/]?\d{2}/.test(urlPath) ||
          /article|news|content|detail|info/i.test(urlPath);
        if (!hasArticlePath) return;
      } catch {
        return;
      }

      seenLinks.add(link);
      articles.push({
        title,
        link,
        content: '',
        excerpt: '',
        pub_date: extractDate($, el),
        source_id: source.id,
        source_name: source.name,
        category: classifyArticle(title, '').section,
        priority: source.priority,
        weight: source.weight,
      });
    });
  }

  return articles;
}

async function fetchHtmlContent(source: Source): Promise<Article[]> {
  if (!source.url) return [];

  try {
    const response = await fetchWithFailover(source.url, {
      headers: {
        'User-Agent': 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36',
        'Accept': 'text/html,application/xhtml+xml',
        'Accept-Language': 'zh-CN,zh;q=0.9,en;q=0.8',
      },
      signal: AbortSignal.timeout(SOURCE_PAGE_TIMEOUT_MS),
    });
    const html = await readHtmlResponse(response as unknown as Response);
    const firstPage = genericExtract(cheerio.load(html), source, source.url);
    const all = [...firstPage];

    // 常见中文站点分页参数不统一；尝试 page/pageNo，重复链接会被去重。
    // 失败或不支持分页的站点仍保留首页结果，不影响整批抓取。
    //
    // 2026-12-05 改并发策略：原来 6 个分页 URL 一次性全发，单源峰值 7 条连接，
    // 6 个源并发就是 42 条。政府站多半是老旧的小型 IIS/Nginx，被这么打会直接
    // 不响应——表现出来就是 UND_ERR_CONNECT_TIMEOUT，而同一个 URL 单独 curl
    // 200ms 就回来了（实测 ndrc / legaldaily / financialnews 全部如此）。
    // 现在首页满载时只补一页，且分页最多 2 条并发，单源峰值降到 3 条。
    const pageUrls = firstPage.length >= 20
      ? [1]
      : Array.from({ length: MAX_HTML_PAGES_PER_SOURCE - 1 }, (_, index) => index + 2);
    const pageRequests = pageUrls
      .flatMap(page => {
        const joiner = source.url.includes('?') ? '&' : '?';
        return [
          `${source.url}${joiner}page=${page}`,
          `${source.url}${joiner}pageNo=${page}`,
        ];
      });
    const pageResults = await mapLimit(pageRequests, 2, async (url) => {
      const pageResponse = await fetchWithFailover(url, {
        headers: {
          'User-Agent': 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36',
          'Accept': 'text/html,application/xhtml+xml',
          'Accept-Language': 'zh-CN,zh;q=0.9,en;q=0.8',
        },
        signal: AbortSignal.timeout(SOURCE_PAGE_TIMEOUT_MS),
      });
      const pageHtml = await readHtmlResponse(pageResponse as unknown as Response);
      return genericExtract(cheerio.load(pageHtml), source, url);
    });
    for (const result of pageResults) {
      if (result.status === 'fulfilled') all.push(...result.value);
    }

    const unique = Array.from(new Map(all.map(article => [article.link, article])).values());
    const limited = unique.slice(0, MAX_ARTICLES_PER_SOURCE);
    console.log(`✓ HTML: ${limited.length} articles from ${source.name} (首页+分页)`);
    return limited;
  } catch (error) {
    throw new Error(`HTML failed: ${describeFetchError(error)}`);
  }
}

/**
 * 被自动暂停的源，这一轮该不该放行试探。
 *
 * 只认带 [自动暂停] 标记的：人工停用的源（运营主动关掉的）不该被脚本偷偷拉起来。
 * 退避的基准按当初停掉它的那一层算——内容层的源改版后重试也没用，
 * 每小时去敲一次只是白打扰；连接层的源则值得早点再试。
 */
async function loadProbeCandidates(now: number = Date.now()): Promise<Source[]> {
  const { data, error } = await supabase
    .from('sources')
    .select('*')
    .eq('active', false)
    .like('last_fetch_error', `${AUTO_PAUSE_MARKER}%`);

  if (error) {
    console.warn(`⚠ 读取自动暂停信源失败，本轮不做半开试探：${error.message}`);
    return [];
  }

  return ((data || []) as Source[]).filter((row) => {
    if (!isAutoPaused(false, row.last_fetch_error)) return false;
    const kind = classifyFetchFailure(stripAutoPauseMarker(row.last_fetch_error));
    return isProbeDue(row.consecutive_failures ?? 0, row.last_fetched_at, kind, now);
  });
}

export async function runFetch() {
  console.log('🚀 Starting supply-chain-finance fetch...\n');

  const { data: activeSources, error } = await supabase
    .from('sources')
    .select('*')
    .eq('active', true);

  if (error || !activeSources) {
    console.error('Failed to fetch sources:', error);
    throw error;
  }

  // 半开试探：被自动暂停的源不是永久放弃。
  //
  // 原来的做法是 active=false 之后再不碰它，只能等到有人发现并点「恢复」——
  // 结果是 18 个政府站点因为一次 50 分钟的网络抖动被停了整整一天以上，
  // 而同一时段自愈的源（江苏、新疆、北京）反倒没事。这等于「谁运气差谁被淘汰」。
  //
  // 现在按指数退避放行一次：停下后 1h 试一次，还不行就 2h、4h、8h、24h。
  // 好站最长 1 小时就能自己回来，坏站一天最多被打扰一次，不会来回抖动。
  const probeCandidates = await loadProbeCandidates();
  const sources = [...(activeSources as Source[]), ...probeCandidates];

  console.log(
    `📡 Fetching from ${activeSources.length} active sources` +
      (probeCandidates.length ? ` + ${probeCandidates.length} 半开试探（此前被自动暂停）` : '') +
      ` [出网：${egressVia}]...\n`
  );

  let totalArticles = 0;
  let sourcesWithArticles = 0;
  let failedSources = 0;
  const unhealthySources: Array<{ name: string; failures: number; error: string }> = [];

  // The first update works against the old schema too. Extended telemetry is
  // best-effort until the accompanying migration has been applied.
  async function recordHealth(
    source: Source,
    outcome: 'success' | 'error',
    fetched: number,
    inserted: number,
    message?: string,
    kind?: FetchFailureKind
  ) {
    const now = new Date().toISOString();
    await supabase.from('sources').update({ last_fetched_at: now }).eq('id', source.id);
    if (extendedHealthColumnsAvailable === false) return;

    let payload: Record<string, unknown>;
    if (outcome === 'success') {
      const resumed = !source.active && isAutoPaused(false, source.last_fetch_error);
      payload = {
        last_fetch_status: outcome,
        last_fetch_error: null,
        last_fetch_article_count: fetched,
        last_fetch_new_article_count: inserted,
        consecutive_failures: 0,
        // 半开试探成功 = 这个源回来了，重新纳入采集。
        // 少了这一句，试探就只是白抓一次：内容抓到了，active 还停在 false。
        ...(resumed ? { active: true } : {}),
      };
      if (resumed) console.log(`  ♻  ${source.name} 半开试探成功，已自动恢复采集`);
    } else {
      const failures = (source.consecutive_failures || 0) + 1;
      const resolved: FetchFailureKind = kind || classifyFetchFailure(message);
      const autoPause = shouldAutoPause(failures, resolved);
      payload = {
        last_fetch_status: outcome,
        // 自动暂停时把原因写成前缀，后台「信源健康」据此识别「已暂停」。
        // 不新增列，是为了不必为了这个功能再跑一次内容库迁移。
        last_fetch_error: describeSourceError(failures, message, resolved),
        last_fetch_article_count: fetched,
        last_fetch_new_article_count: inserted,
        consecutive_failures: failures,
        // 达到阈值就停用这个源：坏掉的源反复重试只会把错误内容放大。
        // 阈值按失败层级取（连接层 12 次、内容层 5 次），见 lib/source-health。
        ...(autoPause ? { active: false } : {}),
      };
      if (autoPause) {
        // 带上标记前缀，运维在 Actions 日志里 grep「自动暂停」就能找到所有被停用的源
        const layer = resolved === 'connection' ? '连接层' : '内容层';
        console.warn(
          `  ⏸  ${AUTO_PAUSE_MARKER} ${source.name} 连续失败 ${failures} 次（${layer}，` +
            `1 小时后半开试探；后台「信源健康」也可立即恢复）`
        );
      }
    }

    const { error: healthError } = await supabase.from('sources').update(payload).eq('id', source.id);
    if (healthError && /(column .* does not exist|could not find the .* column)/i.test(healthError.message)) {
      extendedHealthColumnsAvailable = false;
      console.warn('  ⚠ Source-health migration has not been applied; only last_fetched_at is being recorded for this run.');
    } else if (healthError) {
      console.warn(`  ⚠ Health telemetry failed for ${source.name}: ${healthError.message}`);
    } else {
      extendedHealthColumnsAvailable = true;
    }
  }

  // 58+ 个信源串行抓取时，仅网络 I/O 就会超过 runStep 的 10 分钟步骤超时
  //（2026-08-28 实测 10 分钟只跑完 57/58）。信源之间用有界并发池并行：
  // 每个信源内部仍是逐页串行（对单一站点保持礼貌），不同站点同时抓取
  // 只是相当于浏览器开了多个标签页。
  const SOURCE_CONCURRENCY = 6;
  const queue = [...(sources as Source[])];

  async function fetchOnce(source: Source): Promise<Article[]> {
    if (API_FETCHERS[source.id]) return API_FETCHERS[source.id](source);
    if (source.rss) return fetchRSS(source);
    return fetchHtmlContent(source);
  }

  /**
   * 抓一个源，连接层失败自动重试。
   *
   * 这就是 18 个信源被误停的直接成因：原来 fetch failed 一次就算一次失败，
   * 而这类失败大多是 DNS 抖动或连接被重置，隔一两秒重来一次就好了。
   */
  async function fetchWithRetry(source: Source): Promise<Article[]> {
    for (let attempt = 0; ; attempt++) {
      try {
        const articles = await fetchOnce(source);
        // 0 条不等于失败，但也不等于「站上没内容」：被拦的站常常回一个 200 的
        // 跳转壳或验证页，解析出来就是 0 条，而这在健康表里会被记成 success——
        // 后台看着全绿，实际一条新稿都没进来。给它一次重试再下结论。
        if (articles.length === 0 && attempt < 1) {
          await new Promise((resolve) => setTimeout(resolve, 1_000));
          continue;
        }
        return articles;
      } catch (error) {
        const message = describeFetchError(error);
        const retriable =
          classifyFetchFailure(message) === 'connection' && attempt < FETCH_RETRY_TIMES;
        if (!retriable) throw error;
        const wait = FETCH_RETRY_BACKOFF_MS[attempt] ?? 6_000;
        console.warn(
          `  ↻ ${source.name} 连接层失败，${wait}ms 后第 ${attempt + 1} 次重试：${message.slice(0, 90)}`
        );
        await new Promise((resolve) => setTimeout(resolve, wait));
      }
    }
  }

  async function processSource(source: Source) {
    try {
      let articles: Article[] = [];

      articles = await fetchWithRetry(source);
      const fetchedCount = articles.length;

    // 相关性闸门 + 未来日期拦截（治本：过滤不相关与未来日期文章）
    // 并发判断：LLM 兜底调用是同步阻塞的主要耗时来源，逐篇 await 会把一个
    // ~20篇的批次拖到分钟级、累加 40 个信源后撞 runStep() 的 10 分钟内部
    // 超时（2026-07-14 实测过）。同一信源内的文章并发判断，信源之间仍按
    // 原样顺序 + 800ms 间隔跑，不会对外部站点或 LLM API 造成突发流量。
    const relevanceResults = await Promise.all(
      articles.map(async (a) => ({
        article: a,
        rel: await isRelevant(a.title, a.content || a.excerpt || '', {
          sourceId: source.id,
          url: a.link,
        }),
      }))
    );
    const passed: Article[] = [];
    let candidateCount = 0;
    for (const { article: a, rel } of relevanceResults) {
      // Ambiguous recent items must reach the batch LLM pre-filter. The old
      // code discarded them here, so a generic news source could never yield
      // a newly published factoring/SCF article unless its title contained a
      // strong keyword. Explicit site noise and ads remain blocked.
      const keepAsCandidate = !rel.relevant
        && rel.method === 'skipped'
        && !rel.reason
        && isRecentCandidate(a.pub_date)
        && candidateCount < MAX_AMBIGUOUS_CANDIDATES_PER_SOURCE;
      if (!rel.relevant && !keepAsCandidate) {
        console.log(`  ⏩ 跳过不相关: ${a.title.slice(0, 40)}`);
        continue;
      }
      if (keepAsCandidate) {
        candidateCount++;
        console.log(`  🔎 候选待预筛: ${a.title.slice(0, 40)}`);
      }
      const safe = sanitizePubDate(a.pub_date);
      // pub_date 列有 NOT NULL 约束：未来/非法日期统一回退为“实时当前时间（精确到分钟）”
      a.pub_date = safe ? new Date(safe) : nowToMinute();
      passed.push(a);
    }
      articles = passed;
      let insertedCount = 0;

      if (articles.length > 0) {
        const { data: inserted, error: insertError } = await supabase
          .from('articles')
          .upsert(articles, { onConflict: 'link', ignoreDuplicates: true })
          .select('id');

        if (insertError) throw new Error(`Insert failed: ${insertError.message}`);
        insertedCount = inserted?.length || 0;
        totalArticles += insertedCount;
        if (fetchedCount > 0) sourcesWithArticles++;
      }

      console.log(`  ↳ ${source.name}: 抓取 ${fetchedCount}，通过/候选 ${articles.length}（候选 ${candidateCount}），新增 ${insertedCount}`);
      await recordHealth(source, 'success', fetchedCount, insertedCount);
    } catch (err) {
      failedSources++;
      const message = describeFetchError(err);
      const kind = classifyFetchFailure(message);
      const layerLabel = kind === 'connection' ? '连接层' : '内容层';
      console.error(`✗ Source failed for ${source.name} [${layerLabel}]: ${message}`);
      const failures = (source.consecutive_failures || 0) + 1;
      if (failures >= SOURCE_FAILURE_ALERT_THRESHOLD) {
        unhealthySources.push({ name: source.name, failures, error: message.substring(0, 180) });
      }
      if (failures >= SOURCE_FAILURE_HARD_THRESHOLD) {
        console.error(`🚨 Critical source outage: ${source.name} has failed ${failures} consecutive times.`);
      }
      await recordHealth(source, 'error', 0, 0, message, kind);
    }
  }

  const workers = Array.from(
    { length: Math.min(SOURCE_CONCURRENCY, queue.length) },
    () => (async () => {
      while (queue.length > 0) {
        const source = queue.shift()!;
        await processSource(source);
        // Be polite: 800ms delay between sources handled by this worker
        await new Promise(resolve => setTimeout(resolve, 800));
      }
    })()
  );
  await Promise.all(workers);

  console.log(`\n✅ Fetch complete!`);
  console.log(`   Sources with articles: ${sourcesWithArticles}/${sources.length}`);
  console.log(`   Failed sources: ${failedSources}`);
  console.log(`   Total articles: ${totalArticles}`);
  if (unhealthySources.length > 0) {
    console.warn(`⚠ Source health warning: ${unhealthySources.length} source(s) have failed ${SOURCE_FAILURE_ALERT_THRESHOLD}+ consecutive times.`);
    for (const source of unhealthySources) console.warn(`   - ${source.name}: ${source.failures} failures; ${source.error}`);
  }
  if (failedSources >= Math.max(12, Math.ceil(sources.length * 0.5))) {
    throw new Error(`Source outage threshold exceeded: ${failedSources}/${sources.length} active sources failed.`);
  }
  return { sourcesWithArticles, failedSources, totalArticles, totalSources: sources.length, unhealthySources };
}

// Only run when executed directly (tsx), not when imported
const isMain = isScriptInvoked(/fetch-sources/);
if (isMain) {
  keepProcessAlive(runFetch()).catch((error) => {
    console.error(error);
    process.exitCode = 1;
  });
}
