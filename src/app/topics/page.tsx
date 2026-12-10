import { createClient } from '@supabase/supabase-js';
import Link from 'next/link';
import AppShell from '@/components/AppShell';
import { formatDateDaySafe } from '@/lib/date-utils';
import { cleanDisplayTitle } from '@/lib/display-title';
import { toTierScore } from '@/lib/score-tier';
import { groupByIssue, type IssueGroup } from '@/lib/topic-issue';

const supabase = createClient(
  process.env.NEXT_PUBLIC_SUPABASE_URL!,
  process.env.SUPABASE_SERVICE_ROLE_KEY!
);

const SECTION_NAMES: Record<string, string> = {
  frontier: '前沿解读',
  industry_model: '行业前沿模式',
  regulatory: '前沿监管新闻',
  dispute: '前沿争议解决',
  normative: '前沿规范文件',
};

const WINDOW_DAYS = 14;

interface ClusterRecord {
  id: string;
  primary_article_id: string;
  primary_title: string;
  primary_excerpt: string | null;
  primary_score: number | null;
  primary_link: string;
  primary_source: string;
  primary_category: string;
  related_article_ids: string[];
  related_count: number;
  source_count: number;
  unique_sources: string[];
  max_score: number;
  avg_score: number;
  cluster_date: string;
}

interface RelatedArticle {
  id: string;
  title: string;
  source_name: string;
  score: number | null;
}

interface PrimaryArticle {
  id: string;
  pub_date: string;
}

interface TopicEntry {
  cluster: ClusterRecord;
  pubDate: string;
  relatedArticles: RelatedArticle[];
}

/**
 * 聚类任务是「每天对近 N 天窗口全量重算」，因此同一条主报道会在每个运行日
 * 各留一条簇记录（cluster_date 不同、主报道相同）。展示前按主报道去重，
 * 保留信源数最多、分数最高、日期最新的那条，否则同一件事会在页面重复出现。
 */
function dedupeByPrimary(clusters: ClusterRecord[]): ClusterRecord[] {
  const best = new Map<string, ClusterRecord>();
  for (const cluster of clusters) {
    const current = best.get(cluster.primary_article_id);
    if (!current) {
      best.set(cluster.primary_article_id, cluster);
      continue;
    }
    const better =
      cluster.source_count - current.source_count ||
      (cluster.max_score || 0) - (current.max_score || 0) ||
      cluster.cluster_date.localeCompare(current.cluster_date);
    if (better > 0) best.set(cluster.primary_article_id, cluster);
  }
  return [...best.values()];
}

// 聚类任务是每天重算一次，页面本可以缓存。此前挂 force-dynamic 意味着
// 每一次点击都回源查库，慢的时候网关会先甩一个空白过场页——这正是「点主题追踪
// 就白屏」的来源。300 秒缓存对日更数据足够新鲜，又让连续点击直接命中。
export const revalidate = 300;

