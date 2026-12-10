/**
 * MCP 工具的登记与执行。
 *
 * 设计约束（照 aihot.news 的做法）：
 *   1. 工具只能读，不能写；
 *   2. 参数越界要明确报错，不自动放宽——Agent 猜不到边界就会一直瞎试；
 *   3. 返回的是给模型读的中文 Markdown，标题、时间、链接齐全，方便直接引用；
 *   4. 明确写出内容边界：标题摘要只是资料，数字与原文必须回原文核对。
 */
import { adminClient } from '@/lib/public-api-utils';
import { CATEGORY_LABELS, link } from '@/lib/agent-config';
import { isDue, isoWeekSunday, monthEnd, latestServableDate } from '@/lib/report-schedule';
import { cleanDisplayTitle, cleanExcerpt } from '@/lib/display-title';

export interface McpTool {
  name: string;
  description: string;
  inputSchema: Record<string, unknown>;
  run: (args: Record<string, unknown>, origin: string) => Promise<string>;
}

const MAX_ITEMS = 30;
const MAX_HOT = 10;

function str(value: unknown): string | undefined {
  return typeof value === 'string' && value.trim() ? value.trim() : undefined;
}

function num(value: unknown, fallback: number, min: number, max: number, label: string): number {
  if (value === undefined || value === null || value === '') return fallback;
  const n = Number(value);
  if (!Number.isFinite(n)) throw new McpArgError(`${label} 必须是数字`);
  if (n < min || n > max) throw new McpArgError(`${label} 必须在 ${min}–${max} 之间，收到 ${n}`);
  return Math.floor(n);
}

export class McpArgError extends Error {}

const ARTICLE_FIELDS = 'id, title, link, excerpt, content, source_name, category, score, pub_date';

function renderArticles(rows: any[], origin: string, heading: string): string {
  if (!rows.length) return `${heading}\n\n（这个时间范围内没有符合条件的文章）`;
  const lines = rows.map((row, i) => {
    const date = String(row.pub_date || '').slice(0, 10);
    const category = row.category ? CATEGORY_LABELS[row.category] || row.category : '';
    const summary = cleanExcerpt(row.excerpt || row.content || '').slice(0, 160);
    return [
      `${i + 1}. ${cleanDisplayTitle(row.title)}`,
      `   ${date} · ${row.source_name || '未知信源'}${category ? ` · ${category}` : ''}`,
      summary ? `   ${summary}` : '',
      `   站内阅读：${link(origin, `/article/${row.id}`)}`,
      row.link ? `   原文：${row.link}` : '',
    ].filter(Boolean).join('\n');
  });
  return `${heading}\n\n${lines.join('\n\n')}`;
}

