import { NextRequest } from 'next/server';
import { buildArticlesFeed } from '@/lib/rss-feeds';

export const dynamic = 'force-dynamic';

/**
 * GET /feed/all.xml — 全部动态
 *
 * 最近 7 天全部终审动态，按原文发布时间倒序，最多 100 条。
 */
export async function GET(request: NextRequest) {
  return buildArticlesFeed(request, {
    mode: 'all',
    days: 7,
    max: 100,
    title: '全部动态',
    description: '保理与供应链金融行业最近 7 天的全部动态',
    path: '/feed/all.xml',
  });
}
