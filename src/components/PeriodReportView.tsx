'use client';

import { cleanDisplayTitle, cleanExcerpt, cleanInlineText } from '@/lib/display-title';
import { toTierScore } from '@/lib/score-tier';
import { visibleArticles, visibleSubsections } from '@/lib/report-visibility';

/** 五个板块的序号与色标：色标只用于竖条，不再用填充色块，保持报纸感。 */
const SECTION_META: Record<string, { label: string; short: string; index: string }> = {
  section_frontier_interpretation: { label: '前沿解读', short: '前沿', index: '01' },
  section_industry_model: { label: '业务与市场', short: '市场', index: '02' },
  section_regulatory_news: { label: '监管政策', short: '监管', index: '03' },
  section_dispute_resolution: { label: '风险与争议', short: '风险', index: '04' },
  section_normative_documents: { label: '规范文件', short: '规范', index: '05' },
};

interface PeriodReportViewProps {
  type: 'weekly' | 'monthly';
  report: any;
}

function dateRange(report: any) {
  const range = report.report_date_range;
  return range ? `${range.start || ''} — ${range.end || ''}` : '';
}

function sectionArticles(content: any): any[] {
  return visibleArticles([
    ...(content?.articles || []),
    ...visibleSubsections(content?.subsections).flatMap((section: any) => section.articles || []),
  ]);
}

function getSections(report: any) {
  return Object.entries(SECTION_META).flatMap(([key, meta]) => {
    const content = report[key];
    const articles = sectionArticles(content);
    return content && articles.length ? [{ key, meta, content, articles }] : [];
  });
}

function insightLines(report: any, type: 'weekly' | 'monthly') {
  if (type === 'weekly' && Array.isArray(report.key_insights) && report.key_insights.length) return report.key_insights.slice(0, 4).map((item: string) => cleanInlineText(item));
  const text = String(report.executive_summary || '').split(/\n|。/).map((item) => cleanInlineText(item)).filter(Boolean);
  return text.slice(0, 3);
}

