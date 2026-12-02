import { NextRequest } from 'next/server';
import { buildArticlesFeed } from '@/lib/rss-feeds';

export const dynamic = 'force-dynamic';

/**
 * GET /feed.xml — 精选摘要
 *
 * 最新 50 条精选。条目链接指向站内阅读页，原文链接放在摘要里。
 */
export async function GET(request: NextRequest) {
  return buildArticlesFeed(request, {
    mode: 'selected',
    days: 60,
    max: 50,
    title: '精选资讯',
    description: '保理与供应链金融行业精选资讯，最新 50 条',
    path: '/feed.xml',
  });
}
