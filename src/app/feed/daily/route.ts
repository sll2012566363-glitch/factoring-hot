import { NextRequest } from 'next/server';
import { buildDailyFeed } from '@/lib/rss-feeds';

export const dynamic = 'force-dynamic';

/**
 * GET /feed/daily.xml — 行业日报
 *
 * 每天 18:00（北京时间）一期，保留最近 30 期，每期一个条目。
 */
export async function GET(request: NextRequest) {
  return buildDailyFeed(request);
}
