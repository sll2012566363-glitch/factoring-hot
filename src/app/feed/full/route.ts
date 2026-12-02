import { NextRequest } from 'next/server';
import { buildArticlesFeed } from '@/lib/rss-feeds';

export const dynamic = 'force-dynamic';

/**
 * GET /feed/full.xml — 精选全文
 *
 * 同样的 50 条；已收录全文的条目在 content:encoded 里直接附正文，
 * 正文不可用的条目仍然只给摘要。
 * 单栏目的全文订阅见 /feed/full/category/{id}.xml。
 */
export async function GET(request: NextRequest) {
  return buildArticlesFeed(request, {
    mode: 'selected',
    withFullText: true,
    days: 60,
    max: 50,
    title: '精选全文',
    description: '保理与供应链金融行业精选资讯（含全文），最新 50 条',
    path: '/feed/full.xml',
  });
}
