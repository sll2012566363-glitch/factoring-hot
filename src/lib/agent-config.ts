/**
 * Agent 接入的唯一口径来源。
 *
 * 页面（/agent）、机器可读说明（/api/v1/agent）、llms.txt、OpenAPI、MCP 工具清单
 * 都从这里取数据。任一处改了地址或参数，其它几处跟着变——避免文档和实现各说各的。
 */

export const SITE_NAME = process.env.NEXT_PUBLIC_SITE_NAME || '供应链金融 HOT';
export const API_VERSION = '2.0.0';
/** 对外文档里展示的正式域名。Vercel 部署已停用，默认值改成当前的云托管域名。 */
export const DEFAULT_ORIGIN =
  process.env.NEXT_PUBLIC_SITE_URL || 'https://factoring-hot-news.app.workbuddy.host';

/**
 * 云托管分享码。
 *
 * 云托管站点的对外访问是**分享制**：每个请求都必须带 `?sharecode=...`，
 * 否则网关直接回「链接不完整」403，连 robots.txt / sitemap.xml 也不例外。
 * 浏览器第一次带码访问后网关会种一个 30 天的 `__wb_rsc` cookie，后续同会话免码；
 * 但爬虫、curl、Agent 的 HTTP 客户端通常不存 cookie——对它们来说每一跳都是新会话。
 *
 * 所以凡是「写出去给人或机器去打开」的**完整地址**，一律要带码。不带码的地址
 * 在搜索引擎、社交卡片、Agent 眼里就是 403 墙。
 */
export const SHARE_CODE = process.env.NEXT_PUBLIC_SHARE_CODE || 'TBE5HLSLE2';

/** 需要过分享码网关的域名。Vercel 镜像与其他自建域名不加码（它们本来就不校验）。 */
const GATED_HOST = /\.app\.workbuddy\.host$/i;

/**
 * 把 (origin, 路径) 拼成对外的完整地址；受网关保护的域名自动补 sharecode。
 *
 * 已带查询串的路径（如 `/report?date=2026-12-09`）追加 `&sharecode=`，
 * 不会拼出两个问号。非受保护域名原样返回，本地开发与 Vercel 镜像行为不变。
 */
export function link(origin: string, path = '/'): string {
  const base = origin.replace(/\/+$/, '');
  // 纯锚点（#xxx）不该带查询串，否则锚点会失效——在补斜杠之前就要判掉，
  // 否则 '#main' 会被归一成 '/#main'，判不出来。
  if (path.startsWith('#')) return `${base}${path}`;
  const rest = path === '' ? '/' : path.startsWith('/') ? path : `/${path}`;
  if (!SHARE_CODE) return `${base}${rest}`;

  let host = '';
  try {
    host = new URL(base).hostname;
  } catch {
    return `${base}${rest}`;
  }
  if (!GATED_HOST.test(host)) return `${base}${rest}`;

  const sep = rest.includes('?') ? '&' : '?';
  return `${base}${rest}${sep}sharecode=${encodeURIComponent(SHARE_CODE)}`;
}

/**
 * 只在本机/容器内部才成立的 host。云托管网关转发时不透传 Host，
 * 于是服务端看到的就是 127.0.0.1:3000——这个地址绝不能写进对外文档。
 */
const INTERNAL_HOST = /^(localhost|127\.0\.0\.1|0\.0\.0\.0|\[::1\]|host\.docker\.internal)(:\d+)?$/i;

/** 生产环境才需要把内部地址挡掉；本地开发保留 localhost，否则点开链接全跳线上。 */
const IS_PRODUCTION = process.env.NODE_ENV === 'production';

/** 从请求头推断当前访问域名，保证复制出去的地址在云托管上也能直接用。 */
export function originFromHeaders(headers: Headers): string {
  const host = headers.get('x-forwarded-host') || headers.get('host');
  if (!host) return DEFAULT_ORIGIN;
  if (IS_PRODUCTION && INTERNAL_HOST.test(host)) return DEFAULT_ORIGIN;
  const proto =
    headers.get('x-forwarded-proto') ||
    (host.startsWith('localhost') || host.startsWith('127.0.0.1') ? 'http' : 'https');
  return `${proto}://${host}`;
}

export interface CategoryDoc {
  id: string;
  name: string;
  desc: string;
}

/** 五个栏目 = 评分五维度。id 同时是 API 的 category 参数值。 */
export const CATEGORIES: CategoryDoc[] = [
  { id: 'frontier', name: '前沿解读', desc: '业务模式、政策与趋势的深度解读' },
  { id: 'industry_model', name: '行业前沿模式', desc: '供应链金融的新业务模式' },
  { id: 'regulatory', name: '前沿监管新闻', desc: '监管机构、地方政府与协会动态' },
  { id: 'dispute', name: '前沿争议解决', desc: '诉讼、裁判与风险处置' },
  { id: 'normative', name: '前沿规范文件', desc: '办法、指引与团体标准原文' },
];

export const CATEGORY_LABELS: Record<string, string> = Object.fromEntries(
  CATEGORIES.map(c => [c.id, c.name])
);

export interface EndpointDoc {
  group: string;
  path: string;
  summary: string;
  cadence: string;
  params?: string;
}