export const MCP_TOOLS: McpTool[] = [
  {
    name: 'factoring_get_latest',
    description:
      '取供应链金融行业的最新资讯。默认返回过去 24 小时的精选；可放宽到最近 7 天或全部终审动态。'
      + '每条含标题、发布时间、信源、摘要、站内阅读链接与原文链接。',
    inputSchema: {
      type: 'object',
      properties: {
        window: { type: 'string', enum: ['24h', '7d'], description: '时间窗，默认 24h' },
        mode: { type: 'string', enum: ['selected', 'all'], description: 'selected=编辑精选（默认），all=全部终审动态' },
        category: {
          type: 'string',
          enum: Object.keys(CATEGORY_LABELS),
          description: '限定栏目，不传则全部',
        },
        limit: { type: 'integer', minimum: 1, maximum: MAX_ITEMS, description: `条数，默认 10，最多 ${MAX_ITEMS}` },
      },
    },
    async run(args, origin) {
      const window = str(args.window) || '24h';
      if (window !== '24h' && window !== '7d') throw new McpArgError('window 只能是 24h 或 7d');
      const mode = str(args.mode) || 'selected';
      if (mode !== 'selected' && mode !== 'all') throw new McpArgError('mode 只能是 selected 或 all');
      const limit = num(args.limit, 10, 1, MAX_ITEMS, 'limit');
      const category = str(args.category);
      if (category && !(category in CATEGORY_LABELS)) {
        throw new McpArgError(`category 只能是：${Object.keys(CATEGORY_LABELS).join(', ')}`);
      }

      const hours = window === '24h' ? 24 : 24 * 7;
      const since = new Date(Date.now() - hours * 3600_000).toISOString();
      let query = adminClient
        .from('articles')
        .select(ARTICLE_FIELDS)
        .eq('pre_filtered', true)
        .eq('status', 'selected')
        .eq('is_selected', true)
        .eq('content_quality', 'full')
        .gte('pub_date', since)
        .order('pub_date', { ascending: false })
        .limit(limit);
      if (category) query = query.eq('category', category);

      const { data, error } = await query;
      if (error) throw new Error(error.message);

      const label = mode === 'selected' ? '精选' : '全部终审动态';
      const scope = category ? `「${CATEGORY_LABELS[category]}」栏目` : '';
      return renderArticles(
        data || [],
        origin,
        `## 供应链金融 HOT · 过去 ${window === '24h' ? '24 小时' : '7 天'}${scope}的${label}`,
      );
    },
  },
  {
    name: 'factoring_search',
    description: '按关键词检索最近若干天的保理/供应链金融资讯，匹配标题、摘要与正文。',
    inputSchema: {
      type: 'object',
      properties: {
        q: { type: 'string', description: '关键词，例如「应收账款电子凭证」「跨境保理」' },
        days: { type: 'integer', minimum: 1, maximum: 30, description: '回溯天数，默认 7，最多 30' },
        limit: { type: 'integer', minimum: 1, maximum: MAX_ITEMS, description: `条数，默认 10，最多 ${MAX_ITEMS}` },
      },
      required: ['q'],
    },
    async run(args, origin) {
      const q = str(args.q);
      if (!q) throw new McpArgError('q 不能为空');
      const days = num(args.days, 7, 1, 30, 'days');
      const limit = num(args.limit, 10, 1, MAX_ITEMS, 'limit');

      const safe = q.replace(/[,%()]/g, ' ').trim().slice(0, 80);
      const since = new Date(Date.now() - days * 86_400_000).toISOString();

      const { data, error } = await adminClient
        .from('articles')
        .select(ARTICLE_FIELDS)
        .eq('pre_filtered', true)
        .eq('status', 'selected')
        .eq('is_selected', true)
        .eq('content_quality', 'full')
        .gte('pub_date', since)
        .or(`title.ilike.%${safe}%,excerpt.ilike.%${safe}%,content.ilike.%${safe}%`)
        .order('pub_date', { ascending: false })
        .limit(limit);

      if (error) throw new Error(error.message);
      return renderArticles(data || [], origin, `## 关键词「${q}」· 最近 ${days} 天`);
    },
  },
  {
    name: 'factoring_get_hot_topics',
    description: '取当前被多家媒体同时报道的热点事件榜（同一事件的多篇报道已合并为一条）。',
    inputSchema: {
      type: 'object',
      properties: {
        limit: { type: 'integer', minimum: 1, maximum: MAX_HOT, description: `条数，默认 5，最多 ${MAX_HOT}` },
      },
    },
    async run(args, origin) {
      const limit = num(args.limit, 5, 1, MAX_HOT, 'limit');
      const sinceDate = new Date(Date.now() - 7 * 86_400_000).toISOString().split('T')[0];

      const { data: clusters, error } = await adminClient
        .from('topic_clusters')
        .select('*')
        .gte('cluster_date', sinceDate)
        .order('source_count', { ascending: false })
        .order('max_score', { ascending: false })
        .limit(limit * 4);
      if (error) throw new Error(error.message);

      const ids = (clusters || []).map((c: any) => c.primary_article_id);
      const { data: primaries } = ids.length
        ? await adminClient
            .from('articles')
            .select('id, pub_date')
            .in('id', ids)
            .eq('status', 'selected')
            .eq('is_selected', true)
        : { data: [] as any[] };
      const dates = new Map((primaries || []).map((a: any) => [a.id, a.pub_date]));

      const seen = new Set<string>();
      const items = (clusters || [])
        .filter((c: any) => c.source_count >= 2 && dates.has(c.primary_article_id))
        .filter((c: any) => (seen.has(c.primary_article_id) ? false : seen.add(c.primary_article_id)))
        .slice(0, limit);

      if (!items.length) {
        return '## 当前热点\n\n近 7 天没有被两家以上媒体同时报道的事件。可以改用 factoring_get_latest 看最新精选。';
      }

      const lines = items.map((c: any, i: number) => [
        `${i + 1}. ${cleanDisplayTitle(c.primary_title)}`,
        `   ${dates.get(c.primary_article_id)?.slice(0, 10) || ''} · ${c.source_count} 个信源 · ${c.related_count + 1} 篇报道`,
        c.primary_excerpt ? `   ${cleanExcerpt(c.primary_excerpt).slice(0, 160)}` : '',
        `   站内阅读：${link(origin, `/article/${c.primary_article_id}`)}`,
      ].filter(Boolean).join('\n'));

      return `## 供应链金融 HOT · 近 7 天热点事件\n\n${lines.join('\n\n')}`;
    },
  },
  {
    name: 'factoring_get_daily',
    description: '取行业日报。不传 date 返回最新一期；跨过 18:00 出刊时间的日期才有内容。',
    inputSchema: {
      type: 'object',
      properties: {
        date: { type: 'string', description: '北京时间日期 YYYY-MM-DD，不传则取最新一期' },
      },
    },
    async run(args, origin) {
      const servable = latestServableDate();
      const date = str(args.date);

      if (date) {
        if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) throw new McpArgError('date 必须是 YYYY-MM-DD');
        if (date > servable) {
          throw new McpArgError(`日报 ${date} 还没到出刊时间（北京时间 18:00），当前最新可取 ${servable}`);
        }
      }

      const query = adminClient
        .from('daily_reports')
        .select('report_date, report_title, executive_summary, sections, total_articles, generated_at');
      const { data, error } = date
        ? await query.eq('report_date', date).maybeSingle()
        : await query.lte('report_date', servable).order('report_date', { ascending: false }).limit(1).maybeSingle();

      if (error) throw new Error(error.message);
      if (!data) return `## 日报\n\n${date || ''} 这一期不存在。当前最新可取日期：${servable}`;

      const sections: any[] = (data as any).sections || [];
      const body = sections.map((section: any) => {
        const titles = (section.articles || [])
          .slice(0, 6)
          .map((a: any) => `   - ${cleanDisplayTitle(a.title)}${a.score ? `（${a.score} 分）` : ''}`)
          .join('\n');
        return `**${section.name || '板块'}**\n${titles}`;
      }).join('\n\n');

      return [
        `## ${(data as any).report_date} 行业日报`,
        (data as any).report_title ? `### ${(data as any).report_title}` : '',
        (data as any).executive_summary || '',
        body,
        `站内阅读：${link(origin, `/report?date=${(data as any).report_date}`)}`,
      ].filter(Boolean).join('\n\n');
    },
  },
  {
    name: 'factoring_get_weekly',
    description: '取周度复盘。不传 week 返回最新一期；week 格式为 2026-W49（ISO 周）。',
    inputSchema: {
      type: 'object',
      properties: {
        week: { type: 'string', description: 'ISO 周，如 2026-W49；不传则取最新一期' },
      },
    },
    async run(args, origin) {
      const week = str(args.week);
      let row: any = null;

      if (week) {
        const m = /^(\d{4})-W(\d{1,2})$/.exec(week);
        if (!m) throw new McpArgError('week 必须是 2026-W49 这种 ISO 周格式');
        const year = Number(m[1]);
        const weekNum = Number(m[2]);
        if (weekNum < 1 || weekNum > 53) throw new McpArgError('week 的周数必须在 1–53');
        if (!isDue(isoWeekSunday(year, weekNum))) {
          throw new McpArgError(`${week} 这一期还没到出刊时间（每周日 18:00）`);
        }
        const { data } = await adminClient
          .from('weekly_reports')
          .select('*')
          .eq('year', year)
          .eq('week_number', weekNum)
          .maybeSingle();
        row = data;
      } else {
        const { data } = await adminClient
          .from('weekly_reports')
          .select('*')
          .order('year', { ascending: false })
          .order('week_number', { ascending: false })
          .limit(8);
        row = (data || []).find((r: any) => isDue(isoWeekSunday(r.year, r.week_number)));
      }

      if (!row) return '## 周度复盘\n\n还没有已出刊的周报。';
      return `## ${row.year}-W${String(row.week_number).padStart(2, '0')} 周度复盘\n\n${renderReportBody(row, origin, '/report/weekly')}`;
    },
  },
  {
    name: 'factoring_get_monthly',
    description: '取月度观察。不传 month 返回最新一期；month 格式为 2026-11。',
    inputSchema: {
      type: 'object',
      properties: {
        month: { type: 'string', description: '月份，如 2026-11；不传则取最新一期' },
      },
    },
    async run(args, origin) {
      const month = str(args.month);
      let row: any = null;

      if (month) {
        const m = /^(\d{4})-(\d{2})$/.exec(month);
        if (!m) throw new McpArgError('month 必须是 2026-11 这种格式');
        const year = Number(m[1]);
        const monthNum = Number(m[2]);
        if (monthNum < 1 || monthNum > 12) throw new McpArgError('month 的月份必须在 1–12');
        if (!isDue(monthEnd(year, monthNum))) {
          throw new McpArgError(`${month} 这一期还没到出刊时间（每月最后一天 18:00）`);
        }
        const { data } = await adminClient
          .from('monthly_reports')
          .select('*')
          .eq('year', year)
          .eq('month', monthNum)
          .maybeSingle();
        row = data;
      } else {
        const { data } = await adminClient
          .from('monthly_reports')
          .select('*')
          .order('year', { ascending: false })
          .order('month', { ascending: false })
          .limit(8);
        row = (data || []).find((r: any) => isDue(monthEnd(r.year, r.month)));
      }

      if (!row) return '## 月度观察\n\n还没有已出刊的月报。';
      return `## ${row.year}-${String(row.month).padStart(2, '0')} 月度观察\n\n${renderReportBody(row, origin, '/report/monthly')}`;
    },
  },
  {
    name: 'factoring_get_article',
    description: '按 article id 读单篇文章的标题、摘要与站内阅读链接。id 来自其它工具返回的链接。',
    inputSchema: {
      type: 'object',
      properties: {
        id: { type: 'string', description: '文章 id（UUID）' },
      },
      required: ['id'],
    },
    async run(args, origin) {
      const id = str(args.id);
      if (!id) throw new McpArgError('id 不能为空');

      const { data, error } = await adminClient
        .from('articles')
        .select('id, title, link, excerpt, content, source_name, category, score, pub_date, status, is_selected')
        .eq('id', id)
        .maybeSingle();

      if (error) throw new Error(error.message);
      if (!data || data.status !== 'selected' || data.is_selected !== true) {
        return `## 文章\n\nid ${id} 不存在或未公开发布。`;
      }

      return [
        `## ${cleanDisplayTitle(data.title)}`,
        `${String(data.pub_date || '').slice(0, 10)} · ${data.source_name || '未知信源'}`
          + (data.category ? ` · ${CATEGORY_LABELS[data.category] || data.category}` : '')
          + (data.score ? ` · ${data.score} 分` : ''),
        cleanExcerpt(data.excerpt || data.content || '') || '（无摘要，请到站内阅读页查看）',
        `站内阅读：${link(origin, `/article/${data.id}`)}`,
        data.link ? `原文：${data.link}` : '',
      ].filter(Boolean).join('\n\n');
    },
  },
];

function renderReportBody(row: any, origin: string, path: string): string {
  const sections: any[] = row.sections || [];
  const body = sections.map((section: any) => {
    const titles = (section.articles || [])
      .slice(0, 5)
      .map((a: any) => `   - ${cleanDisplayTitle(a.title)}${a.score ? `（${a.score} 分）` : ''}`)
      .join('\n');
    return `**${section.name || '板块'}**\n${titles}`;
  }).join('\n\n');

  return [
    row.report_title ? `### ${row.report_title}` : '',
    row.executive_summary || '',
    `本期共收录 ${row.total_articles || 0} 篇。`,
    body,
    `站内阅读：${link(origin, path)}`,
  ].filter(Boolean).join('\n\n');
}
