import { createClient } from '@supabase/supabase-js';
import HomeClient from '@/components/HomeClient';
import { Article, EventCluster } from '@/types';
import { partitionByContentQuality } from '@/lib/content-quality';

// 资讯流允许最多 60 秒缓存；抓取任务完成后，用户无需等待长 ISR 周期。
export const revalidate = 60;

const supabase = createClient(
  process.env.NEXT_PUBLIC_SUPABASE_URL!,
  process.env.SUPABASE_SERVICE_ROLE_KEY!
);

// 首屏瘦身：500 条全量 SSR 曾让首页 HTML 达 1.26MB（手机 4G 首屏拖累）。
// 120 条覆盖两三天信息流，更早内容引导去 /all 检索。
const HOME_LIMIT = 120;
/** 热点事件簇的取样上限：先多取，按「主报道可打开」筛完再取前 6 张卡片。 */
const EVENT_POOL = 40;

async function getArticles(): Promise<{ full: Article[]; sourceOnly: Article[]; lastFetchedAt: string | null; events: EventCluster[] }> {
  // 供应链金融是垂直行业，多源事件天然稀疏（一天可能仅 1-2 件），故不限制天数：
  // 取最近的多源事件，卡片上标注事件日期，不承诺"今日"。
  const [{ data: selected, error }, { data: sources }, { data: clusters }] = await Promise.all([
    supabase
    .from('articles')
    .select(
      'id, title, link, excerpt, content, content_html, source_name, category, score, pub_date, created_at, ai_reason, scoring_method, cover_image'
    )
    // pre-filter.ts（hourly pipeline 2/5步）判不相关的文章排除展示——
    // 之前这个字段判了但没人读，白判了
    .eq('pre_filtered', true)
    .eq('status', 'selected')
    .eq('is_selected', true)
    // 最终入选文章进入主信息流。
    .order('pub_date', { ascending: false })
    .order('score', { ascending: false })
    .limit(HOME_LIMIT),
    supabase.from('sources').select('last_fetched_at').eq('active', true).not('last_fetched_at', 'is', null).order('last_fetched_at', { ascending: false }).limit(1),
    supabase
    .from('topic_clusters')
    .select('id, primary_article_id, primary_title, source_count, max_score, cluster_date')
    .gte('source_count', 2)
    .order('cluster_date', { ascending: false })
    .order('max_score', { ascending: false })
    // 多取一些：下面要按「主报道是否对外可打开」筛掉一部分，筛完才取前 6 张。
    .limit(EVENT_POOL),
  ]);

  // 事件卡片的链接指向 primary_article_id，但聚类是在**全部预筛通过的文章**上跑的，
  // 其中很多还没终审（status=pending）、或正文太短（content_quality=summary）。
  // 这些文章详情页会 404——于是首页出现「点进去就是页面不存在」的死链。
  // 拿一次可打开集合做交集，宁可少两张卡，也不给死链。
  const clusterIds = ((clusters || []) as EventCluster[])
    .map(cluster => cluster.primary_article_id)
    .filter((id): id is string => Boolean(id));
  const viewable = new Set<string>();
  if (clusterIds.length > 0) {
    const { data: viewableRows } = await supabase
      .from('articles')
      .select('id')
      .in('id', clusterIds)
      .eq('pre_filtered', true)
      .eq('status', 'selected')
      .eq('is_selected', true)
      .eq('content_quality', 'full');
    for (const row of (viewableRows as { id: string }[] | null) || []) viewable.add(row.id);
  }
  const events = ((clusters || []) as EventCluster[])
    .filter(cluster => {
      const id = cluster.primary_article_id;
      return typeof id === 'string' && viewable.has(id);
    })
    .slice(0, 6);
  if (error || !selected) return { full: [], sourceOnly: [], lastFetchedAt: sources?.[0]?.last_fetched_at || null, events };
  // 对外站点只展示终审通过的文章。待复核（pending）留在编辑部后台，
  // 不再以"待复核线索"的身份混进信息流。
  const partitioned = partitionByContentQuality(selected as Article[]);
  const slim = (items: Article[]) => items.map((a) => ({
    ...a,
    content: a.content ? a.content.substring(0, 180) : a.content,
    content_html: undefined,
  })) as Article[];
  return { full: slim(partitioned.full), sourceOnly: slim(partitioned.sourceOnly), lastFetchedAt: sources?.[0]?.last_fetched_at || null, events };
}

export default async function Home() {
  const { full, sourceOnly, lastFetchedAt, events } = await getArticles();
  return <HomeClient initialArticles={full} sourceBriefs={sourceOnly.slice(0, 12)} lastFetchedAt={lastFetchedAt} events={events} />;
}
