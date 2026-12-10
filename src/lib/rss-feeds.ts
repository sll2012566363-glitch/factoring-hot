import { NextRequest } from 'next/server';
import {
  adminClient,
  buildRssFeed,
  rssResponse,
  siteOrigin,
  articlePermalink,
  itemDescriptionHtml,
  checkRateLimit,
  type RssItem,
} from '@/lib/public-api-utils';
import { CATEGORY_LABELS, link } from '@/lib/agent-config';
import { isDue, isoWeekSunday, monthEnd, latestServableDate } from '@/lib/report-schedule';
import { periodSections } from '@/lib/report-shape';
import { hasFullContent } from '@/lib/content-quality';
import { cleanDisplayTitle, cleanExcerpt } from '@/lib/display-title';

const SITE_NAME = process.env.NEXT_PUBLIC_SITE_NAME || '供应链金融 HOT';

const WEEKLY_FIELDS =
  'year, week_number, report_title, report_date_range, executive_summary, key_insights, total_articles, generated_at, '
  + 'section_frontier_interpretation, section_industry_model, section_regulatory_news, section_dispute_resolution, section_normative_documents';

const MONTHLY_FIELDS =
  'year, month, report_title, report_date_range, executive_summary, monthly_overview, total_articles, generated_at, '
  + 'section_frontier_interpretation, section_industry_model, section_regulatory_news, section_dispute_resolution, section_normative_documents';

const ARTICLE_FIELDS =
  'id, title, link, excerpt, content, content_html, source_name, category, score, pub_date';

interface ArticleRow {
  id: string;
  title: string;
  link: string | null;
  excerpt: string | null;
  content: string | null;
  content_html: string | null;
  source_name: string | null;
  category: string | null;
  score: number | null;
  pub_date: string;
}

function toItem(origin: string, row: ArticleRow, withFullText: boolean): RssItem {
  const summary = cleanExcerpt(row.excerpt || row.content || '');
  const hasContent = hasFullContent(row);
  return {
    title: cleanDisplayTitle(row.title),
    link: articlePermalink(origin, row.id),
    descriptionHtml: itemDescriptionHtml(summary, row.link),
    contentHtml: withFullText && hasContent ? (row.content_html || `<p>${summary}</p>`) : undefined,
    pubDate: row.pub_date,
    guid: row.id,
    category: row.category ? CATEGORY_LABELS[row.category] || row.category : undefined,
  };
}

/** 精选 feed：最新 50 条。withFullText=true 时附全文（content:encoded）。 */
export async function buildArticlesFeed(request: NextRequest, opts: {
  mode: 'selected' | 'all';
  withFullText?: boolean;
  days: number;
  max: number;
  title: string;
  description: string;
  path: string;
  category?: string;
}): Promise<Response> {
  // 限流放在查库之前：超限的请求连一次 Supabase 查询都不该发出去。
  const limited = await checkRateLimit(request, { scope: 'feed' });
  if (limited) return limited;
  const origin = siteOrigin(request);
  const since = new Date(Date.now() - opts.days * 86_400_000).toISOString();

  let query = adminClient
    .from('articles')
    .select(ARTICLE_FIELDS)
    .eq('pre_filtered', true)
    .eq('status', 'selected')
    .eq('is_selected', true)
    .gte('pub_date', since)
    .order('pub_date', { ascending: false })
    .limit(opts.max);

  if (opts.mode === 'selected') query = query.eq('content_quality', 'full');
  if (opts.category) query = query.eq('category', opts.category);

  const { data, error } = await query;
  if (error) return new Response('Feed generation failed', { status: 500 });

  const rows = (data as unknown as ArticleRow[]) || [];
  const items = rows.filter(row => hasFullContent(row)).map(row => toItem(origin, row, !!opts.withFullText));

  const xml = buildRssFeed({
    title: `${SITE_NAME} - ${opts.title}`,
    link: link(origin, opts.path.startsWith('/feed/all') ? '/all' : '/'),
    selfLink: link(origin, opts.path),
    description: opts.description,
    items,
  });

  return rssResponse(request, xml);
}

/** 日报 feed：保留最近 30 期，每期一个条目。 */
export async function buildDailyFeed(request: NextRequest): Promise<Response> {
  // 限流放在查库之前：超限的请求连一次 Supabase 查询都不该发出去。
  const limited = await checkRateLimit(request, { scope: 'feed' });
  if (limited) return limited;
  const origin = siteOrigin(request);
  const servable = latestServableDate();

  const { data, error } = await adminClient
    .from('daily_reports')
    .select('report_date, report_title, executive_summary, sections, total_articles, generated_at')
    .lte('report_date', servable)
    .order('report_date', { ascending: false })
    .limit(30);

  if (error) return new Response('Feed generation failed', { status: 500 });

  const items: RssItem[] = (data || []).map((report: any) => ({
    title: `${report.report_date} 日报${report.report_title ? `：${report.report_title}` : ''}`,
    link: link(origin, `/report?date=${report.report_date}`),
    descriptionHtml: dailyDescriptionHtml(report),
    pubDate: report.generated_at || `${report.report_date}T18:00:00+08:00`,
    guid: `daily-${report.report_date}`,
    category: '日报',
  }));

  const xml = buildRssFeed({
    title: `${SITE_NAME} - 行业日报`,
    link: link(origin, '/report'),
    selfLink: link(origin, '/feed/daily.xml'),
    description: '供应链金融行业日报，每天 18:00（北京时间）一期',
    items,
  });

  return rssResponse(request, xml);
}

