'use client';

import AppShell from '@/components/AppShell';
import { InlineSkeleton } from '@/components/PageSkeleton';
import { PeriodReportView } from '@/components/PeriodReportView';
import { useState, useEffect } from 'react';
import { Clock } from 'lucide-react';

const MONTH_NAMES = [
  '', '1月', '2月', '3月', '4月', '5月', '6月',
  '7月', '8月', '9月', '10月', '11月', '12月',
];

interface MonthlyReport {
  id: string;
  year: number;
  month: number;
  report_title: string;
  report_date_range: { start?: string; end?: string };
  executive_summary: string | null;
  total_articles: number;
  generated_at: string;
  section_frontier_interpretation: any;
  section_industry_model: any;
  section_regulatory_news: any;
  section_dispute_resolution: any;
  section_normative_documents: any;
  monthly_overview: any;
  trend_charts: any;
  expert_opinions: any;
  editorial_board: any;
  center_intro: any;
}

export default function MonthlyReportPage() {
  const [reports, setReports] = useState<MonthlyReport[]>([]);
  const [selected, setSelected] = useState<MonthlyReport | null>(null);
  const [loading, setLoading] = useState(true);
  const [detailLoading, setDetailLoading] = useState(false);
  const [notice, setNotice] = useState<string | null>(null);
  const [currentYear, setCurrentYear] = useState(new Date().getFullYear());

  useEffect(() => {
    loadList();
  }, [currentYear]);

  async function loadList() {
    setLoading(true);
    try {
      const params = new URLSearchParams(window.location.search);
      const targetYear = Number(params.get('year'));
      const targetMonth = Number(params.get('month'));
      if (targetYear && targetYear !== currentYear) {
        setCurrentYear(targetYear);
        return;
      }
      const res = await fetch(`/api/monthly?year=${currentYear}&limit=12`);
      if (res.ok) {
        const data = await res.json();
        setReports(data.reports || []);
        if (targetMonth) {
          await loadDetail(currentYear, targetMonth);
        } else if (data.reports?.length > 0 && !selected) {
          setSelected(data.reports[0]);
        }
      }
    } catch { /* ignore */ }
    finally { setLoading(false); }
  }

  async function loadDetail(year: number, month: number) {
    setDetailLoading(true);
    try {
      const res = await fetch(`/api/monthly?year=${year}&month=${month}`);
      if (res.ok) {
        const data = await res.json();
        setSelected(data);
        setNotice(null);
      } else if (res.status === 404) {
        // 当月还没到最后一天 18:00，月报根本不存在——要说清楚，而不是留一片空白
        const info = await res.json().catch(() => ({}));
        setSelected(null);
        setNotice(info?.publish_at
          ? `${MONTH_NAMES[month] || `${month}月`}月报尚未出刊，预计 ${new Date(info.publish_at).toLocaleString('zh-CN', { timeZone: 'Asia/Shanghai', hour12: false })} 发布。`
          : `${MONTH_NAMES[month] || `${month}月`}月报尚未出刊。`);
      }
    } catch { /* ignore */ }
    finally { setDetailLoading(false); }
  }

  return (
    <AppShell
      wide
      railAfter={
        <section className="mt-5 border border-[var(--line)] bg-white p-5">
          <div className="flex items-center justify-between gap-3">
            <div>
              <p className="text-xs font-semibold tracking-[0.14em] text-[var(--navy)]">往期</p>
              <h2 className="mt-1 text-base font-semibold text-[var(--ink)]">往期月报</h2>
            </div>
            <select
              className="border border-[var(--line)] bg-[var(--bg-2)] px-2 py-1.5 text-xs text-[var(--ink)]"
              value={currentYear}
              onChange={(e) => { setCurrentYear(Number(e.target.value)); setSelected(null); }}
            >
              {[2024, 2025, 2026, 2027].map((y) => <option key={y} value={y}>{y} 年</option>)}
            </select>
          </div>
          {loading ? <InlineSkeleton blocks={1} rows={2} label="正在载入往期…" /> : reports.length === 0 ? <p className="py-5 text-center text-xs text-[var(--muted)]">该年度暂无月报</p> : (
            <ul className="mt-4 max-h-72 divide-y divide-[var(--line)] overflow-y-auto">
              {reports.map((r) => {
                const isActive = selected?.id === r.id;
                const rangeStr = r.report_date_range ? `${r.report_date_range.start || ''} ~ ${r.report_date_range.end || ''}` : '';
                return <li key={r.id}><button onClick={() => loadDetail(r.year, r.month)} className={`w-full py-3 text-left transition ${isActive ? 'text-[var(--navy)] font-semibold' : 'text-[var(--ink-2)] hover:text-[var(--navy)]'}`}><span className="flex items-center justify-between gap-3 text-sm font-medium"><span>{MONTH_NAMES[r.month] || `${r.month}月`}</span><span className="text-xs font-normal text-[var(--muted)]">{r.total_articles} 篇</span></span>{rangeStr && <span className="mt-1 block text-xs text-[var(--muted)]">{rangeStr}</span>}</button></li>;
              })}
            </ul>
          )}
        </section>
      }
    >
        <header className="page-intro flex items-end justify-between gap-4">
          <div>
            <p className="page-eyebrow">Monthly insight</p>
            <h1 className="page-title">供应链金融月度观察</h1>
            <p className="page-description">每月汇集高价值文章与趋势信号，形成可回顾的行业观察。</p>
            <p className="page-note"><Clock size={12} /> 每月最后一天 18:00（北京时间）出刊</p>
          </div>
        </header>

        <div className="min-w-0">
            {notice ? <p className="mb-4 border border-[var(--line)] bg-[var(--bg-2)] px-4 py-3 text-sm text-[var(--ink-2)]">{notice}</p> : null}
            {detailLoading ? (
              <InlineSkeleton blocks={2} rows={2} label="正在载入月报…" />
            ) : (
              <PeriodReportView type="monthly" report={selected} />
            )}
        </div>
    </AppShell>
  );
}
