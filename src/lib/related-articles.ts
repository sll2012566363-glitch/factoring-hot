import type { SupabaseClient } from '@supabase/supabase-js';

/**
 * 文章页「相关阅读」的取数逻辑。
 *
 * 优先同一事件（event_id）下的其他报道——那是同一件事的不同信源，对读者最有价值；
 * 不足则退化为同栏目（category）的最新文章。两轮都用同一套发布口径过滤，
 * 保证推荐出去的每一条点进去都能正常打开（不会推 404 页）。
 *
 * 只查需要的四列，不做 `select('*')`：文章页已经在查全字段，这里没必要再拉一次正文。
 */

export type RelatedArticle = {
  id: string;
  title: string;
  source_name: string;
  category: string;
  pub_date: string;
};

const COLUMNS = 'id,title,source_name,category,pub_date';
export const RELATED_LIMIT = 3;

/** 与文章详情页 getArticle 一致的发布口径 */
function publishedOnly(supabase: SupabaseClient) {
  return supabase
    .from('articles')
    .select(COLUMNS)
    .eq('pre_filtered', true)
    .eq('status', 'selected')
    .eq('is_selected', true)
    .eq('content_quality', 'full');
}

/**
 * 取相关阅读。任何一轮查询失败都只是少几条推荐，不抛错——正文已经渲染出来了，
 * 不能因为侧栏查询拖垮整页。
 */
export async function fetchRelatedArticles(
  supabase: SupabaseClient,
  current: { id: string; event_id?: string | null; category?: string | null },
  limit: number = RELATED_LIMIT
): Promise<RelatedArticle[]> {
  const picked: RelatedArticle[] = [];
  const seen = new Set<string>([current.id]);

  const take = (rows: unknown) => {
    if (!Array.isArray(rows)) return;
    for (const row of rows as RelatedArticle[]) {
      if (picked.length >= limit) break;
      if (!row?.id || seen.has(row.id)) continue;
      seen.add(row.id);
      picked.push({
        id: row.id,
        title: row.title,
        source_name: row.source_name,
        category: row.category,
        pub_date: row.pub_date,
      });
    }
  };

  if (current.event_id) {
    const { data, error } = await publishedOnly(supabase)
      .eq('event_id', current.event_id)
      .neq('id', current.id)
      .order('pub_date', { ascending: false })
      .limit(limit);
    if (!error) take(data);
  }

  if (picked.length < limit && current.category) {
    const { data, error } = await publishedOnly(supabase)
      .eq('category', current.category)
      .neq('id', current.id)
      .order('pub_date', { ascending: false })
      // 多取几条，供去重后补足
      .limit(limit + picked.length);
    if (!error) take(data);
  }

  return picked.slice(0, limit);
}