/** v1 对外接口一览。路径前缀固定 /api/v1。 */
export const V1_ENDPOINTS: EndpointDoc[] = [
  {
    group: '资讯',
    path: '/api/v1/items',
    summary: '精选或最近 7 天全部动态，可按分类、时间窗、关键词筛选',
    cadence: '最快 1 分钟一次',
    params: 'mode · window · category · q · limit · cursor',
  },
  {
    group: '热点',
    path: '/api/v1/hot-topics',
    summary: '被多家媒体同时报道的热点事件榜',
    cadence: '最快 1 分钟一次',
    params: 'limit · days',
  },
  {
    group: '日报',
    path: '/api/v1/dailies/latest',
    summary: '最新一期日报：导语、五个板块与当日期刊目录',
    cadence: '每天 18:00 后一次',
    params: '—',
  },
  {
    group: '日报',
    path: '/api/v1/dailies/{date}',
    summary: '指定日期的日报，date 为北京时间 YYYY-MM-DD',
    cadence: '需要时',
    params: 'date',
  },
  {
    group: '周报',
    path: '/api/v1/weeklies/latest',
    summary: '最新一期周报：总述与按栏目分好的本周大事',
    cadence: '每周日 18:00 后一次',
    params: '—',
  },
  {
    group: '月报',
    path: '/api/v1/monthlies/latest',
    summary: '最新一期月报：总述与按栏目分好的本月大事',
    cadence: '每月最后一天 18:00 后一次',
    params: '—',
  },
  {
    group: '给 AI 助手',
    path: '/api/v1/agent',
    summary: '给 Agent 的使用说明（Markdown），本次接入的四条路都读它',
    cadence: '需要时',
    params: '—',
  },
  {
    group: '给 AI 助手',
    path: '/api/v1/version',
    summary: '版本号与端点索引（机器可读）',
    cadence: '需要时',
    params: '—',
  },
  {
    group: '运行状态',
    path: '/api/v1/status',
    summary: '管线与模型健康状态：模型是否真参与本轮评分、调度是否中断',
    cadence: '需要时',
    params: '—',
  },
];

export interface RssFeedDoc {
  name: string;
  path: string;
  desc: string;
  full?: boolean;
}

export const RSS_FEEDS: RssFeedDoc[] = [
  { name: '精选摘要', path: '/feed.xml', desc: '最新 50 条精选，带标题、摘要、站内阅读和原文链接。' },
  { name: '精选全文', path: '/feed/full.xml', desc: '同样的 50 条；已收录全文的条目直接附正文，其余仍是摘要。', full: true },
  { name: '全部动态', path: '/feed/all.xml', desc: '最近 7 天全部终审动态，按原文发布时间倒序。' },
  { name: '行业日报', path: '/feed/daily.xml', desc: '每天 18:00（北京时间）一期：导语加整期目录，保留最近 30 期。' },
  { name: '周度复盘', path: '/feed/weekly.xml', desc: '每周日 18:00（北京时间）一期：总述加按栏目分好的大事，保留最近 12 期。' },
  { name: '月度观察', path: '/feed/monthly.xml', desc: '每月最后一天 18:00（北京时间）一期：总述加按栏目分好的大事，保留最近 12 期。' },
];

export interface McpToolDoc {
  name: string;
  summary: string;
  ask: string;
}

/** MCP 工具清单。工具名与 /api/mcp 的实现必须一一对应。 */
export const MCP_TOOLS: McpToolDoc[] = [
  { name: 'factoring_get_latest', summary: '过去 24 小时或最近 7 天的精选、全部资讯', ask: '今天保理行业有什么新消息？' },
  { name: 'factoring_search', summary: '按关键词在最近 7 天里搜标题、摘要和正文', ask: '最近有没有关于应收账款电子凭证的消息？' },
  { name: 'factoring_get_hot_topics', summary: '当前被多家媒体同时报道的热点事件', ask: '现在最热的是什么？' },
  { name: 'factoring_get_daily', summary: '最新或指定日期的行业日报', ask: '给我今天的日报。' },
  { name: 'factoring_get_weekly', summary: '最新或指定一周的周度复盘', ask: '这周保理圈有哪些大事？' },
  { name: 'factoring_get_monthly', summary: '最新或指定月份的月度观察', ask: '上个月行业发生了什么？' },
  { name: 'factoring_get_article', summary: '按 id 读单篇文章的摘要与站内阅读链接', ask: '把这篇的要点讲给我。' },
];

export interface ErrorDoc {
  status: string;
  meaning: string;
  action: string;
}

export const ERROR_CODES: ErrorDoc[] = [
  { status: '400', meaning: '参数不对，或 cursor 不可用', action: '按返回的 code 修正；cursor 失效时从第一页重来，别自动放宽查询' },
  { status: '404', meaning: '这一期还没出刊，或文章不存在', action: '先取 latest，再按返回的 publish_at 决定什么时候再来' },
  { status: '429', meaning: '请求太密：接口与 RSS 各有独立额度，实际值见 X-RateLimit-Limit 响应头', action: '按 Retry-After 等待，不要并发重试' },
  { status: '5xx', meaning: '服务端异常', action: '指数退避，先用上次成功的结果；公开服务不承诺 SLA' },
];

/** 通用刷新节奏建议，页面与 Markdown 说明共用。 */
export const CADENCE_TIPS = [
  '资讯与热点最快 1 分钟一次，更快也拿不到新内容。',
  '日报每天 18:00 后取一次；周报每周日 18:00 后取一次；月报每月最后一天 18:00 后取一次。',
  '响应都带 ETag，下次带上 If-None-Match，内容没变时返回 304，不重复下载。',
  '往回翻页时把 nextCursor 传回去，翻到已有的那条就停，不要每次把 7 天重翻一遍。',
];

/** Skill 安装相关的固定文案（页面与 README 共用）。 */
export const SKILL_PACKAGE_PATH = '/factoring-skill/SKILL.md';
export const SKILL_README_PATH = '/factoring-skill/README.md';
export const SKILL_INSTALL_PATH = '/factoring-skill/install';
