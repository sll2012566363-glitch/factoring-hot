'use client';

import AppShell from '@/components/AppShell';
import { InlineSkeleton } from '@/components/PageSkeleton';
import { PeriodReportView } from '@/components/PeriodReportView';
import { useState, useEffect } from 'react';
import { Clock } from 'lucide-react';

interface WeeklyReport {
  id: string;
  year: number;
  week_number: number;
  report_title: string;
  report_date_range: { start?: string; end?: string };
  executive_summary: string | null;
  key_insights: string[] | null;
  total_articles: number;
  generated_at: string;
  // JSONB sections
  section_frontier_interpretation: any;
  section_industry_model: any;
  section_regulatory_news: any;
  section_dispute_resolution: any;
  section_normative_documents: any;
  trend_analysis: any;
}

export default function WeeklyReportPage() {
  const [reports, setReports] = useState<WeeklyReport[]>([]);
  const [selected, setSelected] = useState<WeeklyReport | null>(null);
  const [loading, setLoading] = useState(true);
  const [detailLoading, setDetailLoading] = useState(false);
  const [notice, setNotice] = useState<string | null>(null);
  const [currentYear, setCurrentYear] = useState(
    new Date().getFullYear()
  );

  useEffect(() => {
    async function loadList() {
      setLoading(true);
      try {
        const params = new URLSearchParams(window.location.search);
        const targetYear = Number(params.get('year'));
        const targetWeek = Number(params.get('week'));
        if (targetYear && targetYear !== currentYear) {
          setCurrentYear(targetYear);
          return;
        }
        const res = await fetch(`/api/weekly?year=${currentYear}&limit=52`);
        if (res.ok) {
          const data = await res.json();
          setReports(data.reports || []);
          if (targetWeek) {
            await loadDetail(currentYear, targetWeek);
          } else if (data.reports?.length > 0 && !selected) {
            setSelected(data.reports[0]);
          }
        }
      } catch { /* ignore */ }
      finally { setLoading(false); }
    }
    loadList();
  }, [currentYear]);

  async function loadDetail(year: number, week: number) {
    setDetailLoading(true);
    try {
      const res = await fetch(`/api/weekly?year=${year}&week=${week}`);
      if (res.ok) {
        const data = await res.json();
        setSelected(data);
        setNotice(null);
      } else if (res.status === 404) {
        // 本周还没到周日 18:00，接口会明确告诉周刊没出刊——不要显示成"空白"
        const info = await res.json().catch(() => ({}));
        setSelected(null);
        setNotice(info?.publish_at
          ? `第 ${week} 周的周报尚未出刊，预计 ${new Date(info.publish_at).toLocaleString('zh-CN', { timeZone: 'Asia/Shanghai', hour12: false })} 发布。`
          : `第 ${week} 周的周报尚未出刊。`);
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
              <h2 className="mt-1 text-base font-semibold text-[var(--ink)]">往期周报</h2>
            </div>
            <select
              className="border border-[var(--line)] bg-[var(--bg-2)] px-2 py-1.5 text-xs text-[var(--ink)]"
              value={currentYear}
              onChange={(e) => {
                setCurrentYear(Number(e.target.value));
                setSelected(null);
              }}
            >
              {[2024, 2025, 2026, 2027].map((y) => <option key={y} value={y}>{y} 年</option>)}
            </select>
          </div>

          {loading ? (
            <InlineSkeleton blocks={1} rows={2} label="正在载入往期…" />
          ) : reports.length === 0 ? (
            <p className="py-5 text-center text-xs text-[var(--muted)]">该年度暂无周报</p>
          ) : (
            <ul className="mt-4 max-h-72 divide-y divide-[var(--line)] overflow-y-auto">
              {reports.map((r) => {
                const isActive = selected?.id === r.id;
                const rangeStr = r.report_date_range ? `${r.report_date_range.start || ''} ~ ${r.report_date_range.end || ''}` : '';
                return (
                  <li key={r.id}>
                    <button
                      onClick={() => loadDetail(r.year, r.week_number)}
                      className={`w-full py-3 text-left transition ${isActive ? 'text-[var(--navy)] font-semibold' : 'text-[var(--ink-2)] hover:text-[var(--navy)]'}`}
                    >
                      <span className="flex items-center justify-between gap-3 text-sm font-medium"><span>第 {r.week_number} 周</span><span className="text-xs font-normal text-[var(--muted)]">{r.total_articles} 篇</span></span>
                      {rangeStr && <span className="mt-1 block text-xs text-[var(--muted)]">{rangeStr}</span>}
                    </button>
                  </li>
                );
              })}
            </ul>
          )}
        </section>
      }
    >
        <header className="page-intro">
          <p className="page-eyebrow">Weekly review</p>
          <h1 className="page-title">供应链金融周度复盘</h1>
          <p className="page-description">每周聚合行业事件，帮助你看到短期噪声之外的趋势。</p>
          <p className="page-note"><Clock size={12} /> 每周日 18:00（北京时间）出刊</p>
        </header>

        <div className="min-w-0">
          {notice ? <p className="mb-4 border border-[var(--line)] bg-[var(--bg-2)] px-4 py-3 text-sm text-[var(--ink-2)]">{notice}</p> : null}
          {detailLoading ? (
            <InlineSkeleton blocks={2} rows={2} label="正在载入周报…" />
          ) : (
            <PeriodReportView type="weekly" report={selected} />
          )}
        </div>
    </AppShell>
  );
}
