import { createClient } from '@supabase/supabase-js';
import { hasFullContent } from '@/lib/content-quality';
import { MUST_READ_MIN_SCORE, PUBLISH_MIN_SCORE } from '@/lib/content-policy';
import { argsAfterScript, isScriptInvoked } from '@/lib/script-entry';
import { keepProcessAlive } from '@/lib/keep-process-alive';
import { isDue, notDueReason } from '@/lib/report-schedule';

const supabase = createClient(
  process.env.NEXT_PUBLIC_SUPABASE_URL!,
  process.env.SUPABASE_SERVICE_ROLE_KEY!
);

// ── Shared ─────────────────────────────────────────────

const CATEGORIES = ['frontier', 'industry_model', 'regulatory', 'dispute', 'normative'] as const;

const DAILY_LIMITS = {
  mustRead: 3,
  industryUpdates: 15,
  sourceSignals: 8,
};

function articleCard(a: any, reviewTier: 'selected' | 'signal' = 'selected') {
  return {
    id: a.id,
    title: a.title,
    link: a.link,
    source_name: a.source_name,
    score: a.score,
    ai_reason: a.ai_reason,
    excerpt: a.excerpt || (a.content || '').substring(0, 200),
    pub_date: a.pub_date,
    category: a.category,
    review_tier: reviewTier,
  };
}

async function existingReport(table: 'daily_reports' | 'weekly_reports' | 'monthly_reports', filters: Record<string, string | number>) {
  let query = supabase.from(table).select('*').limit(1);
  for (const [key, value] of Object.entries(filters)) query = query.eq(key, value);
  const { data, error } = await query.maybeSingle();
  if (error) throw error;
  return data;
}

function allowRebuildClosedPeriod(existing: any, periodEnd: string): boolean {
  if (!existing || process.env.FORCE_REPORT_REBUILD === 'true') return true;
  const today = getBeijingDate().toISOString().slice(0, 10);
  return periodEnd >= today;
}

function getBeijingDate(): Date {
  const now = new Date();
  return new Date(now.getTime() + 8 * 60 * 60 * 1000);
}

function getISOWeekNumber(date: Date): number {
  const d = new Date(Date.UTC(date.getFullYear(), date.getMonth(), date.getDate()));
  const dayNum = d.getUTCDay() || 7;
  d.setUTCDate(d.getUTCDate() + 4 - dayNum);
  const yearStart = new Date(Date.UTC(d.getUTCFullYear(), 0, 1));
  return Math.ceil((((d.getTime() - yearStart.getTime()) / 86400000) + 1) / 7);
}

function getWeekStartDate(year: number, week: number): Date {
  const jan4 = new Date(year, 0, 4);
  const dayOfWeek = jan4.getDay() || 7;
  const mondayOfWeek1 = new Date(jan4);
  mondayOfWeek1.setDate(jan4.getDate() - dayOfWeek + 1);
  const result = new Date(mondayOfWeek1);
  result.setDate(mondayOfWeek1.getDate() + (week - 1) * 7);
  return result;
}

function monthName(m: number): string {
  const names: Record<number, string> = {
    1: '一', 2: '二', 3: '三', 4: '四', 5: '五', 6: '六',
    7: '七', 8: '八', 9: '九', 10: '十', 11: '十一', 12: '十二',
  };
  return names[m] || String(m);
}

function getTopSources(articles: any[], limit: number) {
  const counts = new Map<string, number>();
  for (const a of articles) {
    const name = a.source_name || '未知来源';
    counts.set(name, (counts.get(name) || 0) + 1);
  }
  return Array.from(counts.entries())
    .map(([name, count]) => ({ name, count }))
    .sort((a, b) => b.count - a.count)
    .slice(0, limit);
}

// ── Daily Report ──────────────────────────────────────

