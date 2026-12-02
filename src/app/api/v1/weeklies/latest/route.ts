import { NextRequest, NextResponse } from 'next/server';
import { adminClient, jsonResponse, checkRateLimit } from '@/lib/public-api-utils';
import { isDue, isoWeekSunday, publishAt } from '@/lib/report-schedule';
import { originFromHeaders } from '@/lib/agent-config';
import { shapeWeekly } from '@/lib/report-shape';

export const dynamic = 'force-dynamic';

/**
 * GET /api/v1/weeklies/latest
 *
 * 最新一期周报（每周日 18:00 北京时间出刊）。库里可能有提前写好的期次，
 * 一律用 isDue 过滤，只发真正到了出刊时间的。
 */
export async function GET(request: NextRequest) {
  const rateBlocked = await checkRateLimit(request);
  if (rateBlocked) return rateBlocked;

  const { data, error } = await adminClient
    .from('weekly_reports')
    .select('*')
    .order('year', { ascending: false })
    .order('week_number', { ascending: false })
    .limit(8);

  if (error) return NextResponse.json({ error: error.message }, { status: 500 });

  const published = (data || []).filter((r: any) => isDue(isoWeekSunday(r.year, r.week_number)));
  if (published.length === 0) {
    return NextResponse.json(
      { error: 'No weekly report published yet', code: 'not_found' },
      { status: 404 },
    );
  }

  const latest = published[0];
  return jsonResponse(
    {
      schemaVersion: '1',
      report: shapeWeekly(latest, originFromHeaders(request.headers)),
      generatedAt: new Date().toISOString(),
    },
    request,
  );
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
