'use client';

import Link from 'next/link';
import { ArrowUpRight, FileClock, LayoutList, Sparkles, Tags } from 'lucide-react';
import { useEffect, useMemo, useState } from 'react';
import { useRouter } from 'next/navigation';
import AppShell from '@/components/AppShell';
import { Article, EventCluster } from '@/types';
import { cleanDisplayTitle, cleanExcerpt } from '@/lib/display-title';
import { formatTierScore, toTierScore } from '@/lib/score-tier';

/**
 * 编辑精选 ＝ 今日版面。
 *
 * 这个板块过去"乱"的根子，是它同时承担了五件事：头条、事件追踪、站点导航、
 * 全量信息流、待终审线索。于是"今天什么值得关注"的承诺被稀释——真正的精选
 * 被压在三块导航卡下面，用户还得滚过上百条按日期堆叠的信息流。
 *
 * 现在按报纸头版的逻辑重排，只回答一个问题：今天最该看的是哪几条。
 *   1. 头版头条：一主二副，编辑挑出来放最上面的三条；
 *   2. 编辑手记：一句话说清今天为什么是这几条（这是"精选"区别于信息流的地方）；
 *   3. 分栏精选：深度/市场/监管/争议/文件，每栏一主二次，
 *      避免单一热门话题占满版面，也让"版面"有结构；
 *   4. 多源事件：只在有交叉印证时出现，作为可信度标注；
 *   5. 往日精选：只留标题，压缩到极简——全量检索交给 /all。
 *
 * 分层原则：首页负责"判断"，/all 负责"检索"，两者不再重复做同一件事。
 */

const SECTIONS = [
  { id: 'frontier', name: '深度解读', en: 'Analysis' },
  { id: 'industry_model', name: '业务与市场', en: 'Market' },
  { id: 'regulatory', name: '监管政策', en: 'Regulatory' },
  { id: 'dispute', name: '风险与争议', en: 'Risk' },
  { id: 'normative', name: '规范文件', en: 'Documents' },
];

const SECTION_NAMES: Record<string, string> = Object.fromEntries(
  SECTIONS.map((section) => [section.id, section.name])
);

const BEIJING_TIME_ZONE = 'Asia/Shanghai';

function beijingDateParts(dateStr: string) {
  const parts = new Intl.DateTimeFormat('zh-CN', {
    timeZone: BEIJING_TIME_ZONE,
    year: 'numeric',
    month: 'numeric',
    day: 'numeric',
    weekday: 'short',
  }).formatToParts(new Date(dateStr));
  const value = (type: string) => parts.find((part) => part.type === type)?.value || '';
  return { year: value('year'), month: value('month'), day: value('day'), weekday: value('weekday') };
}

function beijingDateKey(dateStr: string) {
  const date = beijingDateParts(dateStr);
  return `${date.year}-${date.month.padStart(2, '0')}-${date.day.padStart(2, '0')}`;
}

function formatDateLabel(dateStr: string): string {
  const date = beijingDateParts(dateStr);
  const todayKey = beijingDateKey(new Date().toISOString());
  const targetKey = beijingDateKey(dateStr);
  const diffDays = Math.round(
    (Date.parse(`${todayKey}T00:00:00+08:00`) - Date.parse(`${targetKey}T00:00:00+08:00`)) / 86400000
  );
  const monthDay = `${date.month}月${date.day}日`;
  if (diffDays === 0) return `今天 · ${monthDay} ${date.weekday}`;
  if (diffDays === 1) return `昨天 · ${monthDay} ${date.weekday}`;
  return `${monthDay} ${date.weekday}`;
}

/**
 * 距上次采集过了多久。绝对时间看不出「是不是停了」，相对时间一眼就知道。
 * 负数（服务器时钟快于浏览器）按「刚刚」处理，不显示「-3 分钟前」这种怪话。
 */
