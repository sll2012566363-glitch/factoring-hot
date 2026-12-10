import type { MetadataRoute } from 'next';
import { DEFAULT_ORIGIN, link } from '@/lib/agent-config';
import { supabaseAdmin } from '@/lib/supabase';

/**
 * 站点地图。
 *
 * 为什么需要：这个站每天新增几百篇、只放行几十篇终审，新文章除了首页和 RSS
 * 没有别的入口能被搜索引擎发现。没有 sitemap，收录速度完全取决于外链运气。
 *
 * 两条约束：
 * 1. 只收录**对外真正可打开**的页面（终审 + 入选 + 预筛通过 + 正文完整），
 *    与文章详情页的取数条件保持一致，不能给出一个 404 的地址；
 * 2. 数据库拿不到时必须降级成静态页，而不是整份 sitemap 抛错——爬虫看到 500
 *    会降低整站抓取频率。
 */

export const revalidate = 1800;

const MAX_ARTICLES = 1000;

export default async function sitemap(): Promise<MetadataRoute.Sitemap> {
  const now = new Date();

  const staticPages: MetadataRoute.Sitemap = [
    { url: link(DEFAULT_ORIGIN, '/'), lastModified: now, changeFrequency: 'hourly', priority: 1 },
    { url: link(DEFAULT_ORIGIN, '/all'), lastModified: now, changeFrequency: 'hourly', priority: 0.9 },
    { url: link(DEFAULT_ORIGIN, '/topics'), lastModified: now, changeFrequency: 'daily', priority: 0.8 },
    { url: link(DEFAULT_ORIGIN, '/regions'), lastModified: now, changeFrequency: 'daily', priority: 0.7 },
    { url: link(DEFAULT_ORIGIN, '/report'), lastModified: now, changeFrequency: 'daily', priority: 0.8 },
    { url: link(DEFAULT_ORIGIN, '/report/weekly'), lastModified: now, changeFrequency: 'weekly', priority: 0.6 },
    { url: link(DEFAULT_ORIGIN, '/report/monthly'), lastModified: now, changeFrequency: 'monthly', priority: 0.6 },
    { url: link(DEFAULT_ORIGIN, '/about'), lastModified: now, changeFrequency: 'monthly', priority: 0.4 },
  ];

  let articles: MetadataRoute.Sitemap = [];
  try {
    const { data } = await supabaseAdmin
      .from('articles')
      .select('id,updated_at,created_at')
      .eq('pre_filtered', true)
      .eq('status', 'selected')
      .eq('is_selected', true)
      .eq('content_quality', 'full')
      .order('created_at', { ascending: false })
      .limit(MAX_ARTICLES);

    articles = (data ?? []).map((row) => ({
      url: link(DEFAULT_ORIGIN, '/article/${row.id}'),
      lastModified: new Date(row.updated_at || row.created_at),
      changeFrequency: 'weekly' as const,
      priority: 0.7,
    }));
  } catch {
    // 数据库不可用时仍然返回静态页，让爬虫至少能抓到入口
  }

  return [...staticPages, ...articles];
}