export async function generateDailyReport(dateStr?: string) {
  const bj = getBeijingDate();
  const date = dateStr || bj.toISOString().split('T')[0];

  // 出刊闸门：日报每天 18:00（北京时间）才出刊。18:00 之前一律不生成——
  // 否则当天大半截还没发生，出来的是一份残缺的日报，而且会被前端当成"今天这一期"。
  if (!isDue(date)) {
    console.log(`⏸ ${notDueReason('daily', date)}；跳过。`);
    return null;
  }

  console.log(` Generating daily report for ${date}...`);

  const previousReport = await existingReport('daily_reports', { report_date: date });
  if (!allowRebuildClosedPeriod(previousReport, date)) {
    console.log(`⏭ Daily report ${date} is a closed snapshot; set FORCE_REPORT_REBUILD=true to rebuild.`);
    return previousReport;
  }

  const startOfDay = `${date}T00:00:00+08:00`;
  const endOfDay = `${date}T23:59:59+08:00`;

  const priorDate = new Date(`${date}T00:00:00+08:00`);
  priorDate.setUTCDate(priorDate.getUTCDate() - 7);
  const recentStart = `${priorDate.toISOString().slice(0, 10)}T00:00:00+08:00`;
  const [{ data: selectedRows, error }, { data: pendingRows, error: pendingError }, { data: recentRows, error: recentError }] = await Promise.all([
    supabase.from('articles').select('*').gte('pub_date', startOfDay).lte('pub_date', endOfDay)
      .eq('pre_filtered', true).eq('status', 'selected').eq('is_selected', true).order('score', { ascending: false }),
    supabase.from('articles').select('*').gte('pub_date', startOfDay).lte('pub_date', endOfDay)
      .eq('pre_filtered', true).eq('status', 'pending').order('pub_date', { ascending: false }),
    supabase.from('articles').select('*').gte('pub_date', recentStart).lt('pub_date', startOfDay)
      .eq('pre_filtered', true).eq('status', 'selected').eq('is_selected', true).order('score', { ascending: false }).limit(5),
  ]);

  if (error || pendingError || recentError || !selectedRows || !pendingRows || !recentRows) {
    console.error('Failed to fetch articles:', error || pendingError || recentError);
    throw error || pendingError || recentError || new Error('Failed to fetch daily report articles');
  }

  // 三层日报：全文强相关精选、已终审动态、待终审原文线索。
  const selected = selectedRows.filter((a) => (a.score || 0) >= PUBLISH_MIN_SCORE && hasFullContent(a));
  let mustRead = selected.filter((a) => (a.score || 0) >= MUST_READ_MIN_SCORE).slice(0, DAILY_LIMITS.mustRead);
  let mustReadIds = new Set(mustRead.map((a) => a.id));
  let industryUpdates = selected.filter((a) => !mustReadIds.has(a.id)).slice(0, DAILY_LIMITS.industryUpdates);
  // 近7日高分终审精华：今日内容不足时补足必读/动态，避免日报空窗（体验更好）。
  const recentPool = recentRows.filter((a) => (a.score || 0) >= PUBLISH_MIN_SCORE && hasFullContent(a)).filter((a) => !mustReadIds.has(a.id));
  if (mustRead.length < DAILY_LIMITS.mustRead && recentPool.length) {
    const fill = recentPool.filter((a) => !mustReadIds.has(a.id)).sort((x, y) => (y.score || 0) - (x.score || 0)).slice(0, DAILY_LIMITS.mustRead - mustRead.length);
    for (const a of fill) {
      mustRead = [...mustRead, a];
      mustReadIds = new Set(mustRead.map((x) => x.id));
    }
  }
  const recentForUpdates = recentPool.filter((a) => !mustReadIds.has(a.id));
  if (industryUpdates.length < DAILY_LIMITS.industryUpdates && recentForUpdates.length) {
    industryUpdates = [...industryUpdates, ...recentForUpdates.slice(0, DAILY_LIMITS.industryUpdates - industryUpdates.length)];
  }
  // 线索层仍必须有可读正文；只有摘要/外链的记录不进入报告正文区。
  const reviewSignals = pendingRows.filter((a) => hasFullContent(a)).slice(0, DAILY_LIMITS.sourceSignals);
  const recentHighlights = recentPool;
  const articles = [...mustRead, ...industryUpdates];
  const fallbackHighlights = articles.length === 0 ? recentHighlights.slice(0, 5) : [];
  console.log(`Found ${mustRead.length} must-read, ${industryUpdates.length} industry updates and ${reviewSignals.length} review signals for ${date}`);

  const categories = new Map<string, number>();
  for (const article of articles) categories.set(article.category, (categories.get(article.category) || 0) + 1);
  const categoryNames: Record<string, string> = {
    frontier: '前沿解读', industry_model: '业务与市场', regulatory: '监管政策', dispute: '风险与争议', normative: '规范文件',
  };
  const signals = Array.from(categories.entries()).sort((a, b) => b[1] - a[1]).slice(0, 3)
    .map(([category, count]) => `${categoryNames[category] || '行业动态'} ${count} 篇`);
  const sections = [
    { id: 'must_read', name: '今日必读', maxItems: DAILY_LIMITS.mustRead, tier: 'must_read', articles: mustRead.map((a) => articleCard(a, 'selected')) },
    { id: 'industry_updates', name: '行业动态', maxItems: DAILY_LIMITS.industryUpdates, tier: 'industry_updates', articles: industryUpdates.map((a) => articleCard(a, 'selected')) },
    { id: 'review_signals', name: '待复核线索', maxItems: DAILY_LIMITS.sourceSignals, tier: 'review_signals', articles: reviewSignals.map((a) => articleCard(a, 'signal')) },
    ...(articles.length === 0 && recentHighlights.length > 0 ? [{ id: 'recent_highlights', name: '近 7 日精选', maxItems: 5, tier: 'recent_highlights', articles: recentHighlights.map((a) => articleCard(a, 'selected')) }] : []),
    { id: 'today_signals', name: '今日信号', tier: 'today_signals', signals, articles: [] },
  ];

  const avgScore = articles.length > 0
    ? (articles.reduce((s, a) => s + (a.score || 0), 0) / articles.length).toFixed(1)
    : '0';

  const report = {
    id: `daily-${date}`,
    report_date: date,
    report_title: `${date} 保理日报`,
    sections,
    total_articles: articles.length + reviewSignals.length + fallbackHighlights.length,
    executive_summary: articles.length > 0
      ? `${date}共展示${articles.length + reviewSignals.length}篇可读行业资讯，其中终审精选${articles.length}篇、待复核线索${reviewSignals.length}篇。`
      : `${date}暂无新增终审行业资讯；系统仍在持续抓取、评分与核验。${reviewSignals.length ? `本期保留${reviewSignals.length}篇有正文待复核线索。` : ''}${recentHighlights.length ? `下方保留近7日${recentHighlights.length}篇可读精选。` : ''}`,
    generated_at: new Date().toISOString(),
  };

  const { error: insertError } = await supabase
    .from('daily_reports')
    .upsert(report, { onConflict: 'report_date' });

  if (insertError) {
    console.error('Failed to save daily report:', insertError);
    throw insertError;
  } else {
    console.log(`✅ Daily report generated: ${report.report_title}`);
    console.log(`   Total: ${articles.length} articles, avg score: ${avgScore}`);
  }
  return report;
}

