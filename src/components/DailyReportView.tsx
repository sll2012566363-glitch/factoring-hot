'use client';

import { Article, DailyReport, ReportSection } from '@/types';
import { cleanDisplayTitle, cleanInlineText } from '@/lib/display-title';
import { toTierScore } from '@/lib/score-tier';

type DailySection = ReportSection & { tier?: string; signals?: string[] };

function ReportSectionView({ section }: { section: DailySection }) {
  const { id, name, articles, maxItems = 5 } = section;

  if (id === 'today_signals') {
    if (!section.signals?.length) return null;
    return (
      <section className="rpt-block rpt-block--note">
        <p className="rpt-h-eyebrow">TODAY&apos;S SIGNALS</p>
        <h3 className="rpt-title" style={{ fontSize: 20, marginTop: 6 }}>今日信号</h3>
        <div className="rpt-signals">
          {section.signals.map((signal) => <span key={signal} className="rpt-signal">{signal}</span>)}
        </div>
      </section>
    );
  }
  if (!articles.length) return null;

  const meta = id === 'must_read'
    ? { eyebrow: "EDITOR'S PICK", note: '终审入选、正文可读、至少具备两类行业价值信号' }
    : id === 'review_signals' || id === 'source_signals'
      ? { eyebrow: 'REVIEW SIGNALS', note: '正文已可读，但尚未完成最终评分；保留供研究人员复核' }
      : id === 'recent_highlights'
        ? { eyebrow: 'LAST 7 DAYS', note: '今日样本不足时保留的近期终审可读内容' }
        : { eyebrow: 'INDUSTRY UPDATES', note: '已完成终审的行业资讯，点击查看原文' };

  return (
    <section className="rpt-block">
      <div className="rpt-h">
        <span className="rpt-h-bar" />
        <div>
          <p className="rpt-h-eyebrow">{meta.eyebrow}</p>
          <h3>{name}</h3>
          <p className="rpt-h-note">{meta.note}</p>
        </div>
        <span className="rpt-count">{articles.length} 篇</span>
      </div>
      <div className="rpt-list">
        {articles.slice(0, maxItems).map((article) => (
          <a key={article.id} href={article.link} target="_blank" rel="noopener noreferrer" className="rpt-list-row">
            <span style={{ minWidth: 0, flex: 1 }}>
              <span className="rpt-list-title" style={{ display: 'block' }}>{cleanDisplayTitle(article.title)}</span>
              <span className="rpt-meta">
                <span>{article.source_name}</span>
                {article.pub_date && <span>{String(article.pub_date).slice(0, 10)}</span>}
                {id !== 'source_signals' && toTierScore(article.score) !== null && (
                  <span className="rpt-meta-score">{toTierScore(article.score)} 分</span>
                )}
              </span>
              {article.excerpt && <span className="rpt-excerpt" style={{ display: 'block' }}>{cleanInlineText(article.excerpt)}</span>}
            </span>
          </a>
        ))}
      </div>
    </section>
  );
}

interface DailyReportViewProps {
  report: DailyReport | null;
  articlesBySection: Record<string, Article[]>;
}

export function DailyReportView({ report, articlesBySection }: DailyReportViewProps) {
  if (!report) {
    return (
      <div className="rpt-empty">
        <p>今日日报尚未生成</p>
        <p>系统完成筛选后会自动生成；不以泛财经内容凑数。</p>
      </div>
    );
  }

  const selectedCount = report.sections
    .filter(section => section.id === 'must_read' || section.id === 'industry_updates')
    .reduce((sum, section) => sum + (articlesBySection[section.id] || section.articles || []).length, 0);
  const reviewCount = (articlesBySection.review_signals || report.sections.find(section => section.id === 'review_signals')?.articles || []).length;
  const reportArticles = report.sections.flatMap(section => section.articles || []);
  const beijingDate = (value: string) => new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Shanghai', year: 'numeric', month: '2-digit', day: '2-digit' }).format(new Date(value));
  const todayCount = reportArticles.filter(article => article.pub_date && beijingDate(article.pub_date) === report.report_date).length;
  const recentCount = Math.max(0, reportArticles.length - todayCount);

  return (
    <article className="rpt">
      <header className="rpt-masthead">
        <p className="rpt-eyebrow">DAILY BRIEFING</p>
        <h2 className="rpt-title">{report.report_title || `${report.report_date} 保理日报`}</h2>
        <div className="rpt-sub">
          <span>本期展示 {report.total_articles} 篇</span>
          <span>今日新增 {todayCount} 篇</span>
          {recentCount ? <span>近期精选 {recentCount} 篇</span> : null}
          <span>终审精选 {selectedCount} 篇</span>
          {reviewCount ? <span>待复核 {reviewCount} 篇</span> : null}
          <span>
            {report.is_stale
              ? `当前展示 ${report.report_date} 的最近一期${report.pending_publish_at ? '（今日日报 18:00 出刊）' : ''}`
              : `生成于 ${new Date(report.generated_at).toLocaleString('zh-CN', { timeZone: 'Asia/Shanghai', hour12: false })}`}
          </span>
        </div>
        {report.executive_summary && (
          <div className="rpt-lead">
            <p className="rpt-lead-label">今日主线</p>
            <p>{cleanInlineText(report.executive_summary)}</p>
          </div>
        )}
      </header>

      {report.sections.map((section) => (
        <ReportSectionView
          key={section.id}
          section={{ ...section, articles: articlesBySection[section.id] || section.articles || [] }}
        />
      ))}
    </article>
  );
}

export default DailyReportView;