function freshnessText(value: string | null, now: number): { text: string; stale: boolean } {
  if (!value) return { text: '', stale: false };
  const diffMs = now - new Date(value).getTime();
  if (!Number.isFinite(diffMs)) return { text: '', stale: false };
  const minutes = Math.max(0, Math.round(diffMs / 60000));
  if (minutes < 1) return { text: '刚刚更新', stale: false };
  // 管线每小时一轮，超过 3 小时没动静基本就是停了
  const stale = minutes >= 180;
  if (minutes < 60) return { text: `${minutes} 分钟前更新`, stale };
  const hours = Math.round(minutes / 60);
  if (hours < 24) return { text: `${hours} 小时前更新`, stale };
  return { text: `${Math.round(hours / 24)} 天前更新`, stale };
}

function formatClock(value: string | null): string {
  if (!value) return '等待首次抓取';
  return new Intl.DateTimeFormat('zh-CN', {
    timeZone: BEIJING_TIME_ZONE,
    month: 'numeric',
    day: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
  }).format(new Date(value));
}

/** 版面分组口径统一用 pub_date，与文章页显示的时间保持一致 */
function articleDayKey(article: Article) {
  return beijingDateKey(article.pub_date || article.created_at || new Date().toISOString());
}

function byScore(a: Article, b: Article) {
  return (b.score || 0) - (a.score || 0);
}

function shortReason(article: Article, limit: number): string {
  const raw = cleanExcerpt(
    (article.scoring_method === 'rule' ? '' : article.ai_reason)
    || article.excerpt
    || article.content
    || '',
  );
  const text = raw.replace(/\s+/g, ' ').trim();
  if (!text) return '与保理、供应链金融实质相关。';
  return text.length > limit ? `${text.slice(0, limit)}…` : text;
}

