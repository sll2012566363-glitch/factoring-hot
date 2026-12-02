import { createClient } from '@supabase/supabase-js';
import AppShell from '@/components/AppShell';
import { SCORE_TIERS, TIER_LABELS } from '@/lib/score-tier';

const supabase = createClient(
  process.env.NEXT_PUBLIC_SUPABASE_URL!,
  process.env.SUPABASE_SERVICE_ROLE_KEY!,
);

export const dynamic = 'force-dynamic';

// 信源数量不再写死：地方信源持续接入，硬编码数字会立刻过期。
const buildStats = (sourceCount: number) => [
  { value: String(sourceCount), label: '在采信源' },
  { value: '5', label: '评分维度' },
  { value: '1h', label: '抓取频率' },
  { value: '3', label: '报告周期（日/周/月）' },
];

const buildSteps = (sourceCount: number) => [
  { title: '抓取', desc: `每小时遍历 ${sourceCount} 个信源（政府监管、行业协会、金融媒体、智库、交易所），RSS/HTML/接口三通道抓取并去重入库。` },
  { title: '过滤', desc: '关键词 + LLM 判断相关性，只留下真正和保理/供应链金融相关的内容。' },
  { title: '评分', desc: 'LLM 按前沿解读、行业前沿模式、前沿监管新闻、前沿争议解决、前沿规范文件五个维度打分，每维度 0–20，总分 0–100。' },
  { title: '聚类', desc: '同一事件的多方报道用 bigram Jaccard 算法聚成一个话题，方便看谁都在报什么。' },
  { title: '生成', desc: '日报每天 18:00 出刊，周报每周日 18:00，月报每月最后一天 18:00，均为北京时间；摘要和推荐理由由 AI 生成。' },
];

export default async function AboutPage() {
  const { data: sources } = await supabase
    .from('sources')
    .select('name,last_fetch_status,last_fetch_new_article_count,consecutive_failures,last_fetched_at')
    .eq('active', true);
  const sourceRows = sources || [];
  const failedSources = sourceRows.filter(source => source.last_fetch_status === 'error');
  const staleSources = sourceRows.filter(source => !source.last_fetched_at || Date.now() - new Date(source.last_fetched_at).getTime() > 2 * 60 * 60 * 1000);
  const healthySources = sourceRows.length - failedSources.length;
  const STATS = buildStats(sourceRows.length);
  const STEPS = buildSteps(sourceRows.length);

  return (
    <AppShell>
        <header className="page-intro">
          <p className="page-eyebrow">About Factoring HOT</p>
          <h1 className="page-title">把行业噪音，变成可用情报。</h1>
          <p className="page-description">保理 HOT 只做一件事：持续追踪中国保理与供应链金融，筛出真正影响业务、监管与风险判断的变化。</p>
        </header>

        <div className="grid grid-cols-2 sm:grid-cols-4 gap-3 mb-4">
          {STATS.map(s => (
            <div key={s.label} className="surface p-4 text-center">
              <div className="text-2xl font-bold text-[var(--brand)] tabular-nums">{s.value}</div>
              <div className="text-xs text-[var(--muted)] mt-1">{s.label}</div>
            </div>
          ))}
        </div>

        <section className="surface p-5 mb-4">
          <h2 className="section-title mb-4">我们如何处理信息</h2>
          <ol className="space-y-3">
            {STEPS.map((s, i) => (
              <li key={s.title} className="flex gap-3">
                <span className="flex-shrink-0 w-6 h-6 bg-[var(--navy-soft)] text-[var(--navy)] text-xs font-bold flex items-center justify-center">
                  {i + 1}
                </span>
                <div>
                  <span className="text-sm font-medium text-[var(--ink)]">{s.title}</span>
                  <span className="text-sm text-[var(--muted)]"> — {s.desc}</span>
                </div>
              </li>
            ))}
          </ol>
        </section>

        <section className="surface p-5 mb-4">
          <h2 className="section-title mb-2">评分口径</h2>
          <p className="text-sm text-[var(--muted)] leading-relaxed mb-4">
            每篇文章只给五个档位分，不再出现零点几分这种没法比较的数字。档位表示它在当期素材里的相对位置，
            不是对文章本身的绝对评价。
          </p>
          <ul className="tier-legend">
            {SCORE_TIERS.map((tier) => (
              <li key={tier}>
                <span className={`tier-dot tier-${tier}`}>{tier}</span>
                <span className="tier-name">{TIER_LABELS[tier].name}</span>
                <span className="tier-desc">{TIER_LABELS[tier].desc}</span>
              </li>
            ))}
          </ul>
        </section>

        <section className="surface p-5 mb-4">
          <div className="flex items-start justify-between gap-4">
            <div><h2 className="section-title mb-2">信源健康</h2><p className="text-sm text-[var(--muted)] leading-relaxed">抓取失败或超过 2 小时未更新的来源会在这里显示，文章数量为 0 不等于抓取失败。</p></div>
            <span className={`content-proof ${failedSources.length ? 'review-tag' : ''}`}>{failedSources.length ? `${failedSources.length} 个需关注` : '运行正常'}</span>
          </div>
          <div className="mt-4 grid grid-cols-3 gap-2 text-center">
            <div className="border border-[var(--line)] p-3"><strong className="block text-xl text-[var(--brand)]">{healthySources}</strong><span className="text-xs text-[var(--muted)]">正常来源</span></div>
            <div className="border border-[var(--line)] p-3"><strong className="block text-xl text-[var(--red)]">{failedSources.length}</strong><span className="text-xs text-[var(--muted)]">抓取失败</span></div>
            <div className="border border-[var(--line)] p-3"><strong className="block text-xl text-[var(--muted)]">{staleSources.length}</strong><span className="text-xs text-[var(--muted)]">超过 2 小时</span></div>
          </div>
          {failedSources.length > 0 && <ul className="mt-4 space-y-2 text-xs text-[var(--muted)]">{failedSources.slice(0, 5).map(source => <li key={source.name} className="flex justify-between gap-3 border-t border-[var(--line)] pt-2"><span>{source.name}</span><span className="text-[var(--red)]">连续失败 {source.consecutive_failures || 1} 次</span></li>)}</ul>}
        </section>

        <section className="surface p-5 mb-4">
          <h2 className="section-title mb-2">内容与更正</h2>
          <p className="text-sm text-[var(--muted)] leading-relaxed">
            页面上的摘要和推荐理由由 AI 生成，仅作为阅读索引，原文版权归各信源所有。引用前请点击标题或卡片图标跳转原文核对。
            如果发现某篇文章分类不准、某个信源该收录没收录，或者其他任何问题，欢迎通过
            <a href="/feedback" className="text-[var(--brand)] hover:underline mx-1">反馈</a>
            告诉我们。
          </p>
        </section>

        <section className="surface p-5">
          <h2 className="section-title mb-2">开放接入</h2>
          <p className="text-sm text-[var(--muted)] leading-relaxed">
            提供 RSS 订阅和公开 REST API，也支持作为 Skill 接入 Claude Code / Cursor 等 Agent，
            详见 <a href="/agent" className="text-[var(--brand)] hover:underline">Agent 接入</a>。
          </p>
        </section>
    </AppShell>
  );
}
