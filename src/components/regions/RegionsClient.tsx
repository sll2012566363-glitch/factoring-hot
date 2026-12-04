'use client';

import Link from 'next/link';
import { useMemo, useState } from 'react';
import { ArrowUpRight, Globe2, MapPin, Radio, Signal } from 'lucide-react';
import AppShell from '@/components/AppShell';
import { toTierScore } from '@/lib/score-tier';
import { cleanDisplayTitle, cleanExcerpt } from '@/lib/display-title';
import type { Region, RegionTier } from '@/lib/region';

export type RegionArticle = {
  id: string;
  title: string;
  link: string;
  excerpt: string;
  source_name: string;
  score: number | null;
  pub_date: string;
  regions: string[];
};

export type RegionGroup = {
  region: Region;
  articles: RegionArticle[];
  total: number;
  last7: number;
  latestAt: string | null;
};

const TIER_LABEL: Record<RegionTier, string> = {
  core: '核心',
  active: '活跃',
  strategic: '观察',
  national: '全国',
};

function formatDate(value: string | null): string {
  if (!value) return '暂无更新';
  return new Intl.DateTimeFormat('zh-CN', {
    timeZone: 'Asia/Shanghai',
    month: 'numeric',
    day: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
  }).format(new Date(value));
}

function formatDay(value: string): string {
  return new Intl.DateTimeFormat('zh-CN', {
    timeZone: 'Asia/Shanghai',
    month: 'numeric',
    day: 'numeric',
  }).format(new Date(value));
}