export function PeriodReportView({ type, report }: PeriodReportViewProps) {
  if (!report) return <EmptyState type={type} />;

  const sections = getSections(report);
  const insights = insightLines(report, type);
  const isWeekly = type === 'weekly';
  const generated = report.generated_at ? new Date(report.generated_at).toLocaleDateString('zh-CN') : '';
  const primaryTheme = cleanInlineText(insights[0] || report.executive_summary) || '本期行业情报正在整理。';
  const totalArticles = sections.reduce((total, item) => total + item.articles.length, 0);

  return (
    <article className="rpt">
      <header className="rpt-masthead">
        <p className="rpt-eyebrow">
          {isWeekly
            ? `VOL.${report.year}-W${String(report.week_number || '').padStart(2, '0')} · WEEKLY`
            : `VOL.${report.year}-${String(report.month || '').padStart(2, '0')} · MONTHLY`}
        </p>
        <h2 className="rpt-title">
          {report.report_title || (isWeekly ? `${report.year} 年第 ${report.week_number} 周行业观察` : `${report.year} 年 ${report.month} 月行业复盘`)}
        </h2>
        <div className="rpt-sub">
          <span>{isWeekly ? '周度复盘' : '月度观察'}</span>
          {dateRange(report) && <span>{dateRange(report)}</span>}
          {generated && <span>生成于 {generated}</span>}
        </div>
        <div className="rpt-lead">
          <p className="rpt-lead-label">{isWeekly ? '本周主线' : '本月核心判断'}</p>
          <p>{primaryTheme}</p>
        </div>
        <div className="rpt-metrics">
          <Metric value={report.total_articles || 0} label="条精选" />
          <Metric value={sections.length} label="个主题" />
          <Metric
            value={isWeekly
              ? `${Math.max(1, Math.ceil((report.total_articles || 0) / 8))} min`
              : (toTierScore(report.monthly_overview?.avg_score) ?? '—')}
            label={isWeekly ? '建议阅读' : '平均关注度'}
          />
          <Metric value={totalArticles} label="篇依据文章" />
        </div>
      </header>

      {insights.length > 0 && (
        <section className="rpt-block">
          <div className="rpt-h">
            <span className="rpt-h-bar" />
            <div>
              <p className="rpt-h-eyebrow">EDITOR&apos;S TAKE</p>
              <h3>{isWeekly ? '本周看点' : '本月趋势判断'}</h3>
            </div>
            <span className="rpt-count">从信息中提炼判断</span>
          </div>
          <div className="rpt-insights">
            {insights.map((insight: string, index: number) => (
              <div key={index} className="rpt-insight">
                <span className="rpt-insight-no">{String(index + 1).padStart(2, '0')}</span>
                <p>{insight}</p>
              </div>
            ))}
          </div>
        </section>
      )}

      <section className="rpt-block">
        <div className="rpt-h">
          <span className="rpt-h-bar" />
          <div>
            <p className="rpt-h-eyebrow">REPORT MAP</p>
            <h3>本期主题</h3>
          </div>
          <span className="rpt-count">{totalArticles} 篇依据文章</span>
        </div>
        <nav className="rpt-map" aria-label="报告主题目录">
          {sections.map(({ key, meta, articles }: any) => (
            <a key={key} href={`#${key}`}>
              <span className="rpt-map-left">
                <span className="rpt-map-no">{meta.index}</span>
                <span className="rpt-map-label">{meta.label}</span>
              </span>
              <span className="rpt-map-count">{articles.length} 篇</span>
            </a>
          ))}
        </nav>
      </section>

      {!isWeekly && report.monthly_overview && <MonthlySignals overview={report.monthly_overview} />}

      {sections.map(({ key, meta, content, articles }: any) => (
        <SectionBlock key={key} id={key} meta={meta} content={content} articles={articles} />
      ))}

      <section className="rpt-block rpt-block--note">
        <p className="rpt-h-eyebrow">NEXT WATCH</p>
        <h3 className="rpt-title" style={{ fontSize: 20, marginTop: 6 }}>{isWeekly ? '下周关注' : '下月观察'}</h3>
        <div className="rpt-prose" style={{ marginTop: 10 }}>
          {report.trend_analysis
            ? <JsonSection data={report.trend_analysis} />
            : <p style={{ margin: 0 }}>持续关注监管政策落地、基础交易真实性、应收账款确权及融资租赁资产风险变化。</p>}
        </div>
      </section>
    </article>
  );
}

function Metric({ value, label }: { value: string | number; label: string }) {
  return (
    <div>
      <div className="rpt-metric-value">{value}</div>
      <div className="rpt-metric-label">{label}</div>
    </div>
  );
}

function MonthlySignals({ overview }: { overview: any }) {
  const stats: Array<[string, any]> = [
    ['前沿解读', overview.by_category?.frontier || 0],
    ['业务与市场', overview.by_category?.industry_model || 0],
    ['监管政策', overview.by_category?.regulatory || 0],
    ['风险与争议', overview.by_category?.dispute || 0],
    ['规范文件', overview.by_category?.normative || 0],
  ];
  const maximum = Math.max(...stats.map(([, value]) => Number(value)), 1);
  return (
    <section className="rpt-block">
      <div className="rpt-h">
        <span className="rpt-h-bar" />
        <div>
          <p className="rpt-h-eyebrow">MONTHLY SIGNALS</p>
          <h3>本月信息分布</h3>
        </div>
      </div>
      <div className="rpt-bars">
        {stats.map(([label, value]) => (
          <div key={label} className="rpt-bar-row">
            <span>{label}</span>
            <span className="rpt-bar-track">
              <span className="rpt-bar-fill" style={{ display: 'block', width: `${Math.max(4, (Number(value) / maximum) * 100)}%` }} />
            </span>
            <span className="rpt-bar-value">{value}</span>
          </div>
        ))}
      </div>
    </section>
  );
}

