import { createClient } from '@supabase/supabase-js';
import RegionsClient, { type RegionArticle, type RegionGroup } from '@/components/regions/RegionsClient';
import { REGIONS, detectRegions, REGION_PRIORITY } from '@/lib/region';

export const revalidate = 60;

const supabase = createClient(
  process.env.NEXT_PUBLIC_SUPABASE_URL!,
  process.env.SUPABASE_SERVICE_ROLE_KEY!
);

const LIMIT = 600;

type Row = {
  id: string;
  title: string;
  link: string;
  excerpt: string | null;
  content: string | null;
  source_id: string;
  source_name: string;
  score: number | null;
  pub_date: string;
};

function toArticle(row: Row, regions: string[]): RegionArticle {
  return {
    id: row.id,
    title: row.title,
    link: row.link,
    excerpt: row.excerpt || (row.content || '').substring(0, 140),
    source_name: row.source_name,
    score: row.score,
    pub_date: row.pub_date,
    regions,
  };
}

async function getRegionData(): Promise<{ groups: RegionGroup[]; total: number; updatedAt: string | null }> {
  const { data, error } = await supabase
    .from('articles')
    .select('id,title,link,excerpt,content,source_id,source_name,score,pub_date')
    .eq('pre_filtered', true)
    .eq('status', 'selected')
    .eq('is_selected', true)
    // 与文章详情页一致：正文不可用的不收。少这一条，区域页就会出现
    // 「点进去 404」的条目——详情页的判定口径才是唯一的对外口径。
    .eq('content_quality', 'full')
    .order('pub_date', { ascending: false })
    .limit(LIMIT);

  if (error || !data) {
    return { groups: [], total: 0, updatedAt: null };
  }

  const rows = data as Row[];
  const buckets = new Map<string, RegionArticle[]>();
  const all: RegionArticle[] = [];

  for (const row of rows) {
    const regions = detectRegions(`${row.title} ${row.excerpt || ''} ${(row.content || '').slice(0, 600)}`, row.source_id);
    const article = toArticle(row, regions);
    all.push(article);
    for (const regionId of new Set(regions)) {
      const list = buckets.get(regionId) || [];
      list.push(article);
      buckets.set(regionId, list);
    }
  }

  const now = Date.now();
  const groups: RegionGroup[] = REGIONS.map((region) => {
    const articles = (buckets.get(region.id) || []).sort(
      (a, b) => new Date(b.pub_date).getTime() - new Date(a.pub_date).getTime()
    );
    const last7 = articles.filter(
      (article) => now - new Date(article.pub_date).getTime() <= 7 * 86400000
    ).length;
    return {
      region,
      articles: articles.slice(0, 40),
      total: articles.length,
      last7,
      latestAt: articles[0]?.pub_date || null,
    };
  }).sort((a, b) => {
    if (a.region.tier === 'national') return 1;
    if (b.region.tier === 'national') return -1;
    if (b.last7 !== a.last7) return b.last7 - a.last7;
    if (b.total !== a.total) return b.total - a.total;
    return (REGION_PRIORITY[b.region.id] || 0) - (REGION_PRIORITY[a.region.id] || 0);
  });

  const allGroup: RegionGroup = {
    region: {
      id: 'all',
      name: '全部区域',
      short: '全',
      cluster: '全部',
      tier: 'national',
      description: '按区域浏览全部已入选资讯',
      why: '先看总量，再进入具体区域。',
      keywords: [],
      sources: [],
    },
    articles: all.slice(0, 60),
    total: all.length,
    last7: all.filter((article) => now - new Date(article.pub_date).getTime() <= 7 * 86400000).length,
    latestAt: all[0]?.pub_date || null,
  };

  return {
    groups: [allGroup, ...groups],
    total: all.length,
    updatedAt: all[0]?.pub_date || null,
  };
}

export default async function RegionsPage() {
  const { groups, total, updatedAt } = await getRegionData();
  return <RegionsClient groups={groups} total={total} updatedAt={updatedAt} />;
}
