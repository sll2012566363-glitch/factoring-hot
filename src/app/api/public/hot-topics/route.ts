import { NextRequest, NextResponse } from 'next/server';
import {
  adminClient,
  checkRateLimit,
  jsonResponse,
} from '@/lib/public-api-utils';

const DEFAULT_TAKE = 10;
const MAX_TAKE = 50;

/**
 * GET /api/public/hot-topics
 *
 * Returns hot topics ranked by multi-source coverage and score.
 * Data comes from the topic_clusters table (bigram Jaccard clustering).
 *
 * Query params:
 *   take  — number of results (default: 10, max: 50)
 *   days  — look-back window in days (default: 7)
 */
export async function GET(request: NextRequest) {
  const rateBlocked = await checkRateLimit(request);
  if (rateBlocked) return rateBlocked;

  const sp = request.nextUrl.searchParams;
  const takeRaw = parseInt(sp.get('limit') || sp.get('take') || '10');
  const take = Math.min(Math.max(Number.isNaN(takeRaw) ? DEFAULT_TAKE : takeRaw, 1), MAX_TAKE);
  const daysRaw = parseInt(sp.get('days') || '7');
  const days = Math.min(Math.max(Number.isNaN(daysRaw) ? 7 : daysRaw, 1), 30);

  // Calculate lookback date
  const sinceDate = new Date();
  sinceDate.setDate(sinceDate.getDate() - days);
  const sinceDateStr = sinceDate.toISOString().split('T')[0];

  // cluster_date is the clustering job date, not the article publication date.
  // Query primary articles too so this endpoint never labels old content as hot.
  //
  // 2026-12-10 改：原来写 `.limit(take * 3)`，也就是「先按 source_count 取 take*3 条，
  // 再在应用层筛掉主文章过期/未入选的」。问题是高 source_count 的老簇会长期占住头部，
  // 于是 take 越小、取回的窗口越窄，命中率越低——实测 ?limit=3 返回 0 条，
  // 而同一时刻默认参数（take=10）返回 1 条、days=30 返回 6 条，完全是取样窗口的假象。
  // 现在改成：多信源条件（source_count >= 2）下推到库里，簇总量很小
  // （近 7 天 638 行、近 30 天 699 行），取满 1000 行在内存里筛，limit 只负责截断输出。
  const CLUSTER_POOL = 1000;
  const { data: rawClusters, error } = await adminClient
    .from('topic_clusters')
    .select('*')
    .gte('cluster_date', sinceDateStr)
    .gte('source_count', 2)
    .order('source_count', { ascending: false })
    .order('max_score', { ascending: false })
    .limit(CLUSTER_POOL);

  if (error) {
    return NextResponse.json({ error: error.message }, { status: 500 });
  }

  // ids 可能到上千个，一次性塞进 `in()` 会把 URL 撑到几十 KB（PostgREST 走 GET，
  // 网关上直接 414），所以分批查。
  const primaryIds = (rawClusters || []).map((cluster: any) => cluster.primary_article_id);
  const primaryArticles: any[] = [];
  let primaryError: { message: string } | null = null;
  for (let i = 0; i < primaryIds.length; i += 100) {
    const chunk = primaryIds.slice(i, i + 100);
    const { data, error: chunkError } = await adminClient
      .from('articles')
      .select('id, pub_date')
      .in('id', chunk)
      .gte('pub_date', sinceDate.toISOString())
      .eq('pre_filtered', true)
      .eq('status', 'selected')
      .eq('is_selected', true);
    if (chunkError) {
      primaryError = chunkError;
      break;
    }
    primaryArticles.push(...(data || []));
  }

  if (primaryError) return NextResponse.json({ error: primaryError.message }, { status: 500 });

  const primaryDates = new Map((primaryArticles || []).map((article: any) => [article.id, article.pub_date]));
  const hotTopics = (rawClusters || [])
    .filter((c: any) => c.source_count >= 2 && primaryDates.has(c.primary_article_id))
    .slice(0, take)
    .map((c: any) => ({
    id: c.id,
    title: c.primary_title,
    summary: c.primary_excerpt || null,
    category: c.primary_category,
    articleCount: c.related_count + 1,
    sourceCount: c.source_count,
    sourceNames: c.unique_sources || [],
    maxScore: c.max_score || 0,
    avgScore: c.avg_score || 0,
    // Preserve the response property for compatibility, but make it truthful.
    clusterDate: primaryDates.get(c.primary_article_id),
  }));

  const body = {
    hotTopics,
    total: hotTopics.length,
    days,
    generatedAt: new Date().toISOString(),
  };

  return jsonResponse(body, request);
}

export async function OPTIONS() {
  return new NextResponse(null, {
    status: 204,
    headers: {
      'Access-Control-Allow-Origin': '*',
      'Access-Control-Allow-Methods': 'GET, OPTIONS',
      'Access-Control-Allow-Headers': 'Content-Type, If-None-Match',
      'Access-Control-Max-Age': '86400',
    },
  });
}