// ── Weekly Report ──────────────────────────────────────

export async function generateWeeklyReport(year: number, week: number) {
  console.log(` Generating weekly report for ${year} week ${week}...`);

  const startDate = getWeekStartDate(year, week);
  const endDate = new Date(startDate);
  endDate.setDate(endDate.getDate() + 7);

  const previousReport = await existingReport('weekly_reports', { year, week_number: week });
  const periodEnd = new Date(endDate.getTime() - 86400000).toISOString().split('T')[0];

  // 出刊闸门：周报只在周日 18:00 出刊。周三、周四调用时统计周期还没结束，
  // 生成出来的是一份半周的周报，所以一律拦下。
  if (!isDue(periodEnd)) {
    console.log(`⏸ ${notDueReason('weekly', periodEnd)}；跳过。`);
    return null;
  }

  if (!allowRebuildClosedPeriod(previousReport, periodEnd)) {
    console.log(`⏭ Weekly report ${year}-W${week} is a closed snapshot; set FORCE_REPORT_REBUILD=true to rebuild.`);
    return previousReport;
  }

  const { data: rows, error } = await supabase
    .from('articles')
    .select('*')
    .gte('pub_date', `${startDate.toISOString().split('T')[0]}T00:00:00+08:00`)
    .lt('pub_date', `${endDate.toISOString().split('T')[0]}T00:00:00+08:00`)
    .eq('pre_filtered', true)
    .eq('status', 'selected')
    .eq('is_selected', true)
    .order('score', { ascending: false });

  if (error || !rows) {
    console.error('Failed to fetch articles:', error);
    throw error || new Error('Failed to fetch weekly report articles');
  }

  const fullRows = rows.filter(hasFullContent);
  const articles = fullRows.filter((a) => a.status === 'selected' && a.is_selected === true && Number(a.score || 0) >= PUBLISH_MIN_SCORE);
  const reviewSignals = fullRows.filter((a) => a.status === 'pending' && a.pre_filtered === true);
  const allReportArticles = [...articles, ...reviewSignals];
  console.log(`Found ${articles.length} selected and ${reviewSignals.length} full-text review signals for this week`);

  const byCategory = (cat: string) => articles.filter(a => a.category === cat);
  const signalsByCategory = (cat: string) => reviewSignals.filter(a => a.category === cat);

  const insights: string[] = [];
  const regulatory = byCategory('regulatory');
  const dispute = byCategory('dispute');
  if (regulatory.length > 0) insights.push(`本周前沿监管新闻${regulatory.length}篇，${regulatory[0].title}值得重点关注。`);
  if (dispute.length > 0) insights.push(`前沿争议解决类资讯${dispute.length}篇，${dispute[0].title}需引起注意。`);
  if (articles[0]) insights.push(`评分最高文章：${articles[0].title}（${articles[0].score}分）`);
  if (articles.length === 0) insights.push('本周暂无已完成评分的新增行业资讯。');

  const report = {
    id: `weekly-${year}-W${week}`,
    year,
    week_number: week,
    report_title: `${year}年第${week}周 保理与供应链金融行业周报`,
    report_date_range: {
      start: startDate.toISOString().split('T')[0],
      end: new Date(endDate.getTime() - 86400000).toISOString().split('T')[0],
    },
    section_frontier_interpretation: {
      title: '前沿解读',
      articles: byCategory('frontier').slice(0, 8).map((a) => articleCard(a, 'selected')),
      subsections: [{ title: '待复核线索', articles: signalsByCategory('frontier').slice(0, 4).map((a) => articleCard(a, 'signal')) }],
    },
    section_industry_model: {
      title: '行业前沿模式',
      articles: byCategory('industry_model').slice(0, 8).map((a) => articleCard(a, 'selected')),
      subsections: [{ title: '待复核线索', articles: signalsByCategory('industry_model').slice(0, 4).map((a) => articleCard(a, 'signal')) }],
    },
    section_regulatory_news: {
      title: '前沿监管新闻',
      articles: regulatory.slice(0, 8).map((a) => articleCard(a, 'selected')),
      subsections: [{ title: '待复核线索', articles: signalsByCategory('regulatory').slice(0, 4).map((a) => articleCard(a, 'signal')) }],
    },
    section_dispute_resolution: {
      title: '前沿争议解决',
      articles: dispute.slice(0, 8).map((a) => articleCard(a, 'selected')),
      subsections: [{ title: '待复核线索', articles: signalsByCategory('dispute').slice(0, 4).map((a) => articleCard(a, 'signal')) }],
    },
    section_normative_documents: {
      title: '前沿规范文件',
      articles: byCategory('normative').slice(0, 8).map((a) => articleCard(a, 'selected')),
      subsections: [{ title: '待复核线索', articles: signalsByCategory('normative').slice(0, 4).map((a) => articleCard(a, 'signal')) }],
    },
    executive_summary: `本周共展示${allReportArticles.length}篇有正文资讯，其中终审精选${articles.length}篇、待复核线索${reviewSignals.length}篇；前沿解读${byCategory('frontier').length}篇，行业前沿模式${byCategory('industry_model').length}篇，前沿监管新闻${regulatory.length}篇，前沿争议解决${dispute.length}篇，前沿规范文件${byCategory('normative').length}篇。`,
    key_insights: insights,
    trend_analysis: {
      category_distribution: {
        frontier: byCategory('frontier').length,
        industry_model: byCategory('industry_model').length,
        regulatory: regulatory.length,
        dispute: dispute.length,
        normative: byCategory('normative').length,
      },
      top_sources: getTopSources(articles, 5),
    },
    total_articles: allReportArticles.length,
    generated_at: new Date().toISOString(),
  };

  const { error: insertError } = await supabase
    .from('weekly_reports')
    .upsert(report, { onConflict: 'year,week_number' });

  if (insertError) {
    console.error('Failed to save weekly report:', insertError);
    throw insertError;
  } else {
    console.log('✅ Weekly report generated successfully!');
  }
  return report;
}