function dailyDescriptionHtml(report: any): string {
  const parts: string[] = [];
  if (report.executive_summary) parts.push(`<p>${escapeHtml(report.executive_summary)}</p>`);
  const sections: any[] = report.sections || [];
  if (sections.length) {
    const list = sections
      .map((section: any) => {
        const titles = (section.articles || []).slice(0, 3).map((a: any) => escapeHtml(a.title)).join('、');
        return `<li>${escapeHtml(section.name || '板块')}${titles ? `：${titles}` : ''}</li>`;
      })
      .join('');
    parts.push(`<ol>${list}</ol>`);
  }
  if (report.total_articles) parts.push(`<p>本期共收录 ${report.total_articles} 篇。</p>`);
  return parts.join('');
}

/** 周报 feed：保留最近 12 期。 */
export async function buildWeeklyFeed(request: NextRequest): Promise<Response> {
  // 限流放在查库之前：超限的请求连一次 Supabase 查询都不该发出去。
  const limited = await checkRateLimit(request, { scope: 'feed' });
  if (limited) return limited;
  const origin = siteOrigin(request);
  const { data, error } = await adminClient
    .from('weekly_reports')
    .select(WEEKLY_FIELDS)
    .order('year', { ascending: false })
    .order('week_number', { ascending: false })
    .limit(24);

  if (error) return new Response('Feed generation failed', { status: 500 });

  const items: RssItem[] = (data || [])
    .filter((r: any) => isDue(isoWeekSunday(r.year, r.week_number)))
    .slice(0, 12)
    .map((report: any) => {
      const isoWeek = `${report.year}-W${String(report.week_number).padStart(2, '0')}`;
      return {
        title: `${isoWeek} 周度复盘${report.report_title ? `：${report.report_title}` : ''}`,
        link: link(origin, `/report/weekly?year=${report.year}&week=${report.week_number}`),
        descriptionHtml: reportDescriptionHtml(report),
        pubDate: report.generated_at || `${isoWeekSunday(report.year, report.week_number)}T18:00:00+08:00`,
        guid: `weekly-${isoWeek}`,
        category: '周报',
      };
    });

  const xml = buildRssFeed({
    title: `${SITE_NAME} - 周度复盘`,
    link: link(origin, '/report/weekly'),
    selfLink: link(origin, '/feed/weekly.xml'),
    description: '供应链金融行业周报，每周日 18:00（北京时间）一期',
    items,
  });

  return rssResponse(request, xml);
}

/** 月报 feed：保留最近 12 期。 */
export async function buildMonthlyFeed(request: NextRequest): Promise<Response> {
  // 限流放在查库之前：超限的请求连一次 Supabase 查询都不该发出去。
  const limited = await checkRateLimit(request, { scope: 'feed' });
  if (limited) return limited;
  const origin = siteOrigin(request);
  const { data, error } = await adminClient
    .from('monthly_reports')
    .select(MONTHLY_FIELDS)
    .order('year', { ascending: false })
    .order('month', { ascending: false })
    .limit(24);

  if (error) return new Response('Feed generation failed', { status: 500 });

  const items: RssItem[] = (data || [])
    .filter((r: any) => isDue(monthEnd(r.year, r.month)))
    .slice(0, 12)
    .map((report: any) => {
      const key = `${report.year}-${String(report.month).padStart(2, '0')}`;
      return {
        title: `${key} 月度观察${report.report_title ? `：${report.report_title}` : ''}`,
        link: link(origin, `/report/monthly?year=${report.year}&month=${report.month}`),
        descriptionHtml: reportDescriptionHtml(report),
        pubDate: report.generated_at || `${monthEnd(report.year, report.month)}T18:00:00+08:00`,
        guid: `monthly-${key}`,
        category: '月报',
      };
    });

  const xml = buildRssFeed({
    title: `${SITE_NAME} - 月度观察`,
    link: link(origin, '/report/monthly'),
    selfLink: link(origin, '/feed/monthly.xml'),
    description: '供应链金融行业月报，每月最后一天 18:00（北京时间）一期',
    items,
  });

  return rssResponse(request, xml);
}

function reportDescriptionHtml(report: any): string {
  const parts: string[] = [];
  if (report.executive_summary) parts.push(`<p>${escapeHtml(report.executive_summary)}</p>`);
  const sections = periodSections(report);
  if (sections.length) {
    const list = sections
      .map(section => {
        const titles = (section.articles || []).slice(0, 3).map((a: any) => escapeHtml(a.title)).join('、');
        return `<li>${escapeHtml(section.name || '板块')}${titles ? `：${titles}` : ''}</li>`;
      })
      .join('');
    parts.push(`<ol>${list}</ol>`);
  }
  return parts.join('');
}

function escapeHtml(str: string): string {
  return str.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
}
