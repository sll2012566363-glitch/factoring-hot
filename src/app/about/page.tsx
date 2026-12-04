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
  { value: '10min', label: '抓取频率' },
  { value: '3', label: '报告周期（日/周/月）' },
];

const buildSteps = (sourceCount: number) => [
  { title: '抓取', desc: `每 10 分钟遍历 ${sourceCount} 个信源（政府监管、行业协会、产业链上下游、金融媒体、智库、交易所），RSS/HTML/接口三通道抓取并去重入库。` },
  { title: '过滤', desc: '关键词 + LLM 判断相关性，只留下真正和供应链金融相关的内容。' },
  { title: '评分', desc: 'LLM 按前沿解读、行业前沿模式、前沿监管新闻、前沿争议解决、前沿规范文件五个维度打分，每维度 0–20，总分 0–100。' },
  { title: '聚类', desc: '同一事件的多方报道用 bigram Jaccard 算法聚成一个话题，方便看谁都在报什么。' },
  { title: '生成', desc: '日报每天 18:00 出刊，周报每周日 18:00，月报每月最后一天 18:00，均为北京时间；摘要和推荐理由由 AI 生成。' },
];

export default async function AboutPage() {
  // 只需要「在采信源」这一个数；信源健康明细（哪些在连续失败）属于运营内部信息，
  // 已收进管理后台的「信源健康」页，公开页不再展示。
  const { data: sources } = await supabase
    .from('sources')
    .select('name')
    .eq('active', true);
  const sourceRows = sources || [];
  const STATS = buildStats(sourceRows.length);
  const STEPS = buildSteps(sourceRows.length);

  return (
    <AppShell>
        <header className="page-intro">
          <p className="page-eyebrow">About Supply Chain Finance HOT</p>
          <h1 className="page-title">把行业噪音，变成可用情报。</h1>
          <p className="page-description">供应链金融 HOT 只做一件事：持续追踪中国供应链金融，筛出真正影响业务、监管与风险判断的变化。</p>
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
