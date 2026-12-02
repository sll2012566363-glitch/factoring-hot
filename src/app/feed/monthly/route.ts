import { NextRequest } from 'next/server';
import { buildMonthlyFeed } from '@/lib/rss-feeds';

export const dynamic = 'force-dynamic';

/** GET /feed/monthly.xml — 月度观察，每月最后一天 18:00 一期，保留最近 12 期。 */
export async function GET(request: NextRequest) {
  return buildMonthlyFeed(request);
}