export default function RegionsClient({
  groups,
  total,
  updatedAt,
}: {
  groups: RegionGroup[];
  total: number;
  updatedAt: string | null;
}) {
  const [activeId, setActiveId] = useState('all');
  const active = useMemo(
    () => groups.find((group) => group.region.id === activeId) || groups[0],
    [groups, activeId]
  );
  const regionGroups = groups.filter((group) => group.region.id !== 'all');
  const coreGroups = regionGroups.filter((group) => group.region.tier === 'core');
  const otherGroups = regionGroups.filter((group) => group.region.tier !== 'core');
  const sourceCount = regionGroups.reduce((sum, group) => sum + group.region.sources.length, 0);
  const last7 = groups[0]?.last7 || 0;

  const rail = (
    <>
      <section className="rail-card rail-subscribe">
        <span className="rail-kicker"><Globe2 size={13} /> 区域观察</span>
        <h2>同一套监管，<br />不同的落地节奏。</h2>
        <p>按省市看供应链金融的真实进展，而不是只看全国口径。</p>
      </section>
      <section className="rail-card">
        <span className="rail-kicker">怎么看</span>
        <ul className="rail-list">
          <li>先看近 7 日是否有新增</li>
          <li>再看地方协会与监管动作</li>
          <li>最后回到全国政策对照</li>
        </ul>
      </section>
      <section className="rail-card">
        <span className="rail-kicker">覆盖</span>
        <p>已纳入 {regionGroups.length} 个区域，{sourceCount} 个地方公开信源；暂无稳定信源的地区，用全国信源与转载覆盖。</p>
      </section>
    </>
  );

  return (
    <AppShell rail={rail}>
      <header className="page-intro">
        <p className="page-eyebrow">Regional watch · Factoring map</p>
        <h1 className="page-title">区域观察</h1>
        <p className="page-description">
          供应链金融不是均匀分布的行业。这里按省市汇总地方监管、协会与产业动作，先看哪些地方在动，再看动了什么。
        </p>
      </header>

      <section className="region-stats" aria-label="区域覆盖概况">
        <div><span><MapPin size={13} /> 覆盖区域</span><strong>{regionGroups.length}</strong><small>含核心与观察区域</small></div>
        <div><span><Radio size={13} /> 近 7 日新增</span><strong>{last7}</strong><small>全部区域合计</small></div>
        <div><span><Signal size={13} /> 入库资讯</span><strong>{total}</strong><small>当前可检索总量</small></div>
        <div><span>最近更新</span><strong className="region-stat-time">{formatDate(updatedAt)}</strong><small>北京时间</small></div>
      </section>

      <section className="region-chips" aria-label="按区域筛选">
        <button
          type="button"
          className={activeId === 'all' ? 'active' : ''}
          onClick={() => setActiveId('all')}
        >
          全部 <em>{total}</em>
        </button>
        {regionGroups.map((group) => (
          <button
            key={group.region.id}
            type="button"
            title={`累计 ${group.total} 篇 · 近 7 日 ${group.last7} 篇`}
            className={activeId === group.region.id ? 'active' : ''}
            onClick={() => setActiveId(group.region.id)}
          >
            {/* 口径统一：chip 上的数字一律是累计篇数。
                早期写成 last7 > 0 ? last7 : total，同一排按钮混着两种口径，
                深圳显示 1、上海显示 46，看上去像数据错了。近 7 日新增改用圆点标记。 */}
            {group.region.name}
            <em>{group.total}</em>
            {group.last7 > 0 && <i className="region-chip-dot" aria-label="近 7 日有新增" />}
          </button>
        ))}
      </section>

      {activeId === 'all' ? (
        <>
          <section className="region-section-head">
            <div>
              <p className="page-eyebrow">Core regions</p>
              <h2 className="section-title">供应链金融最活跃的地方</h2>
            </div>
            <p>按近 7 日资讯量排序，结合行业组织密度与业务体量做编辑判断。</p>
          </section>
          <div className="region-grid">
            {coreGroups.map((group) => (
              <button
                type="button"
                key={group.region.id}
                className="region-card"
                onClick={() => setActiveId(group.region.id)}
              >
                <span className={`region-tier tier-${group.region.tier}`}>{TIER_LABEL[group.region.tier]}</span>
                <div className="region-card-head">
                  <h3>{group.region.name}</h3>
                  <span>{group.region.cluster}</span>
                </div>
                <p>{group.region.description}</p>
                <div className="region-card-meta">
                  <span><strong>{group.last7}</strong> 近 7 日</span>
                  <span>累计 {group.total}</span>
                </div>
                <small>{group.articles[0] ? cleanDisplayTitle(group.articles[0].title) : '暂无区域资讯'}</small>
              </button>
            ))}
          </div>

          <section className="region-section-head region-section-head--sub">
            <div>
              <p className="page-eyebrow">More regions</p>
              <h2 className="section-title">持续观察</h2>
            </div>
          </section>
          <div className="region-grid region-grid--compact">
            {otherGroups.map((group) => (
              <button
                type="button"
                key={group.region.id}
                className="region-card"
                onClick={() => setActiveId(group.region.id)}
              >
                <span className={`region-tier tier-${group.region.tier}`}>{TIER_LABEL[group.region.tier]}</span>
                <div className="region-card-head">
                  <h3>{group.region.name}</h3>
                  <span>{group.region.cluster}</span>
                </div>
                <p>{group.region.description}</p>
                <div className="region-card-meta">
                  <span><strong>{group.last7}</strong> 近 7 日</span>
                  <span>累计 {group.total}</span>
                </div>
                <small>{group.articles[0] ? cleanDisplayTitle(group.articles[0].title) : '暂无区域资讯'}</small>
              </button>
            ))}
          </div>
        </>
      ) : (
        <section className="region-detail">
          <div className="region-detail-head">
            <div>
              <p className="page-eyebrow">{active.region.cluster} · {TIER_LABEL[active.region.tier]}</p>
              <h2>{active.region.name}</h2>
              <p>{active.region.description}</p>
            </div>
            <div className="region-detail-metrics">
              <div><strong>{active.last7}</strong><span>近 7 日</span></div>
              <div><strong>{active.total}</strong><span>累计</span></div>
            </div>
          </div>

          <div className="region-why">
            <span>为什么值得看</span>
            <p>{active.region.why}</p>
          </div>

          <div className="region-detail-grid">
            <div>
              <div className="region-list-head">
                <h3>最新资讯</h3>
                <span>{active.articles.length} 条</span>
              </div>
              {active.articles.length === 0 ? (
                <p className="region-empty">该区域暂无已入选资讯。地方信源仍在持续采集，入库后会出现在这里。</p>
              ) : (
                <div className="region-articles">
                  {active.articles.map((article) => (
                    <article key={`${active.region.id}-${article.id}`} className="region-article">
                      <div className="region-article-meta">
                        <span>{article.source_name}</span>
                        <span>{formatDay(article.pub_date)}</span>
                        {toTierScore(article.score) !== null && <span>{toTierScore(article.score)} 分</span>}
                      </div>
                      <h4><Link href={`/article/${article.id}`}>{cleanDisplayTitle(article.title)}</Link></h4>
                      {article.excerpt && <p>{cleanExcerpt(article.excerpt)}</p>}
                    </article>
                  ))}
                </div>
              )}
            </div>

            <aside className="region-aside">
              <h3>地方信源</h3>
              {active.region.sources.length ? (
                <ul>
                  {active.region.sources.map((source) => (
                    <li key={source.url}>
                      <a href={source.url} target="_blank" rel="noopener noreferrer">
                        {source.name} <ArrowUpRight size={12} />
                      </a>
                    </li>
                  ))}
                </ul>
              ) : (
                <p className="region-empty">暂未接入稳定的地方公开信源，当前依靠全国信源、协会转载与地方媒体覆盖。</p>
              )}
              <h3>观察提示</h3>
              <p className="region-aside-note">
                地方资讯的“发生地”按标题、正文与信源属地综合判断；同一篇文章可能同时归入多个区域。
              </p>
              <button type="button" className="rail-link region-back" onClick={() => setActiveId('all')}>
                返回全部区域
              </button>
            </aside>
          </div>
        </section>
      )}
    </AppShell>
  );
}
