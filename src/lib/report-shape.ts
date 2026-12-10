/**
 * 报告类数据的对外形状。
 *
 * v1 与旧 /api/public 用的是同一份底层数据，但 v1 统一包一层
 * { schemaVersion, report }，字段名保持 camelCase，Agent 读起来更稳。
 *
 * 注意：日报把板块存在 `sections` 这一列里，周报/月报则是五列
 * `section_frontier_interpretation` 这类扁平结构（内容形如 {articles, subsections}）。
 * 两者在这里统一成 `sections: [{ id, name, articles }]`，调用方不用关心差异。
 */

import { link } from '@/lib/agent-config';

const PERIOD_SECTIONS: Array<{ key: string; name: string }> = [
  { key: 'section_frontier_interpretation', name: '前沿解读' },
  { key: 'section_industry_model', name: '业务与市场' },
  { key: 'section_regulatory_news', name: '监管政策' },
  { key: 'section_dispute_resolution', name: '风险与争议' },
  { key: 'section_normative_documents', name: '规范文件' },
];

/** 把周报/月报的五列板块压成统一数组，只保留有条目的板块。 */
export function periodSections(report: any) {
  return PERIOD_SECTIONS.flatMap(({ key, name }) => {
    const content = report?.[key];
    if (!content) return [];
    const articles = [
      ...(Array.isArray(content.articles) ? content.articles : []),
      ...(Array.isArray(content.subsections)
        ? content.subsections.flatMap((sub: any) => sub?.articles || [])
        : []),
    ];
    if (!articles.length) return [];
    return [{ id: key.replace('section_', ''), name, articles }];
  });
}

export function shapeDaily(report: any, siteUrl: string) {
  return {
    id: report.id,
    date: report.report_date,
    title: report.report_title,
    lead: {
      title: report.report_title,
      summary: report.executive_summary || '',
    },
    sections: report.sections || [],
    totalArticles: report.total_articles,
    executiveSummary: report.executive_summary || '',
    topSources: report.top_sources || [],
    categoryDistribution: report.category_distribution || {},
    generatedAt: report.generated_at,
    permalink: link(siteUrl, '/report'),
    siteUrl,
  };
}

export function shapeWeekly(report: any, siteUrl: string) {
  return {
    id: report.id,
    year: report.year,
    week: report.week_number,
    isoWeek: `${report.year}-W${String(report.week_number).padStart(2, '0')}`,
    startDate: report.report_date_range?.start || null,
    endDate: report.report_date_range?.end || null,
    title: report.report_title,
    lead: {
      title: report.report_title,
      summary: report.executive_summary || '',
    },
    sections: periodSections(report),
    totalArticles: report.total_articles,
    keyInsights: report.key_insights || [],
    trendAnalysis: report.trend_analysis || null,
    generatedAt: report.generated_at,
    permalink: link(siteUrl, '/report/weekly'),
    siteUrl,
  };
}

export function shapeMonthly(report: any, siteUrl: string) {
  return {
    id: report.id,
    year: report.year,
    month: report.month,
    monthKey: `${report.year}-${String(report.month).padStart(2, '0')}`,
    title: report.report_title,
    lead: {
      title: report.report_title,
      summary: report.executive_summary || '',
    },
    sections: periodSections(report),
    totalArticles: report.total_articles,
    monthlyOverview: report.monthly_overview || null,
    expertOpinions: report.expert_opinions || [],
    generatedAt: report.generated_at,
    permalink: link(siteUrl, '/report/monthly'),
    siteUrl,
  };
}
