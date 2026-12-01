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

async function getArticles(): Promise<{ full: Article[]; sourceOnly: Article[]; lastFetchedAt: string | null; events: EventCluster[] }> {
  // 保理是垂直行业，多源事件天然稀疏（一天可能仅 1-2 件），故不限制天数：
  // 取最近的多源事件，卡片上标注事件日期，不承诺"今日"。
  const [{ data: selected, error }, { data: pending }, { data: sources }, { data: clusters }] = await Promise.all([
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
    supabase
    .from('articles')
    .select('id, title, link, excerpt, content, content_html, source_name, category, score, pub_date, created_at, ai_reason, scoring_method, cover_image')
    .eq('pre_filtered', true)
    .eq('status', 'pending')
    .order('pub_date', { ascending: false })
    .limit(24),
    supabase.from('sources').select('last_fetched_at').eq('active', true).not('last_fetched_at', 'is', null).order('last_fetched_at', { ascending: false }).limit(1),
    supabase
    .from('topic_clusters')
    .select('id, primary_article_id, primary_title, source_count, max_score, cluster_date')
    .gte('source_count', 2)
    .order('cluster_date', { ascending: false })
    .order('max_score', { ascending: false })
    .limit(6),
  ]);

  const events = ((clusters || []) as EventCluster[]).slice(0, 6);
  if (error || !selected) return { full: [], sourceOnly: [], lastFetchedAt: sources?.[0]?.last_fetched_at || null, events };
  const partitioned = partitionByContentQuality(selected as Article[]);
  const slim = (items: Article[]) => items.map((a) => ({
    ...a,
    content: a.content ? a.content.substring(0, 180) : a.content,
    content_html: undefined,
  })) as Article[];
  return { full: slim(partitioned.full), sourceOnly: slim([...partitioned.sourceOnly, ...((pending || []) as Article[])]), lastFetchedAt: sources?.[0]?.last_fetched_at || null, events };
}

export default async function Home() {
  const { full, sourceOnly, lastFetchedAt, events } = await getArticles();
  return <HomeClient initialArticles={full} sourceBriefs={sourceOnly.slice(0, 12)} lastFetchedAt={lastFetchedAt} events={events} />;
}
