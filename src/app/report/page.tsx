'use client';

import AppShell from '@/components/AppShell';
import { InlineSkeleton } from '@/components/PageSkeleton';
import { DailyReportView } from '@/components/DailyReportView';
import { useState, useEffect, useCallback } from 'react';
import { Clock } from 'lucide-react';
import { useRouter } from 'next/navigation';
import type { DailyReport, Article } from '@/types';

interface DailyListItem {
  id: string;
  report_date: string;
  report_title: string;
  total_articles: number;
}

export default function DailyReportPage() {
  const router = useRouter();
  const [report, setReport] = useState<DailyReport | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [date, setDate] = useState<string | null>(null);
  const [list, setList] = useState<DailyListItem[]>([]);

  const loadReport = useCallback(async (targetDate: string) => {
    setLoading(true);
    setError(null);
    try {
      const res = await fetch(`/api/report?date=${targetDate}`);
      if (res.ok) {
        setReport(await res.json());
      } else {
        setReport(null);
        setError('加载日报失败');
      }
    } catch {
      setReport(null);
      setError('加载日报失败');
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    const requested = new URLSearchParams(window.location.search).get('date');
    const beijingToday = new Date(Date.now() + 8 * 60 * 60 * 1000).toISOString().split('T')[0];
    const today = requested || beijingToday;
    setDate(today);
    loadReport(today);
    // 往期清单：报告归档并入日报页后，这里就是历史期次入口。
    fetch('/api/report?list=1')
      .then((r) => (r.ok ? r.json() : null))
      .then((d) => setList(d?.reports || []))
      .catch(() => {});
  }, [loadReport]);

  function pick(dateStr: string) {
    setDate(dateStr);
    loadReport(dateStr);
    router.replace(`/report?date=${dateStr}`, { scroll: false });
  }

  // Build articlesBySection from report.sections
  const articlesBySection: Record<string, Article[]> = {};
  if (report?.sections) {
    for (const section of report.sections) {
      articlesBySection[section.id] = section.articles || [];
    }
  }

  return (
    <AppShell
      railAfter={
        <section className="mt-5 border border-[var(--line)] bg-white p-5">
          <div className="flex items-center justify-between gap-3">
            <div>
              <p className="text-xs font-semibold tracking-[0.14em] text-[var(--navy)]">往期</p>
              <h2 className="mt-1 text-base font-semibold text-[var(--ink)]">往期日报</h2>
            </div>
          </div>
          {list.length === 0 ? (
            <p className="py-5 text-center text-xs text-[var(--muted)]">暂无往期日报</p>
          ) : (
            <ul className="mt-4 max-h-72 divide-y divide-[var(--line)] overflow-y-auto">
              {list.map((r) => {
                const isActive = date === r.report_date;
                return (
                  <li key={r.id}>
                    <button
                      onClick={() => pick(r.report_date)}
                      className={`w-full py-3 text-left transition ${isActive ? 'text-[var(--navy)] font-semibold' : 'text-[var(--ink-2)] hover:text-[var(--navy)]'}`}
                    >
                      <span className="flex items-center justify-between gap-3 text-sm font-medium">
                        <span>{r.report_date}</span>
                        <span className="text-xs font-normal text-[var(--muted)]">{r.total_articles} 篇</span>
                      </span>
                      {r.report_title && <span className="mt-1 block text-xs text-[var(--muted)]">{r.report_title}</span>}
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
        <p className="page-eyebrow">Daily Briefing</p>
        <h1 className="page-title">供应链金融日报</h1>
        <p className="page-description">以当日行业信号为线索，汇总监管、市场、交易与风险变化。</p>
        <p className="page-note"><Clock size={12} /> 每天 18:00（北京时间）出刊</p>
      </header>

      {loading ? (
        <InlineSkeleton blocks={2} rows={2} label="正在载入日报…" />
      ) : error ? (
        <div className="text-center py-12 text-red-500">{error}</div>
      ) : (
        <DailyReportView report={report} articlesBySection={articlesBySection} />
      )}
    </AppShell>
  );
}