export default function HomeClient({
  initialArticles,
  sourceBriefs,
  lastFetchedAt,
  events,
}: {
  initialArticles: Article[];
  sourceBriefs: Article[];
  lastFetchedAt: string | null;
  events?: EventCluster[];
}) {
  const router = useRouter();

  // 相对时间只在挂载后算：服务端渲染那一刻的「几分钟前」到浏览器手里已经过期，
  // 直接 SSR 会闪一下再跳字（还会触发 hydration 不一致警告）。
  const [now, setNow] = useState<number | null>(null);
  useEffect(() => {
    setNow(Date.now());
    const timer = setInterval(() => setNow(Date.now()), 60000);
    return () => clearInterval(timer);
  }, []);
  const freshness = useMemo(
    () => (now === null ? { text: '', stale: false } : freshnessText(lastFetchedAt, now)),
    [lastFetchedAt, now]
  );

  // 资讯流 60 秒自刷新：抓取任务落地后用户不必等 ISR 长周期。
  useEffect(() => {
    const refresh = () => {
      if (document.visibilityState === 'visible') router.refresh();
    };
    const timer = window.setInterval(refresh, 60_000);
    document.addEventListener('visibilitychange', refresh);
    window.addEventListener('focus', refresh);
    return () => {
      window.clearInterval(timer);
      document.removeEventListener('visibilitychange', refresh);
      window.removeEventListener('focus', refresh);
    };
  }, [router]);

  const edition = useMemo(() => {
    const todayKey = beijingDateKey(new Date().toISOString());
    const todayArticles = initialArticles.filter((article) => articleDayKey(article) === todayKey);
    // 今天还没攒够三条就退回最近一批，但版面条会标"最近批次"，不假装是今天的版面。
    const isToday = todayArticles.length >= 3;
    const pool = isToday ? todayArticles : initialArticles;
    const ranked = [...pool].sort(byScore);

    const lead = ranked[0] || null;

    // 副头条尽量与头条不同栏目、不同信源，避免头版三条全是同一个话题。
    const side: Article[] = [];
    for (const article of ranked.slice(1)) {
      if (side.length >= 2) break;
      if (side.some((item) => item.source_name === article.source_name)) continue;
      if (side.length === 0 && lead && article.category === lead.category) continue;
      side.push(article);
    }

    // 分栏里必须排掉已经上头条/副头条的文章，否则同一篇会在头版出现三遍。
    const heroIds = new Set<string>();
    if (lead) heroIds.add(lead.id);
    side.forEach((article) => heroIds.add(article.id));

    const desks = SECTIONS.map((section) => {
      const items = ranked.filter(
        (article) => article.category === section.id && !heroIds.has(article.id)
      );
      return { ...section, lead: items[0] || null, rest: items.slice(1, 4), count: items.length };
    }).filter((desk) => desk.lead);

    const usedIds = new Set<string>(heroIds);
    desks.forEach((desk) => {
      if (desk.lead) usedIds.add(desk.lead.id);
      desk.rest.forEach((article) => usedIds.add(article.id));
    });

    const backIssues = new Map<string, Article[]>();
    [...initialArticles]
      .filter((article) => !usedIds.has(article.id))
      .sort((a, b) => Date.parse(b.pub_date || '') - Date.parse(a.pub_date || ''))
      .forEach((article) => {
        const key = articleDayKey(article);
        const bucket = backIssues.get(key) || [];
        if (bucket.length < 6) bucket.push(article);
        if (!backIssues.has(key)) backIssues.set(key, bucket);
      });

    const sourceCount = new Set(pool.map((article) => article.source_name)).size;
    const categoryCount = new Map<string, number>();
    pool.forEach((article) => categoryCount.set(article.category, (categoryCount.get(article.category) || 0) + 1));
    const topCategory = [...categoryCount.entries()].sort((a, b) => b[1] - a[1])[0];

    return {
      isToday,
      poolCount: pool.length,
      sourceCount,
      lead,
      side,
      desks,
      topCategoryName: topCategory ? SECTION_NAMES[topCategory[0]] || topCategory[0] : '',
      topCategoryCount: topCategory ? topCategory[1] : 0,
      maxScore: toTierScore(ranked[0]?.score) ?? 0,
      backIssueDays: [...backIssues.entries()].slice(0, 3),
      editionLabel: formatDateLabel(new Date().toISOString()),
    };
  }, [initialArticles]);

  const { lead, side, desks, backIssueDays } = edition;

  const rail = (
    <>
      <section className="rail-card rail-subscribe">
        <span className="rail-kicker"><Sparkles size={13} /> 本站定位</span>
        <h2>每天五分钟，<br />掌握行业变量。</h2>
        <p>只保留与保理、应收账款和供应链金融真正有关的信号。</p>
      </section>
      {lead && (
        <section className="rail-card">
          <span className="rail-kicker">今日要目</span>
          <ol className="rail-brief-list">
            {[lead, ...side].map((article, index) => (
              <li key={article.id}>
                <span>{String(index + 1).padStart(2, '0')}</span>
                <Link href={`/article/${article.id}`}>{cleanDisplayTitle(article.title)}</Link>
              </li>
            ))}
          </ol>
        </section>
      )}
      <section className="rail-card">
        <span className="rail-kicker">继续阅读</span>
        <Link href="/topics" className="rail-link">查看多信源热点 <ArrowUpRight size={14} /></Link>
        <Link href="/report" className="rail-link">阅读今日行业日报 <ArrowUpRight size={14} /></Link>
        <Link href="/regions" className="rail-link">按省市看地方进展 <ArrowUpRight size={14} /></Link>
      </section>
    </>
  );

  return (
    <AppShell rail={rail}>
      <header className="page-intro">
        <p className="page-eyebrow">Editorial selection · Factoring HOT</p>
        <h1 className="page-title">今天，什么值得关注？</h1>
        <p className="page-description">
          编辑精选不追求全，只回答一个问题：今天最该看的是哪几条。全量检索在「实时动态」。
        </p>
      </header>

      {/* 版面条：一期一行的口径说明，替代原来只报数量的实时条 */}
      <section className="front-masthead" aria-label="本期版面说明">
        <span className="front-masthead-date">{edition.editionLabel}</span>
        <span className="front-masthead-sep" />
        <span>{edition.isToday ? '今日入选' : '最近批次'} <strong>{edition.poolCount}</strong> 篇</span>
        <span>覆盖 <strong>{edition.sourceCount}</strong> 个信源</span>
        <span>最高 <strong>{edition.maxScore}</strong> 分</span>
        <span className={`front-masthead-time ${freshness.stale ? 'is-stale' : ''}`}>
          采集至 {formatClock(lastFetchedAt)}
          {freshness.text && <> · {freshness.text}</>}
        </span>
      </section>

      {lead && (
        <section className="front-lead" aria-label="头版头条">
          <article className="lead-main">
            <div className="lead-main-label">
              <span className="lead-tag">{SECTION_NAMES[lead.category] || '行业信号'}</span>
              <span className="lead-score">{formatTierScore(lead.score)}</span>
            </div>
            <h2><Link href={`/article/${lead.id}`}>{cleanDisplayTitle(lead.title)}</Link></h2>
            <p>{shortReason(lead, 180)}</p>
            <div className="lead-main-foot">
              <span>{lead.source_name}</span>
              <Link href={`/article/${lead.id}`}>读全文 <ArrowUpRight size={13} /></Link>
            </div>
          </article>

          <div className="lead-side">
            {side.map((article, index) => (
              <article className="lead-side-item" key={article.id}>
                <div className="lead-side-meta">
                  <span>{SECTION_NAMES[article.category] || '行业信号'}</span>
                  <span className="lead-side-index">{String(index + 2).padStart(2, '0')}</span>
                </div>
                <h3><Link href={`/article/${article.id}`}>{cleanDisplayTitle(article.title)}</Link></h3>
                <p>{shortReason(article, 72)}</p>
                <div className="lead-side-foot">
                  <span>{article.source_name}</span>
                  <span>{formatTierScore(article.score)}</span>
                </div>
              </article>
            ))}
          </div>
        </section>
      )}

      {/* 编辑手记：把"为什么选这几条"说出来 */}
      {lead && (
        <section className="editor-note" aria-label="编辑手记">
          <span className="editor-note-kicker">编辑手记</span>
          <p>
            {edition.isToday ? '今日' : '最近批次'}{edition.poolCount} 篇入选，来自 {edition.sourceCount} 个信源；
            {edition.topCategoryName ? `其中${edition.topCategoryName}最多（${edition.topCategoryCount} 篇），` : ''}
            最高分一篇来自{lead.source_name}。若只读三条，建议依次看头条、第二、第三条。
          </p>
        </section>
      )}

      {desks.length > 0 && (
        <section className="front-desks" aria-label="分栏精选">
          <div className="region-section-head">
            <div>
              <p className="page-eyebrow">The Desk</p>
              <h2 className="section-title">分栏精选</h2>
            </div>
            <p>同一批资讯按栏目再分一次：不让单一热门话题占满版面，也方便按需跳读。</p>
          </div>

          <div className="desk-grid">
            {desks.map((desk) => (
              <section className="desk" key={desk.id}>
                <header className="desk-head">
                  <span className="desk-en">{desk.en}</span>
                  <h3>{desk.name}</h3>
                  <span className="desk-count">{desk.count}</span>
                </header>
                {desk.lead && (
                  <article className="desk-lead">
                    <h4><Link href={`/article/${desk.lead.id}`}>{cleanDisplayTitle(desk.lead.title)}</Link></h4>
                    <p>{shortReason(desk.lead, 84)}</p>
                    <div className="desk-meta">
                      <span>{desk.lead.source_name}</span>
                      <span>{formatTierScore(desk.lead.score)}</span>
                    </div>
                  </article>
                )}
                {desk.rest.length > 0 && (
                  <ul className="desk-list">
                    {desk.rest.map((article) => (
                      <li key={article.id}>
                        <Link href={`/article/${article.id}`}>{cleanDisplayTitle(article.title)}</Link>
                      </li>
                    ))}
                  </ul>
                )}
              </section>
            ))}
          </div>
        </section>
      )}

      {events && events.length > 0 && (
        <section className="event-strip" aria-label="多源事件追踪">
          <div className="event-strip-head">
            <h2>多源事件追踪</h2>
            <Link href="/topics">全部事件 <ArrowUpRight size={12} style={{ display: 'inline', verticalAlign: '-1px' }} /></Link>
          </div>
          <div className="event-cards">
            {events.map((ev) => (
              <article className="event-card" key={ev.id}>
                <div className="event-card-top">
                  <span className="event-badge">{ev.source_count} 家报道</span>
                  {toTierScore(ev.max_score) !== null && <span className="event-card-score">{formatTierScore(ev.max_score)}</span>}
                </div>
                <h3><Link href={ev.primary_article_id ? `/article/${ev.primary_article_id}` : '/topics'}>{ev.primary_title}</Link></h3>
                <div className="event-card-foot"><span>{ev.cluster_date} · 多信源交叉印证</span><Link href="/topics" aria-label="查看事件详情"><ArrowUpRight size={13} /></Link></div>
              </article>
            ))}
          </div>
        </section>
      )}

      {backIssueDays.length > 0 && (
        <section className="backissues" aria-label="往日精选">
          <div className="region-section-head">
            <div>
              <p className="page-eyebrow">Back issues</p>
              <h2 className="section-title">往日精选</h2>
            </div>
            <p>未上头版的入选文章，只留标题，按发布时间归档。</p>
          </div>
          {backIssueDays.map(([day, items]) => (
            <div className="backissue-day" key={day}>
              <span className="backissue-date">{formatDateLabel(`${day}T12:00:00+08:00`)}</span>
              <ul>
                {items.map((article) => (
                  <li key={article.id}>
                    <Link href={`/article/${article.id}`}>{cleanDisplayTitle(article.title)}</Link>
                    <span className="backissue-src">{article.source_name}</span>
                  </li>
                ))}
              </ul>
            </div>
          ))}
        </section>
      )}

      <section className="home-map" aria-label="信息入口">
        <Link href="/all" className="home-map-card">
          <span className="home-map-icon"><LayoutList size={17} /></span>
          <span><strong>实时动态</strong><small>进入完整行业资料库，按关键词和分类检索</small></span>
          <ArrowUpRight size={15} />
        </Link>
        <Link href="/topics" className="home-map-card">
          <span className="home-map-icon"><Tags size={17} /></span>
          <span><strong>主题追踪</strong><small>围绕应收账款、监管与融资租赁查看多信源事件</small></span>
          <ArrowUpRight size={15} />
        </Link>
        <Link href="/report/weekly" className="home-map-card">
          <span className="home-map-icon"><FileClock size={17} /></span>
          <span><strong>行业洞察</strong><small>阅读周度复盘、月度观察和编辑判断</small></span>
          <ArrowUpRight size={15} />
        </Link>
      </section>

      {sourceBriefs.length > 0 && (
        <section className="source-briefs" aria-label="行业简讯">
          <div className="source-briefs-head">
            <div><p className="page-eyebrow">Industry signals</p><h2 className="section-title">行业简讯</h2></div>
            <p>仅有摘要与原文入口的条目。</p>
          </div>
          {sourceBriefs.map((article) => (
            <article className="source-brief" key={article.id}>
              <div>
                <span>{article.source_name}</span>
                <h3><a href={article.link} target="_blank" rel="noopener noreferrer">{article.title}</a></h3>
                <p>{cleanExcerpt(article.excerpt || article.content) || '请查看原始链接。'}</p>
              </div>
              <a href={article.link} target="_blank" rel="noopener noreferrer" aria-label={`查看 ${article.title} 原文`}><ArrowUpRight size={17} /></a>
            </article>
          ))}
        </section>
      )}

      <p className="mt-8 text-center text-xs text-[var(--muted)]">
        本期精选 {edition.poolCount} 篇 · 资讯由多个公开信源采集，引用请以原文为准
      </p>
    </AppShell>
  );
}