function SectionBlock({ id, meta, content, articles }: { id: string; meta: any; content: any; articles: any[] }) {
  const feature = articles[0];
  const remaining = articles.slice(1);
  const subsections: any[] = visibleSubsections(content.subsections);
  const subIds = new Set(subsections.flatMap((sub: any) => (sub.articles || []).map((article: any) => article.id)));
  const rest = remaining.filter((article: any) => !subIds.has(article.id));
  const summary = cleanInlineText(cleanExcerpt(content.summary || content.intro || feature?.excerpt))
    || `本期共收录 ${articles.length} 篇${meta.label}相关资讯，以下为重点内容。`;

  return (
    <section id={id} className="rpt-block" style={{ scrollMarginTop: 20 }}>
      <div className="rpt-h">
        <span className="rpt-h-bar" />
        <div>
          <p className="rpt-h-eyebrow">{meta.index} · {meta.short}</p>
          <h3>{meta.label}</h3>
        </div>
        <span className="rpt-count">{articles.length} 篇</span>
      </div>
      <p className="rpt-h-note">{summary}</p>

      {feature && (
        <a href={feature.link} target="_blank" rel="noopener noreferrer" className="rpt-feature">
          <p className="rpt-feature-label">重点文章</p>
          <h4>{cleanDisplayTitle(feature.title)}</h4>
          <ArticleMeta article={feature} />
        </a>
      )}

      {subsections.map((sub: any, index: number) => (
        <div key={index}>
          <p className="rpt-sub-h">{sub.title}</p>
          <ArticleList articles={(sub.articles || []).filter((article: any) => article.id !== feature?.id)} />
        </div>
      ))}

      {rest.length > 0 && <ArticleList articles={rest} />}
    </section>
  );
}

function ArticleList({ articles }: { articles: any[] }) {
  if (!articles.length) return null;
  return (
    <div className="rpt-list">
      {articles.map((article, index) => (
        <a key={article.id || index} href={article.link} target="_blank" rel="noopener noreferrer" className="rpt-list-row">
          <span className="rpt-list-no">{String(index + 1).padStart(2, '0')}</span>
          <span style={{ minWidth: 0, flex: 1 }}>
            <span className="rpt-list-title" style={{ display: 'block' }}>{cleanDisplayTitle(article.title)}</span>
            <ArticleMeta article={article} />
          </span>
        </a>
      ))}
    </div>
  );
}

function ArticleMeta({ article }: { article: any }) {
  return (
    <span className="rpt-meta">
      {article.source_name && <span>{article.source_name}</span>}
      {article.pub_date && <span>{String(article.pub_date).slice(0, 10)}</span>}
      {toTierScore(article.score) !== null && <span className="rpt-meta-score">{toTierScore(article.score)} 分关注度</span>}
    </span>
  );
}

function JsonSection({ data }: { data: any }) {
  if (Array.isArray(data)) {
    return <ul>{data.slice(0, 4).map((item, index) => <li key={index}>{typeof item === 'string' ? item : '持续跟踪相关行业信号'}</li>)}</ul>;
  }
  if (typeof data === 'object' && data !== null) {
    const categoryLabels: Record<string, string> = {
      frontier: '前沿解读', industry_model: '业务与市场', regulatory: '监管政策',
      dispute: '风险与争议', normative: '规范文件',
    };
    const sources = Array.isArray(data.top_sources) ? data.top_sources : [];
    const distribution = data.category_distribution && typeof data.category_distribution === 'object' ? data.category_distribution : null;
    return (
      <div style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
        {sources.length > 0 && (
          <p style={{ margin: 0 }}>
            <strong>重点信源：</strong>
            {sources.slice(0, 5).map((source: any) => `${source.name || '未知来源'}${source.count ? `（${source.count}篇）` : ''}`).join('、')}
          </p>
        )}
        {distribution && (
          <p style={{ margin: 0 }}>
            <strong>本期重点：</strong>
            {Object.entries(distribution).filter(([, value]) => Number(value) > 0).map(([key, value]) => `${categoryLabels[key] || key}${value}篇`).join('、') || '持续关注保理与供应链金融实质关联资讯'}
          </p>
        )}
      </div>
    );
  }
  return null;
}

function EmptyState({ type }: { type: 'weekly' | 'monthly' }) {
  return (
    <div className="rpt-empty">
      <p>暂无{type === 'weekly' ? '周度复盘' : '月度观察'}数据</p>
      <p>报告生成后将在此呈现本期主线和行业信号。</p>
    </div>
  );
}

export default PeriodReportView;
