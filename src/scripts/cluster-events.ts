/**
 * 事件聚类：用标题字符二元组 Jaccard 相似度将同一事件的多篇报道折叠
 * 原则：能用代码处理的，一律不用模型处理
 */
import { createClient } from '@supabase/supabase-js';
import { keepProcessAlive } from '../lib/keep-process-alive';
import { isScriptInvoked } from '../lib/script-entry';
import { titleOverlap } from '../lib/title-similarity';

const supabase = createClient(
  process.env.NEXT_PUBLIC_SUPABASE_URL!,
  process.env.SUPABASE_SERVICE_ROLE_KEY!
);

/**
 * 聚类阈值（重叠系数，不是 Jaccard）。
 * 换算：两标题等长、交集占 57% 时 Jaccard = 0.4，重叠系数 ≈ 0.57，故取 0.6。
 */
const OVERLAP_THRESHOLD = 0.6;
/** 只聚类最近 5 天（120 小时）的文章——窗口太长会把小事件的早期报道卷进来。 */
const CLUSTER_WINDOW_DAYS = 5;
/** 单个事件最多收 10 条，超出按分数取前 10，其余回归独立条目。 */
const MAX_CLUSTER_SIZE = 10;

// ── Union-Find for clustering ─────────────────────────

class UnionFind {
  private parent: Map<string, string>;
  private rank: Map<string, number>;

  constructor(items: string[]) {
    this.parent = new Map();
    this.rank = new Map();
    for (const item of items) {
      this.parent.set(item, item);
      this.rank.set(item, 0);
    }
  }

  find(x: string): string {
    if (this.parent.get(x) !== x) {
      this.parent.set(x, this.find(this.parent.get(x)!));
    }
    return this.parent.get(x)!;
  }

  union(x: string, y: string): void {
    const rootX = this.find(x);
    const rootY = this.find(y);
    if (rootX === rootY) return;

    const rankX = this.rank.get(rootX) || 0;
    const rankY = this.rank.get(rootY) || 0;

    if (rankX < rankY) {
      this.parent.set(rootX, rootY);
    } else if (rankX > rankY) {
      this.parent.set(rootY, rootX);
    } else {
      this.parent.set(rootY, rootX);
      this.rank.set(rootX, rankX + 1);
    }
  }
}

// ── Main ───────────────────────────────────────────────

export async function runClustering() {
  console.log('🔗 Starting event clustering...\n');

  const cutoffDate = new Date();
  cutoffDate.setDate(cutoffDate.getDate() - CLUSTER_WINDOW_DAYS);

  const { data: articles, error } = await supabase
    .from('articles')
    .select('id, title, source_id, source_name, score, excerpt, link, category, pub_date')
    .not('score', 'is', null)
    .or('pre_filtered.is.null,pre_filtered.eq.true')
    .gte('pub_date', cutoffDate.toISOString())
    .order('score', { ascending: false });

  if (error || !articles) {
    console.error('Failed to fetch articles:', error);
    throw error;
  }

  console.log(`Found ${articles.length} scored articles in the last ${CLUSTER_WINDOW_DAYS} days`);

  if (articles.length === 0) {
    console.log('No articles to cluster.');
    return { clusters: 0, articles: 0 };
  }

  // Build clusters using Union-Find
  const uf = new UnionFind(articles.map(a => a.id));

  for (let i = 0; i < articles.length; i++) {
    for (let j = i + 1; j < articles.length; j++) {
      // 同一信源的两条相似标题不合并：连发两条通常是同一件事的两次进展，
      // 硬合成一条会把"进展"抹掉。跨源重合才说明是同一事件的多次报道。
      if (articles[i].source_id && articles[i].source_id === articles[j].source_id) continue;
      const overlap = titleOverlap(articles[i].title, articles[j].title);
      if (overlap >= OVERLAP_THRESHOLD) {
        uf.union(articles[i].id, articles[j].id);
      }
    }
  }

  // Group articles by cluster root
  const clusterMap = new Map<string, typeof articles>();
  for (const article of articles) {
    const root = uf.find(article.id);
    if (!clusterMap.has(root)) {
      clusterMap.set(root, []);
    }
    clusterMap.get(root)!.push(article);
  }

  console.log(`Found ${clusterMap.size} raw clusters`);

  // Process clusters: only keep clusters with 2+ articles or high-scoring singletons
  let clusterCount = 0;
  const today = new Date().toISOString().split('T')[0];

  for (const [rootId, members] of clusterMap) {
    // Sort by score descending — highest scored article is the primary
    members.sort((a, b) => (b.score || 0) - (a.score || 0));
    const primary = members[0];
    // 单簇上限：超出部分不并入 related，让它们回到独立条目
    const related = members.slice(1, MAX_CLUSTER_SIZE);

    // Get unique sources
    const allSources = members.map(m => m.source_name || m.source_id).filter(Boolean);
    const uniqueSources = [...new Set(allSources)];

    const clusterId = `cluster-${today}-${primary.id.substring(0, 8)}`;

    const clusterData = {
      id: clusterId,
      primary_article_id: primary.id,
      primary_title: primary.title,
      primary_excerpt: primary.excerpt || (primary as any).content?.substring(0, 200) || '',
      primary_score: primary.score,
      primary_link: primary.link,
      primary_source: primary.source_name,
      primary_category: primary.category,
      related_article_ids: related.map(r => r.id),
      related_count: related.length,
      source_count: uniqueSources.length,
      unique_sources: uniqueSources,
      max_score: Math.max(...members.map(m => m.score || 0)),
      avg_score: members.reduce((s, m) => s + (m.score || 0), 0) / members.length,
      cluster_date: today,
    };

    const { error } = await supabase
      .from('topic_clusters')
      .upsert(clusterData);

    if (error) {
      console.error(`Failed to upsert cluster ${clusterId}:`, error.message);
    } else {
      clusterCount++;
      if (members.length > 1) {
        console.log(`  ✓ Cluster: "${primary.title.substring(0, 40)}..." (${members.length}篇, ${uniqueSources.length}信源)`);
      }
    }
  }

  console.log(`\n✅ Clustering complete!`);
  console.log(`   Clusters: ${clusterCount}`);
  console.log(`   Articles processed: ${articles.length}`);

  return { clusters: clusterCount, articles: articles.length };
}

const isMain = isScriptInvoked(/cluster-events/);
if (isMain) {
  keepProcessAlive(runClustering()).catch((error) => {
    console.error(error);
    process.exitCode = 1;
  });
}
