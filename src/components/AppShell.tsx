import Link from 'next/link';
import { ArrowUpRight, BellRing, Rss, Sparkles } from 'lucide-react';
import Header from '@/components/Header';

interface AppShellProps {
  children: React.ReactNode;
  rail?: React.ReactNode;
  railAfter?: React.ReactNode;
  wide?: boolean;
}

function DefaultRail() {
  return (
    <>
      <section className="rail-card rail-subscribe">
        <span className="rail-kicker"><BellRing size={13} /> 每日更新</span>
        <h2>把行业变化，<br />留在同一个入口。</h2>
        <p>监管、市场、交易与风险信号，每小时持续整理。</p>
        <Link href="/agent" className="rail-link">订阅 RSS / 接入 Agent <ArrowUpRight size={14} /></Link>
      </section>
      <section className="rail-card">
        <span className="rail-kicker"><Sparkles size={13} /> 阅读原则</span>
        <ul className="rail-list">
          <li>多信源优先，而非单篇热度</li>
          <li>AI 只做筛选与索引，不替代原文</li>
          <li>聚焦保理与供应链金融实质关联</li>
        </ul>
        <Link href="/about" className="rail-link">了解我们如何筛选 <ArrowUpRight size={14} /></Link>
      </section>
      <section className="rail-rss">
        <Rss size={15} /> 可通过 RSS、API 或 Agent 接入
      </section>
    </>
  );
}

function SiteFoot() {
  return (
    <footer className="site-foot">
      <div className="wrap">
        <div className="foot-inner">
          <div className="foot-col">
            <p className="foot-title">关于本站</p>
            <p>聚焦保理、供应链金融与融资租赁的行业情报站，基于监管、协会、交易所与专业媒体等多路公开信源持续整理。</p>
            <p>AI 仅参与筛选与索引，结论以原文为准。</p>
          </div>
          <div className="foot-col">
            <p className="foot-title">栏目</p>
            <ul className="foot-links">
              <li><Link href="/">编辑精选</Link></li>
              <li><Link href="/all">实时动态</Link></li>
              <li><Link href="/topics">主题追踪</Link></li>
              <li><Link href="/report">行业日报</Link></li>
              <li><Link href="/report/weekly">周度复盘</Link></li>
              <li><Link href="/report/monthly">月度观察</Link></li>
            </ul>
          </div>
          <div className="foot-col">
            <p className="foot-title">接入与反馈</p>
            <ul className="foot-links">
              <li><Link href="/agent">Agent 接入（Skill / MCP / RSS / API）</Link></li>
              <li><Link href="/feedback">反馈与纠错</Link></li>
              <li><Link href="/changelog">更新日志</Link></li>
            </ul>
          </div>
        </div>
        <p className="copyright">© 2026 保理 HOT · 保理与供应链金融资讯平台 · 内容来自公开信源，版权归原作者所有</p>
      </div>
    </footer>
  );
}

export default function AppShell({ children, rail, railAfter, wide = false }: AppShellProps) {
  return (
    <div className="app-shell">
      <Header />
      <div className={`app-shell-content ${wide ? 'app-shell-content-wide' : ''}`}>
        <main className="app-main">{children}</main>
        <aside className="app-rail">{rail ?? <DefaultRail />}{railAfter}</aside>
      </div>
      <SiteFoot />
    </div>
  );
}
