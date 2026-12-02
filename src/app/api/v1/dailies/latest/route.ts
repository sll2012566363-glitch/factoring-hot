import { NextRequest, NextResponse } from 'next/server';
import { adminClient, jsonResponse, checkRateLimit } from '@/lib/public-api-utils';
import { latestServableDate, publishAt, shiftDate } from '@/lib/report-schedule';
import { originFromHeaders } from '@/lib/agent-config';
import { shapeDaily } from '@/lib/report-shape';

export const dynamic = 'force-dynamic';

/**
 * GET /api/v1/dailies/latest
 *
 * 最新一期日报（已到 18:00 出刊时间的那一期）。
 * 返回体固定为 { schemaVersion, report }；没有可发布的期次时 404 并给出 publish_at。
 */
export async function GET(request: NextRequest) {
  const rateBlocked = await checkRateLimit(request);
  if (rateBlocked) return rateBlocked;

  const servable = latestServableDate();
  const { data, error } = await adminClient
    .from('daily_reports')
    .select('*')
    .lte('report_date', servable)
    .order('report_date', { ascending: false })
    .limit(1)
    .maybeSingle();

  if (error) return NextResponse.json({ error: error.message }, { status: 500 });
  if (!data) {
    return NextResponse.json(
      {
        error: 'No daily report published yet',
        publish_at: publishAt(shiftDate(servable, 1)),
      },
      { status: 404 },
    );
  }

  return jsonResponse(
    {
      schemaVersion: '1',
      report: shapeDaily(data, originFromHeaders(request.headers)),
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