export default async function TopicsPage() {
  // Cluster jobs run daily, so cluster_date is not the article date. Verify the
  // primary article itself is recent before showing a topic as "hot".
  const cutoff = new Date(Date.now() - WINDOW_DAYS * 86400000).toISOString();
  const { data: rawClusters, error: clusterError } = await supabase
    .from('topic_clusters')
    .select('*')
    .gte('cluster_date', cutoff.slice(0, 10))
    .order('cluster_date', { ascending: false })
    .order('max_score', { ascending: false })
    .limit(300);

  if (clusterError) {
    console.error('[topics] topic_clusters 查询失败：', clusterError.message);
  }

  const clusters = dedupeByPrimary((rawClusters as ClusterRecord[] | null) || []);

  const primaryDates = new Map<string, string>();
  const entries: TopicEntry[] = [];

  if (clusters.length > 0) {
    // 只取 id 与日期：判断「正文是否可用」交给 content_quality 在库里完成。
    // 早先这里 select 了 content + content_html，等于把几十万字的正文全拉回来
    // 只为测个长度，是这个页面慢到 2 秒以上的主因之一。
    const { data: primaryRows, error: primaryError } = await supabase
      .from('articles')
      .select('id, pub_date')
      .in('id', clusters.map(cluster => cluster.primary_article_id))
      .gte('pub_date', cutoff)
      .eq('pre_filtered', true)
      .eq('status', 'selected')
      .eq('is_selected', true)
      .eq('content_quality', 'full');

    if (primaryError) {
      console.error('[topics] 主报道查询失败：', primaryError.message);
    }

    // 只有正文可用的终审文章才作为议题主报道，避免指向空壳详情页。
    (primaryRows as PrimaryArticle[] | null)
      ?.forEach(article => primaryDates.set(article.id, article.pub_date));
  }

  const liveClusters = clusters.filter(cluster =>
    primaryDates.has(cluster.primary_article_id)
  );

  // ── 第一层：多信源热点（同一事件被 2 家以上媒体报道）───────────────
  const hotClusters = liveClusters.filter(cluster => cluster.source_count >= 2);

  // 每个热点事件原先各发一次查询（N 个事件 = N 次往返，每次还带正文列），
  // 事件一多光排队就够慢的。改成一次批量取回，再在内存里按事件分配。
  const relatedByCluster = new Map<string, RelatedArticle[]>();
  const wantedIds = [...new Set(
    hotClusters.flatMap(cluster => (cluster.related_article_ids || []).slice(0, 10))
  )];
  if (wantedIds.length === 0) {
    hotClusters.forEach(cluster => relatedByCluster.set(cluster.id, []));
  } else {
    // 只按 content_quality 筛不够：related_article_ids 里同样混着待复核（pending）
    // 和未入选的文章，点进详情页就是 404。这里补齐与详情页一致的对外口径。
    const { data: relatedRows } = await supabase
      .from('articles')
      .select('id, title, source_name, score')
      .in('id', wantedIds)
      .eq('pre_filtered', true)
      .eq('status', 'selected')
      .eq('is_selected', true)
      .eq('content_quality', 'full');
    const byId = new Map(
      ((relatedRows as RelatedArticle[] | null) || []).map(row => [row.id, row])
    );
    hotClusters.forEach(cluster => {
      const related = (cluster.related_article_ids || [])
        .slice(0, 10)
        .map(id => byId.get(id))
        .filter((row): row is RelatedArticle => Boolean(row))
        .sort((a, b) => (b.score || 0) - (a.score || 0));
      relatedByCluster.set(cluster.id, related);
    });
  }

  const hotTopics = hotClusters
    .sort(
      (a, b) =>
        b.source_count - a.source_count || (b.max_score || 0) - (a.max_score || 0)
    )
    .map(cluster => ({
      cluster,
      relatedArticles: relatedByCluster.get(cluster.id) || [],
    }));

  // ── 第二层：行业议题（同一议题下的多条独立动态）─────────────────────
  const hotPrimaryIds = new Set(hotTopics.map(topic => topic.cluster.primary_article_id));
  const issueGroups: IssueGroup[] = groupByIssue(
    liveClusters
      .filter(cluster => !hotPrimaryIds.has(cluster.primary_article_id))
      .map(cluster => ({
        clusterId: cluster.id,
        articleId: cluster.primary_article_id,
        title: cleanDisplayTitle(cluster.primary_title),
        source: cluster.primary_source,
        pubDate: primaryDates.get(cluster.primary_article_id) || null,
        score: cluster.primary_score,
        sourceCount: cluster.source_count,
      }))
  );
  const issueCount = issueGroups.reduce((sum, group) => sum + group.members.length, 0);

  // 北京时间展示（固定 Asia/Shanghai，避免 Vercel UTC 服务器导致日期错位）
  const formatDate = (dateStr: string) => formatDateDaySafe(dateStr);

  // 配色按对外档位来：100/90 红（必读/重点），80 金，70/60 灰。
  const scoreColor = (raw: number) => {
    const tier = toTierScore(raw);
    if (tier === null) return 'bg-[var(--bg-2)] text-[var(--muted)]';
    if (tier >= 90) return 'bg-[var(--red-soft)] text-[var(--red)]';
    if (tier >= 80) return 'bg-[var(--gold-soft)] text-[var(--gold)]';
    return 'bg-[var(--bg-2)] text-[var(--muted)]';
  };

  const isEmpty = hotTopics.length === 0 && issueGroups.length === 0;

  return (
    <AppShell>
      <header className="page-intro flex items-end justify-between gap-4">
        <div>
          <p className="page-eyebrow">Topic tracking · Events &amp; issues</p>
          <h1 className="page-title">主题追踪</h1>
          <p className="page-description">
            围绕供应链金融、保理与融资租赁分两层归类：先看被多家媒体同时报道的单一事件，
            再看同一议题下陆续出现的多条行业动态。
          </p>
        </div>
        <Link href="/" className="soft-button whitespace-nowrap">返回编辑精选</Link>
      </header>

      {isEmpty ? (
        <div className="bg-[var(--bg)] border border-[var(--line)] p-12 text-center">
          <div className="text-[var(--muted)] text-lg mb-2">暂无可追踪的主题</div>
          <p className="text-[var(--muted)] text-sm">
            近 {WINDOW_DAYS} 天暂无可用的选题聚类，请等待数据采集后查看
          </p>
        </div>
      ) : (
        <>
          {/* ── 多信源热点 ── */}
          {hotTopics.length > 0 && (
            <section className="event-strip">
              <div className="event-strip-head">
                <h2>多信源热点</h2>
                <span className="text-[var(--ink-2)] text-sm">
                  同一事件 · {hotTopics.length} 组 · 每组至少 2 个信源
                </span>
              </div>
              <div className="space-y-3">
                {hotTopics.map(({ cluster, relatedArticles }, index) => (
                  <div
                    key={cluster.id}
                    className="surface overflow-hidden transition-colors hover:border-[var(--brand)]"
                  >
                    <div className="p-5 pb-4">
                      <div className="flex items-start gap-3">
                        <div className={`flex-shrink-0 w-8 h-8 flex items-center justify-center text-sm font-bold ${
                          index < 3
                            ? 'bg-[var(--brand)] text-white'
                            : 'bg-[var(--brand-soft)] text-[var(--brand)]'
                        }`}>
                          {index + 1}
                        </div>

                        <div className="flex-1 min-w-0">
                          <a
                            href={cluster.primary_link}
                            target="_blank"
                            rel="noopener noreferrer"
                            className="text-lg font-semibold text-[var(--ink)] leading-snug mb-2 hover:text-[var(--brand)] transition-colors"
                          >
                            {cleanDisplayTitle(cluster.primary_title)}
                          </a>

                          <div className="flex flex-wrap items-center gap-2 text-xs mt-2">
                            {cluster.primary_category && (
                              <span className="inline-flex items-center px-2 py-0.5 bg-[var(--brand-soft)] text-[var(--brand)] font-medium">
                                {SECTION_NAMES[cluster.primary_category] || cluster.primary_category}
                              </span>
                            )}

                            <span className="inline-flex items-center gap-1 px-2 py-0.5 bg-[var(--paper)] text-[var(--muted)]">
                              {cluster.related_count + 1} 篇文章
                            </span>

                            <span className="inline-flex items-center gap-1 px-2 py-0.5 bg-[var(--brand-soft)] text-[var(--brand)] font-medium">
                              {cluster.source_count} 个信源
                            </span>

                            {toTierScore(cluster.max_score) !== null && (
                              <span className={`inline-flex items-center px-2 py-0.5 font-medium ${scoreColor(cluster.max_score)}`}>
                                最高 {toTierScore(cluster.max_score)} 分
                              </span>
                            )}

                            <span className="text-[var(--muted)]">
                              {formatDate(primaryDates.get(cluster.primary_article_id)!)}
                            </span>
                          </div>

                          {cluster.primary_excerpt && (
                            <p className="mt-2 text-sm text-[var(--muted)] leading-relaxed line-clamp-2">
                              {cluster.primary_excerpt}
                            </p>
                          )}

                          {cluster.unique_sources && cluster.unique_sources.length > 0 && (
                            <div className="mt-2 text-xs text-[var(--muted)]">
                              信源：{cluster.unique_sources.join('、')}
                            </div>
                          )}

                          <div className="mt-1 text-xs text-[var(--muted)]">
                            主要来源：{cluster.primary_source}
                          </div>
                        </div>
                      </div>
                    </div>

                    {relatedArticles.length > 0 && (
                      <div className="border-t border-[var(--line)] px-5 py-3 bg-[var(--paper)]/50">
                        <div className="text-xs font-medium text-[var(--muted)] mb-2">相关报道</div>
                        <ul className="space-y-1.5">
                          {relatedArticles.slice(0, 6).map(article => (
                            <li key={article.id}>
                              <Link
                                href={`/article/${article.id}`}
                                className="flex items-center gap-2 text-sm text-[var(--ink)] hover:text-[var(--brand)] transition-colors group"
                              >
                                <span className="w-1 h-1 rounded-full bg-[var(--muted)] group-hover:bg-[var(--brand)] flex-shrink-0" />
                                <span className="truncate">{article.title}</span>
                                {toTierScore(article.score) !== null && (
                                  <span className="text-xs text-[var(--muted)] flex-shrink-0">
                                    {toTierScore(article.score)}分
                                  </span>
                                )}
                                <span className="text-xs text-[var(--muted)] flex-shrink-0 ml-auto hidden sm:inline">
                                  {article.source_name}
                                </span>
                              </Link>
                            </li>
                          ))}
                        </ul>
                        {cluster.related_count > 6 && (
                          <div className="mt-2 text-xs text-[var(--muted)]">
                            还有 {cluster.related_count - 6} 篇相关报道...
                          </div>
                        )}
                      </div>
                    )}
                  </div>
                ))}
              </div>
            </section>
          )}

          {/* ── 行业议题 ── */}
          {issueGroups.length > 0 && (
            <section className="issue-board">
              <div className="issue-board-head">
                <h2>行业议题</h2>
                <span>
                  {issueGroups.length} 个议题 · {issueCount} 条动态 · 近 {WINDOW_DAYS} 天
                </span>
              </div>
              <p className="issue-board-note">
                按标题关键词归类，条数即近 {WINDOW_DAYS} 天内该议题下的独立动态数。同一议题下的多条报道彼此独立，
                不代表同一事件被多信源报道；已在上方热点中展示的报道不重复列出。
              </p>

              <div className="issue-grid">
                {issueGroups.map(group => (
                  <article key={group.key} className="issue-card">
                    <div className="issue-card-head">
                      <h3>{group.name}</h3>
                      <span className="issue-card-count">{group.members.length} 条</span>
                    </div>
                    <p className="issue-card-note">{group.note}</p>
                    <ul className="issue-list">
                      {group.members.slice(0, 6).map(member => (
                        <li key={member.clusterId} className="issue-item">
                          <span className="issue-item-mark" />
                          <Link href={`/article/${member.articleId}`} className="issue-item-title">
                            {member.title}
                          </Link>
                          <span className="issue-item-meta">
                            {member.pubDate ? formatDate(member.pubDate) : ''}
                          </span>
                        </li>
                      ))}
                    </ul>
                    {group.members.length > 6 && (
                      <div className="issue-more">还有 {group.members.length - 6} 条动态</div>
                    )}
                  </article>
                ))}
              </div>
            </section>
          )}
        </>
      )}
    </AppShell>
  );
}