// ── Monthly Report ─────────────────────────────────────

export async function generateMonthlyReport(year: number, month: number) {
  console.log(`📊 Generating monthly report for ${year}-${month}...`);

  const startDate = new Date(year, month - 1, 1);
  const endDate = new Date(year, month, 1);

  const previousReport = await existingReport('monthly_reports', { year, month });
  const periodEnd = new Date(endDate.getTime() - 86400000).toISOString().split('T')[0];

  // 出刊闸门：月报只在当月最后一天 18:00 出刊。
  // 这条以前缺失，导致 2026-12-02 就把"十二月刊"生成出来了——12 月才过两天。
  if (!isDue(periodEnd)) {
    console.log(`⏸ ${notDueReason('monthly', periodEnd)}；跳过。`);
    return null;
  }

  if (!allowRebuildClosedPeriod(previousReport, periodEnd)) {
    console.log(`⏭ Monthly report ${year}-${month} is a closed snapshot; set FORCE_REPORT_REBUILD=true to rebuild.`);
    return previousReport;
  }

  const { data: rows, error } = await supabase
    .from('articles')
    .select('*')
    .gte('pub_date', `${startDate.toISOString().split('T')[0]}T00:00:00+08:00`)
    .lt('pub_date', `${endDate.toISOString().split('T')[0]}T00:00:00+08:00`)
    .eq('pre_filtered', true)
    .eq('status', 'selected')
    .eq('is_selected', true)
    .order('score', { ascending: false });

  if (error || !rows) {
    console.error('Failed to fetch articles:', error);
    throw error || new Error('Failed to fetch monthly report articles');
  }

  const fullRows = rows.filter(hasFullContent);
  const articles = fullRows.filter((a) => a.status === 'selected' && a.is_selected === true && Number(a.score || 0) >= PUBLISH_MIN_SCORE);
  const reviewSignals = fullRows.filter((a) => a.status === 'pending' && a.pre_filtered === true);
  const allReportArticles = [...articles, ...reviewSignals];
  console.log(`Found ${articles.length} selected and ${reviewSignals.length} full-text review signals for ${year}年${month}月`);

  const byCategory = (cat: string) => articles.filter(a => a.category === cat);
  const signalsByCategory = (cat: string) => reviewSignals.filter(a => a.category === cat);

  const regionalKeywords = ['省', '市', '区', '自治区', '天津', '广东', '浙江', '山东', '江苏', '上海', '四川', '陕西', '深圳', '重庆', '北京', '福建', '湖北', '湖南', '河南', '安徽', '河北', '辽宁', '吉林', '黑龙江', '江西', '广西', '云南', '贵州', '甘肃', '海南'];
  const nationalRegulatory = byCategory('regulatory').filter(a =>
    !regionalKeywords.some(kw => (a.title || '').includes(kw))
  );
  const regionalRegulatory = byCategory('regulatory').filter(a =>
    regionalKeywords.some(kw => (a.title || '').includes(kw))
  );

  const avgScore = articles.length > 0
    ? (articles.reduce((s, a) => s + (a.score || 0), 0) / articles.length).toFixed(1)
    : '0';

  const executiveSummary = [
    `${year}年${month}月，保理与供应链金融研究中心共展示${allReportArticles.length}篇有正文行业资讯，其中终审精选${articles.length}篇、待复核线索${reviewSignals.length}篇。`,
    `其中前沿解读${byCategory('frontier').length}篇，行业前沿模式${byCategory('industry_model').length}篇，前沿监管新闻${byCategory('regulatory').length}篇，前沿争议解决${byCategory('dispute').length}篇，前沿规范文件${byCategory('normative').length}篇。`,
    `本月文章平均评分${avgScore}分。`,
  ].join('');

  const report = {
    id: `monthly-${year}-${month}`,
    year,
    month,
    report_title: `供应链和供应链金融前沿${year}年${monthName(month)}月刊`,
    report_date_range: {
      start: startDate.toISOString().split('T')[0],
      end: new Date(endDate.getTime() - 86400000).toISOString().split('T')[0],
    },
    section_frontier_interpretation: {
      title: '前沿解读',
      articles: byCategory('frontier').slice(0, 12).map((a) => articleCard(a, 'selected')),
      subsections: [{ title: '待复核线索', articles: signalsByCategory('frontier').slice(0, 6).map((a) => articleCard(a, 'signal')) }],
    },
    section_industry_model: {
      title: '行业前沿模式',
      articles: byCategory('industry_model').slice(0, 12).map((a) => articleCard(a, 'selected')),
      subsections: [{ title: '待复核线索', articles: signalsByCategory('industry_model').slice(0, 6).map((a) => articleCard(a, 'signal')) }],
    },
    section_regulatory_news: {
      title: '前沿监管新闻',
      subsections: [
        { title: '监管速递', articles: nationalRegulatory.slice(0, 8).map((a) => articleCard(a, 'selected')) },
        { title: '区域监管新闻', articles: regionalRegulatory.slice(0, 8).map((a) => articleCard(a, 'selected')) },
        { title: '待复核线索', articles: signalsByCategory('regulatory').slice(0, 6).map((a) => articleCard(a, 'signal')) },
      ],
    },
    section_dispute_resolution: {
      title: '前沿争议解决',
      articles: byCategory('dispute').slice(0, 12).map((a) => articleCard(a, 'selected')),
      subsections: [{ title: '待复核线索', articles: signalsByCategory('dispute').slice(0, 6).map((a) => articleCard(a, 'signal')) }],
    },
    section_normative_documents: {
      title: '前沿规范文件',
      articles: byCategory('normative').slice(0, 16).map((a) => articleCard(a, 'selected')),
      subsections: [{ title: '待复核线索', articles: signalsByCategory('normative').slice(0, 6).map((a) => articleCard(a, 'signal')) }],
    },
    editorial_board: {
      chief_editor: '田江涛',
      deputy_editors: ['沈龙龙（Leo）'],
      editorial_members: [],
    },
    executive_summary: executiveSummary,
    monthly_overview: {
      total_articles: allReportArticles.length,
      by_category: {
        frontier: byCategory('frontier').length,
        industry_model: byCategory('industry_model').length,
        regulatory: byCategory('regulatory').length,
        dispute: byCategory('dispute').length,
        normative: byCategory('normative').length,
      },
      avg_score: Number(avgScore),
    },
    trend_charts: {
      category_distribution: {
        frontier: byCategory('frontier').length,
        industry_model: byCategory('industry_model').length,
        regulatory: byCategory('regulatory').length,
        dispute: byCategory('dispute').length,
        normative: byCategory('normative').length,
      },
      avg_score: Number(avgScore),
      top_sources: getTopSources(articles, 8),
    },
    total_articles: allReportArticles.length,
    generated_at: new Date().toISOString(),
  };

  const { error: insertError } = await supabase
    .from('monthly_reports')
    .upsert(report, { onConflict: 'year,month' });

  if (insertError) {
    console.error('Failed to save monthly report:', insertError);
    throw insertError;
  } else {
    console.log(`✅ Monthly report generated: ${report.report_title}`);
  }
  return report;
}

