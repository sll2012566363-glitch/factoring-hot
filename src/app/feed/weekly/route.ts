import { NextRequest } from 'next/server';
import { buildWeeklyFeed } from '@/lib/rss-feeds';

export const dynamic = 'force-dynamic';

/** GET /feed/weekly.xml — 周度复盘，每周日 18:00 一期，保留最近 12 期。 */
export async function GET(request: NextRequest) {
  return buildWeeklyFeed(request);
}