// ── CLI ────────────────────────────────────────────────

if (isScriptInvoked(/generate-reports/)) {
  const args = argsAfterScript(/generate-reports/);
  const command = args[0];
  const fail = (error: unknown) => {
    console.error(error);
    process.exitCode = 1;
  };

  if (command === 'daily') {
    const date = args[1] || getBeijingDate().toISOString().split('T')[0];
    keepProcessAlive(generateDailyReport(date)).catch(fail);
  } else if (command === 'weekly') {
    const year = parseInt(args[1]) || getBeijingDate().getFullYear();
    const week = parseInt(args[2]) || getISOWeekNumber(getBeijingDate());
    // 周刊只出周报。早期这里顺带重算当月月报，本意是"让月报不至于空白"，
    // 代价是月报的更新时间变成每个周日，和"月报每月最后一天出刊"的口径冲突。
    // 现在月报由 monthly-report.yml 在月末 18:00 单独出刊（含月末判断），此处不再耦合。
    keepProcessAlive(generateWeeklyReport(year, week)).catch(fail);
  } else if (command === 'monthly') {
    const year = parseInt(args[1]) || getBeijingDate().getFullYear();
    const month = parseInt(args[2]) || (getBeijingDate().getMonth() + 1);
    keepProcessAlive(generateMonthlyReport(year, month)).catch(fail);
  } else if (command === 'all') {
    const bj = getBeijingDate();
    const dateStr = bj.toISOString().split('T')[0];
    const year = bj.getFullYear();
    const month = bj.getMonth() + 1;
    const week = getISOWeekNumber(bj);

    console.log('🚀 Generating all reports...\n');
    keepProcessAlive(generateDailyReport(dateStr)
      .then(() => generateWeeklyReport(year, week))
      .then(() => generateMonthlyReport(year, month))
      .then(() => console.log('\n✅ All reports generated!'))).catch(fail);
  } else {
    console.log('Usage:');
    console.log('  npm run report -- [date]');
    console.log('  npm run report:weekly -- [year] [week]');
    console.log('  npm run report:monthly -- [year] [month]');
  }
}
